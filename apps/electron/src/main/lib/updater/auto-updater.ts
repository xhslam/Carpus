/**
 * 自动更新核心模块
 *
 * 检测新版本 → 按偏好下载 → 用户确认重启，再等待活跃任务完成。
 * 自动更新仅在打包后的生产环境中启用。
 */

import { autoUpdater } from 'electron-updater'
import { BrowserWindow, app, shell } from 'electron'
import { spawnSync } from 'node:child_process'
import { getMacManualInstallReason } from './mac-update-policy'
import { dirname, join, resolve } from 'node:path'
import type { UpdateStatus } from './updater-types'
import { UPDATER_IPC_CHANNELS } from './updater-types'
import { createIdleInstallScheduler, resolveAutomaticInstallStatus } from './idle-install-scheduler'
import { readUpdatePreferences, writeUpdatePreferences, shouldCheckOnStartup, parseUpdatePreferences, type UpdatePreferences } from './update-preferences'
import { isNewerVersion } from './version'
import { resolveUpdateConfigPath } from './update-config'
import { createUpdateCacheCleanup, getDefaultUpdaterBaseCacheDirectory, resolveManagedPendingFile, shouldDeferUpdateCacheCleanup } from './update-cache-cleanup'
import { createUpdateInstallCoordinator } from './update-install-coordinator'
import { createInstalledWindowsUpdater } from './windows-updater'

/** 当前更新状态 */
let currentStatus: UpdateStatus = { status: 'idle' }

/** 主窗口引用 */

/** 定时检查定时器 */
let startupTimer: ReturnType<typeof setTimeout> | null = null
let probe: Promise<void> | null = null
const prefsPath = () => join(app.getPath('userData'), 'update-preferences.json')
export const getUpdatePreferences = () => readUpdatePreferences(prefsPath())
function recordChecked() {
  try { writeUpdatePreferences(prefsPath(), { ...getUpdatePreferences(), lastCheck: Date.now() }) }
  catch (error) { console.warn('[更新] 记录检查时间失败:', error) }
}
export function changeUpdatePreferences(changes: unknown): UpdatePreferences {
  const old = getUpdatePreferences()
  if (!changes || typeof changes !== 'object') return old
  const { autoDownload, frequency } = changes as Partial<UpdatePreferences>
  const prefs = parseUpdatePreferences({ ...old, autoDownload: autoDownload ?? old.autoDownload, frequency: frequency ?? old.frequency })
  writeUpdatePreferences(prefsPath(), prefs)
  if (prefs.autoDownload && !old.autoDownload) void requestUpdateDownload().catch(console.error)
  return prefs
}
export function skipAvailableUpdate(): boolean {
  if (currentStatus.status !== 'available') return false
  writeUpdatePreferences(prefsPath(), { ...getUpdatePreferences(), skipVersion: currentStatus.version })
  setStatus({ status: 'idle' })
  return true
}
function shouldDownload(version: string): boolean {
  const prefs = getUpdatePreferences()
  return prefs.autoDownload && version !== prefs.skipVersion
}
export async function requestUpdateDownload(): Promise<void> {
  if (!app.isPackaged || isUpdateInstallPreparing() || isUpdateInstallReady()) return
  if (probe) await probe
  if (currentStatus.status !== 'available') return
  if (process.platform === 'win32') await windowsUpdater?.download()
  else downloadAvailableUpdate(currentStatus.version)
}

/** 新版窗口稳定后执行的更新缓存清理定时器。 */
let appliedUpdateCacheCleanupTimer: ReturnType<typeof setTimeout> | null = null

/**
 * 已下载更新时仍会定期检查最新 Release。保留该快照可以在“更新源版本
 * 未变化”或检查失败时继续展示已就绪更新，也不会打断已经安排的空闲安装。
 */
let downloadedStatusDuringCheck: Extract<UpdateStatus, { status: 'downloaded' }> | null = null

/** 当前主动下载的版本，用于合并 electron-updater 的 error 事件和 Promise rejection。 */
let activeDownloadVersion: string | null = null

let manualInstallReason: string | undefined
let downloadedUpdateFile: string | null = null
let windowsUpdater: ReturnType<typeof createInstalledWindowsUpdater> | undefined

/** 由 Agent 服务注入，覆盖所有窗口/后台 Agent 的运行状态。 */
let hasActiveAgents = (): boolean => false

/** 由应用生命周期注入；安装器启动前必须完成真实退出清理。 */
let prepareForInstall = (): Promise<void> => Promise.resolve()

