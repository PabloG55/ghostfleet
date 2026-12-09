# engine-check.ps1: the installer's engine (setup/Engine.psm1) against a pretend Windows PC.
#
# Every call the engine makes to the machine goes through $Ctx.Sys; here that is a fake machine
# that keeps its state in a hashtable, so a whole install can be walked in a second: a fresh PC
# through its restart and the resume, a second run that changes nothing, a piece that went
# missing and is put back alone, a download that is not the pinned file, each answer to the
# phone question (yes, not now, and Tailscale already there), and the uninstall.
# What a fake cannot prove (that wsl.exe, msiexec and Tailscale answer the way the fake says) is
# listed in docs/windows-installer-test.md, for the real PC.
#
# Runs under Windows PowerShell 5.1 on the windows-latest runner (installer-windows.yml), and under
# pwsh anywhere (test/helpers/win-installer-check.mjs runs it when pwsh is installed). Prints one
# row per assertion, name<US>want<US>got, and with -Report a readable list and an exit code.
param([switch]$Report)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '..\setup\Engine.psm1') -Force

$script:Rows = New-Object Collections.ArrayList
function Check([string]$Name, $Want, $Got) { [void]$script:Rows.Add(@($Name, [string]$Want, [string]$Got)) }
# What the browser was opened at for ghostfleet itself (not Tailscale's pages), and the log lines
# that carry a one-time code or a link with one: there must be none.
function GfOpens { return (@($global:GfM.Opened | Where-Object { $_ -like 'http://localhost*' -or $_ -like "https://$Dns*" }) -join ' ') }
function CodeInLog { return @($global:GfM.Log | Where-Object { $_ -match 'PCKEY|ABCDE-?23456|#pair=' }).Count }
function Has($List, [string]$Pattern) { return [bool](@($List | Where-Object { $_ -like $Pattern }).Count) }
function Count($List, [string]$Pattern) { return @($List | Where-Object { $_ -like $Pattern }).Count }
# Where each ghostfleet shortcut points: 'start|desktop', each its URL= or 'none'.
function ShortcutUrls {
  $out = foreach ($d in @($StartMenu, $Desktop)) {
    $f = GfPath "$d\ghostfleet.url"
    if (-not (Test-Path -LiteralPath $f)) { 'none'; continue }
    $m = [regex]::Match([IO.File]::ReadAllText($f), '(?m)^URL=(.*?)\r?$')
    if ($m.Success) { $m.Groups[1].Value } else { 'no URL' }
  }
  return ($out -join '|')
}

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ('gf-engine-check-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
[IO.Directory]::CreateDirectory($Tmp) | Out-Null
$AppDir = 'C:\Program Files\ghostfleet'
$LocalAppData = 'C:\Users\pat\AppData\Local'
$Dns = 'pat-pc.example.ts.net'
$StartMenu = 'C:\Users\pat\AppData\Roaming\Microsoft\Windows\Start Menu\Programs'
$Desktop = 'C:\Users\pat\Desktop'
$SkipPc = "$LocalAppData\ghostfleet\setup\skip-pc"
$Commit = '0123456789abcdef0123456789abcdef01234567'

# ---- the pretend file system: C:\... lives under $Tmp\C ---------------------------------------
function global:GfPath([string]$p) {
  $q = $p -replace '/', '\'
  if ($q -match '^\\mnt\\([a-z])\\(.*)$') { $q = $Matches[1].ToUpper() + ':\' + $Matches[2] }
  if ($q -notmatch '^([A-Za-z]):\\(.*)$') { throw "fake fs: not a drive path: $p" }
  $rest = $Matches[2] -replace '\\', [string][IO.Path]::DirectorySeparatorChar
  return [IO.Path]::Combine($global:GfTmp, $Matches[1].ToUpper(), $rest)
}
$global:GfTmp = $Tmp
function global:GfWrite([string]$p, [string]$text) {
  $f = GfPath $p; [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($f)) | Out-Null
  [IO.File]::WriteAllText($f, $text)
}
function global:GfSha([string]$text) {
  $sha = [Security.Cryptography.SHA256]::Create()
  return (($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text)) | ForEach-Object { $_.ToString('x2') }) -join '')
}

# The pins the fake machine serves: each name's content, and a pin that matches it.
$global:GfContent = @{}
$pins = @()
foreach ($n in @('wsl', 'ubuntu', 'node', 'claude', 'tailscale')) {
  $v = @{ wsl = '3.0.5'; ubuntu = '24.04.5'; node = '22.23.5'; claude = '2.1.332'; tailscale = '1.106.4' }[$n]
  $body = "pretend $n $v"
  $url1 = "https://one.example.test/$n/$v/$n-$v.bin"
  $url2 = "https://two.example.test/$n/$v/$n-$v.bin"
  $global:GfContent[$url2] = $body
  $pins += [ordered]@{ name = $n; title = "The $n"; version = $v; file = "$n-$v.bin"; size = $body.Length; sha256 = (GfSha $body); from = 'the test'; urls = @($url1, $url2) }
}

function global:GfR([int]$Code, [string]$Out = '', [string]$Err = '') { return @{ Code = $Code; Out = $Out; Err = $Err } }

# ---- the pretend PC ---------------------------------------------------------------------------
function New-Machine {
  $global:GfM = @{
    Build = 22631; Arch = 'AMD64'; IsAdmin = $true; SameUser = $true; SignedIn = 'Pat'; ElevatedAs = 'Pat'; FreeBytes = 100GB
    Features = @{ 'VirtualMachinePlatform' = 'Disabled'; 'Microsoft-Windows-Subsystem-Linux' = 'Disabled' }
    NoVirt = $false; NoNet = $false; WslVersion = ''
    # What the firmware says (on|off|unknown), and the plugged-in standby timeout in minutes, and every
    # value the installer set it to.
    Virt = 'on'; AcStandby = 30; Power = New-Object Collections.ArrayList
    Distros = New-Object Collections.ArrayList
    DefaultUser = ''
    Root = @{ oobe = $false; binfmt = $false; wslconf = ''; packages = $false; node = ''; keepalive = $false; shim = $false }
    Users = @{}; SystemUsers = @('daemon', 'sync')
    User = @{ claude = $false; ghostfleet = ''; serve = '' }
    Tasks = @{}; ServeUp = $false; PortTaken = $false
    TsInstalled = $false; TsState = 'NeedsLogin'; HttpsEnabled = $true; Serve = @{}; OtherServe = @{}; Funnel = $false; PendingServe = 0
    Opened = New-Object Collections.ArrayList
    Calls = New-Object Collections.ArrayList
    Applied = New-Object Collections.ArrayList
    Downloads = New-Object Collections.ArrayList
    Enrolled = New-Object Collections.ArrayList
    # fleet-serve's one open enrolment, the passkeys it holds ('<client>@<address>'), and the
    # person: makes the passkey when the browser opens on an open enrolment, unless Hello is off;
    # presses Skip during the wait when SkipOnSleep is on.
    EnrollOpen = ''; Passkeys = @{}; Hello = $true; SkipOnSleep = $false
    HelloAfterSleeps = 0
    # The codes the phone's QR was asked for, and what pair-qr.mjs answers: ok, missing (no
    # address a phone can open), elsewhere (a link to another address), ragged (rows that are not
    # a square), thin (a quiet zone under 4).
    QrAsked = New-Object Collections.ArrayList; QrMode = 'ok'
    # What gf-user.sh pair-link answers for this PC's browser: ok, fail (an error that quotes the
    # code and the link), or elsewhere (a link to another address).
    LinkMode = 'ok'
    Log = New-Object Collections.ArrayList
    Clock = [datetime]'2026-01-01T09:00:00'
  }
  $global:GfEvents = New-Object Collections.ArrayList
  # A fresh pretend disk too, with what the installer lays in Program Files.
  if (Test-Path -LiteralPath (Join-Path $global:GfTmp 'C')) { Remove-Item -LiteralPath (Join-Path $global:GfTmp 'C') -Recurse -Force }
  GfWrite "$AppDir\pins.json" ((@{ pins = $pins; build = @() }) | ConvertTo-Json -Depth 6)
  GfWrite "$AppDir\payload\build.json" ('{"version":"0.7.0","commit":"' + $Commit + '"}')
  GfWrite "$AppDir\payload\ghostfleet.tgz" 'pretend package'
  GfWrite "$AppDir\setup\icon.ico" 'pretend icon'
  foreach ($f in @('gf-root.sh', 'gf-user.sh', 'keepalive')) { GfWrite "$AppDir\setup\linux\$f" "pretend $f" }
}
function global:GfFeaturesOn { return (@($global:GfM.Features.Values | Where-Object { $_ -ne 'Enabled' }).Count -eq 0) }
function global:GfDefaultUser {
  $M = $global:GfM
  if ($M.DefaultUser) { return $M.DefaultUser }
  if ($M.Root.wslconf) { return $M.Root.wslconf }
  return 'root'
}
function global:GfServeUpIfReady {
  $M = $global:GfM
  if ($M.Root.keepalive -and $M.User.ghostfleet -and $M.User.serve) { $M.ServeUp = $true }
}
function global:GfServeJson {
  $M = $global:GfM
  $web = @{}
  foreach ($p in $M.Serve.Keys) { $web["${Dns}:$p"] = @{ Handlers = @{ '/' = @{ Proxy = $M.Serve[$p] } } } }
  foreach ($p in $M.OtherServe.Keys) { $web["${Dns}:$p"] = @{ Handlers = @{ '/' = @{ Proxy = $M.OtherServe[$p] } } } }
  $o = @{}
  if ($web.Count) { $o.Web = $web }
  if ($M.Funnel) { $o.AllowFunnel = @{ "${Dns}:443" = $true } }
  return ($o | ConvertTo-Json -Depth 8)
}

