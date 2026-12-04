/**
 * on-demand-base-atoms — 按需面板基础 Atom 定义
 *
 * 仅包含原子级瞬时浮层状态定义，不引入其他业务/组件依赖，避免循环引用。
 */

import { atom } from 'jotai'
import { atomWithStorage, createJSONStorage } from 'jotai/utils'
import type { OnDemandOverlayTab } from '@/lib/right-panel-state'

export type PersistedOnDemandOverlayPreference = 'files' | 'changes' | null

export const ON_DEMAND_OVERLAY_PREFERENCE_STORAGE_KEY = 'carpus-on-demand-overlay-preference'
export const DEFAULT_ON_DEMAND_OVERLAY_PREFERENCE: PersistedOnDemandOverlayPreference = 'changes'

function normalizeOverlayPreference(raw: unknown): PersistedOnDemandOverlayPreference {
  if (raw === 'changes' || raw === 'files' || raw === null) return raw
  return DEFAULT_ON_DEMAND_OVERLAY_PREFERENCE
}

const baseOverlayPreferenceStorage = createJSONStorage<PersistedOnDemandOverlayPreference>()

const overlayPreferenceStorage = {
  getItem(key: string, initialValue: PersistedOnDemandOverlayPreference): PersistedOnDemandOverlayPreference {
    const raw: unknown = baseOverlayPreferenceStorage.getItem(key, initialValue)
    return normalizeOverlayPreference(raw)
  },
  setItem(key: string, value: PersistedOnDemandOverlayPreference): void {
    baseOverlayPreferenceStorage.setItem(key, normalizeOverlayPreference(value))
  },
  removeItem(key: string): void {
    baseOverlayPreferenceStorage.removeItem(key)
  },
  subscribe(
    key: string,
    callback: (value: PersistedOnDemandOverlayPreference) => void,
    initialValue: PersistedOnDemandOverlayPreference,
  ) {
    return baseOverlayPreferenceStorage.subscribe?.(
      key,
      (value) => callback(normalizeOverlayPreference(value)),
      initialValue,
    ) ?? (() => {})
  },
}

/**
 * 右侧按需快捷侧栏偏好状态（持久化）：
 * - 首次默认打开「改动」('changes')
 * - 记住用户手动切换或关闭的选择（null 表示手动收起）
 */
export const onDemandOverlayPreferenceAtom = atomWithStorage<PersistedOnDemandOverlayPreference>(
  ON_DEMAND_OVERLAY_PREFERENCE_STORAGE_KEY,
  DEFAULT_ON_DEMAND_OVERLAY_PREFERENCE,
  overlayPreferenceStorage,
  { getOnInit: true },
)

/**
 * 当前会话按需浮层的运行时状态：
 * undefined 表示尚未在当前运行时显式覆写，直接读取持久化偏好；
 * null 或具体 Tab 表示当前会话的实时状态。
 */
const baseActiveOnDemandOverlayAtom = atom<OnDemandOverlayTab | null | undefined>(undefined)

/** 仅在用户主动打开/切换浮层时递增，避免初始默认展开或切换会话抢走输入焦点 */
export const onDemandOverlayFocusRequestAtom = atom(0)

/** S1 激活的按需浮层 Tab，null 表示 S1 关闭 */
export const activeOnDemandOverlayAtom = atom(
  (get) => {
    const override = get(baseActiveOnDemandOverlayAtom)
    return override === undefined ? get(onDemandOverlayPreferenceAtom) : override
  },
  (_get, set, next: OnDemandOverlayTab | null) => {
    set(baseActiveOnDemandOverlayAtom, next)
    if (next === null) {
      set(onDemandOverlayFocusRequestAtom, 0)
    }
  },
)

export interface DiffFetchStatus {
  loading: boolean
  error: string | null
}

/** 浮层与角标共享的改动数据首取与刷新状态，按 diffCacheKey 隔离 */
export const agentDiffStatusAtom = atom<Map<string, DiffFetchStatus>>(new Map())
