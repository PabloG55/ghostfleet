# hidden-task-check.ps1: what the person sees when setup starts a program, measured, not assumed.
#
# Three launches in this installer depend on how Windows shows (or does not show) a window:
#   - the setup window, started by the installer: powershell.exe -WindowStyle Hidden, NOT Inno's
#     `runhidden`, because a hidden start is applied to the first window a process shows, and in
#     this process that is the setup window itself;
#   - the keepalive, started at every sign-in by a task: conhost.exe --headless wsl.exe ..., so no
#     console window opens for a program that runs all day;
#   - the setup window again, after the restart, from a task.
# Each is started here the way the installer starts it, with a stand-in for what it runs (a small
# form for the setup window, cmd + ping for wsl.exe), and every top-level window on the desktop is
# watched while it runs. A row says what was seen. The ones the installer depends on are
# assertions: the setup window must be visible, and the keepalive's launch must show nothing.
#
# Windows only; run by installer-windows.yml, which uploads measurements.tsv. A runner is Windows
# Server, so what Windows 11's own terminal does with these launches is not measured here: that is
# in docs/windows-installer-test.md, for the real PC.
param([string]$Out = (Join-Path $PSScriptRoot 'measurements'))
$ErrorActionPreference = 'Stop'
[IO.Directory]::CreateDirectory($Out) | Out-Null
$work = Join-Path ([IO.Path]::GetTempPath()) ('gf-hidden-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
[IO.Directory]::CreateDirectory($work) | Out-Null

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class GfWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  // Every visible, unowned top-level window: "handle|pid|class|title".
  public static List<string> Visible() {
    var all = new List<string>();
    EnumWindows((h, l) => {
      if (IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero) {
        uint pid; GetWindowThreadProcessId(h, out pid);
        var c = new StringBuilder(256); GetClassName(h, c, 256);
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        all.Add(h.ToInt64() + "|" + pid + "|" + c + "|" + t);
      }
      return true;
    }, IntPtr.Zero);
    return all;
  }
}
'@

# The stand-in for the setup window: a form that shows itself as Ui.ps1 does, says from inside
# whether Windows made it visible, and closes.
$probe = Join-Path $work 'probe-form.ps1'
[IO.File]::WriteAllText($probe, @'
param([string]$Out, [string]$Title)
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object Windows.Forms.Form
$f.Text = $Title; $f.Width = 300; $f.Height = 200
$t = New-Object Windows.Forms.Timer; $t.Interval = 1500
$t.Add_Tick({ $t.Stop(); [IO.File]::WriteAllText($Out, [string]$f.Visible); $f.Close() })
$f.Add_Shown({ $t.Start() })
[void]$f.ShowDialog()
'@)

$rows = New-Object Collections.ArrayList
function Row([string]$Name, [string]$Result, [string]$Detail) {
  [void]$rows.Add("$Name`t$Result`t$Detail")
  Write-Output ("{0,-58} {1,-10} {2}" -f $Name, $Result, $Detail)
}
function Watch([scriptblock]$Start, [int]$Seconds, [string]$Title = '') {
  # Windows already open are not this launch's; anything that appears while it runs is.
  $before = @{}
  foreach ($w in [GfWin]::Visible()) { $before[$w.Split('|')[0]] = $true }
  $seen = @{}
  $p = & $Start
  $until = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $until) {
    foreach ($w in [GfWin]::Visible()) {
      $parts = $w.Split('|')
      if (-not $before.ContainsKey($parts[0]) -and -not $seen.ContainsKey($parts[0])) {
        $name = ''
        try { $name = (Get-Process -Id ([int]$parts[1]) -ErrorAction Stop).ProcessName } catch { $name = '?' }
        $seen[$parts[0]] = ('{0} ({1}, "{2}")' -f $parts[2], $name, $parts[3])
      }
    }
    if ($p -and $p.HasExited) { break }
    Start-Sleep -Milliseconds 10
  }
  if ($p -and -not $p.HasExited) { try { Stop-Process -Id $p.Id -Force } catch {} }
  $all = @($seen.Values)
  $form = @($all | Where-Object { $Title -and $_ -like "*`"$Title`")" })
  $other = @($all | Where-Object { -not ($Title -and $_ -like "*`"$Title`")") })
  return @{ Form = [bool]$form.Count; Other = $other }
}
function Start-Hidden([string]$File, [string]$Arguments, [string]$Style) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $File; $psi.Arguments = $Arguments; $psi.UseShellExecute = $true
  $psi.WindowStyle = [Diagnostics.ProcessWindowStyle]::$Style
  return [Diagnostics.Process]::Start($psi)
}

$ps = Join-Path $env:windir 'System32\WindowsPowerShell\v1.0\powershell.exe'
$conhost = Join-Path $env:windir 'System32\conhost.exe'
$cmd = Join-Path $env:windir 'System32\cmd.exe'
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
Row 'measured on' ("{0} build {1}.{2}" -f $cv.ProductName, $cv.CurrentBuildNumber, $cv.UBR) ("session {0}, interactive {1}" -f (Get-Process -Id $PID).SessionId, [Environment]::UserInteractive)
$fails = 0

