import { describe, expect, test } from 'bun:test'
import { groupIntoTurns, readSessionMessagesFromString, toTranscript } from './index'
import type { AssistantTurn } from './group'

const user = (text: string) => ({
  type: 'user',
  parent_tool_use_id: null,
  message: { content: [{ type: 'text', text }] },
})
const assistant = (id: string, text: string) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  uuid: id,
  message: { model: 'same-model', content: [{ type: 'text', text }] },
})
const result = { type: 'result', subtype: 'success', usage: { input_tokens: 10, output_tokens: 20 }, _durationMs: 100 }
const progress = { type: 'system', subtype: 'task_progress', task_id: 'background-note' }
const notice = { type: 'system', subtype: 'task_notification', task_id: 'background-note' }

const previous = assistant('a1', '第一轮答案')
const next = assistant('a2', '后台任务结束后的说明')

function parse(rows: object[]) {
  return groupIntoTurns(readSessionMessagesFromString(rows.map(row => JSON.stringify(row)).join('\n')))
}

function assistantTurns(rows: object[]): AssistantTurn[] {
  return parse(rows).filter((group): group is AssistantTurn => group.type === 'assistant-turn')
}

describe('会话转录：后台完成中的真正轮次边界', () => {
  test('Given 回合结束且有合法完成通知 When 无新用户输入并读回历史 Then 独立展示唤醒输出', () => {
    // 有限状态覆盖：终态 / 旧版省略状态 × 有无间隔进度 × 是否先显示压缩状态。
    for (const status of ['completed', 'failed', 'stopped', undefined] as const) {
      for (const progressEvents of [[], [progress], [progress, progress]]) {
        for (const compression of [[], [{ type: 'system', subtype: 'compact_boundary' }]]) {
          const rows = [user('初始问题'), previous, ...compression, result, ...progressEvents, { ...notice, status }, next]
          const turns = assistantTurns(rows)
          expect(turns.map(turn => turn.assistantMessages.map(msg => msg.uuid))).toEqual([['a1'], ['a2']])
          expect(turns[0]?.turnMessages.filter(row => row.type === 'result')).toEqual([result])
          expect(turns[0]?.inputMessage?.message).toEqual(user('初始问题').message)
          expect(turns[1]?.startsAfterWake).toBe(true)
          expect(turns[1]?.inputMessage).toBeUndefined()
          expect(toTranscript(parse(rows)).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual([
            '第一轮答案', '后台任务结束后的说明',
          ])
        }
      }
    }
  })

  test('Given 回合还活跃或没有合法完成通知 When 渲染相邻回复片段 Then 不误拆回合', () => {
    for (const middle of [
      [progress],
      [{ ...notice, status: 'completed' }],
      [result],
      [result, progress],
      [result, { ...notice, task_id: undefined }],
      [result, { ...notice, task_id: '  ' }],
      [result, { ...notice, status: 'running' }],
    ]) {
      const turns = assistantTurns([user('初始问题'), previous, ...middle, next])
      expect(turns.map(turn => turn.assistantMessages.map(msg => msg.uuid))).toEqual([['a1', 'a2']])
      expect(turns[0]?.startsAfterWake).toBeUndefined()
    }
  })

  test('Given 完成通知后用户又说话 When 读取历史 Then 新一轮归属于新输入', () => {
    const rows = [user('初始问题'), previous, result, notice, user('新问题'), next]
    const turns = assistantTurns(rows)
    expect(turns.map(turn => turn.inputMessage?.message)).toEqual([
      user('初始问题').message, user('新问题').message,
    ])
    expect(turns[1]?.startsAfterWake).toBeUndefined()
  })
})
