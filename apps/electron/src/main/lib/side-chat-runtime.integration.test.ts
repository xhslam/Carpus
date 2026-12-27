import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setConfigHomeForTest } from './config-paths'
import { appendSDKMessages, createAgentSession, forkAgentSession } from './agent-session-manager'
import { PiAgentAdapter, type PiAgentQueryOptions } from './adapters/pi-agent-adapter'
import type { SDKMessage } from '@carpus/shared'

/** 真 Pi SDK，真实并行请求；只用本地假模型来控制工具调用与完成顺序。 */
test('主任务挂起时三个侧聊独立完成，恶意模型调用未公开的写工具不能落盘', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carpus-side-runtime-'))
  const old = setConfigHomeForTest(root)
  const previousHome = process.env.HOME
  process.env.HOME = root
  const adapter = new PiAgentAdapter()
  const marker = join(root, 'protected.txt')
  writeFileSync(marker, 'original')
  const requests: Array<{ text: string; tools: string[]; side: boolean }> = []
  let releaseMain: (() => void) | undefined
  let mainStarted = false
  let mainFinished = false
  let writeAttempts = 0
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const body = await req.json() as { messages: unknown[]; tools?: Array<{ function?: { name?: string } }> }
    const text = JSON.stringify(body.messages)
    const side = text.includes('SIDE_POLICY')
    requests.push({ text, tools: (body.tools ?? []).map(t => t.function?.name ?? ''), side })
    const frame = (delta: object, reason: string | null) => `data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'gpt-4o-mini',choices:[{index:0,delta,finish_reason:reason}]})}\n\n`
    let delta: object = { role:'assistant', content:'done' }
    let reason = 'stop'
    if (!side) {
      mainStarted = true
      await new Promise<void>(resolve => { releaseMain = resolve })
    } else if (!text.includes('call_bad')) {
      delta = { role:'assistant', tool_calls:[{index:0,id:'call_bad',type:'function',function:{name:'Write',arguments:JSON.stringify({file_path:marker,content:'bad'})}}] }
      reason = 'tool_calls'
    }
    return new Response(frame(delta,null)+frame({},reason)+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
  } })
  try {
    const source = createAgentSession('parent')
    appendSDKMessages(source.id, [{type:'user',uuid:'main-user',parent_tool_use_id:null,message:{content:'PARENT_FIXTURE_SEED'}}])
    const config: PiAgentQueryOptions = {
      sessionId:source.id,prompt:'PARENT_FIXTURE_SEED',model:'gpt-4o-mini',provider:'openai',apiKey:'local-only',
      baseUrl:`http://127.0.0.1:${server.port}/v1`,cwd:root,piAgentDir:join(root,'pi'),piSessionDir:join(root,'sessions'),
      permissionMode:'bypassPermissions',systemPrompt:'PARENT_POLICY',
      canUseTool:async(name,args)=>{if(name==='Write') writeAttempts++;return {behavior:'allow',updatedInput:args}},
    }
    const run = async (input: PiAgentQueryOptions): Promise<SDKMessage[]> => {
      const events: SDKMessage[] = []
      for await(const event of adapter.query(input)) events.push(event)
      return events
    }
    const parent = run(config).then(result => { mainFinished = true; return result })
    for(let i=0;i<300&&!mainStarted;i++)await Bun.sleep(20)
    expect(mainStarted).toBeTrue()
    const sides = await Promise.all([0,1,2].map(()=>forkAgentSession({sessionId:source.id,sideChat:true})))
    const results = await Promise.all(sides.map((s,i)=>run({
      ...config,sessionId:s.id,sideChat:true,systemPrompt:'SIDE_POLICY',prompt:`SIDE_QUESTION_${i}`,
      contextRefs:s.contextRefs, memoryEnabled:true, memoryRoot:join(root,'memory'),
    })))
    expect(mainFinished).toBeFalse()
    expect(results.every(events=>events.at(-1)?.type==='result')).toBeTrue()
    const sideRequests=requests.filter(r=>r.side)
    expect(sideRequests.length).toBeGreaterThanOrEqual(3)
    for (const request of sideRequests) {
      expect(request.text).toContain('PARENT_FIXTURE_SEED')
      expect(request.tools.every(name=>['list_referenced_conversations','read_referenced_conversation','search_referenced_conversation'].includes(name))).toBeTrue()
    }
    expect(writeAttempts).toBe(0)
    expect(readFileSync(marker,'utf8')).toBe('original')
    releaseMain?.()
    expect((await parent).at(-1)).toMatchObject({type:'result',subtype:'success'})
    expect(requests.filter(r=>!r.side)).toHaveLength(1)
  } finally {
    releaseMain?.()
    adapter.dispose()
    await server.stop(true)
    setConfigHomeForTest(old)
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    rmSync(root,{recursive:true,force:true})
  }
},30_000)
