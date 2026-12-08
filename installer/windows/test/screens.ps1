# screens.ps1: every screen of the setup window, drawn to a PNG, with nothing running.
#
# Loads setup/Ui.ps1 with GF_UI_NO_MAIN=1, so its screen functions are defined and nothing
# starts; then draws each screen the window can show, in each of its variants, with the words
# the engine really sends (its step list, its advice), into one window kept off-screen.
#
# It also measures what a picture can hide: a screen whose text runs past the bottom of the
# window is clipped, not scrolled, and the person never sees the last line. So each screen's
# lowest control is compared with the room the window has, and its buttons with the bar, and a
# screen that does not fit is a failed row (fits.tsv), not just a picture someone has to notice.
#
# Windows only (WinForms). Run by installer-windows.yml; the PNGs are uploaded with the .exe.
param([string]$Out = (Join-Path $PSScriptRoot 'screens'))
$ErrorActionPreference = 'Stop'
$env:GF_UI_NO_MAIN = '1'
. (Join-Path $PSScriptRoot '..\setup\Ui.ps1')
[IO.Directory]::CreateDirectory($Out) | Out-Null

$form = New-SetupForm 'ghostfleet 0.7.0 (0123456)'
$form.StartPosition = [Windows.Forms.FormStartPosition]::Manual
$form.Location = [Drawing.Point]::new(-4000, -4000)
$form.ShowInTaskbar = $false
$form.Show()

# Not $rows: PowerShell names ignore case, and Ui.ps1's Clear-Screen sets $script:Rows (the
# progress rows) to a hashtable in this same scope, so every screen drawn replaced the list.
$fitRows = New-Object Collections.ArrayList
$none = { }
function Shoot([string]$Name) {
  [Windows.Forms.Application]::DoEvents()
  $bmp = New-Object Drawing.Bitmap($form.Width, $form.Height)
  $form.DrawToBitmap($bmp, [Drawing.Rectangle]::new(0, 0, $form.Width, $form.Height))
  $bmp.Save((Join-Path $Out "$Name.png"), [Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  # The lowest point any control in the body reaches, with its margin, against the body's height.
  $low = 0
  foreach ($c in $script:Body.Controls) { if ($c.Visible) { $low = [math]::Max($low, $c.Bottom + $c.Margin.Bottom) } }
  $room = $script:Body.ClientSize.Height
  # The bar's buttons, against the room right of the link on the left.
  $wide = 0
  foreach ($c in $script:Bar.Controls) { $wide += $c.Width + $c.Margin.Left + $c.Margin.Right }
  $barRoom = $script:Bar.ClientSize.Width
  # A button with no words is a button a screen reader cannot name.
  $unnamed = @($script:Body.Controls + $script:Bar.Controls | Where-Object { $_ -is [Windows.Forms.Button] -and -not $_.Text -and -not $_.AccessibleName }).Count
  $ok = ($low -le $room) -and ($wide -le $barRoom) -and ($unnamed -eq 0)
  [void]$fitRows.Add(("{0}`t{1}`tbody {2}/{3}px, bar {4}/{5}px, unnamed buttons {6}" -f $Name, $(if ($ok) { 'fits' } else { 'DOES NOT FIT' }), $low, $room, $wide, $barRoom, $unnamed))
}

$core = Get-PhaseSteps 'core'
$phone = Get-PhaseSteps 'phone'
function States([string[]]$Done, [string]$Now, [string]$NowState = 'running') {
  $h = @{}
  foreach ($d in $Done) { $h[$d] = 'done' }
  if ($Now) { $h[$Now] = $NowState }
  return $h
}

Show-Welcome 'first' $none $none; Shoot '01-welcome'
Show-Progress 'Setting up ghostfleet' $core (States @('check-pc') 'features') 'Checking what is already in place...'; Shoot '02-progress-start'
Show-Progress 'Setting up ghostfleet' $core (States @('check-pc', 'features') 'wsl') 'Downloading WSL (Windows Subsystem for Linux): 212 of 351 MB'; Shoot '03-progress-download'
$s = States @('check-pc', 'wsl') 'features' 'reboot'
Show-Progress 'Setting up ghostfleet' $core $s ''; Shoot '04-progress-needs-restart'
Show-Restart $none $none; Shoot '05-restart'
Show-Progress 'Setting up ghostfleet' $core (States @('check-pc', 'features', 'wsl', 'ubuntu', 'linux-user', 'default-user') 'packages') 'From Ubuntu''s own servers (a few minutes)'; Shoot '06-progress-after-restart'

$ts = @{ Installed = $false; SignedIn = $false }
Show-PhoneChoice $ts $none $none; Shoot '07-phone-question'
Show-PhoneChoice @{ Installed = $true; SignedIn = $true } $none $none; Shoot '08-phone-question-tailscale-signed-in'
Show-PhoneChoice @{ Installed = $true; SignedIn = $false } $none $none; Shoot '09-phone-question-tailscale-signed-out'
Show-Progress 'Setting up your phone''s access' $phone (States @('tailscale-install') 'tailscale-signin') ''; Shoot '10-progress-phone'
# The words the engine sends with each wait (tailscale-signin, tailscale-serve in Engine.psm1).
Show-Waiting 'Sign in to Tailscale in the browser window that opened. Any Google, Microsoft or Apple account works. Setup carries on by itself when you are signed in.' 'https://login.tailscale.com/a/1a2b3c4d5e' $none; Shoot '11-waiting-tailscale-sign-in'
Show-Waiting 'One more click in the browser: allow HTTPS for your Tailscale devices. That is what lets your phone open ghostfleet securely. Setup carries on by itself.' 'https://login.tailscale.com/f/serve?node=n1234' $none; Shoot '11b-waiting-tailscale-https'
Show-Progress 'Setting up your phone''s access' $phone (States @('tailscale-install', 'tailscale-signin', 'tailscale-serve', 'phone-config') 'phone-reach') 'Tailscale is getting a certificate for this PC (up to two minutes)'; Shoot '12-progress-phone-certificate'
Show-Busy 'Finishing' 'Opening your one-time codes...'; Shoot '13-finishing'
# After Yes this PC is enrolled first, at the tailnet address; the phone's code waits for it.
Show-PcWaiting @{ Code = 'P4WN7-HX2QD' } $none $none; Shoot '13b-done-waiting-for-this-pc'
Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'made' } $none $none; Shoot '14-done-phone'
Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'skipped' } $none $none; Shoot '14b-done-phone-this-pc-skipped'
Show-Done @{ Mode = 'local'; Url = 'http://localhost:8787'; Code = 'K7QX2-M9PLR' } $none $none; Shoot '15-done-this-pc-only'
# What the screen shows when the code could not be read out of what fleet-serve printed.
$printed = "enrolment open for 'phone' - 15 minutes, one use.`r`n`r`n    code:  K7QX2-M9PLR`r`n`r`nOpen https://pat-pc.example.ts.net on the phone and enter it."
# The tallest Done there is: the printed text in its box, and this PC's longest line.
Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = ''; Printed = $printed; PcState = 'expired' } $none $none; Shoot '16-done-phone-code-unparsed'

