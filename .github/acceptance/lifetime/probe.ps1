$ErrorActionPreference='Stop'
$d=$env:PROBE_DIR;$f=Join-Path $d 'child.txt'
function Trace([string]$s){[IO.File]::AppendAllText($f,$s+[Environment]::NewLine)}
Trace 'START'
try{
$p=Get-Process -Id ([int]$env:PROBE_PID); [Console]::Out.WriteLine('READY'); [Console]::Out.Flush()
if([Console]::In.ReadLine() -ne 'COMMIT'){throw 'no commit'}
Trace 'COMMIT';[Console]::Out.WriteLine('ARMED');[Console]::Out.Flush()
Trace 'BEFORE_WAIT';if(-not $p.WaitForExit(3500)){throw 'parent alive'};Trace 'AFTER_WAIT';Start-Sleep -Milliseconds 180;Trace 'DONE'
}catch{Trace ('ERROR '+$_);exit 1}