/** 已安装更新包的延后清理：新版窗口稳定后才执行，避免安装链路中途删包。 */
const APPLIED_UPDATE_CACHE_CLEANUP_DELAY_MS = 15_000
/** Windows Defender、索引器等短暂占用缓存文件时的异步重试策略。 */
const APPLIED_UPDATE_CACHE_CLEANUP_RETRY_DELAY_MS = 1_000
const APPLIED_UPDATE_CACHE_CLEANUP_MAX_RETRIES = 2

/**
 * 下载完成后等待所有 Agent 结束再安装。
 *
 * 状态检查留在主进程，避免渲染进程漏掉后台运行或其他窗口中的 Agent。
 */
const idleInstallScheduler = createIdleInstallScheduler({
  canInstall: () => currentStatus.status === 'downloaded' && !hasActiveAgents(),
  install: () => {
    console.log('[更新] 当前没有运行中的 Agent，开始安装已下载更新')
    quitAndInstall()
  },
})

/** 更新状态并推送给渲染进程 */
function setStatus(status: UpdateStatus): void {
  if (status.status === 'available' && status.version === getUpdatePreferences().skipVersion) status = { status: 'idle' }
  status = resolveAutomaticInstallStatus(status, {
    manualReason: manualInstallReason,

  })
  currentStatus = status
  if (status.status === 'downloaded' && status.installScheduled) idleInstallScheduler.request()
  else idleInstallScheduler.cancel()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(UPDATER_IPC_CHANNELS.ON_STATUS_CHANGED, status)
  }
}

const updateInstallCoordinator = createUpdateInstallCoordinator({
  prepare: async () => {
    // Confirm the real, policy-approved installer is already ready BEFORE sacrificing any live app service.
    if (process.platform === 'win32') { if (!windowsUpdater) throw new Error('当前 Windows 安装不支持应用内更新'); await windowsUpdater.prepareNative() }
    if (hasActiveAgents()) throw new Error('已有 Agent 开始工作；请在空闲时重试')
    await prepareForInstall()
  },
  install: async () => {
    if (process.platform === 'win32') {
      if (!windowsUpdater) throw new Error('当前 Windows 安装不支持应用内更新')
      await windowsUpdater.commitNative()
    }
    // 退出清理已经完成，移除窗口隐藏到托盘的监听器后即可安全退出。
    for (const w of BrowserWindow.getAllWindows()) {
      w.removeAllListeners('close')
    }
    if (process.platform === 'win32') app.quit()
    else autoUpdater.quitAndInstall(true, true)
  },
  onError: error => {
    windowsUpdater?.cancelNative()
    windowsUpdater?.reset()
    console.error('[更新] 安装前退出清理或安装器启动失败:', error)
    const reason = error instanceof Error ? error.message : String(error)
    // 清理失败后状态离开 downloaded，安装按钮会暂时不可用；需重新检查才能回到可安装状态。
    setStatus({
      status: 'error',
      error: `无法开始安装：${reason}。应用仍在运行，请重新检查更新后重试`,
    })
  },
})

/** 更新准备期间阻止普通退出与清理竞争；就绪后只放行更新退出。 */
export function isUpdateInstallPreparing(): boolean {
  return updateInstallCoordinator.isPreparing()
}

/** 已完成更新前清理时，应用 before-quit 必须直接通过，不能再次阻止安装。 */
export function isUpdateInstallReady(): boolean {
  return updateInstallCoordinator.isReadyForQuit()
}

/**
 * 处理主动下载的失败。electron-updater 可能同时发出 error 事件并 reject
 * downloadUpdate Promise，因此由 activeDownloadVersion 确保状态只恢复一次。
 */
function handleDownloadFailure(err: unknown): void {
  if (!activeDownloadVersion) return

  const failedVersion = activeDownloadVersion
  activeDownloadVersion = null
  console.error(`[更新] 下载 v${failedVersion} 失败:`, err)

  // electron-updater 可能在下载新版本时清理旧 pending 工件；不能只恢复 UI
  // 状态，否则会把不可安装的旧版本伪装成“更新已就绪”。下个检查周期会重试。
  setStatus({
    status: 'error',
    error: err instanceof Error ? err.message : String(err),
  })
}

/** 开始下载已确认需要替换的最新更新。 */
function downloadAvailableUpdate(version: string): void {
  if (activeDownloadVersion) return
  activeDownloadVersion = version
  setStatus({ status: 'downloading', version, progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 } })
  void autoUpdater.downloadUpdate().catch(handleDownloadFailure)
}

/**
 * 绑定更新器所需的主窗口与 Agent 状态。
 */
