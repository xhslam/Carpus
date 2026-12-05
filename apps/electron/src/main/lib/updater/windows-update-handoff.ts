import { spawn } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { VelopackAsset } from 'velopack'

/** 更新辅助进程从系统目录启动，不继承被替换应用目录的工作目录。 */
export async function startWindowsUpdateHandoff(executable: string, resources: string, currentVersion: string, asset: VelopackAsset): Promise<void> {
  const current = dirname(executable)
  if (basename(current).toLowerCase() !== 'current' || basename(executable).toLowerCase() !== 'carpus.exe') {
    throw new Error('Windows 应用没有通过标准安装包安装')
  }
  const root = dirname(current)
  if (!process.env.SystemRoot || !/^[0-9a-f]{64}$/i.test(asset.SHA256)) throw new Error('更新辅助进程缺少系统路径或更新包摘要')
  if (!/^com\.carpus\.app-\d+\.\d+\.\d+(?:-win)?-full\.nupkg$/.test(asset.FileName)) throw new Error('更新包文件名不可用')
  const pkg = lstatSync(join(root, 'packages', asset.FileName))
  if (!pkg.isFile() || pkg.isSymbolicLink() || pkg.size !== asset.Size) throw new Error('更新包尚未就绪')
  const script = readFileSync(join(resources, 'windows-update', 'apply.ps1'), 'utf8')
  const command = Buffer.from(script, 'utf16le').toString('base64')
  // 用系统 PowerShell 执行随应用安装的固定脚本。参数通过环境变量传入，不拼入脚本。
  const child = spawn(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
      cwd: root, detached: true, stdio: 'ignore', windowsHide: true,
      env: { ...process.env, CARPUS_UPDATE_ROOT: root, CARPUS_UPDATE_PID: String(process.pid),
        CARPUS_UPDATE_FROM: currentVersion, CARPUS_UPDATE_TO: asset.Version,
        CARPUS_UPDATE_FILE: asset.FileName, CARPUS_UPDATE_SHA256: asset.SHA256 },
    })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}