$virt = @{ Title = 'Adding Ubuntu 24.04'; What = 'Adding Ubuntu 24.04 failed: WSL could not start a virtual machine.'; Advice = (Get-Advice 'Wsl/Service/RegisterDistro/CreateVm/HCS/0x80370102') }
Show-Failed $virt $none $none $none; Shoot '17-failed-virtualization'
$bad = @{ Title = 'Installing Node.js'; What = 'The download of Node.js was not the file this installer expects, so it was deleted and not used.'; Advice = (Get-Advice '') }
Show-Failed $bad $none $none $none; Shoot '18-failed-download'
$net = @{ Title = 'Installing git, tmux and other Linux tools'; What = 'Installing git, tmux and other Linux tools failed: Ubuntu could not download its packages.'; Advice = (Get-Advice 'Temporary failure resolving archive.ubuntu.com') }
Show-Failed $net $none $none $none; Shoot '19-failed-no-internet'

Show-Welcome 'add-phone' $none $none; Shoot '20-welcome-add-phone'
Show-Welcome 'repair' $none $none; Shoot '21-welcome-repair'

$form.Close()
$lines = @($fitRows)
[IO.File]::WriteAllLines((Join-Path $Out 'fits.tsv'), [string[]]$lines)
$lines | ForEach-Object { Write-Output $_ }
$bad = @($lines | Where-Object { $_ -like "*`tDOES NOT FIT`t*" }).Count
if ($bad) { Write-Output "$bad screen(s) do not fit their window"; exit 1 }