function global:GfScript([string]$Script, [string]$User, [string[]]$A) {
  $M = $global:GfM
  $check = $false
  if ($A.Count -and $A[0] -eq 'check') { $check = $true; $A = @($A | Select-Object -Skip 1) }
  $cmd = $A[0]
  $key = "$Script $cmd"
  if ($Script -eq 'gf-root.sh' -and $User -ne 'root') { return (GfR 1 '' "$Script needs root, ran as $User") }
  if ($Script -eq 'gf-user.sh' -and -not $M.Users.ContainsKey($User)) { return (GfR 1 '' "no such user $User") }
  if ($Script -eq 'gf-root.sh') {
    switch ($cmd) {
      'oobe'    { if ($check) { return (GfR ([int](-not $M.Root.oobe))) }; $M.Root.oobe = $true }
      'binfmt'  { if ($check) { return (GfR ([int](-not $M.Root.binfmt))) }; $M.Root.binfmt = $true }
      'user' {
        $n = $A[1]
        if ($M.SystemUsers -contains $n) { return (GfR 3 '' "gf-root: $n is a system account here (uid 2)") }
        if ($check) { return (GfR ([int](-not $M.Users.ContainsKey($n)))) }
        $M.Users[$n] = 1000 + $M.Users.Count
      }
      'wslconf' { if ($check) { return (GfR ([int]($M.Root.wslconf -ne $A[1]))) }; $M.Root.wslconf = $A[1] }
      'packages' {
        if ($check) { return (GfR ([int](-not $M.Root.packages))) }
        if ($M.NoNet) { return (GfR 2 '' 'gf-root: apt-get update failed (Temporary failure resolving archive.ubuntu.com)') }
        $M.Root.packages = $true
      }
      'node' {
        if ($check) { return (GfR ([int]($M.Root.node -ne $A[3]))) }
        if (-not (Test-Path -LiteralPath (GfPath $A[1]))) { return (GfR 2 '' "gf-root: no node tarball at $($A[1])") }
        $M.Root.node = $A[3]
      }
      'keepalive' { if ($check) { return (GfR ([int](-not $M.Root.keepalive))) }; $M.Root.keepalive = $true }
      'tailscale-shim' { if ($check) { return (GfR ([int](-not $M.Root.shim))) }; $M.Root.shim = $true }
      'remove' { if ($check) { return (GfR 0) }; $M.Root.keepalive = $false; $M.Root.shim = $false }
      default { return (GfR 2 '' "fake: unknown $key") }
    }
  } else {
    switch ($cmd) {
      'claude' {
        if ($check) { return (GfR ([int](-not $M.User.claude))) }
        if (-not (Test-Path -LiteralPath (GfPath $A[1]))) { return (GfR 2 '' "gf-user: no Claude Code binary at $($A[1])") }
        $M.User.claude = $true
      }
      'ghostfleet' {
        if ($check) { return (GfR ([int]($M.User.ghostfleet -ne $A[2]))) }
        if (-not $M.Root.node) { return (GfR 2 '' 'gf-user: npm is not installed') }
        if (-not (Test-Path -LiteralPath (GfPath $A[1]))) { return (GfR 2 '' "gf-user: no ghostfleet package at $($A[1])") }
        $M.User.ghostfleet = $A[2]
      }
      'serve-local' { if ($check) { return (GfR ([int](-not $M.User.serve))) }; if (-not $M.User.serve) { $M.User.serve = 'local' } }
      'serve-phone' {
        $want = "phone:$($A[1]):$($A[2])"
        if ($check) { return (GfR ([int]($M.User.serve -ne $want))) }
        $M.User.serve = $want
      }
      'restart-serve' { return (GfR 0 'fleet-serve: restarting') }
      'enroll' {
        [void]$M.Enrolled.Add($A[1])
        $M.EnrollOpen = $A[1]
        $code = 'ABCDE-23456'; if ($A[1] -eq 'pc') { $code = 'PCKEY-77777' }
        return (GfR 0 ("enrolment open for '{0}' - 15 minutes, one use.`n`n    code:  {1}`n`nOpen https://example on the phone and enter it." -f $A[1], $code))
      }
      'has-passkey' { return (GfR ([int](-not $M.Passkeys.ContainsKey("$($A[1])@$($A[2])")))) }
      'pair-link' {
        $bare = $A[1] -replace '-', ''
        if ($M.LinkMode -eq 'fail') { return (GfR 1 "$($A[2])/#pair=$bare" "gf-user: no link for $($A[1]) ($bare)") }
        $at = $A[2]; if ($M.LinkMode -eq 'elsewhere') { $at = 'https://other-pc.example.ts.net' }
        return (GfR 0 (@{ link = "$at/#pair=$bare" } | ConvertTo-Json -Compress))
      }
      'pair-qr' {
        [void]$M.QrAsked.Add($A[1])
        $p = "$($M.User.serve)" -split ':'
        if ($p[0] -ne 'phone' -or $M.QrMode -eq 'missing') { return (GfR 3 '{"missing":"name","why":"no HTTPS name a phone can open"}') }
        $origin = "https://$($p[1])"; if ($p[2] -and $p[2] -ne '443') { $origin += ":$($p[2])" }
        if ($M.QrMode -eq 'elsewhere') { $origin = 'https://other-pc.example.ts.net' }
        $rows = @(1..21 | ForEach-Object { '101010101010101010101' })
        if ($M.QrMode -eq 'ragged') { $rows[3] = '10' }
        $quiet = 4; if ($M.QrMode -eq 'thin') { $quiet = 2 }
        return (GfR 0 (@{ link = "$origin/#pair=$($A[1] -replace '-', '')"; quiet = $quiet; rows = $rows } | ConvertTo-Json -Compress))
      }
      'remove' { if ($check) { return (GfR ([int][bool]$M.User.ghostfleet)) }; $M.User.ghostfleet = ''; $M.ServeUp = $false }
      default { return (GfR 2 '' "fake: unknown $key") }
    }
  }
  [void]$M.Applied.Add($key)
  return (GfR 0 "$key ok")
}

function global:GfWsl([string[]]$a) {
  $M = $global:GfM
  [void]$M.Calls.Add('wsl ' + ($a -join ' '))
  if (-not $M.WslVersion) {
    # The stub Windows has before WSL is installed: no --version, and nothing else either.
    return (GfR -1 '' 'Windows Subsystem for Linux has no installed distributions.')
  }
  switch ($a[0]) {
    '--version' { return (GfR 0 ("WSL version: {0}`nKernel version: 6.6.87.2-1`nWindows version: 10.0.{1}" -f $M.WslVersion, $M.Build)) }
    '-l' { return (GfR 0 (($M.Distros) -join "`n")) }
    '--import' {
      if ($M.NoVirt) { return (GfR 1 '' "Please enable the Virtual Machine Platform Windows feature and ensure virtualization is enabled in the BIOS.`nError code: Wsl/Service/RegisterDistro/CreateVm/HCS/0x80370102") }
      if (-not (GfFeaturesOn)) { return (GfR 1 '' 'Error code: Wsl/Service/RegisterDistro/0x8007019e') }
      [void]$M.Distros.Add($a[1]); [void]$M.Applied.Add('wsl --import'); return (GfR 0 'The operation completed successfully.')
    }
    '--unregister' { $M.Distros.Remove($a[1]); [void]$M.Applied.Add('wsl --unregister'); return (GfR 0) }
    '--terminate' { $M.ServeUp = $false; foreach ($t in $M.Tasks.Values) { $t.Running = $false }; return (GfR 0) }
    '--manage' { if ($a[2] -eq '--set-default-user') { $M.DefaultUser = $a[3]; [void]$M.Applied.Add('wsl --manage') }; return (GfR 0) }
    '-d' {
      if ($M.Distros -notcontains $a[1]) { return (GfR 1 '' 'There is no distribution with the supplied name.') }
      if (-not (GfFeaturesOn)) { return (GfR 1 '' 'Error code: Wsl/Service/CreateInstance/0x8007019e') }
      $rest = @($a | Select-Object -Skip 2)
      $user = GfDefaultUser
      if ($rest[0] -eq '-u') { $user = $rest[1]; $rest = @($rest | Select-Object -Skip 2) }
      if ($rest[0] -eq '-e') { $rest = @($rest | Select-Object -Skip 1) }
      switch ($rest[0]) {
        'true' { return (GfR 0) }
        'id'   { return (GfR 0 "$user`n") }
        'curl' { if ($M.ServeUp) { return (GfR 0 "ok`n") } else { return (GfR 7 '' 'curl: (7) Failed to connect') } }
        'tail' { return (GfR 0 'fleet-serve: listening on 127.0.0.1:8787') }
        'bash' { return (GfScript (($rest[1] -split '/')[-1]) $user @($rest | Select-Object -Skip 2)) }
      }
      return (GfR 127 '' "fake: unknown command $($rest -join ' ')")
    }
  }
  return (GfR 1 '' "fake: unknown wsl $($a -join ' ')")
}

function global:GfExec([string]$File, [string[]]$A, [int]$T) {
  $M = $global:GfM
  $leaf = ($File -split '\\')[-1]
  [void]$M.Calls.Add("$leaf " + ($A -join ' '))
  switch ($leaf) {
    'dism.exe' {
      $f = (($A | Where-Object { $_ -like '/featurename:*' }) -replace '^/featurename:', '')
      $M.Features[$f] = 'EnablePending'; [void]$M.Applied.Add("dism $f"); return (GfR 3010 'The restart is required.')
    }
    'msiexec.exe' {
      $msi = ($A[1] -split '\\')[-1]
      [void]$M.Applied.Add("msiexec $msi")
      if ($msi -like 'wsl-*') { $M.WslVersion = '3.0.5.0'; return (GfR 0) }
      if ($msi -like 'tailscale-*') { $M.TsInstalled = $true; $M.TsState = 'NeedsLogin'; return (GfR 0) }
      return (GfR 1603)
    }
    'tailscale.exe' {
      if (-not $M.TsInstalled) { return (GfR -2 '' 'could not start') }
      $line = $A -join ' '
      if ($line -eq 'status --json') {
        $j = @{ BackendState = $M.TsState; AuthURL = ''; Self = @{ DNSName = "$Dns." }; CurrentTailnet = @{ Name = 'pat@example.test' } }
        return (GfR 0 ($j | ConvertTo-Json -Depth 5))
      }
      if ($line -eq 'serve status --json') { return (GfR 0 (GfServeJson)) }
      if ($line -eq 'up') { if ($M.TsState -eq 'Stopped') { $M.TsState = 'Running' }; return (GfR 0) }
      if ($line -match '^serve --https=(\d+) off$') { $M.Serve.Remove([int]$Matches[1]); [void]$M.Applied.Add('tailscale serve off'); return (GfR 0) }
      return (GfR 1 '' "fake: unknown tailscale $line")
    }
  }
  return (GfR 1 '' "fake: unknown program $leaf")
}

