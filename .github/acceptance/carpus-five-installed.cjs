'use strict'
const a = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs/promises')
const { spawn } = require('node:child_process')
const { performance } = require('node:perf_hooks')
const { setTimeout: sleep } = require('node:timers/promises')
const { randomUUID, createHash } = require('node:crypto')

;(async () => {
  a.equal(process.platform, 'win32')
  a.equal(process.env.GITHUB_ACTIONS, 'true')
  a.equal(process.env.GITHUB_REPOSITORY, 'xhslam/Carpus')
  const root = path.resolve(process.env.RUNNER_TEMP, 'carpus-performance')
  await fs.mkdir(root, { recursive:true })
  const label = process.argv[2] || 'baseline'
  a.match(label, /^(baseline|candidate)$/)
  const exe = path.resolve(process.argv[3] || '')
  const installer = path.resolve(process.argv[4] || '')
  a.equal(path.basename(exe).toLowerCase(), 'carpus.exe')
  const sha = createHash('sha256').update(await fs.readFile(installer)).digest('hex')
  if (label === 'baseline') a.equal(sha, '854498bb05c5084051ae313f4c7d1a6e487eae2f0f539b5b9221d0511ef5c539')
  const out = path.resolve(process.argv[5] || 'evidence')
  await fs.mkdir(out, {recursive:true})
  const env = {...process.env, ComSpec: path.join(process.env.SystemRoot,'System32','cmd.exe')}
  for (const k of ['GH_TOKEN','GITHUB_TOKEN','NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE','CARPUS_DEV','GAMMA_DEV','VITE_DEV_SERVER_URL','ELECTRON_RENDERER_URL']) delete env[k]
  const profile = path.join(env.APPDATA,'Carpus')
  const homeStore = path.join(env.USERPROFILE,'.carpus')
  let seq = 0
  function cdp(url, method, params={}) {
    a.ok(new URL(url).hostname === '127.0.0.1' || new URL(url).hostname === 'localhost')
    return new Promise((resolve,reject) => {
      const ws = new WebSocket(url), id=++seq
      let ended=false
      const finish=(e,v) => {
        if(ended) return
        ended=true; clearTimeout(timer); ws.close(); e?reject(e):resolve(v)
      }
      const timer=setTimeout(()=>finish(new Error(method+' response timeout')),10000)
      ws.onopen=()=>ws.send(JSON.stringify({id,method,params}))
      ws.onerror=()=>finish(new Error(method+' socket error'))
      ws.onclose=()=>finish(method==='Browser.close'?null:new Error(method+' socket closed'))
      ws.onmessage=({data})=>{const r=JSON.parse(data);if(r.id===id)finish(r.error?new Error(JSON.stringify(r.error)):null,r.result)}
    })
  }
  async function until(label, read, ms=40000) {
    const end = performance.now()+ms
    let last
    while(performance.now()<end) {try{const r=await read();if(r)return r}catch(e){last=e.message} await sleep(70)}
    throw new Error(label+' timed out'+(last?': '+last:''))
  }
  const json=async(url)=>{const r=await fetch(url,{signal:AbortSignal.timeout(1000)});if(!r.ok)throw Error('HTTP '+r.status);return r.json()}
  const pageEval=async(t,expression)=>{
    const r=await cdp(t.webSocketDebuggerUrl,'Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text)
    return r.result.value
  }
  const activate=async(t,where)=>{
    const point=await until('visible click target',()=>pageEval(t,`(()=>{const e=${where};if(!e?.isConnected||e.disabled)return null;const r=e.getBoundingClientRect();return r.width>1&&r.height>1?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()`))
    await cdp(t.webSocketDebuggerUrl,'Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point})
    await cdp(t.webSocketDebuggerUrl,'Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point})
  }
  const screenshot=async(t,file)=>{
    const r=await cdp(t.webSocketDebuggerUrl,'Page.captureScreenshot',{format:'png'})
    await fs.writeFile(path.join(out,file),Buffer.from(r.data,'base64'))
  }
  let live=null, port
  async function start() {
    const started=performance.now()
    port=19370+seq%100
    const server='http://127.0.0.1:'+port
    const child=spawn(exe,['--enable-logging=stderr','--use-mock-keychain','--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port],{cwd:path.dirname(exe),env,stdio:'ignore',windowsHide:false})
    child.once('error',e=>{console.error(String(e));})
    live={child,server}
    let firstWindowMs, noted = false, selected, mainShellMs
    const target=await until('real installed Carpus main renderer',async()=>{
      if(child.exitCode!==null)throw Error('app exited '+child.exitCode)
      const pages=await json(server+'/json/list')
      for (const t of pages.filter(t=>t.type==='page'&&t.url?.startsWith('file:')&&t.webSocketDebuggerUrl)){
        firstWindowMs ??= performance.now()-started
        const ui=await pageEval(t,`({root:!!document.querySelector('#root > *'),api:typeof window.electronAPI?.getSettings,composer:!!document.querySelector('.tiptap[contenteditable="true"], .ProseMirror[contenteditable="true"]'),text:document.body?.innerText?.slice(0,300),controls:[...document.querySelectorAll('button')].map(e=>e.getAttribute('title')||e.getAttribute('aria-label')||e.textContent.trim()).filter(Boolean).slice(0,25)})`).catch(()=>null)
        if (ui?.api==='function'&&ui.root){
          mainShellMs ??= performance.now()-started
          if(ui.composer)return t
          if (!noted){noted=true;selected=t;console.log('CARPUS_INITIAL_UI '+JSON.stringify(ui));await screenshot(t,'initial-'+port+'.png').catch(()=>{})}
          if (mainShellMs>0 && !live.composerNavigation && ui.controls.some(x=>x==='新建'||x==='New chat'||x==='新建会话')){
            live.composerNavigation=true
            await activate(t,`[...document.querySelectorAll('button')].find(e=>['新建','New chat','新建会话'].includes(e.getAttribute('title')||e.getAttribute('aria-label')||e.textContent.trim()))`)
          }
        }
      }
      return null
    },55000).catch(async e=>{if(selected)await screenshot(selected,'missing-composer-'+port+'.png').catch(()=>{});throw e})
    const composerMs=performance.now()-started
    return {target,windowMs:firstWindowMs,mainShellMs,composerMs}
  }
  async function close() {
    if(!live)return
    const {child,server}=live
    if(child.exitCode===null){
      try{await cdp((await json(server+'/json/version')).webSocketDebuggerUrl,'Browser.close')}catch(e){if(child.exitCode===null)throw e}
      await until('graceful exit',()=>child.exitCode!==null,20000)
    }
    a.equal(child.exitCode,0)
    live=null
  }
  const rows=[]
  const selectedRound=Number(process.argv[6])
  for(let i=1;i<=3;i++){
    if(selectedRound&&i!==selectedRound)continue
    const nonce=randomUUID().slice(0,8), project=path.join(root,'pty-'+nonce)
    await fs.mkdir(project)
    await fs.writeFile(path.join(project,'burst.cmd'), '@echo off\r\nfor /L %%i in (1,1,24000) do @echo CPB_%%i_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\r\necho CPB_DONE_'+nonce+'\r\n')
    await fs.writeFile(path.join(project,'fixture.cmd'), '@echo off\r\nfor /L %%i in (1,1,64) do @echo CARPUS_RECORD_%%i\r\necho CARPUS_DONE_'+nonce+'\r\n')
    for(const [name,dir] of [['profile',profile],['store',homeStore]]){
      try{await fs.rename(dir,dir+'-perf-'+nonce)}catch(e){if(e.code!=='ENOENT')throw e}
      await fs.mkdir(dir,{recursive:true})
    }
    await fs.writeFile(path.join(profile,'terminal-project-directories.json'),JSON.stringify({directories:[{path:project,canonicalPath:project}]}))
    const channel='carpus-perf-local'
    const model='gpt-4o-mini'
    await fs.writeFile(path.join(homeStore,'settings.json'),JSON.stringify({agentChannelId:channel,agentModelId:model}))
    await fs.writeFile(path.join(homeStore,'channels.json'),JSON.stringify({version:2,channels:[{id:channel,name:'Local perf fixture',provider:'openai',baseUrl:'http://127.0.0.1:1/v1',apiKey:'unused-synthetic',models:[{id:model,name:'Local fixture',enabled:true,source:'manual'}],enabled:true,createdAt:1,updatedAt:1}]}))
    const bench='perf-b'
    await fs.writeFile(path.join(homeStore,'agent-workspaces.json'),JSON.stringify({version:2,workspaces:[{id:'wb',slug:'wb',name:'Bench',createdAt:1,updatedAt:1}]}))
    await fs.writeFile(path.join(homeStore,'agent-sessions.json'),JSON.stringify({version:2,openAIThinkingDefaultEnabledMigrationCompleted:true,sessions:[{id:bench,title:'Performance',workspaceId:'wb',createdAt:1,updatedAt:1}]}))
    const historyDir=path.join(homeStore,'agent-sessions')
    await fs.mkdir(historyDir,{recursive:true})
    const historyFile=path.join(historyDir,bench+'.jsonl')
    const large=Array.from({length:1000},(_,j)=>{
      const role=j%2?'assistant':'user'
      return JSON.stringify({type:role,uuid:'record-'+j,message:{role,content:[{type:'text',text:'x'.repeat(16384)}]},parent_tool_use_id:null})
    }).join('\n')+'\n'
    await fs.writeFile(historyFile,large)
    const initialHistoryHash=createHash('sha256').update(large).digest('hex')
    const sample={label,round:i,sha,result:'failed'}
    let t
    try {
      const launch=await start();t=launch.target
      sample.windowMs=launch.windowMs;sample.mainShellMs=launch.mainShellMs;sample.composerMs=launch.composerMs
      const editor="document.querySelector('.tiptap[contenteditable=true], .ProseMirror[contenteditable=true]')"
      await pageEval(t,`(()=>{const e=${editor}; e.focus(); e.addEventListener('input', ev=>{if(ev.isTrusted)window.__perfGotInput=true});return true})()`)
      const typing=performance.now()
      await cdp(t.webSocketDebuggerUrl,'Input.insertText',{text:'Carpus probe '+nonce})
      await until('trusted input and visible text',()=>pageEval(t,`window.__perfGotInput && ${editor}.textContent.includes(${JSON.stringify(nonce)})`))
      await pageEval(t,'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))')
      sample.trustedInputMs=performance.now()-typing
      await screenshot(t,'composer-'+i+'.png')
      const persistStarted=performance.now()
      const session=await pageEval(t,`(async()=>{const api=window.electronAPI; await api.updateSettings({themeMode:'light'}); const s=await api.createAgentSession(${JSON.stringify('Carpus synthetic '+nonce)});return {id:s.id,title:s.title}})()`)
      a.ok(session.id); a.equal(session.title,'Carpus synthetic '+nonce)
      sample.sessionAndSettingsMs=performance.now()-persistStarted
      const outbox=await pageEval(t,`(async()=>{
        const api=window.electronAPI, samples=[];
        const session=await api.getAgentSession('perf-b');
        if(session?.id!=='perf-b')throw Error('Large disk fixture not loaded');
        for(let j=0;j<11;j++) {
          const start=performance.now(), list=await api.listAgentSendOutbox('perf-b');
          if(!Array.isArray(list)||list.length)throw Error('Quiet fixture acquired a pending outbox');
          if(j>0)samples.push(performance.now()-start);
        }
        return samples.sort((a,b)=>a-b);
      })()`)
      sample.largeSessionOutboxMs=(outbox[4]+outbox[5])/2
      a.equal(createHash('sha256').update(await fs.readFile(historyFile)).digest('hex'),initialHistoryHash)

      await activate(t,`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Code'||e.getAttribute('title')==='Code'||e.getAttribute('aria-label')==='Code')`)
      await activate(t,"document.querySelector('.terminal-focus__empty button')")
      await activate(t,"document.querySelector('.terminal-project__recent')")
      const pty=await until('real PTY backend',()=>pageEval(t,"window.electronAPI.terminalWorkbench.list().then(list=>list.find(x=>x.backend==='pty'&&!!x.ptyPackage))"))
      sample.ptyBackend=pty.ptyPackage
      await until('native xterm widget',()=>pageEval(t,"!!document.querySelector('.xterm-helper-textarea')"))
      await pageEval(t,`(()=>{window.__carPerfChunks=[];window.__carPerfExits=[]; const api=window.electronAPI.terminalWorkbench; api.onData(e=>window.__carPerfChunks.push(e));api.onExit(e=>window.__carPerfExits.push(e));return true})()`)
      const begin=performance.now()
      await pageEval(t,`window.electronAPI.terminalWorkbench.write(${JSON.stringify(pty.id)},'fixture.cmd\\r')`)
      const text=await until('native command output intact',()=>pageEval(t,`window.__carPerfChunks.filter(x=>x.sessionId===${JSON.stringify(pty.id)}).map(x=>x.data).join('').includes(${JSON.stringify('CARPUS_DONE_'+nonce)})?window.__carPerfChunks.filter(x=>x.sessionId===${JSON.stringify(pty.id)}).map(x=>x.data).join(''):null`))
      sample.ptyMs=performance.now()-begin
      const observed=[...text.matchAll(/CARPUS_RECORD_(\d+)/g)].map(x=>Number(x[1]))
      a.deepEqual(observed,Array.from({length:64},(_,j)=>j+1))
      await screenshot(t,'terminal-'+i+'.png')
      // Wait for the initial xterm/ConPTY window to finish settling; a
      // resize redraw can resend its existing screen cells as VT output.
      const geometryScript="JSON.stringify([...document.querySelectorAll('.terminal-focus__pane, .xterm-screen')].map(e=>{const r=e.getBoundingClientRect();return [r.width,r.height]}))"
      let lastGeometry='', stable=0
      await until('terminal viewport size settled',async()=>{
        const size=await pageEval(t,geometryScript)
        stable=size===lastGeometry?stable+1:0
        lastGeometry=size
        return stable>=10
      },20000)
      await pageEval(t,"window.__carPerfChunks=[]")
      const burst=performance.now()
      await pageEval(t,`window.electronAPI.terminalWorkbench.write(${JSON.stringify(pty.id)},'burst.cmd\\r')`)
      const lastMarker=JSON.stringify('CPB_DONE_'+nonce)
      const burstData=await until('native PTY burst tail',()=>pageEval(t,`(()=>{const rows=window.__carPerfChunks.filter(x=>x.sessionId===${JSON.stringify(pty.id)});if(!rows.slice(-12).map(x=>x.data).join('').includes(${lastMarker}))return null;const stream=rows.map(x=>x.data).join(''); const ids=[...stream.matchAll(/CPB_(\\d+)_xxxxxxxx/g)].map(x=>Number(x[1]));return {length:stream.length,ids}})()`),65000)
      sample.ptyBurstMs=performance.now()-burst
      sample.ptyBurstLength=burstData.length
      a.ok(burstData.length>1024*1024)
      a.deepEqual(burstData.ids,Array.from({length:24000},(_,j)=>j+1),'native terminal output dropped or reordered records')
      await pageEval(t,`window.electronAPI.terminalWorkbench.write(${JSON.stringify(pty.id)},'exit 9\\r')`)
      const exit=await until('native terminal exit',()=>pageEval(t,`window.__carPerfExits.find(x=>x.sessionId===${JSON.stringify(pty.id)})`))
      a.equal(exit.exitCode,9)
      await close()
      const opened=await start(); t=opened.target
      const got=await pageEval(t,`(async()=>{const api=window.electronAPI;const s=await api.getAgentSession(${JSON.stringify(session.id)});return {id:s?.id,title:s?.title,theme:(await api.getSettings()).themeMode}})()`)
      a.deepEqual(got,{...session,theme:'light'})
      a.equal(createHash('sha256').update(await fs.readFile(historyFile)).digest('hex'),initialHistoryHash)
      sample.result='passed'
    } catch(error) {sample.error=String(error.stack??error); if(t)await screenshot(t,'failure-'+i+'.png').catch(()=>{})}
    finally {
      await close().catch(error=>{sample.result='failed';sample.closeError=String(error);live?.child.kill();live=null})
      rows.push(sample)
      console.log('CARPUS_PERF_RESULT '+JSON.stringify(sample))
      await fs.writeFile(path.join(out,'result.json'),JSON.stringify(rows,null,2))
    }
  }
  if(rows.some(x=>x.result!=='passed'))process.exitCode=1
})().catch(e=>{console.error(e);process.exitCode=1})

