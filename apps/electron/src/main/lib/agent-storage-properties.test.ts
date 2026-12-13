import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSendOutboxEntry, AgentSessionMeta, SDKUserMessage } from '@carpus/shared'
import * as paths from './config-paths'
import * as sessions from './agent-session-manager'
import { AgentSendOutbox, readPersistedOutboxUserIds } from './agent-send-outbox'
import { AgentSendOutboxRecovery } from './agent-send-outbox-recovery'

let root: string
let previous: string | undefined
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'carpus-storage-props-'))
  previous = paths.setConfigHomeForTest(root)
})
afterEach(() => {
  paths.setConfigHomeForTest(previous)
  rmSync(root, { recursive: true, force: true })
})

const meta = (id: string): AgentSessionMeta => ({ id, title: id, workspaceId: 'w', createdAt: 1, updatedAt: 1 })
const user = (uuid: string): SDKUserMessage => ({
  type: 'user', uuid, message: { content: [{ type: 'text', text: '🚀分行\n汉字\r\n' + uuid }] }, parent_tool_use_id: null,
})

function seed(records: AgentSessionMeta[], path = paths.getAgentSessionsIndexPath()) {
  writeFileSync(path, JSON.stringify({ version: 2, openAIThinkingDefaultEnabledMigrationCompleted: true, sessions: records }))
  return path
}

function checkViews(records: AgentSessionMeta[]) {
  const sorted = records.slice().sort((a, b) => b.updatedAt - a.updatedAt)
  const archived = sorted.filter((s) => s.archived && !s.isDraft)
  expect(sessions.listAgentSessions()).toEqual(sorted)
  expect(sessions.listActiveAgentSessions()).toEqual(sorted.filter((s) => !s.archived))
  expect(sessions.countArchivedAgentSessions()).toBe(archived.length)
  expect(sessions.listArchivedAgentSessions()).toEqual(archived)
  expect(sessions.countArchivedAgentSessions()).toBe(archived.length)
  for (const id of new Set([...records.map((s) => s.id), 'missing'])) {
    expect(sessions.getAgentSessionMeta(id)).toEqual(records.find((s) => s.id === id))
  }
}

describe('Given 会话存储的磁盘真值与派生视图', () => {
  test('When 穷举归档、草稿、置顶、星标和时间并列 Then 排序稳定、草稿不被误归档、重读与磁盘一致', () => {
    const records = Array.from({ length: 32 }, (_, bits) => ({
      ...meta('s-' + bits), archived: !!(bits & 1), isDraft: !!(bits & 2),
      pinned: !!(bits & 4), starred: !!(bits & 8), updatedAt: bits & 16 ? Date.now() : 1,
      piEntryBindings: { original: 'entry-' + bits },
    }))
    const file = seed(records)
    checkViews(records)
    sessions.listAgentSessions().reverse()
    sessions.listActiveAgentSessions().splice(0)
    sessions.listArchivedAgentSessions().pop()
    checkViews(records)
    expect(sessions.autoArchiveAgentSessions(1)).toBe(2)
    for (const s of records) if (!s.isDraft && !s.pinned && s.updatedAt === 1) s.archived = true
    for (const s of records.filter((s) => s.archived && !s.isDraft)) {
      s.starred = !s.starred
      sessions.updateAgentSessionMeta(s.id, { starred: s.starred })
    }
    checkViews(records)
    expect(JSON.parse(readFileSync(file, 'utf8')).sessions).toEqual(records)
  })

  test('When 配置根切换或索引等长等时间原子替换 Then 绝不沿用另一份会话和绑定', () => {
    for (const home of ['A', 'B']) {
      const dir = join(root, home)
      mkdirSync(dir)
      paths.setConfigHomeForTest(dir)
      const file = paths.getAgentSessionsIndexPath()
      for (const variant of ['1', '2']) {
        const id = home + variant
        const records = [{ ...meta(id), piEntryBindings: { bound: id } }, { ...meta(id), title: 'duplicate' }]
        const next = seed(records, file + '.next')
        utimesSync(next, 1700000000, 1700000000)
        renameSync(next, file)
        checkViews(records)
      }
    }
  })

  test('When 更新、删除、归档原子写入分别失败 Then 后续读取和重试不能夹带未提交的变更', () => {
    const records = [meta('a'), meta('b')]
    const file = seed(records)
    checkViews(records)
    const before = readFileSync(file)
    mkdirSync(file + '.tmp') // 真实写入失败，不依赖 chmod 或 mock
    for (const operation of [
      () => sessions.updateAgentSessionMeta('a', { title: 'not persisted' }),
      () => sessions.deleteAgentSession('a'),
      () => sessions.autoArchiveAgentSessions(1),
    ]) {
      expect(operation).toThrow('写入 Agent 会话索引失败')
      expect(readFileSync(file)).toEqual(before)
      checkViews(records)
    }
    rmSync(file + '.tmp', { recursive: true })
    sessions.updateAgentSessionMeta('b', { starred: true })
    expect(JSON.parse(readFileSync(file, 'utf8')).sessions).toEqual([records[0], { ...records[1], starred: true }])
  })

  test('When 新旧格式交错追写多字节、空白、缺失换行的记录 Then 保留全部原字节和消息顺序', async () => {
    const id = 'tail'
    seed([meta(id)])
    const file = paths.getAgentSessionMessagesPath(id)
    const old = { role: 'user' as const, id: 'legacy', content: '旧消息\n💡', createdAt: 1 }
    for (const initial of [user('first'), old]) for (const ending of ['', ' ', '\r', '\n', '\r\n', '\n\n']) {
      for (const mode of ['sdk', 'legacy']) {
        const prefix = JSON.stringify(initial) + ending
        writeFileSync(file, prefix)
        const added = mode === 'sdk' ? [user('new-1'), user('new-2')] : [old]
        if (mode === 'sdk') sessions.appendSDKMessages(id, [user('new-1'), user('new-2')])
        else sessions.appendAgentMessage(id, old)
        const raw = readFileSync(file, 'utf8')
        expect(raw.startsWith(prefix)).toBeTrue()
        expect(raw.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))).toEqual([initial, ...added])
        expect(await sessions.readAgentSessionSDKMessagesForDisplay(id)).toEqual(sessions.getAgentSessionSDKMessages(id))
        expect(sessions.getAgentSessionSDKMessages(id)).toHaveLength(1 + added.length)
      }
    }
    writeFileSync(file, '{"type":"user"')
    sessions.appendSDKMessages(id, [user('after-crash')])
    expect(readFileSync(file, 'utf8')).toBe('{"type":"user"\n' + JSON.stringify(user('after-crash')) + '\n')
    expect(() => readPersistedOutboxUserIds(file)).toThrow()
  })

  test('When 删除进行中或索引已移除 Then 任意迟到 SDK 与旧格式输出不能复活会话', () => {
    for (const deleting of [false, true]) {
      const id = 'late-' + deleting
      seed(deleting ? [meta(id)] : [])
      if (deleting) sessions.markAgentSessionDeleting(id)
      for (let n = 1; n <= 4; ++n) {
        sessions.appendSDKMessages(id, Array.from({ length: n }, (_, i) => user(String(i))))
        sessions.appendAgentMessage(id, { role: 'user', content: '迟到', id, createdAt: n })
        expect(existsSync(paths.getAgentSessionMessagesPath(id))).toBeFalse()
      }
    }
  })
})

