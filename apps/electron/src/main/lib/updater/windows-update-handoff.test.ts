import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import JSZip from 'jszip'

const script = readFileSync(new URL('../../../../resources/windows-update/apply.ps1', import.meta.url), 'utf8')
const powershell = join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
const metadata = (version: string) => `<package><metadata><id>com.carpus.app</id><mainExe>Carpus.exe</mainExe><version>${version}</version></metadata></package>`

test.skipIf(process.platform !== 'win32')('Given 真实 Windows 替换助手 When 收到已校验全量包 Then 替换程序而保留外部数据；损坏包不更新', async () => {
  for (const verified of [true, false]) {
    const testDir = mkdtempSync(join(tmpdir(), 'Carpus update test '))
    try {
      const root = join(testDir, 'com.carpus.app')
      const current = join(root, 'current')
      const packages = join(root, 'packages')
      const filename = 'com.carpus.app-1.0.1-full.nupkg'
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
      zip.file('lib/app/sq.version', metadata('1.0.1'))
      zip.file('lib/app/resources/app.asar', 'new app')
      const bytes = await zip.generateAsync({ type: 'nodebuffer' })
      writeFileSync(join(packages, filename), bytes)
      const processResult = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        cwd: dirname(root), timeout: 20_000, windowsHide: true,
        env: { ...process.env, CARPUS_UPDATE_ROOT: root, CARPUS_UPDATE_PID: '2147483647', CARPUS_UPDATE_FROM: '1.0.0',
          CARPUS_UPDATE_TO: '1.0.1', CARPUS_UPDATE_FILE: filename,
          CARPUS_UPDATE_SHA256: verified ? createHash('sha256').update(bytes).digest('hex') : '0'.repeat(64) },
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
