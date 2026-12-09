# Engine.psm1: what the ghostfleet installer for Windows does, step by step.
#
# Ui.ps1 draws the screens; this decides what happens. Each step has a Test, which reads the
# machine and says 'done', 'todo' or 'reboot', and an Apply, which changes it. The runner runs
# the Test, the Apply only when the Test says todo, and the Test AGAIN afterwards: a step is done
# when the machine says so, never because its command exited 0. That is the whole of "re-running
# repairs instead of failing or duplicating": nothing is recorded as done, so a second run reads
# the machine again, skips what is in place and redoes what is missing.
#
# Everything that touches the machine goes through $Ctx.Sys (New-RealSys at the bottom). The tests
# (installer/windows/test/engine-check.ps1) hand it a fake machine instead and walk every path:
# a fresh PC through its restart, a second run that changes nothing, a download that does not
# match its pin, each answer to the phone question.
#
# Windows PowerShell 5.1 is what every Windows 10 and 11 has, so this is written for it: no ??,
# no ternary, no -AsHashtable. And the file is ASCII: 5.1 reads a .ps1 without a byte-order mark
# in the machine's ANSI code page, so one curly quote in a string would arrive as two characters
# of something else. A glyph the screens need is spelled [char]0x2713.
Set-StrictMode -Version 2.0
# Every sentence the window shows is in Words.psm1 (English and Spanish); W looks one up. Global, so
# the window and the tests, which import only this file, can call it too.
Import-Module (Join-Path $PSScriptRoot 'Words.psm1') -Force -Global

$script:Distro = 'ghostfleet-ubuntu'
$script:Port = 8787
$script:TaskFolder = '\ghostfleet\'
$script:ServeTask = 'ghostfleet'
$script:ResumeTask = 'ghostfleet-setup-resume'
# The WSL that has `wsl --manage <distro> --set-default-user`. An older one is updated to the
# pinned MSI; a newer one is left as it is (pinned means what is downloaded, not a downgrade).
$script:MinWsl = [version]'2.4.4'
$script:MinBuild = 19044
$script:MinFreeBytes = 8GB
$script:Features = @('VirtualMachinePlatform', 'Microsoft-Windows-Subsystem-Linux')
$script:TailscaleExe = 'C:\Program Files\Tailscale\tailscale.exe'

# -- errors in words ---------------------------------------------------------------------------
# A step that fails throws one of these. What = what failed, in a sentence a person can read;
# Advice = what to do about it; Detail = the raw output, for the log only.
# A What left empty means "the step's own name": the caller that catches it words the headline
# ("<step> did not finish.") and the raw output goes under Details, never into the headline.
function New-SetupError {
  param([string]$What = '', [string]$Advice = '', [string]$Detail = '')
  $e = New-Object System.Exception $(if ($What) { $What } else { 'setup step failed' })
  $e.Data['setup'] = $true
  $e.Data['generic'] = (-not $What)
  $e.Data['advice'] = $Advice
  $e.Data['detail'] = $Detail
  return $e
}

# Known failures, from what the tools print, to a headline and what to do. Checked in order; the
# first match wins. Output is matched as text because the codes are the one part of a WSL or
# Windows message that is the same in every language.
function Get-KnownFailure([string]$Text) {
  if ($Text -match '0x80370102|HCS_E_HYPERV_NOT_INSTALLED|enable the Virtual Machine Platform|virtualization') { return @{ What = (W 'pc.virt.what'); Advice = (W 'pc.virt.do') } }
  if ($Text -match '0x8007019e|0x8000000d|WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED') { return @{ What = (W 'k.restart.what'); Advice = (W 'k.restart.do') } }
  if ($Text -match '0x80070070|No space left on device|ERROR_DISK_FULL') { return @{ What = (W 'k.disk.what'); Advice = (W 'k.disk.do') } }
  if ($Text -match 'Temporary failure resolving|Could not resolve|Name or service not known|The remote name could not be resolved|Unable to connect|timed out|0x80072ee7|0x80072efd') { return @{ What = (W 'k.net.what'); Advice = (W 'k.net.do') } }
  if ($Text -match '\b1618\b|ERROR_INSTALL_ALREADY_RUNNING|Another installation is already in progress') { return @{ What = (W 'k.busy.what'); Advice = (W 'k.busy.do') } }
  return $null
}
function Get-Advice([string]$Text, [string]$Fallback = '') {
  $k = Get-KnownFailure $Text
  if ($k) { return $k.Advice }
  if ($Fallback) { return $Fallback }
  return (W 'fail.default.do')
}

# Whether an object read from JSON has a property. Not `.PSObject.Properties.Name -contains`:
# under strict mode that throws on an object with no properties at all, which is what
# `tailscale serve status --json` prints when nothing is being served.
function Test-Prop($Object, [string]$Name) { return [bool]($null -ne $Object -and $null -ne $Object.PSObject.Properties[$Name]) }

# -- state -------------------------------------------------------------------------------------
# What the installer has to remember between runs and across the restart, and nothing about
# which steps are done (the machine says that). It lives in the person's own folder, which a
# program running as them can write; the elevated installer therefore takes nothing from it
# that it has not checked, and a user name that would not be valid is derived again.
function Get-DefaultState {
  return @{ Schema = 1; LinuxUser = ''; Phone = ''; ServeHost = ''; ServePort = 0; ResumePending = $false; Awake = ''; AwakeOldMin = -1; UpdatedAt = '' }
}
function Test-LinuxUserName([string]$Name) { return [bool]($Name -cmatch '^[a-z_][a-z0-9_-]{0,31}$') }
function Test-DnsName([string]$Name) { return [bool]($Name -cmatch '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$') }
function ConvertTo-SafeState($raw) {
  $s = Get-DefaultState
  if ($null -eq $raw) { return $s }
  $get = { param($n) if (Test-Prop $raw $n) { $raw.$n } else { $null } }
  $u = & $get 'LinuxUser'; if ($u -is [string] -and (Test-LinuxUserName $u)) { $s.LinuxUser = $u }
  $p = & $get 'Phone'; if ($p -eq 'yes' -or $p -eq 'not-now') { $s.Phone = $p }
  $h = & $get 'ServeHost'; if ($h -is [string] -and (Test-DnsName $h)) { $s.ServeHost = $h }
  $sp = & $get 'ServePort'; if ($sp -eq 443 -or $sp -eq 8443) { $s.ServePort = [int]$sp }
  $r = & $get 'ResumePending'; if ($r -eq $true) { $s.ResumePending = $true }
  $a = & $get 'Awake'; if ($a -eq 'yes' -or $a -eq 'no') { $s.Awake = $a }
  # Minutes of AC standby timeout found before ghostfleet set it to never; -1 when it changed none.
  # Read by the uninstaller, which is elevated, from a file the person can write: a number in a
  # sane range or nothing, so a hand-edited file can at worst set an ordinary timeout.
  $o = & $get 'AwakeOldMin'; if (($o -is [int] -or $o -is [long]) -and $o -ge 0 -and $o -le 100000) { $s.AwakeOldMin = [int]$o }
  return $s
}
function Read-SetupState($Ctx) {
  $t = & $Ctx.Sys.ReadText $Ctx.StatePath
  if (-not $t) { return Get-DefaultState }
  try { return ConvertTo-SafeState ($t | ConvertFrom-Json) } catch { return Get-DefaultState }
}
function Save-SetupState($Ctx) {
  $Ctx.State.UpdatedAt = (& $Ctx.Sys.Now).ToString('s')
  & $Ctx.Sys.WriteText $Ctx.StatePath ((New-Object PSObject -Property $Ctx.State) | ConvertTo-Json -Depth 4)
}

# -- the Linux user name -----------------------------------------------------------------------
# From the Windows account name, so the prompt reads as theirs: lower case, accents dropped
# (Jose with an accent -> jose), anything Linux does not allow in a name taken out, never a name Ubuntu
# already uses for itself. Nothing left (a name in another script) gives 'ghost'.
$script:Reserved = @('root','daemon','bin','sys','sync','games','man','lp','mail','news','uucp','proxy','www-data',
  'backup','list','irc','gnats','nobody','messagebus','syslog','uuidd','landscape','polkitd','dhcpcd','tcpdump',
  'admin','adm','sudo','users','staff','ubuntu','tss','lxd','docker','systemd-network','systemd-resolve','systemd-timesync')
function Get-LinuxUserName([string]$WindowsName) {
  $n = ''
  if ($WindowsName) {
    $d = $WindowsName.Normalize([Text.NormalizationForm]::FormD)
    $sb = New-Object Text.StringBuilder
    foreach ($ch in $d.ToCharArray()) {
      if ([Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch) -ne [Globalization.UnicodeCategory]::NonSpacingMark) { [void]$sb.Append($ch) }
    }
    $n = ($sb.ToString().ToLowerInvariant() -replace '[^a-z0-9_-]', '')
  }
  $n = $n.TrimStart('-')
  if ($n -and $n[0] -match '[0-9]') { $n = 'u' + $n }
  if (-not $n) { $n = 'ghost' }
  if ($n.Length -gt 32) { $n = $n.Substring(0, 32) }
  if ($script:Reserved -contains $n -or $n.StartsWith('systemd-')) { $n = ($n + '1') }
  if ($n.Length -gt 32) { $n = $n.Substring(0, 32) }
  return $n
}

# -- pins and downloads ------------------------------------------------------------------------
function Read-Pins([string]$Text) {
  $j = $Text | ConvertFrom-Json
  $all = @{}
  foreach ($p in @($j.pins) + @($j.build)) { $all[$p.name] = $p }
  return $all
}
# What is wrong with a pins file, as sentences; empty when nothing is.
function Test-PinShape($PinsText) {
  $bad = New-Object Collections.ArrayList
  try { $j = $PinsText | ConvertFrom-Json } catch { [void]$bad.Add("pins.json does not parse: $($_.Exception.Message)"); return ,$bad }
  foreach ($p in @($j.pins) + @($j.build)) {
    $n = $p.name
    if ($p.sha256 -notmatch '^[0-9a-f]{64}$') { [void]$bad.Add("${n}: sha256 is not 64 lower-case hex digits") }
    if (-not ($p.size -is [int] -or $p.size -is [long]) -or $p.size -le 0) { [void]$bad.Add("${n}: size is not a positive number") }
    if (-not $p.version) { [void]$bad.Add("${n}: no version") }
    if (-not $p.file -or $p.file -match '[\\/]') { [void]$bad.Add("${n}: file must be a bare file name") }
    if (-not $p.from) { [void]$bad.Add("${n}: no 'from' saying whose checksum the hash is") }
    if (@($p.urls).Count -lt 1) { [void]$bad.Add("${n}: no urls") }
    foreach ($u in @($p.urls)) {
      if ($u -notmatch '^https://') { [void]$bad.Add("${n}: $u is not https") }
      if ($u.IndexOf($p.version) -lt 0) { [void]$bad.Add("${n}: $u does not name version $($p.version)") }
    }
  }
  return ,$bad
}

