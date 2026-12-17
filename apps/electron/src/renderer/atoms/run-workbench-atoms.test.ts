import { describe, expect, test } from 'bun:test'
import { createStore } from 'jotai'
import {
  agentSessionStreamingStateAtomFamily, agentDiffPanelTabAtom, currentAgentSessionIdAtom,
  currentSessionSidePanelOpenAtom,
} from './agent-atoms'
import { activeOnDemandOverlayAtom, toggleOnDemandOverlayAtom } from './on-demand-panel-atoms'
import { commandPreviewsAtomFamily, recordRunWorkbenchMessageAtom, runSelectionAtomFamily, showRunWorkbenchAtom } from './run-workbench-atoms'
import { activeTabIdAtom, tabsAtom } from './tab-atoms'
import { readToolResult } from '../lib/read-tool-result'

function fixture() {
  const store = createStore()
  for (const id of ['A', 'B']) {
    store.set(agentSessionStreamingStateAtomFamily(id), { running: true, startedAt: 100, runGeneration: 1 })
  }
  store.set(currentAgentSessionIdAtom, 'A')
  const show = (sessionId: string) => store.set(showRunWorkbenchAtom, {
    sessionId, command: 'printf test', toolName: 'Bash', toolId: 'same-id', streaming: true, result: null,
  })
  const preview = (sessionId: string, text: string, id = 'same-id') => store.set(recordRunWorkbenchMessageAtom, {
    sessionId, message: { type: 'tool_progress', tool_name: 'Bash', tool_use_id: id, parent_tool_use_id: null, command_output: text },
  })
  const finish = (sessionId: string, text: string, code: number) => store.set(recordRunWorkbenchMessageAtom, {
    sessionId, message: { type: 'user', parent_tool_use_id: null, message: { content: [
      { type: 'tool_result', tool_use_id: 'same-id', content: text, exit_code: code, is_error: code !== 0 },
    ] } },
  })
  return { store, show, preview, finish }
}

describe('Given 工作台仅消费既有事件', () => {
  test('When 冷启动首个会话已恢复但侧栏指针为空 Then 正确打开详情，嵌套的其他会话不能抢占', () => {
    const { store, show } = fixture()
    store.set(currentAgentSessionIdAtom, null)
    store.set(tabsAtom, [{ id: 'A', sessionId: 'A', title: 'A', type: 'agent' }])
    store.set(activeTabIdAtom, 'A')
    show('B')
    expect(store.get(currentAgentSessionIdAtom)).toBeNull()
    show('A')
    expect(store.get(currentAgentSessionIdAtom)).toBe('A')
    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
    expect(store.get(agentDiffPanelTabAtom).get('A')).toBe('run-workbench')
  })

  test('When 收起、切换到同 ID 的另一会话、原会话失败 Then 结果隔离且不抢焦点', () => {
    const { store, show, preview, finish } = fixture()
    preview('A', 'a')
    show('A')
    expect(store.get(agentDiffPanelTabAtom).get('A')).toBe('run-workbench')
    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
    store.set(toggleOnDemandOverlayAtom, 'changes')
    expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')
    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
    store.set(currentSessionSidePanelOpenAtom, false)
    store.set(currentAgentSessionIdAtom, 'B')
    show('A')
    expect(store.get(agentDiffPanelTabAtom).get('B')).toBeUndefined()
    show('B')
    preview('B', 'b')
    finish('A', 'a failed', 7)
    expect(store.get(runSelectionAtomFamily('A'))?.result).toEqual({ result: 'a failed', exitCode: 7, isError: true })
    expect(store.get(runSelectionAtomFamily('B'))?.result).toBeNull()
    expect(store.get(commandPreviewsAtomFamily('B'))?.outputs.get('same-id')).toBe('b')
    expect(store.get(currentAgentSessionIdAtom)).toBe('B')
    finish('B', 'ok', 0)
    expect(store.get(runSelectionAtomFamily('B'))?.result?.exitCode).toBe(0)
    store.set(currentAgentSessionIdAtom, 'A')
    expect(store.get(currentSessionSidePanelOpenAtom)).toBe(false)
    store.set(currentSessionSidePanelOpenAtom, true)
    expect(store.get(runSelectionAtomFamily('A'))?.result?.result).toBe('a failed')
  })

  test('When 多次重连、快照重复或同毫秒新一轮 Then 不累加、终态不可回退且代际隔离', () => {
    const { store, show, preview, finish } = fixture()
    show('A')
    for (let i = 0; i < 100; i++) preview('A', 'snapshot-' + i, 'id-' + i)
    for (let i = 0; i < 50; i++) preview('A', 'latest')
    const outputs = store.get(commandPreviewsAtomFamily('A'))?.outputs
    expect(outputs?.size).toBeLessThanOrEqual(16)
    expect(outputs?.get('same-id')).toBe('latest')
    store.set(agentSessionStreamingStateAtomFamily('A'), { running: true, runGeneration: 2, startedAt: 100 })
    finish('A', 'new run', 0)
    expect(store.get(runSelectionAtomFamily('A'))?.result).toBeNull()
    show('A')
    preview('A', 'last real output')
    finish('A', '', 7)
    finish('A', 'stale', 0)
    expect(store.get(runSelectionAtomFamily('A'))?.result).toEqual({ result: 'last real output', exitCode: 7, isError: true })
    expect(store.get(commandPreviewsAtomFamily('A'))).toBeNull()
  })

  test('When 旧记录只有 is_error 或纯文本 Then 不猜退出码', () => {
    for (const isError of [true, false]) {
      const result = readToolResult('t', [{ type: 'user', parent_tool_use_id: null, message: { content: [
        { type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'exit code 7' }], is_error: isError },
      ] } }])
      expect(result).toEqual({ result: 'exit code 7', isError })
      expect(result?.exitCode).toBeUndefined()
    }
  })
})
