import { describe, expect, test } from 'bun:test'
import type { SDKMessage } from '@carpus/shared'
import { estimateSessionMessagesBytes, setSessionMessagesCache } from './session-message-cache'

const messages = (text: string) => [{ type: 'system', subtype: 'status', text }] as unknown as SDKMessage[]

describe('Given 后台会话消息缓存', () => {
  test('When 合计超出字节预算 Then 先驱逐最久未访问的完整快照', () => {
    const a = messages('甲'.repeat(40))
    const b = messages('乙'.repeat(40))
    const c = messages('丙'.repeat(40))
    const limits = { maxBytes: estimateSessionMessagesBytes(a) * 2, maxSessions: 20 }
    const previous = new Map([['a', a], ['b', b]])
    const next = setSessionMessagesCache(previous, 'c', c, limits)
    expect([...previous.keys()]).toEqual(['a', 'b'])
    expect([...next.keys()]).toEqual(['b', 'c'])
    expect(next.get('c')).toBe(c)
  })

  test('When 单个快照比预算更大 Then 不保存部分历史且保留其余快照', () => {
    const previous = new Map([['other', messages('正常')], ['big', messages('旧快照')]])
    const oversized = messages('新'.repeat(2_000))
    const next = setSessionMessagesCache(previous, 'big', oversized, { maxBytes: 1024, maxSessions: 20 })
    expect([...next.keys()]).toEqual(['other'])
    expect(oversized).toHaveLength(1)
  })

  test('When 更新一个已有条目 Then 更新 LRU 次序且快照内容不被修改', () => {
    const a = messages('a'), b = messages('b'), c = messages('c')
    const limits = { maxBytes: 4096, maxSessions: 2 }
    const previous = new Map([['a', a], ['b', b]])
    const touched = setSessionMessagesCache(previous, 'a', a, limits)
    const next = setSessionMessagesCache(touched, 'c', c, limits)
    expect([...next.keys()]).toEqual(['a', 'c'])
  })
})
