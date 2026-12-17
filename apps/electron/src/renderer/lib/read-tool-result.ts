import type { SDKMessage, SDKToolResultBlock, SDKUserMessage } from '@carpus/shared'

export interface ToolResultData {
  result?: string
  isError?: boolean
  exitCode?: number
}

/** 在 allMessages 中查找匹配 toolUseId 的工具结果 */
export function readToolResult(toolUseId: string, allMessages: SDKMessage[]): ToolResultData | null {
  if (!toolUseId) return null
  for (const msg of allMessages) {
    if (msg.type !== 'user') continue
    const userMsg = msg as SDKUserMessage
    const contentBlocks = userMsg.message?.content
    if (!Array.isArray(contentBlocks)) continue

    for (const block of contentBlocks) {
      if (block.type === 'tool_result') {
        const resultBlock = block as SDKToolResultBlock
        if (resultBlock.tool_use_id === toolUseId) {
          let result: string | undefined
          if (typeof resultBlock.content === 'string') {
            result = resultBlock.content
          } else if (Array.isArray(resultBlock.content)) {
            result = (resultBlock.content as Array<{ type: string; text?: string }>)
              .filter((c) => c.type === 'text' && typeof c.text === 'string')
              .map((c) => c.text)
              .join('\n')
          }
          return {
            result,
            isError: resultBlock.is_error,
            ...(Number.isSafeInteger(resultBlock.exit_code) && { exitCode: resultBlock.exit_code }),
          }
        }
      }
    }
  }
  return null
}
