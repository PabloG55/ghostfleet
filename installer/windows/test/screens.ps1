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
  # What a box cannot show of its own words. A control can sit inside the body and still cut its text:
  # a CheckBox or a Button does not wrap, so a sentence longer than it is wide stops at its edge, and a
  # label that is shorter than its wrapped text loses the last lines. Each one's text is measured the way
  # the window draws it (TextRenderer, the control's font) against the control's own client size.
  $clipped = New-Object Collections.ArrayList
  function Short([string]$s) { $s = $s -replace '\s+', ' '; return $s.Substring(0, [math]::Min(40, $s.Length)) }
  $wrapsToo = [Windows.Forms.TextFormatFlags]::WordBreak -bor [Windows.Forms.TextFormatFlags]::NoPadding
  $oneLine = [Windows.Forms.TextFormatFlags]::NoPadding
  $stack = New-Object Collections.Stack
  foreach ($c in @($script:Body.Controls + $script:Bar.Controls)) { $stack.Push($c) }
  while ($stack.Count) {
    $c = $stack.Pop()
    foreach ($k in $c.Controls) { $stack.Push($k) }
    if (-not $c.Visible -or -not $c.Text) { continue }
    if (-not ($c -is [Windows.Forms.Label] -or $c -is [Windows.Forms.ButtonBase])) { continue }
    $w = $c.ClientSize.Width; $h = $c.ClientSize.Height
    if ($c -is [Windows.Forms.CheckBox] -or $c -is [Windows.Forms.RadioButton]) { $w -= 20 }
    if ($c -is [Windows.Forms.Label]) {
      # An AutoSize label wraps at its MaximumSize, not at the width it ended up with.
      # One that has no MaximumSize does not wrap at all (a progress row): it grows to its text, and
      # running past the window is what the 'across' measure above catches.
      if ($c.AutoSize -and $c.MaximumSize.Width -le 0) { continue }
      if ($c.MaximumSize.Width -gt 0) { $w = $c.MaximumSize.Width }
      $m = [Windows.Forms.TextRenderer]::MeasureText($c.Text, $c.Font, [Drawing.Size]::new([math]::Max($w, 1), 0), $wrapsToo)
      if ($m.Height -gt $h + 1) { [void]$clipped.Add(('{0} "{1}" needs {2}px, has {3}' -f $c.GetType().Name, (Short $c.Text), $m.Height, $h)) }
    } else {
      $m = [Windows.Forms.TextRenderer]::MeasureText($c.Text, $c.Font, [Drawing.Size]::new([int]::MaxValue, 0), $oneLine)
      if ($m.Width -gt $w -or $m.Height -gt $h + 1) { [void]$clipped.Add(('{0} "{1}" needs {2}x{3}px, has {4}x{5}' -f $c.GetType().Name, (Short $c.Text), $m.Width, $m.Height, $w, $h)) }
    }
  }
  $ok = ($low -le $room) -and ($right -le $across) -and ($wide -le $barRoom) -and ($unnamed -eq 0) -and ($clipped.Count -eq 0)
  $verdict = 'fits'; if ($clipped.Count -and $low -le $room -and $right -le $across) { $verdict = 'CLIPPED' } elseif (-not $ok) { $verdict = 'DOES NOT FIT' } elseif (-not $qrOk) { $verdict = 'QR NOT AS ITS ROWS' }
  if ($clipped.Count) { $qrNote += ', clipped: ' + ($clipped -join '; ') }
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

function States([string[]]$Done, [string]$Now, [string]$NowState = 'running') {
  $h = @{}
  foreach ($d in $Done) { $h[$d] = 'done' }
  if ($Now) { $h[$Now] = $NowState }
  return $h
}

