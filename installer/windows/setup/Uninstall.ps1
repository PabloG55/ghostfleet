# Uninstall.ps1: run by the uninstaller (Windows "Apps" > ghostfleet > Uninstall), elevated and
# with no window, before it deletes the files it laid. What it removes and what it leaves is
# Invoke-Uninstall's (Engine.psm1); the screen that says so is ghostfleet.iss's [Messages].
# It always exits 0: a part that could not be removed is written to the log, and stopping the
# uninstall halfway over it would leave more behind, not less.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$logDir = Join-Path $env:LOCALAPPDATA 'ghostfleet\logs'
try {
  Import-Module (Join-Path $PSScriptRoot 'Engine.psm1') -Force
  [IO.Directory]::CreateDirectory($logDir) | Out-Null
  $log = Join-Path $logDir ('uninstall-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
  $ctx = New-SetupContext -AppDir (Split-Path -Parent $PSScriptRoot) -Sys (New-RealSys -LogPath $log)
  [void](Invoke-Uninstall $ctx)
  # The window's working files; the logs stay, so a failed uninstall can still be sent.
  $run = Join-Path $env:LOCALAPPDATA 'ghostfleet\setup'
  if (Test-Path -LiteralPath $run) { Remove-Item -LiteralPath $run -Recurse -Force -ErrorAction SilentlyContinue }
} catch {
  try { [IO.File]::AppendAllText((Join-Path $logDir 'uninstall-error.log'), ($_ | Out-String)) } catch {}
}
exit 0
