# pins-check.ps1: every pinned download, fetched by the installer's own downloader, from the
# addresses in pins.json, and held to its SHA-256.
#
# engine-check.ps1 proves what Get-PinnedFile does with a file that matches or does not; this
# proves the pins themselves are right today, and that the real downloader (New-RealSys's
# Download: HttpWebRequest, a Range request to resume) does what the fake one pretends to:
#   - each pin downloads and matches, from its first address that answers;
#   - a download cut off halfway resumes from where it stopped (the server answers 206), and the
#     whole still matches;
#   - an address that does not resolve is passed over for the next one;
#   - a download that does not match its pin is refused and deleted, partial copy included.
# The resume, fallback and refusal use the smallest pin (Node.js), so a run downloads each large
# file once. Run by installer-windows.yml under Windows PowerShell 5.1.
param([string[]]$Names = @(), [string]$Work = (Join-Path ([IO.Path]::GetTempPath()) ('gf-pins-' + [guid]::NewGuid().ToString('N').Substring(0, 8))))
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '..\setup\Engine.psm1') -Force

[IO.Directory]::CreateDirectory((Join-WinPath $Work 'payload')) | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\pins.json') -Destination (Join-WinPath $Work 'pins.json')
[IO.File]::WriteAllText((Join-WinPath $Work 'payload\build.json'), '{"version":"0.0.0","commit":"pins-check"}')
$log = Join-Path $Work 'pins-check.log'
$global:GfPinEvents = New-Object Collections.ArrayList
$ctx = New-SetupContext -AppDir $Work -Sys (New-RealSys -LogPath $log) -Emit { param($e) [void]$global:GfPinEvents.Add($e) } -LocalAppData $Work

$fails = 0
function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
  if ($Ok) { Write-Output ("  ok    {0}" -f $Name) } else { $script:fails++; Write-Output ("  FAIL  {0}`n        {1}" -f $Name, $Detail) }
}
function LogText { if (Test-Path -LiteralPath $log) { return [IO.File]::ReadAllText($log) } return '' }
function Hash([string]$p) { return (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() }

if (-not $Names.Count) { $Names = @($ctx.Pins.Keys | Sort-Object) }
foreach ($n in $Names) {
  $pin = $ctx.Pins[$n]
  $t0 = Get-Date
  try {
    $f = Get-PinnedFile $ctx $n
    $ok = (Hash $f) -eq $pin.sha256 -and (Get-Item -LiteralPath $f).Length -eq [long]$pin.size
    Check ("{0} {1}: downloads and matches its pin ({2:N0} MB in {3:N0}s)" -f $n, $pin.version, ($pin.size / 1MB), ((Get-Date) - $t0).TotalSeconds) $ok "got $(Hash $f)"
  } catch {
    Check "$n $($pin.version): downloads and matches its pin" $false ($_.Exception.Message + ' ' + [string]$_.Exception.Data['detail'])
  }
  if ($n -ne 'node') { Remove-PinnedFile $ctx $n }
}
Check 'the screen is told how far each download has got' ([bool]@($global:GfPinEvents | Where-Object { $_.t -eq 'detail' -and $_.text -like 'Downloading *: * of * MB' }).Count)

# A download cut off halfway: the file under its own name goes back to being a part, half of it.
$node = $ctx.Pins['node']
$final = Join-WinPath $ctx.CacheDir $node.file
if (-not (Test-Path -LiteralPath $final)) { [void](Get-PinnedFile $ctx 'node') }
$half = [long]([math]::Floor($node.size / 2))
Move-Item -LiteralPath $final -Destination "$final.part" -Force
$fs = [IO.File]::Open("$final.part", [IO.FileMode]::Open); $fs.SetLength($half); $fs.Close()
$before = (LogText).Length
$f = Get-PinnedFile $ctx 'node'
$said = (LogText).Substring($before)
Check "a download cut off at byte $half resumes from there" ($said -like "*resumed at byte $half,*") $said.Trim()
Check 'and the resumed whole matches its pin' ((Hash $f) -eq $node.sha256)

# An address that does not resolve (.invalid never does) is passed over.
Remove-PinnedFile $ctx 'node'
$real = @($node.urls)
$node.urls = @('https://pins-check.invalid/node.tar.xz') + $real
$before = (LogText).Length
$f = Get-PinnedFile $ctx 'node'
$said = (LogText).Substring($before)
Check 'an address that does not answer is passed over for the next' (($said -like '*pins-check.invalid*failed*') -and (Hash $f) -eq $node.sha256) $said.Trim()
$node.urls = $real

# A pin that does not match what the server sends: refused, and nothing is kept.
Remove-PinnedFile $ctx 'node'
$good = $node.sha256
$node.sha256 = ('0' * 64)
$msg = ''
try { [void](Get-PinnedFile $ctx 'node') } catch { $msg = $_.Exception.Message }
Check 'a download that does not match its pin is refused' ($msg -like '*was not the file this installer expects*') $msg
Check 'and it is deleted, partial copy too' (-not (Test-Path -LiteralPath $final) -and -not (Test-Path -LiteralPath "$final.part"))
$node.sha256 = $good

Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
if ($fails) { Write-Output "$fails failed"; exit 1 }
Write-Output 'every pin checked'
