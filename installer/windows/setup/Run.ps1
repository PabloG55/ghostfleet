# Run.ps1: one part of setup, run in its own process so the window stays responsive.
#   powershell -File Run.ps1 -Phase core|phone|finish-local|finish-phone|new-code -Events <file> -Log <file>
# Ui.ps1 starts it and reads -Events, one JSON object per line, as it is written; the last line
# is always {"t":"result",...}, and a worker that dies before writing it is reported as such by
# the window. -Log is the log the person can save and send.
param(
  [Parameter(Mandatory = $true)][ValidateSet('core', 'phone', 'finish-local', 'finish-phone', 'new-code')][string]$Phase,
  [Parameter(Mandatory = $true)][string]$Events,
  [Parameter(Mandatory = $true)][string]$Log
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Import-Module (Join-Path $PSScriptRoot 'Engine.psm1') -Force

$enc = New-Object Text.UTF8Encoding $false
$emit = {
  param($e)
  $line = (New-Object PSObject -Property $e | ConvertTo-Json -Compress -Depth 4) + "`n"
  for ($i = 0; $i -lt 20; $i++) {
    try { [IO.File]::AppendAllText($Events, $line, $enc); return } catch { Start-Sleep -Milliseconds 50 }
  }
}.GetNewClosure()

$res = $null
try {
  $sys = New-RealSys -LogPath $Log
  $ctx = New-SetupContext -AppDir (Split-Path -Parent $PSScriptRoot) -Sys $sys -Emit $emit
  switch ($Phase) {
    'core'         { $res = Invoke-SetupPhase $ctx 'core' }
    'phone'        { $res = Invoke-SetupPhase $ctx 'phone' }
    'finish-local' { $res = Invoke-Finish $ctx 'local' }
    'finish-phone' { $res = Invoke-Finish $ctx 'phone' }
    'new-code'     { $res = Invoke-NewCode $ctx }
  }
} catch {
  $ex = $_.Exception
  $advice = W 'fail.default.do'
  $what = W 'fail.generic'
  $detail = $ex.Message + "`n" + ($_ | Out-String)
  if ($ex.Data['setup']) {
    if ($ex.Data['advice']) { $advice = [string]$ex.Data['advice'] }
    if (-not $ex.Data['generic']) { $what = $ex.Message }
    if ($ex.Data['detail']) { $detail = [string]$ex.Data['detail'] }
  }
  try { [IO.File]::AppendAllText($Log, ('{0} {1} FAILED: {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Phase, ($_ | Out-String)) + "`r`n", $enc) } catch {}
  $res = @{ Result = 'failed'; Step = $Phase; Title = (W 'fail.finishing'); What = $what; Advice = $advice; Detail = $detail.Trim() }
}
$out = @{ t = 'result' }
foreach ($k in $res.Keys) { $out[$k] = $res[$k] }
& $emit $out