# The one way this installer downloads anything. A file is used only once its SHA-256 is the
# pinned one; a file that does not match is deleted, and the next URL is tried. It downloads to
# <file>.part and resumes from it, so a connection that drops 300 MB into the Ubuntu image costs
# the rest and not the 300 MB again; and it is renamed to its own name only once it matches, so
# a file under its own name is always a good one.
function Get-PinnedFile {
  param($Ctx, [string]$Name)
  $pin = $Ctx.Pins[$Name]
  if (-not $pin) { throw (New-SetupError (W 'e.nopin') '' "There is no pinned download called '$Name'.") }
  $final = Join-WinPath $Ctx.CacheDir $pin.file
  $part = "$final.part"
  & $Ctx.Sys.EnsureDir $Ctx.CacheDir
  if (& $Ctx.Sys.FileExists $final) {
    if ((& $Ctx.Sys.Hash $final) -eq $pin.sha256) { Write-SetupLog $Ctx "pin ${Name}: cached copy matches"; return $final }
    Write-SetupLog $Ctx "pin ${Name}: cached copy does not match its pin, deleting it"
    & $Ctx.Sys.Remove $final
  }
  $why = New-Object Collections.ArrayList
  $title = W "dl.$Name"
  if ($title -eq "dl.$Name") { $title = $pin.title }
  foreach ($url in @($pin.urls)) {
    $mb = [math]::Round($pin.size / 1MB)
    $tmpl = W 'd.download'
    $emit = $Ctx.Emit
    # A closure, so it carries its own copies of what it uses and calls nothing of this module:
    # the downloader that runs it may be another module's (the tests' fake machine is).
    $onProgress = {
      param($done, $total)
      if ($emit -and $total -gt 0) { & $emit @{ t = 'detail'; text = ($tmpl -f $title, [math]::Floor($done / 1MB), $mb) } }
    }.GetNewClosure()
    try {
      Write-SetupLog $Ctx "pin ${Name}: downloading $url"
      $how = & $Ctx.Sys.Download $url $part ([long]$pin.size) $onProgress
      if ($how) { Write-SetupLog $Ctx "pin ${Name}: $how" }
    } catch {
      [void]$why.Add("$url : $($_.Exception.Message)")
      Write-SetupLog $Ctx "pin ${Name}: $url failed: $($_.Exception.Message)"
      continue
    }
    $h = & $Ctx.Sys.Hash $part
    if ($h -eq $pin.sha256) {
      & $Ctx.Sys.Move $part $final
      Write-SetupLog $Ctx "pin ${Name}: $($pin.file) matches $($pin.sha256)"
      return $final
    }
    [void]$why.Add("$url : got SHA-256 $h, pinned $($pin.sha256)")
    Write-SetupLog $Ctx "pin ${Name}: $url gave $h, not the pinned $($pin.sha256); deleted"
    & $Ctx.Sys.Remove $part
  }
  $mismatch = (@($why) -join "`n") -match 'got SHA-256'
  if ($mismatch) {
    throw (New-SetupError (W 'e.dlbad.what' $title) (W 'e.dlbad.do') (@($why) -join "`n"))
  }
  throw (New-SetupError (W 'e.dlfail.what' $title) (Get-Advice (@($why) -join "`n") (W 'e.dlfail.do')) (@($why) -join "`n"))
}
function Remove-PinnedFile($Ctx, [string]$Name) {
  $pin = $Ctx.Pins[$Name]
  if ($pin) { & $Ctx.Sys.Remove (Join-WinPath $Ctx.CacheDir $pin.file) }
}

# -- log and events ----------------------------------------------------------------------------
function Write-SetupLog($Ctx, [string]$Line) {
  & $Ctx.Sys.Log (('{0} {1}' -f (& $Ctx.Sys.Now).ToString('yyyy-MM-dd HH:mm:ss'), $Line))
}
function Send-SetupEvent($Ctx, [hashtable]$Event) {
  if ($Ctx.Emit) { & $Ctx.Emit $Event }
}

