import { expect, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import JSZip from 'jszip'

import { fileURLToPath } from 'node:url'
const scriptPath = fileURLToPath(new URL('../../../../resources/windows-update/apply.ps1', import.meta.url))
const powershell = join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
/** The Windows installer deliberately outlives its parent. Bun's synchronous rm
 * can see the worker's cwd or the newly started program before handles close.
 * Retry asynchronously only on known transient Windows sharing failures. */
async function removeWorkerFixture(directory: string): Promise<void> {
  let error: unknown
  for (let i = 0; i < 100; i++) {
    try { rmSync(directory, {recursive: true, force: true}); return }
    catch (e) {
      error = e
      if (!['EBUSY','EACCES','EPERM','ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
    }
    await new Promise(r => setTimeout(r, 150))
  }
  throw error
}
const metadata = (version: string) => `<package><metadata><id>com.carpus.app</id><mainExe>Carpus.exe</mainExe><channel>win-v2</channel><version>${version}</version></metadata></package>`

test.skipIf(process.platform !== 'win32')('Given 真实 Windows 替换助手 When 收到已校验全量包 Then 替换程序而保留外部数据；损坏包不更新', async () => {
  for (const scenario of ['valid', 'corrupt-digest', 'cross-channel']) {
    const verified = scenario === 'valid'
    const testDir = mkdtempSync(join(tmpdir(), 'Carpus update test '))
    try {
      const root = join(testDir, 'com.carpus.app')
      const current = join(root, 'current')
      const packages = join(root, 'packages')
      const filename = 'com.carpus.app-1.0.1-win-v2-full.nupkg'
      const program = readFileSync(join(process.env.SystemRoot!, 'System32', 'where.exe'))
      mkdirSync(current, { recursive: true })
      mkdirSync(packages)
      writeFileSync(join(current, 'sq.version'), metadata('1.0.0'))
      writeFileSync(join(current, 'Carpus.exe'), program)
      writeFileSync(join(current, 'old-only'), 'old program')
      const userData = join(testDir, 'settings.fixture')
      writeFileSync(userData, 'unchanged')
      const zip = new JSZip()
      zip.file('lib/app/Carpus.exe', program)
      zip.file('lib/app/sq.version', scenario === 'cross-channel' ? metadata('1.0.1').replace('win-v2', 'win') : metadata('1.0.1'))
      zip.file('lib/app/resources/app.asar', 'new app')
      const bytes = await zip.generateAsync({ type: 'nodebuffer' })
      writeFileSync(join(packages, filename), bytes)
      const processResult = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', scriptPath], {
        cwd: dirname(root), timeout: 20_000, windowsHide: true,
        env: { ...process.env, CARPUS_UPDATE_ROOT: root, CARPUS_UPDATE_PID: '2147483647', CARPUS_UPDATE_FROM: '1.0.0',
          CARPUS_UPDATE_TO: '1.0.1', CARPUS_UPDATE_FILE: filename,
          CARPUS_UPDATE_SHA256: scenario !== 'corrupt-digest' ? createHash('sha256').update(bytes).digest('hex') : '0'.repeat(64) },
      })
      if (processResult.status !== (verified ? 0 : 1)) {
        throw new Error(`${processResult.error ?? processResult.stderr}\n${existsSync(join(root, 'carpus-update.log')) ? readFileSync(join(root, 'carpus-update.log'), 'utf8') : '(未生成更新日志)'}`)
      }
      expect(readFileSync(join(current, 'sq.version'), 'utf8')).toBe(metadata(verified ? '1.0.1' : '1.0.0'))
      expect(readFileSync(userData, 'utf8')).toBe('unchanged')
      expect(existsSync(join(current, 'old-only'))).toBe(!verified)
      if (verified) {
        const backup = readFileSync(join(root, 'carpus-update.previous'), 'utf8')
        expect(readFileSync(join(testDir, backup, 'old-only'), 'utf8')).toBe('old program')
      }
    } finally {
      try { rmSync(testDir, { force: true, recursive: true, maxRetries: 5, retryDelay: 200 }) } catch (e) { console.warn('临时夹具清理延后', e) }
    }
  }
}, 50_000)

test.skipIf(process.platform !== 'win32')('An uncommitted native handoff leaves a live old app untouched', async () => {
  const dir=mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(),'Carpus opt-in test ')), root=join(dir,'app'), current=join(root,'current')
  const packages=join(root,'packages'), filename='com.carpus.app-1.0.1-win-v2-full.nupkg', token='10000000-1111-4000-b111-100000001111'
  mkdirSync(current,{recursive:true}); mkdirSync(packages);writeFileSync(join(current,'sq.version'),metadata('1.0.0'))
  writeFileSync(join(current,'Carpus.exe'),readFileSync(join(process.env.SystemRoot!,'System32','cmd.exe')))
  writeFileSync(join(packages,filename),'never installed');const live=spawn(join(current,'Carpus.exe'),['/D','/Q','/K'],{stdio:['pipe','ignore','ignore'],windowsHide:true})
  let helper:ReturnType<typeof spawn>|undefined
  try {
    await new Promise<void>((ok,fail)=>{live.once('spawn',ok);live.once('error',fail)})
    helper=spawn(powershell,['-NoProfile','-NonInteractive','-File',scriptPath],{cwd:root,stdio:['pipe','pipe','pipe'],windowsHide:true,env:{
      ...process.env,CARPUS_UPDATE_ROOT:root,CARPUS_UPDATE_PID:String(live.pid),CARPUS_UPDATE_FROM:'1.0.0',
      CARPUS_UPDATE_TO:'1.0.1',CARPUS_UPDATE_FILE:filename,CARPUS_UPDATE_SHA256:'0'.repeat(64),CARPUS_HANDOFF_TOKEN:token}})
    let ack='',stderr=''; const rc=new Promise<number|null>((done,fail)=>{helper!.once('close',done);helper!.once('error',fail)})
    helper.stderr!.setEncoding('utf8').on('data',(data:string)=>{stderr+=data})
    helper.stdout!.setEncoding('utf8').on('data',(data:string)=>{ack+=data;if(ack.includes('CARPUS_READY '+token))helper!.stdin!.end('CANCEL\n')})
    const code=await rc
    if(!ack.includes('CARPUS_READY '+token)){const f=join(root,'carpus-update.log');throw new Error('Missing readiness: helper='+code+', old='+live.exitCode+', '+stderr+' '+(existsSync(f)?readFileSync(f,'utf8'):'no helper log'))}
    expect(ack).toContain('CARPUS_READY '+token); expect(ack).not.toContain('CARPUS_ARMED')
    expect(code).not.toBe(0); expect(live.exitCode).toBeNull();expect(readFileSync(join(current,'sq.version'),'utf8')).toBe(metadata('1.0.0'))
  } finally {
    if(helper?.exitCode===null)helper.kill();live.kill();await new Promise(resolve=>setTimeout(resolve,200))
    rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:150})
  }
}, 20_000)

