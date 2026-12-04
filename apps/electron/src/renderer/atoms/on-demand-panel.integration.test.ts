import { beforeEach, describe, expect, test } from 'bun:test'
import { createStore } from 'jotai'
import { agentDiffPanelTabAtom, agentSidePanelOpenMapAtom, currentAgentSessionIdAtom, currentSessionSidePanelOpenAtom, getPreviewSidePanelTab, openWorkspaceComponentAtom } from './agent-atoms'
import {
  activeOnDemandOverlayAtom,
  closeOnDemandOverlayAtom,
  ON_DEMAND_OVERLAY_PREFERENCE_STORAGE_KEY,
  onDemandOverlayFocusRequestAtom,
  onDemandOverlayPreferenceAtom,
  openInBigPanelAtom,
  toggleOnDemandOverlayAtom,
} from './on-demand-panel-atoms'
import { getPreviewFileId, previewFileMapAtom, previewFilesMapAtom } from './preview-atoms'
import type { PreviewFile } from './preview-atoms'
import { openPreviewInStore } from '../components/diff/preview-opener'

function createFixture() {
  const store = createStore()
  store.set(onDemandOverlayPreferenceAtom, 'changes')
  store.set(agentSidePanelOpenMapAtom, {})
  store.set(currentAgentSessionIdAtom, 'acceptance-session')
  return store
}

