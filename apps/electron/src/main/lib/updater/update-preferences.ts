import { readFileSync, renameSync, writeFileSync } from 'node:fs'

export type UpdateFrequency = 'startup' | 'daily' | 'weekly' | 'manual'
export interface UpdatePreferences {
  frequency: UpdateFrequency
  autoDownload: boolean
  lastCheck: number
  skipVersion?: string
}

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = {
  frequency: 'startup', autoDownload: false, lastCheck: 0,
}
const intervals = { daily: 86_400_000, weekly: 604_800_000 } as const

export function parseUpdatePreferences(value: unknown): UpdatePreferences {
  if (!value || typeof value !== 'object') return { ...DEFAULT_UPDATE_PREFERENCES }
  const p = value as Record<string, unknown>
  const frequency = p.frequency
  return {
    frequency: frequency === 'daily' || frequency === 'weekly' || frequency === 'manual' ? frequency : 'startup',
    autoDownload: p.autoDownload === true,
    lastCheck: typeof p.lastCheck === 'number' && Number.isFinite(p.lastCheck) && p.lastCheck > 0 ? p.lastCheck : 0,
    skipVersion: typeof p.skipVersion === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(p.skipVersion) ? p.skipVersion : undefined,
  }
}

export function shouldCheckOnStartup(p: UpdatePreferences, now = Date.now()): boolean {
  if (p.frequency === 'manual') return false
  if (p.frequency === 'startup' || !p.lastCheck || p.lastCheck > now) return true
  return now - p.lastCheck >= intervals[p.frequency]
}

export function readUpdatePreferences(path: string): UpdatePreferences {
  try { return parseUpdatePreferences(JSON.parse(readFileSync(path, 'utf8'))) }
  catch { return { ...DEFAULT_UPDATE_PREFERENCES } }
}

export function writeUpdatePreferences(path: string, prefs: UpdatePreferences): void {
  writeFileSync(path + '.tmp', JSON.stringify(prefs), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}