test.skipIf(process.platform !== 'win32')('Packaged launcher reaches ready and cancellation keeps the original executable alive', async () => {
  const directory = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'Carpus launcher '))
  try {
    const root = join(directory, 'app'), current = join(root, 'current'), resources = join(current, 'resources')
    const packages = join(root, 'packages'), name = 'com.carpus.app-1.0.1-win-v2-full.nupkg'
    mkdirSync(join(resources, 'windows-update'), {recursive: true}); mkdirSync(packages)
    const exe = join(current, 'Carpus.exe')
    writeFileSync(exe, readFileSync(process.execPath))
    writeFileSync(join(resources, 'windows-update', 'apply.ps1'), readFileSync(scriptPath))
    writeFileSync(join(current, 'sq.version'), metadata('1.0.0'))
    writeFileSync(join(packages, name), 'fixture')
    const source = new URL('./windows-update-handoff.ts', import.meta.url).href
    const testMain = join(directory, 'run.ts')
    writeFileSync(testMain, `import {prepareWindowsUpdateHandoff} from ${JSON.stringify(source)};
      const h=await prepareWindowsUpdateHandoff(process.execPath,${JSON.stringify(resources)},'1.0.0',
        {Version:'1.0.1',SHA256:'0'.repeat(64),FileName:${JSON.stringify(name)},Size:7});
      h.cancel(); console.log('ACTUAL_NATIVE_READY_AND_CANCELLED');`)
    const r = spawnSync(exe,[testMain],{cwd:current,timeout:25_000,windowsHide:true,encoding:'utf8'})
    if (r.status !== 0 || !r.stdout?.includes('ACTUAL_NATIVE_READY_AND_CANCELLED')) throw new Error(String(r.error ?? '')+' '+r.stderr+' '+r.stdout)
    expect(readFileSync(join(current,'sq.version'),'utf8')).toBe(metadata('1.0.0'))
  } finally { await removeWorkerFixture(directory) }
}, 40_000)