describe('Given 实际 Jotai store 与既有预览入口，而非独立状态机演示', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.clear()
    }
  })

  test('When 首次启动且未保存偏好 Then 默认打开改动面板且不触发抢焦点请求', () => {
    const store = createStore()
    store.set(agentSidePanelOpenMapAtom, {})
    store.set(currentAgentSessionIdAtom, 'first-session')

    expect(store.get(onDemandOverlayPreferenceAtom)).toBe('changes')
    expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')
    expect(store.get(onDemandOverlayFocusRequestAtom)).toBe(0)
  })

  test('When 用户手动关闭或切换面板 Then 记住选择并在切换会话或目标会话无大面板时沿用', () => {
    const store = createFixture()
    expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')

    // 点击「改动」同图标收起后记住关闭状态，切换会话保持收起
    store.set(toggleOnDemandOverlayAtom, 'changes')
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
    expect(store.get(onDemandOverlayPreferenceAtom)).toBe(null)
    store.set(currentAgentSessionIdAtom, 'second-session')
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)

    // 手动打开「文件」后记住选择，关闭按钮同样记住收起状态
    store.set(toggleOnDemandOverlayAtom, 'files')
    expect(store.get(activeOnDemandOverlayAtom)).toBe('files')
    expect(store.get(onDemandOverlayPreferenceAtom)).toBe('files')
    expect(store.get(onDemandOverlayFocusRequestAtom)).toBeGreaterThan(0)
    store.set(currentAgentSessionIdAtom, 'third-session')
    expect(store.get(activeOnDemandOverlayAtom)).toBe('files')
    expect(store.get(onDemandOverlayFocusRequestAtom)).toBe(0)

    store.set(closeOnDemandOverlayAtom)
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
    expect(store.get(onDemandOverlayPreferenceAtom)).toBe(null)
  })

  test('When 目标会话已展开右侧大面板 Then 切过去不覆盖用户常驻偏好且保持浮层收起', () => {
    const store = createFixture()
    store.set(agentSidePanelOpenMapAtom, { 'big-panel-session': true })

    store.set(currentAgentSessionIdAtom, 'big-panel-session')
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
    expect(store.get(onDemandOverlayPreferenceAtom)).toBe('changes')

    store.set(currentAgentSessionIdAtom, 'plain-session')
    expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')
  })

  test('When 点击改动文件进入大面板预览 Then 仅收起当前浮层而不清除常驻展开偏好', () => {
    const store = createFixture()
    const file: PreviewFile = { filePath: 'src/app.ts', dirPath: '/repo', gitRoot: '/repo', baseRef: 'origin/main' }

    store.set(openInBigPanelAtom, { tab: 'changes', target: file })
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
    expect(store.get(onDemandOverlayPreferenceAtom)).toBe('changes')

    store.set(currentAgentSessionIdAtom, 'another-session')
    expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')
  })

  test('When 从改动预览切换会话再返回并收起工作区 Then 仅原会话恢复列表，不覆盖手动偏好', () => {
    const store = createFixture()
    store.set(openInBigPanelAtom, { sourceOverlay: 'changes', target: { filePath: '/project/src/app.ts' } })
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
    store.set(currentAgentSessionIdAtom, 'another-session')
    store.set(closeOnDemandOverlayAtom)
    store.set(currentSessionSidePanelOpenAtom, false)
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
    store.set(currentAgentSessionIdAtom, 'acceptance-session')
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
    store.set(currentSessionSidePanelOpenAtom, false)
    expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')
    expect(store.get(onDemandOverlayPreferenceAtom)).toBe(null)
    store.set(closeOnDemandOverlayAtom)
    store.set(currentSessionSidePanelOpenAtom, true)
    store.set(currentSessionSidePanelOpenAtom, false)
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
  })

  test('When 本地存储包含无效偏好值 Then 回退为默认打开改动面板', () => {
    const mockStorage = new Map<string, string>([[ON_DEMAND_OVERLAY_PREFERENCE_STORAGE_KEY, '"invalid-tab"']])
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => mockStorage.get(key) ?? null,
        setItem: (key: string, value: string) => { mockStorage.set(key, value) },
        removeItem: (key: string) => { mockStorage.delete(key) },
        clear: () => { mockStorage.clear() },
      },
    })
    const store = createStore()
    expect(store.get(onDemandOverlayPreferenceAtom)).toBe('changes')
    expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')
  })

  test('When 工作区已有文件并打开或切换浮层 Then 阅读中的工作区保持展开且活动文件不变', () => {
    const store = createFixture()
    const file: PreviewFile = { filePath: '/project/current.ts', previewOnly: true }
    openPreviewInStore(store, 'acceptance-session', file)
    const activeTab = store.get(agentDiffPanelTabAtom).get('acceptance-session')

    store.set(toggleOnDemandOverlayAtom, 'files')
    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
    expect(store.get(activeOnDemandOverlayAtom)).toBe('files')
    expect(store.get(agentDiffPanelTabAtom).get('acceptance-session')).toBe(activeTab)

    store.set(toggleOnDemandOverlayAtom, 'changes')
    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
    expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')
    expect(store.get(agentDiffPanelTabAtom).get('acceptance-session')).toBe(activeTab)
  })

  test('When 文件浮层选择具体文件 Then 真正创建文件预览并关闭浮层', () => {
    const store = createFixture()
    const file: PreviewFile = { filePath: '/project/src/index.ts', previewOnly: true, readOnly: true }
    store.set(toggleOnDemandOverlayAtom, 'files')
    store.set(openInBigPanelAtom, { tab: 'files', target: file })

    expect(store.get(previewFileMapAtom).get('acceptance-session')).toEqual(file)
    expect(store.get(previewFilesMapAtom).get('acceptance-session')).toEqual([file])
    expect(store.get(agentDiffPanelTabAtom).get('acceptance-session')).toBe(getPreviewSidePanelTab(getPreviewFileId(file)))
    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
  })

  test('When 改动浮层选择含仓库归属的文件 Then diff 目标的 gitRoot 与 baseRef 不丢失', () => {
    const store = createFixture()
    const file: PreviewFile = { filePath: 'src/index.ts', dirPath: '/worktree', gitRoot: '/worktree', baseRef: 'origin/main' }
    store.set(toggleOnDemandOverlayAtom, 'changes')
    store.set(openInBigPanelAtom, { tab: 'changes', target: file })

    expect(store.get(previewFileMapAtom).get('acceptance-session')).toEqual(file)
    expect(store.get(agentDiffPanelTabAtom).get('acceptance-session')).toBe(getPreviewSidePanelTab(getPreviewFileId(file)))
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
  })

  test('When 聊天文件链接调用原有 openPreviewInStore Then 大面板打开且 S1 同步关闭', () => {
    const store = createFixture()
    store.set(toggleOnDemandOverlayAtom, 'files')
    openPreviewInStore(store, 'acceptance-session', { filePath: '/project/notes.md', previewOnly: true })

    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
    expect(store.get(previewFileMapAtom).get('acceptance-session')?.filePath).toBe('/project/notes.md')
  })

  test('When 既有组件入口打开工作区 Then 不会残留与 S2 并存的 S1', () => {
    const store = createFixture()
    store.set(toggleOnDemandOverlayAtom, 'changes')
    store.set(openWorkspaceComponentAtom, 'markdown')

    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
    expect(store.get(activeOnDemandOverlayAtom)).toBe(null)
  })
})
