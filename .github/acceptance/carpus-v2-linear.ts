import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { setTimeout as nap } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, readFileSync, readdirSync, copyFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== 'xhslam/Carpus') throw new Error('Test only on the expected Windows CI runner')
const root = join(process.env.RUNNER_TEMP!, 'cv-' + randomUUID().slice(0, 8))
let installed = join(root, 'legacy')
let exe = join(installed, 'current', 'Carpus.exe')
const profile = join(root, 'profile')
const appData = join(profile, 'roaming')
const localData = join(profile, 'local')
const out = resolve('apps/electron/out')
const Ws = createRequire(resolve('apps/electron/package.json'))('ws')
process.on('uncaughtExceptionMonitor',err=>{const snap:any={error:String(err),root,installed};for(const f of ['carpus-update.log','carpus-update.previous','carpus-update.failed','current/sq.version'])try{snap[f]=readFileSync(join(installed,f),'utf8').slice(-1500)}catch{};try{snap.files=readdirSync(installed)}catch{};console.error('FINAL NATIVE DIAGNOSTIC',JSON.stringify(snap))})
const mode = 'staged'; invariant(['staged','feed'].includes(mode), 'unknown test mode')
function launch(argv: string[], opts: any) { const child = spawn(argv[0], argv.slice(1), {cwd:opts.cwd,env:opts.env,windowsHide:false,stdio:['ignore',opts.stdout,opts.stderr]});const exited = new Promise<number|null>((res,rej)=>{child.once('error',rej);child.once('exit',res)});return Object.assign(child,{exited}) }
const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
for (const dir of [root, profile, appData, localData]) mkdirSync(dir)
const env = { ...process.env, CARPUS_TEST_EXE: exe, ELECTRON_ENABLE_LOGGING: '1' }
delete env.ELECTRON_RUN_AS_NODE
delete env.NODE_OPTIONS
delete env.GH_TOKEN
delete env.GITHUB_TOKEN