export function configureUpdater(
  _mainWindow: BrowserWindow,
  options?: { hasActiveAgents?: () => boolean; prepareForInstall?: () => Promise<void> },
): void {
  hasActiveAgents = options?.hasActiveAgents ?? hasActiveAgents
  prepareForInstall = options?.prepareForInstall ?? prepareForInstall
}

/** 获取当前更新状态 */
export function getUpdateStatus(): UpdateStatus {
  return currentStatus
}

/** 手动触发检查更新 */
export function checkForUpdates(): Promise<void> {
  return probe ??= performCheck().finally(() => { probe = null })
}

async function performCheck(): Promise<void> {
  if (!app.isPackaged || isUpdateInstallPreparing() || isUpdateInstallReady()) return
  if ((currentStatus.status === 'downloaded' && currentStatus.installScheduled) || activeDownloadVersion) return
  if (process.platform === 'win32') {
    try {
      windowsUpdater ??= createInstalledWindowsUpdater(app.getVersion(), setStatus, shouldDownload, recordChecked)
      await windowsUpdater.check()
    } catch (error) {
      console.warn('[更新-Velopack] 初始化失败:', error)
      setStatus({ status: 'error', error: '无法初始化 Windows 更新器，请通过 GitHub 发行页面下载安装包。' })
    }
    return
  }
  // 下载未完成时不能启动第二次下载；已下载版本仍需检查，以便追赶随后发布的新版。
  if (currentStatus.status === 'downloading') {
    console.log('[更新] 跳过检查：正在下载更新')
    return
  }

  downloadedStatusDuringCheck = currentStatus.status === 'downloaded' ? currentStatus : null

  try {
    // 已有下载完成的更新时保持它在界面中可见，也保留用户已安排的空闲安装。
    if (!downloadedStatusDuringCheck) {
      setStatus({ status: 'checking' })
    }
    if (app.isPackaged) {
      autoUpdater.updateConfigPath = resolveUpdateConfigPath(process.resourcesPath, app.getPath('userData'))
    }
    await autoUpdater.checkForUpdates()
  } catch (err) {
    console.error('[更新] 检查更新失败:', err)
    if (downloadedStatusDuringCheck || currentStatus.status === 'downloaded') {
      console.warn('[更新] 保留已下载更新，稍后继续检查是否有新版')
      downloadedStatusDuringCheck = null
      return
    }
    setStatus({
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * 请求在没有运行中 Agent 时安装已下载的更新。
 *
 * @returns 是否已接受请求；仅 downloaded 状态可排队。
 */
export function installWhenIdle(): boolean {
  if (manualInstallReason) {
    console.warn('[更新] 原生安装不可用:', manualInstallReason)
    return false
  }
  if (currentStatus.status !== 'downloaded') {
    console.warn('[更新] 跳过空闲安装：当前没有已下载的更新')
    return false
  }

  console.log('[更新] 已请求空闲安装，等待所有 Agent 结束')
  setStatus({ ...currentStatus, installScheduled: true })
  return true
}

/** 仅展示更新器自身下载的文件；不接受 renderer 提供路径，不执行或关闭验签。 */
export function revealDownloadedUpdate(): boolean {
  if (currentStatus.status !== 'downloaded' || !downloadedUpdateFile) throw new Error('更新包尚未准备好，请重新检查更新')
  const file = downloadedUpdateFile
  const target = resolveManagedPendingFile(file, getDefaultUpdaterBaseCacheDirectory())
  if (!target) throw new Error('更新包路径未通过安全校验')
  shell.showItemInFolder(target)
  return true
}

/** 取消尚未执行的空闲安装请求。 */
export function cancelIdleInstall(): void {
  idleInstallScheduler.cancel()
  if (currentStatus.status === 'downloaded' && currentStatus.installScheduled) {
    setStatus({ ...currentStatus, installScheduled: false })
  }
  console.log('[更新] 已取消空闲安装请求')
}

/**
 * 退出并安装已下载的更新。
 *
 * 所有安装入口最终都经过这里：即使调用方绕过空闲调度器，也不会在 Agent
 * 运行时退出；在真正安装前再次检查一次，避免检查与退出之间启动新 Agent。
 */
function quitAndInstall(): void {
  if (!app.isPackaged) {
    console.warn('[更新] 开发环境不支持安装更新')
    return
  }

  if (hasActiveAgents()) {
    console.log('[更新] 检测到运行中的 Agent，改为等待空闲后安装')
    installWhenIdle()
    return
  }

  // 延迟调用确保 IPC 响应已发送回渲染进程；回调内再次检查防止竞态。
  setImmediate(() => {
    if (currentStatus.status !== 'downloaded' || !currentStatus.installScheduled) return
    if (hasActiveAgents()) {
      console.log('[更新] 安装前出现新的运行中 Agent，继续等待空闲')
      installWhenIdle()
      return
    }

    // 先等待应用完成退出清理，再调用 quitAndInstall；否则安装器会在 Carpus
    // 仍持有文件时启动，并被 before-quit 的 preventDefault 竞争打断。
    void updateInstallCoordinator.request()
  })
}

/** 清理更新器资源（定时器等） */
export function cleanupUpdater(): void {
  if (startupTimer) clearTimeout(startupTimer)
  startupTimer = null
  if (appliedUpdateCacheCleanupTimer) {
    clearTimeout(appliedUpdateCacheCleanupTimer)
    appliedUpdateCacheCleanupTimer = null
  }
  downloadedStatusDuringCheck = null
  activeDownloadVersion = null
  idleInstallScheduler.dispose()
}

/**
 * 初始化自动更新
 *
 * @param mainWindow - 主窗口实例，用于推送更新状态
 */
export function initAutoUpdater(mainWindow: BrowserWindow): void {
  configureUpdater(mainWindow)
  if (process.platform === 'win32') {
    startUpdateChecks(mainWindow)
    return
  }
  if (process.platform === 'darwin') {
    const result = spawnSync('/usr/bin/codesign', ['--display', '--verbose=2', resolve(dirname(process.execPath), '../..')], { encoding: 'utf8', timeout: 5_000 })
    manualInstallReason = getMacManualInstallReason(process.platform, `${result.stdout ?? ''}\n${result.stderr ?? ''}`, result.status)
  }

  const updateCacheCleanup = createUpdateCacheCleanup({
    stateFilePath: join(app.getPath('userData'), 'updater-cache-state.json'),
    baseCacheDirectory: getDefaultUpdaterBaseCacheDirectory(),
  })

  // 不在刚启动时立即删包：只有主窗口实际可展示且连续稳定 15 秒，才视为基础健康检查通过。
  // Renderer 加载失败或进程崩溃时，保留安装包供重试与诊断；不以错误页的 did-finish-load 为健康信号。
  let rendererFailedDuringHealthCheck = false
  const cancelAppliedUpdateCacheCleanup = () => {
    rendererFailedDuringHealthCheck = true
    if (appliedUpdateCacheCleanupTimer) {
      clearTimeout(appliedUpdateCacheCleanupTimer)
      appliedUpdateCacheCleanupTimer = null
    }
  }
  let cleanupRetryCount = 0
  const runAppliedUpdateCacheCleanup = () => {
    appliedUpdateCacheCleanupTimer = null
    if (rendererFailedDuringHealthCheck || mainWindow.isDestroyed()) return
    // pending 是 electron-updater 的共享下载目录；任何下载进行中都不能与清理并发。
    if (shouldDeferUpdateCacheCleanup(activeDownloadVersion !== null, currentStatus.status === 'downloading')) {
      console.log('[更新缓存] 有更新正在下载，跳过本次已安装包清理')
      return
    }
    const result = updateCacheCleanup.cleanupForRunningVersion(app.getVersion())
    if (result.status === 'skipped-unsafe') {
      console.warn('[更新缓存] 跳过了未通过路径安全校验的缓存清理')
    } else if (result.status === 'failed') {
      if (cleanupRetryCount < APPLIED_UPDATE_CACHE_CLEANUP_MAX_RETRIES) {
        cleanupRetryCount += 1
        console.warn(`[更新缓存] 清理未完成，${APPLIED_UPDATE_CACHE_CLEANUP_RETRY_DELAY_MS / 1_000} 秒后重试（${cleanupRetryCount}/${APPLIED_UPDATE_CACHE_CLEANUP_MAX_RETRIES}）`)
        appliedUpdateCacheCleanupTimer = setTimeout(runAppliedUpdateCacheCleanup, APPLIED_UPDATE_CACHE_CLEANUP_RETRY_DELAY_MS)
      } else {
        console.warn('[更新缓存] 缓存清理多次失败，将在下次启动时重试')
      }
    }
  }
  const cleanupAppliedUpdateCache = () => {
    if (rendererFailedDuringHealthCheck || mainWindow.isDestroyed()) return
    if (appliedUpdateCacheCleanupTimer) clearTimeout(appliedUpdateCacheCleanupTimer)
    cleanupRetryCount = 0
    appliedUpdateCacheCleanupTimer = setTimeout(runAppliedUpdateCacheCleanup, APPLIED_UPDATE_CACHE_CLEANUP_DELAY_MS)
  }
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, _validatedURL, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) cancelAppliedUpdateCacheCleanup()
  })
  mainWindow.webContents.once('render-process-gone', cancelAppliedUpdateCacheCleanup)
  if (mainWindow.isVisible()) {
    cleanupAppliedUpdateCache()
  } else {
    mainWindow.once('ready-to-show', cleanupAppliedUpdateCache)
  }

  autoUpdater.logger = {
    info: (...args: unknown[]) => console.log('[更新-updater]', ...args),
    warn: (...args: unknown[]) => console.warn('[更新-updater]', ...args),
    error: (...args: unknown[]) => console.error('[更新-updater]', ...args),
    debug: (...args: unknown[]) => console.log('[更新-updater:debug]', ...args),
  }

  // 手动开始下载，确保重新检查时只在 Release 比已下载版本更新时替换安装包。
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false

  // 监听更新事件
  autoUpdater.on('checking-for-update', () => {
    console.log('[更新] 正在检查更新...')
    if (!downloadedStatusDuringCheck) {
      setStatus({ status: 'checking' })
    }
  })

  autoUpdater.on('update-available', (info) => {
    recordChecked()
    const downloadedStatus = downloadedStatusDuringCheck
      ?? (currentStatus.status === 'downloaded' ? currentStatus : null)

    if (downloadedStatus && !isNewerVersion(info.version, downloadedStatus.version)) {
      console.log(`[更新] 最新 Release v${info.version} 未超过已下载版本 v${downloadedStatus.version}，保留现有安装包`)
      downloadedStatusDuringCheck = null
      return
    }

    downloadedStatusDuringCheck = null
    console.log('[更新] 发现新版本:', info.version)
    setStatus({
      status: 'available',
      version: info.version,
      releaseNotes: typeof info.releaseNotes === 'string'
        ? info.releaseNotes
        : undefined,
    })
    if (shouldDownload(info.version)) downloadAvailableUpdate(info.version)
  })

  autoUpdater.on('download-progress', (progress) => {
    downloadedStatusDuringCheck = null
    setStatus({
      status: 'downloading',
      version: (currentStatus as { version?: string }).version || '',
      progress: {
        percent: progress.percent,
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
      },
    })
  })

  autoUpdater.on('update-downloaded', (info) => {
    downloadedStatusDuringCheck = null
    activeDownloadVersion = null
    downloadedUpdateFile = info.downloadedFile
    updateCacheCleanup.recordDownloadedUpdate(info.version, info.downloadedFile)
    console.log('[更新] 下载完成:', info.version)
    setStatus({
      status: 'downloaded',
      version: info.version,
    })
  })

  autoUpdater.on('update-not-available', () => {
    recordChecked()
    if (downloadedStatusDuringCheck) {
      console.log('[更新] 已下载版本仍是最新，保留现有安装包')
      downloadedStatusDuringCheck = null
      return
    }
    console.log('[更新] 已是最新版本')
    setStatus({ status: 'not-available' })
  })

  autoUpdater.on('error', (err) => {
    if (activeDownloadVersion) {
      handleDownloadFailure(err)
      return
    }

    console.error('[更新] 更新出错:', err)
    if (downloadedStatusDuringCheck || currentStatus.status === 'downloaded') {
      console.warn('[更新] 保留已下载更新，稍后继续检查是否有新版')
      downloadedStatusDuringCheck = null
      return
    }
    setStatus({
      status: 'error',
      error: err.message,
    })
  })

  startUpdateChecks(mainWindow, cancelAppliedUpdateCacheCleanup)
}

function startUpdateChecks(mainWindow: BrowserWindow, onClose?: () => void): void {
  let retries = 0
  async function automaticCheck(): Promise<void> {
    startupTimer = null
    if (mainWindow.isDestroyed() || getUpdatePreferences().frequency === 'manual') return
    await checkForUpdates()
    if (currentStatus.status === 'error' && !mainWindow.isDestroyed() && retries < 3 && getUpdatePreferences().frequency !== 'manual') {
      startupTimer = setTimeout(() => { void automaticCheck() }, 5_000 * 2 ** retries++)
    }
  }
  if (shouldCheckOnStartup(getUpdatePreferences())) startupTimer = setTimeout(() => { void automaticCheck() }, 2_000)
  mainWindow.on('closed', () => { onClose?.(); cleanupUpdater() })
}
