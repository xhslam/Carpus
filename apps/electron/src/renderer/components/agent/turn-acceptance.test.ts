import { describe, expect, test } from 'bun:test'
import type { SDKMessage } from '@carpus/shared'
import { selectTurnAcceptance } from './turn-acceptance'

const parent = 'carpus-parent'
const runtime = 'pi-runtime'

function call(id: string, name: string, options?: { runtimeId?: string; parentId?: string }): SDKMessage {
  return {
    type: 'assistant',
    session_id: options?.runtimeId ?? runtime,
    parent_tool_use_id: options?.parentId ?? null,
    message: { content: [{ type: 'tool_use', name, id, input: {} }] },
  }
}

function result(id: string, error: boolean | undefined, details?: unknown, options?: { runtimeId?: string; parentId?: string }): SDKMessage {
  return {
    type: 'user',
    session_id: options?.runtimeId ?? runtime,
    parent_tool_use_id: options?.parentId ?? null,
    message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: error, content: 'All tests passed. Edited all files.' }] },
    tool_use_result: details,
  }
}

describe('本轮验收证据', () => {
  test('Given 普通回复或只有其他轮的回执，Then 不显示卡片', () => {
    expect(selectTurnAcceptance([{
      type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: '所有测试通过。' }] },
    }, result('previous-turn', false)], parent)).toBeNull()
    expect(selectTurnAcceptance([call('one', 'Bash'), result('one', false)], '')).toBeNull()
  })

  test('Given 文件工具和命令分别成功、失败或缺失，Then 区分回执且不推断测试通过', () => {
    const evidence = selectTurnAcceptance([
      call('write', 'Write'), result('write', false),
      call('edit', 'Edit'), result('edit', undefined),
      call('failed-edit', 'MultiEdit'), result('failed-edit', true),
      call('pending', 'NotebookEdit'),
      call('test', 'Bash'), result('test', false, { exit_code: 0 }),
      call('wrong', 'PowerShell'), result('wrong', true),
      call('visible', 'TerminalExecute'), result('visible', false, { commandStarted: true }),
      call('missing', 'Bash'), result('missing', undefined),
      call('noresult', 'Bash'),
    ], parent)
    expect(evidence?.fileReceipts).toBe(1)
    expect(evidence?.commands).toEqual({ returned: 2, errors: 1, unobserved: 2 })
    expect(evidence?.tasks).toEqual([])
  })

  test('Given 旧回执、子消息和不同 Pi 会话复用 ID，Then 都不能成为当前父轮证据', () => {
    // 在各个无权/未归属位置插入声称通过的结果；有效 edit 始终不受污染。
    const foreign = [
      result('edit', false, undefined, { runtimeId: 'another-pi' }),
      result('edit', false, undefined, { parentId: 'nested' }),
      call('edit', 'Write', { parentId: 'nested' }),
      result('other-turn', false),
    ]
    const good = [call('edit', 'Edit'), result('edit', false)]
    for (const message of foreign) {
      for (let i = 0; i <= good.length; i++) {
        const messages = [...good.slice(0, i), message, ...good.slice(i)]
        expect(selectTurnAcceptance(messages, parent)?.fileReceipts).toBe(1)
      }
    }
    expect(selectTurnAcceptance([
      result('before', false), call('before', 'Edit'),
      call('foreign', 'Write'), result('foreign', false, undefined, { runtimeId: 'another-pi' }),
      call('duplicate', 'MultiEdit'), call('duplicate', 'MultiEdit'), result('duplicate', false),
      call('duplicate-result', 'Write'), result('duplicate-result', false), result('duplicate-result', false),
    ], parent)).toBeNull()
  })

  test('Given 同一 Carpus 会话的外部任务本轮创建、等待、超时，Then 不引入旧任务或同名异会话', () => {
    const makeTask = (id: string, sessionId = parent, status = 'running') => ({ id, sessionId, status, title: '检查' })
    const evidence = selectTurnAcceptance([
      call('list', 'AgyList'), result('list', false, { tasks: [makeTask('old')] }),
      call('wrong-owner', 'AgyStart'), result('wrong-owner', false, { task: makeTask('same', 'carpus-other', 'completed') }),
      call('start', 'AgyStart'), result('start', false, { task: makeTask('same') }),
      call('wait', 'AgyWait'), result('wait', false, { task: makeTask('same', parent, 'timed_out'), status: 'completed' }),
      call('forged', 'AgyRead'), result('forged', false, { task: makeTask('same', 'carpus-other', 'completed') }),
    ], parent)
    expect(evidence?.tasks).toEqual([{ id: 'same', kind: 'agy', title: '检查', statusLabel: '已超时' }])
  })

  test('Given 批量子任务与各自结果，Then 仅保留精确父会话、委派和子会话，成功收敛不覆盖子任务失败', () => {
    const delegate = (delegationId: string, childSessionId: string, status: string) => ({
      delegationId, childSessionId, status, parentSessionId: parent, title: '同名委派',
    })
    const evidence = selectTurnAcceptance([
      call('create', 'mcp__collaboration__delegate_agents'),
      result('create', false, { delegations: [delegate('one', 'child-1', 'running'), delegate('two', 'child-2', 'running')] }),
      call('wait', 'mcp__collaboration__wait_for_delegations'),
      result('wait', false, { status: 'completed', delegations: [
        delegate('one', 'child-1', 'failed'), delegate('two', 'different-child', 'completed'),
        delegate('previous-turn', 'child-3', 'completed'),
      ] }),
    ], parent)
    expect(evidence?.tasks).toEqual([
      { id: 'one', kind: 'delegation', childSessionId: 'child-1', title: '同名委派', statusLabel: '失败' },
      { id: 'two', kind: 'delegation', childSessionId: 'child-2', title: '同名委派', statusLabel: '运行中' },
    ])
  })

  test('Given 只有计划工具的明确批准回执，Then 仅记录批准，不拿请求或报错作依据', () => {
    expect(selectTurnAcceptance([call('plan', 'ExitPlanMode')], parent)?.plan).toBe('unverified')
    expect(selectTurnAcceptance([call('plan', 'ExitPlanMode'), result('plan', true, { approved: true })], parent)?.plan).toBe('unverified')
    expect(selectTurnAcceptance([call('plan', 'ExitPlanMode'), result('plan', false, { approved: true })], parent)?.plan).toBe('approved')
  })
})