test.skipIf(process.platform !== 'win32')('Confirmed installer survives the real Node parent exiting and replaces the expected disk payload', async () => {
  const dir=mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(),'Carpus persistent worker '))
  const root=join(dir,'app'),current=join(root,'current'),resources=join(current,'resources'),packages=join(root,'packages')
  const name='com.carpus.app-1.0.1-win-v2-full.nupkg'
  try {
    mkdirSync(join(resources,'windows-update'),{recursive:true});mkdirSync(packages)
    const node=spawnSync('node',['-p','process.execPath'],{encoding:'utf8',windowsHide:true})
    if(node.status!==0)throw new Error('A real Windows Node executable is required for the libuv job-lifetime regression')
    const old=join(current,'Carpus.exe')
    writeFileSync(old,readFileSync(node.stdout.trim()));writeFileSync(join(current,'sq.version'),metadata('1.0.0'))
    writeFileSync(join(resources,'windows-update','apply.ps1'),readFileSync(scriptPath))
    writeFileSync(join(current,'old-only'),'saved previous version');writeFileSync(join(dir,'user.fixture'),'retained')
    const zip=new JSZip()
    zip.file('lib/app/Carpus.exe',readFileSync(join(process.env.SystemRoot!,'System32','where.exe')))
    zip.file('lib/app/sq.version',metadata('1.0.1'));zip.file('lib/app/resources/app.asar','next-payload')
    const bytes=await zip.generateAsync({type:'nodebuffer'});writeFileSync(join(packages,name),bytes)
    const build=await Bun.build({entrypoints:[fileURLToPath(new URL('./windows-update-handoff.ts',import.meta.url))],target:'node',format:'cjs',outdir:dir,naming:'actual-handoff.cjs'})
    if(!build.success)throw new Error(build.logs.map(String).join('; '))
    const main=join(dir,'parent.cjs')
    writeFileSync(main,`const {prepareWindowsUpdateHandoff}=require(${JSON.stringify(join(dir,'actual-handoff.cjs'))});(async()=>{const h=await prepareWindowsUpdateHandoff(process.execPath,${JSON.stringify(resources)},'1.0.0',${JSON.stringify({Version:'1.0.1',SHA256:createHash('sha256').update(bytes).digest('hex'),FileName:name,Size:bytes.length})});await h.commit();process.exit(0)})().catch(e=>{console.error(e);process.exit(3)});`)
    const p=spawnSync(old,[main],{cwd:current,windowsHide:true,timeout:24_000,encoding:'utf8'})
    if(p.status!==0)throw new Error(String(p.error??'')+' '+p.stderr)
    const deadline=Date.now()+17_000
    while(!existsSync(join(root,'carpus-update.previous'))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100))
    if(!existsSync(join(root,'carpus-update.previous')))throw new Error('Independent worker did not finish: '+(existsSync(join(root,'carpus-update.log'))?readFileSync(join(root,'carpus-update.log'),'utf8'):'no log'))
    expect(readFileSync(join(current,'sq.version'),'utf8')).toBe(metadata('1.0.1'))
    expect(readFileSync(join(resources,'app.asar'),'utf8')).toBe('next-payload')
    const backup=readFileSync(join(root,'carpus-update.previous'),'utf8').trim()
    expect(readFileSync(join(dir,backup,'old-only'),'utf8')).toBe('saved previous version')
    expect(readFileSync(join(dir,'user.fixture'),'utf8')).toBe('retained')
  }finally{await removeWorkerFixture(dir)}
},50_000)
