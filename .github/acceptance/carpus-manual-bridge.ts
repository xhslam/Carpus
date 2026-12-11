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
const installed = join(process.env.LOCALAPPDATA!, 'com.carpus.app')
if(existsSync(installed))throw Error('This default-path test must start on a disposable, clean Windows runner')
const exe = join(installed, 'current', 'Carpus.exe')
const profile = join(root, 'profile')
const appData = join(profile, 'roaming')
const localData = join(profile, 'local')
const out = resolve('apps/electron/out')
const Ws = createRequire(resolve('apps/electron/package.json'))('ws')
const mode = process.argv[2]; invariant(['staged','feed'].includes(mode), 'unknown test mode')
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
const setupProcess = launch([setup, '--silent', '--log', join(root, 'setup.log')], { env, stdout: 'inherit', stderr: 'inherit' })
invariant(await setupProcess.exited === 0, 'Official baseline installation failed')
await until('official package installation completed', async () => versionManifest(join(installed, 'current')) === oldVersion)
console.log('Installed',oldVersion,'mode',mode)
const installedAsar = join(installed, 'current', 'resources', 'app.asar')
const oldHash = await sha256(installedAsar)
const original = await openApp(19222)
const nonce = 'Windows real update ' + randomUUID()
const session = await evalPage(original.target, "(async()=>{const app=window.electronAPI; await app.updateSettings({themeMode:'light'}); const s=await app.createAgentSession(" + JSON.stringify(nonce) + "); return {id:s.id,title:s.title,theme:(await app.getSettings()).themeMode};})()")
invariant(session.id && session.title === nonce && session.theme === 'light', 'The official old app failed to create test session/settings')
console.log('Created actual Carpus session/setting in old running renderer.')

const modeTag='0.19.345', newInstaller=join(out,'Carpus-0.19.345-win-x64.exe')
const packageFile=join(out,'com.carpus.app-0.19.345-win-v2-full.nupkg')
invariant(!readdirSync(out).some(f=>f.toLowerCase()==='releases.win.json'),'Final regular accepted artifacts must exclude legacy feed')
invariant(/<channel>win<\/channel>/i.test(readFileSync(join(installed,'current','sq.version'),'utf8')),'Legacy official package does not have the expected published channel')
const expectManifest=JSON.parse(readFileSync(join(out,'releases.win-v2.json'),'utf8')).Assets.find((a:any)=>a.Version===modeTag && a.PackageId==='com.carpus.app' && a.Type==='Full')
invariant(expectManifest?.FileName==='com.carpus.app-0.19.345-win-v2-full.nupkg' && String(expectManifest.SHA256).toLowerCase()===await sha256(packageFile),'Archive digest must match accepted native feed')
console.log('Accepted official installer artifact SHA-256:',await sha256(newInstaller))
await closeApp(19222, original.p)
const p=launch([newInstaller,'--silent','--log',join(root,'bridge.log')],{env,stdout:'inherit',stderr:'inherit'})
invariant(await p.exited===0,'Manual in-place installation did not complete')
await until('in-place installed release version',async()=>versionManifest(join(installed,'current'))===modeTag)
const pshash="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression.FileSystem;$a=[IO.Compression.ZipFile]::OpenRead($env:CARPUS_TEST_NUPKG);try{$s=$a.GetEntry('lib/app/resources/app.asar').Open();$h=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($h.ComputeHash($s)).Replace('-','').ToLowerInvariant()}finally{$s.Dispose();$h.Dispose()}}finally{$a.Dispose()}"
const hc=launch([powershell,'-NoProfile','-NonInteractive','-Command',pshash],{env:{...env,CARPUS_TEST_NUPKG:packageFile},stdout:'pipe',stderr:'inherit'})
let eq='';for await(const b of hc.stdout!)eq+=b.toString()
invariant(await hc.exited===0 && eq.trim()!==oldHash && eq.trim()===await sha256(installedAsar),'Newly installed ASAR must match the accepted .345 release artifact')
invariant(/<channel>win-v2<\/channel>/.test(readFileSync(join(installed,'current','sq.version'),'utf8')),'Actual official new installer must express v2 in installed metadata')
const stub=launch([join(installed,'Carpus.exe'),'--enable-logging=stderr','--disable-gpu','--use-mock-keychain','--remote-debugging-address=127.0.0.1','--remote-debugging-port=19223'],{cwd:installed,env,stdout:'inherit',stderr:'inherit'})
const target=await until('actual default installed shim opens the correct renderer',async()=>{for(const t of await targets(19223)){if(t.type!=='page'||!t.url?.startsWith('file:'))continue;try{if(await evalPage(t,"typeof window.electronAPI?.getSettings==='function' && !!document.querySelector('#root > *')"))return t}catch{}}return null},100_000)
const updated={target}
const result=await evalPage(updated.target,"(async()=>{const app=window.electronAPI;const se=await app.getAgentSession("+JSON.stringify(session.id)+");const s=await app.getSettings();const p=await app.updater.getPreferences();return {id:se?.id,title:se?.title,theme:s.themeMode,download:p.autoDownload,frequency:p.frequency}})()")
invariant(result.id===session.id && result.title===nonce && result.theme==='light' && result.download===false && result.frequency==='startup','In-place upgrade did not preserve real user session/settings or new opt-in defaults')
await evalPage(updated.target,"window.electronAPI.openSettingsWindow('about', true)")
await until('new About UI visible',async()=>{for(const t of await targets(19223)){if(t.type!=='page'||!t.url?.startsWith('file:'))continue;try{if(await evalPage(t,"!!document.querySelector('[aria-label=自动下载更新]')"))return true}catch{}}return null})
await evalPage(updated.target, "window.electronAPI.updater.checkForUpdates()").catch(()=>{})
const official=await until('bridge is up to date against current official GitHub source',async()=>{const r=await evalPage(updated.target,'window.electronAPI.updater.getStatus()');if(r.status==='error')throw Error(r.error);return r.status==='not-available'?r:null},90_000)
invariant(official.status==='not-available','Public source isolation not proven')
const browser=await getJson('http://127.0.0.1:19223/json/version')
await cdp(browser.webSocketDebuggerUrl,'Browser.close')
await until('default installed app exits gracefully after checking session',async()=>(await windowsProcIds()).length===0)
if(stub.exitCode!==null)invariant(stub.exitCode===0,'Installed execution shim did not exit successfully')
console.log(JSON.stringify({manualBridgeInstalled:true,defaultDirectoryBothSetups:true,realRootShimLaunchedRenderer:true,installedChannel:"win-v2",noLegacyManifest:true,actualOfficialSourceNoUnsolicitedUpgrade:true,from:'0.19.344',to:'0.19.345',exactWindowsInstallersha256:await sha256(newInstaller),matchedInstallerArchive:true,realSessionAndThemeRetained:true,actualNewUpdaterUi:true}))
