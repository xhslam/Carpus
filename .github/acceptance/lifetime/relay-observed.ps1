# Carpus Windows 更新：在同盘的安装根旁准备新版；不进入用户数据目录。
$ErrorActionPreference = 'Stop'
# libuv assigns its direct non-detached Windows children to a kill-on-parent-exit
# job. The small relay may die with Electron; the worker is created by Windows
# through .NET, outside that job (SILENT_BREAKAWAY_OK). All installation work,
# lock ownership, digest verification and both replies belong to the worker.
if ($env:CARPUS_UPDATE_STAGE -ceq 'relay' -and $env:CARPUS_HANDOFF_TOKEN) {
  $worker = $null
  try {
    $fixedScript = [IO.Path]::GetFullPath($MyInvocation.MyCommand.Path)
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = [IO.Path]::Combine($env:SystemRoot, 'System32\WindowsPowerShell\v1.0\powershell.exe')
    $info.Arguments = '-NoLogo -NoProfile -NonInteractive -File "' + $fixedScript + '"'
    $info.WorkingDirectory = $env:CARPUS_UPDATE_ROOT
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true
    $info.EnvironmentVariables['CARPUS_UPDATE_STAGE'] = 'worker'
    $worker = [Diagnostics.Process]::Start($info)
    $token = $env:CARPUS_HANDOFF_TOKEN
    $ready = $worker.StandardOutput.ReadLine()
    if ($ready -cne ('CARPUS_READY ' + $token)) { throw '独立安装器没有就绪' }
    [Console]::Out.WriteLine($ready); [Console]::Out.Flush()
    $request = [Console]::In.ReadLine()
    if ($request -cne ('CARPUS_COMMIT ' + $token)) { throw '应用未确认交接' }
    $worker.StandardInput.WriteLine($request); $worker.StandardInput.Close()
    $armed = $worker.StandardOutput.ReadLine()
    if ($armed -cne ('CARPUS_ARMED ' + $token)) { throw '独立安装器未接管' }
    [Console]::Out.WriteLine($armed); [Console]::Out.Flush()
  } catch {
    [Console]::Error.WriteLine([string]$_); exit 1
  } finally {
    if ($worker) { try { $worker.StandardInput.Close() } catch {}; $worker.Dispose() }
  }
  exit 0
}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = [IO.Path]::GetFullPath($env:CARPUS_UPDATE_ROOT)
$parent = [IO.Path]::GetDirectoryName($root)
$current = [IO.Path]::Combine($root, 'current')
$exe = [IO.Path]::Combine($current, 'Carpus.exe')
$log = [IO.Path]::Combine($root, 'carpus-update.log')
$oldVersion = $env:CARPUS_UPDATE_FROM
$newVersion = $env:CARPUS_UPDATE_TO
$oldMoved = $false
$newMoved = $false
$oldExited = $false
$lock = $null
function Log([string] $text) { try { [IO.File]::AppendAllText($log, "$(Get-Date -Format o) $text`r`n") } catch {} }
function Check-Directory([string] $path) {
  if (-not [IO.Directory]::Exists($path) -or ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)) { throw '安装目录无效' }
}
function Read-Version([string] $dir) {
  $xml = New-Object System.Xml.XmlDocument
  $xml.XmlResolver = $null
  $xml.Load([IO.Path]::Combine($dir, 'sq.version'))
  if ($xml.package.metadata.id -ne 'com.carpus.app' -or $xml.package.metadata.mainExe -ne 'Carpus.exe' -or $xml.package.metadata.channel -cne 'win-v2') { throw '安装清单不匹配' }
  return [string] $xml.package.metadata.version
}
function Move-Directory([string] $from, [string] $to) {
  for ($i = 0; $i -lt 8; $i++) {
    try { [IO.Directory]::Move($from, $to); return } catch { if ($i -eq 7) { throw }; Start-Sleep -Milliseconds 500 }
  }
}
function Start-Carpus { Start-Process -FilePath $exe -WorkingDirectory $root }
try {
  if ($oldVersion -notmatch '^\d+\.\d+\.\d+$' -or $newVersion -notmatch '^\d+\.\d+\.\d+$' -or [version] $newVersion -le [version] $oldVersion) { throw '版本无效' }
  $digest = $env:CARPUS_UPDATE_SHA256
  if ($digest -notmatch '^[0-9a-fA-F]{64}$') { throw '更新包摘要无效' }
  Check-Directory $root
  Check-Directory $current
  $packages = [IO.Path]::Combine($root, 'packages')
  Check-Directory $packages
  $name = $env:CARPUS_UPDATE_FILE
  if ($name -cne "com.carpus.app-$newVersion-win-v2-full.nupkg") { throw '更新包名无效' }
  $package = [IO.Path]::Combine($packages, $name)
  if (([IO.File]::GetAttributes($package) -band [IO.FileAttributes]::ReparsePoint)) { throw '更新包路径无效' }
  $lock = [IO.File]::Open([IO.Path]::Combine($root, 'carpus-update.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
  # 旧应用使用自己的退出屏障；不强制终止进程，也不把工作目录设在 current 内。
  [IO.File]::AppendAllText([IO.Path]::Combine($env:FIXTURE_ROOT,'native-observer.txt'), 'oldpid' + [Environment]::NewLine)
  $oldProcess = Get-Process -Id ([int] $env:CARPUS_UPDATE_PID) -ErrorAction SilentlyContinue
  if ($oldProcess -and $oldProcess.Path -ne $exe) { throw '退出进程与当前安装不匹配' }
  # A packaged app stays open until this actual installer holds its native lock. IPC
  # here is an inherited anonymous pipe, never a network listener or public socket.
  if ($env:CARPUS_HANDOFF_TOKEN) {
    $tokenId = $env:CARPUS_HANDOFF_TOKEN
    if ($tokenId -notmatch '^[a-f0-9-]{36}$' -or -not $oldProcess) { throw '更新交接无效' }
    [Console]::Out.WriteLine('CARPUS_READY ' + $tokenId); [Console]::Out.Flush()
    if ([Console]::In.ReadLine() -cne ('CARPUS_COMMIT ' + $tokenId)) { throw '应用未确认安装' }
    Log '独立安装器已确认，等待应用正常退出'; [Console]::Out.WriteLine('CARPUS_ARMED ' + $tokenId); [Console]::Out.Flush()
  }
  [IO.File]::AppendAllText([IO.Path]::Combine($env:FIXTURE_ROOT,'native-observer.txt'), 'before_wait' + [Environment]::NewLine)
  if ($oldProcess -and -not $oldProcess.WaitForExit(60000)) { throw '等待旧版退出超时' }
  [IO.File]::AppendAllText([IO.Path]::Combine($env:FIXTURE_ROOT,'native-observer.txt'), 'after_wait' + [Environment]::NewLine)
  $oldExited = $true
  Log '原应用已退出，正在校验安装包'
  if ((Read-Version $current) -eq $newVersion) { Start-Carpus; exit 0 }
  if ((Read-Version $current) -ne $oldVersion) { throw '当前安装版本已变化' }
  # 同一文件句柄完成校验和解包，避免两步之间换包。
  [IO.File]::AppendAllText([IO.Path]::Combine($env:FIXTURE_ROOT,'native-observer.txt'), 'hashing' + [Environment]::NewLine)
  $inputFile = [IO.File]::Open($package, 'Open', 'Read', 'Read')
  try {
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { $actualHash = [BitConverter]::ToString($hasher.ComputeHash($inputFile)).Replace('-', '') } finally { $hasher.Dispose() }
    if ($actualHash -ne $digest) { throw '更新包 SHA-256 不匹配' }
    $inputFile.Position = 0
    $token = [Guid]::NewGuid().ToString('N')
    $stage = [IO.Path]::Combine($parent, '.carpus-update-' + $token)
    $backup = [IO.Path]::Combine($parent, '.carpus-previous-' + $token)
    [void] [IO.Directory]::CreateDirectory($stage)
    $zip = New-Object System.IO.Compression.ZipArchive($inputFile, [IO.Compression.ZipArchiveMode]::Read, $true)
    try {
      foreach ($entry in $zip.Entries) {
        if (-not $entry.FullName.StartsWith('lib/app/', [StringComparison]::Ordinal) -or -not $entry.Name) { continue }
        $relative = $entry.FullName.Substring(8)
        if ($relative -eq 'Carpus_ExecutionStub.exe' -or $relative -eq 'Squirrel.exe') { continue }
        foreach ($part in $relative.Split('/')) {
          if (-not $part -or $part -match '[\\:<>"|?*\x00-\x1f]|[. ]$' -or $part -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)') { throw '更新包内文件路径无效' }
        }
        $destination = [IO.Path]::GetFullPath([IO.Path]::Combine($stage, $relative))
        if (-not $destination.StartsWith($stage + '\', [StringComparison]::OrdinalIgnoreCase)) { throw '更新包内文件越界' }
        [void] [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destination, $false)
      }
    } finally { $zip.Dispose() }
  } finally { $inputFile.Dispose() }
  if ((Read-Version $stage) -ne $newVersion -or -not [IO.File]::Exists([IO.Path]::Combine($stage, 'Carpus.exe')) -or -not [IO.File]::Exists([IO.Path]::Combine($stage, 'resources/app.asar'))) { throw '新版程序不完整' }
  [IO.File]::AppendAllText([IO.Path]::Combine($env:FIXTURE_ROOT,'native-observer.txt'), 'move_old' + [Environment]::NewLine)
  Move-Directory $current $backup
  $oldMoved = $true
  [IO.File]::AppendAllText([IO.Path]::Combine($env:FIXTURE_ROOT,'native-observer.txt'), 'move_new' + [Environment]::NewLine)
  Move-Directory $stage $current
  [IO.File]::AppendAllText([IO.Path]::Combine($env:FIXTURE_ROOT,'native-observer.txt'), 'relaunch' + [Environment]::NewLine)
  $newMoved = $true
  Start-Carpus
  Log "已安装 $newVersion；旧程序：$backup"
  # 替换已提交；只清理上次由本更新器记录的备份，保留本次回退目录。
  $marker = [IO.Path]::Combine($root, 'carpus-update.previous')
  try {
    if ([IO.File]::Exists($marker) -and -not ([IO.File]::GetAttributes($marker) -band [IO.FileAttributes]::ReparsePoint)) {
      $previous = [IO.File]::ReadAllText($marker)
      if ($previous -match '^\.carpus-previous-[a-f0-9]{32}$') {
        $oldBackup = [IO.Path]::Combine($parent, $previous)
        Check-Directory $oldBackup
        [IO.Directory]::Delete($oldBackup, $true)
      }
    }
  } catch { Log "旧备份稍后清理：$_" }
  try { [IO.File]::WriteAllText($marker, [IO.Path]::GetFileName($backup)) } catch { Log "备份路径：$backup" }
} catch {
  Log "安装 $newVersion 失败：$_"
  if ($lock) {
    try { [IO.File]::WriteAllText([IO.Path]::Combine($root, 'carpus-update.failed'), "$newVersion $([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())") } catch {}
  }
  if ($oldExited) {
    try {
      if ($newMoved) { Move-Directory $current $stage }
      if ($oldMoved) { Move-Directory $backup $current }
      if ((Read-Version $current) -eq $oldVersion) { Start-Carpus }
    } catch { Log "恢复失败：$_；旧程序：$backup" }
  }
  exit 1
} finally {
  if ($stage -and [IO.Directory]::Exists($stage)) { try { Check-Directory $stage; [IO.Directory]::Delete($stage, $true) } catch { Log "暂存清理失败：$_" } }
  if ($lock) { $lock.Dispose() }
}
