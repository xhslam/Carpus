import { describe, expect, test } from 'bun:test'
import { createLocalSearchRecords, searchLocalSessionMessages } from './session-message-search'

const inputs = [
  { messageId: 'old', role: 'assistant' as const, text: '旧回复：Unicode Ｃａｒｐｕｓ 测试' },
  { messageId: 'new', role: 'user' as const, text: '现在继续另一项任务' },
]

describe('Given 会话内搜索按需构建索引', () => {
  test('When 查询为空、过短或超长 Then 不扫描或索引历史', () => {
    const unavailable = () => { throw new Error('不应构建索引') }
    expect(searchLocalSessionMessages(unavailable, '').results).toEqual([])
    expect(searchLocalSessionMessages(unavailable, '旧').results).toEqual([])
    expect(searchLocalSessionMessages(unavailable, '旧'.repeat(257)).queryTooLong).toBe(true)
    expect(searchLocalSessionMessages(unavailable, '旧'.repeat(4097)).queryTooLong).toBe(true)
  })

  test('When 搜索旧正文 Then 与预建索引的定位、片段和字符偏移完全一致', () => {
    const eager = createLocalSearchRecords(inputs)
    const hits = searchLocalSessionMessages(() => createLocalSearchRecords(inputs), 'carpus 测试')
    expect(hits).toEqual(searchLocalSessionMessages(eager, 'carpus 测试'))
    expect(hits.results[0]?.messageId).toBe('old')
    expect(hits.results[0]?.matchLength).toBeGreaterThan(0)
  })
})
