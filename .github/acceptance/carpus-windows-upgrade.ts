import { createRequire } from 'node:module'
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
    await Bun.sleep(500)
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
    const timer = setTimeout(() => { ws.close(); reject(new Error(method + ' timed out')) }, 12_000)
    const done = (error: unknown, result?: unknown) => {
      clearTimeout(timer); ws.close()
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
  const p = Bun.spawn([exe, '--enable-logging=stderr', '--disable-gpu', '--use-mock-keychain', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port], { cwd: join(installed, 'current'), env, stdout: 'inherit', stderr: 'inherit' })
  const target = await until('real Carpus Electron renderer', async () => {
    if (p.exitCode !== null) throw new Error('Installed app exited before CDP attachment (code ' + p.exitCode + ')')
    for (const t of await targets(port)) {
      if (t.type !== 'page' || !t.url?.startsWith('file:')) continue
      if (await evalPage(t, "Boolean(window.electronAPI?.getSettings && document.getElementById('root')?.childElementCount)")) return t
    }
    return null
  }, 120_000)
  return { p, target }
}
async function closeApp(port: number, process: ReturnType<typeof Bun.spawn>): Promise<void> {
  const browser = await getJson('http://127.0.0.1:' + port + '/json/version')
  await cdp(browser.webSocketDebuggerUrl, 'Browser.close')
  await until('graceful exit of installed Carpus', async () => process.exitCode !== null, 35_000)
  invariant(await process.exited === 0, 'Installed app did not exit normally')
}
async function windowsProcIds(): Promise<number[]> {
  const proc = Bun.spawn([powershell, '-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='Carpus.exe'\" | Where-Object { $_.ExecutablePath -ieq $env:CARPUS_TEST_EXE } | ForEach-Object { $_.ProcessId }"],
    { env, stdout: 'pipe', stderr: 'inherit' })
  const stdout = await new Response(proc.stdout).text()
  invariant(await proc.exited === 0, 'Could not query the isolated app process')
  return stdout.trim().split(/\s+/).filter(Boolean).map(Number)
}

const v344 = '0.19.344', v345 = '0.19.345'
const published = await getJson('https://api.github.com/repos/xhslam/Carpus/releases/latest')
invariant(published.tag_name === 'v' + v344, 'Public latest moved; cannot isolate the old updater from a later release')
const setup = join(root, 'baseline.exe')
const releaseUrl = 'https://github.com/xhslam/Carpus/releases/download/v0.19.344/Carpus-0.19.344-win-x64.exe'
const download = await fetch(releaseUrl, { signal: AbortSignal.timeout(180_000) })
invariant(download.ok && download.body, 'Could not download the official v0.19.344 installer')
await pipeline(Readable.fromWeb(download.body as any), createWriteStream(setup, { flags: 'wx' }))
invariant(await sha256(setup) === 'f641291cf9014111d755fee4a58098e76b26b8d2c6617fef20be89ab55ad6303', 'Official baseline installer hash mismatch')
const setupProcess = Bun.spawn([setup, '--silent', '--installto', installed, '--log', join(root, 'setup.log')], { env, stdout: 'inherit', stderr: 'inherit' })
invariant(await setupProcess.exited === 0, 'Official baseline installation failed')
await until('official package installation completed', async () => versionManifest(join(installed, 'current')) === v344)
const installedAsar = join(installed, 'current', 'resources', 'app.asar')
const oldHash = await sha256(installedAsar)
const original = await openApp(19222)
const nonce = 'Windows real update ' + randomUUID()
const session = await evalPage(original.target, "(async()=>{const app=window.electronAPI; await app.updateSettings({themeMode:'light'}); const s=await app.createAgentSession(" + JSON.stringify(nonce) + "); return {id:s.id,title:s.title,theme:(await app.getSettings()).themeMode};})()")
invariant(session.id && session.title === nonce && session.theme === 'light', 'The official old app failed to create test session/settings')
console.log('Official v0.19.344 installer launched and persisted a real session plus a setting.')

const nupkg = readdirSync(out).filter(n => /^(com\.carpus\.app-0\.19\.345(?:-win)?-full)\.nupkg$/.test(n))
invariant(nupkg.length === 1, 'Staged successor package is missing/ambiguous')
const installPackages = join(installed, 'packages')
mkdirSync(installPackages, { recursive: true })
copyFileSync(join(out, nupkg[0]!), join(installPackages, nupkg[0]!))
const sha = await sha256(join(out, nupkg[0]!))
const expectedAsar = await sha256(join(out, 'win-unpacked', 'resources', 'app.asar'))
invariant(expectedAsar !== oldHash, 'Old and staged application ASARs unexpectedly match')
const originalHelper = readFileSync(join(installed, 'current', 'resources', 'windows-update', 'apply.ps1'), 'utf8')
const helper = Bun.spawn([powershell, '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(originalHelper, 'utf16le').toString('base64')], {
  cwd: installed,
  env: { ...env, CARPUS_UPDATE_ROOT: installed, CARPUS_UPDATE_PID: String(original.p.pid), CARPUS_UPDATE_FROM: v344, CARPUS_UPDATE_TO: v345,
    CARPUS_UPDATE_FILE: nupkg[0]!, CARPUS_UPDATE_SHA256: sha },
  stdout: 'inherit', stderr: 'inherit',
})
const applyStarted = performance.now()
await closeApp(19222, original.p)
const exit = await helper.exited
const updateLog = join(installed, 'carpus-update.log')
if (existsSync(updateLog)) console.log(readFileSync(updateLog, 'utf8'))
invariant(exit === 0, 'Unmodified released Windows update helper failed to apply the staged package')
invariant(versionManifest(join(installed, 'current')) === v345 && await sha256(installedAsar) === expectedAsar, 'Installed candidate payload did not match the staged build')
const backup = readFileSync(join(installed, 'carpus-update.previous'), 'utf8').trim()
invariant(/^\.carpus-previous-[a-f0-9]{32}$/.test(backup) && await sha256(join(root, backup, 'resources', 'app.asar')) === oldHash, 'Helper did not preserve the exact prior program backup')
const autoRestart = await until('native helper restarted the replacement application', async () => {
  const pids = await windowsProcIds()
  return pids.length ? pids : null
})
console.log('New process observed after explicit test quit: ' + Math.round(performance.now() - applyStarted) + ' ms (includes application teardown and native replacement; not UI ready).')
console.log('Released helper verified SHA-256, replaced the full staged version, preserved the old program and automatically started the new application.')
// The helper launches the app without a debugger. Attach a fresh loopback-only
// renderer by stopping only this isolated exe instance, then relaunching.
for (const pid of autoRestart) {
  try { process.kill(pid) } catch (error: any) { if (error.code !== 'ESRCH') throw error }
}
await until('only the isolated helper-launched process has exited', async () => (await windowsProcIds()).length === 0)
const reopenStarted = performance.now()
const updated = await openApp(19223)
const result = await evalPage(updated.target, "(async()=>{const app=window.electronAPI;const p=await app.updater.getPreferences(); const s=await app.getAgentSession(" + JSON.stringify(session.id) + "); return { id:s?.id,title:s?.title,theme:(await app.getSettings()).themeMode,frequency:p.frequency,autoDownload:p.autoDownload};})()")
console.log('Fresh candidate launch to original session/settings read: ' + Math.round(performance.now() - reopenStarted) + ' ms.')
invariant(result.id === session.id && result.title === nonce && result.theme === 'light', 'Real session or existing setting did not survive the packaged upgrade')
invariant(result.frequency === 'startup' && result.autoDownload === false, 'Old profile did not receive opt-in download defaults')
await evalPage(updated.target, "window.electronAPI.openSettingsWindow('about', true)")
await until('actual packaged About update controls', async () => {
  for (const t of await targets(19223)) {
    if (t.type !== 'page' || !t.url?.startsWith('file:')) continue
    if (await evalPage(t, "Boolean(document.querySelector('[aria-label=\"检查频率\"]') && document.querySelector('[aria-label=\"自动下载更新\"]')?.checked === false)")) return true
  }
  return false
}, 30_000)
await closeApp(19223, updated.p)
console.log(JSON.stringify({ baseline: v344, staged: v345, candidateSha: 'b738e6779fae285955cf54cf7835bf425e52ec7d',
  realSettingsAndSessionPreserved: true, actualPackagedAboutVerified: true, updaterOptInMigrated: true, stagedPayloadSHA256: sha, usedPublishedFeedForCandidate: false }, null, 2))
