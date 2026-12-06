import type { SDKMessage } from '@carpus/shared'

interface SessionMessagesCacheLimits {
  maxBytes: number
  maxSessions: number
}

const DEFAULT_LIMITS: SessionMessagesCacheLimits = { maxBytes: 16 * 1024 * 1024, maxSessions: 20 }
const messageWeights = new WeakMap<SDKMessage, number>()
const snapshotWeights = new WeakMap<SDKMessage[], number>()

/** 估算 JSON 消息树的内存权重。避免 stringify 大字符串，也不强引用已释放的消息。 */
function estimateValue(value: unknown): number {
  if (typeof value === 'string') return 24 + value.length * 2
  if (typeof value !== 'object' || value === null) return 8
  let bytes = 32
  if (Array.isArray(value)) {
    for (const item of value) bytes += 8 + estimateValue(item)
  } else {
    const record = value as Record<string, unknown>
    for (const key of Object.keys(record)) bytes += 24 + key.length * 2 + estimateValue(record[key])
  }
  return bytes
}

export function estimateSessionMessagesBytes(messages: SDKMessage[]): number {
  const previous = snapshotWeights.get(messages)
  if (previous !== undefined) return previous
  let bytes = 32
  for (const message of messages) {
    if (typeof message !== 'object' || message === null) {
      bytes += 16
      continue
    }
    let weight = messageWeights.get(message)
    if (weight === undefined) {
      weight = estimateValue(message)
      messageWeights.set(message, weight)
    }
    bytes += 8 + weight
  }
  snapshotWeights.set(messages, bytes)
  return bytes
}

export function setSessionMessagesCache(
  previous: Map<string, SDKMessage[]>,
  sessionId: string,
  messages: SDKMessage[],
  { maxBytes, maxSessions }: SessionMessagesCacheLimits = DEFAULT_LIMITS,
): Map<string, SDKMessage[]> {
  const bytes = estimateSessionMessagesBytes(messages)
  if (bytes > maxBytes && !previous.has(sessionId)) return previous
  const next = new Map(previous)
  next.delete(sessionId)
  // 快照必须完整：超预算时仅当前视图使用，不把截短历史伪装成完整缓存。
  if (bytes > maxBytes) return next
  next.set(sessionId, messages)
  let total = bytes
  for (const [id, snapshot] of next) if (id !== sessionId) total += estimateSessionMessagesBytes(snapshot)
  for (const [id, snapshot] of next) {
    if (next.size <= maxSessions && total <= maxBytes) break
    next.delete(id)
    total -= estimateSessionMessagesBytes(snapshot)
  }
  return next
}