function New-FakeSys {
  $s = @{}
  $s.SystemDir = 'C:\Windows\System32'
  $s.Log = { param($l) [void]$global:GfM.Log.Add($l) }
  $s.Now = { $global:GfM.Clock }
  $s.Sleep = {
    param($n)
    $global:GfM.Clock = $global:GfM.Clock.AddSeconds($n)
    if ($global:GfM.SkipOnSleep) { GfWrite $SkipPc 'skip' }
    # A person who takes a while: the passkey is made a few polls after the page opened.
    if ($global:GfM.HelloAfterSleeps -gt 0) {
      $global:GfM.HelloAfterSleeps--
      if ($global:GfM.HelloAfterSleeps -eq 0 -and $global:GfM.EnrollOpen) { $global:GfM.Passkeys["$($global:GfM.EnrollOpen)@$Dns"] = $true; $global:GfM.EnrollOpen = '' }
    }
  }
  $s.ShortcutDirs = { @($StartMenu, $Desktop) }
  $s.ReadText = { param($p) $f = GfPath $p; if (Test-Path -LiteralPath $f) { [IO.File]::ReadAllText($f) } else { '' } }
  $s.WriteText = { param($p, $t) GfWrite $p $t }
  $s.FileExists = {
    param($p)
    if ($p -eq 'C:\Program Files\Tailscale\tailscale.exe') { return [bool]$global:GfM.TsInstalled }
    Test-Path -LiteralPath (GfPath $p) -PathType Leaf
  }
  $s.EnsureDir = { param($p) [IO.Directory]::CreateDirectory((GfPath $p)) | Out-Null }
  $s.Remove = { param($p) $f = GfPath $p; if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force } }
  $s.Move = { param($a, $b) Move-Item -LiteralPath (GfPath $a) -Destination (GfPath $b) -Force }
  $s.Hash = { param($p) (Get-FileHash -LiteralPath (GfPath $p) -Algorithm SHA256).Hash.ToLowerInvariant() }
  $s.WslExe = { 'C:\Windows\System32\wsl.exe' }
  $s.Wsl = { param($a, $t) GfWsl $a }
  $s.Exec = { param($f, $a, $t) GfExec $f $a $t }
  $s.FeatureState = { param($n) $global:GfM.Features[$n] }
  $s.GetAcStandby = { $global:GfM.AcStandby }
  $s.SetAcStandby = { param($m) $global:GfM.AcStandby = [int]$m; [void]$global:GfM.Power.Add([int]$m) }
  $s.PcInfo = { $M = $global:GfM; @{ Virtualization = $M.Virt; Build = $M.Build; Arch = $M.Arch; IsAdmin = $M.IsAdmin; SignedIn = $M.SignedIn; ElevatedAs = $M.ElevatedAs; SameUser = $M.SameUser; FreeBytes = $M.FreeBytes } }
  $s.GetTask = { param($n) $global:GfM.Tasks[$n] }
  $s.RegisterTask = { param($spec) $t = @{}; foreach ($k in $spec.Keys) { $t[$k] = $spec[$k] }; $t.Running = $false; $global:GfM.Tasks[$spec.Name] = $t; [void]$global:GfM.Applied.Add("task $($spec.Name)") }
  $s.StartTask = { param($n) $t = $global:GfM.Tasks[$n]; if ($t) { $t.Running = $true; GfServeUpIfReady } }
  $s.StopTask = { param($n) $t = $global:GfM.Tasks[$n]; if ($t) { $t.Running = $false } }
  $s.TaskRunning = { param($n) $t = $global:GfM.Tasks[$n]; [bool]($t -and $t.Running) }
  $s.UnregisterTask = { param($n) $global:GfM.Tasks.Remove($n) }
  $s.RemoveTaskFolder = { }
  $s.HttpOk = {
    param($u)
    $M = $global:GfM
    if ($u -eq 'http://127.0.0.1:8787/healthz') { return [bool]($M.ServeUp -and -not $M.PortTaken) }
    if ($u -like "https://$Dns*/healthz") {
      $port = 443; if ($u -match ':(\d+)/healthz$') { $port = [int]$Matches[1] }
      return [bool]($M.ServeUp -and $M.Serve.ContainsKey($port) -and $M.User.serve -eq "phone:${Dns}:$port")
    }
    return $false
  }
  $s.OpenUrl = {
    param($u)
    $M = $global:GfM
    [void]$M.Opened.Add($u)
    # The person, in the browser: signs in, or allows HTTPS, as soon as the page is open.
    if ($u -like 'https://login.tailscale.com/a/*') { $M.TsState = 'Running' }
    if ($u -like 'https://login.tailscale.com/f/serve*') { $M.HttpsEnabled = $true; if ($M.PendingServe) { $M.Serve[$M.PendingServe] = 'http://127.0.0.1:8787'; $M.PendingServe = 0 } }
    # ...and in ghostfleet: enters the code and makes a passkey for the address it opened at.
    if ($M.Hello -and $M.EnrollOpen -and ($u -like "https://$Dns*" -or $u -like 'http://localhost:*')) {
      $rp = 'localhost'; if ($u -like 'https://*') { $rp = $Dns }
      $M.Passkeys["$($M.EnrollOpen)@$rp"] = $true; $M.EnrollOpen = ''
    }
  }
  $s.StartBackground = {
    param($f, $a)
    $M = $global:GfM
    [void]$M.Calls.Add('tailscale ' + ($a -join ' ') + ' (background)')
    if ($a[0] -eq 'serve') {
      $port = [int](($a | Where-Object { $_ -like '--https=*' }) -replace '^--https=', '')
      if ($M.HttpsEnabled) { $M.Serve[$port] = 'http://127.0.0.1:8787'; [void]$M.Applied.Add("tailscale serve $port") }
      else { $M.PendingServe = $port; [void]$M.Applied.Add("tailscale serve $port") }
    }
    return @{ Args = $a }
  }
  $s.ReadBackground = {
    param($bg)
    if ($bg.Args[0] -eq 'login') { return "To authenticate, visit:`n`n`thttps://login.tailscale.com/a/1a2b3c4d5e`n" }
    if ($bg.Args[0] -eq 'serve' -and -not $global:GfM.HttpsEnabled) { return "Serve is not enabled on your tailnet.`nTo enable, visit:`n`n         https://login.tailscale.com/f/serve?node=n1234`n" }
    return ''
  }
  $s.BackgroundExited = { param($bg) $bg.Args[0] -eq 'serve' -and $global:GfM.HttpsEnabled }
  $s.BackgroundExitCode = { param($bg) 0 }
  $s.StopBackground = { param($bg) }
  $s.Download = {
    param($url, $dest, $size, $onProgress)
    $M = $global:GfM
    [void]$M.Downloads.Add($url)
    if (-not $global:GfContent.ContainsKey($url)) { throw 'The remote name could not be resolved' }
    GfWrite $dest $global:GfContent[$url]
    & $onProgress $global:GfContent[$url].Length $size
  }
  return $s
}
function New-Ctx {
  return (New-SetupContext -AppDir $AppDir -Sys (New-FakeSys) -Emit { param($e) [void]$global:GfEvents.Add($e) } -LocalAppData $LocalAppData)
}
function Restart-Machine {
  $M = $global:GfM
  foreach ($k in @($M.Features.Keys)) { if ($M.Features[$k] -eq 'EnablePending') { $M.Features[$k] = 'Enabled' } }
  $M.ServeUp = $false
  foreach ($t in $M.Tasks.Values) { $t.Running = $false }
  # At sign-in, the task that keeps ghostfleet up starts by itself.
  if ($M.Tasks.ContainsKey('ghostfleet')) { $M.Tasks['ghostfleet'].Running = $true; GfServeUpIfReady }
}
# A PC with the core install done, through its restart.
function New-InstalledMachine {
  New-Machine
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'core'); Restart-Machine
  $c = New-Ctx; Complete-Resume $c; [void](Invoke-SetupPhase $c 'core')
}

