import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { VelopackAsset } from 'velopack'

export interface PreparedWindowsHandoff {
  commit(): Promise<void>
  cancel(): void
}

/** A created OS process is not an installer: it must validate the installation and take
 * its lock before Carpus tears down any service. Never weaken the OS script policy. */
export async function prepareWindowsUpdateHandoff(executable: string, resources: string, currentVersion: string, asset: VelopackAsset): Promise<PreparedWindowsHandoff> {
  const current = dirname(executable)
  if (basename(current).toLowerCase() !== 'current' || basename(executable).toLowerCase() !== 'carpus.exe') throw new Error('Windows 应用没有通过标准安装包安装')
  const root = dirname(current)
  if (!process.env.SystemRoot || !/^[0-9a-f]{64}$/i.test(asset.SHA256)) throw new Error('更新辅助进程缺少系统路径或更新包摘要')
  if (!/^com\.carpus\.app-\d+\.\d+\.\d+-win-v2-full\.nupkg$/.test(asset.FileName)) throw new Error('更新包文件名不可用')
  const pkg = lstatSync(join(root, 'packages', asset.FileName))
  if (!pkg.isFile() || pkg.isSymbolicLink() || pkg.size !== asset.Size) throw new Error('更新包尚未就绪')
  const script = join(resources, 'windows-update', 'apply.ps1')
  const installedScript = lstatSync(script)
  if (!installedScript.isFile() || installedScript.isSymbolicLink()) throw new Error('随应用安装的更新程序不可用')
  const id = randomUUID()
  const child = spawn(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script], {
      // The relay needs its console pipes; its independently-created worker owns
      // the lock and completes replacement after libuv disposes the relay job.
      cwd: root, detached: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      env: { ...process.env, CARPUS_UPDATE_ROOT: root, CARPUS_UPDATE_PID: String(process.pid),
        CARPUS_UPDATE_FROM: currentVersion, CARPUS_UPDATE_TO: asset.Version,
        CARPUS_UPDATE_FILE: asset.FileName, CARPUS_UPDATE_SHA256: asset.SHA256, CARPUS_HANDOFF_TOKEN: id, CARPUS_UPDATE_STAGE: 'relay' },
    })
  let buffer = '', stderr = '', stdoutDiagnostic = '', phase: 'starting' | 'ready' | 'committing' | 'armed' | 'stopped' = 'starting'
  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectPending: (e: Error) => void = () => {}, ready: () => void = () => {}, armed: () => void = () => {}
  const clear = () => { if (timer) clearTimeout(timer); timer = undefined }
  const releasePipes = () => { child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); child.unref() }
  const stop = (detail: string) => {
    if (phase === 'armed' || phase === 'stopped') return
    phase = 'stopped'; clear()
    try { if (child.exitCode === null) child.kill() } catch {}
    releasePipes()
    if (stderr.trim() || stdoutDiagnostic.trim()) console.warn('[Windows 更新] 安装器未接管:', (stderr.trim() || stdoutDiagnostic.trim()).slice(-700))
    rejectPending(new Error('Windows 更新器未能接管；应用不会为这次更新退出。' + detail))
  }
  const deadline = () => { clear(); timer = setTimeout(() => stop('连接更新器超时。'), 15_000) }
  const prepared = new Promise<void>((resolve,reject) => { ready=resolve; rejectPending=reject; deadline() })
  child.stderr.setEncoding('utf8').on('data',(s: string) => { stderr=(stderr+s).slice(-1200) })
  child.stdout.setEncoding('utf8').on('data',(s: string) => {
    buffer += s
    if(buffer.length>4096){stop('响应无效。');return}
    for(let lineEnd=buffer.indexOf('\n');lineEnd>=0;lineEnd=buffer.indexOf('\n')){
      const line=buffer.slice(0,lineEnd).trim();buffer=buffer.slice(lineEnd+1)
      if(line==='CARPUS_READY '+id && phase==='starting'){ phase='ready'; clear(); ready() }
      else if(line==='CARPUS_ARMED '+id && phase==='committing'){ phase='armed'; clear(); armed(); releasePipes() }
      else if (line) stdoutDiagnostic = (stdoutDiagnostic + line + '\n').slice(-700)
    }
  })
  child.on('error',() => stop('无法启动系统安装器。'))
  // close (not exit) waits for pending stdout/stderr and their diagnostics.
  child.once('close',(code, signal) => stop(`系统安装器提前退出 (${code ?? signal})。`))
  child.stdin.on('error',() => stop('安装器连接已断开。'))
  await prepared
  return {
    cancel: () => stop('已取消。'),
    commit: () => new Promise<void>((resolve,reject) => {
      if(phase!=='ready'){reject(new Error('Windows 更新器尚未就绪。'));return}
      phase='committing'; armed=resolve; rejectPending=reject; deadline()
      child.stdin.end('CARPUS_COMMIT '+id+'\n')
    }),
  }
}