function recoveryFixture() {
  const log = join(root, 'outbox.json')
  const history = join(root, 'history.jsonl')
  const outbox = new AgentSendOutbox(() => log)
  const state = { reads: 0, busy: false, queued: new Set<string>() }
  const recovery = new AgentSendOutboxRecovery({
    outbox,
    readAcceptedIds: () => { ++state.reads; return readPersistedOutboxUserIds(history) },
    isBusy: () => state.busy, queuedIds: () => state.queued, prepareRetryInput: (entry) => entry.input,
  })
  const entry: AgentSendOutboxEntry = {
    sessionId: 's', id: 'x', status: 'pending', createdAt: 1,
    draft: { text: '正文', html: '', attachments: [] },
    input: { sessionId: 's', queueMessageId: 'x', userMessageUuid: 'x', channelId: 'c', userMessage: '正文', dispatch: 'now', startedAt: 5 },
  }
  return { entry, state, recovery, log, history }
}

describe('Given 持久化发送恢复，展示不能代替接管证据', () => {
  test('When 日志缺失或合法为空 Then 只读检查不碰历史；发、重发、损坏日志均仍失败关闭', async () => {
    const { entry, state, recovery, log, history } = recoveryFixture()
    writeFileSync(history, '{broken')
    for (const empty of [false, true]) {
      if (empty) writeFileSync(log, '{"version":1,"entries":[]}')
      const previousReads = state.reads
      expect(recovery.list('s')).toEqual([])
      expect(state.reads).toBe(previousReads)
      expect(() => recovery.save(entry)).toThrow('损坏记录')
      await expect(recovery.retry({ sessionId: 's', messageId: 'x' }, async () => ({ disposition: 'started' }))).rejects.toThrow('损坏记录')
    }
    for (const broken of ['{', '{}', '{"version":1,"entries":[null]}', '{"version":2,"entries":[]}']) {
      writeFileSync(log, broken)
      expect(() => recovery.list('s')).toThrow()
      expect(readFileSync(log, 'utf8')).toBe(broken)
    }
  })

  test('When 穷举接管、排队、运行、迟到失败与主动停止 Then 只凭同一用户 UUID 清理，重启不丢草稿', () => {
    const { entry, state, recovery, log, history } = recoveryFixture()
    for (let mask = 0; mask < 32; ++mask) {
      const accepted = !!(mask & 1), queued = !!(mask & 2), busy = !!(mask & 4)
      const stopped = !!(mask & 8), stale = !!(mask & 16)
      state.busy = busy
      state.queued = new Set(queued ? ['x'] : [])
      writeFileSync(log, JSON.stringify({ version: 1, entries: [entry] }))
      const proof = accepted ? user('x') : { type: 'assistant', uuid: 'x' }
      writeFileSync(history, [proof, user('other')].map((record) => JSON.stringify(record)).join('\n'))
      recovery.markRunFailed({ sessionId: 's', messageId: 'x', startedAt: stale ? 4 : 5, stoppedByUser: stopped })
      const failed = !accepted && !queued && !stopped && !stale
      expect(recovery.list('s').map((e) => e.id)).toEqual(!accepted && !queued && (!busy || failed) ? ['x'] : [])
      const recovered = new AgentSendOutbox(() => log).list('s')
      expect(recovered.map((e) => e.status)).toEqual(accepted ? [] : [failed ? 'failed' : 'pending'])
      if (!accepted) expect(recovered[0]?.draft).toEqual(entry.draft)
    }
  })
})
