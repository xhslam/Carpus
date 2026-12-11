import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createElectronRendererHarness, type ElectronRendererHarness } from '../../../test-utils/electron-renderer'

let renderer: ElectronRendererHarness
beforeAll(async () => {
  renderer = await createElectronRendererHarness(String.raw`
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { Provider, createStore } from 'jotai'
    import { AssistantTurnRenderer } from '@/components/agent/SDKMessageRenderer'
    import { BasePathsProvider } from '@/components/ai-elements/message'
    import { TooltipProvider } from '@/components/ui/tooltip'
    import { agentDiffPanelTabAtom } from '@/atoms/agent-atoms'
    import '@/styles/globals.css'

    const h = React.createElement
    const root = createRoot(document.getElementById('root'))
    const store = createStore()
    const fileChangesRequests = []
    window.electronAPI = {
      getTurnFileChanges: async request => {
        fileChangesRequests.push(request)
        return {files: [], coveredToolIds: [], canUndo: false, undone: false}
      }
    }
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    const card = () => document.querySelector('section[aria-label="本轮验收"]')
    const response = (id, content, is_error = false, details) => ({
      type: 'user', session_id: 'provider-session-not-carpus', parent_tool_use_id: null, tool_use_result: details, message: {
        role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }]
      }
    })
    window.carpusAcceptance = {
      card, response, fileChangesRequests, panelTab: sessionId => store.get(agentDiffPanelTabAtom).get(sessionId),
      async render({sessionId = 'carpus-a', blocks = [], results = [], all = [], streaming = false, stoppedByUser = false}) {
        const assistant = { type: 'assistant', uuid: 'assistant-test', session_id: 'provider-session-not-carpus',
          parent_tool_use_id: null, message: { role: 'assistant', content: [
            {type: 'text', text: '这是本轮结果。'}, ...blocks
          ] } }
        const turnMessages = [assistant, ...results]
        const turn = {type: 'assistant-turn', assistantMessages: [assistant], turnMessages}
        root.render(h(Provider, {store}, h(BasePathsProvider, {sessionId, basePaths: ['/project']},
          h(TooltipProvider, null, h(AssistantTurnRenderer, {
            turn, allMessages: [...all, ...turnMessages], basePath: '/project',
            isStreaming: streaming, stoppedByUser
          })))))
        await pause(180)
        return { text: card()?.textContent ?? '', shown: !!card() }
      }
    }
  `, {
    timeoutMs: 20_000,
    mainWindowSetup: 'window.showInactive();',
    mainProcessSetup: `require('electron').ipcMain.handle('acceptance-capture', async event => {
      if (!process.env.ARTIFACTS_DIR) return
      const fs = require('node:fs'), path = require('node:path')
      fs.mkdirSync(process.env.ARTIFACTS_DIR, {recursive: true})
      const contents = BrowserWindow.fromWebContents(event.sender).webContents
      const bounds = await contents.executeJavaScript(\`(async () => {
        const card = document.querySelector('section[aria-label="本轮验收"]');
        if (!card) throw new Error('Expected acceptance card before capturing');
        card.scrollIntoView({block:'nearest'});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return card.getBoundingClientRect().toJSON();
      })()\`)
      if (bounds.width < 100 || bounds.height < 40 || bounds.bottom > 600) throw new Error('Screenshot card layout invalid');
      await new Promise(r => setTimeout(r, 300))
      const png = await contents.capturePage()
      fs.writeFileSync(path.join(process.env.ARTIFACTS_DIR, 'carpus-turn-acceptance.png'), png.toPNG())
    });`,
    preloadSource: `require('electron').contextBridge.exposeInMainWorld('captureAcceptance', () => require('electron').ipcRenderer.invoke('acceptance-capture'));`
  })
}, 60_000)
afterAll(async () => { await renderer?.dispose() })

test('验收卡仅在有工作记录的已结束轮显示，模型输出不能自行宣称通过', async () => {
  const snapshots = await renderer.run<{ shown: boolean; text: string }[]>(String.raw`
    const app = window.carpusAcceptance
    const blocks = [{type:'tool_use', id:'check', name:'Bash', input:{command:'bun test'}}, {type:'tool_use', id:'edit', name:'Edit', input:{file_path:'/project/src/example.ts'}}, {type:'tool_use', id:'external', name:'AgyStart', input:{prompt:'核对界面文案'}}]
    const snapshots = [
      await app.render({}),
      await app.render({blocks, streaming:true}),
      await app.render({blocks, results:[app.response('check', 'PASS: 1 test'),app.response('edit','edited'),app.response('external','{}',false,{task:{id:'preview-task',sessionId:'carpus-a',title:'核对界面文案',status:'completed'}})]}),
    ]
    await window.captureAcceptance()
    snapshots.push(await app.render({blocks, stoppedByUser:true}))
    return snapshots
  `)
  expect(snapshots.map(x => x.shown)).toEqual([false, false, true, true])
  expect(snapshots[2]?.text).toContain("1 条正常回执")
  expect(snapshots[3]?.text).toContain("已停止")
  for (const snapshot of snapshots.slice(2)) {
    expect(snapshot.text).toContain("结果未核验")
    expect(snapshot.text).not.toMatch(/测试已通过|已验证|PASS: 1 test/)
  }
})

test('同仓同文件切换会话后只读取对应会话的本轮快照', async () => {
  const actual = await renderer.run<{ sessions: string[]; first: string; second: string }>(String.raw`
    const app = window.carpusAcceptance
    const blocks = [{type:'tool_use', id:'same-edit', name:'Edit', input:{file_path:'/project/src/shared.ts'}}]
    const results = [app.response('same-edit', 'edited')]
    const first = await app.render({sessionId:'carpus-a', blocks, results})
    const second = await app.render({sessionId:'carpus-b', blocks, results})
    return { sessions: [...new Set(app.fileChangesRequests.map(request => request.sessionId))],
      first: first.text, second: second.text }
  `)
  expect(actual.sessions).toEqual(['carpus-a', 'carpus-b'])
  expect(actual.first).toContain('1 条修改工具回执')
  expect(actual.second).toContain('1 条修改工具回执')
  expect(actual.first).not.toMatch(/已验证|验收通过/)
  expect(actual.second).not.toMatch(/已验证|验收通过/)
})

test('验收卡只为本轮且属当前会话的外部任务提供已有右栏入口', async () => {
  const actual = await renderer.run<{ before: string; after: string; tab: string; otherTab?: string }>(String.raw`
    const app = window.carpusAcceptance
    const blocks = [{type:'tool_use', id:'start', name:'AgyStart', input:{prompt:'检查说明文档'}}]
    const results = [app.response('start', '{}', false, {task:{id:'own-task', sessionId:'carpus-a', title:'检查说明文档',status:'starting'}})]
    const before = await app.render({sessionId:'carpus-a', blocks, results})
    const button = app.card()?.querySelector('button[aria-label="查看记录：检查说明文档"]')
    if (!button) throw new Error('没有显示对应外部任务的入口：' + before.text)
    button.click()
    const tab = app.panelTab('carpus-a')
    const after = await app.render({sessionId:'carpus-b', blocks, results})
    return {before:before.text, after:after.text, tab, otherTab:app.panelTab('carpus-b')}
  `)
  expect(actual.before).toContain('检查说明文档')
  expect(actual.after).not.toContain('检查说明文档')
  expect(actual.tab).toBe('agy:own-task')
  expect(actual.otherTab).toBeUndefined()
})
