import type { AgentStreamEvent, SDKUserMessage } from '@carpus/shared'

/** 当前 run 的未落盘投影。完整 assistant 消息取代同 UUID 的增量。 */
export class AgentStreamReplay {
  private readonly events = new Map<string, AgentStreamEvent[]>()
  private readonly previews = new Map<string, Map<string, AgentStreamEvent>>()

  record(event: AgentStreamEvent): void {
    const { sessionId, payload } = event
    if (payload.kind === 'carpus_event' && ![
      'run_started', 'permission_request', 'permission_resolved', 'permission_mode_changed',
      'ask_user_request', 'ask_user_resolved', 'exit_plan_mode_request', 'exit_plan_mode_resolved',
      'enter_plan_mode', 'plan_mode_changed',
    ].includes(payload.event.type)) return
    let events = this.events.get(sessionId) ?? []
    if (payload.kind === 'sdk_message') {
      const message = payload.message as unknown as { type: string; uuid?: string; _partial?: boolean; isReplay?: boolean }
      if (message.isReplay) return
      const sdk = payload.message
      // 独立存放快照，避免每次输出都扫描或复制整轮转录。重连时先还原工具调用，再投影最新输出。
      if (sdk.type === 'tool_progress' && typeof sdk.command_output === 'string' && typeof sdk.tool_use_id === 'string') {
        const active = this.previews.get(sessionId) ?? new Map<string, AgentStreamEvent>()
        active.set(sdk.tool_use_id, event)
        this.previews.set(sessionId, active)
        return
      }
      if (sdk.type === 'user') {
        const active = this.previews.get(sessionId)
        const content = (sdk as SDKUserMessage).message?.content
        if (active && Array.isArray(content)) {
          for (const block of content) {
            if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') active.delete(block.tool_use_id)
          }
          if (!active.size) this.previews.delete(sessionId)
        }
      }
      if (message.type === 'assistant' && message.uuid && !message._partial) {
        events = events.filter(({ payload: previous }) => previous.kind !== 'sdk_delta' || previous.delta.uuid !== message.uuid)
      }
    }
    events.push(event)
    this.events.set(sessionId, events)
  }

  read(sessionId: string): AgentStreamEvent[] {
    const history = this.events.get(sessionId)?.slice() ?? []
    for (const event of this.previews.get(sessionId)?.values() ?? []) history.push(event)
    return history
  }

  clear(sessionId: string): void {
    this.events.delete(sessionId)
    this.previews.delete(sessionId)
  }
}