try {
  # ---- a fresh PC --------------------------------------------------------------------------------
  New-Machine
  $ctx = New-Ctx
  $r = Invoke-SetupPhase $ctx 'core'
  $M = $global:GfM
  Check 'fresh PC: the first run stops for a restart' 'reboot' $r.Result
  Check 'fresh PC: it is the Linux support that needs the restart' 'features' $r.Step
  Check 'fresh PC: both Windows features are turned on' 2 (Count $M.Applied 'dism *')
  Check 'fresh PC: WSL is installed before the restart, so one restart does for both' 1 (Count $M.Applied 'msiexec wsl-*')
  Check 'fresh PC: Ubuntu waits for the restart' 0 (Count $M.Applied 'wsl --import')
  $rt = $M.Tasks['ghostfleet-setup-resume']
  Check 'fresh PC: a task brings setup back at the next sign-in' 'yes' $(if ($rt) { 'yes' } else { 'no' })
  Check 'the resume task runs elevated, so it does not ask again' 'Highest' $rt.RunLevel
  Check 'the resume task opens the setup window with -Resume' 'yes' $(if ($rt.Arguments -like '*\setup\Ui.ps1" -Resume' -and $rt.Arguments -like '*-WindowStyle Hidden*') { 'yes' } else { $rt.Arguments })
  Check 'the restart is remembered' 'True' (Read-SetupState $ctx).ResumePending
  Check 'the WSL download is deleted once installed' 'False' (Test-Path -LiteralPath (GfPath "$AppDir\cache\wsl-3.0.5.bin"))
  Check 'a download whose first address fails takes the next' 'yes' $(if ((Count $M.Downloads 'https://one.example.test/wsl/*') -eq 1 -and (Count $M.Downloads 'https://two.example.test/wsl/*') -eq 1) { 'yes' } else { $M.Downloads -join ' ' })
  Check 'the screen is told about the restart' 'yes' $(if (@($global:GfEvents | Where-Object { $_.t -eq 'step' -and $_.state -eq 'reboot' -and $_.id -eq 'features' }).Count) { 'yes' } else { 'no' })

  # ---- the restart, and the resume ---------------------------------------------------------------
  Restart-Machine
  $ctx = New-Ctx
  Complete-Resume $ctx
  Check 'resuming removes the resume task' 'False' $M.Tasks.ContainsKey('ghostfleet-setup-resume')
  Check 'resuming clears the restart flag' 'False' (Read-SetupState $ctx).ResumePending
  $r = Invoke-SetupPhase $ctx 'core'
  Check 'after the restart, the core install finishes' 'done' $r.Result
  Check 'after the restart, no Windows feature is turned on again' 2 (Count $M.Applied 'dism *')
  Check 'after the restart, WSL is not installed again' 1 (Count $M.Applied 'msiexec wsl-*')
  Check 'Ubuntu is added once, as its own distro' 1 (Count $M.Applied 'wsl --import')
  Check 'Ubuntu is imported as ghostfleet-ubuntu, under the person''s own folder' 'yes' $(if (Has $M.Calls "wsl --import ghostfleet-ubuntu $LocalAppData\ghostfleet\wsl\ghostfleet-ubuntu *ubuntu-24.04.5.bin --version 2") { 'yes' } else { ($M.Calls | Where-Object { $_ -like 'wsl --import*' }) -join ' ' })
  Check 'the Linux account is named after the Windows one' 'pat' (Read-SetupState $ctx).LinuxUser
  Check 'Ubuntu opens as that account, not as root' 'pat' (GfDefaultUser)
  Check 'the first-launch prompt is turned off before the account is made' 'yes' $(if ([array]::IndexOf(@($M.Applied), 'gf-root.sh oobe') -lt [array]::IndexOf(@($M.Applied), 'gf-root.sh user')) { 'yes' } else { $M.Applied -join ',' })
  Check 'node is the pinned version' '22.23.5' $M.Root.node
  Check 'ghostfleet is the commit the installer was built from' $Commit $M.User.ghostfleet
  Check 'fleet-serve is set up for this PC first' 'local' $M.User.serve
  $st = $M.Tasks['ghostfleet']
  Check 'ghostfleet starts at sign-in through a task' 'yes' $(if ($st) { 'yes' } else { 'no' })
  Check 'that task runs as the person, not elevated' 'Limited' $st.RunLevel
  Check 'that task starts WSL with no window' 'C:\Windows\System32\conhost.exe' $st.Execute
  Check 'that task runs the keepalive in ghostfleet-ubuntu as the person' '--headless "C:\Windows\System32\wsl.exe" -d ghostfleet-ubuntu -u pat --cd ~ -e /usr/local/lib/ghostfleet-windows/keepalive' $st.Arguments
  Check 'ghostfleet answers at localhost:8787 when the install ends' 'True' $M.ServeUp
  Check 'the distro is stopped before the task starts it, so nothing keeps running elevated' 'yes' $(if ([array]::LastIndexOf(@($M.Calls), 'wsl --terminate ghostfleet-ubuntu') -ge 0) { 'yes' } else { 'no' })
  Check 'every downloaded file is deleted once it is installed' 0 @(Get-ChildItem -LiteralPath (GfPath "$AppDir\cache") -File -ErrorAction SilentlyContinue).Count
  Check 'nothing about Tailscale happens in the core install' 0 (Count $M.Calls 'tailscale*')

  # ---- running it again changes nothing -----------------------------------------------------------
  $before = $M.Applied.Count; $dl = $M.Downloads.Count
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'a second run: done' 'done' $r.Result
  Check 'a second run changes nothing' 0 ($M.Applied.Count - $before)
  Check 'a second run downloads nothing' 0 ($M.Downloads.Count - $dl)

  # ---- a piece that went missing is put back alone -------------------------------------------------
  $M.Root.keepalive = $false
  $before = $M.Applied.Count
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'repair: done' 'done' $r.Result
  Check 'repair: only the missing piece is redone' 'gf-root.sh keepalive' (@($M.Applied | Select-Object -Skip $before) -join ',')

  $M.Tasks['ghostfleet'].Arguments = 'something else'
  $before = $M.Applied.Count
  [void](Invoke-SetupPhase (New-Ctx) 'core')
  Check 'repair: a task that was changed is put back as it should be' 'task ghostfleet' (@($M.Applied | Select-Object -Skip $before) -join ',')

  # ---- a download that is not the pinned file ------------------------------------------------------
  $M.Root.node = ''
  $good = $global:GfContent['https://two.example.test/node/22.23.5/node-22.23.5.bin']
  $global:GfContent['https://two.example.test/node/22.23.5/node-22.23.5.bin'] = 'something else entirely'
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'a tampered download: setup stops' 'failed' $r.Result
  Check 'a tampered download: at the step that needed it' 'node' $r.Step
  Check 'a tampered download: says so in words' 'yes' $(if ($r.What -like '*was not the file this installer expects*deleted and not used*') { 'yes' } else { $r.What })
  Check 'a tampered download: nothing is installed from it' '' $M.Root.node
  Check 'a tampered download: it is not kept' 'False' (Test-Path -LiteralPath (GfPath "$AppDir\cache\node-22.23.5.bin"))
  Check 'a tampered download: nor its partial copy' 'False' (Test-Path -LiteralPath (GfPath "$AppDir\cache\node-22.23.5.bin.part"))
  Check 'a tampered download: the log names both hashes' 'yes' $(if (Has $M.Log "*gave $(GfSha 'something else entirely'), not the pinned $(GfSha $good)*") { 'yes' } else { 'no' })
  $global:GfContent['https://two.example.test/node/22.23.5/node-22.23.5.bin'] = $good
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'a tampered download: trying again with the right file finishes' 'done' $r.Result

  # A cached copy that matches is used as it is; one that does not is replaced.
  $c = New-Ctx
  GfWrite "$AppDir\cache\claude-2.1.332.bin" 'pretend claude 2.1.332'
  $dl = $M.Downloads.Count
  [void](Get-PinnedFile $c 'claude')
  Check 'a cached download that matches its pin is not fetched again' 0 ($M.Downloads.Count - $dl)
  GfWrite "$AppDir\cache\claude-2.1.332.bin" 'left over from something else'
  [void](Get-PinnedFile $c 'claude')
  Check 'a cached download that does not match is fetched again' 'pretend claude 2.1.332' ([IO.File]::ReadAllText((GfPath "$AppDir\cache\claude-2.1.332.bin")))
  $err = ''
  try { [void](Get-PinnedFile $c 'nonesuch') } catch { $err = $_.Exception.Data['detail'] }
  Check 'only a pinned file can be downloaded' 'yes' $(if ($err -like "*no pinned download called 'nonesuch'*") { 'yes' } else { $err })

  # ---- failures, in words ---------------------------------------------------------------------------
  New-Machine; $global:GfM.Build = 19041
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'Windows too old: stops at the check, before changing anything' 'check-pc/0' ("$($r.Step)/$($global:GfM.Applied.Count)")
  Check 'Windows too old: says what to do' 'yes' $(if ($r.Advice -like '*Windows Update*') { 'yes' } else { $r.Advice })
  New-Machine; $global:GfM.SameUser = $false; $global:GfM.ElevatedAs = 'admin'
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'allowed with another account: refused, and says why' 'yes' $(if ($r.Step -eq 'check-pc' -and $r.What -like '*another account''s password (admin)*(Pat)*') { 'yes' } else { $r.What })
  New-Machine; $global:GfM.Arch = 'ARM64'
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'an ARM PC: refused at the check' 'check-pc' $r.Step
  New-Machine; $global:GfM.NoVirt = $true
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'core'); Restart-Machine
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'virtualization off: stops at Ubuntu' 'ubuntu' $r.Step
  Check 'virtualization off: says where to turn it on' 'yes' $(if ($r.Advice -like '*Intel Virtualization Technology*' -and $r.What -like '*virtualization is turned off*') { 'yes' } else { $r.Advice })
  $global:GfM.NoVirt = $false; $global:GfM.NoNet = $true
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'no internet in Linux: stops at the Linux tools' 'packages' $r.Step
  Check 'no internet in Linux: says to check the connection' 'yes' $(if ($r.What -like '*could not reach the internet*' -and $r.Advice -like '*Check the connection*') { 'yes' } else { $r.Advice })
  Check 'no internet in Linux: the log has what apt said' 'yes' $(if (Has $global:GfM.Log '*Temporary failure resolving*') { 'yes' } else { 'no' })
  $global:GfM.NoNet = $false
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'no internet in Linux: trying again once it is back finishes' 'done' $r.Result
  $global:GfM.PortTaken = $true; $global:GfM.Tasks['ghostfleet'].Running = $false
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'running inside but unreachable from Windows: says which' 'yes' $(if ($r.Step -eq 'start' -and $r.What -like '*started, but this PC could not open it*') { 'yes' } else { "$($r.Step): $($r.What)" })

  New-Machine; $global:GfM.SignedIn = 'Daemon'; $global:GfM.ElevatedAs = 'Daemon'
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'core'); Restart-Machine
  $c = New-Ctx; $r = Invoke-SetupPhase $c 'core'
  Check 'a name Ubuntu already uses for itself gets a number' 'daemon1' (Read-SetupState $c).LinuxUser

  # ---- the phone: yes, with no Tailscale on the PC ----------------------------------------------
  New-InstalledMachine
  $M = $global:GfM
  $global:GfEvents.Clear()
  $c = New-Ctx
  $r = Invoke-SetupPhase $c 'phone'
  Check 'yes, Tailscale not installed: the phone steps finish' 'done' $r.Result
  Check 'yes, Tailscale not installed: the pinned Tailscale is installed once' 1 (Count $M.Applied 'msiexec tailscale-1.106.4.bin')
  Check 'yes, Tailscale not installed: its sign-in page is opened' 'yes' $(if (Has $M.Opened 'https://login.tailscale.com/a/*') { 'yes' } else { $M.Opened -join ' ' })
  Check 'yes, Tailscale not installed: the screen gets the page to show' 'yes' $(if (@($global:GfEvents | Where-Object { $_.t -eq 'wait' -and $_.url -like 'https://login.tailscale.com/a/*' }).Count) { 'yes' } else { 'no' })
  Check 'Tailscale Serve sends https 443 to fleet-serve on localhost' 'http://127.0.0.1:8787' $M.Serve[443]
  Check 'Tailscale Funnel is never turned on' 0 (Count $M.Calls '*funnel*')
  Check 'fleet-serve takes the tailnet name as its origin' "phone:${Dns}:443" $M.User.serve
  Check 'Linux reaches Windows'' Tailscale for the funnel check' 'True' $M.Root.shim
  $global:GfEvents.Clear()
  $t0 = $M.Clock
  $f = Invoke-Finish $c 'phone'
  Check 'the phone''s address is the tailnet name' "https://$Dns" $f.Url
  Check 'the phone gets a one-time code' 'ABCDE-23456' $f.Code
  Check 'yes: this PC is enrolled first, then the phone' 'pc,phone' ($M.Enrolled -join ',')
  Check 'yes: this PC''s browser opens ghostfleet at the tailnet address, once' 1 (Count $M.Opened "https://$Dns*")
  Check 'yes: the screen gets this PC''s own code while setup waits' 'PCKEY-77777' (@($global:GfEvents | Where-Object { $_.t -eq 'pc-code' } | ForEach-Object { $_.code }) -join ',')
  Check 'yes: this PC''s passkey is for the tailnet address' 'pc@pat-pc.example.ts.net' (@($M.Passkeys.Keys) -join ',')
  Check 'yes: once it is made, the phone''s code comes at once' 'made/0' ("$($f.PcState)/$([int]($M.Clock - $t0).TotalSeconds)")
  Check 'yes: the ghostfleet shortcuts in Start and on the desktop open the tailnet address' "https://$Dns|https://$Dns" (ShortcutUrls)
  Check 'yes: the phone''s QR is asked for the phone''s code, not this PC''s' 'ABCDE-23456' ($M.QrAsked -join ',')
  Check 'yes: the QR opens the address on the screen, with the code in it' "https://$Dns/#pair=ABCDE23456" $f.QrLink
  Check 'yes: the QR comes as square rows of modules, with a quiet zone of 4' '21x21/4' ("$(@($f.QrRows).Count)x$(@($f.QrRows)[0].Length)/$($f.QrQuiet)")
  Check 'the shortcut carries ghostfleet''s icon' 'yes' $(if ([IO.File]::ReadAllText((GfPath "$Desktop\ghostfleet.url")).Contains("IconFile=$AppDir\setup\icon.ico")) { 'yes' } else { 'no' })
  Check 'the shortcuts already pointing there are not written again' 0 (Set-Shortcuts $c "https://$Dns")
  Check 'yes: this PC''s browser is opened at the tailnet pair link for this PC''s code, not the phone''s' "https://$Dns/#pair=PCKEY77777" (GfOpens)
  $ev = @($global:GfEvents | Where-Object { $_.t -eq 'pc-code' })[-1]
  Check 'yes: the screen is told the address, and that the link opened carries the code' "https://$Dns|https://$Dns/#pair=PCKEY77777|True" ("$($ev.url)|$($ev.link)|$($ev.linked)")
  Check 'yes: no code and no pair link in the log' 0 (CodeInLog)
  $opened = $M.Opened.Count
  $f = Invoke-Finish (New-Ctx) 'phone'
  Check 'a rerun after yes: this PC already has its passkey, so only the phone gets a code' 'pc,phone,phone/had' ("$($M.Enrolled -join ',')/$($f.PcState)")
  Check 'a rerun after yes: no browser is opened for this PC' 0 ($M.Opened.Count - $opened)
  # A QR that cannot be drawn is no reason to fail: the address and the code are still the screen.
  $M.QrMode = 'missing'
  $f = Invoke-Finish (New-Ctx) 'phone'
  Check 'no address a phone can open: the phone still gets its code, and no QR' 'ABCDE-23456/0' ("$($f.Code)/$(@($f.QrRows).Count)")
  Check '...and the log says why, in fleet-serve''s words' 'yes' $(if (Has $M.Log '*no QR: code 3 no HTTPS name a phone can open*') { 'yes' } else { 'no' })
  $M.QrMode = 'elsewhere'
  $f = Invoke-Finish (New-Ctx) 'phone'
  Check 'a QR to another address than the one on the screen is not drawn' '0/ABCDE-23456' ("$(@($f.QrRows).Count)/$($f.Code)")
  $named = Has $M.Log '*no QR: it would open https://other-pc.example.ts.net/ (21 rows*'
  Check '...and the log names that address and never the code' 'True/0' ("$named/" + (Count $M.Log '*ABCDE23456*'))
  $M.QrMode = 'ragged'
  Check 'a QR whose rows are not a square is not drawn' 0 @((Invoke-Finish (New-Ctx) 'phone').QrRows).Count
  $M.QrMode = 'thin'
  Check 'a QR with a quiet zone under 4 modules is not drawn' 0 @((Invoke-Finish (New-Ctx) 'phone').QrRows).Count
  $M.QrMode = 'ok'
  $before = $M.Applied.Count
  $r = Invoke-SetupPhase (New-Ctx) 'phone'
  Check 'the phone steps a second time: nothing changes' "done/0" ("$($r.Result)/$($M.Applied.Count - $before)")

  # The tailnet has HTTPS off: the page that turns it on is opened, and setup waits for it.
  New-InstalledMachine
  $global:GfM.HttpsEnabled = $false
  $r = Invoke-SetupPhase (New-Ctx) 'phone'
  Check 'HTTPS off on the tailnet: the page to turn it on is opened' 'yes' $(if (Has $global:GfM.Opened 'https://login.tailscale.com/f/serve*') { 'yes' } else { $global:GfM.Opened -join ' ' })
  Check 'HTTPS off on the tailnet: finishes once it is on' 'done' $r.Result

  # ---- the phone: yes, Tailscale already installed and signed in --------------------------------
  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'
  $r = Invoke-SetupPhase (New-Ctx) 'phone'
  Check 'Tailscale already there and signed in: finishes' 'done' $r.Result
  Check 'Tailscale already there: it is not installed again' 0 (Count $M.Applied 'msiexec tailscale*')
  Check 'Tailscale already signed in: no sign-in page' 0 (Count $M.Opened 'https://login.tailscale.com/a/*')
  Check 'Tailscale already there: Serve is still set up' 'http://127.0.0.1:8787' $M.Serve[443]

  # ---- the phone: Tailscale installed, not signed in --------------------------------------------
  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'NeedsLogin'
  $r = Invoke-SetupPhase (New-Ctx) 'phone'
  Check 'Tailscale there, signed out: finishes' 'done' $r.Result
  Check 'Tailscale there, signed out: not installed again' 0 (Count $M.Applied 'msiexec tailscale*')
  Check 'Tailscale there, signed out: only the sign-in is offered' 1 (Count $M.Opened 'https://login.tailscale.com/a/*')

  # Something of the person's own already answers on 443: ghostfleet takes 8443, and leaves it.
  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'; $M.OtherServe[443] = 'http://127.0.0.1:3000'
  $c = New-Ctx
  $r = Invoke-SetupPhase $c 'phone'
  Check 'port 443 in use by something else: ghostfleet takes 8443' 'http://127.0.0.1:8787' $M.Serve[8443]
  Check 'port 443 in use by something else: that is left alone' 'http://127.0.0.1:3000' $M.OtherServe[443]
  Check 'port 443 in use: the phone''s address carries the port' "https://${Dns}:8443" (Invoke-Finish $c 'phone').Url

  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'; $M.Funnel = $true
  $r = Invoke-SetupPhase (New-Ctx) 'phone'
  Check 'Funnel on: setup refuses to go on' 'tailscale-serve' $r.Step
  Check 'Funnel on: nothing is served' 0 $M.Serve.Count

  # ---- the PC's passkey: skipped, a stale skip, and never made ---------------------------------
  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'; $M.Hello = $false; $M.SkipOnSleep = $true
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'phone')
  $f = Invoke-Finish $c 'phone'
  Check 'skip this PC: the phone''s code still comes' 'skipped/ABCDE-23456' ("$($f.PcState)/$($f.Code)")
  Check 'skip this PC: the skip is not left for the next run' 'False' (Test-Path -LiteralPath (GfPath $SkipPc))

  New-InstalledMachine
  # The person makes this PC's passkey two polls in; a skip file from before must not end the wait
  # on the first.
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'; $M.Hello = $false; $M.HelloAfterSleeps = 2
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'phone')
  GfWrite $SkipPc 'skip'
  $f = Invoke-Finish $c 'phone'
  Check 'a skip left by an earlier run does not skip this one' 'made' $f.PcState

  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'; $M.Hello = $false
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'phone')
  $t0 = $M.Clock
  $f = Invoke-Finish $c 'phone'
  Check 'no passkey made on this PC: the phone''s code comes when this PC''s runs out' 'expired/ABCDE-23456' ("$($f.PcState)/$($f.Code)")
  Check '...after fleet-serve''s 15 minutes, not before' 'yes' $(if (($M.Clock - $t0).TotalSeconds -ge 900) { 'yes' } else { [string]($M.Clock - $t0).TotalSeconds })

  # ---- not now ----------------------------------------------------------------------------------
  New-InstalledMachine
  $M = $global:GfM
  $c = New-Ctx
  $c.State.Phone = 'not-now'; Save-SetupState $c
  $f = Invoke-Finish $c 'local'
  Check 'not now: this PC''s browser is opened at the localhost pair link' 'http://localhost:8787/#pair=PCKEY77777' (@($M.Opened) -join ' ')
  Check 'not now: the screen has the address, and knows the link carried the code' 'http://localhost:8787|http://localhost:8787/#pair=PCKEY77777|True' ("$($f.Url)|$($f.OpenLink)|$($f.Linked)")
  Check 'not now: no code and no pair link in the log' 0 (CodeInLog)
  Check 'not now: with a code for this PC''s own passkey' 'pc/PCKEY-77777' ("$($M.Enrolled -join ',')/$($f.Code)")
  Check 'not now: no QR is asked for, there is no phone to scan it' 0 $M.QrAsked.Count
  Check 'not now: nothing about Tailscale runs' 0 (Count $M.Calls 'tailscale*')
  Check 'not now: no Tailscale download' 0 (Count $M.Downloads '*tailscale*')
  Check 'not now is remembered, so the next run offers the phone' 'not-now' (Read-SetupState $c).Phone
  Check 'not now: the ghostfleet shortcuts in Start and on the desktop open localhost' 'http://localhost:8787|http://localhost:8787' (ShortcutUrls)
  # Add your phone, later: the same PC, its localhost passkey made, now says yes.
  $M.TsInstalled = $true; $M.TsState = 'Running'
  $c = New-Ctx; $c.State.Phone = 'yes'; Save-SetupState $c
  [void](Invoke-SetupPhase $c 'phone')
  $f = Invoke-Finish $c 'phone'
  Check 'add your phone later: the shortcuts are rewritten to the tailnet address' "https://$Dns|https://$Dns" (ShortcutUrls)
  Check 'add your phone later: the localhost passkey does not count, this PC makes one at the tailnet address' 'pc,pc,phone/made' ("$($M.Enrolled -join ',')/$($f.PcState)")

  # ---- "Open ghostfleet", pressed later ----------------------------------------------------------
  # Not now, and the Yes wait's "Open ghostfleet again": the code only while it can still be used.
  New-InstalledMachine
  $M = $global:GfM; $M.Hello = $false
  $c = New-Ctx
  $f = Invoke-Finish $c 'local'
  Check 'open again, not now, no passkey yet: the pair link' 'http://localhost:8787/#pair=PCKEY77777' (Get-ReopenUrl $c $f.Url $f.OpenLink)
  $M.Passkeys['pc@localhost'] = $true
  Check 'open again, not now, the passkey made: the bare address, not the used code' 'http://localhost:8787' (Get-ReopenUrl $c $f.Url $f.OpenLink)
  Check 'open again: no code in the log' 0 (CodeInLog)
  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'; $M.Hello = $false
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'phone')
  $link = "https://$Dns/#pair=PCKEY77777"
  $M.Passkeys['pc@localhost'] = $true
  Check 'open again, yes, only a localhost passkey: the tailnet pair link' $link (Get-ReopenUrl $c "https://$Dns" $link)
  $M.Passkeys["pc@$Dns"] = $true
  Check 'open again, yes, the passkey there: the bare address, on 8443 too' "https://$Dns|https://${Dns}:8443" ((Get-ReopenUrl $c "https://$Dns" $link) + '|' + (Get-ReopenUrl $c "https://${Dns}:8443" "https://${Dns}:8443/#pair=PCKEY77777"))

  # ---- this PC's link cannot be built ------------------------------------------------------------
  foreach ($mode in @('fail', 'elsewhere')) {
    New-InstalledMachine
    $M = $global:GfM; $M.LinkMode = $mode
    $f = Invoke-Finish (New-Ctx) 'local'
    Check "pair link ${mode}: the bare address is opened, and the code is still on the screen" 'http://localhost:8787|False|PCKEY-77777' ("$(@($M.Opened) -join ' ')|$($f.Linked)|$($f.Code)")
    $said = Has $M.Log '*no pair link, opening http://localhost:8787 without the code*'
    Check "pair link ${mode}: the log says so, with no code in it" 'True/0' ("$said/$(CodeInLog)")
  }

  # ---- the first screen's check of this PC: before anything is downloaded ---------------------------
  # Each thing that can stop the install is found by Get-PcCheck, in plain words, with nothing run.
  $stop = [ordered]@{
    'an ARM PC' = @{ Set = { $global:GfM.Arch = 'ARM64' }; Id = 'arch'; Words = '*ARM64 processor*Intel or AMD*' }
    'an old Windows' = @{ Set = { $global:GfM.Build = 19041 }; Id = 'build'; Words = '*too old*' }
    'not an administrator' = @{ Set = { $global:GfM.IsAdmin = $false }; Id = 'admin'; Words = '*not running as an administrator*' }
    'allowed with another account' = @{ Set = { $global:GfM.SameUser = $false; $global:GfM.ElevatedAs = 'boss' }; Id = 'user'; Words = '*password (boss)*(Pat)*' }
    'virtualization off in the firmware' = @{ Set = { $global:GfM.Virt = 'off' }; Id = 'virt'; Words = '*virtualization is turned off*' }
    'under 8 GB free' = @{ Set = { $global:GfM.FreeBytes = 3GB }; Id = 'space'; Words = '*3 GB free*8 GB*' }
  }
  New-Machine
  Check 'PC check: a healthy PC has nothing in the way' 0 @(Get-PcCheck (New-Ctx)).Count
  foreach ($k in $stop.Keys) {
    New-Machine; & $stop[$k].Set
    $found = @(Get-PcCheck (New-Ctx))
    Check "PC check, $k`: found, and by itself" $stop[$k].Id (@($found | ForEach-Object { $_.Id }) -join ',')
    Check "PC check, $k`: said in words, with what to do" 'yes' $(if ($found.Count -and $found[0].What -like $stop[$k].Words -and $found[0].Advice.Length -gt 20) { 'yes' } else { "$($found[0].What) / $($found[0].Advice)" })
    Check "PC check, $k`: nothing was downloaded or changed to find out" '0/0' ("$($global:GfM.Downloads.Count)/$($global:GfM.Applied.Count)")
    $r = Invoke-SetupPhase (New-Ctx) 'core'
    Check "PC check, $k`: the first step refuses too, so a resume cannot get past it" 'check-pc' $r.Step
  }
  New-Machine; $global:GfM.Virt = 'unknown'
  Check 'PC check: a firmware that will not say is let through' 0 @(Get-PcCheck (New-Ctx)).Count
  New-Machine; $global:GfM.Arch = 'ARM64'; $global:GfM.Build = 19041; $global:GfM.FreeBytes = 1GB
  Check 'PC check: several things in the way are all listed' 'arch,build,space' ((@(Get-PcCheck (New-Ctx)) | ForEach-Object { $_.Id }) -join ',')

  # ---- failures read as words: the headline never carries what the tools printed -------------------
  # What a person must never read in a headline: a port, WSL, a folder variable, a path, an error code.
  $techRe = 'WSL|\bport\b|localhost|127\.0\.0\.1|%[A-Za-z]+%|0x[0-9A-Fa-f]{4,}|\\\\|/mnt/|Wsl/|msiexec|exit code|code \d'
  function Headline($r) { return ("$($r.What)") }
  $fails = New-Object Collections.ArrayList
  New-Machine; $global:GfM.NoVirt = $true
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'core'); Restart-Machine
  [void]$fails.Add(@('virtualization off in Ubuntu', (Invoke-SetupPhase (New-Ctx) 'core'), 'Wsl/Service/RegisterDistro/CreateVm/HCS/0x80370102'))
  $global:GfM.NoVirt = $false; $global:GfM.NoNet = $true
  [void]$fails.Add(@('no internet in Linux', (Invoke-SetupPhase (New-Ctx) 'core'), 'Temporary failure resolving'))
  $global:GfM.NoNet = $false
  [void](Invoke-SetupPhase (New-Ctx) 'core')
  $global:GfM.PortTaken = $true; $global:GfM.Tasks['ghostfleet'].Running = $false
  [void]$fails.Add(@('running but not reachable', (Invoke-SetupPhase (New-Ctx) 'core'), 'localhost:8787'))
  New-Machine; $global:GfM.Root.node = ''
  $global:GfContent['https://two.example.test/node/22.23.5/node-22.23.5.bin'] = 'something else entirely'
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'core'); Restart-Machine
  [void]$fails.Add(@('a download that is not the pinned file', (Invoke-SetupPhase (New-Ctx) 'core'), 'got SHA-256'))
  $global:GfContent['https://two.example.test/node/22.23.5/node-22.23.5.bin'] = 'pretend node 22.23.5'
  foreach ($f in $fails) {
    $r = $f[1]
    Check "failure, $($f[0]): setup stopped" 'failed' $r.Result
    Check "failure, $($f[0]): the headline carries no port, WSL, path or code" 'yes' $(if ((Headline $r) -notmatch $techRe -and $r.Title -notmatch $techRe) { 'yes' } else { "headline: $(Headline $r) / step: $($r.Title)" })
    Check "failure, $($f[0]): what to do carries no raw output" 'yes' $(if ($r.Advice -notmatch '0x[0-9A-Fa-f]{4,}|Wsl/|/mnt/') { 'yes' } else { $r.Advice })
    Check "failure, $($f[0]): the raw text is kept for the Details fold" 'yes' $(if ("$($r.Detail)" -like "*$($f[2])*") { 'yes' } else { "Detail: $($r.Detail)" })
  }
  # A step that fails for a reason nobody planned: the step's name in the headline, the message in Details.
  New-Machine
  $c = New-Ctx
  $c.Sys.Exec = { param($f, $a, $t) throw 'boom from a cmdlet: C:\Windows\x.dll 0x8007DEAD' }
  $r = Invoke-SetupPhase $c 'core'
  Check 'a step that throws something unexpected: the headline names the step, and nothing else' 'yes' $(if ($r.What -like '*did not finish.' -and (Headline $r) -notmatch $techRe) { 'yes' } else { Headline $r })
  Check '...and what it threw is under Details' 'yes' $(if ("$($r.Detail)" -like '*boom from a cmdlet*') { 'yes' } else { "Detail: $($r.Detail)" })

  # ---- Spanish, from one table ----------------------------------------------------------------------
  $en = Get-WordsTable 'en'; $es = Get-WordsTable 'es'
  $onlyEn = @($en.Keys | Where-Object { -not $es.ContainsKey($_) }) -join ','
  $onlyEs = @($es.Keys | Where-Object { -not $en.ContainsKey($_) }) -join ','
  Check 'words: every English sentence has a Spanish one' '' $onlyEn
  Check 'words: and no Spanish sentence is without an English one' '' $onlyEs
  $holes = foreach ($k in $en.Keys) {
    if (-not $es.ContainsKey($k)) { continue }
    $a = (([regex]::Matches($en[$k], '\{\d+\}') | ForEach-Object { $_.Value } | Sort-Object -Unique) -join '')
    $b = (([regex]::Matches($es[$k], '\{\d+\}') | ForEach-Object { $_.Value } | Sort-Object -Unique) -join '')
    if ($a -ne $b) { "$k ($a vs $b)" }
  }
  Check 'words: both languages fill the same {n} blanks' '' (@($holes) -join '; ')
  Check 'words: no sentence is left empty or the same in both languages by accident' '' ((@($en.Keys | Where-Object { -not $en[$_].Trim() -or ($es.ContainsKey($_) -and -not $es[$_].Trim()) })) -join ',')
  # Every key the window and the engine ask for is in the table (a W 'typo' prints its own key).
  $asked = New-Object Collections.Generic.HashSet[string]
  foreach ($f in @('Engine.psm1', 'Ui.ps1', 'Run.ps1')) {
    $src = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "..\setup\$f"))
    foreach ($m in [regex]::Matches($src, "\(W '([A-Za-z0-9._-]+)'|\bW '([A-Za-z0-9._-]+)'")) { [void]$asked.Add(($m.Groups[1].Value + $m.Groups[2].Value)) }
  }
  Check 'words: every key the window and the engine use is in the table' '' ((@($asked | Where-Object { -not $en.ContainsKey($_) }) | Sort-Object) -join ',')
  Check 'words: and every step has its name' '' ((@(Get-SetupSteps | Where-Object { -not $en.ContainsKey("st.$($_.Id)") } | ForEach-Object { $_.Id })) -join ',')
  # Which language: the Windows display language, es-anything is Spanish, the rest English.
  $env:GF_LANG = ''
  $was = [Threading.Thread]::CurrentThread.CurrentUICulture
  $lang = New-Object Collections.ArrayList
  try {
    foreach ($cn in @('es-EC', 'es-MX', 'es-ES', 'es', 'en-US', 'en-GB', 'fr-FR', 'pt-BR')) {
      [Threading.Thread]::CurrentThread.CurrentUICulture = [Globalization.CultureInfo]::GetCultureInfo($cn)
      Set-WordsLanguage ''
      [void]$lang.Add("$cn=$(Get-WordsLanguage)")
    }
  } finally { [Threading.Thread]::CurrentThread.CurrentUICulture = $was }
  Check 'language: chosen by the display language' 'es-EC=es es-MX=es es-ES=es es=es en-US=en en-GB=en fr-FR=en pt-BR=en' ($lang -join ' ')
  Set-WordsLanguage 'es'
  Check 'Spanish: a sentence with a blank, accents and all' ('El disco tiene 3 GB libres y la instalaci' + [char]0x00f3 + 'n necesita unos 8 GB.') (W 'pc.space.what' 3)
  New-Machine; $global:GfM.NoNet = $true
  $c = New-Ctx; [void](Invoke-SetupPhase $c 'core'); Restart-Machine
  $r = Invoke-SetupPhase (New-Ctx) 'core'
  Check 'Spanish: a failure is worded in Spanish, its step too' ('Esta computadora no pudo conectarse a internet.|Instalando git, tmux y otras herramientas de Linux') ("$($r.What)|$($r.Title)")
  $hasEnglish = @((Get-SetupSteps) | Where-Object { $_.Title -match '^(Installing|Checking|Adding|Turning|Starting|Keeping|Making|Opening|Setting|Signing|Letting|Giving)\b' })
  Check 'Spanish: no step is still named in English' 0 $hasEnglish.Count
  Set-WordsLanguage 'en'

  # ---- a new code, without running setup again -------------------------------------------------------
  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'
  $c = New-Ctx; $c.State.Phone = 'yes'; Save-SetupState $c
  [void](Invoke-SetupPhase $c 'phone')
  $f = Invoke-Finish $c 'phone'
  $opened = $M.Opened.Count; $enrolled = $M.Enrolled.Count
  $n = Invoke-NewCode (New-Ctx)
  Check 'new code (after Yes): another one-time code for the phone, not for this PC' 'phone/ABCDE-23456/phone' ("$(@($M.Enrolled)[-1])/$($n.Code)/$($n.Mode)")
  Check 'new code (after Yes): it comes with its QR, for the address on the screen' "21x21/https://$Dns" ("$(@($n.QrRows).Count)x$(@($n.QrRows)[0].Length)/$($n.Url)")
  Check 'new code (after Yes): exactly one enrolment was opened, and no browser' '1/0' ("$($M.Enrolled.Count - $enrolled)/$($M.Opened.Count - $opened)")
  Check 'new code (after Yes): no code in the log' 0 (CodeInLog)
  New-InstalledMachine
  $M = $global:GfM
  $c = New-Ctx; $c.State.Phone = 'not-now'; Save-SetupState $c
  [void](Invoke-Finish $c 'local')
  $opened = $M.Opened.Count
  $n = Invoke-NewCode (New-Ctx)
  Check 'new code (only this PC): a code for this PC, opened in its browser' 'local/PCKEY-77777/http://localhost:8787/#pair=PCKEY77777' ("$($n.Mode)/$($n.Code)/$(@($M.Opened)[-1])")
  Check 'new code (only this PC): one browser page, and no code in the log' '1/0' ("$($M.Opened.Count - $opened)/$(CodeInLog)")

  # ---- keeping the PC awake while it is plugged in ----------------------------------------------------
  $sane = New-Ctx
  GfWrite $sane.StatePath '{"Awake":"maybe","AwakeOldMin":-5}'
  Check 'state: an answer that is not yes or no is dropped' '' (Read-SetupState $sane).Awake
  foreach ($bad in @('-5', '"30"', '99999999', 'null', '2.5')) {
    GfWrite $sane.StatePath ('{"AwakeOldMin":' + $bad + '}')
    Check "state: a standby timeout of $bad is not trusted" '-1' (Read-SetupState $sane).AwakeOldMin
  }
  GfWrite $sane.StatePath '{"Awake":"yes","AwakeOldMin":45}'
  Check 'state: a plain yes and a number of minutes are kept' 'yes/45' ("$((Read-SetupState $sane).Awake)/$((Read-SetupState $sane).AwakeOldMin)")

  New-InstalledMachine
  $M = $global:GfM; $M.AcStandby = 30
  $c = New-Ctx; $c.State.Phone = 'not-now'; $c.State.Awake = 'yes'; Save-SetupState $c
  [void](Invoke-Finish $c 'local')
  Check 'keep awake, yes: the plugged-in timeout is never' 0 $M.AcStandby
  Check 'keep awake, yes: what it was is written down, for the uninstaller' 30 (Read-SetupState (New-Ctx)).AwakeOldMin
  Check 'keep awake, yes: set once' '0' ($M.Power -join ',')
  [void](Invoke-Finish (New-Ctx) 'local')
  Check 'keep awake, yes, again: nothing is set twice, and the first value is not overwritten by "never"' '0/30' ("$($M.Power -join ',')/$((Read-SetupState (New-Ctx)).AwakeOldMin)")
  $M.AcStandby = 10
  [void](Invoke-Finish (New-Ctx) 'local')
  Check 'keep awake, yes, after something changed it: set to never again, the first value kept' '0/30' ("$($M.AcStandby)/$((Read-SetupState (New-Ctx)).AwakeOldMin)")
  Check 'keep awake: the log says what was done, with no code' 'yes/0' ("$(if (Has $M.Log '*keep awake: plugged-in standby timeout*never*') { 'yes' } else { 'no' })/$(CodeInLog)")
  $notes = Invoke-Uninstall (New-Ctx)
  Check 'keep awake: the uninstaller puts back the timeout it found' 30 $M.AcStandby
  Check 'keep awake: and the state goes with the uninstall' 'False' (Test-Path -LiteralPath (GfPath "$LocalAppData\ghostfleet\setup-state.json"))
  # Changed by the person since: theirs now.
  New-InstalledMachine
  $M = $global:GfM; $M.AcStandby = 30
  $c = New-Ctx; $c.State.Phone = 'not-now'; $c.State.Awake = 'yes'; Save-SetupState $c
  [void](Invoke-Finish $c 'local')
  $M.AcStandby = 15
  [void](Invoke-Uninstall (New-Ctx))
  Check 'keep awake: a timeout the person changed afterwards is left as they set it' 15 $M.AcStandby
  # Already never: nothing to put back but never.
  New-InstalledMachine
  $M = $global:GfM; $M.AcStandby = 0
  $c = New-Ctx; $c.State.Phone = 'not-now'; $c.State.Awake = 'yes'; Save-SetupState $c
  [void](Invoke-Finish $c 'local')
  [void](Invoke-Uninstall (New-Ctx))
  Check 'keep awake: a PC that already never slept still never sleeps after the uninstall' 0 $M.AcStandby
  # No: untouched.
  New-InstalledMachine
  $M = $global:GfM; $M.AcStandby = 30
  $c = New-Ctx; $c.State.Phone = 'not-now'; $c.State.Awake = 'no'; Save-SetupState $c
  [void](Invoke-Finish $c 'local')
  Check 'keep awake, no: the timeout is not touched' '30/0' ("$($M.AcStandby)/$($M.Power.Count)")
  [void](Invoke-Uninstall (New-Ctx))
  Check 'keep awake, no: the uninstaller leaves it as it was' '30/0' ("$($M.AcStandby)/$($M.Power.Count)")
  # Yes, then no on a later run: put back.
  New-InstalledMachine
  $M = $global:GfM; $M.AcStandby = 30
  $c = New-Ctx; $c.State.Phone = 'not-now'; $c.State.Awake = 'yes'; Save-SetupState $c
  [void](Invoke-Finish $c 'local')
  $c = New-Ctx; $c.State.Awake = 'no'; Save-SetupState $c
  [void](Invoke-Finish $c 'local')
  Check 'keep awake: yes, then no on a later run: the timeout comes back' '30/-1' ("$($M.AcStandby)/$((Read-SetupState (New-Ctx)).AwakeOldMin)")
  # A PC that will not say its timeout is left alone, and the install goes on.
  New-InstalledMachine
  $M = $global:GfM; $M.AcStandby = $null
  $c = New-Ctx; $c.State.Phone = 'not-now'; $c.State.Awake = 'yes'; Save-SetupState $c
  $f = Invoke-Finish $c 'local'
  Check 'keep awake: a timeout that cannot be read is left alone, and setup still finishes' 'done/0' ("$($f.Result)/$($M.Power.Count)")

  # ---- the log, written by two processes at once ------------------------------------------------
  # The real machine's Log, on a real file that something else holds closed to writers.
  $logFile = Join-Path $Tmp 'setup.log'
  [IO.File]::WriteAllText($logFile, '')
  $real = New-RealSys -LogPath $logFile
  $held = [IO.File]::Open($logFile, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  # Let go from a thread pool thread a moment later, while Log is waiting on this one.
  $later = New-Object Threading.CancellationTokenSource
  [void]$later.Token.Register([Delegate]::CreateDelegate([Action], $held, 'Dispose'))
  $later.CancelAfter(300)
  $err = ''
  try { & $real.Log 'written while the other held it' } catch { $err = 'threw' }
  $held.Dispose()
  Check 'the log: a line that meets another writer is tried again and written' '|written while the other held it' ("$err|$([IO.File]::ReadAllText($logFile).Trim())")
  $held = [IO.File]::Open($logFile, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  $err = ''
  try { & $real.Log 'never lands' } catch { $err = 'threw' }
  $held.Dispose()
  Check 'the log: a log that stays closed does not fail the step' '' $err

  # ---- leaving ----------------------------------------------------------------------------------
  New-InstalledMachine
  $M = $global:GfM; $M.TsInstalled = $true; $M.TsState = 'Running'
  $c = New-Ctx
  [void](Invoke-SetupPhase $c 'phone')
  [void](Set-Shortcuts $c "https://$Dns")
  # The person's own ghostfleet.url on the desktop, made by hand: no mark, so not setup's.
  GfWrite "$Desktop\ghostfleet.url" "[InternetShortcut]`r`nURL=https://example.com/`r`n"
  $notes = Invoke-Uninstall (New-Ctx)
  Check 'uninstall: setup''s ghostfleet shortcut leaves Start' 'none' ((ShortcutUrls) -split '\|')[0]
  Check 'uninstall: a ghostfleet.url the person made is theirs, and stays' 'https://example.com/' ((ShortcutUrls) -split '\|')[1]
  Check 'uninstall: the sign-in task is gone' 'False' $M.Tasks.ContainsKey('ghostfleet')
  Check 'uninstall: ghostfleet is taken out of Ubuntu' '' $M.User.ghostfleet
  Check 'uninstall: so is the keepalive and the tailscale shim' 'False/False' ("$($M.Root.keepalive)/$($M.Root.shim)")
  Check 'uninstall: the Tailscale Serve mapping is turned off' 0 $M.Serve.Count
  Check 'uninstall: WSL stays' '3.0.5.0' $M.WslVersion
  Check 'uninstall: the Ubuntu stays' 'ghostfleet-ubuntu' ($M.Distros -join ',')
  Check 'uninstall: Tailscale stays' 'True' $M.TsInstalled
  Check 'uninstall: Claude Code stays' 'True' $M.User.claude
  Check 'uninstall: the setup state goes, so a new install starts fresh' 'False' (Test-Path -LiteralPath (GfPath "$LocalAppData\ghostfleet\setup-state.json"))
  $again = Invoke-Uninstall (New-Ctx)
  Check 'uninstall twice: the second finds nothing to do and does not fail' 'yes' $(if ($again -is [Collections.ArrayList]) { 'yes' } else { 'no' })
  # A PC where setup never got as far as WSL: the person cancelled at the first screen.
  New-Machine
  $err = 'none'
  try { [void](Invoke-Uninstall (New-Ctx)) } catch { $err = $_.Exception.Message }
  Check 'uninstall on a PC where setup never got anywhere: does not fail' 'none' $err

  # ---- the parts on their own --------------------------------------------------------------------
  $names = [ordered]@{
    'Pat' = 'pat'; ('Ren' + [char]0xE9 + 'e Doe') = 'reneedoe'; 'DOMAIN-USER_2' = 'domain-user_2'; '2fast' = 'u2fast'
    'root' = 'root1'; 'Administrator' = 'administrator'; ([string][char]0x5F20 + [char]0x4F1F) = 'ghost'; '' = 'ghost'
    '-dash' = 'dash'; 'systemd-x' = 'systemd-x1'; ('a' * 40) = ('a' * 32)
  }
  foreach ($k in $names.Keys) { Check "Linux name for Windows name '$k'" $names[$k] (Get-LinuxUserName $k) }
  foreach ($k in $names.Keys) { Check "Linux name for '$k' is a valid one" 'True' (Test-LinuxUserName (Get-LinuxUserName $k)) }

  New-Machine
  $c = New-Ctx
  GfWrite $c.StatePath '{"LinuxUser":"root; rm -rf /","Phone":"maybe","ServeHost":"evil host","ServePort":22,"ResumePending":"yes"}'
  $s = Read-SetupState $c
  Check 'state: a user name that is not one is dropped' '' $s.LinuxUser
  Check 'state: an answer that is not one is dropped' '' $s.Phone
  Check 'state: a host that is not a name is dropped' '' $s.ServeHost
  Check 'state: a port that is not ours is dropped' 0 $s.ServePort
  Check 'state: only true means true' 'False' $s.ResumePending
  GfWrite $c.StatePath 'not json at all'
  Check 'state: a file that does not parse is a fresh start' '' (Read-SetupState $c).LinuxUser

  $real = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\pins.json'))
  Check 'pins.json: every pin is whole (version, size, sha256, https urls naming the version, whose checksum)' '' ((Test-PinShape $real) -join '; ')
  $j = $real | ConvertFrom-Json
  Check 'pins.json: every download the installer makes is pinned' 'claude,node,tailscale,ubuntu,wsl' ((@($j.pins | ForEach-Object { $_.name }) | Sort-Object) -join ',')
  # The copy the .exe installs (pins-shipped.mjs): setup's pins and an EMPTY build list. The engine
  # reads both lists into one, so the repo's file gives it the Inno Setup pin too; the shipped one
  # must give it the five setup downloads. The pretend PC above was always given that shape, so a
  # real file shipped whole was never seen here.
  $shipped = $real | ConvertFrom-Json; $shipped.build = @()
  Check 'the installed pins.json: the engine reads the five setup downloads, not the build''s pin' 'claude,node,tailscale,ubuntu,wsl' ((@((Read-Pins ($shipped | ConvertTo-Json -Depth 6)).Keys) | Sort-Object) -join ',')
  $bad = $real -replace '"sha256": "2313', '"sha256": "X313' -replace 'https://nodejs.org', 'http://nodejs.org'
  $found = Test-PinShape $bad
  Check 'pins.json check: a broken hash is caught' 'yes' $(if (@($found | Where-Object { $_ -like 'wsl: sha256*' }).Count) { 'yes' } else { $found -join '; ' })
  Check 'pins.json check: a plain-http url is caught' 'yes' $(if (@($found | Where-Object { $_ -like 'node: http://*not https' }).Count) { 'yes' } else { $found -join '; ' })

  Check 'command line: spaces are quoted' '"C:\Program Files\x" -d a' (ConvertTo-CommandLine @('C:\Program Files\x', '-d', 'a'))
  Check 'command line: a trailing backslash does not eat the quote' '"C:\a b\\"' (ConvertTo-CommandLine @('C:\a b\'))
  Check 'command line: an empty argument stays one' 'a "" b' (ConvertTo-CommandLine @('a', '', 'b'))
  $err = ''; try { [void](ConvertTo-CommandLine @('a"b')) } catch { $err = 'refused' }
  Check 'command line: a double quote is refused, never passed on' 'refused' $err
  Check 'a Windows path, as WSL sees it' '/mnt/c/Program Files/ghostfleet/cache/x.bin' (ConvertTo-WslPath 'C:\Program Files\ghostfleet\cache\x.bin')
  Check 'advice: an msiexec busy code' 'yes' $(if ((Get-Advice 'MSI returned 1618') -like '*busy installing something else*') { 'yes' } else { 'no' })
} catch {
  Check 'engine-check ran to the end' 'yes' ("threw: " + ($_ | Out-String))
} finally {
  Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Variable -Name GfM, GfEvents, GfContent, GfTmp -Scope Global -ErrorAction SilentlyContinue
}

$US = [string][char]0x1f
$fails = 0
foreach ($row in $script:Rows) {
  if ($Report) {
    if ($row[1] -ceq $row[2]) { Write-Output ("  ok    {0}" -f $row[0]) }
    else { $fails++; Write-Output ("  FAIL  {0}`n        want: {1}`n        got:  {2}" -f $row[0], $row[1], $row[2]) }
  } else {
    Write-Output ($row[0] + $US + $row[1] + $US + (($row[2] -replace "`r", '') -replace "`n", ' | '))
  }
}
if ($Report) {
  Write-Output ("{0} checks, {1} failed" -f $script:Rows.Count, $fails)
  exit $fails
}
