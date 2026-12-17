import * as React from 'react'
import { useAtomValue } from 'jotai'
import { allPendingPermissionRequestsAtom } from '@/atoms/agent-atoms'
import { useMessageSessionId } from '@/components/ai-elements/message'
import { getToolExecutionPresentation } from '@/lib/tool-execution-presentation'
import type { SDKMessage } from '@carpus/shared'
import { readToolResult, type ToolResultData } from '@/lib/read-tool-result'

export function useToolResult(toolUseId: string, allMessages: SDKMessage[]): ToolResultData | null {
  return React.useMemo(() => readToolResult(toolUseId, allMessages), [toolUseId, allMessages])
}

/** 工具卡与时间线共享结果证据，避免状态判定出现分歧。 */
export function useToolExecution(toolUseId: string, allMessages: SDKMessage[], isStreaming?: boolean) {
  const result = useToolResult(toolUseId, allMessages)
  const sessionId = useMessageSessionId()
  const pendingPermissions = useAtomValue(allPendingPermissionRequestsAtom)
  const pendingApproval = sessionId !== undefined && pendingPermissions.get(sessionId)
    ?.some((request) => request.toolUseId === toolUseId)
  const presentation = getToolExecutionPresentation({
    result,
    isStreaming,
    approval: pendingApproval ? 'pending' : undefined,
  })
  return { result, presentation }
}
