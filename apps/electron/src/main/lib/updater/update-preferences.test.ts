import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_UPDATE_PREFERENCES, parseUpdatePreferences, readUpdatePreferences, shouldCheckOnStartup, writeUpdatePreferences } from './update-preferences'

test('旧版没有更新设置：启动检查，但不自动下载', () => {
  expect(parseUpdatePreferences(null)).toEqual(DEFAULT_UPDATE_PREFERENCES)
  expect(DEFAULT_UPDATE_PREFERENCES.autoDownload).toBe(false)
  expect(shouldCheckOnStartup(DEFAULT_UPDATE_PREFERENCES)).toBe(true)
})

test('仅在启动时按用户选择的间隔检查；未来时间不会卡住检查', () => {
  const now = 777_600_000
  for (const [frequency, interval] of [['daily', 86_400_000], ['weekly', 604_800_000]] as const) {
    expect(shouldCheckOnStartup({ ...DEFAULT_UPDATE_PREFERENCES, frequency, lastCheck: now - interval + 1 }, now)).toBe(false)
    expect(shouldCheckOnStartup({ ...DEFAULT_UPDATE_PREFERENCES, frequency, lastCheck: now - interval }, now)).toBe(true)
    expect(shouldCheckOnStartup({ ...DEFAULT_UPDATE_PREFERENCES, frequency, lastCheck: now + 1 }, now)).toBe(true)
  }
  expect(shouldCheckOnStartup({ ...DEFAULT_UPDATE_PREFERENCES, frequency: 'manual' }, now)).toBe(false)
})

test('重启后保存真实设置与跳过版本，拒绝无效偏好', () => {
  const dir = mkdtempSync(join(tmpdir(), 'carpus-updater-pref-'))
  try {
    const file = join(dir, 'prefs.json')
    expect(readUpdatePreferences(file)).toEqual(DEFAULT_UPDATE_PREFERENCES)
    const prefs = { ...DEFAULT_UPDATE_PREFERENCES, frequency: 'weekly' as const, skipVersion: '0.19.345' }
    writeUpdatePreferences(file, prefs)
    expect(readUpdatePreferences(file)).toEqual(prefs)
    expect(parseUpdatePreferences({ frequency: false, autoDownload: 'false', skipVersion: '../../../x', lastCheck: Infinity }))
      .toMatchObject(DEFAULT_UPDATE_PREFERENCES)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
