$ErrorActionPreference='Stop'
$p=$env:CARPUS_PROBE
foreach($mode in @('exact','instrumented')){
 $root="$p/$mode-app";$current="$root/current";$dest="$current/resources/windows-update/apply.ps1";[void](New-Item -ItemType Directory $root)
 Copy-Item "$p/electron" $current -Recurse; Move-Item "$current/electron.exe" "$current/Carpus.exe"
 [void](New-Item -ItemType Directory "$current/resources/windows-update","$current/resources/app","$root/packages")
 Copy-Item "$p/actual.ps1" $dest
 if($mode -eq 'instrumented'){
  $a=[IO.File]::ReadAllText($dest);$tr='[IO.File]::AppendAllText([IO.Path]::Combine($env:FIXTURE_ROOT,"native-observer.txt"), "[TRACE] '+$mode+' "+'
  foreach($x in @('$oldProcess = Get-Process','if ($oldProcess -and -not $oldProcess.WaitForExit','$oldExited = $true','$inputFile = [IO.File]::Open','Move-Directory $current $backup','Move-Directory $stage $current','Start-Carpus'+[Environment]::NewLine)){
    if($a.Contains($x)){$a=$a.Replace($x,($tr+"'"+$x.Replace("'","''").Trim()+"' + [Environment]::NewLine)"+[Environment]::NewLine+$x))}
  }
  [IO.File]::WriteAllText($dest,$a,(New-Object Text.UTF8Encoding($true)))
 }
 [IO.File]::WriteAllText("$current/resources/app/package.json",'{"name":"Carpus","version":"0.19.345","main":"index.cjs"}');Copy-Item "$p/real-host.cjs" "$current/resources/app/index.cjs"
 $xml='<package><metadata><id>com.carpus.app</id><mainExe>Carpus.exe</mainExe><channel>win-v2</channel><version>{0}</version></metadata></package>'
 [IO.File]::WriteAllText("$current/sq.version",($xml -f '0.19.345'));$src="$root/inputs";[void](New-Item -ItemType Directory -Force "$src/lib/app/resources")
 Copy-Item "$p/Restarted.exe" "$src/lib/app/Carpus.exe";[IO.File]::WriteAllText("$src/lib/app/resources/app.asar",'verified future program')
 [IO.File]::WriteAllText("$src/lib/app/sq.version",($xml -f '0.19.346'))
 Add-Type -AssemblyName System.IO.Compression.FileSystem;[IO.Compression.ZipFile]::CreateFromDirectory($src,"$root/packages/com.carpus.app-0.19.346-win-v2-full.nupkg")
 $env:FIXTURE_ROOT=$root;$app=Start-Process -FilePath "$current/Carpus.exe" -ArgumentList "--disable-gpu --user-data-dir=`"$root/profile`"" -WorkingDirectory $current -PassThru
 if(!$app.WaitForExit(20000)){throw 'fixture parent failed to exit'};Start-Sleep -Seconds 6
 $out=@{};foreach($f in @('host-protocol','native-observer.txt','carpus-update.log','real-restarted','carpus-update.previous')){if(Test-Path "$root/$f"){$out[$f]=[IO.File]::ReadAllText("$root/$f")}}
 $out['installed']=[IO.File]::ReadAllText("$current/sq.version");$out['mode']=$mode;Write-Output ('FULL-PROTOCOL '+($out|ConvertTo-Json -Compress))
}