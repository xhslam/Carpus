'use strict'
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')
const { setTimeout: sleep } = require('node:timers/promises')

const EXE = path.resolve(process.argv[2])
const INSTALLER = path.resolve(process.argv[3])
const OUT = path.resolve(process.argv[4])
const HOST = '127.0.0.1'
const channel = 'local-workbench-fixture', modelId = 'gpt-4o-mini'
const mainTitle = '检查测试结果', otherTitle = '对照会话'
const oldText = '运行工作台验收', otherText = '仅供会话隔离测试'
const failurePrompt = '帮我运行项目检查，保留失败输出。'
const successPrompt = '已补上配置文件，请再检查一次。'
const checks = []
const report = { platform: process.platform, model: 'loopback fixture only', checks, requests: [] }
let app, target, logHandle, base, seq = 0, requestCount = 0, modelServer, commands
const lastRequests = []

function cdp(method, params={}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl), id = ++seq
    const timer = setTimeout(() => finish(Error(method+' timeout')), 12000)
    let closed = false
    function finish(err, result) {
      if (closed) return
      closed = true
      clearTimeout(timer)
      ws.close()
      if (err) reject(err); else resolve(result)
    }
    ws.onopen = () => ws.send(JSON.stringify({ id,method,params }))
    ws.onerror = () => finish(Error(method+' websocket error'))
    ws.onmessage = ({data}) => {
      const value = JSON.parse(data)
      if (id === value.id) finish(value.error ? Error(JSON.stringify(value.error)) : null, value.result)
    }
  })
}
async function until(label, read, timeout=45000) {
  const start = Date.now()
  let last
  while (Date.now()-start < timeout) {
    try { const value = await read(); if (value) return value } catch(e) { last = e.message }
    await sleep(150)
  }
  throw Error(label+' timed out'+(last ? ': '+last : ''))
}
async function evalUI(expression) {
  const r = await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text)
  return r.result.value
}
const el = selector => 'document.querySelector('+JSON.stringify(selector)+')'
const outputContains = value => el('[data-run-output]')+'?.innerText.includes('+JSON.stringify(value)+')'
async function clickExpr(expression) {
  const p = await until('visible control '+expression, () => evalUI(
    '(()=>{const e='+expression+';if(!e||e.disabled)return null;e.scrollIntoView({block:"nearest",inline:"nearest"});const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()'))
  for (const type of ['mouseMoved','mousePressed','mouseReleased'])
    await cdp('Input.dispatchMouseEvent',{type,...p,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1})
}
const click = selector => clickExpr(el(selector))
const editor = '.tiptap[contenteditable=true], .ProseMirror[contenteditable=true]'
async function screenshot(name) {
  const r = await cdp('Page.captureScreenshot',{format:'png'})
  await fs.writeFile(path.join(OUT,name+'.png'),Buffer.from(r.data,'base64'))
}
async function send(text) {
  await click(editor)
  await cdp('Input.insertText',{text})
  await click('button[aria-label="发送消息"]')
}
async function switchTo(title) {
  const row = '[data-session-switch-title="'+title+'"][data-session-switch-type="agent"]'
  // The draggable sidebar row's center can hit a child action. Invoke its
  // actual DOM click handler; the subsequent history/isolation assertions still verify navigation.
  await until('visible session row '+title,()=>evalUI('(()=>{const e='+el(row)+';return !!(e && e.getClientRects().length && e.textContent.includes('+JSON.stringify(title)+'))})()'))
  await evalUI('(()=>{const e='+el(row)+'; e.scrollIntoView({block:"nearest"}); e.click(); return true})()')
}
async function openLatest(minimum=1) {
  await until('tool event groups',()=>evalUI('document.querySelectorAll("[data-process-group-toggle]").length>='+minimum))
  // Use real clicks on visible toggle controls; the last command may be a historical record.
  for(let i=0;i<8;i++){
    const expr='[...document.querySelectorAll("[data-process-group-toggle][aria-expanded=false]")].at(-1)'
    if(!(await evalUI('!!('+expr+')')))break
    await clickExpr(expr)
  }
  await clickExpr('[...document.querySelectorAll(".process-command-trigger")].at(-1)')
}
function listen(server) {
  return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,HOST,()=>resolve(server.address().port))})
}
async function freePort() {
  const s = net.createServer()
  const port=await listen(s)
  await new Promise(resolve=>s.close(resolve))
  return port
}
function loopbackModel(req,res) {
  if (req.method!=='POST'|| !/^\/v1\/chat\/completions(?:\?|$)/.test(req.url)) { res.writeHead(404).end(); return }
  let raw=''
  req.on('data',x=>raw+=x)
  req.on('end',()=>{
    try {
      const body=JSON.parse(raw)
      const advertised=Array.isArray(body.tools)?body.tools.map(x=>x.function).filter(x=>typeof x?.name==='string'):[]
      const shell=advertised.find(x=>['bash','powershell'].includes(x.name.toLowerCase()))
      const messages=body.messages??[]
      const latestUser=messages.findLastIndex(x=>x.role==='user' && (JSON.stringify(x).includes(failurePrompt)||JSON.stringify(x).includes(successPrompt)))
      const success=JSON.stringify(messages[latestUser]??'').includes(successPrompt)
      const actualCallId=success?'call_workbench_0':'call_workbench_7'
      const hasActualToolResult=messages.slice(latestUser+1).some(x=>x.role==='tool'&&x.tool_call_id===actualCallId)
      const followup=latestUser>=0 && hasActualToolResult
      const tracked=latestUser>=0 && (advertised.length>0 || body.tool_choice!=='none')
      const call=tracked && !followup
      if(tracked){
        requestCount++
        report.requests.push({success,call,advertised:advertised.map(({name})=>name),selected:shell?.name??null,
          commandType:shell?.parameters?.properties?.command?.type??null,hasActualToolResult})
      }
      if(call && (!shell || shell.parameters?.properties?.command?.type!=='string')){
        report.fixtureError='Expected an advertised bash or powershell tool with a string command argument'
        res.writeHead(422).end(report.fixtureError)
        return
      }
      if(tracked)lastRequests.push({call,success})
      const delta=call ? {
        role:'assistant', tool_calls:[{index:0,id:actualCallId,type:'function',function:{name:shell.name,arguments:JSON.stringify({command:commands[shell.name.toLowerCase()]})}}]}
        : {role:'assistant',content:followup?(success?'配置检查通过。':'检查未通过：缺少 config.json。'):'Carpus fixture metadata only'}

      const frame=(d,reason)=>'data: '+JSON.stringify({id:'fixture-'+requestCount,object:'chat.completion.chunk',model:modelId,choices:[{index:0,delta:d,finish_reason:reason}]})+'\n\n'
      res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(delta,null)+frame({},call?'tool_calls':'stop')+'data: [DONE]\n\n')
    } catch (error) { report.fixtureError=error.message; res.writeHead(400).end('invalid fixture request') }
  })
}
async function launch(env) {
  const cdpPort = await freePort()
  base = 'http://'+HOST+':'+cdpPort
  app=spawn(EXE,['--remote-debugging-address='+HOST,'--remote-debugging-port='+cdpPort,'--enable-logging=stderr','--lang=zh-CN'],{
    cwd:path.dirname(EXE),env,stdio:['ignore','ignore','pipe'],windowsHide:false,
  })
  app.stderr.on('data',b=>{void logHandle.write(b).catch(()=>{})})
  target=await until('installed renderer',async()=>{
    if(app.exitCode!==null)throw Error('app exit '+app.exitCode)
    return (await (await fetch(base+'/json/list',{signal:AbortSignal.timeout(1000)})).json()).find(p=>p.type==='page'&&p.url.startsWith('file:')&&p.webSocketDebuggerUrl)
  })
  await cdp('Emulation.setDeviceMetricsOverride',{width:1420,height:900,deviceScaleFactor:1,mobile:false})
  await until('application UI ready',()=>evalUI(
    'typeof window.electronAPI?.listChannels==="function" && !!'+el(editor)))
}
async function stop() {
  if(!app?.pid || app.exitCode!==null)return
  const pid = app.pid
  await new Promise(resolve=>{
    const child=spawn('taskkill',['/PID',String(pid),'/T','/F'],{stdio:'ignore',windowsHide:true})
    child.on('exit',resolve)
    child.on('error',resolve)
  })
  await until('app exited',()=>app.exitCode!==null||app.signalCode!==null)
}
async function write(dir,file,value) {
  await fs.writeFile(path.join(dir,file),JSON.stringify(value))
}
;(async()=>{
  assert.equal(process.platform,'win32')
  assert.equal(process.env.GITHUB_REPOSITORY,'xhslam/Carpus')
  assert.ok(process.env.RUNNER_TEMP)
  await fs.mkdir(OUT,{recursive:true})
  logHandle=await fs.open(path.join(OUT,'app.log'),'w')
  report.installerSha256=createHash('sha256').update(await fs.readFile(INSTALLER)).digest('hex')
  modelServer=http.createServer(loopbackModel)
  const modelPort=await listen(modelServer)
  const home=await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'carpus-workbench-'))
  const store=path.join(home,'.carpus')
  const appData=path.join(home,'AppData','Roaming')
  const projectRoot=path.join(home,'workspace')
  const sessionDir=path.join(store,'agent-workspaces','wb','verify-main')
  const sessionHistory=path.join(store,'agent-sessions')
  for(const dir of [appData,projectRoot,sessionDir,sessionHistory])await fs.mkdir(dir,{recursive:true})
  execFileSync('git',['init','-q',projectRoot])
  const marker=path.join(projectRoot,'workbench-invocations.txt')
  const config=path.join(projectRoot,'config.json')
  const literal=str=>"'"+str.replaceAll("'","''")+"'"
  const powershell=[
    'Add-Content -LiteralPath '+literal(marker)+" -Value 'run'",
    "Write-Output 'Checking project configuration...'",
    'Start-Sleep -Seconds 12',
    'if (!(Test-Path -LiteralPath '+literal(config)+")) { [Console]::Error.WriteLine('Error: config.json not found'); exit 7 }",
    "Write-Output 'Configuration OK'",
    'exit 0',
  ].join('; ')
  const bash=[
    'test -f .carpus-workbench-fixture || exit 31',
    "printf 'run\\n' >> workbench-invocations.txt",
    "printf 'Checking project configuration...\\n'",
    'sleep 12',
    "if ! test -f config.json; then printf 'Error: config.json not found\\n' >&2; exit 7; fi",
    "printf 'Configuration OK\\n'",
  ].join('; ')
  commands={powershell,bash}
  for(const dir of [projectRoot,sessionDir])await fs.writeFile(path.join(dir,'.carpus-workbench-fixture'),'fixture\n')
  await fs.writeFile(path.join(projectRoot,'README.md'),'# Only test data\n')
  await write(store,'settings.json',{agentChannelId:channel,agentModelId:modelId,themeMode:'dark',language:'zh-CN'})
  await write(store,'channels.json',{version:2,channels:[{id:channel,name:'本地测试',provider:'openai',baseUrl:'http://'+HOST+':'+modelPort+'/v1',apiKey:'fixture',models:[{id:modelId,name:'本地模拟模型',enabled:true,source:'manual'}],enabled:true,createdAt:Date.now(),updatedAt:Date.now()}]})
  await write(store,'agent-workspaces.json',{version:2,workspaces:[{id:'wb',slug:'wb',name:'Carpus workbench acceptance',projectRootPath:projectRoot,projectRootStatus:'available',createdAt:Date.now(),updatedAt:Date.now()}]})
  await write(store,'agent-sessions.json',{version:2,openAIThinkingDefaultEnabledMigrationCompleted:true,sessions:[{id:'verify-main',title:mainTitle,workspaceId:'wb',channelId:channel,modelId,createdAt:Date.now(),updatedAt:Date.now()+1},{id:'verify-other',title:otherTitle,workspaceId:'wb',channelId:channel,modelId,createdAt:Date.now(),updatedAt:Date.now()}]})
  for(const [id,content] of [['verify-main',oldText],['verify-other',otherText]]){
    await fs.writeFile(path.join(sessionHistory,id+'.jsonl'),JSON.stringify({type:'user',uuid:'record-'+id,message:{role:'user',content:[{type:'text',text:content}]},parent_tool_use_id:null})+'\n')
  }
  const count=async()=>(await Promise.all([marker,path.join(sessionDir,'workbench-invocations.txt')].map(async file=>(await fs.readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e})).split(/\r?\n/).filter(l=>l==='run').length))).reduce((a,b)=>a+b)
  const env={...process.env,USERPROFILE:home,HOME:home,APPDATA:appData}
  for(const key of ['GH_TOKEN','GITHUB_TOKEN','NODE_OPTIONS','ELECTRON_RUN_AS_NODE','CARPUS_DEV','GAMMA_DEV','VITE_DEV_SERVER_URL'])delete env[key]
  await launch(env)
  await switchTo(mainTitle)
  await until('old history',()=>evalUI('document.body.innerText.includes('+JSON.stringify(oldText)+')'))
  // Setting the disposable fixture key through the product IPC accommodates encrypted-config migration.
  const installed=await evalUI('(async()=>{const c=(await window.electronAPI.listChannels()).find(x=>x.id==='+JSON.stringify(channel)+'); if(!c)return false; await window.electronAPI.updateChannel(c.id,{apiKey:"fixture"}); return true})()')
  assert.equal(installed,true,'isolated local fixture channel loaded')
  await send(failurePrompt)
  await openLatest()
  await until('running output',()=>evalUI(outputContains('Checking project configuration')))
  await screenshot('01-running')
  await click('[aria-label="收起右侧工作区"]')
  assert.ok(await evalUI('!!'+el('[data-workspace-pane=workspace][data-workspace-open=false]')))
  await click('[aria-label="展开右侧工作区"]')
  await until('output after reopening',()=>evalUI(outputContains('Checking project configuration')))
  await switchTo(otherTitle)
  await until('other history isolated',()=>evalUI('!'+el('[data-run-workbench]')+' && document.body.innerText.includes('+JSON.stringify(otherText)+')'))
  await switchTo(mainTitle)
  await until('original run restored',()=>evalUI(outputContains('Checking project configuration')))
  await until('exit 7',()=>evalUI('!!'+el('[data-run-exit-code="7"]')))
  await until('failure stderr',()=>evalUI(outputContains('Error: config.json not found')))
  await until('turn finished before restart',()=>evalUI('document.body.innerText.includes('+JSON.stringify('检查未通过：缺少 config.json。')+') && !!'+el('button[aria-label=发送消息]')))
  assert.equal(await count(),1,'collapse/reopen and switching must not replay the command')
  await screenshot('02-exit-7')
  await click('[data-run-workbench] [title="查看当前工作区的全部改动"]')
  await until('existing workspace changes panel',()=>evalUI('!!'+el('[data-testid=on-demand-overlay-panel]')))
  checks.push('real command live output, failure code 7, stderr retained, existing changes panel, one invocation')
  await stop()
  await launch(env)
  await switchTo(mainTitle)
  await until('old history after app restart',()=>evalUI('document.body.innerText.includes('+JSON.stringify(oldText)+')'))
  await openLatest()
  await until('historic exit 7 after app restart',()=>evalUI('!!'+el('[data-run-exit-code="7"]')))
  assert.ok(await evalUI(outputContains('Error: config.json not found')))
  assert.equal(await count(),1,'reopen history after actual app restart does not dispatch command')
  checks.push('installed process restart preserves both old history and durable failure, no replay')
  await fs.writeFile(config,'{}\n')
  await fs.writeFile(path.join(sessionDir,'config.json'),'{}\n')
  await send(successPrompt)
  await openLatest(2)
  await until('exit 0',()=>evalUI('!!'+el('[data-run-exit-code="0"]')))
  await until('successful turn finished',()=>evalUI('document.body.innerText.includes('+JSON.stringify('配置检查通过。')+') && !!'+el('button[aria-label=发送消息]')))
  assert.ok(await evalUI(outputContains('Configuration OK')))
  assert.equal(await count(),2,'only two explicit commands')
  assert.deepEqual(lastRequests.filter(x=>x.call),[{call:true,success:false},{call:true,success:true}])
  await screenshot('03-exit-0')
  checks.push('successful rerun shows exit 0 and exact output, two total explicit invocations')
  report.result='passed'
})().catch(async e=>{
  report.result='failed'
  report.error=e.stack
  if(target) {
    await screenshot('diagnostic').catch(()=>{})
    report.visible=await evalUI('document.body.innerText.slice(-4000)').catch(()=>undefined)
  }
  process.exitCode=1
}).finally(async()=>{
  await stop().catch(()=>{})
  await logHandle?.close().catch(()=>{})
  modelServer?.closeAllConnections()
  modelServer?.close()
  await fs.writeFile(path.join(OUT,'result.json'),JSON.stringify(report,null,2)).catch(()=>{})
  console.log('CARPUS_SIDECAR_WINDOWS_ACCEPTANCE '+JSON.stringify(report))
})

