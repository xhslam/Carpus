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
const installed = join(root, 'app')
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
invariant(published.tag_name === 'v' + v345, 'Expected exact public bridge release before running live negative control')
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
const installedAsar = join(installed, 'current', 'resources', 'app.asar')
const oldHash = await sha256(installedAsar)
const original = await openApp(19222)
const nonce = 'Windows real update ' + randomUUID()
const session = await evalPage(original.target, "(async()=>{const app=window.electronAPI; await app.updateSettings({themeMode:'light'}); const s=await app.createAgentSession(" + JSON.stringify(nonce) + "); return {id:s.id,title:s.title,theme:(await app.getSettings()).themeMode};})()")
invariant(session.id && session.title === nonce && session.theme === 'light', 'The official old app failed to create test session/settings')
console.log('Created actual Carpus session/setting in old running renderer.')

const bridge=await getJson('https://api.github.com/repos/xhslam/Carpus/releases/tags/v0.19.345')
const names=bridge.assets.map((a:any)=>a.name.toLowerCase())
invariant(bridge.prerelease===false && !bridge.draft && names.includes('releases.win-v2.json') && names.includes('com.carpus.app-0.19.345-win-v2-full.nupkg') && names.includes('carpus-0.19.345-win-x64.exe') && !names.includes('releases.win.json') && !names.includes('latest.yml'),'Actual public regular bridge is not independently addressable on v2 only')
const joined=await getJson('https://github.com/xhslam/Carpus/releases/download/v0.19.345/releases.win-v2.json')
invariant(joined.Assets?.length===1 && joined.Assets[0].FileName==='com.carpus.app-0.19.345-win-v2-full.nupkg','Unexpected public v2 feed')
await evalPage(original.target,'window.electronAPI.updater.checkForUpdates()')
const before=await evalPage(original.target,'window.electronAPI.updater.getStatus()')
invariant(before.status==='not-available','Old .344 unexpectedly offers '+JSON.stringify(before))
await nap(15000)
const after=await evalPage(original.target,'window.electronAPI.updater.getStatus()')
invariant(original.p.exitCode===null && original.p.signalCode===null && after.status==='not-available' && versionManifest(join(installed,'current'))==='0.19.344','Existing installed .344 did not remain running as current')
invariant(!readdirSync(join(installed,'packages')).some(x=>x.includes('0.19.345')),'Old client fetched the bridge package')
const se=await evalPage(original.target,'window.electronAPI.getAgentSession('+JSON.stringify(session.id)+')')
invariant(se.title===nonce,'Existing session unavailable after quiet old-client check')
await closeApp(19222,original.p)
console.log('Public bridge excluded: actual unmodified .344 checked its real source, stayed running, did not offer or fetch .345, and retained the session.')
