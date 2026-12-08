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
# Across too: the phone's Done has two columns, and a row wider than the body is cut at its edge.
#
# And the phone's pairing QR is read back out of the screenshot: every module, its quiet zone
# included, must be dark exactly where its rows say. A QR drawn transposed, shifted, scaled or
# clipped still looks like a QR in a picture; a phone that will not read it is found here, or
# on the real PC. Its rows come from pair-qr.mjs on this checkout's lib/, as the installer's do,
# so node must be on the PATH.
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
  # The QR's modules, sampled at their centres in the picture just saved. The bitmap's origin is
  # the window's corner, and PointToScreen gives the picture's corner on the same screen.
  $qrNote = ''; $qrOk = $true
  if ($script:QrPicture) {
    $t = $script:QrPicture.Tag; $m = [int]$t.Module; $q = [int]$t.Quiet; $n = @($t.Rows).Count
    $at = $script:QrPicture.PointToScreen([Drawing.Point]::Empty)
    $ox = $at.X - $form.Left; $oy = $at.Y - $form.Top
    $wrong = 0
    for ($y = 0; $y -lt $n + 2 * $q; $y++) {
      for ($x = 0; $x -lt $n + 2 * $q; $x++) {
        $want = $false
        if ($y -ge $q -and $y -lt $n + $q -and $x -ge $q -and $x -lt $n + $q) { $want = (([string]$t.Rows[$y - $q])[$x - $q] -eq [char]'1') }
        $px = $bmp.GetPixel($ox + $x * $m + [int][math]::Floor($m / 2), $oy + $y * $m + [int][math]::Floor($m / 2))
        if ((($px.R + $px.G + $px.B) -lt 384) -ne $want) { $wrong++ }
      }
    }
    $qrOk = ($wrong -eq 0)
    $qrNote = ', qr {0}x{0} modules and {1} of quiet zone, {2}px each, at {3},{4}: {5} not as its rows' -f $n, $q, $m, $ox, $oy, $wrong
  }
  $bmp.Dispose()
  # The lowest point any control in the body reaches, with its margin, against the body's height;
  # and the furthest right, against its width.
  $low = 0; $right = 0
  foreach ($c in $script:Body.Controls) { if ($c.Visible) { $low = [math]::Max($low, $c.Bottom + $c.Margin.Bottom); $right = [math]::Max($right, $c.Right + $c.Margin.Right) } }
  $room = $script:Body.ClientSize.Height
  $across = $script:Body.ClientSize.Width
  # The bar's buttons, against the room right of the link on the left.
  $wide = 0
  foreach ($c in $script:Bar.Controls) { $wide += $c.Width + $c.Margin.Left + $c.Margin.Right }
  $barRoom = $script:Bar.ClientSize.Width
  # A button with no words is a button a screen reader cannot name.
  $unnamed = @($script:Body.Controls + $script:Bar.Controls | Where-Object { $_ -is [Windows.Forms.Button] -and -not $_.Text -and -not $_.AccessibleName }).Count
  $ok = ($low -le $room) -and ($right -le $across) -and ($wide -le $barRoom) -and ($unnamed -eq 0)
  $verdict = 'fits'; if (-not $ok) { $verdict = 'DOES NOT FIT' } elseif (-not $qrOk) { $verdict = 'QR NOT AS ITS ROWS' }
  [void]$fitRows.Add(("{0}`t{1}`tbody {2}/{3}px, {4}/{5}px across, bar {6}/{7}px, unnamed buttons {8}{9}" -f $Name, $verdict, $low, $room, $right, $across, $wide, $barRoom, $unnamed, $qrNote))
}

# The phone's pairing QR for the Done screens, made as the installer makes it (gf-user.sh pair-qr).
$serveJson = Join-Path ([IO.Path]::GetTempPath()) 'gf-screens-serve.json'
[IO.File]::WriteAllText($serveJson, '{"bind":"127.0.0.1","port":8787,"rp_id":"pat-pc.example.ts.net","origins":["https://pat-pc.example.ts.net"]}')
$qrJson = & node (Join-Path $PSScriptRoot '..\setup\linux\pair-qr.mjs') (Join-Path $PSScriptRoot '..\..\..\lib') $serveJson 'K7QX2-M9PLR'
if ($LASTEXITCODE -ne 0) { throw "pair-qr.mjs exited ${LASTEXITCODE}: $qrJson" }
Remove-Item -LiteralPath $serveJson
$qr = $qrJson | ConvertFrom-Json
"pairing QR for the Done screens: $(@($qr.rows).Count) modules across, for $($qr.link -replace '#.*$', '#...')"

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
Show-PcWaiting @{ Code = 'P4WN7-HX2QD'; Linked = $true } $none $none; Shoot '13b-done-waiting-for-this-pc'
# The bare address was opened (Get-PairLink could not build the link): the code is typed.
Show-PcWaiting @{ Code = 'P4WN7-HX2QD' } $none $none; Shoot '13c-done-waiting-no-link'
Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'made'; QrRows = $qr.rows; QrQuiet = $qr.quiet } $none $none; Shoot '14-done-phone'
Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'skipped'; QrRows = $qr.rows; QrQuiet = $qr.quiet } $none $none; Shoot '14b-done-phone-this-pc-skipped'
# The longest line this PC can have beside the QR.
Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'expired'; QrRows = $qr.rows; QrQuiet = $qr.quiet } $none $none; Shoot '14c-done-phone-this-pc-expired'
# No QR to draw (Get-PairQr found no address a phone can open): the address and the code alone.
Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'made' } $none $none; Shoot '14d-done-phone-no-qr'
Show-Done @{ Mode = 'local'; Url = 'http://localhost:8787'; Code = 'K7QX2-M9PLR'; Linked = $true } $none $none; Shoot '15-done-this-pc-only'
Show-Done @{ Mode = 'local'; Url = 'http://localhost:8787'; Code = 'K7QX2-M9PLR' } $none $none; Shoot '15b-done-this-pc-only-no-link'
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
$bad = @($lines | Where-Object { $_ -notlike "*`tfits`t*" }).Count
if ($bad) { Write-Output "$bad screen(s) do not fit their window, or draw a QR that is not its rows"; exit 1 }
