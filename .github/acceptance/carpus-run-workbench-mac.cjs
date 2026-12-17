'use strict'
const {spawn}=require('node:child_process')
const http=require('node:http'), fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const {setTimeout:delay}=require('node:timers/promises')
assert.equal(process.platform,'darwin')
assert.equal(process.arch,'arm64')
assert.equal(process.env.GITHUB_REPOSITORY,'xhslam/Carpus')
const [exe, out]=process.argv.slice(2).map(p=>path.resolve(p))
assert(exe.endsWith('/Carpus.app/Contents/MacOS/Carpus'))
fs.mkdirSync(out,{recursive:true})
const home=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,'carpus-Mac-验收-'))
const store=path.join(home,'.carpus')
const appProfile=path.join(home,'electron-profile')
const write=(file,value)=>fs.writeFileSync(path.join(store,file),JSON.stringify(value))
const serve=(handler,port=0)=>new Promise((resolve,reject)=>{
 const server=http.createServer(handler)
 server.once('error',reject)
 server.listen(port,'127.0.0.1',()=>resolve(server))
})
let calls=0, completions=0
const marker=path.join(home,'sidecar-issued.txt')
const command='bash ./check-workspace.sh'
const model=(req,res)=>{
 let input=''
 req.on('data',chunk=>input+=chunk)
 req.once('end',()=>{
  try{
   const data=JSON.parse(input)
   const tools=!!data.tools?.find(tool=>tool.function?.name==='bash')
   const call=tools && calls++%2===0
   console.log('MODEL',req.url,tools,call,++completions)
   const delta=call ? {role:'assistant',tool_calls:[{index:0,id:'call_workbench_'+calls,type:'function',function:{name:'bash',arguments:JSON.stringify({command})}}]}:{role:'assistant',content:calls===2?'检查未通过：缺少 config.json。':'配置检查通过。'}
   const frame=(value,reason)=>'data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'gpt-4o-mini',choices:[{index:0,delta:value,finish_reason:reason}]})+'\n\n'
   res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(delta,null)+frame({},call?'tool_calls':'stop')+'data: [DONE]\n\n')
  }catch(err){console.error(err);res.writeHead(400).end()}
 })
}
const wait=async(label,fn,ms=45000)=>{
 const started=Date.now()
 let last
 for(;Date.now()-started<ms;){try {const x=await fn();if(x)return x}catch(e){last=e.message}await delay(100)}
 throw Error('未完成：'+label+(last?': '+last:''))
}
let target, app, server, logFd, seq=0, browser, sessionId
const connect=async url=>{
 const ws=new WebSocket(url)
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{ws.close();reject(Error('DevTools WebSocket connect timeout'))},4000)
  ws.addEventListener('open',()=>{clearTimeout(timer);resolve()},{once:true})
  ws.addEventListener('error',e=>{clearTimeout(timer);reject(Error('DevTools WebSocket connect: '+(e.message||'socket error')))},{once:true})
  ws.addEventListener('close',e=>{clearTimeout(timer);reject(Error('DevTools WebSocket closed: '+e.code))},{once:true})
 })
 return ws
}
const cdp=(method,params={},session=sessionId)=>new Promise((resolve,reject)=>{
 const ws=browser, id=++seq
 if(!ws||ws.readyState!==WebSocket.OPEN)return reject(Error(method+': DevTools connection not open'))
 const timer=setTimeout(()=>finish(Error(method+' timeout')),6000)
 function finish(error,result){clearTimeout(timer);ws.removeEventListener('message',onMessage);ws.removeEventListener('close',onClose);if(error)reject(error);else resolve(result)}
 function onClose(e){finish(Error(method+': DevTools WebSocket closed: '+e.code))}
 function onMessage({data}){const r=JSON.parse(data);if(r.id===id)finish(r.error?Error(JSON.stringify(r.error)):null,r.result)}
 ws.addEventListener('message',onMessage)
 ws.addEventListener('close',onClose)
 try{ws.send(JSON.stringify({id,method,params,...(session?{sessionId:session}:{})}))}catch(e){finish(e)}
})
const run=async expression=>{
 const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true})
 if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text)
 return r.result.value
}
const snap=async name=>{
 await delay(240)
 const img=await cdp('Page.captureScreenshot',{format:'png'})
 fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(img.data,'base64'))
}
const key=async()=>{for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:36})}
const launch=async()=>{
 const reserved=await serve((_q,res)=>res.end())
 const debugPort=reserved.address().port
 await new Promise(resolve=>reserved.close(resolve))
 const env={...process.env,HOME:home,CFFIXED_USER_HOME:home}
 const logStart=fs.statSync(path.join(out,'app.log')).size
 for(const k of ['GH_TOKEN','GITHUB_TOKEN','NODE_OPTIONS','ELECTRON_RUN_AS_NODE','CARPUS_DEV','GAMMA_DEV','VITE_DEV_SERVER_URL'])delete env[k]
 // Use the same isolated synthetic keychain as the repository's macOS GUI tests.
 app=spawn(exe,['--use-mock-keychain','--user-data-dir='+appProfile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+debugPort,'--enable-logging=stderr'],{cwd:home,env,stdio:['ignore',logFd,logFd]})
 const endpoint=await wait('DevTools endpoint announced by mounted Carpus',()=>{
   if(app.exitCode!==null||app.signalCode!==null)throw Error('Carpus exit '+(app.exitCode??app.signalCode))
   return fs.readFileSync(path.join(out,'app.log')).subarray(logStart).toString('utf8').match(new RegExp('DevTools listening on (ws://127\\.0\\.0\\.1:'+debugPort+'/devtools/browser/[a-f0-9-]+)'))?.[1]
 })
 browser=await connect(endpoint)
 // Use the browser endpoint from this process, not HTTP discovery or an inherited proxy.
 target=await wait('packaged Carpus renderer',async()=>{
   if(app.exitCode!==null||app.signalCode!==null)throw Error('Carpus exit '+(app.exitCode??app.signalCode))
   const {targetInfos}=await cdp('Target.getTargets',{},null)
   const primary=targetInfos.find(x=>x.type==='page'&&x.url.startsWith('file:')&&x.url.includes('app.asar')&&!new URL(x.url).search)
   if(!primary)throw Error('targets: '+JSON.stringify(targetInfos.map(x=>[x.type,x.url]).slice(0,12)))
   return primary
 })
 ;({sessionId}=await cdp('Target.attachToTarget',{targetId:target.targetId,flatten:true},null))
 console.log('PACKAGED_RENDERER_TARGET',target.url)
 await wait('真实输入框',()=>run("!!window.electronAPI && !!document.querySelector('.tiptap[contenteditable=true]')"))
}
const stop=async()=>{
 sessionId=undefined
 if(browser){browser.close();browser=undefined}
 target=undefined
 if(!app||app.exitCode!==null||app.signalCode!==null)return
 const child=app
 child.kill('SIGTERM')
 try{await wait('Carpus quit',()=>child.exitCode!==null||child.signalCode!==null,5000)}catch{child.kill('SIGKILL');await new Promise(resolve=>child.once('exit',resolve))}
}
const debug=()=>run("({text:document.body.innerText.slice(0,1300),buttons:[...document.querySelectorAll('button')].map(e=>e.title||e.getAttribute('aria-label')||e.textContent.trim()).filter(Boolean).slice(0,55)})").then(x=>console.log('UI',x))
const runTest=async()=>{
 server=await serve(model)
 logFd=fs.openSync(path.join(out,'app.log'),'a')
 fs.mkdirSync(store,{recursive:true})
 const channel='local-verify',modelId='gpt-4o-mini'
 const projectRoot=path.join(home,'test-repo')
 fs.mkdirSync(projectRoot,{recursive:true})
 require('node:child_process').execFileSync('git',['init','-q',projectRoot])
 fs.writeFileSync(path.join(projectRoot,'README.md'),'# Local verification\n')
 write('settings.json',{agentChannelId:channel,agentModelId:modelId,themeMode:'dark'})
 write('channels.json',{version:2,channels:[{id:channel,name:'本地测试',provider:'openai',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'fixture',models:[{id:modelId,name:'本地模拟模型',enabled:true,source:'manual'}],enabled:true,createdAt:Date.now(),updatedAt:Date.now()}]})
 write('agent-workspaces.json',{version:2,workspaces:[{id:'wb',slug:'wb',name:'Carpus',projectRootPath:projectRoot,projectRootStatus:'available',createdAt:Date.now(),updatedAt:Date.now()}]})
 write('agent-sessions.json',{version:2,openAIThinkingDefaultEnabledMigrationCompleted:true,sessions:[{id:'verify-main',title:'检查测试结果',workspaceId:'wb',channelId:channel,modelId,createdAt:Date.now(),updatedAt:Date.now()+1},{id:'verify-other',title:'对照会话',workspaceId:'wb',channelId:channel,modelId,createdAt:Date.now(),updatedAt:Date.now()}]})
 const sessionDir=path.join(store,'agent-workspaces/wb/verify-main')
 fs.mkdirSync(sessionDir,{recursive:true})
 fs.writeFileSync(path.join(sessionDir,'check-workspace.sh'),"echo run >> '"+marker+"'; printf 'Checking project configuration...\\n'; sleep 12; if ! test -f config.json; then printf 'Error: config.json not found\\n' >&2; exit 7; fi; printf 'Configuration OK\\n'\n")
 const dir=path.join(store,'agent-sessions')
 fs.mkdirSync(dir,{recursive:true})
 for(const [id,content] of [['verify-main','运行工作台验收'],['verify-other','仅供会话隔离测试']]){
   fs.writeFileSync(path.join(dir,id+'.jsonl'),JSON.stringify({type:'user',uuid:'record-'+id,message:{role:'user',content:[{type:'text',text:content}]},parent_tool_use_id:null})+'\n')
 }
 await launch()
 // Use Carpus's real channel settings IPC to persist a synthetic key with platform safeStorage.
 // A seed JSON plaintext key is insufficient on systems where safeStorage is available.
 await run(`(async()=>{await window.electronAPI.updateChannel(${JSON.stringify(channel)},{apiKey:'fixture'});return true})()`)
 await delay(450)
 await debug()
 await snap('main')
 const editor="document.querySelector('.tiptap[contenteditable=true]')"
 await run(editor+".focus()")
 await cdp('Input.insertText',{text:'帮我运行项目检查，保留失败输出。'})
 await delay(240)
 await key()
 await wait('工具时间线',()=>run("!!document.querySelector('[data-process-group-toggle]')"))
 await run("for(const e of document.querySelectorAll('[data-process-group-toggle]'))if(e.getAttribute('aria-expanded')==='false')e.click();true")
 await wait('状态环',()=>run("!!document.querySelector('.process-command-trigger')"))
 await delay(400)
 console.log('TRIGGER',await run("document.querySelector('.process-command-trigger')?.outerHTML"))
 await run("document.querySelector('.process-command-trigger').click()")
 await delay(850)
 await debug()
 await snap('click')
 await wait('反馈',()=>run("document.querySelector('[data-run-output]')?.innerText.includes('Checking project configuration')"))
 await debug()
 await snap('running')
 const click=async selector=>{await wait(selector,()=>run("!!document.querySelector("+JSON.stringify(selector)+")"),2500);await run("document.querySelector("+JSON.stringify(selector)+").click()");await delay(310)}
 const switchTo=async name=>click('[data-session-switch-title="'+name+'"]')
 await click('[aria-label="收起右侧工作区"]')
 assert(await run("!!document.querySelector('[data-workspace-pane=workspace][data-workspace-open=false]')"))
 await click('[aria-label="展开右侧工作区"]')
 await wait('收起后仍可继续',()=>run("document.querySelector('[data-run-output]')?.innerText.includes('Checking project configuration')"),2000)
 await switchTo('对照会话')
 assert(await run("!document.querySelector('[data-run-workbench]') && document.body.innerText.includes('仅供会话隔离测试')"))
 await switchTo('检查测试结果')
 await wait('切回来仍显示同一任务',()=>run("document.querySelector('[data-run-output]')?.innerText.includes('Checking project configuration')"),2500)
 console.log('PROOF: collapse, reopen, switch, return')
 await wait('非零退出码',()=>run("!!document.querySelector('[data-run-exit-code=\"7\"]')"),24500)
 await snap('failure')
 await debug()
 assert(await run("document.querySelector('[data-run-output]').innerText.includes('Error: config.json not found')"))
 assert.equal(fs.readFileSync(marker,'utf8').trim(),'run')
 await click('[data-run-workbench] [title="查看当前工作区的全部改动"]')
 await wait('改动浮层',()=>run("!!document.querySelector('[data-testid=on-demand-overlay-panel]')"))
 await snap('changes')
 await click('[data-run-workbench] [title="查看当前工作区的全部改动"]')
 await click('[aria-label="关闭 运行详情"]')
 await wait('关闭',()=>run("!document.querySelector('[data-run-workbench]')"))
 const openLatest=async()=>{
   await wait('工具记录',()=>run("!!document.querySelector('[data-process-group-toggle]')"))
   await run("for(const e of document.querySelectorAll('[data-process-group-toggle]'))if(e.getAttribute('aria-expanded')==='false')e.click();true")
   await wait('历史记录状态环',()=>run("!!document.querySelector('.process-command-trigger')"))
   await delay(300)
   await run("[...document.querySelectorAll('.process-command-trigger')].at(-1).click()")
 }
 await openLatest()
 await wait('历史记录恢复',()=>run("!!document.querySelector('[data-run-exit-code=\"7\"]')"))
 assert.equal(fs.readFileSync(marker,'utf8').trim(),'run')
 console.log('PROOF: overlay, close, reopen from history')
 await stop()
 await launch()
 if(!await run("!!document.querySelector('[data-process-group-toggle]')")) await switchTo('检查测试结果')
 await openLatest()
 await wait('重启安装版后从历史恢复',()=>run("!!document.querySelector('[data-run-exit-code=\"7\"]')"))
 assert.equal(fs.readFileSync(marker,'utf8').trim(),'run')
 assert.equal(calls,2)
 console.log('PROOF: installed app restart persisted failure; execution count: 1')
 fs.writeFileSync(path.join(sessionDir,'config.json'),'{}')
 await run(editor+".focus()")
 await cdp('Input.insertText',{text:'已补上配置文件，请再检查一次。'})
 await delay(200)
 await key()
 await wait('新的工具记录',()=>run("document.querySelectorAll('[data-process-group-toggle]').length>=2"))
 await openLatest()
 await wait('成功状态',()=>run("!!document.querySelector('[data-run-exit-code=\"0\"]')"),24500)
 await delay(600)
 assert(await run("document.querySelector('[data-run-output]').innerText.includes('Configuration OK')"))
 assert.equal(fs.readFileSync(marker,'utf8').trim(),'run\nrun')
 await snap('success')
 console.log('PASS: exactly two intentional command invocations')
}
runTest().then(()=>{
 fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({platform:process.platform,arch:process.arch,packagedApp:true,mockModel:true,mockKeychain:true,realShell:true,exitCodes:[7,0],invocations:2,retainedAfterRestart:true},null,2))
 console.log('CARPUS_MAC_RUN_WORKBENCH_ACCEPTANCE')
}).catch(async error=>{
 console.error('VERIFY',error)
 if(target)try{await debug();await snap('diagnostic')}catch{}
 process.exitCode=1
}).finally(async()=>{
 await stop()
 server?.close()
 server?.closeAllConnections()
 if(logFd!==undefined)fs.closeSync(logFd)
 fs.rmSync(home,{recursive:true,force:true})
})
