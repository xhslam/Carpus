import type { AgentDelegationStatus, AgyTaskStatus, SDKMessage, SDKUserMessage } from '@carpus/shared'

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell', 'TerminalExecute'])
const AGY_TOOLS = new Set(['AgyStart', 'AgyRead', 'AgyWait', 'AgyStop', 'AgyList'])
const DELEGATION_TOOLS = new Set([
  'mcp__collaboration__delegate_agent', 'mcp__collaboration__delegate_agents',
  'mcp__collaboration__list_delegations', 'mcp__collaboration__wait_for_delegations',
  'mcp__collaboration__get_delegation_results', 'mcp__collaboration__stop_delegation',
  'mcp__collaboration__stop_delegations',
])
const TASK_STATUS: Record<AgyTaskStatus | AgentDelegationStatus, string> = {
  starting: '正在启动', running: '运行中', completed: '已结束', failed: '失败',
  stopping: '正在停止', cancelled: '已取消', timed_out: '已超时', interrupted: '已中断',
}

export interface TurnAcceptanceTask {
  kind: 'agy' | 'delegation'
  id: string
  childSessionId?: string
  title: string
  statusLabel: string
}

export interface TurnAcceptance {
  fileReceipts: number
  plan?: 'approved' | 'unverified'
  commands: { returned: number; errors: number; unobserved: number }
  tasks: TurnAcceptanceTask[]
}

interface CallRecord {
  name: string
  runtimeSessionId?: string
  result?: { error?: boolean; details: unknown }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

/**
 * 只消费本轮父消息，先配对真实 tool_use / tool_result，再读产品工具的结构化 details。
 * 不从正文、命令输出或项目级 Git 状态推断测试通过、文件归属或子代理完成。
 */
export function selectTurnAcceptance(turnMessages: readonly SDKMessage[], sessionId: string): TurnAcceptance | null {
  if (!sessionId) return null
  const calls = new Map<string, CallRecord>()
  const ambiguousIds = new Set<string>()
  const observations: { id: string; call: CallRecord }[] = []
  // 先收集发生顺序；多条调用/回执复用同一 ID 则不当作证据。
  for (const message of turnMessages) {
    if ((message.type !== 'assistant' && message.type !== 'user') || message.parent_tool_use_id) continue
    const blocks = asRecord(message.message)?.content
    if (!Array.isArray(blocks)) continue
    if (message.type === 'assistant') {
      for (const block of blocks) {
        const value = asRecord(block)
        const id = text(value?.id)
        const name = text(value?.name)
        if (value?.type !== 'tool_use' || !id || !name) continue
        if (calls.has(id)) ambiguousIds.add(id)
        else calls.set(id, { name, runtimeSessionId: message.session_id })
      }
    } else {
      const results = blocks.map(asRecord).filter(block => block?.type === 'tool_result')
      for (const block of results) {
        const value = block
        const id = text(value?.tool_use_id)
        if (!id) continue
        const call = calls.get(id)
        // Pi session_id 不用于授权；此处只将其作为转录配对的附加边界。
        if (!call || call.runtimeSessionId !== message.session_id) continue
        if (call.result) {
          ambiguousIds.add(id)
          continue
        }
        call.result = {
          error: typeof value?.is_error === 'boolean' ? value.is_error : undefined,
          details: results.length === 1 ? (message as SDKUserMessage).tool_use_result : undefined,
        }
        observations.push({ id, call })
      }
    }
  }

  const commands = { returned: 0, errors: 0, unobserved: 0 }
  let fileReceipts = 0
  let plan: TurnAcceptance['plan']
  const tasks = new Map<string, TurnAcceptanceTask>()
  for (const [id, { name, result }] of calls) {
    const valid = !ambiguousIds.has(id)
    if (FILE_TOOLS.has(name) && valid && result?.error === false) fileReceipts++
    if (COMMAND_TOOLS.has(name)) {
      if (!valid || result?.error === undefined) commands.unobserved++
      else if (result.error) commands.errors++
      else commands.returned++
    }
    if (name === 'ExitPlanMode') {
      plan = valid && result?.error === false && asRecord(result.details)?.approved === true ? 'approved' : 'unverified'
    }
  }

  // 只有本轮明确创建的任务才纳入。仅列出或等待到旧任务不改变其归属。
  function observeTask(kind: TurnAcceptanceTask['kind'], value: unknown, creates: boolean): void {
    const record = asRecord(value)
    const id = text(kind === 'agy' ? record?.id : record?.delegationId)
    const owner = kind === 'agy' ? record?.sessionId : record?.parentSessionId
    if (!id || !/^[\w-]{1,128}$/.test(id) || owner !== sessionId) return
    const key = kind + ':' + id
    const before = tasks.get(key)
    if (!before && !creates) return
    const childSessionId = kind === 'delegation' ? text(record?.childSessionId) : undefined
    if (kind === 'delegation' && (!childSessionId || (before && before.childSessionId !== childSessionId))) return
    const status = text(record?.status)
    tasks.set(key, {
      id, kind, childSessionId,
      title: (text(record?.title) ?? before?.title ?? (kind === 'agy' ? '外部任务' : '子会话')).slice(0, 120),
      statusLabel: status && Object.hasOwn(TASK_STATUS, status)
        ? TASK_STATUS[status as keyof typeof TASK_STATUS] : '状态未核实',
    })
  }

  for (const { id, call: { name, result } } of observations) {
    if (ambiguousIds.has(id) || result?.error !== false) continue
    const details = asRecord(result.details)
    if (AGY_TOOLS.has(name)) {
      observeTask('agy', details?.task, name === 'AgyStart')
      if (name === 'AgyList' && Array.isArray(details?.tasks)) {
        for (const task of details.tasks) observeTask('agy', task, false)
      }
    } else if (DELEGATION_TOOLS.has(name)) {
      observeTask('delegation', details?.delegation, name === 'mcp__collaboration__delegate_agent')
      if (Array.isArray(details?.delegations)) {
        for (const task of details.delegations) {
          observeTask('delegation', task, name === 'mcp__collaboration__delegate_agents')
        }
      }
    }
  }

  if (!fileReceipts && !plan && !tasks.size && !commands.returned && !commands.errors && !commands.unobserved) return null
  return { fileReceipts, plan, commands, tasks: [...tasks.values()] }
}
