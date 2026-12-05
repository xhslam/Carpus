/**
 * 更新安装协调器。
 *
 * electron-updater 会先启动安装器，再在下一个事件循环调用 app.quit()。
 * 因此必须在调用 quitAndInstall 前完成所有可能阻止退出或占用安装目录的清理，
 * 并在清理完成后允许 before-quit 直接通过。
 */
export interface UpdateInstallCoordinatorOptions {
  /** 停止子进程、释放文件并完成应用退出清理。 */
  prepare: () => Promise<void>
  /** 调用 electron-updater 的 quitAndInstall。 */
  install: () => void | Promise<void>
  /** 清理或同步启动安装器失败时反馈给更新状态。 */
  onError: (error: unknown) => void
  /** 清理看门狗时限；子进程不退出时不能让应用既装不上也退不掉。 */
  timeoutMs?: number
}

export interface UpdateInstallCoordinator {
  /** 请求安装；并发或完成后的重复请求不会再次启动安装器。 */
  request: () => Promise<void>
  /** 是否正在清理；此阶段应阻止普通退出与更新清理竞争。 */
  isPreparing: () => boolean
  /** 是否已经完成清理，可让应用的 before-quit 屏障直接通过。 */
  isReadyForQuit: () => boolean
}

/** 清理涉及终端、桌面控制、MCP 等多个子进程的正常退出，留足余量。 */
export const UPDATE_INSTALL_PREPARE_TIMEOUT_MS = 30_000

export function createUpdateInstallCoordinator(options: UpdateInstallCoordinatorOptions): UpdateInstallCoordinator {
  let pending: Promise<void> | null = null
  let ready = false
  const timeoutMs = options.timeoutMs ?? UPDATE_INSTALL_PREPARE_TIMEOUT_MS

  const request = (): Promise<void> => {
    if (ready) return Promise.resolve()
    if (pending) return pending

    const operation = (async (): Promise<void> => {
        let watchdog: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
          options.prepare(),
          new Promise<never>((_resolve, reject) => {
            watchdog = setTimeout(() => reject(new Error(`退出清理超时（${Math.round(timeoutMs / 1000)} 秒）`)), timeoutMs)
          }),
        ])
        // 必须先发布就绪状态：quitAndInstall 会异步触发 app.quit()。
        ready = true
        await options.install()
      } catch (error) {
        // 只有本次请求还占着 pending 时才会进入这里，直接释放以便重试。
        ready = false
        pending = null
        options.onError(error)
      } finally {
        if (watchdog) clearTimeout(watchdog)
      }
    })()
    pending = operation
    return operation
  }

  return { request, isPreparing: () => pending !== null && !ready, isReadyForQuit: () => ready }
}
