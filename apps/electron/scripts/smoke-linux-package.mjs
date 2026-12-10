// Run only against the locally assembled application and a fresh synthetic profile.
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const bin = resolve(process.argv[2] ?? '')
const home = await mkdtemp(join(tmpdir(), 'carpus-package-smoke-'))
const runtime = join(home, 'run')
await mkdir(runtime, { mode: 0o700 })
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'),
  XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'), XDG_RUNTIME_DIR: runtime }
delete env.ELECTRON_RUN_AS_NODE
const app = spawn(bin, ['--use-mock-keychain', '--no-sandbox', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'],
  { cwd: dirname(bin), env, stdio: ['ignore', 'pipe', 'pipe'] })
let stderr = '', out = '', failure
app.on('error', error => { failure = error })
app.stderr.on('data', x => { stderr = (stderr + x).slice(-20_000) })
app.stdout.on('data', x => { out = (out + x).slice(-10_000) })
const exit = new Promise(resolve => app.once('close', resolve))
const deadline = Date.now() + 65_000
let ready = false

function evaluate(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const timer = setTimeout(() => done(reject, new Error('Renderer CDP timed out')), 2_500)
    const done = (settle, result) => { clearTimeout(timer); socket.close(); settle(result) }
    socket.addEventListener('error', () => done(reject, new Error('Renderer CDP socket failed')), { once: true })
    socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
      expression: 'location.protocol === "file:" && !!window.electronAPI && !!document.querySelector("#root button,#root [role=button]") && !document.title.includes("无法加载")',
      returnByValue: true,
    } })), { once: true })
    socket.addEventListener('message', event => {
      const reply = JSON.parse(event.data)
      if (reply.id === 1) done(resolve, reply.result?.result?.value === true)
    })
  })
}

try {
  while (Date.now() < deadline) {
    if (failure) throw failure
    if (app.exitCode !== null) throw new Error('Assembled application exited before mounting its main renderer')
    const port = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1]
    if (port) {
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2_000) })
        const target = (await response.json()).find(page => page.type === 'page' &&
          typeof page.url === 'string' && page.url.endsWith('/renderer/index.html'))
        if (target?.webSocketDebuggerUrl && await evaluate(target.webSocketDebuggerUrl)) { ready = true; break }
      } catch { /* During startup, the browser target may not have attached yet. */ }
    }
    await pause(350)
  }
  if (!ready) throw new Error('Packaged Carpus renderer did not mount with the real preload bridge')
  console.log('Packaged Carpus launched and main renderer/preload verified.')
} catch (error) {
  console.error(out, stderr)
  throw error
} finally {
  if (app.exitCode === null) app.kill('SIGTERM')
  await Promise.race([exit, pause(3_000)])
  if (app.exitCode === null && app.signalCode === null) app.kill('SIGKILL')
  await rm(home, { recursive: true, force: true })
}
