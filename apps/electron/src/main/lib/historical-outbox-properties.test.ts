import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSendOutboxEntry } from '@carpus/shared'
import { AgentSendOutbox } from './agent-send-outbox'
import { AgentSendOutboxRecovery } from './agent-send-outbox-recovery'

function createEntry(sessionId: string, id: string, startedAt = 10): AgentSendOutboxEntry {
  const text = `草稿 ▸ ${id}`
  return {
    sessionId,
    id,
    createdAt: 1,
    status: 'pending',
    draft: { text, html: `<p>${text}</p>`, attachments: [] },
    input: {
      sessionId,
      queueMessageId: id,
      userMessageUuid: id,
      userMessage: text,
      channelId: 'fake-channel',
      dispatch: 'now',
      startedAt,
      permissionModeOverride: 'plan',
    },
  }
}

describe('Given 正式发件箱恢复路径和临时磁盘', () => {
  test('When 运行先失败、被接收、仍排队或手动停止 Then 重启只恢复有资格的失败快照', () => {
    const dir = mkdtempSync(join(tmpdir(), 'carpus-outbox-property-'))
    const path = (id: string) => join(dir, `${id}.json`)
    const outbox = new AgentSendOutbox(path)
    try {
      let index = 0
      for (const stopped of [false, true]) {
        for (const accepted of [false, true]) {
          for (const queued of [false, true]) {
            for (const startedAt of [8, 10, 12, undefined]) {
              for (const found of [false, true]) {
                index += 1
                const sessionId = `session-${index}`
                const target = createEntry(sessionId, 'target')
                const unrelated = createEntry(sessionId, 'unrelated')
                if (found) outbox.save(target)
                outbox.save(unrelated)
                const recovery = new AgentSendOutboxRecovery({
                  outbox,
                  readAcceptedIds: () => new Set(accepted ? [target.id] : []),
                  queuedIds: () => new Set(queued ? [target.id] : []),
                  isBusy: () => false,
                  prepareRetryInput: (entry) => entry.input,
                })

                recovery.markRunFailed({
                  sessionId,
                  messageId: 'target',
                  ...(startedAt === undefined ? {} : { startedAt }),
                  stoppedByUser: stopped,
                  error: '离线时模型未接收草稿',
                })

                const restarted = new AgentSendOutbox(path).list(sessionId)
                const expected = !found || (!stopped && accepted)
                  ? [unrelated]
                  : !stopped && !queued && (startedAt === undefined || startedAt >= 10)
                    ? [{ ...target, status: 'failed' as const, error: '离线时模型未接收草稿' }, unrelated]
                    : [target, unrelated]
                expect(restarted, JSON.stringify({ stopped, accepted, queued, startedAt, found })).toEqual(expected)
              }
            }
          }
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('When 任意数量的恢复点击重叠 Then 只向模拟提交器派发一次稳定 ID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'carpus-outbox-repeat-property-'))
    try {
      const outbox = new AgentSendOutbox((id) => join(dir, `${id}.json`))
      for (let clicks = 1; clicks <= 12; clicks += 1) {
        const sessionId = `session-${clicks}`
        const entry = { ...createEntry(sessionId, 'stable'), status: 'failed' as const }
        outbox.save(entry)
        const accepted = new Set<string>()
        const recovery = new AgentSendOutboxRecovery({
          outbox,
          readAcceptedIds: () => accepted,
          queuedIds: () => new Set(),
          isBusy: () => false,
          prepareRetryInput: (item) => item.input,
        })
        const submitted: AgentSendOutboxEntry['input'][] = []
        const simulate = async (input: AgentSendOutboxEntry['input']) => {
          if (!input.userMessageUuid) throw new Error('恢复提交必须保留原始消息 ID')
          submitted.push(input)
          accepted.add(input.userMessageUuid)
          return { disposition: 'started' as const }
        }
        const replies = Array.from({ length: clicks }, () =>
          recovery.retry({ sessionId, messageId: entry.id }, simulate))
        expect(new Set(replies).size).toBe(1)
        expect(await Promise.all(replies)).toEqual(Array.from({ length: clicks }, () => ({ disposition: 'started' })))
        expect(submitted).toEqual([entry.input])
        expect(outbox.list(sessionId)).toEqual([])
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
