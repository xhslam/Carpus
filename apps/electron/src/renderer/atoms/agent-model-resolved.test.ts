import { describe, expect, test } from 'bun:test'
import { applyAgentEvent, type AgentStreamState } from './agent-atoms'

describe('Given 主进程回传本轮实际模型', () => {
  test('When 收到 model_resolved Then 记录实际模型且不覆盖用户所选模型', () => {
    const prev: AgentStreamState = { running: true, model: 'gpt-6.2-sol' }
    const next = applyAgentEvent(prev, { type: 'model_resolved', model: 'gpt-6.2-astra' })
    // 显示名依赖用户所选 modelId，不能被覆盖；但实际模型必须留痕供 UI 提示。
    expect(next.model).toBe('gpt-6.2-sol')
    expect(next.resolvedModel).toBe('gpt-6.2-astra')
  })

  test('When 运行中切换模型后再次回传 Then 更新为新模型', () => {
    const prev: AgentStreamState = { running: true, model: 'gpt-6.2-sol', resolvedModel: 'gpt-6.2-astra' }
    const next = applyAgentEvent(prev, { type: 'model_resolved', model: 'gpt-6.2-sol' })
    expect(next.resolvedModel).toBe('gpt-6.2-sol')
  })

  test('When 其他事件到达 Then 不清空已记录的实际模型', () => {
    const prev: AgentStreamState = { running: true, model: 'gpt-6.2-sol', resolvedModel: 'gpt-6.2-astra' }
    const next = applyAgentEvent(prev, { type: 'tool_start', toolName: 'Read', toolUseId: 'tool-1', input: {} })
    expect(next.resolvedModel).toBe('gpt-6.2-astra')
  })
})
