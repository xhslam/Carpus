'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const { zstdDecompressSync } = require('node:zlib')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const model = 'gpt-6.3-astra', channel = 'astra-legacy', legacy = 'gpt-6.2-astra'
const prompt = 'Carpus Astra exact request acceptance probe'
const answer = 'ASTRA-63 local protocol probe passed'
const efforts = ['low','medium','high','xhigh','max']
const host = '127.0.0.1', cdpPort = 19375, debug = 'http://'+host+':'+cdpPort
const [exe, installer, out] = process.argv.slice(2).map(p=>path.resolve(p))
const appProfile = process.env.APPDATA
const home = process.env.USERPROFILE
const store = path.join(home,'.carpus')
const requests = []
const report = {platform:process.platform, fixture:'TLS loopback, synthetic OAuth only; not a live OpenAI generation', checks:[], requests}
const listen = s => new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,host,()=>resolve(s.address().port))})
let app, proxy, upstream, logfile, t, seq=0
function cdp(url, method, params={}) {
  return new Promise((resolve,reject)=>{
    const ws=new WebSocket(url), id=++seq
    const timer=setTimeout(()=>{ws.close();reject(Error(method+' timeout'))},8000)
    function finish(error,result){clearTimeout(timer);ws.close();if(error)reject(error);else resolve(result)}
    ws.onopen=()=>ws.send(JSON.stringify({id,method,params}))
    ws.onerror=()=>finish(Error(method+' socket error'))
    ws.onmessage=({data})=>{const r=JSON.parse(data);if(r.id===id)finish(r.error?Error(JSON.stringify(r.error)):null,r.result)}
  })
}
async function until(label,read,ms=45000){
  const end=Date.now()+ms;let last
  while(Date.now()<end){try{const value=await read();if(value)return value}catch(e){last=e.message}await sleep(100)}
  throw Error(label+' timed out'+(last?': '+last:''))
}
async function evaluate(expression) {
  const r=await cdp(t.webSocketDebuggerUrl,'Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text)
  return r.result.value
}
async function click(where) {
  const point=await until('visible control '+where,()=>evaluate(`(()=>{const e=${where};if(!e||e.disabled)return null;const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()`))
  for(const type of ['mouseMoved','mousePressed','mouseReleased']){
    await cdp(t.webSocketDebuggerUrl,'Input.dispatchMouseEvent',{type,...point,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1})
  }
}
async function savePng(name){
  const r=await cdp(t.webSocketDebuggerUrl,'Page.captureScreenshot',{format:'png'})
  await fs.writeFile(path.join(out,name),Buffer.from(r.data,'base64'))
}
const textButton = list=>`[...document.querySelectorAll('button')].find(e=>${JSON.stringify(list)}.some(s=>s===(e.getAttribute('title')||e.getAttribute('aria-label')||e.textContent.trim())))`
;(async()=>{
  assert.equal(process.platform,'win32')
  assert.equal(process.env.GITHUB_REPOSITORY,'xhslam/Carpus')
  assert.ok(home && appProfile)
  await fs.mkdir(out,{recursive:true})
  report.installerSha256=createHash('sha256').update(await fs.readFile(installer)).digest('hex')
  const jwtPayload=Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:'carpus-acceptance'}})).toString('base64url')
  const fakeToken='fixture.'+jwtPayload+'.fixture'
  const credential=JSON.stringify({access:fakeToken,refresh:'local-fixture-only',expires:Date.now()+3600000,accountId:'carpus-acceptance'})
  const cert=path.join(out,'fixture-cert.pem')
  upstream=https.createServer({cert:await fs.readFile(cert),key:await fs.readFile(path.join(out,'fixture-key.pem'))},async (req,res)=>{
    if(req.method!=='POST' || !/\/codex\/responses\b/.test(req.url)) {res.writeHead(404).end();return}
    try{
      assert.equal(req.headers.authorization,'Bearer '+fakeToken)
      const chunks=[]; for await (const chunk of req) chunks.push(chunk)
      const bytes=Buffer.concat(chunks)
      const encoding=req.headers['content-encoding']??'identity'
      assert.ok(['identity','zstd'].includes(encoding))
      const body=JSON.parse((encoding==='zstd'?zstdDecompressSync(bytes):bytes).toString('utf8'))
      const lastUser = JSON.stringify(body.input?.filter(e=>e.role==='user').at(-1)??'')
      const selected = efforts.find(e=> lastUser.includes(prompt+' ['+e+']'))
      if(selected)requests.push({path:req.url,requested:selected,model:body.model,effort:body.reasoning?.effort})
      const reply=selected?answer+' ['+selected+']':answer
      const msg={id:'msg_carpus_acceptance_'+(selected??'fixture'),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:reply,annotations:[]}]}
      const payload={id:'resp_carpus_acceptance_'+(selected??'fixture'),status:'completed',output:[msg],usage:{input_tokens:8,output_tokens:7,total_tokens:15}}
      const events=[
        {type:'response.created',response:{id:payload.id,status:'in_progress'}},
        {type:'response.output_item.added',output_index:0,item:{...msg,status:'in_progress',content:[]}},
        {type:'response.output_text.delta',output_index:0,content_index:0,delta:reply},
        {type:'response.output_item.done',output_index:0,item:msg},
        {type:'response.completed',response:payload},
      ]
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
      for(const event of events)res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n')
      res.end()
    }catch(e){res.writeHead(500).end('Unexpected fixture request');console.error('Fixture mismatch',e.name,req.headers['content-encoding']??'identity')}
  })
  const tlsPort=await listen(upstream)
  proxy=http.createServer((_req,res)=>res.writeHead(403).end())
  proxy.on('connect',(req,client,head)=>{
    client.on('error',()=>{})
    if(req.url!=='chatgpt.com:443'){client.end('HTTP/1.1 403 Forbidden\r\n\r\n');return}
    const socket=net.connect(tlsPort,host,()=>{
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if(head.length)socket.write(head)
      client.pipe(socket).pipe(client)
    })
    socket.on('error',()=>client.destroy())
  })
  const proxyPort=await listen(proxy)
  await fs.mkdir(store,{recursive:true})
  const write=(name,data)=>fs.writeFile(path.join(store,name+'.json'),JSON.stringify(data))
  const oldModel={id:legacy,name:'GPT-6.2 Astra',enabled:true}
  await write('settings',{agentChannelId:channel,agentModelId:legacy})
  await write('channels',{version:7,channels:[{id:channel,provider:'openai-codex',name:'ChatGPT (Codex)',baseUrl:'',apiKey:'unused-before-encryption',enabled:true,models:[oldModel],createdAt:1,updatedAt:1}]})
  await write('proxy-settings',{enabled:true,mode:'manual',manualUrl:'http://'+host+':'+proxyPort})
  const env={...process.env,NODE_EXTRA_CA_CERTS:cert}
  for(const key of ['GH_TOKEN','GITHUB_TOKEN','NODE_OPTIONS','ELECTRON_RUN_AS_NODE','CARPUS_DEV','GAMMA_DEV','VITE_DEV_SERVER_URL']) delete env[key]
  const started=Date.now()
  app=spawn(exe,['--remote-debugging-address='+host,'--remote-debugging-port='+cdpPort,'--enable-logging=stderr'],{cwd:path.dirname(exe),env,stdio:['ignore','ignore','pipe'],windowsHide:false})
  logfile=await fs.open(path.join(out,'app.log'),'w')
  app.stderr.on('data',b=>{void logfile.write(b).catch(()=>{})})
  t=await until('actual Carpus page',async()=>{
    if(app.exitCode!==null)throw Error('exit '+app.exitCode)
    return (await (await fetch(debug+'/json/list')).json()).find(x=>x.type==='page'&&x.url.startsWith('file:')&&x.webSocketDebuggerUrl)
  })
  const editor='document.querySelector(".tiptap[contenteditable=true], .ProseMirror[contenteditable=true]")'
  await until('app preload and renderer',()=>evaluate('typeof window.electronAPI?.listChannels==="function" && !!document.querySelector("#root > *")'))
  if(!await evaluate('!!'+editor))await click(textButton(['新建','New chat','新建会话']))
  await until('editor',()=>evaluate('!!'+editor))
  report.editorReadyMs=Date.now()-started
  const models=await evaluate(`(async()=>{ const api=window.electronAPI; const c=(await api.listChannels()).find(c=>c.id===${JSON.stringify(channel)}); if(c)await api.updateChannel(c.id,{apiKey:${JSON.stringify(credential)}}); return c?.models.map(({id,name,enabled})=>({id,name,enabled})); })()`)
  assert.equal(models.filter(m=>m.id===model&&m.enabled).length,1)
  assert.ok(models.some(m=>m.id===legacy&&m.enabled))
  report.checks.push('legacy channel contains 6.3 once; 6.2 retained')
  const trigger='document.querySelector("button.model-selector-trigger")'
  await click(trigger)
  const input='document.querySelector("input[placeholder=\\"搜索模型...\\"]")'
  await until('model search ready',()=>evaluate('!!'+input))
  await evaluate(input+'.focus()')
  await cdp(t.webSocketDebuggerUrl,'Input.insertText',{text:'GPT-6.3 Astra'})
  const choice='[...document.querySelectorAll("button[aria-pressed]")].find(e=>e.textContent.trim()==="GPT-6.3 Astra")'
  await until('Astra in real picker',()=>evaluate('!!('+choice+')'))
  await savePng('01-model-picker.png')
  await click(choice)
  await until('exact selection persisted',()=>evaluate(`(async()=>((await window.electronAPI.getSettings()).agentModelId===${JSON.stringify(model)}))()`))
  report.checks.push('real picker selected exact model ID')
  const reasoning='document.querySelector(\'button[aria-label="推理设置"]\')'
  const slider='document.querySelector(\'[data-ces-effort-row] [role="slider"]\')'
  const send='document.querySelector(\'button[aria-label="发送消息"]\')'
  async function key(key,code){
    for(const type of ['keyDown','keyUp'])await cdp(t.webSocketDebuggerUrl,'Input.dispatchKeyEvent',
      {type,key,code:key,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code})
  }
  for(const [i,effort] of efforts.entries()){
    const visible=await evaluate(`(()=>{const b=${reasoning};return !!(b&&b.getClientRects().length)})()`)
    if(!visible)await click('document.querySelector(\'button[aria-label="更多工具"]\')')
    await click(reasoning)
    await until('exactly five reasoning levels',()=>evaluate(slider+'?.getAttribute("aria-valuemax")==="4"'))
    await evaluate(slider+'.focus()')
    await key('Home',36)
    for(let n=0;n<i;n++){
      await key('ArrowRight',39)
      await sleep(125)
    }
    await until('effort position '+effort,()=>evaluate(slider+'.getAttribute("aria-valuenow")==='+JSON.stringify(String(i))))
    if(i===4)await savePng('02-max-effort.png')
    // The first outside click can be consumed by a Radix modal to dismiss it.
    await key('Escape',27)
    await sleep(150)
    await key('Escape',27)
    await until('popover closed before editing',()=>evaluate('!'+slider))
    await click(editor)
    await evaluate(editor+'.focus()')
    await until('editor has focus',()=>evaluate(editor+'.contains(document.activeElement)'))
    const inputText=prompt+' ['+effort+']'
    await cdp(t.webSocketDebuggerUrl,'Input.insertText',{text:inputText})
    await until('trusted prompt is present',()=>evaluate(editor+'.innerText.includes('+JSON.stringify(inputText)+')'))
    await click(send)
    await until('actual OAuth request using '+effort,()=>requests.some(r=>r.requested===effort),50000)
    const rows=requests.filter(r=>r.requested===effort)
    assert.ok(rows.every(r=>r.model===model&&r.effort===effort),JSON.stringify(rows))
    const expected=answer+' ['+effort+']'
    await until('streaming '+effort+' output',()=>evaluate(`document.body.innerText.includes(${JSON.stringify(expected)})`))
    await until('turn completed',()=>evaluate('!!'+send))
    report.checks.push(effort+': real picker, actual Codex request, displayed fixture stream')
  }
  await savePng('03-all-five-completed.png')
  report.result='passed'
})().catch(async e=>{
  report.result='failed'; report.error=e.stack
  if(t) {await savePng('failure.png').catch(()=>{}); report.visible=await evaluate('document.body.innerText.slice(-4500)').catch(()=>undefined)}
  process.exitCode=1
}).finally(async()=>{
  await fs.rm(path.join(out,'fixture-key.pem'),{force:true}).catch(()=>{})
  await fs.rm(path.join(out,'fixture-cert.pem'),{force:true}).catch(()=>{})
  await fs.writeFile(path.join(out,'result.json'),JSON.stringify(report,null,2))
  console.log('CARPUS_ASTRA63 '+JSON.stringify(report))
  if(app?.pid)spawn('taskkill',['/PID',String(app.pid),'/T','/F'],{stdio:'ignore',windowsHide:true})
  proxy?.closeAllConnections(); proxy?.close(); upstream?.closeAllConnections(); upstream?.close()
  setTimeout(()=>process.exit(process.exitCode??0),900)
})
