import { describe, expect, test } from 'bun:test'
import { shouldPrewarmDesktopWindow } from './desktop-window-performance'

describe('桌面轻量窗口启动模式', () => {
  test('默认不预创建隐藏窗口', () => {
    expect(shouldPrewarmDesktopWindow('quick-task', undefined)).toBe(false)
    expect(shouldPrewarmDesktopWindow('tray-hover', undefined)).toBe(false)
  })

  test('A/B 可以单独预创建一个窗口，也可以恢复旧版的两个窗口', () => {
    expect(shouldPrewarmDesktopWindow('quick-task', 'quick-task')).toBe(true)
    expect(shouldPrewarmDesktopWindow('tray-hover', 'quick-task')).toBe(false)
    expect(shouldPrewarmDesktopWindow('tray-hover', 'tray-hover')).toBe(true)
    expect(shouldPrewarmDesktopWindow('quick-task', 'all')).toBe(true)
    expect(shouldPrewarmDesktopWindow('tray-hover', 'all')).toBe(true)
    expect(shouldPrewarmDesktopWindow('tray-hover', 'typo')).toBe(false)
  })
})
