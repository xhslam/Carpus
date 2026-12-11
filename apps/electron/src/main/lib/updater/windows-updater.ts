import type { UpdateInfo, VelopackAsset } from 'velopack'
import { GITHUB_RELEASE_REPO } from '../github-release-client'
import type { UpdateStatus } from './updater-types'
import { isNewerVersion } from './version'
import { prepareWindowsUpdateHandoff, type PreparedWindowsHandoff } from './windows-update-handoff'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

interface Manager {
  getUpdatePendingRestart(): VelopackAsset | null
  checkForUpdatesAsync(): Promise<UpdateInfo | null>
  downloadUpdateAsync(update: UpdateInfo, progress: (percent: number) => void): Promise<void>
  waitExitThenApplyUpdate(update: UpdateInfo | VelopackAsset, silent: boolean, restart: boolean): void
}

export function createWindowsUpdater(manager: Manager, currentVersion: string, setStatus: (status: UpdateStatus) => void, options?: { apply: (asset: VelopackAsset) => Promise<void>; shouldDownload?: (version: string) => boolean; onCheckComplete?: () => void }) {
  let downloaded: VelopackAsset | null = null
  let operation: Promise<void> | null = null
  let available: UpdateInfo | null = null
  const appId = 'com.carpus.app'
  const valid = (asset: VelopackAsset) => {
    const stem = `${appId}-${asset.Version}`
    return asset.PackageId === appId && asset.Type === 'Full' && /^\d+\.\d+\.\d+$/.test(asset.Version)
      && isNewerVersion(asset.Version, currentVersion)
      && [`${stem}-full.nupkg`, `${stem}-win-full.nupkg`].includes(asset.FileName)
  }
  async function check(): Promise<void> {
    try {
      const pending = options ? null : manager.getUpdatePendingRestart() // 已缓存包必须先由正式 feed 确认
      if (pending && valid(pending) && pending.Version !== downloaded?.Version) {
        downloaded = pending
        setStatus({ status: 'downloaded', version: pending.Version })
      } else if (!downloaded) setStatus({ status: 'checking' })
      const update = await manager.checkForUpdatesAsync()
      options?.onCheckComplete?.()
      if (!update) {
        available = null
        if (!downloaded) setStatus({ status: 'not-available' })
        return
      }
      const asset = update.TargetFullRelease
      if (!valid(asset) || (options && !/^[a-f0-9]{64}$/i.test(asset.SHA256))) throw new Error('Windows 更新包标识、版本或 SHA-256 无效')
      if (downloaded && !isNewerVersion(asset.Version, downloaded.Version)) {
        if (options) setStatus({ status: 'downloaded', version: downloaded.Version })
        return
      }
      available = update
      setStatus({ status: 'available', version: asset.Version, releaseNotes: asset.NotesMarkdown })
      if (options?.shouldDownload?.(asset.Version) ?? true) await download()
    } catch (error) {
      console.warn('[更新-Velopack]', error)
      if (!downloaded) setStatus({ status: 'error', error: error instanceof Error ? error.message : String(error) })
    }
  }
  async function download(): Promise<void> {
    const update = available
    if (!update) return
    const asset = update.TargetFullRelease
    try {
      downloaded = null
      const total = asset.Size
      const started = Date.now()
      function progress(value: number) {
        const percent = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0
        const transferred = Math.round(total * percent / 100)
        setStatus({ status: 'downloading', version: asset.Version, progress: { percent, transferred, total, bytesPerSecond: Math.round(transferred / Math.max(1, (Date.now() - started) / 1000)) } })
      }
      progress(0)
      await manager.downloadUpdateAsync(update, progress)
      downloaded = asset
      setStatus({ status: 'downloaded', version: asset.Version })
    } catch (error) {
      console.warn('[更新-Velopack]', error)
      setStatus({ status: 'error', error: error instanceof Error ? error.message : String(error) })
    }
  }
  return {
    check(): Promise<void> {
      return operation ??= check().finally(() => { operation = null })
    },
    download(): Promise<void> {
      if (operation) return operation
      return operation = download().finally(() => { operation = null })
    },
    apply(): void | Promise<void> {
      if (!downloaded) throw new Error('Windows 更新包尚未就绪')
      if (options) return options.apply(downloaded)
      manager.waitExitThenApplyUpdate(downloaded, true, true)
    },
    reset(): void { downloaded = null },
  }
}

export function createInstalledWindowsUpdater(version: string, setStatus: (status: UpdateStatus) => void, shouldDownload: (version: string) => boolean, onCheckComplete: () => void) {
  const { GithubSource, UpdateManager } = require('velopack') as typeof import('velopack')
  const { owner, repo } = GITHUB_RELEASE_REPO
  const manager = new UpdateManager(new GithubSource(`https://github.com/${owner}/${repo}`))
  let prepared: PreparedWindowsHandoff | undefined
  const updater = createWindowsUpdater(manager, version, setStatus, {
    shouldDownload, onCheckComplete,
    apply: async asset => { prepared = await prepareWindowsUpdateHandoff(process.execPath, process.resourcesPath, version, asset) },
  })
  return { ...updater,
    async prepareNative() { await updater.apply(); if (!prepared) throw new Error('Windows 更新器未就绪') },
    async commitNative() { if (!prepared) throw new Error('Windows 更新交接丢失'); await prepared.commit(); prepared=undefined },
    cancelNative() { prepared?.cancel(); prepared=undefined },
  }
}

/** 安装失败会重启旧版；同一版本暂缓自动重启，用户仍可主动重试。 */
export function shouldDeferWindowsInstall(target: string, executable = process.execPath, now = Date.now()): boolean {
  try {
    const [version, timestamp] = readFileSync(join(dirname(dirname(executable)), 'carpus-update.failed'), 'utf8').trim().split(' ')
    const elapsed = now / 1000 - Number(timestamp)
    return version === target && elapsed >= 0 && elapsed < 30 * 60
  } catch { return false }
}
