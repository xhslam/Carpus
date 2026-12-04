import { describe, expect, test } from 'bun:test'
import { createUpdateInstallCoordinator } from './update-install-coordinator'

describe('Given 已下载更新正在等待替换应用', () => {
  test('When 退出清理尚未完成 Then 不启动安装器，完成后才允许退出并安装', async () => {
    let releasePreparation!: () => void
    const preparation = new Promise<void>(resolve => { releasePreparation = resolve })
    const events: string[] = []
    const coordinator = createUpdateInstallCoordinator({
      prepare: () => preparation.then(() => { events.push('prepared') }),
      install: () => { events.push('install') },
      onError: error => { events.push(`error:${String(error)}`) },
    })

    const request = coordinator.request()
    expect(events).toEqual([])
    expect(coordinator.isPreparing()).toBe(true)
    expect(coordinator.isReadyForQuit()).toBe(false)

    releasePreparation()
    await request

    expect(events).toEqual(['prepared', 'install'])
    expect(coordinator.isPreparing()).toBe(false)
    expect(coordinator.isReadyForQuit()).toBe(true)
  })

  test('When 用户重复点击安装 Then 清理和安装器均只执行一次', async () => {
    let prepareCalls = 0
    let installCalls = 0
    const coordinator = createUpdateInstallCoordinator({
      prepare: async () => { prepareCalls++ },
      install: () => { installCalls++ },
      onError: () => undefined,
    })

    const first = coordinator.request()
    const second = coordinator.request()
    await Promise.all([first, second])
    await coordinator.request()

    expect({ prepareCalls, installCalls }).toEqual({ prepareCalls: 1, installCalls: 1 })
  })

  test('When 清理失败 Then 不安装并报告错误，之后可以重试', async () => {
    let prepareCalls = 0
    let installCalls = 0
    const errors: string[] = []
    const coordinator = createUpdateInstallCoordinator({
      prepare: async () => {
        prepareCalls++
        if (prepareCalls === 1) throw new Error('终端仍在退出')
      },
      install: () => { installCalls++ },
      onError: error => { errors.push(error instanceof Error ? error.message : String(error)) },
    })

    await coordinator.request()
    expect({ prepareCalls, installCalls, errors }).toEqual({ prepareCalls: 1, installCalls: 0, errors: ['终端仍在退出'] })
    expect(coordinator.isReadyForQuit()).toBe(false)

    await coordinator.request()
    expect({ prepareCalls, installCalls, errors }).toEqual({ prepareCalls: 2, installCalls: 1, errors: ['终端仍在退出'] })
    expect(coordinator.isReadyForQuit()).toBe(true)
  })

  test('When 安装器同步启动失败 Then 恢复为未就绪并显示真实错误', async () => {
    const errors: string[] = []
    const coordinator = createUpdateInstallCoordinator({
      prepare: async () => undefined,
      install: () => { throw new Error('无法启动安装器') },
      onError: error => { errors.push(error instanceof Error ? error.message : String(error)) },
    })

    await coordinator.request()

    expect(errors).toEqual(['无法启动安装器'])
    expect(coordinator.isReadyForQuit()).toBe(false)
  })

  test('When 退出清理卡住超过看门狗时限 Then 不安装、报告超时并解除对普通退出的阻止', async () => {
    const errors: string[] = []
    let installCalls = 0
    const coordinator = createUpdateInstallCoordinator({
      prepare: () => new Promise<void>(() => undefined),
      install: () => { installCalls++ },
      onError: error => { errors.push(error instanceof Error ? error.message : String(error)) },
      timeoutMs: 10,
    })

    await coordinator.request()

    expect(installCalls).toBe(0)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('超时')
    expect(coordinator.isPreparing()).toBe(false)
    expect(coordinator.isReadyForQuit()).toBe(false)
  })
})