# Every screen, in each language the window speaks: the name carries the language, so the artifact
# holds both and a screen that fits in English but not in Spanish (longer, on the whole) is a failed row.
foreach ($lang in @('en', 'es')) {
  Set-WordsLanguage $lang
  $sx = "-$lang"
  $core = Get-PhaseSteps 'core'
  $phone = Get-PhaseSteps 'phone'
  $tCore = W 'ph.run.core'; $tPhone = W 'ph.run.phone'; $tFin = W 'ph.run.finish'

  # What the first screen says while it looks at this PC, what it says when something is in the way
  # (every kind of thing, so the longest sentences are measured), and the welcome with the list of what
  # the person needs.
  Show-Busy (W 'pf.checking.title') (W 'pf.checking.text'); Shoot "00a-checking-this-pc$sx"
  $stops = @(
    @{ Id = 'arch'; What = (W 'pc.arch.what' 'ARM64'); Advice = (W 'pc.arch.do') }
    @{ Id = 'build'; What = (W 'pc.build.what'); Advice = (W 'pc.build.do') }
    @{ Id = 'admin'; What = (W 'pc.admin.what'); Advice = (W 'pc.admin.do') }
    @{ Id = 'virt'; What = (W 'pc.virt.what'); Advice = (W 'pc.virt.do') }
    @{ Id = 'space'; What = (W 'pc.space.what' 3); Advice = (W 'pc.space.do') }
  )
  Show-Preflight @($stops[4]) $none $none; Shoot "00b-pc-check-one-thing$sx"
  Show-Preflight @($stops[0], $stops[2], $stops[3]) $none $none; Shoot "00c-pc-check-three-things$sx"
  Show-Preflight $stops $none $none; Shoot "00d-pc-check-everything$sx"
  Show-Welcome 'first' $none $none; Shoot "01-welcome$sx"
  Show-Progress $tCore $core (States @('check-pc') 'features') (W 'd.checking'); Shoot "02-progress-start$sx"
  Show-Progress $tCore $core (States @('check-pc', 'features') 'wsl') ((W 'd.download') -f (W 'dl.wsl'), 212, 351); Shoot "03-progress-download$sx"
  $s = States @('check-pc', 'wsl') 'features' 'reboot'
  Show-Progress $tCore $core $s ''; Shoot "04-progress-needs-restart$sx"
  Show-Restart $none $none; Shoot "05-restart$sx"
  Show-Progress $tCore $core (States @('check-pc', 'features', 'wsl', 'ubuntu', 'linux-user', 'default-user') 'packages') (W 'd.packages'); Shoot "06-progress-after-restart$sx"

  $ts = @{ Installed = $false; SignedIn = $false }
  Show-PhoneChoice $ts $none $none; Shoot "07-phone-question$sx"
  Show-PhoneChoice $ts $none $none $false; Shoot "07b-phone-question-awake-unticked$sx"
  Show-PhoneChoice @{ Installed = $true; SignedIn = $true } $none $none; Shoot "08-phone-question-tailscale-signed-in$sx"
  Show-PhoneChoice @{ Installed = $true; SignedIn = $false } $none $none; Shoot "09-phone-question-tailscale-signed-out$sx"
  Show-Progress $tPhone $phone (States @('tailscale-install') 'tailscale-signin') ''; Shoot "10-progress-phone$sx"
  Show-Waiting (W 'wait.ts.signin') 'https://login.tailscale.com/a/1a2b3c4d5e' $none; Shoot "11-waiting-tailscale-sign-in$sx"
  Show-Waiting (W 'wait.ts.https') 'https://login.tailscale.com/f/serve?node=n1234' $none; Shoot "11b-waiting-tailscale-https$sx"
  Show-Progress $tPhone $phone (States @('tailscale-install', 'tailscale-signin', 'tailscale-serve', 'phone-config') 'phone-reach') (W 'd.cert'); Shoot "12-progress-phone-certificate$sx"
  Show-Busy $tFin (W 'd.code.phone'); Shoot "13-finishing$sx"
  Show-Busy $tFin (W 'd.code.new'); Shoot "13a-new-code$sx"
  Show-PcWaiting @{ Code = 'P4WN7-HX2QD'; Linked = $true } $none $none; Shoot "13b-done-waiting-for-this-pc$sx"
  Show-PcWaiting @{ Code = 'P4WN7-HX2QD' } $none $none; Shoot "13c-done-waiting-no-link$sx"
  Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'made'; QrRows = $qr.rows; QrQuiet = $qr.quiet } $none $none $none; Shoot "14-done-phone$sx"
  Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'skipped'; QrRows = $qr.rows; QrQuiet = $qr.quiet } $none $none $none; Shoot "14b-done-phone-this-pc-skipped$sx"
  Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'expired'; QrRows = $qr.rows; QrQuiet = $qr.quiet } $none $none $none; Shoot "14c-done-phone-this-pc-expired$sx"
  Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = 'K7QX2-M9PLR'; PcState = 'made' } $none $none $none; Shoot "14d-done-phone-no-qr$sx"
  Show-Done @{ Mode = 'local'; Url = 'http://localhost:8787'; Code = 'K7QX2-M9PLR'; Linked = $true } $none $none $none; Shoot "15-done-this-pc-only$sx"
  Show-Done @{ Mode = 'local'; Url = 'http://localhost:8787'; Code = 'K7QX2-M9PLR' } $none $none $none; Shoot "15b-done-this-pc-only-no-link$sx"
  $printed = "enrolment open for 'phone' - 15 minutes, one use.`r`n`r`n    code:  K7QX2-M9PLR`r`n`r`nOpen https://pat-pc.example.ts.net on the phone and enter it."
  Show-Done @{ Mode = 'phone'; Url = 'https://pat-pc.example.ts.net'; Code = ''; Printed = $printed; PcState = 'expired' } $none $none $none; Shoot "16-done-phone-code-unparsed$sx"

  # The failure screens, as the engine words them: a plain headline, what to do, and what the tools
  # printed under a "Details" link, folded and then open (the open one is the tallest the screen gets).
  $virt = @{ Title = (W 'st.ubuntu'); What = (W 'pc.virt.what'); Advice = (W 'pc.virt.do'); Detail = "Wsl/Service/RegisterDistro/CreateVm/HCS/0x80370102`r`nError code: 0x80370102" }
  Show-Failed $virt $none $none $none; Shoot "17-failed-virtualization$sx"
  Show-Failed $virt $none $none $none -Expanded; Shoot "17b-failed-virtualization-details$sx"
  $bad = @{ Title = (W 'st.node'); What = (W 'e.dlbad.what' (W 'dl.node')); Advice = (W 'e.dlbad.do'); Detail = 'The Node.js download gave SHA-256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08, not the pinned 2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae.' }
  Show-Failed $bad $none $none $none; Shoot "18-failed-download$sx"
  $net = @{ Title = (W 'st.packages'); What = (W 'k.net.what'); Advice = (W 'k.net.do'); Detail = "E: Failed to fetch http://archive.ubuntu.com/ubuntu/pool/main/g/git/git_2.43.0-1ubuntu7.1_amd64.deb  Temporary failure resolving 'archive.ubuntu.com'`r`nE: Unable to fetch some archives, maybe run apt-get update or try with --fix-missing?" }
  Show-Failed $net $none $none $none; Shoot "19-failed-no-internet$sx"
  Show-Failed $net $none $none $none -Expanded; Shoot "19b-failed-no-internet-details$sx"

  Show-Welcome 'add-phone' $none $none; Shoot "20-welcome-add-phone$sx"
  Show-Welcome 'repair' $none $none; Shoot "21-welcome-repair$sx"
}
Set-WordsLanguage ''

$form.Close()
$lines = @($fitRows)
[IO.File]::WriteAllLines((Join-Path $Out 'fits.tsv'), [string[]]$lines)
$lines | ForEach-Object { Write-Output $_ }
$bad = @($lines | Where-Object { $_ -notlike "*`tfits`t*" }).Count
if ($bad) { Write-Output "$bad screen(s) do not fit their window, or draw a QR that is not its rows"; exit 1 }