# 1. What `runhidden` would do: a hidden start, and the form is the process's first window.
$r1 = Join-Path $work 'r1.txt'
$w = Watch { Start-Hidden $ps ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Out "{1}" -Title gf-probe-1' -f $probe, $r1) 'Hidden' } 6 'gf-probe-1'
$inside = ''; if (Test-Path $r1) { $inside = [IO.File]::ReadAllText($r1) }
Row 'runhidden start: the setup window is visible' $(if ($w.Form) { 'visible' } else { 'HIDDEN' }) ("form.Visible from inside: $inside; other windows: " + ($w.Other -join '; '))

# 2. What the installer ships: a normal start, -WindowStyle Hidden.
$r2 = Join-Path $work 'r2.txt'
$w = Watch { Start-Hidden $ps ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Out "{1}" -Title gf-probe-2' -f $probe, $r2) 'Normal' } 6 'gf-probe-2'
$inside = ''; if (Test-Path $r2) { $inside = [IO.File]::ReadAllText($r2) }
Row 'shipped start: the setup window is visible' $(if ($w.Form) { 'visible' } else { 'HIDDEN' }) "form.Visible from inside: $inside"
Row 'shipped start: a console window showed on the way' $(if ($w.Other.Count) { 'yes' } else { 'no' }) ($w.Other -join '; ')
if (-not $w.Form) { $fails++ }

# 3. conhost --headless in front of the same form: would it lose the console flash and keep the form?
$r3 = Join-Path $work 'r3.txt'
$w = Watch { Start-Hidden $conhost ('--headless "{0}" -NoProfile -ExecutionPolicy Bypass -File "{1}" -Out "{2}" -Title gf-probe-3' -f $ps, $probe, $r3) 'Normal' } 6 'gf-probe-3'
$inside = ''; if (Test-Path $r3) { $inside = [IO.File]::ReadAllText($r3) }
Row 'conhost --headless start: the form is visible' $(if ($w.Form) { 'visible' } else { 'HIDDEN' }) "form.Visible from inside: $inside"
Row 'conhost --headless start: a console window showed' $(if ($w.Other.Count) { 'yes' } else { 'no' }) ($w.Other -join '; ')

# 4. The keepalive's launch, with cmd + ping for wsl.exe: a console program, started headless.
$w = Watch { Start-Hidden $conhost ('--headless "{0}" /c ping -n 4 127.0.0.1' -f $cmd) 'Normal' } 6
Row 'keepalive launch (conhost --headless, console child): any window' $(if ($w.Other.Count) { 'SHOWN' } else { 'none' }) ($w.Other -join '; ')
if ($w.Other.Count) { $fails++ }
$w = Watch { Start-Hidden $cmd '/c ping -n 4 127.0.0.1' 'Normal' } 6
Row 'the same console child started plainly, for contrast' $(if ($w.Other.Count) { 'window' } else { 'none' }) ($w.Other -join '; ')

# 5. The same launch from a task at the person's level, as the sign-in task runs it.
$folder = '\ghostfleet-ci\'
$task = 'hidden-check'
try {
  $action = New-ScheduledTaskAction -Execute $conhost -Argument ('--headless "{0}" /c ping -n 5 127.0.0.1' -f $cmd)
  $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
  [void](Register-ScheduledTask -TaskPath $folder -TaskName $task -Action $action -Principal $principal -Force)
  $w = Watch { [void](Start-ScheduledTask -TaskPath $folder -TaskName $task); $null } 7
  $info = Get-ScheduledTaskInfo -TaskPath $folder -TaskName $task
  if ($info.LastRunTime -lt (Get-Date).AddMinutes(-2)) {
    Row 'sign-in task launch: any window' 'not measured' "the task did not run here (last result $($info.LastTaskResult))"
  } else {
    Row 'sign-in task launch: any window' $(if ($w.Other.Count) { 'SHOWN' } else { 'none' }) ("last result $($info.LastTaskResult); " + ($w.Other -join '; '))
    if ($w.Other.Count) { $fails++ }
  }
  # And the resume task's launch of the setup window, elevated.
  $r5 = Join-Path $work 'r5.txt'
  $action = New-ScheduledTaskAction -Execute $ps -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Out "{1}" -Title gf-probe-5' -f $probe, $r5)
  $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
  [void](Register-ScheduledTask -TaskPath $folder -TaskName "$task-ui" -Action $action -Principal $principal -Force)
  $w = Watch { [void](Start-ScheduledTask -TaskPath $folder -TaskName "$task-ui"); $null } 8 'gf-probe-5'
  $inside = ''; if (Test-Path $r5) { $inside = [IO.File]::ReadAllText($r5) }
  if (-not $inside) {
    Row 'resume task launch: the setup window is visible' 'not measured' 'the task did not run the form here'
  } else {
    Row 'resume task launch: the setup window is visible' $(if ($w.Form) { 'visible' } else { 'HIDDEN' }) ("form.Visible from inside: $inside; other windows: " + ($w.Other -join '; '))
  }
} catch {
  Row 'sign-in task launch' 'not measured' $_.Exception.Message
} finally {
  foreach ($t in @($task, "$task-ui")) { try { Unregister-ScheduledTask -TaskPath $folder -TaskName $t -Confirm:$false } catch {} }
}

[IO.File]::WriteAllLines((Join-Path $Out 'measurements.tsv'), [string[]]@($rows))
Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
if ($fails) { Write-Output "$fails measurement(s) the installer depends on came out wrong"; exit 1 }