function invariant(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message) }
async function sha256(file: string): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}
function versionManifest(dir: string): string {
  return readFileSync(join(dir, 'sq.version'), 'utf8').match(/<version>\s*([0-9.]+)\s*<\/version>/)?.[1] ?? ''
}
async function until<T>(label: string, read: () => Promise<T | null | undefined | false>, timeout = 60_000): Promise<T> {
  const end = Date.now() + timeout
  let error: unknown
  while (Date.now() < end) {
    try { const result = await read(); if (result) return result }
    catch (e) { error = e }
    await nap(500)
  }
  throw new Error(label + ' timed out: ' + String(error ?? 'condition not reached'))
}
async function getJson(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(6000) })
  invariant(r.ok, 'HTTP ' + r.status + ': ' + url)
  return r.json() as Promise<any>
}
interface Target { id?: string; type?: string; url?: string; webSocketDebuggerUrl: string }
async function targets(port: number): Promise<Target[]> {
  return getJson('http://127.0.0.1:' + port + '/json/list')
}
async function cdp(socket: string, method: string, params: Record<string, unknown> = {}): Promise<any> {
  const url = new URL(socket)
  invariant(url.protocol === 'ws:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost'), 'CDP must be loopback')
  const ws = new Ws(socket, { handshakeTimeout: 3000 })
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => done(new Error(method + ' timed out')), 15_000)
    const done = (error: unknown, result?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (ws.readyState === Ws.OPEN) ws.close(); else if (ws.readyState === Ws.CONNECTING) ws.terminate()
      if (error) reject(error); else resolve(result)
    }
    ws.on('open', () => ws.send(JSON.stringify({ id: 1, method, params })))
    ws.on('unexpected-response', (_req: unknown, response: { statusCode: number }) => done(new Error(method + ' HTTP ' + response.statusCode)))
    ws.on('error', (error: Error) => done(error))
    ws.on('message', (data: Buffer) => {
      const response = JSON.parse(String(data))
      if (response.id === 1) done(response.error, response.result)
    })
    ws.on('close', (code: number, reason: Buffer) => done(method === 'Browser.close' ? null : new Error(method + ' socket closed: ' + code + ' ' + reason)))
  })
}
async function evalPage(target: Target, expression: string): Promise<any> {
  const output = await cdp(target.webSocketDebuggerUrl, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  invariant(!output.exceptionDetails, JSON.stringify(output.exceptionDetails))
  return output.result.value
}
async function openApp(port: number) {
  const p = launch([exe, '--enable-logging=stderr', '--disable-gpu', '--use-mock-keychain', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port], { cwd: join(installed, 'current'), env, stdout: 'inherit', stderr: 'inherit' })
  let diagnostics = '', ticks = 0
  const target = await until('real Carpus Electron renderer', async () => {
    if (p.exitCode !== null) throw new Error('Installed app exited before CDP attachment (code ' + p.exitCode + ')')
    const pages = (await targets(port)).filter(t=> t.type === 'page' && t.url?.startsWith('file:'))
    for (const t of pages) {
      try { const ready = await evalPage(t, `({url:location.pathname.split('/').pop(),doc:document.readyState,api:typeof window.electronAPI?.getSettings,root:!!document.querySelector('#root > *')})`);diagnostics=JSON.stringify(ready);if(ready.api==='function' && ready.root) return t } catch(e) {diagnostics=String(e)}
    }
    if ((ticks++ % 15)===0) console.log('UI readiness on '+port+': '+pages.length+' local target(s); '+diagnostics)
    return null
  }, 120_000)
  return { p, target }
}
async function closeApp(port: number, process: ReturnType<typeof launch>): Promise<void> {
  const browser = await getJson('http://127.0.0.1:' + port + '/json/version')
  await cdp(browser.webSocketDebuggerUrl, 'Browser.close')
  await until('graceful exit of installed Carpus', async () => process.exitCode !== null, 35_000)
  invariant(await process.exited === 0, 'Installed app did not exit normally')
}
async function windowsProcIds(): Promise<number[]> {
  const proc = launch([powershell, '-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='Carpus.exe'\" | Where-Object { $_.ExecutablePath -ieq $env:CARPUS_TEST_EXE } | ForEach-Object { $_.ProcessId }"],
    { env, stdout: 'pipe', stderr: 'inherit' })
  const stdout = await (async()=>{let output='';for await (const b of proc.stdout!)output+=b.toString();return output})()
  invariant(await proc.exited === 0, 'Could not query the isolated app process')
  return stdout.trim().split(/\s+/).filter(Boolean).map(Number)
}

const v344 = '0.19.344', v345 = '0.19.345'
const published = await getJson('https://api.github.com/repos/xhslam/Carpus/releases/latest')
invariant(published.tag_name === 'v' + v344, 'Public latest moved; cannot isolate the old updater from a later release')
const oldVersion = mode === 'feed' ? '0.19.343' : v344
const toVersion = mode === 'feed' ? v344 : v345
const setup = mode === 'feed' ? join(out, 'Carpus-0.19.343-win-x64.exe') : join(root, 'baseline.exe')
if (mode === 'staged') {
  const releaseUrl = 'https://github.com/xhslam/Carpus/releases/download/v0.19.344/Carpus-0.19.344-win-x64.exe'
  const download = await fetch(releaseUrl, {signal:AbortSignal.timeout(180_000)})
  invariant(download.ok && download.body,'Cannot download official baseline')
  await pipeline(Readable.fromWeb(download.body as any),createWriteStream(setup,{flags:'wx'}))
  invariant(await sha256(setup)==='f641291cf9014111d755fee4a58098e76b26b8d2c6617fef20be89ab55ad6303','Official baseline digest mismatch')
}
const setupProcess = launch([setup, '--silent', '--installto', installed, '--log', join(root, 'setup.log')], { env, stdout: 'inherit', stderr: 'inherit' })
invariant(await setupProcess.exited === 0, 'Official baseline installation failed')
await until('official package installation completed', async () => versionManifest(join(installed, 'current')) === oldVersion)
console.log('Installed',oldVersion,'mode',mode)
let installedAsar = join(installed, 'current', 'resources', 'app.asar')
const oldHash = await sha256(installedAsar)
const original = await openApp(19222)
const nonce = 'Windows real update ' + randomUUID()
const session = await evalPage(original.target, "(async()=>{const app=window.electronAPI; await app.updateSettings({themeMode:'light'}); const s=await app.createAgentSession(" + JSON.stringify(nonce) + "); return {id:s.id,title:s.title,theme:(await app.getSettings()).themeMode};})()")
invariant(session.id && session.title === nonce && session.theme === 'light', 'The official old app failed to create test session/settings')
console.log('Created actual Carpus session/setting in old running renderer.')

const fixture=join(process.env.RUNNER_TEMP!,'carpus-independent-win-v2-feed')
const legacyMetadata=readFileSync(join(installed,'current','sq.version'),'utf8')
invariant(/<channel>win<\/channel>/i.test(legacyMetadata),'Legacy setup channel was not win')
const stable=await fetch('https://github.com/xhslam/Carpus/releases/download/v0.19.344/releases.win.json',{signal:AbortSignal.timeout(60_000)})
invariant(stable.ok,'Could not read untouched official .344 legacy index')
const legacyText=await stable.text(), legacyAssets=JSON.parse(legacyText).Assets
invariant(legacyAssets.some((a:any)=>a.Version==='0.19.344' && a.PackageId==='com.carpus.app' && String(a.SHA256).toLowerCase()==='50c53a5c834c7d1454171d10456a51c1ed3fbedcf2dd9d92ddbcbd6f28f7ef50'),'Existing index must identify verified public .344 package')
const writeFs=await import('node:fs')
writeFs.writeFileSync(join(fixture,'releases.win.json'),legacyText,{flag:'wx'})
// An SDK UpdateManager owns a native installation/log handle until its host exits.
const control=launch([process.execPath,resolve('.runner/.github/acceptance/carpus-legacy-fixture-check.mjs'),installed,fixture],{env,stdout:'inherit',stderr:'inherit'})
invariant(await control.exited===0,'Legacy negative control subprocess failed')
console.log('Native pinned SDK with unmodified public .344 installation metadata does not see the private .346 on win-v2.')
const modeTag='0.19.345', newInstaller=join(out,'Carpus-0.19.345-win-x64.exe')
const packageFile=join(out,'com.carpus.app-0.19.345-win-v2-full.nupkg')
const expectManifest=JSON.parse(readFileSync(join(out,'releases.win-v2.json'),'utf8')).Assets.find((a:any)=>a.Version===modeTag && a.PackageId==='com.carpus.app' && a.Type==='Full')
invariant(expectManifest?.FileName==='com.carpus.app-0.19.345-win-v2-full.nupkg' && String(expectManifest.SHA256).toLowerCase()===await sha256(packageFile),'Archive digest must match accepted native feed')
console.log('Accepted official installer artifact SHA-256:',await sha256(newInstaller))
await closeApp(19222, original.p)
// Leave the native legacy control's installation untouched. The separately accepted
// real .344→.345 setup overwrites the ordinary default install directory. This test
// independently verifies the next in-app update and reads the SAME real user profile.
installed=join(root,'bridge');exe=join(installed,'current','Carpus.exe');env.CARPUS_TEST_EXE=exe
installedAsar=join(installed,'current','resources','app.asar')
const p=launch([newInstaller,'--silent','--installto',installed,'--log',join(root,'bridge.log')],{env,stdout:'inherit',stderr:'inherit'})
invariant(await p.exited===0,'Manual in-place installation did not complete')
await until('in-place installed release version',async()=>versionManifest(join(installed,'current'))===modeTag)
const pshash="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression.FileSystem;$a=[IO.Compression.ZipFile]::OpenRead($env:CARPUS_TEST_NUPKG);try{$s=$a.GetEntry('lib/app/resources/app.asar').Open();$h=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($h.ComputeHash($s)).Replace('-','').ToLowerInvariant()}finally{$s.Dispose();$h.Dispose()}}finally{$a.Dispose()}"
const hc=launch([powershell,'-NoProfile','-NonInteractive','-Command',pshash],{env:{...env,CARPUS_TEST_NUPKG:packageFile},stdout:'pipe',stderr:'inherit'})
let eq='';for await(const b of hc.stdout!)eq+=b.toString()
invariant(await hc.exited===0 && eq.trim()!==oldHash && eq.trim()===await sha256(installedAsar),'Newly installed ASAR must match the accepted .345 release artifact')
const updated=await openApp(19223)
const result=await evalPage(updated.target,"(async()=>{const app=window.electronAPI;const se=await app.getAgentSession("+JSON.stringify(session.id)+");const s=await app.getSettings();const p=await app.updater.getPreferences();return {id:se?.id,title:se?.title,theme:s.themeMode,download:p.autoDownload,frequency:p.frequency}})()")
invariant(result.id===session.id && result.title===nonce && result.theme==='light' && result.download===false && result.frequency==='startup','In-place upgrade did not preserve real user session/settings or new opt-in defaults')
await evalPage(updated.target,"window.electronAPI.openSettingsWindow('about', true)")
await until('new About UI visible',async()=>{for(const t of await targets(19223)){if(t.type!=='page'||!t.url?.startsWith('file:'))continue;try{if(await evalPage(t,"!!document.querySelector('[aria-label=自动下载更新]')"))return true}catch{}}return null})

async function withButton(port:number,label:string,click:boolean) {
  for (const t of await targets(port)) { if(t.type!=='page' || !t.url?.startsWith('file:')) continue
    try { const result=await evalPage(t,`(()=>{const b=Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.trim()===${JSON.stringify(label)} && b.getBoundingClientRect().width>0 && !b.disabled);if(!b)return false;${click?'b.click();':''}return true;})()`); if(result)return true } catch{}
  } return false
}

const bridgeVersion=versionManifest(join(installed,'current'))
invariant(bridgeVersion==='0.19.345' && /<channel>win-v2<\/channel>/.test(readFileSync(join(installed,'current','sq.version'),'utf8')),'One-time new setup did not migrate installed channel')
const target=JSON.parse(readFileSync(join(fixture,'releases.win-v2.json'),'utf8')).Assets[0]
invariant(target.Version==='0.19.346' && target.FileName==='com.carpus.app-0.19.346-win-v2-full.nupkg','Expected only the private successor')
let checked=false
await until('user About discovers private successor',async()=>{if(await withButton(19223,'下载更新',false))return true;if(!checked)checked=await withButton(19223,'检查更新',true);const s=await evalPage(updated.target,'window.electronAPI.updater.getStatus()');if(s.status==='error')throw Error(s.error);return false},85_000)
invariant(!existsSync(join(installed,'packages',target.FileName)),'Opt-in client downloaded before affirmative click')
invariant(await withButton(19223,'下载更新',true),'Could not click download')
await until('real Opt-in About offers restart',async()=>{if(await withButton(19223,'重启更新',false))return true;const s=await evalPage(updated.target,'window.electronAPI.updater.getStatus()');if(s.status==='error')throw Error(s.error);return false},150_000)
const cache=join(installed,'packages',target.FileName)
invariant(await sha256(cache)===String(target.SHA256).toLowerCase() && await sha256(join(fixture,target.FileName))===String(target.SHA256).toLowerCase(),'Downloaded private update digest differs from pin')
invariant(bridgeVersion===versionManifest(join(installed,'current')) && updated.p.exitCode===null,'Downloaded data must not perform unsolicited install')
const oldHash345=await sha256(installedAsar)
invariant(await withButton(19223,'重启更新',true),'Could not click confirmed restart')
let printed=0
await until('installed .346 on disk after the real restart button',async()=>{if(Date.now()-printed>6500){printed=Date.now();const f=join(installed,'carpus-update.log');console.log('Native:',updated.p.exitCode,existsSync(f)?readFileSync(f,'utf8').slice(-900):'no log yet')};return (updated.p.exitCode!==null || updated.p.signalCode!==null) && versionManifest(join(installed,'current'))==='0.19.346'},125_000)
invariant(/<channel>win-v2<\/channel>/.test(readFileSync(join(installed,'current','sq.version'),'utf8')),'Successor lost durable update channel')
invariant(await sha256(installedAsar)===readFileSync(join(fixture,'expected-asar.sha256'),'utf8').trim(),'Installed ASAR is not the private successor production payload')
// The directory swap is atomic; the recovery pointer is published only AFTER
// the new app was launched. Both are mandatory, but they are not simultaneous.
const backup=await until('committed prior-program backup pointer',async()=>{try{const v=readFileSync(join(installed,'carpus-update.previous'),'utf8').trim();return /^\.carpus-previous-[a-f0-9]{32}$/.test(v)?v:null}catch{return null}},60_000)
invariant(/^\.carpus-previous-[a-f0-9]{32}$/.test(backup) && await sha256(join(root,backup,'resources','app.asar'))===oldHash345,'The original binary backup is incorrect')
const restarted=await until('native installer relaunched successor without the driver',async()=>{const p=await windowsProcIds();return p.length?p:null})
const windowPID=await until('native automatic relaunch creates a real main window',async()=>{
  const cmd=launch([powershell,'-NoProfile','-NonInteractive','-Command',"Get-Process -Name Carpus -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq $env:CARPUS_TEST_EXE -and $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.Id }"],{env,stdout:'pipe',stderr:'inherit'})
  let ids='';for await(const b of cmd.stdout!)ids+=b.toString();return await cmd.exited===0&&ids.trim()?ids.trim():null
},90_000)
console.log('Real automatically opened successor window owner PID:',windowPID)
for(const pid of await windowsProcIds()){try{process.kill(pid)}catch(e:any){if(e.code!=='ESRCH')throw e}}
await until('only the isolated automatic launcher shutdown',async()=>(await windowsProcIds()).length===0)
const final=await openApp(19224)
const restored=await evalPage(final.target,"(async()=>{const a=window.electronAPI;const s=await a.getAgentSession("+JSON.stringify(session.id)+");return {id:s?.id,title:s?.title,theme:(await a.getSettings()).themeMode,p:(await a.updater.getPreferences()).autoDownload}})()")
invariant(restored.id===session.id && restored.title===nonce && restored.theme==='light' && restored.p===false,'Successor lost original .344 data or opt-in')
await closeApp(19224,final.p)
console.log(JSON.stringify({officialLegacy:'0.19.344',legacyIgnoredPrivateUpgrade:true,bridge:'0.19.345',channel:'win-v2',successor:'0.19.346',privateSourceOnlyInDisposableClient:true,sameDirectoryProductionBridgeVerifiedIndependently:true,privateClientInFreshProgramFolderWithSameUserData:true,actualAboutDownloadRestart:true,payloadVerified:true,backupVerified:true,automaticRelaunch:true,automaticallyOpenedRealWindow:true,sessionAndThemeThroughBothTransitions:true}))
