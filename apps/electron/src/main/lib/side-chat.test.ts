import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setConfigHomeForTest, getAgentSessionMessagesPath } from './config-paths'
import { appendSDKMessages, createAgentSession, forkAgentSession, getAgentSessionMeta, getAgentContextRefs, getAgentSessionSDKMessages, listAgentSessions, updateAgentSessionMeta } from './agent-session-manager'
import { getReferencedMessagesForRef } from './conversation-reference/pi-tools'

test('Given 主线首轮还没有回复 When 创建多个独立侧聊 Then 已落盘输入冻结、主线不改、权限不扩大', async () => {
  const home = mkdtempSync(join(tmpdir(), 'carpus-side-chat-'))
  const old = setConfigHomeForTest(home)
  try {
    const source = createAgentSession('主任务', 'channel', undefined, 'gpt-4o-mini')
    appendSDKMessages(source.id, [{ type: 'user', uuid: 'first', parent_tool_use_id: null, message: { content: '主线初始任务' } }])
    const before = readFileSync(getAgentSessionMessagesPath(source.id))
    const beforeMeta = getAgentSessionMeta(source.id)
    const sides = await Promise.all(Array.from({ length: 3 }, () => forkAgentSession({ sessionId: source.id, sideChat: true })))
    expect(new Set(sides.map(s => s.id)).size).toBe(3)
    expect(getAgentSessionMeta(source.id)).toEqual(beforeMeta)
    expect(readFileSync(getAgentSessionMessagesPath(source.id))).toEqual(before)
    appendSDKMessages(source.id, [{ type: 'user', uuid: 'later', parent_tool_use_id: null, message: { content: '后续独立更新' } }])
    for (const side of sides) {
      expect(side.sideChat).toBe(true)
      expect(side.explorationSourceMessageId).toBe('first')
      expect(side.explorationParentSessionId).toBe(source.id)
      expect(side.modelId).toBe(source.modelId)
      expect(side.sdkSessionId).toBeUndefined()
      expect(getAgentSessionSDKMessages(side.id)).toEqual([])
      const [ref] = getAgentContextRefs(side.id)
      expect(ref?.mode).toBe('snapshot')
      expect(JSON.stringify(getReferencedMessagesForRef(ref!))).toContain('主线初始任务')
      expect(JSON.stringify(getReferencedMessagesForRef(ref!))).not.toContain('后续独立更新')
      expect(getAgentSessionMeta(side.id)?.sideChat).toBeTrue()
      // 恶意 JS 从未声明的 updates 字段移除标记也必须无效。
      updateAgentSessionMeta(side.id, { sideChat: undefined } as Parameters<typeof updateAgentSessionMeta>[1])
      expect(getAgentSessionMeta(side.id)?.sideChat).toBeTrue()
      await expect(forkAgentSession({ sessionId: side.id, sideChat: true })).rejects.toThrow('不能再分叉')
      await expect(forkAgentSession({ sessionId: side.id })).rejects.toThrow('不能再分叉')
    }
    const empty = createAgentSession('尚未发送')
    const count = listAgentSessions().length
    await expect(forkAgentSession({ sessionId: empty.id, sideChat: true })).rejects.toThrow('尚无已保存消息')
    expect(listAgentSessions()).toHaveLength(count)
  } finally {
    setConfigHomeForTest(old)
    rmSync(home, { recursive: true, force: true })
  }
})

test('属性：不同落盘边界和交错写入不改变既有快照或主线消息', async () => {
  const home = mkdtempSync(join(tmpdir(), 'carpus-side-props-'))
  const old = setConfigHomeForTest(home)
  try {
    // 固定种子保证失败可重复；每个场景有不同答复数量、侧聊数量和后续输入。
    let seed = 49139
    const next = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n }
    for (let round = 0; round < 50; round++) {
      const main = createAgentSession('主线')
      const count = 1 + next(8)
      const created: Array<{ id: string; boundary: string; expected: string[] }> = []
      const ids: string[] = []
      for (let i = 0; i < count; i++) {
        const uuid = `m-${round}-${i}`
        ids.push(uuid)
        appendSDKMessages(main.id, [{type:'user',uuid,parent_tool_use_id:null,message:{content:`seed-${uuid}`}}])
        if (i === 0 || next(2) === 1) {
          const before = readFileSync(getAgentSessionMessagesPath(main.id))
          const side = await forkAgentSession({sessionId:main.id,sideChat:true})
          created.push({id:side.id,boundary:uuid,expected:[...ids]})
          expect(readFileSync(getAgentSessionMessagesPath(main.id))).toEqual(before)
        }
      }
      for (const side of created) {
        const [ref] = getAgentContextRefs(side.id)
        expect(ref?.snapshotUpToMessageId).toBe(side.boundary)
        expect(getReferencedMessagesForRef(ref!).map(m=>m.id)).toEqual(side.expected)
        expect(getAgentSessionMeta(side.id)?.sideChat).toBeTrue()
      }
      expect(getAgentSessionSDKMessages(main.id).map(m=>'uuid' in m ? m.uuid : undefined)).toEqual(ids)
    }
  } finally {
    setConfigHomeForTest(old)
    rmSync(home, {recursive:true,force:true})
  }
})
