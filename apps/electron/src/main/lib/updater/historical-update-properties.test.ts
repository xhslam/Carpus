import { describe, expect, test } from 'bun:test'
import { createIdleInstallScheduler, resolveAutomaticInstallStatus } from './idle-install-scheduler'
import { getMacManualInstallReason } from './mac-update-policy'
import type { UpdateStatus } from './updater-types'
import { isNewerVersion } from './version'

function* sequences<T>(alphabet: readonly T[], length: number): Generator<T[]> {
  if (length === 0) {
    yield []
    return
  }
  for (const head of alphabet) {
    for (const suffix of sequences(alphabet, length - 1)) yield [head, ...suffix]
  }
}

describe('Given 发布更新策略，不启动安装器', () => {
  test('When 工作、空闲、取消和重复请求交错 Then 只有仍有效的空闲请求可安装一次', () => {
    const actions = ['忙', '空闲', '请求', '取消', '时钟跳动'] as const
    for (const trace of sequences(actions, 5)) {
      let available = false
      let installed = 0
      const timer = {} as ReturnType<typeof setInterval>
      const activeTimers = new Map<ReturnType<typeof setInterval>, () => void>()
      const scheduler = createIdleInstallScheduler({
        canInstall: () => available,
        install: () => { installed += 1 },
        setIntervalFn: (tick) => {
          expect(activeTimers.size, trace.join(' → ')).toBe(0)
          activeTimers.set(timer, tick)
          return timer
        },
        clearIntervalFn: (handle) => {
          expect(handle).toBe(timer)
          activeTimers.delete(handle)
        },
      })
      let waiting = false
      let expected = 0
      const fire = () => {
        if (waiting && available) {
          waiting = false
          expected += 1
        }
      }

      for (const action of trace) {
        if (action === '忙' || action === '空闲') available = action === '空闲'
        else if (action === '请求') {
          if (!waiting) {
            waiting = true
            fire()
          }
          scheduler.request()
        } else if (action === '取消') {
          waiting = false
          scheduler.cancel()
        } else {
          fire()
          // 注入假时钟，不启动真实计时器或安装器。
          activeTimers.get(timer)?.()
        }
        expect(installed, trace.join(' → ')).toBe(expected)
        expect(activeTimers.size, trace.join(' → ')).toBe(waiting ? 1 : 0)
      }
      scheduler.dispose()
      expect(activeTimers.size).toBe(0)
    }
  })

  test('When 保持手动安装、暂缓或暂停当前版本 Then 不伪造已调度状态', () => {
    for (const version of ['0.19.341', '1.0.0-beta.1']) {
      for (const pausedVersion of [version, '0.1.1', undefined]) {
        for (const defer of [false, true]) {
          for (const manualReason of [undefined, '需手动安装']) {
            const status: UpdateStatus = { status: 'downloaded', version }
            const result = resolveAutomaticInstallStatus(status, {
              ...(pausedVersion === undefined ? {} : { pausedVersion }),
              ...(manualReason === undefined ? {} : { manualReason }),
              defer,
            })
            expect(result).toMatchObject({
              status: 'downloaded',
              version,
              installScheduled: manualReason === undefined && pausedVersion !== version && !defer,
            })
            const checking = { status: 'checking' } as const
            expect(resolveAutomaticInstallStatus(checking, { defer })).toBe(checking)
          }
        }
      }
    }
  })

  test('When 比较发布版本 Then 按数值和预发布级别排序，构建元数据不使版本升级', () => {
    const versions = ['0.9.9', '0.10.1', '0.10.12', '1.0.0-alpha', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0', '1.1.0', '2.0.0']
    for (const [left, candidate] of versions.entries()) {
      for (const [right, current] of versions.entries()) {
        for (const a of ['', '+carpus.001']) {
          for (const b of ['', '+carpus.500']) {
            expect(isNewerVersion(`v${candidate}${a}`, `${current}${b}`)).toBe(left > right)
          }
        }
      }
    }
    for (const invalid of ['', 'release-1.0.0', '不完整', '1.0']) {
      expect(isNewerVersion(invalid, '0.2.3')).toBe(false)
      expect(isNewerVersion('2.0.0', invalid)).toBe(false)
    }
  })

  test('When Mac 只有临时、未知签名或检查失败 Then 保留手动方式，不声称可自动安装', () => {
    const signatures = [
      { text: 'Executable=/Applications/Carpus.app\nSignature=adhoc', official: false },
      { text: 'CodeDirectory flags=0x2(adhoc)\nAuthority=Developer ID Application: fixture', official: false },
      { text: 'Authority=Developer ID Application: fixture', official: true },
      { text: 'Authority=Apple Development: fixture', official: false },
      { text: '', official: false },
    ]
    for (const platform of ['darwin', 'win32', 'linux']) {
      for (const signature of signatures) {
        for (const exitCode of [0, 1, null]) {
          const reason = getMacManualInstallReason(platform, signature.text, exitCode)
          const manually = platform === 'darwin' && (!signature.official || exitCode !== 0)
          expect(reason !== undefined).toBe(manually)
        }
      }
    }
  })
})