# Every path the engine builds is a Windows path, joined with a backslash whatever runs it.
# Not Join-Path: that resolves the drive first, and refuses C:\ wherever there is no C:, which
# is where the tests run when they run off Windows.
function Join-WinPath([string]$A, [string]$B) { return $A.TrimEnd('\', '/') + '\' + $B.TrimStart('\', '/') }

# -- WSL from Windows --------------------------------------------------------------------------
# A Windows path as the installer's Ubuntu sees it, where WSL mounts the drives.
function ConvertTo-WslPath([string]$WinPath) {
  if ($WinPath -notmatch '^([A-Za-z]):\\(.*)$') { throw (New-SetupError '' '' "Not a drive path: $WinPath") }
  return '/mnt/' + $Matches[1].ToLowerInvariant() + '/' + ($Matches[2] -replace '\\', '/')
}
function Invoke-Wsl {
  param($Ctx, [string[]]$Arguments, [int]$TimeoutSec = 600)
  return & $Ctx.Sys.Wsl $Arguments $TimeoutSec
}
# A command inside the distro, as root or as the person's user, with -e so no shell reads it.
function Invoke-InDistro {
  param($Ctx, [string]$User, [string[]]$Command, [int]$TimeoutSec = 600)
  return Invoke-Wsl $Ctx (@('-d', $script:Distro, '-u', $User, '-e') + $Command) $TimeoutSec
}
function Invoke-RootScript($Ctx, [string[]]$Arguments, [int]$TimeoutSec = 600) {
  return Invoke-InDistro $Ctx 'root' (@('bash', (ConvertTo-WslPath (Join-WinPath $Ctx.LinuxDir 'gf-root.sh'))) + $Arguments) $TimeoutSec
}
function Invoke-UserScript($Ctx, [string[]]$Arguments, [int]$TimeoutSec = 600) {
  return Invoke-InDistro $Ctx $Ctx.State.LinuxUser (@('bash', (ConvertTo-WslPath (Join-WinPath $Ctx.LinuxDir 'gf-user.sh'))) + $Arguments) $TimeoutSec
}
function Test-Check($r) { if ($r.Code -eq 0) { return 'done' } return 'todo' }
# Runs a script command, and turns a failure into a sentence. What = what was being done.
function Assert-Ran($r, [string]$What, [string]$AdviceFallback = '') {
  if ($r.Code -eq 0) { return }
  $text = ($r.Out + "`
" + $r.Err).Trim()
  $last = @($text -split "`
" | Where-Object { $_.Trim() })
  $tail = ''
  if ($last.Count) { $tail = $last[-1].Trim() }
  # What was being done, and the last line it said, are for the log and the Details fold. The
  # headline is a known failure in plain words, or the step's own name (see New-SetupError).
  $detail = ("{0} failed{1}" -f $What, $(if ($tail) { ": $tail" } else { '.' })) + "`
" + $text
  $k = Get-KnownFailure $text
  if ($k) { throw (New-SetupError $k.What $k.Advice $detail) }
  throw (New-SetupError '' (Get-Advice $text $AdviceFallback) $detail)
}
function Get-WslVersion($Ctx) {
  $r = Invoke-Wsl $Ctx @('--version') 60
  if ($r.Code -ne 0) { return $null }
  $first = @($r.Out -split "`n" | Where-Object { $_.Trim() })
  if (-not $first.Count) { return $null }
  if ($first[0] -match '(\d+\.\d+\.\d+(\.\d+)?)') { return [version]$Matches[1] }
  return $null
}
function Get-WslDistros($Ctx) {
  $r = Invoke-Wsl $Ctx @('-l', '-q') 60
  if ($r.Code -ne 0) { return @() }
  return @($r.Out -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}

# -- Tailscale on Windows ----------------------------------------------------------------------
function Get-TailscaleInfo($Ctx) {
  $info = @{ Installed = $false; SignedIn = $false; State = ''; DnsName = ''; Tailnet = ''; AuthUrl = '' }
  if (-not (& $Ctx.Sys.FileExists $script:TailscaleExe)) { return $info }
  $info.Installed = $true
  $r = & $Ctx.Sys.Exec $script:TailscaleExe @('status', '--json') 30
  if ($r.Code -ne 0 -and -not $r.Out) { return $info }
  try { $j = $r.Out | ConvertFrom-Json } catch { return $info }
  if (Test-Prop $j 'BackendState') { $info.State = [string]$j.BackendState }
  $info.SignedIn = ($info.State -eq 'Running')
  if (Test-Prop $j 'AuthURL') { $info.AuthUrl = [string]$j.AuthURL }
  if ((Test-Prop $j 'Self') -and $j.Self -and (Test-Prop $j.Self 'DNSName')) {
    $info.DnsName = ([string]$j.Self.DNSName).TrimEnd('.').ToLowerInvariant()
  }
  if ((Test-Prop $j 'CurrentTailnet') -and $j.CurrentTailnet) { $info.Tailnet = [string]$j.CurrentTailnet.Name }
  return $info
}
# Which HTTPS port of this PC's tailnet name proxies to ghostfleet, from `tailscale serve status
# --json`: 443 or 8443 when one does, 0 when none, and -1 for 443 when it is taken by a mapping
# that is not ours (somebody's own Tailscale Serve, which this must not replace).
function Get-ServeMapping($Ctx, [string]$Dns) {
  $res = @{ Ours = 0; Taken443 = $false; Taken8443 = $false; Funnel = $false }
  $r = & $Ctx.Sys.Exec $script:TailscaleExe @('serve', 'status', '--json') 30
  if ($r.Code -ne 0 -or -not $r.Out.Trim()) { return $res }
  try { $j = $r.Out | ConvertFrom-Json } catch { return $res }
  if ((Test-Prop $j 'AllowFunnel') -and $j.AllowFunnel) {
    foreach ($p in $j.AllowFunnel.PSObject.Properties) { if ($p.Value -eq $true) { $res.Funnel = $true } }
  }
  if (-not (Test-Prop $j 'Web') -or -not $j.Web) { return $res }
  foreach ($site in $j.Web.PSObject.Properties) {
    if ($site.Name -notmatch ':(\d+)$') { continue }
    $port = [int]$Matches[1]
    $h = $null
    if ((Test-Prop $site.Value 'Handlers') -and $site.Value.Handlers -and (Test-Prop $site.Value.Handlers '/')) { $h = $site.Value.Handlers.'/' }
    if (-not $h) { continue }
    $proxy = ''
    if (Test-Prop $h 'Proxy') { $proxy = [string]$h.Proxy }
    $mine = $proxy -match ('^http://(127\.0\.0\.1|localhost):' + $script:Port + '/?$')
    if ($mine -and ($port -eq 443 -or $port -eq 8443) -and $res.Ours -eq 0) { $res.Ours = $port }
    elseif (-not $mine -and $port -eq 443) { $res.Taken443 = $true }
    elseif (-not $mine -and $port -eq 8443) { $res.Taken8443 = $true }
  }
  return $res
}
function Get-PhoneOrigin([string]$Dns, [int]$Port) {
  if ($Port -eq 443) { return "https://$Dns" }
  return "https://${Dns}:$Port"
}
# A program started in the background whose output names a page to open: Tailscale's sign-in,
# and its "turn on HTTPS" page. Waits until Done says yes, opening the page once it is named and
# telling the screen, so the person sees what to do and can open it again.
function Wait-ForBrowserStep {
  param($Ctx, [string[]]$Arguments, [scriptblock]$Done, [string]$Asking, [int]$TimeoutSec = 1200)
  $bg = & $Ctx.Sys.StartBackground $script:TailscaleExe $Arguments
  $opened = ''
  $t0 = & $Ctx.Sys.Now
  try {
    while ($true) {
      if (& $Done) { return $true }
      $out = & $Ctx.Sys.ReadBackground $bg
      $m = [regex]::Match($out, 'https://login\.tailscale\.com/\S+')
      if ($m.Success -and $m.Value -ne $opened) {
        $opened = $m.Value.TrimEnd('.', ',', ')')
        Write-SetupLog $Ctx "opening $opened"
        & $Ctx.Sys.OpenUrl $opened
        Send-SetupEvent $Ctx @{ t = 'wait'; text = $Asking; url = $opened }
      }
      if (((& $Ctx.Sys.Now) - $t0).TotalSeconds -gt $TimeoutSec) { return $false }
      if ((& $Ctx.Sys.BackgroundExited $bg) -and -not $opened -and -not (& $Done)) {
        $code = & $Ctx.Sys.BackgroundExitCode $bg
        if ($code -ne 0) {
          $o = & $Ctx.Sys.ReadBackground $bg
          throw (New-SetupError (W 'e.ts.stopped') (Get-Advice $o) (('tailscale {0} stopped with code {1}: {2}' -f ($Arguments -join ' '), $code, ($o.Trim() -split "`n")[-1]) + "`n" + $o))
        }
      }
      & $Ctx.Sys.Sleep 2
    }
  } finally { & $Ctx.Sys.StopBackground $bg }
}

# -- the steps ---------------------------------------------------------------------------------
# BeforeRestart: the step can run while an earlier one is waiting for a restart. The WSL MSI
# installs fine while Windows' Linux support is still pending, so a fresh PC restarts once for
# both and not once each.
function New-Step([string]$Id, [string]$Phase, [string]$Title, [scriptblock]$Test, [scriptblock]$Apply, [switch]$BeforeRestart) {
  return New-Object PSObject -Property @{ Id = $Id; Phase = $Phase; Title = $Title; Test = $Test; Apply = $Apply; BeforeRestart = [bool]$BeforeRestart }
}
# What can stop the install, in the order a person can fix it, each as plain words: @{ Id; What;
# Advice }. The first screen asks for these before anything is downloaded (Get-PcCheck), and the
# first step asks again (a restart is a good time for the disk to have filled).
function Get-PcProblems($pc) {
  $out = New-Object Collections.ArrayList
  if ($pc.Arch -ne 'AMD64') { [void]$out.Add(@{ Id = 'arch'; What = (W 'pc.arch.what' $pc.Arch); Advice = (W 'pc.arch.do') }) }
  if ($pc.Build -lt $script:MinBuild) { [void]$out.Add(@{ Id = 'build'; What = (W 'pc.build.what'); Advice = (W 'pc.build.do') }) }
  if (-not $pc.IsAdmin) { [void]$out.Add(@{ Id = 'admin'; What = (W 'pc.admin.what'); Advice = (W 'pc.admin.do') }) }
  elseif (-not $pc.SameUser) { [void]$out.Add(@{ Id = 'user'; What = (W 'pc.user.what' $pc.ElevatedAs $pc.SignedIn); Advice = (W 'pc.user.do') }) }
  # 'off' only when Windows says so and no hypervisor is running (a PC where WSL already works
  # has one); a PC that cannot say is let through, and the step that needs it says so if it fails.
  if ($pc.ContainsKey('Virtualization') -and $pc.Virtualization -eq 'off') { [void]$out.Add(@{ Id = 'virt'; What = (W 'pc.virt.what'); Advice = (W 'pc.virt.do') }) }
  if ($pc.FreeBytes -lt $script:MinFreeBytes) { [void]$out.Add(@{ Id = 'space'; What = (W 'pc.space.what' ([math]::Floor($pc.FreeBytes / 1GB))); Advice = (W 'pc.space.do') }) }
  return @($out)
}
function Get-PcCheck($Ctx) { return @(Get-PcProblems (& $Ctx.Sys.PcInfo)) }
function Get-SetupSteps {
  return @(
    (New-Step 'check-pc' 'core' (W 'st.check-pc') {
      param($Ctx)
      $p = @(Get-PcProblems (& $Ctx.Sys.PcInfo))
      if ($p.Count) { throw (New-SetupError $p[0].What $p[0].Advice) }
      return 'done'
    } { param($Ctx) return 'done' }),

    (New-Step 'features' 'core' (W 'st.features') {
      param($Ctx)
      $states = @($script:Features | ForEach-Object { & $Ctx.Sys.FeatureState $_ })
      if (@($states | Where-Object { $_ -ne 'Enabled' }).Count -eq 0) { return 'done' }
      if (@($states | Where-Object { $_ -ne 'Enabled' -and $_ -ne 'EnablePending' }).Count -eq 0) { return 'reboot' }
      return 'todo'
    } {
      param($Ctx)
      foreach ($f in $script:Features) {
        $st = & $Ctx.Sys.FeatureState $f
        if ($st -eq 'Enabled' -or $st -eq 'EnablePending') { continue }
        $r = & $Ctx.Sys.Exec 'dism.exe' @('/online', '/enable-feature', "/featurename:$f", '/all', '/norestart', '/quiet') 1800
        if ($r.Code -ne 0 -and $r.Code -ne 3010) { Assert-Ran $r "Turning on the Windows feature $f" }
      }
      return 'done'
    }),

    (New-Step 'wsl' 'core' (W 'st.wsl') {
      param($Ctx)
      $v = Get-WslVersion $Ctx
      if ($v -and $v -ge $script:MinWsl) { return 'done' }
      return 'todo'
    } {
      param($Ctx)
      $msi = Get-PinnedFile $Ctx 'wsl'
      $r = & $Ctx.Sys.Exec 'msiexec.exe' @('/i', $msi, '/qn', '/norestart', '/l*v', (Join-WinPath $Ctx.LogDir 'wsl-msi.log')) 1800
      if ($r.Code -eq 3010 -or $r.Code -eq 1641) { Remove-PinnedFile $Ctx 'wsl'; return 'reboot' }
      if ($r.Code -ne 0) { Assert-Ran $r ('Installing WSL {0} (msiexec code {1})' -f $Ctx.Pins['wsl'].version, $r.Code) }
      Remove-PinnedFile $Ctx 'wsl'
      return 'done'
    } -BeforeRestart),

    (New-Step 'ubuntu' 'core' (W 'st.ubuntu') {
      param($Ctx)
      if (@(Get-WslDistros $Ctx) -notcontains $script:Distro) { return 'todo' }
      $r = Invoke-InDistro $Ctx 'root' @('true') 120
      if ($r.Code -eq 0) { return 'done' }
      # Registered, and it does not start. Unregistering would delete whatever is in it, so this
      # never does that on its own: it says so, and stops.
      $text = ($r.Out + "`n" + $r.Err).Trim()
      throw (New-SetupError (W 'e.ubuntu.start.what') (Get-Advice $text (W 'e.ubuntu.start.do')) $text)
    } {
      param($Ctx)
      $img = Get-PinnedFile $Ctx 'ubuntu'
      $dir = Join-WinPath $Ctx.DistroRoot $script:Distro
      & $Ctx.Sys.EnsureDir $dir
      # An import that died halfway leaves its disk behind, unregistered, and the next import into
      # the same folder refuses to overwrite it. Nothing can be using it (the distro is not
      # registered), so it is moved aside, not deleted.
      $vhd = Join-WinPath $dir 'ext4.vhdx'
      if (& $Ctx.Sys.FileExists $vhd) {
        $aside = '{0}.unregistered-{1}' -f $vhd, (& $Ctx.Sys.Now).ToString('yyyyMMddHHmmss')
        Write-SetupLog $Ctx "an unregistered $vhd from an earlier attempt: moved to $aside"
        & $Ctx.Sys.Move $vhd $aside
      }
      Send-SetupEvent $Ctx @{ t = 'detail'; text = (W 'd.ubuntu') }
      $r = Invoke-Wsl $Ctx @('--import', $script:Distro, $dir, $img, '--version', '2') 1800
      Assert-Ran $r 'Adding Ubuntu to WSL'
      Remove-PinnedFile $Ctx 'ubuntu'
      return 'done'
    }),

    (New-Step 'linux-user' 'core' (W 'st.linux-user') {
      param($Ctx)
      if (-not $Ctx.State.LinuxUser) { return 'todo' }
      foreach ($c in @(@('oobe'), @('binfmt'), @('user', $Ctx.State.LinuxUser), @('wslconf', $Ctx.State.LinuxUser))) {
        if ((Test-Check (Invoke-RootScript $Ctx (@('check') + $c) 120)) -ne 'done') { return 'todo' }
      }
      return 'done'
    } {
      param($Ctx)
      if (-not $Ctx.State.LinuxUser) { $Ctx.State.LinuxUser = Get-LinuxUserName (& $Ctx.Sys.PcInfo).SignedIn; Save-SetupState $Ctx }
      Assert-Ran (Invoke-RootScript $Ctx @('oobe') 120) 'Turning off Ubuntu''s first-launch prompt'
      Assert-Ran (Invoke-RootScript $Ctx @('binfmt') 120) 'Keeping Windows programs reachable from Linux'
      # A name that is a system account or a group there already: the next of name1, name2 ...
      for ($i = 0; $i -lt 5; $i++) {
        $r = Invoke-RootScript $Ctx @('user', $Ctx.State.LinuxUser) 300
        if ($r.Code -ne 3) { break }
        $base = $Ctx.State.LinuxUser -replace '\d+$', ''
        if ($base.Length -gt 30) { $base = $base.Substring(0, 30) }
        $Ctx.State.LinuxUser = '{0}{1}' -f $base, ($i + 1)
        Save-SetupState $Ctx
      }
      Assert-Ran $r ('Making the Linux account {0}' -f $Ctx.State.LinuxUser)
      Assert-Ran (Invoke-RootScript $Ctx @('wslconf', $Ctx.State.LinuxUser) 120) 'Writing /etc/wsl.conf'
      return 'done'
    }),

    (New-Step 'default-user' 'core' (W 'st.default-user') {
      param($Ctx)
      if (-not $Ctx.State.LinuxUser) { return 'todo' }
      # No -u: this asks WSL who it opens the distro as, which is what a terminal gets.
      $r = Invoke-Wsl $Ctx @('-d', $script:Distro, '-e', 'id', '-un') 120
      if ($r.Code -eq 0 -and $r.Out.Trim() -eq $Ctx.State.LinuxUser) { return 'done' }
      return 'todo'
    } {
      param($Ctx)
      # docs/windows.md: on a distro that came up as root, --set-default-user took where
      # /etc/wsl.conf alone did not. Both are set (the linux-user step wrote wsl.conf), and the
      # Test that follows asks WSL itself, so a WSL that has neither working says so.
      $r = Invoke-Wsl $Ctx @('--manage', $script:Distro, '--set-default-user', $Ctx.State.LinuxUser) 120
      if ($r.Code -ne 0) { Write-SetupLog $Ctx "wsl --manage --set-default-user: code $($r.Code), relying on /etc/wsl.conf" }
      [void](Invoke-Wsl $Ctx @('--terminate', $script:Distro) 120)
      return 'done'
    }),

    (New-Step 'packages' 'core' (W 'st.packages') {
      param($Ctx) return Test-Check (Invoke-RootScript $Ctx @('check', 'packages') 120)
    } {
      param($Ctx)
      Send-SetupEvent $Ctx @{ t = 'detail'; text = (W 'd.packages') }
      Assert-Ran (Invoke-RootScript $Ctx @('packages') 2400) 'Installing the Linux tools'
      return 'done'
    }),

    (New-Step 'node' 'core' (W 'st.node') {
      param($Ctx) return Test-Check (Invoke-RootScript $Ctx @('check', 'node', '-', '-', $Ctx.Pins['node'].version) 120)
    } {
      param($Ctx)
      $f = Get-PinnedFile $Ctx 'node'
      Assert-Ran (Invoke-RootScript $Ctx @('node', (ConvertTo-WslPath $f), $Ctx.Pins['node'].sha256, $Ctx.Pins['node'].version) 900) 'Installing Node.js'
      Remove-PinnedFile $Ctx 'node'
      return 'done'
    }),

    (New-Step 'claude' 'core' (W 'st.claude') {
      param($Ctx) return Test-Check (Invoke-UserScript $Ctx @('check', 'claude') 120)
    } {
      param($Ctx)
      $f = Get-PinnedFile $Ctx 'claude'
      Assert-Ran (Invoke-UserScript $Ctx @('claude', (ConvertTo-WslPath $f), $Ctx.Pins['claude'].sha256, $Ctx.Pins['claude'].version) 900) 'Installing Claude Code'
      Remove-PinnedFile $Ctx 'claude'
      return 'done'
    }),

    (New-Step 'ghostfleet' 'core' (W 'st.ghostfleet') {
      param($Ctx) return Test-Check (Invoke-UserScript $Ctx @('check', 'ghostfleet', '-', $Ctx.Build.commit) 120)
    } {
      param($Ctx)
      Assert-Ran (Invoke-UserScript $Ctx @('ghostfleet', (ConvertTo-WslPath $Ctx.PackagePath), $Ctx.Build.commit) 1800) 'Installing ghostfleet'
      return 'done'
    }),

    (New-Step 'serve-config' 'core' (W 'st.serve-config') {
      param($Ctx) return Test-Check (Invoke-UserScript $Ctx @('check', 'serve-local') 120)
    } {
      param($Ctx)
      Assert-Ran (Invoke-UserScript $Ctx @('serve-local') 120) 'Configuring fleet-serve'
      return 'done'
    }),

    (New-Step 'keepalive' 'core' (W 'st.keepalive') {
      param($Ctx) return Test-Check (Invoke-RootScript $Ctx @('check', 'keepalive', (ConvertTo-WslPath (Join-WinPath $Ctx.LinuxDir 'keepalive'))) 120)
    } {
      param($Ctx)
      Assert-Ran (Invoke-RootScript $Ctx @('keepalive', (ConvertTo-WslPath (Join-WinPath $Ctx.LinuxDir 'keepalive'))) 120) 'Installing the keepalive'
      return 'done'
    }),

    (New-Step 'autostart' 'core' (W 'st.autostart') {
      param($Ctx)
      $want = Get-ServeTaskSpec $Ctx
      $have = & $Ctx.Sys.GetTask $script:ServeTask
      if ($have -and $have.Execute -eq $want.Execute -and $have.Arguments -eq $want.Arguments -and $have.RunLevel -eq 'Limited') { return 'done' }
      return 'todo'
    } {
      param($Ctx)
      & $Ctx.Sys.RegisterTask (Get-ServeTaskSpec $Ctx)
      return 'done'
    }),

    (New-Step 'start' 'core' (W 'st.start') {
      param($Ctx)
      if ((& $Ctx.Sys.TaskRunning $script:ServeTask) -and (& $Ctx.Sys.HttpOk "http://127.0.0.1:$($script:Port)/healthz")) { return 'done' }
      return 'todo'
    } {
      param($Ctx)
      # Everything this installer started inside the distro was started by an administrator's
      # wsl.exe. Stopping the distro first means the fleet starts clean, from the task, as the
      # person, with that task's link to Windows (keepalive explains why that link matters).
      [void](Invoke-Wsl $Ctx @('--terminate', $script:Distro) 120)
      & $Ctx.Sys.StartTask $script:ServeTask
      if (Wait-Http $Ctx "http://127.0.0.1:$($script:Port)/healthz" 120) { return 'done' }
      $inside = Invoke-InDistro $Ctx $Ctx.State.LinuxUser @('curl', '-fsS', '--max-time', '5', "http://127.0.0.1:$($script:Port)/healthz") 60
      $log = Invoke-InDistro $Ctx $Ctx.State.LinuxUser @('tail', '-n', '40', ".local/state/ghostfleet-windows/fleet-serve.log") 60
      if ($inside.Code -eq 0) {
        throw (New-SetupError (W 'e.start.unreach.what') (W 'e.start.unreach.do') ("ghostfleet answers inside Ubuntu, but Windows cannot reach it at localhost:$($script:Port).`n" + $log.Out))
      }
      throw (New-SetupError (W 'e.start.what') (W 'fail.default.do') ($log.Out + "`n" + $log.Err))
    }),

    (New-Step 'tailscale-install' 'phone' (W 'st.tailscale-install') {
      param($Ctx) if ((Get-TailscaleInfo $Ctx).Installed) { return 'done' } return 'todo'
    } {
      param($Ctx)
      $msi = Get-PinnedFile $Ctx 'tailscale'
      $r = & $Ctx.Sys.Exec 'msiexec.exe' @('/i', $msi, '/qn', '/norestart', '/l*v', (Join-WinPath $Ctx.LogDir 'tailscale-msi.log')) 1800
      if ($r.Code -ne 0 -and $r.Code -ne 3010 -and $r.Code -ne 1641) { Assert-Ran $r ('Installing Tailscale (msiexec code {0})' -f $r.Code) }
      Remove-PinnedFile $Ctx 'tailscale'
      # The tray app, started as the person (OpenUrl goes through Explorer, which is not elevated).
      & $Ctx.Sys.OpenUrl 'C:\Program Files\Tailscale\tailscale-ipn.exe'
      return 'done'
    }),

    (New-Step 'tailscale-signin' 'phone' (W 'st.tailscale-signin') {
      param($Ctx) if ((Get-TailscaleInfo $Ctx).SignedIn) { return 'done' } return 'todo'
    } {
      param($Ctx)
      $info = Get-TailscaleInfo $Ctx
      if ($info.State -eq 'Stopped') {
        # Signed in, and switched off. `tailscale up` turns it back on; on a Tailscale whose
        # settings differ from the defaults it refuses, and then the person turns it on.
        $r = & $Ctx.Sys.Exec $script:TailscaleExe @('up') 120
        if ((Get-TailscaleInfo $Ctx).SignedIn) { return 'done' }
        throw (New-SetupError (W 'e.ts.off.what') (W 'e.ts.off.do') ($r.Out + $r.Err))
      }
      Send-SetupEvent $Ctx @{ t = 'wait'; text = (W 'wait.ts.open') }
      $ok = Wait-ForBrowserStep $Ctx @('login') { (Get-TailscaleInfo $Ctx).SignedIn } `
        (W 'wait.ts.signin')
      if (-not $ok) { throw (New-SetupError (W 'e.ts.signin.what') (W 'e.ts.signin.do')) }
      return 'done'
    }),

    (New-Step 'tailscale-serve' 'phone' (W 'st.tailscale-serve') {
      param($Ctx)
      $info = Get-TailscaleInfo $Ctx
      $m = Get-ServeMapping $Ctx $info.DnsName
      if ($m.Funnel) {
        throw (New-SetupError (W 'e.ts.funnel.what') (W 'e.ts.funnel.do'))
      }
      if ($m.Ours) { $Ctx.State.ServePort = $m.Ours; $Ctx.State.ServeHost = $info.DnsName; Save-SetupState $Ctx; return 'done' }
      return 'todo'
    } {
      param($Ctx)
      $info = Get-TailscaleInfo $Ctx
      if (-not (Test-DnsName $info.DnsName)) { throw (New-SetupError (W 'e.ts.dns.what') (W 'e.ts.dns.do') ($info | Out-String)) }
      $m = Get-ServeMapping $Ctx $info.DnsName
      # 443 unless something of the person's own already answers there; then 8443.
      $port = 443
      if ($m.Taken443) { $port = 8443 }
      if ($m.Taken443 -and $m.Taken8443) {
        throw (New-SetupError (W 'e.ts.ports.what') (W 'e.ts.ports.do') 'Tailscale Serve already answers on ports 443 and 8443 for something else.')
      }
      Write-SetupLog $Ctx "tailscale serve: https $port -> http://127.0.0.1:$($script:Port)"
      $ok = Wait-ForBrowserStep $Ctx @('serve', '--bg', "--https=$port", "http://127.0.0.1:$($script:Port)") { (Get-ServeMapping $Ctx $info.DnsName).Ours -ne 0 } `
        (W 'wait.ts.https') 600
      if (-not $ok) { throw (New-SetupError (W 'e.ts.serve.what') (W 'e.ts.serve.do')) }
      return 'done'
    }),

    (New-Step 'phone-config' 'phone' (W 'st.phone-config') {
      param($Ctx)
      if (-not $Ctx.State.ServeHost -or -not $Ctx.State.ServePort) { return 'todo' }
      if ((Test-Check (Invoke-RootScript $Ctx @('check', 'tailscale-shim') 120)) -ne 'done') { return 'todo' }
      return Test-Check (Invoke-UserScript $Ctx @('check', 'serve-phone', $Ctx.State.ServeHost, [string]$Ctx.State.ServePort) 120)
    } {
      param($Ctx)
      if (-not $Ctx.State.ServeHost -or -not $Ctx.State.ServePort) { throw (New-SetupError (W 'e.ts.noserve.what') (W 'fail.default.do')) }
      Assert-Ran (Invoke-RootScript $Ctx @('tailscale-shim') 120) 'Linking Linux to Windows'' Tailscale'
      Assert-Ran (Invoke-UserScript $Ctx @('serve-phone', $Ctx.State.ServeHost, [string]$Ctx.State.ServePort) 120) 'Configuring fleet-serve for Tailscale'
      [void](Invoke-UserScript $Ctx @('restart-serve') 60)
      & $Ctx.Sys.Sleep 3
      if (-not (Wait-Http $Ctx "http://127.0.0.1:$($script:Port)/healthz" 90)) { throw (New-SetupError (W 'e.back.what') (W 'fail.default.do')) }
      return 'done'
    }),

    (New-Step 'phone-reach' 'phone' (W 'st.phone-reach') {
      param($Ctx)
      if (-not $Ctx.State.ServeHost) { return 'todo' }
      if (& $Ctx.Sys.HttpOk ((Get-PhoneOrigin $Ctx.State.ServeHost $Ctx.State.ServePort) + '/healthz')) { return 'done' }
      return 'todo'
    } {
      param($Ctx)
      # The first HTTPS request to a tailnet name makes Tailscale fetch its certificate, which can
      # take up to a minute or two.
      Send-SetupEvent $Ctx @{ t = 'detail'; text = (W 'd.cert') }
      if (Wait-Http $Ctx ((Get-PhoneOrigin $Ctx.State.ServeHost $Ctx.State.ServePort) + '/healthz') 180) { return 'done' }
      throw (New-SetupError (W 'e.reach.what') (W 'e.reach.do') ('No answer from ' + (Get-PhoneOrigin $Ctx.State.ServeHost $Ctx.State.ServePort)))
    })
  )
}
function Wait-Http($Ctx, [string]$Url, [int]$TimeoutSec) {
  $t0 = & $Ctx.Sys.Now
  while ($true) {
    if (& $Ctx.Sys.HttpOk $Url) { return $true }
    if (((& $Ctx.Sys.Now) - $t0).TotalSeconds -ge $TimeoutSec) { return $false }
    & $Ctx.Sys.Sleep 3
  }
}
# The task that keeps ghostfleet up: at this person's sign-in, as them, NOT elevated (Limited),
# with no console window. conhost --headless gives wsl.exe a console nobody sees; started
# straight from a task, wsl.exe would hold a console window open for as long as the PC is on.
function Get-ServeTaskSpec($Ctx) {
  $wsl = & $Ctx.Sys.WslExe
  return @{
    Name = $script:ServeTask; Folder = $script:TaskFolder; RunLevel = 'Limited'
    Execute = (Join-WinPath $Ctx.SystemDir 'conhost.exe')
    Arguments = ('--headless "{0}" -d {1} -u {2} --cd ~ -e /usr/local/lib/ghostfleet-windows/keepalive' -f $wsl, $script:Distro, $Ctx.State.LinuxUser)
  }
}
# The task that brings setup back after the restart: at this person's next sign-in, elevated
# (Highest) so it does not ask for administrator again, and deleted by the run it starts.
function Get-ResumeTaskSpec($Ctx) {
  return @{
    Name = $script:ResumeTask; Folder = $script:TaskFolder; RunLevel = 'Highest'
    Execute = (Join-WinPath $Ctx.SystemDir 'WindowsPowerShell\v1.0\powershell.exe')
    Arguments = ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Resume' -f (Join-WinPath $Ctx.AppDir 'setup\Ui.ps1'))
  }
}

# -- the runner --------------------------------------------------------------------------------
function Get-PhaseSteps([string]$Phase) { return @(Get-SetupSteps | Where-Object { $_.Phase -eq $Phase }) }
function Invoke-SetupPhase {
  param($Ctx, [string]$Phase)
  Write-SetupLog $Ctx "phase ${Phase}: start (ghostfleet $($Ctx.Build.version) $($Ctx.Build.commit))"
  # The first step that is waiting for a restart. Steps marked BeforeRestart still run after it;
  # the first one that is not asks for the restart instead.
  $pending = $null
  foreach ($s in (Get-PhaseSteps $Phase)) {
    if ($pending -and -not $s.BeforeRestart) { return (Request-Reboot $Ctx $pending) }
    try {
      Send-SetupEvent $Ctx @{ t = 'step'; id = $s.Id; state = 'checking' }
      $r = & $s.Test $Ctx
      Write-SetupLog $Ctx "step $($s.Id): test says $r"
      if ($r -eq 'done') { Send-SetupEvent $Ctx @{ t = 'step'; id = $s.Id; state = 'done' }; continue }
      if ($r -eq 'reboot') { if (-not $pending) { $pending = $s }; Send-SetupEvent $Ctx @{ t = 'step'; id = $s.Id; state = 'reboot' }; continue }
      Send-SetupEvent $Ctx @{ t = 'step'; id = $s.Id; state = 'running' }
      $a = & $s.Apply $Ctx
      Write-SetupLog $Ctx "step $($s.Id): apply says $a"
      $r2 = & $s.Test $Ctx
      Write-SetupLog $Ctx "step $($s.Id): test after apply says $r2"
      # A step that ran and is not there yet while a restart is pending, or that said itself that
      # it needs one, is finished by the restart: it is tested again after it.
      if ($r2 -ne 'done' -and ($a -eq 'reboot' -or $r2 -eq 'reboot' -or $pending)) {
        if (-not $pending) { $pending = $s }
        Send-SetupEvent $Ctx @{ t = 'step'; id = $s.Id; state = 'reboot' }
        continue
      }
      if ($r2 -ne 'done') { throw (New-SetupError (W 'fail.step' $s.Title) (W 'fail.default.do') "$($s.Title) did not take: it ran, and what it sets up is still not there.") }
      Send-SetupEvent $Ctx @{ t = 'step'; id = $s.Id; state = 'done' }
    } catch {
      $ex = $_.Exception
      $what = $ex.Message; $advice = (W 'fail.default.do'); $detail = ''
      if ($ex.Data['setup']) {
        if ($ex.Data['advice']) { $advice = [string]$ex.Data['advice'] }
        $detail = [string]$ex.Data['detail']
        if ($ex.Data['generic']) { $what = W 'fail.step' $s.Title }
      } else {
        # Not one of ours: a bug, or a cmdlet that threw. The person gets the step and the plain
        # advice; the message and the rest go under Details and into the log.
        $what = W 'fail.step' $s.Title
        $detail = $ex.Message + "`n" + ($_ | Out-String)
      }
      Write-SetupLog $Ctx "step $($s.Id): FAILED: $what"
      if ($detail) { Write-SetupLog $Ctx ("  " + ($detail.Trim() -replace "`n", "`n  ")) }
      Write-SetupLog $Ctx "  advice: $advice"
      Send-SetupEvent $Ctx @{ t = 'step'; id = $s.Id; state = 'failed' }
      Save-SetupState $Ctx
      return @{ Result = 'failed'; Step = $s.Id; Title = $s.Title; What = $what; Advice = $advice; Detail = $detail.Trim() }
    }
  }
  if ($pending) { return (Request-Reboot $Ctx $pending) }
  Save-SetupState $Ctx
  Write-SetupLog $Ctx "phase ${Phase}: done"
  return @{ Result = 'done' }
}
function Request-Reboot($Ctx, $Step) {
  Write-SetupLog $Ctx "step $($Step.Id): needs a restart; setup comes back at the next sign-in"
  & $Ctx.Sys.RegisterTask (Get-ResumeTaskSpec $Ctx)
  $Ctx.State.ResumePending = $true
  Save-SetupState $Ctx
  Send-SetupEvent $Ctx @{ t = 'step'; id = $Step.Id; state = 'reboot' }
  return @{ Result = 'reboot'; Step = $Step.Id; Title = $Step.Title }
}
# The run the resume task started: the task goes first, so a setup that fails after the restart
# is not opened again at every sign-in; the person runs the installer again instead.
function Complete-Resume($Ctx) {
  & $Ctx.Sys.UnregisterTask $script:ResumeTask
  $Ctx.State.ResumePending = $false
  Save-SetupState $Ctx
}

# -- the way back: a ghostfleet shortcut in Start and on the desktop ---------------------------
# The person who runs this once is not someone who keeps a bookmark, so the way back to ghostfleet
# is where Windows keeps programs: an internet shortcut (.url) named ghostfleet in their Start
# menu and on their desktop, at the address their passkey signs them in at. It is rewritten when
# that address changes (a "Not now" run is localhost, a later "Add your phone" run is the tailnet
# name, where this PC then makes its passkey) and left alone when it has not. Setup runs elevated
# as the same person (check-pc refuses anything else), so these are their own folders. The mark
# line is how the uninstaller knows a ghostfleet.url is setup's to remove.
$script:ShortcutName = 'ghostfleet.url'
$script:ShortcutMark = '; made by ghostfleet setup, removed by its uninstaller'
function Get-ShortcutText($Ctx, [string]$Url) {
  $lines = @('[InternetShortcut]', "URL=$Url")
  $icon = Join-WinPath $Ctx.AppDir 'setup\icon.ico'
  if (& $Ctx.Sys.FileExists $icon) { $lines += @("IconFile=$icon", 'IconIndex=0') }
  $lines += $script:ShortcutMark
  return (($lines -join "`r`n") + "`r`n")
}
# Returns how many it wrote: 0 when both already pointed at $Url.
function Set-Shortcuts($Ctx, [string]$Url) {
  $want = Get-ShortcutText $Ctx $Url
  $n = 0
  foreach ($d in @(& $Ctx.Sys.ShortcutDirs)) {
    if (-not $d) { continue }
    $p = Join-WinPath $d $script:ShortcutName
    if ((& $Ctx.Sys.ReadText $p) -ceq $want) { continue }
    & $Ctx.Sys.WriteText $p $want
    Write-SetupLog $Ctx "shortcut $p -> $Url"
    $n++
  }
  return $n
}
function Remove-Shortcuts($Ctx) {
  $gone = New-Object Collections.ArrayList
  foreach ($d in @(& $Ctx.Sys.ShortcutDirs)) {
    if (-not $d) { continue }
    $p = Join-WinPath $d $script:ShortcutName
    if (-not (& $Ctx.Sys.FileExists $p)) { continue }
    # A ghostfleet.url the person made themselves has no mark, and is theirs.
    if ((& $Ctx.Sys.ReadText $p).Contains($script:ShortcutMark)) { & $Ctx.Sys.Remove $p; [void]$gone.Add($p) }
  }
  return ,$gone
}

# -- the end: one-time codes, and where to use them --------------------------------------------
function Open-Enrolment($Ctx, [string]$Id) {
  $r = Invoke-UserScript $Ctx @('enroll', $Id) 120
  Assert-Ran $r 'Opening a one-time sign-in code'
  $code = ''
  $m = [regex]::Match($r.Out, 'code:\s+([A-Z0-9]{5}-[A-Z0-9]{5})')
  if ($m.Success) { $code = $m.Groups[1].Value }
  return @{ Code = $code; Printed = $r.Out.Trim() }
}
function Test-PcPasskey($Ctx, [string]$RpId) {
  $r = Invoke-UserScript $Ctx @('has-passkey', 'pc', $RpId) 60
  if ($r.Code -gt 1) { Write-SetupLog $Ctx "has-passkey: code $($r.Code) $($r.Err.Trim())" }
  return ($r.Code -eq 0)
}
# A one-time code must not reach the log, which the person sends: the code, with and without its
# dash, and anything after a '#' (a pair link's fragment) are taken out of text before it is logged.
function Hide-Code([string]$Text, [string]$Code) {
  $t = $Text -replace '#\S*', '#...'
  if ($Code) { foreach ($c in @($Code, ($Code -replace '-', ''))) { $t = $t -ireplace [regex]::Escape($c), '...' } }
  return $t
}
# What this PC's own browser is opened at: the address with this PC's code in its fragment, which
# the page reads, takes out of its history and goes straight to the passkey with, as the phone does
# from its QR. The installed ghostfleet's pairLink() builds it (gf-user.sh pair-link). When it
# cannot, the bare address, and the code on the screen is typed: never a reason to fail.
function Get-PairLink($Ctx, [string]$Code, [string]$Url) {
  if (-not $Code) { return $Url }
  $r = Invoke-UserScript $Ctx @('pair-link', $Code, $Url) 60
  $q = $null
  try { $q = $r.Out.Trim() | ConvertFrom-Json } catch {}
  if ($r.Code -eq 0 -and $q -and (Test-Prop $q 'link') -and ([string]$q.link).StartsWith("$Url/#")) { return [string]$q.link }
  Write-SetupLog $Ctx ('no pair link, opening {0} without the code: code {1} {2}' -f $Url, $r.Code, (Hide-Code ($r.Err + ' ' + $r.Out).Trim() $Code))
  return $Url
}
# What the window's "Open ghostfleet" buttons open, asked at the click. The code is good once: after
# this PC has made its passkey, the link would open a new tab (the session is the other tab's) on
# the lock card, offering to pair with a spent code. So the pair link only while there is no
# passkey for that address, and the bare address from then on.
function Get-ReopenUrl($Ctx, [string]$Url, [string]$Link) {
  if (-not $Link -or $Link -eq $Url) { return $Url }
  if (Test-PcPasskey $Ctx ([uri]$Url).Host) { return $Url }
  return $Link
}
# Mode 'local': one code, for this PC's own browser at localhost, which is opened for it.
# Mode 'phone': two, one after the other. fleet-serve holds one open enrolment at a time, so this
# PC goes FIRST: its browser is opened at the tailnet address with a code of its own, to make a
# Windows Hello passkey there, and only once fleet-serve has that passkey (or the person presses
# Skip, or its 15 minutes run out) is the phone's code opened. PC first because the person is at
# the PC, and a PC that signs in can later add a phone from inside ghostfleet. The screen shows
# the PC's code while this waits (the 'pc-code' event). A PC that already has its passkey for
# that address (a rerun after Yes) goes straight to the phone.
function Invoke-Finish {
  param($Ctx, [ValidateSet('phone', 'local')][string]$Mode)
  # The person's answer on the phone screen. Never a reason to stop: the codes are what they came for.
  try { [void](Set-KeepAwake $Ctx) } catch { Write-SetupLog $Ctx "keep awake: $($_.Exception.Message)" }
  if ($Mode -eq 'local') {
    $url = "http://localhost:$($script:Port)"
    [void](Set-Shortcuts $Ctx $url)
    $e = Open-Enrolment $Ctx 'pc'
    Write-SetupLog $Ctx "finish local: enrolment open for 'pc' at $url"
    $link = Get-PairLink $Ctx $e.Code $url
    & $Ctx.Sys.OpenUrl $link
    return @{ Result = 'done'; Mode = 'local'; Url = $url; Code = $e.Code; Printed = $e.Printed; OpenLink = $link; Linked = ($link -ne $url) }
  }
  $url = Get-PhoneOrigin $Ctx.State.ServeHost $Ctx.State.ServePort
  [void](Set-Shortcuts $Ctx $url)
  $pc = @{ Code = ''; Printed = '' }
  $pcState = 'had'
  if (-not (Test-PcPasskey $Ctx $Ctx.State.ServeHost)) {
    # A skip pressed in an earlier run is not an answer to this one.
    & $Ctx.Sys.Remove $Ctx.SkipPcPath
    $pc = Open-Enrolment $Ctx 'pc'
    Write-SetupLog $Ctx "finish phone: enrolment open for 'pc' at $url"
    $link = Get-PairLink $Ctx $pc.Code $url
    & $Ctx.Sys.OpenUrl $link
    Send-SetupEvent $Ctx @{ t = 'pc-code'; url = $url; code = $pc.Code; printed = $pc.Printed; link = $link; linked = ($link -ne $url) }
    $t0 = & $Ctx.Sys.Now
    $pcState = 'expired'
    while ((((& $Ctx.Sys.Now) - $t0).TotalSeconds) -lt $script:EnrolWaitSec) {
      if (Test-PcPasskey $Ctx $Ctx.State.ServeHost) { $pcState = 'made'; break }
      if (& $Ctx.Sys.FileExists $Ctx.SkipPcPath) { $pcState = 'skipped'; break }
      & $Ctx.Sys.Sleep 3
    }
    & $Ctx.Sys.Remove $Ctx.SkipPcPath
    Write-SetupLog $Ctx "finish phone: this PC's passkey: $pcState"
  }
  $e = Open-Enrolment $Ctx 'phone'
  Write-SetupLog $Ctx "finish phone: enrolment open for 'phone' at $url"
  $qr = Get-PairQr $Ctx $e.Code $url
  return @{ Result = 'done'; Mode = 'phone'; Url = $url; Code = $e.Code; Printed = $e.Printed
            PcState = $pcState; PcCode = $pc.Code; PcPrinted = $pc.Printed
            QrLink = $qr.Link; QrQuiet = $qr.Quiet; QrRows = $qr.Rows }
}
# The phone's pairing QR for the phone's code (gf-user.sh pair-qr): @{ Link; Quiet; Rows } to
# draw, or empty ones, and then the screen shows the address and the code alone, as it did
# before there was a QR. Never a reason to fail: the code it carries is on the screen anyway.
# The link must be the address this screen shows. fleet-serve's config is what the QR reads,
# the installer's own state is what the words read, and the two are written by different steps:
# a QR to another address beside the words would be two answers to "where does the phone go".
function Get-PairQr($Ctx, [string]$Code, [string]$Url) {
  $none = @{ Link = ''; Quiet = 0; Rows = @() }
  if (-not $Code) { return $none }
  $r = Invoke-UserScript $Ctx @('pair-qr', $Code) 60
  $q = $null
  try { $q = $r.Out.Trim() | ConvertFrom-Json } catch {}
  if ($r.Code -ne 0 -or -not $q) {
    $why = ($r.Err + ' ' + $r.Out).Trim()
    if ($q -and (Test-Prop $q 'why')) { $why = [string]$q.why }
    Write-SetupLog $Ctx "no QR: code $($r.Code) $(Hide-Code $why $Code)"
    return $none
  }
  $rows = @($q.rows | ForEach-Object { [string]$_ })
  $n = $rows.Count
  # The log is sent by the person, so it gets the address and never the code after the '#'.
  $at = ([string]$q.link) -replace '#.*$', ''
  $square = ($n -ge 21 -and $n -le 77 -and -not @($rows | Where-Object { $_.Length -ne $n -or $_ -notmatch '^[01]+$' }).Count)
  if (-not ([string]$q.link).StartsWith("$Url/#") -or -not $square -or [int]$q.quiet -lt 4) {
    Write-SetupLog $Ctx "no QR: it would open $at ($n rows, quiet $($q.quiet)), and this screen shows $Url"
    return $none
  }
  Write-SetupLog $Ctx "finish phone: a $n-module QR for $Url"
  return @{ Link = [string]$q.link; Quiet = [int]$q.quiet; Rows = $rows }
}
# -- keeping the PC awake while it is plugged in ----------------------------------------------------
# The phone reaches ghostfleet only while the PC is awake, and Windows puts a plugged-in PC to
# sleep after its standby timeout. On yes, the AC timeout becomes "never" and the value found is
# written down FIRST (AwakeOldMin) so the uninstaller can put it back; only the plugged-in timeout
# changes, a laptop on battery still sleeps. Asked again later (add your phone, repair) it changes
# nothing it already changed.
function Set-KeepAwake($Ctx) {
  $now = & $Ctx.Sys.GetAcStandby
  if ($null -eq $now) { Write-SetupLog $Ctx 'keep awake: could not read the standby timeout; left alone'; return 'unknown' }
  if ($Ctx.State.Awake -eq 'yes') {
    if ($Ctx.State.AwakeOldMin -lt 0) { $Ctx.State.AwakeOldMin = [int]$now; Save-SetupState $Ctx }
    if ($now -ne 0) {
      & $Ctx.Sys.SetAcStandby 0
      Write-SetupLog $Ctx "keep awake: plugged-in standby timeout $now min -> never"
    }
    return 'on'
  }
  if ($Ctx.State.Awake -eq 'no') { return (Restore-KeepAwake $Ctx) }
  return 'asked-not'
}
# Puts back what was found, unless the person changed it since: a timeout that is no longer
# "never" is theirs now.
function Restore-KeepAwake($Ctx) {
  if ($Ctx.State.AwakeOldMin -lt 0) { return 'nothing' }
  $now = & $Ctx.Sys.GetAcStandby
  if ($null -ne $now -and $now -eq 0) {
    & $Ctx.Sys.SetAcStandby ([int]$Ctx.State.AwakeOldMin)
    Write-SetupLog $Ctx "keep awake: plugged-in standby timeout back to $($Ctx.State.AwakeOldMin) min"
  } else { Write-SetupLog $Ctx 'keep awake: the timeout is not the one setup set, so it is left as it is' }
  $Ctx.State.AwakeOldMin = -1
  Save-SetupState $Ctx
  return 'restored'
}
# A fresh pairing code without running setup again: what Settings > Connect a phone does with its
# New code button (fleet-serve opens another one-time enrolment). The phone's, with its QR, or
# this PC's own, opened in this PC's browser as setup opened the first.
function Invoke-NewCode($Ctx) {
  if ($Ctx.State.Phone -eq 'yes' -and $Ctx.State.ServeHost -and $Ctx.State.ServePort) {
    $url = Get-PhoneOrigin $Ctx.State.ServeHost $Ctx.State.ServePort
    $e = Open-Enrolment $Ctx 'phone'
    Write-SetupLog $Ctx "new code: enrolment open for 'phone' at $url"
    $qr = Get-PairQr $Ctx $e.Code $url
    return @{ Result = 'done'; Mode = 'phone'; Url = $url; Code = $e.Code; Printed = $e.Printed; QrLink = $qr.Link; QrQuiet = $qr.Quiet; QrRows = $qr.Rows }
  }
  $url = "http://localhost:$($script:Port)"
  $e = Open-Enrolment $Ctx 'pc'
  Write-SetupLog $Ctx "new code: enrolment open for 'pc' at $url"
  $link = Get-PairLink $Ctx $e.Code $url
  & $Ctx.Sys.OpenUrl $link
  return @{ Result = 'done'; Mode = 'local'; Url = $url; Code = $e.Code; Printed = $e.Printed; OpenLink = $link; Linked = ($link -ne $url) }
}

# fleet-serve's enrolment lasts 15 minutes (enroll_ttl 900); the wait ends a little after it.
$script:EnrolWaitSec = 930

function Invoke-Uninstall($Ctx) {
  $notes = New-Object Collections.ArrayList
  # First, and on its own: the way back goes even if something below cannot be taken out.
  try { foreach ($p in (Remove-Shortcuts $Ctx)) { [void]$notes.Add("shortcut $p removed") } } catch { [void]$notes.Add("shortcuts: $($_.Exception.Message)") }
  foreach ($t in @($script:ServeTask, $script:ResumeTask)) {
    try { & $Ctx.Sys.StopTask $t } catch {}
    try { & $Ctx.Sys.UnregisterTask $t; [void]$notes.Add("task $t removed") } catch { [void]$notes.Add("task ${t}: $($_.Exception.Message)") }
  }
  try { & $Ctx.Sys.RemoveTaskFolder } catch {}
  if (@(Get-WslDistros $Ctx) -contains $script:Distro) {
    if (-not $Ctx.State.LinuxUser) {
      $r = Invoke-Wsl $Ctx @('-d', $script:Distro, '-e', 'id', '-un') 120
      $u = $r.Out.Trim()
      if ($r.Code -eq 0 -and $u -ne 'root' -and (Test-LinuxUserName $u)) { $Ctx.State.LinuxUser = $u }
    }
    # The keepalive and its fleet-serve stop with the distro: nothing of ghostfleet's is running
    # while its files are taken out.
    [void](Invoke-Wsl $Ctx @('--terminate', $script:Distro) 120)
    if ($Ctx.State.LinuxUser) {
      $r = Invoke-UserScript $Ctx @('remove') 300
      [void]$notes.Add(("inside Ubuntu as {0}: code {1} {2}" -f $Ctx.State.LinuxUser, $r.Code, ($r.Out + $r.Err).Trim()))
    } else { [void]$notes.Add('no Linux user found; ghostfleet''s files inside Ubuntu were left') }
    $r = Invoke-RootScript $Ctx @('remove') 300
    [void]$notes.Add(("inside Ubuntu as root: code {0} {1}" -f $r.Code, ($r.Out + $r.Err).Trim()))
    [void](Invoke-Wsl $Ctx @('--terminate', $script:Distro) 120)
  } else { [void]$notes.Add("no $($script:Distro) distro") }
  if (& $Ctx.Sys.FileExists $script:TailscaleExe) {
    $m = Get-ServeMapping $Ctx ''
    if ($m.Ours) {
      $r = & $Ctx.Sys.Exec $script:TailscaleExe @('serve', "--https=$($m.Ours)", 'off') 60
      [void]$notes.Add(("tailscale serve on {0} off: code {1}" -f $m.Ours, $r.Code))
    }
  }
  try { [void](Restore-KeepAwake $Ctx); [void]$notes.Add('plugged-in standby timeout put back') } catch { [void]$notes.Add("standby timeout: $($_.Exception.Message)") }
  & $Ctx.Sys.Remove $Ctx.StatePath
  foreach ($n in $notes) { Write-SetupLog $Ctx "uninstall: $n" }
  return ,$notes
}

# -- the real machine --------------------------------------------------------------------------
# Arguments for CreateProcess, quoted the way Windows programs (and wsl.exe) split them. Nothing
# here ever needs a double quote inside an argument, so one is refused rather than escaped.
function ConvertTo-CommandLine([string[]]$Arguments) {
  $out = foreach ($a in $Arguments) {
    if ($a -match '"') { throw (New-SetupError '' '' "An argument with a double quote in it: $a") }
    if ($a -eq '' -or $a -match '[\s]') {
      # Backslashes before the closing quote are doubled, or they would escape it.
      '"' + ($a -replace '(\\+)$', '$1$1') + '"'
    } else { $a }
  }
  return ($out -join ' ')
}
function New-RealSys {
  param([string]$LogPath)
  $sys = @{}
  $sys.LogPath = $LogPath
  # The window and its worker write the same log, and a write that meets the other's is refused by
  # Windows: tried again for two seconds, and then the line is lost rather than the step failed.
  $sys.Log = {
    param($line)
    for ($i = 0; $i -lt 40; $i++) {
      try { [IO.File]::AppendAllText($LogPath, $line + "`r`n", (New-Object Text.UTF8Encoding $false)); return } catch { Start-Sleep -Milliseconds 50 }
    }
  }.GetNewClosure()
  $sys.Now = { Get-Date }
  $sys.Sleep = { param($s) Start-Sleep -Seconds $s }
  $sys.ReadText = { param($p) if (Test-Path -LiteralPath $p) { [IO.File]::ReadAllText($p) } else { '' } }
  $sys.WriteText = { param($p, $t) [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p)) | Out-Null; [IO.File]::WriteAllText($p, $t, (New-Object Text.UTF8Encoding $false)) }
  $sys.FileExists = { param($p) Test-Path -LiteralPath $p -PathType Leaf }
  $sys.EnsureDir = { param($p) [IO.Directory]::CreateDirectory($p) | Out-Null }
  $sys.Remove = { param($p) if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force } }
  $sys.Move = { param($a, $b) Move-Item -LiteralPath $a -Destination $b -Force }
  $sys.Hash = { param($p) (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() }
  $sys.WslExe = {
    # A 32-bit PowerShell sees SysWOW64 as System32, and there is no wsl.exe there.
    if ([Environment]::Is64BitProcess) { Join-WinPath $env:windir 'System32\wsl.exe' } else { Join-WinPath $env:windir 'Sysnative\wsl.exe' }
  }
  $sys.Exec = {
    param([string]$File, [string[]]$Arguments, [int]$TimeoutSec = 600, [hashtable]$Env = @{})
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $File
    $psi.Arguments = ConvertTo-CommandLine $Arguments
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    foreach ($k in $Env.Keys) { $psi.EnvironmentVariables[$k] = $Env[$k] }
    # A program that is not there (wsl.exe before Windows' Linux support is on) is an answer,
    # not a crash: the step that asked reads it as "not installed yet".
    try { $p = [Diagnostics.Process]::Start($psi) } catch { return @{ Code = -2; Out = ''; Err = "could not start ${File}: $($_.Exception.Message)" } }
    $p.StandardInput.Close()
    $o = $p.StandardOutput.ReadToEndAsync(); $e = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($TimeoutSec * 1000)) {
      try { $p.Kill() } catch {}
      return @{ Code = -1; Out = $o.Result; Err = "timed out after $TimeoutSec s`n" + $e.Result }
    }
    $p.WaitForExit()
    # wsl.exe's own messages are UTF-16 unless WSL_UTF8 is set, and an old WSL ignores that:
    # read as UTF-8, its text arrives with a NUL after every letter. Taking the NULs out leaves
    # the text (every code and path in it is ASCII).
    return @{ Code = $p.ExitCode; Out = ($o.Result -replace "`0", '' -replace "`r", ''); Err = ($e.Result -replace "`0", '' -replace "`r", '') }
  }
  $sys.Wsl = { param([string[]]$Arguments, [int]$TimeoutSec) & $sys.Exec (& $sys.WslExe) $Arguments $TimeoutSec @{ WSL_UTF8 = '1' } }.GetNewClosure()
  $sys.StartBackground = {
    param([string]$File, [string[]]$Arguments)
    $out = [IO.Path]::GetTempFileName()
    $p = Start-Process -FilePath $File -ArgumentList (ConvertTo-CommandLine $Arguments) -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput $out -RedirectStandardError ($out + '.err')
    return @{ Process = $p; Out = $out }
  }
  $sys.ReadBackground = {
    param($bg)
    $t = ''
    foreach ($f in @($bg.Out, ($bg.Out + '.err'))) {
      try { $fs = [IO.File]::Open($f, 'Open', 'Read', 'ReadWrite'); $t += (New-Object IO.StreamReader $fs).ReadToEnd(); $fs.Close() } catch {}
    }
    return $t
  }
  $sys.BackgroundExited = { param($bg) $bg.Process.HasExited }
  $sys.BackgroundExitCode = { param($bg) $bg.Process.ExitCode }
  $sys.StopBackground = {
    param($bg)
    if (-not $bg.Process.HasExited) { try { Stop-Process -Id $bg.Process.Id -Force } catch {} }
    Remove-Item -LiteralPath $bg.Out, ($bg.Out + '.err') -Force -ErrorAction SilentlyContinue
  }
  $sys.FeatureState = { param($n) [string](Get-WindowsOptionalFeature -Online -FeatureName $n).State }
  $sys.PcInfo = {
    $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $admin = (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    # The person signed in to this desktop is whoever owns its Explorer. An elevation approved with
    # ANOTHER account's password runs setup as that account, whose WSL and folders are not theirs.
    $signed = $env:USERNAME
    try {
      $ex = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" | Where-Object { $_.SessionId -eq (Get-Process -Id $PID).SessionId } | Select-Object -First 1
      if ($ex) { $o = Invoke-CimMethod -InputObject $ex -MethodName GetOwner; if ($o.User) { $signed = $o.User } }
    } catch {}
    $arch = $env:PROCESSOR_ARCHITECTURE
    if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
    $drive = Get-PSDrive -Name ($env:LOCALAPPDATA.Substring(0, 1))
    # Whether the PC can run a virtual machine: a hypervisor already running says yes; otherwise the
    # firmware setting says. 'unknown' when Windows will not say.
    $virt = 'unknown'
    try {
      if ((Get-CimInstance Win32_ComputerSystem).HypervisorPresent) { $virt = 'on' }
      else {
        $fw = (Get-CimInstance Win32_Processor | Select-Object -First 1).VirtualizationFirmwareEnabled
        if ($fw -eq $true) { $virt = 'on' } elseif ($fw -eq $false) { $virt = 'off' }
      }
    } catch {}
    return @{
      Virtualization = $virt
      Build = [int]$cv.CurrentBuildNumber; Arch = $arch; IsAdmin = $admin
      SignedIn = $signed; ElevatedAs = $env:USERNAME; SameUser = ($signed -eq $env:USERNAME)
      FreeBytes = [long]$drive.Free
    }
  }
  # The plugged-in standby timeout of the active power plan, in minutes (0 is never); null if it
  # cannot be read. powercfg prints the index in seconds as 0x..., the same in every language.
  $sys.GetAcStandby = {
    $r = & $sys.Exec 'powercfg.exe' @('/getacvalueindex', 'SCHEME_CURRENT', 'SUB_SLEEP', 'STANDBYIDLE') 30
    if ($r.Code -ne 0) { return $null }
    $m = [regex]::Matches($r.Out, '0x([0-9a-fA-F]{1,8})')
    if (-not $m.Count) { return $null }
    $sec = [Convert]::ToInt64($m[$m.Count - 1].Groups[1].Value, 16)
    return [int][math]::Ceiling($sec / 60.0)
  }.GetNewClosure()
  $sys.SetAcStandby = { param([int]$Minutes) [void](& $sys.Exec 'powercfg.exe' @('/change', 'standby-timeout-ac', [string]$Minutes) 30) }.GetNewClosure()
  $sys.SystemDir = [Environment]::SystemDirectory
  $sys.GetTask = {
    param($name)
    $t = Get-ScheduledTask -TaskPath $script:TaskFolder -TaskName $name -ErrorAction SilentlyContinue
    if (-not $t) { return $null }
    $a = @($t.Actions)[0]
    return @{ Execute = $a.Execute; Arguments = $a.Arguments; RunLevel = [string]$t.Principal.RunLevel; State = [string]$t.State }
  }
  $sys.TaskRunning = { param($name) $t = Get-ScheduledTask -TaskPath $script:TaskFolder -TaskName $name -ErrorAction SilentlyContinue; [bool]($t -and [string]$t.State -eq 'Running') }
  $sys.RegisterTask = {
    param($spec)
    $who = "$env:USERDOMAIN\$env:USERNAME"
    $action = New-ScheduledTaskAction -Execute $spec.Execute -Argument $spec.Arguments
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $who
    $principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel $spec.RunLevel
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskPath $spec.Folder -TaskName $spec.Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  }
  $sys.StartTask = { param($name) Start-ScheduledTask -TaskPath $script:TaskFolder -TaskName $name }
  $sys.StopTask = { param($name) Stop-ScheduledTask -TaskPath $script:TaskFolder -TaskName $name -ErrorAction SilentlyContinue }
  # The \ghostfleet\ folder in Task Scheduler, once nothing is left in it.
  $sys.RemoveTaskFolder = {
    $svc = New-Object -ComObject Schedule.Service; $svc.Connect()
    try { $svc.GetFolder('\').DeleteFolder($script:TaskFolder.Trim('\'), 0) } catch {}
  }
  $sys.UnregisterTask = { param($name) Unregister-ScheduledTask -TaskPath $script:TaskFolder -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }
  $sys.HttpOk = {
    param($url)
    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
      $req = [Net.HttpWebRequest]::Create($url); $req.Timeout = 8000; $req.UserAgent = 'ghostfleet-setup'
      $resp = $req.GetResponse(); $ok = [int]$resp.StatusCode -eq 200; $resp.Close(); return $ok
    } catch { return $false }
  }
  # Opened through Explorer, so a browser (or Tailscale's tray app) starts as the person and not
  # as the administrator this setup runs as.
  # Where the person's programs and desktop are. Setup runs elevated as the same person, so these
  # are theirs; a desktop OneDrive has moved is where GetFolderPath says it is.
  $sys.ShortcutDirs = { @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory')) }
  $sys.OpenUrl = { param($u) Start-Process -FilePath (Join-WinPath $env:windir 'explorer.exe') -ArgumentList ('"{0}"' -f $u) }
  $sys.Download = {
    param([string]$Url, [string]$Dest, [long]$Size, [scriptblock]$OnProgress)
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $have = 0L
    if (Test-Path -LiteralPath $Dest) { $have = (Get-Item -LiteralPath $Dest).Length }
    if ($Size -gt 0 -and $have -ge $Size) { Remove-Item -LiteralPath $Dest -Force; $have = 0L }
    $req = [Net.HttpWebRequest]::Create($Url)
    $req.UserAgent = 'ghostfleet-setup'; $req.AllowAutoRedirect = $true; $req.Timeout = 30000; $req.ReadWriteTimeout = 120000
    if ($have -gt 0) { $req.AddRange($have) }
    $resp = $req.GetResponse()
    try {
      $mode = [IO.FileMode]::Create
      if ($have -gt 0 -and [int]$resp.StatusCode -eq 206) { $mode = [IO.FileMode]::Append } else { $have = 0L }
      $in = $resp.GetResponseStream()
      $out = New-Object IO.FileStream($Dest, $mode, [IO.FileAccess]::Write, [IO.FileShare]::Read)
      try {
        $buf = New-Object byte[] (1MB); $done = $have; $last = [DateTime]::MinValue
        while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
          $out.Write($buf, 0, $n); $done += $n
          if (((Get-Date) - $last).TotalMilliseconds -ge 500) { & $OnProgress $done $Size; $last = Get-Date }
        }
        & $OnProgress $done $Size
      } finally { $out.Close(); $in.Close() }
    } finally { $resp.Close() }
    # What happened, for the log: a resume that worked is the server answering 206 to the range.
    if ($mode -eq [IO.FileMode]::Append) { return ('resumed at byte {0}, {1} bytes in all' -f $have, $done) }
    return ('downloaded {0} bytes' -f $done)
  }
  return $sys
}

# Everything a run needs, from the folder the installer was laid in.
function New-SetupContext {
  param([string]$AppDir, $Sys, [scriptblock]$Emit = $null, [string]$LocalAppData = $env:LOCALAPPDATA)
  $root = Join-WinPath $LocalAppData 'ghostfleet'
  $ctx = @{
    Sys = $Sys; Emit = $Emit; AppDir = $AppDir
    LinuxDir = Join-WinPath $AppDir 'setup\linux'
    CacheDir = Join-WinPath $AppDir 'cache'
    PackagePath = Join-WinPath $AppDir 'payload\ghostfleet.tgz'
    StatePath = Join-WinPath $root 'setup-state.json'
    SkipPcPath = Join-WinPath $root 'setup\skip-pc'
    LogDir = Join-WinPath $root 'logs'
    DistroRoot = Join-WinPath $root 'wsl'
    SystemDir = $Sys.SystemDir
  }
  $ctx.Pins = Read-Pins (& $Sys.ReadText (Join-WinPath $AppDir 'pins.json'))
  $ctx.Build = (& $Sys.ReadText (Join-WinPath $AppDir 'payload\build.json')) | ConvertFrom-Json
  $ctx.State = Read-SetupState $ctx
  return $ctx
}

Export-ModuleMember -Function * -Variable Distro, Port, ServeTask, ResumeTask, TaskFolder, TailscaleExe, MinWsl, Features
