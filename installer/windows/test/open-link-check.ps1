# open-link-check.ps1: does a pair link reach the browser whole, opened the way setup opens one?
#
# Setup opens a browser through explorer.exe, so that it is the person's browser and not an
# administrator's (Engine.psm1, $sys.OpenUrl). Explorer reads its own command line, where '=' and
# ',' mean something, and a pair link ends in #pair=CODE. A browser never sends a fragment to a
# server, so a small page here reports the one it was opened with.
#
# The control is a plain link, opened the same way first. When the control arrives, the pair link
# must arrive with its fragment as written, or this fails. When even the control does not arrive,
# this runner has no browser to ask and the row says "not measured", which is not a pass.
#
# Windows only; run by installer-windows.yml, which uploads open-link.tsv.
param([string]$Out = (Join-Path $PSScriptRoot 'measurements'), [int]$Port = 8791, [int]$WaitSec = 90)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '..\setup\Engine.psm1') -Force
[IO.Directory]::CreateDirectory($Out) | Out-Null
$sys = New-RealSys -LogPath (Join-Path $Out 'open-link.log')

$listener = New-Object Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
$script:Pending = $null
# Serves the page until it reports a fragment for $Path, or the time is up (then $null).
function Open-AndHear([string]$Url, [string]$Path) {
  & $sys.OpenUrl $Url
  $until = (Get-Date).AddSeconds($WaitSec)
  while ((Get-Date) -lt $until) {
    if (-not $script:Pending) { $script:Pending = $listener.GetContextAsync() }
    if (-not $script:Pending.Wait(500)) { continue }
    $c = $script:Pending.Result; $script:Pending = $null
    $got = $null
    if ($c.Request.Url.AbsolutePath -eq '/got' -and $c.Request.QueryString['p'] -eq $Path) { $got = [string]$c.Request.QueryString['h'] }
    $page = '<!doctype html><title>link check</title><script>fetch("/got?p="+encodeURIComponent(location.pathname)+"&h="+encodeURIComponent(location.hash))</script>'
    $bytes = [Text.Encoding]::UTF8.GetBytes($page)
    $c.Response.ContentType = 'text/html'
    $c.Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $c.Response.Close()
    if ($null -ne $got) { return $got }
  }
  return $null
}

try {
  $control = Open-AndHear "http://localhost:$Port/control" '/control'
  $pair = Open-AndHear "http://localhost:$Port/pair#pair=ABCDE23456" '/pair'
} finally { $listener.Stop() }

$verdict = 'whole'
if ($null -eq $control) { $verdict = 'not measured (no browser answered the control)' }
elseif ($null -eq $pair) { $verdict = 'LOST (the control arrived, the pair link did not)' }
elseif ($pair -cne '#pair=ABCDE23456') { $verdict = "CHANGED (fragment arrived as '$pair')" }
$line = "pair link opened by explorer.exe`t$verdict`tcontrol: $(if ($null -eq $control) { 'none' } else { 'arrived' })"
[IO.File]::WriteAllText((Join-Path $Out 'open-link.tsv'), $line + "`r`n")
Write-Output $line
if ($verdict -like 'LOST*' -or $verdict -like 'CHANGED*') { exit 1 }
