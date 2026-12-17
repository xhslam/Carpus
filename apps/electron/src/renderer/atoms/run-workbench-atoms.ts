import { atom } from 'jotai'
import { atomFamily } from 'jotai-family'
import type { SDKMessage, SDKUserMessage } from '@carpus/shared'
import { readToolResult, type ToolResultData } from '@/lib/read-tool-result'
import {
  agentSessionStreamingStateAtomFamily, currentAgentSessionIdAtom, type AgentStreamState,
} from './agent-atoms'
import { activeTabAtom } from './tab-atoms'
import { openInBigPanelAtom } from './on-demand-panel-atoms'

type Run = Pick<AgentStreamState, 'startedAt' | 'runGeneration'>
interface Selection {
  toolId: string
  command: string
  toolName: string
  result: ToolResultData | null
  run?: Run
}

export function sameCommandRun(a?: Run, b?: Run): boolean {
  if (!a || !b) return false
  if (a.runGeneration != null && b.runGeneration != null) return a.runGeneration === b.runGeneration
  return a.startedAt != null && a.startedAt === b.startedAt
}

// 工作台是视图，不是命令的 owner。只保留选中项和本轮在途命令的最新快照。
export const runSelectionAtomFamily = atomFamily((_sessionId: string) => atom<Selection | null>(null))
export const commandPreviewsAtomFamily = atomFamily((_sessionId: string) =>
  atom<{ run: Run; outputs: Map<string, string> } | null>(null))

export const showRunWorkbenchAtom = atom(null, (get, set, input: Omit<Selection, 'run'> & {
  sessionId: string
  streaming?: boolean
}) => {
  const { sessionId, streaming, ...selected } = input
  // 冷启动恢复的首个 Agent 标签可能尚未同步侧栏指针；只允许前台会话显式修复它。
  const active = get(activeTabAtom)
  const current = get(currentAgentSessionIdAtom)
  if (!selected.toolId || (active ? active.type !== 'agent' || active.sessionId !== sessionId : current !== sessionId)) return
  if (current !== sessionId) set(currentAgentSessionIdAtom, sessionId)
  const state = get(agentSessionStreamingStateAtomFamily(sessionId))
  const run = streaming && !selected.result && state
    ? { startedAt: state.startedAt, runGeneration: state.runGeneration } : undefined
  set(runSelectionAtomFamily(sessionId), { ...selected, run })
  set(openInBigPanelAtom, { tab: 'run-workbench' })
})

/** 仅投影已通过全局监听器代际校验的事件。收起面板和重新订阅均不向运行时发请求。 */
export const recordRunWorkbenchMessageAtom = atom(null, (get, set, { sessionId, message }: {
  sessionId: string
  message: SDKMessage
}) => {
  const state = get(agentSessionStreamingStateAtomFamily(sessionId))
  if (!state || (state.startedAt == null && state.runGeneration == null)) return
  const previewsAtom = commandPreviewsAtomFamily(sessionId)
  const previews = get(previewsAtom)
  const current = previews && sameCommandRun(previews.run, state) ? previews.outputs : undefined
  if (message.type === 'tool_progress' && typeof message.command_output === 'string'
    && typeof message.tool_use_id === 'string') {
    const outputs = new Map(current)
    outputs.delete(message.tool_use_id)
    outputs.set(message.tool_use_id, message.command_output)
    // 极端并发或意外中止也要有界；一般在 tool_result 到达时即回收。
    if (outputs.size > 16) outputs.delete(outputs.keys().next().value!)
    set(previewsAtom, { run: { startedAt: state.startedAt, runGeneration: state.runGeneration }, outputs })
    return
  }
  if (message.type !== 'user') return
  const selectedAtom = runSelectionAtomFamily(sessionId)
  const selected = get(selectedAtom)
  if (selected && !selected.result && sameCommandRun(selected.run, state)) {
    const result = readToolResult(selected.toolId, [message])
    if (result) set(selectedAtom, { ...selected, result: { ...result, result: result.result || current?.get(selected.toolId) } })
  }
  if (!current || !previews) return
  const blocks = (message as SDKUserMessage).message?.content
  if (!Array.isArray(blocks)) return
  const remaining = new Map(current)
  for (const block of blocks) {
    if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') remaining.delete(block.tool_use_id)
  }
  if (remaining.size !== current.size) set(previewsAtom, remaining.size ? { ...previews, outputs: remaining } : null)
})
