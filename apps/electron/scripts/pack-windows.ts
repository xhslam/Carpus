import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import pkg from '../package.json'
import { artifactName, validateWindowsTarget, WINDOWS_FEED, WINDOWS_PACK_ID, WINDOWS_UPDATE_CHANNEL } from './release-artifacts'

const out = resolve(import.meta.dir, '../out')
const unpacked = join(out, 'win-unpacked')
const versionedSetup = artifactName(pkg.version, 'win-x64', 'exe')
const native = 'velopack_nodeffi_win_x64_msvc.node'
if (process.platform !== 'win32') throw new Error('Windows 打包须在 Windows 上执行')
if (!existsSync(join(unpacked, 'resources/app.asar.unpacked/node_modules/velopack/lib/native', native))) {
  throw new Error('Windows 安装包缺少 Velopack x64 原生模块')
}
if (!existsSync(join(unpacked, 'resources/windows-update/apply.ps1'))) throw new Error('Windows 安装包缺少自动更新助手')

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} 执行失败 (${result.status ?? result.signal})`)
}

const stage = mkdtempSync(join(out, 'velopack-'))
try {
  const tools = join(stage, 'tools')
  // JS SDK 和 CLI 共用同一个精确版本，不修改开发者的全局工具。
  run('dotnet', ['tool', 'install', 'vpk', '--tool-path', tools, '--version', pkg.dependencies.velopack,
    '--source', 'https://api.nuget.org/v3/index.json'])
  run(join(tools, 'vpk.exe'), ['--skip-updates', 'pack',
    '--packId', WINDOWS_PACK_ID, '--packTitle', 'Carpus', '--packAuthors', 'Erlich Liu', '--packVersion', pkg.version,
    '--runtime', 'win-x64', '--channel', WINDOWS_UPDATE_CHANNEL, '--packDir', unpacked, '--mainExe', 'Carpus.exe',
    '--icon', resolve(import.meta.dir, '../resources/icon.ico'), '--noPortable', '--delta', 'None', '--outputDir', stage])
  const setups = readdirSync(stage).filter(name => /Setup\.exe$/i.test(name))
  if (setups.length !== 1) throw new Error('vpk 没有生成唯一的 Windows Setup')
  renameSync(join(stage, setups[0]!), join(stage, versionedSetup))
  const packageName = await validateWindowsTarget(stage, pkg.version)
  for (const name of [versionedSetup, packageName, WINDOWS_FEED]) renameSync(join(stage, name), join(out, name))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
