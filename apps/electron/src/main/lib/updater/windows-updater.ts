import type { UpdateInfo, VelopackAsset } from 'velopack'
import { GITHUB_RELEASE_REPO } from '../github-release-client'
import type { UpdateStatus } from './updater-types'
import { isNewerVersion } from './version'

interface Manager {
  getUpdatePendingRestart(): VelopackAsset | null
  checkForUpdatesAsync(): Promise<UpdateInfo | null>
  downloadUpdateAsync(update: UpdateInfo, progress: (percent: number) => void): Promise<void>
  waitExitThenApplyUpdate(update: UpdateInfo | VelopackAsset, silent: boolean, restart: boolean): void
}

export function createWindowsUpdater(manager: Manager, currentVersion: string, setStatus: (status: UpdateStatus) => void) {
  let downloaded: VelopackAsset | null = null
  let operation: Promise<void> | null = null
  const appId = 'com.carpus.app'
  const valid = (asset: VelopackAsset) => {
    const stem = `${appId}-${asset.Version}`
    return asset.PackageId === appId && asset.Type === 'Full' && /^\d+\.\d+\.\d+$/.test(asset.Version)
      && isNewerVersion(asset.Version, currentVersion)
      && [`${stem}-full.nupkg`, `${stem}-win-full.nupkg`].includes(asset.FileName)
  }
  async function run(): Promise<void> {
    let replacing = false
    try {
      const pending = manager.getUpdatePendingRestart()
      if (pending && valid(pending) && pending.Version !== downloaded?.Version) {
        downloaded = pending
        setStatus({ status: 'downloaded', version: pending.Version })
      } else if (!downloaded) setStatus({ status: 'checking' })
      const update = await manager.checkForUpdatesAsync()
      if (!update) {
        if (!downloaded) setStatus({ status: 'not-available' })
        return
      }
      const asset = update.TargetFullRelease
      if (!valid(asset)) throw new Error('Windows 更新包标识或版本无效')
      if (downloaded && !isNewerVersion(asset.Version, downloaded.Version)) return
      replacing = true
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
      if (!downloaded || replacing) setStatus({ status: 'error', error: error instanceof Error ? error.message : String(error) })
    }
  }
  return {
    check(): Promise<void> {
      return operation ??= run().finally(() => { operation = null })
    },
    apply(): void {
      if (!downloaded) throw new Error('Windows 更新包尚未就绪')
      manager.waitExitThenApplyUpdate(downloaded, true, true)
    },
    reset(): void { downloaded = null },
  }
}

export function createInstalledWindowsUpdater(version: string, setStatus: (status: UpdateStatus) => void) {
  const { GithubSource, UpdateManager } = require('velopack') as typeof import('velopack')
  const { owner, repo } = GITHUB_RELEASE_REPO
  const manager = new UpdateManager(new GithubSource(`https://github.com/${owner}/${repo}`))
  return createWindowsUpdater(manager, version, setStatus)
}
