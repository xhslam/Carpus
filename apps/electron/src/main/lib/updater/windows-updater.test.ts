import { describe, expect, test } from 'bun:test'
import type { UpdateInfo, VelopackAsset } from 'velopack'
import type { UpdateStatus } from './updater-types'
import { createWindowsUpdater } from './windows-updater'
import { createIdleInstallScheduler, resolveAutomaticInstallStatus } from './idle-install-scheduler'

function fixture() {
  const statuses: UpdateStatus[] = []
  const installs: { update: UpdateInfo | VelopackAsset; silent: boolean; restart: boolean }[] = []
  const asset = (Version: string): VelopackAsset => ({
    PackageId: 'com.carpus.app', Version, FileName: `com.carpus.app-${Version}-win-v2-full.nupkg`, Size: 100,
    Type: 'Full', SHA1: '0'.repeat(40), SHA256: '0'.repeat(64), NotesMarkdown: '', NotesHtml: '',
  })
  const manager = {
    pending: null as VelopackAsset | null,
    remote: asset('1.1.0') as VelopackAsset | null,
    downloadCount: 0,
    checkFailure: false,
    downloadFailure: false,
    getUpdatePendingRestart() { return this.pending },
    async checkForUpdatesAsync(): Promise<UpdateInfo | null> {
      if (this.checkFailure) throw new Error('检查失败')
      return this.remote ? { TargetFullRelease: this.remote, DeltasToTarget: [], IsDowngrade: false } : null
    },
    async downloadUpdateAsync(update: UpdateInfo, progress: (percent: number) => void) {
      this.downloadCount++
      progress(44)
      if (this.downloadFailure) throw new Error('下载失败')
      this.pending = update.TargetFullRelease
    },
    waitExitThenApplyUpdate(update: UpdateInfo | VelopackAsset, silent: boolean, restart: boolean) {
      installs.push({ update, silent, restart })
    },
  }
  return { manager, status: () => statuses.at(-1), statuses, installs, asset, updater: createWindowsUpdater(manager, '1.0.0', status => statuses.push(status)) }
}

describe('Given Windows 使用 Velopack 更新', () => {
  test('When 正式 feed 下载完成 Then 用户确认前不安装，确认后等 Agent 空闲只安装一次', async () => {
    const f = fixture()
    let active = true
    let tick: () => void = () => {}
    const applied: VelopackAsset[] = []
    const scheduler = createIdleInstallScheduler({
      canInstall: () => !active,
      install: () => { void updater.apply() },
      setIntervalFn: callback => { tick = callback; return setInterval(() => {}, 60_000) },
    })
    const updater = createWindowsUpdater(f.manager, '1.0.0', status => {
      const next = resolveAutomaticInstallStatus(status, {})
      if (next.status === 'downloaded') expect(next.installScheduled).toBe(false)
    }, { apply: async asset => { applied.push(asset) } })
    try {
      await updater.check()
      expect(f.manager.downloadCount).toBe(1)
      expect(applied).toEqual([])
      scheduler.request()
      tick()
      expect(applied).toHaveLength(0)
      active = false
      tick()
      tick()
      expect(applied).toEqual([f.asset('1.1.0')])
    } finally { scheduler.dispose() }
  })

  test('When 手动模式 Then 无下载无安装，显式下载只执行一次且不重启', async () => {
    const f = fixture()
    const statuses: UpdateStatus[] = []
    const updater = createWindowsUpdater(f.manager, '1.0.0', status => statuses.push(status), {
      shouldDownload: () => false,
      apply: async () => { throw new Error('不应自动安装') },
    })
    await Promise.all([updater.check(), updater.check()])
    expect(statuses.at(-1)).toMatchObject({ status: 'available', version: '1.1.0' })
    expect(f.manager.downloadCount).toBe(0)
    expect(() => updater.apply()).toThrow()
    await Promise.all([updater.download(), updater.download()])
    expect(f.manager.downloadCount).toBe(1)
    expect(statuses.at(-1)).toMatchObject({ status: 'downloaded', version: '1.1.0' })
  })

  test('When 并发检查同一个版本 Then 仅下载一次，准备好后才交给更新进程', async () => {
    const f = fixture()
    expect(() => f.updater.apply()).toThrow('尚未就绪')
    await Promise.all([f.updater.check(), f.updater.check()])
    expect(f.manager.downloadCount).toBe(1)
    expect(f.status()).toMatchObject({ status: 'downloaded', version: '1.1.0' })
    expect(f.statuses).toContainEqual(expect.objectContaining({ status: 'downloading', progress: expect.objectContaining({ percent: 44 }) }))
    f.updater.apply()
    expect(f.installs).toEqual([{ update: f.asset('1.1.0'), silent: true, restart: true }])
  })
  test('When 重启后已下载且网络不可用 Then 保留已就绪状态', async () => {
    const f = fixture()
    f.manager.pending = f.asset('1.0.1')
    f.manager.checkFailure = true
    await f.updater.check()
    expect(f.status()).toMatchObject({ status: 'downloaded', version: '1.0.1' })
    expect(f.manager.downloadCount).toBe(0)
  })
  test('When 下载替换包失败 Then 不把旧包伪装为就绪，恢复网络后可重试', async () => {
    const f = fixture()
    f.manager.pending = f.asset('1.0.1')
    f.manager.downloadFailure = true
    await f.updater.check()
    expect(f.status()).toMatchObject({ status: 'error', error: '下载失败' })
    expect(() => f.updater.apply()).toThrow()
    f.manager.downloadFailure = false
    await f.updater.check()
    expect(f.status()).toMatchObject({ status: 'downloaded', version: '1.1.0' })
  })
  test('Legacy and unrelated channel filenames are not offered even when the version is higher', async () => {
    for (const tail of ['-full.nupkg', '-win-full.nupkg', '-beta-full.nupkg']) {
      const f = fixture(), pkg = f.asset('1.1.0')
      f.manager.remote = { ...pkg, FileName: 'com.carpus.app-1.1.0' + tail }
      await f.updater.check()
      expect(f.status()).toMatchObject({status: 'error'})
      expect(f.manager.downloadCount).toBe(0)
    }
  })
  test('When feed 返回其它应用的包 Then 拒绝下载', async () => {
    const f = fixture()
    f.manager.remote = { ...f.asset('1.1.0'), PackageId: 'Other.App' }
    await f.updater.check()
    expect(f.status()).toMatchObject({ status: 'error' })
    expect(f.manager.downloadCount).toBe(0)
  })
})
