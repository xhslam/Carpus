# Windows 打包版 A/B 采样。请从独立 PowerShell 启动，避免把当前 Agent 的执行工具算入应用。
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)] [ValidateRange(1, 2147483647)] [int] $CarpusPid,
  [Parameter(Mandatory = $true)] [ValidateNotNullOrEmpty()] [string] $Scenario,
  [ValidateRange(1, 120)] [int] $Samples = 10,
  [ValidateRange(100, 60000)] [int] $IntervalMs = 1000,
  [int[]] $ExcludeTreePid = @()
)

$ErrorActionPreference = 'Stop'
function Get-ProcessTree($ProcessById, $Children, [int[]] $Roots) {
  $found = [System.Collections.Generic.HashSet[int]]::new()
  $queue = [System.Collections.Generic.Queue[int]]::new()
  foreach ($id in $Roots) { $queue.Enqueue($id) }
  while ($queue.Count -gt 0) {
    $id = $queue.Dequeue()
    if (!$ProcessById.ContainsKey($id) -or !$found.Add($id)) { continue }
    foreach ($child in $Children[$id]) {
      # 父进程 PID 被系统复用时，不纳入早于当前父进程启动的孤儿。
      if ($child.CreationDate -ge $ProcessById[$id].CreationDate) { $queue.Enqueue([int] $child.ProcessId) }
    }
  }
  return ,$found
}

if ($CarpusPid -in $ExcludeTreePid) { throw 'Do not exclude the application root.' }
$root = Get-CimInstance Win32_Process -Filter "ProcessId=$CarpusPid"
if (!$root) { throw "Carpus root PID $CarpusPid not found." }
if ($root.Name -notin @('Carpus.exe', 'electron.exe') -or $root.CommandLine -match '(?:^| )--type=') {
  throw "PID $CarpusPid is not a Carpus/Electron main process."
}
$version = if ($root.ExecutablePath) { (Get-Item -LiteralPath $root.ExecutablePath).VersionInfo.ProductVersion }
$start = $root.CreationDate
$results = @(for ($n = 1; $n -le $Samples; $n++) {
  $byId = @{}
  $children = @{}
  foreach ($process in Get-CimInstance Win32_Process) {
    $id = [int] $process.ProcessId
    $parentId = [int] $process.ParentProcessId
    $byId[$id] = $process
    if (!$children.ContainsKey($parentId)) { $children[$parentId] = [System.Collections.Generic.List[object]]::new() }
    $children[$parentId].Add($process)
  }
  if (!$byId.ContainsKey($CarpusPid) -or $byId[$CarpusPid].CreationDate -ne $start) {
    throw "Carpus root PID $CarpusPid exited or changed during the run."
  }
  $tree = Get-ProcessTree $byId $children @($CarpusPid)
  $excluded = Get-ProcessTree $byId $children (@($PID) + $ExcludeTreePid)
  $tree.ExceptWith($excluded)
  if (!$tree.Contains($CarpusPid)) { throw 'An excluded tree contains the application root.' }
  $records = @(foreach ($metric in Get-CimInstance Win32_PerfFormattedData_PerfProc_Process) {
    $id = [int] $metric.IDProcess
    if (!$tree.Remove($id)) { continue }
    $process = $byId[$id]
    $role = if ($id -eq $CarpusPid) { 'main' } elseif ($process.CommandLine -match '(?:^| )--type=([\w-]+)') { $Matches[1] } else { 'child' }
    if ($process.CommandLine -match '(?:^| )--utility-sub-type=([\w.-]+)') { $role += '/' + $Matches[1] }
    [pscustomobject]@{ pid = $id; parentPid = $process.ParentProcessId; image = $process.Name; role = $role;
      privateWorkingSetBytes = [long] $metric.WorkingSetPrivate; privateCommitBytes = [long] $metric.PrivateBytes }
  })
  if ($CarpusPid -in $tree) { throw "Missing performance counters for root PID $CarpusPid." }
  [pscustomobject]@{ index = $n; utc = [DateTime]::UtcNow.ToString('o'); processCount = $records.Count;
    missingPids = @($tree | Sort-Object);
    privateWorkingSetBytes = [long] ($records | Measure-Object -Sum privateWorkingSetBytes).Sum;
    privateCommitBytes = [long] ($records | Measure-Object -Sum privateCommitBytes).Sum;
    processes = @($records | Sort-Object pid) }
  if ($n -lt $Samples) { Start-Sleep -Milliseconds $IntervalMs }
})

function Get-Summary([long[]] $Values) {
  $sorted = @($Values | Sort-Object)
  $middle = [int] [math]::Floor($sorted.Count / 2)
  $median = if ($sorted.Count % 2) { $sorted[$middle] } else { ($sorted[$middle - 1] + $sorted[$middle]) / 2 }
  return [ordered]@{ min = $sorted[0]; median = $median; p95 = $sorted[[int] [math]::Ceiling($sorted.Count * 0.95) - 1]; max = $sorted[-1] }
}

$complete = @($results | Where-Object { $_.missingPids.Count -eq 0 })
[ordered]@{ scenario = $Scenario; rootPid = $CarpusPid; image = $root.Name; version = $version;
  intervalMs = $IntervalMs; excludedRoots = @($PID) + $ExcludeTreePid;
  completeSampleCount = $complete.Count;
  summary = if ($complete.Count) { [ordered]@{
    privateWorkingSetBytes = Get-Summary $complete.privateWorkingSetBytes;
    privateCommitBytes = Get-Summary $complete.privateCommitBytes
  } } else { $null };
  samples = $results } | ConvertTo-Json -Depth 7
