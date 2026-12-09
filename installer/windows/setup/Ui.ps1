# Ui.ps1: the ghostfleet setup window.
#
# It draws, and decides nothing about the machine: Engine.psm1 decides, in a worker process
# (Run.ps1) whose events this window reads as they are written. The step list on the progress
# screen is the engine's own (Get-SetupSteps), so the two cannot disagree about what happens.
#
# Started by the installer (.exe) once its files are in place, elevated, and again by the task
# that brings setup back after a restart (-Resume). installer/windows/test/screens.ps1 loads this
# file with GF_UI_NO_MAIN=1 and draws every screen to a picture without running anything.
#
# Windows PowerShell 5.1, ASCII only (Engine.psm1 says why); the palette is ghostfleet's own,
# from brand/tokens.css.
param([switch]$Resume)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Import-Module (Join-Path $PSScriptRoot 'Engine.psm1') -Force

if (-not ('GfUiNative' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class GfUiNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
}
# Sharp text on a scaled display: without this Windows draws the window at 96 dpi and stretches it.
[void][GfUiNative]::SetProcessDPIAware()
[Windows.Forms.Application]::EnableVisualStyles()

# ---- tokens ---------------------------------------------------------------------------------
$script:T = @{
  Bg = '#0b0d10'; Panel = '#11151a'; Panel2 = '#161b22'; Line = '#262d36'
  Fg = '#c9d1d9'; White = '#ffffff'; Dim = '#8a8a8a'
  Teal = '#5fd7d7'; TealHover = '#7ee3e3'; TealInk = '#05242a'
  Red = '#ff5f5f'; Green = '#87d787'; Yellow = '#ffd75f'
}
function C([string]$Hex) { return [Drawing.ColorTranslator]::FromHtml($Hex) }
$g = [Drawing.Graphics]::FromHwnd([IntPtr]::Zero); $script:Scale = $g.DpiX / 96.0; $g.Dispose()
function S([double]$n) { return [int][math]::Round($n * $script:Scale) }
$script:F = @{
  Title  = New-Object Drawing.Font('Segoe UI Semibold', 16)
  Body   = New-Object Drawing.Font('Segoe UI', 10.5)
  Strong = New-Object Drawing.Font('Segoe UI Semibold', 10.5)
  Small  = New-Object Drawing.Font('Segoe UI', 9)
  Glyph  = New-Object Drawing.Font('Segoe UI Symbol', 10.5)
  Code   = New-Object Drawing.Font('Consolas', 22, [Drawing.FontStyle]::Bold)
  Mono   = New-Object Drawing.Font('Consolas', 11)
}
$script:W = 680; $script:H = 640; $script:Pad = 40; $script:BarH = 72
$script:Inner = $script:W - 2 * $script:Pad
$script:G = @{ Done = [string][char]0x2713; Run = [string][char]0x25CF; Todo = [string][char]0x25CB; Fail = [string][char]0x2715; Reboot = [string][char]0x21BB }

# ---- the window -------------------------------------------------------------------------------
function New-SetupForm([string]$BuildText = '') {
  $f = New-Object Windows.Forms.Form
  $f.Text = (W 'win.title')
  $f.AutoScaleMode = [Windows.Forms.AutoScaleMode]::None
  $f.ClientSize = [Drawing.Size]::new((S $script:W), (S $script:H))
  $f.FormBorderStyle = [Windows.Forms.FormBorderStyle]::FixedSingle
  $f.MaximizeBox = $false
  $f.StartPosition = [Windows.Forms.FormStartPosition]::CenterScreen
  $f.BackColor = C $script:T.Bg; $f.ForeColor = C $script:T.Fg; $f.Font = $script:F.Body
  $icon = Join-Path $PSScriptRoot 'icon.png'
  if (Test-Path -LiteralPath $icon) { try { $f.Icon = [Drawing.Icon]::FromHandle(([Drawing.Bitmap]::FromFile($icon)).GetHicon()) } catch {} }

  $brand = New-Object Windows.Forms.Label
  $brand.AutoSize = $true; $brand.Font = $script:F.Strong; $brand.ForeColor = C $script:T.Teal
  $brand.Text = 'ghostfleet'; $brand.Location = [Drawing.Point]::new((S $script:Pad), (S 22))
  $f.Controls.Add($brand)
  $build = New-Object Windows.Forms.Label
  $build.AutoSize = $false; $build.Font = $script:F.Small; $build.ForeColor = C $script:T.Dim
  $build.TextAlign = [Drawing.ContentAlignment]::MiddleRight
  $build.Size = [Drawing.Size]::new((S 320), (S 20)); $build.Location = [Drawing.Point]::new((S ($script:W - $script:Pad - 320)), (S 23))
  $build.Text = $BuildText
  $f.Controls.Add($build)

  $body = New-Object Windows.Forms.FlowLayoutPanel
  $body.FlowDirection = [Windows.Forms.FlowDirection]::TopDown
  $body.WrapContents = $false
  $body.Location = [Drawing.Point]::new((S $script:Pad), (S 64))
  $body.Size = [Drawing.Size]::new((S $script:Inner), (S ($script:H - 64 - $script:BarH - 12)))
  $f.Controls.Add($body)
  $script:Body = $body

  $bar = New-Object Windows.Forms.Panel
  $bar.BackColor = C $script:T.Panel
  $bar.Location = [Drawing.Point]::new(0, (S ($script:H - $script:BarH)))
  $bar.Size = [Drawing.Size]::new((S $script:W), (S $script:BarH))
  $edge = New-Object Windows.Forms.Panel
  $edge.BackColor = C $script:T.Line; $edge.Dock = [Windows.Forms.DockStyle]::Top; $edge.Height = [math]::Max(1, (S 1))
  $bar.Controls.Add($edge)
  $right = New-Object Windows.Forms.FlowLayoutPanel
  $right.FlowDirection = [Windows.Forms.FlowDirection]::RightToLeft
  $right.WrapContents = $false
  $right.Location = [Drawing.Point]::new((S 200), (S 16)); $right.Size = [Drawing.Size]::new((S ($script:W - 200 - $script:Pad + 6)), (S 44))
  $bar.Controls.Add($right)
  $left = New-Object Windows.Forms.LinkLabel
  $left.AutoSize = $true; $left.Font = $script:F.Body
  $left.LinkColor = C $script:T.Fg; $left.ActiveLinkColor = C $script:T.TealHover; $left.VisitedLinkColor = C $script:T.Fg
  $left.LinkBehavior = [Windows.Forms.LinkBehavior]::HoverUnderline
  $left.Location = [Drawing.Point]::new((S $script:Pad), (S 27))
  $left.Visible = $false
  $left.Add_LinkClicked({ if ($this.Tag) { & $this.Tag } })
  $bar.Controls.Add($left)
  $f.Controls.Add($bar)
  $script:Bar = $right; $script:BarLink = $left
  $script:Form = $f
  return $f
}

# ---- building blocks --------------------------------------------------------------------------
function Clear-Screen {
  $script:Body.SuspendLayout()
  foreach ($c in @($script:Body.Controls)) { $c.Dispose() }
  $script:Body.Controls.Clear()
  # A PictureBox does not dispose the picture it shows.
  if ($script:QrPicture) { $img = $script:QrPicture.Image; $script:QrPicture = $null; if ($img) { $img.Dispose() } }
  foreach ($c in @($script:Bar.Controls)) { $c.Dispose() }
  $script:Bar.Controls.Clear()
  $script:BarLink.Visible = $false; $script:BarLink.Tag = $null
  $script:Form.AcceptButton = $null
  $script:Rows = @{}; $script:Detail = $null; $script:WaitLabel = $null
  $script:WaitText = (W 'wt.waiting'); $script:PcWaiting = $false; $script:AwakeBox = $null
}
function Complete-Screen { $script:Body.ResumeLayout($true) }
function Add-Label([string]$Text, $Font = $script:F.Body, [string]$Color = $script:T.Fg, [int]$After = 12, [int]$Indent = 0) {
  $l = New-Object Windows.Forms.Label
  $l.AutoSize = $true
  $l.MaximumSize = [Drawing.Size]::new((S ($script:Inner - $Indent)), 0)
  $l.Font = $Font; $l.ForeColor = C $Color; $l.Text = $Text
  $l.UseMnemonic = $false
  $l.Margin = New-Object Windows.Forms.Padding((S $Indent), 0, 0, (S $After))
  $script:Body.Controls.Add($l)
  return $l
}
function Add-Title([string]$Text) { return (Add-Label $Text $script:F.Title $script:T.White 14) }
function Add-Gap([int]$H) {
  $p = New-Object Windows.Forms.Panel
  $p.Size = [Drawing.Size]::new(1, (S $H)); $p.Margin = New-Object Windows.Forms.Padding(0)
  $script:Body.Controls.Add($p)
}
# A line of text that can be selected and copied, never typed into: an address, a code.
function Add-Copyable([string]$Text, $Font, [string]$Color, [int]$After = 12, [int]$Indent = 0) {
  $t = New-Object Windows.Forms.TextBox
  $t.ReadOnly = $true; $t.BorderStyle = [Windows.Forms.BorderStyle]::None
  $t.BackColor = C $script:T.Bg; $t.ForeColor = C $Color; $t.Font = $Font; $t.Text = $Text
  $t.TabStop = $false
  $t.Width = S ($script:Inner - $Indent)
  $t.Margin = New-Object Windows.Forms.Padding((S $Indent), 0, 0, (S $After))
  $script:Body.Controls.Add($t)
  return $t
}
# A yes/no the person can leave as it is. A CheckBox draws its text on one line and cuts it at its own
# edge, and a sentence in Spanish is longer than the body is wide, so the box carries no text: a label
# beside it wraps at the body's width and a click on it ticks the box. The box keeps the sentence as its
# accessible name, and is the control that takes the keyboard (Tab, Space).
function Add-Check([string]$Text, [bool]$Checked, [int]$After = 12) {
  $gutter = 26
  $row = New-Object Windows.Forms.Panel
  $row.BackColor = C $script:T.Bg
  $row.Margin = New-Object Windows.Forms.Padding(0, 0, 0, (S $After))
  $l = New-Object Windows.Forms.Label
  $l.AutoSize = $true; $l.MaximumSize = [Drawing.Size]::new((S ($script:Inner - $gutter)), 0)
  $l.Font = $script:F.Body; $l.ForeColor = C $script:T.Fg; $l.BackColor = C $script:T.Bg
  $l.UseMnemonic = $false; $l.Text = $Text
  $l.Location = [Drawing.Point]::new((S $gutter), 0)
  $c = New-Object Windows.Forms.CheckBox
  $c.AutoSize = $false; $c.Size = [Drawing.Size]::new((S 20), (S 22)); $c.Location = [Drawing.Point]::new(0, 0)
  $c.BackColor = C $script:T.Bg; $c.Text = ''; $c.Checked = $Checked
  $c.AccessibleName = $Text; $c.TabStop = $true
  $l.Tag = $c
  $l.Add_Click({ $b = $this.Tag; $b.Checked = -not $b.Checked; $b.Focus() })
  $row.Controls.Add($c); $row.Controls.Add($l)
  $h = $l.GetPreferredSize([Drawing.Size]::new((S ($script:Inner - $gutter)), 0)).Height
  $row.Size = [Drawing.Size]::new((S $script:Inner), [math]::Max($h, (S 22)))
  $script:Body.Controls.Add($row)
  return $c
}
function Set-ButtonLook($b, [bool]$Primary) {
  $b.FlatStyle = [Windows.Forms.FlatStyle]::Flat
  $b.UseVisualStyleBackColor = $false
  $b.Cursor = [Windows.Forms.Cursors]::Hand
  if ($Primary) {
    $b.BackColor = C $script:T.Teal; $b.ForeColor = C $script:T.TealInk
    $b.FlatAppearance.BorderSize = 0
    $b.FlatAppearance.MouseOverBackColor = C $script:T.TealHover
    $b.FlatAppearance.MouseDownBackColor = C $script:T.Teal
    $b.Font = $script:F.Strong
  } else {
    $b.BackColor = C $script:T.Panel; $b.ForeColor = C $script:T.Fg
    $b.FlatAppearance.BorderSize = 1
    $b.FlatAppearance.BorderColor = C $script:T.Line
    $b.FlatAppearance.MouseOverBackColor = C $script:T.Panel2
    $b.FlatAppearance.MouseDownBackColor = C $script:T.Line
    $b.Font = $script:F.Body
  }
}
# A button in the bar. The first one added sits furthest right; the primary is added first.
function Add-BarButton([string]$Text, [scriptblock]$OnClick, [switch]$Primary) {
  $b = New-Object Windows.Forms.Button
  $b.Text = $Text
  $b.AutoSize = $true; $b.AutoSizeMode = [Windows.Forms.AutoSizeMode]::GrowOnly
  $b.MinimumSize = [Drawing.Size]::new((S 112), (S 38))
  $b.Padding = New-Object Windows.Forms.Padding((S 12), 0, (S 12), 0)
  $b.Margin = New-Object Windows.Forms.Padding((S 10), 0, 0, 0)
  Set-ButtonLook $b ([bool]$Primary)
  $b.Tag = $OnClick
  $b.Add_Click({ & $this.Tag $this })
  $script:Bar.Controls.Add($b)
  if ($Primary) { $script:Form.AcceptButton = $b; $b.Select() }
  return $b
}
function Set-BarLink([string]$Text, [scriptblock]$OnClick) {
  # Enabled again: a link the last screen used up (a log saved, a skip pressed) is disabled, and
  # the link is the same control on every screen.
  $script:BarLink.Text = $Text; $script:BarLink.Tag = $OnClick; $script:BarLink.Visible = $true; $script:BarLink.Enabled = $true
}
# One answer to a question: a wide button with a line saying what picking it does. Drawn by hand
# so the two lines can have two weights; AccessibleName carries both for a screen reader.
function Add-Choice([string]$Title, [string]$Line, [scriptblock]$OnClick, [switch]$Primary) {
  $b = New-Object Windows.Forms.Button
  $b.Text = ''
  $b.AccessibleName = "$Title. $Line"
  $b.Size = [Drawing.Size]::new((S $script:Inner), (S 72))
  $b.Margin = New-Object Windows.Forms.Padding(0, 0, 0, (S 12))
  Set-ButtonLook $b ([bool]$Primary)
  $ink = $script:T.White; $sub = $script:T.Dim
  if ($Primary) { $ink = $script:T.TealInk; $sub = $script:T.TealInk }
  $b.Tag = @{ Click = $OnClick; Title = $Title; Line = $Line; Ink = (C $ink); Sub = (C $sub) }
  $b.Add_Click({ & $this.Tag.Click $this })
  $b.Add_Paint({
    $d = $this.Tag
    $x = S 18
    $flags = [Windows.Forms.TextFormatFlags]::Left -bor [Windows.Forms.TextFormatFlags]::NoPrefix -bor [Windows.Forms.TextFormatFlags]::EndEllipsis
    [Windows.Forms.TextRenderer]::DrawText($_.Graphics, $d.Title, $script:F.Strong, [Drawing.Rectangle]::new($x, (S 14), $this.Width - 2 * $x, (S 24)), $d.Ink, $flags)
    [Windows.Forms.TextRenderer]::DrawText($_.Graphics, $d.Line, $script:F.Small, [Drawing.Rectangle]::new($x, (S 40), $this.Width - 2 * $x, (S 22)), $d.Sub, $flags)
  })
  $script:Body.Controls.Add($b)
  return $b
}

# ---- screens ----------------------------------------------------------------------------------
# Each takes what it shows as arguments, so screens.ps1 can draw it with nothing running.

# Mode: first | add-phone | repair. Ready: the first screen's check of this PC found nothing in the way.
function Show-Welcome([string]$Mode = 'first', [scriptblock]$OnStart, [scriptblock]$OnCancel, [bool]$Ready = $true) {
  Clear-Screen
  switch ($Mode) {
    'add-phone' {
      [void](Add-Title (W 'w.add.title'))
      [void](Add-Label (W 'w.add.body'))
      $go = W 'w.add.go'
    }
    'repair' {
      [void](Add-Title (W 'w.rep.title'))
      [void](Add-Label (W 'w.rep.body'))
      $go = W 'w.rep.go'
    }
    default {
      [void](Add-Title (W 'w.first.title'))
      [void](Add-Label (W 'w.first.adds'))
      [void](Add-Label (W 'w.first.time') -After 16)
      [void](Add-Label (W 'w.need.head') $script:F.Strong $script:T.White 6)
      foreach ($k in @('w.need.pc', 'w.need.admin', 'w.need.space', 'w.need.plan')) {
        [void](Add-Label ([string][char]0x2022 + '  ' + (W $k)) -After 4 -Indent 8)
      }
      if ($Ready) { Add-Gap 8; [void](Add-Label ($script:G.Done + '  ' + (W 'w.ready')) -Color $script:T.Green) }
      $go = W 'w.install'
    }
  }
  [void](Add-BarButton $go $OnStart -Primary)
  [void](Add-BarButton (W 'w.cancel') $OnCancel)
  Complete-Screen
}

# What stops setup on this PC, before anything is downloaded: each as a sentence and what to do.
# Problems: the engine's (Get-PcCheck), each @{ What; Advice }.
function Show-Preflight($Problems, [scriptblock]$OnAgain, [scriptblock]$OnClose) {
  Clear-Screen
  [void](Add-Title (W 'pf.title'))
  [void](Add-Label (W 'pf.lead') -After 16)
  $all = @($Problems)
  # Three at most: a fourth would run past the window, and fixing these shows the rest on Check again.
  foreach ($p in @($all | Select-Object -First 3)) {
    [void](Add-Label ($script:G.Fail + '  ' + [string]$p.What) $script:F.Strong $script:T.White 4)
    [void](Add-Label (W 'pf.do' ([string]$p.Advice)) -After 16 -Indent 22)
  }
  if ($all.Count -gt 3) { [void](Add-Label (W 'pf.more' ($all.Count - 3)) -Color $script:T.Dim) }
  [void](Add-BarButton (W 'pf.again') $OnAgain -Primary)
  [void](Add-BarButton (W 'pf.close') $OnClose)
  Complete-Screen
}

# Steps: the engine's steps for this phase. States: id -> checking|running|done|failed|reboot
function Show-Progress([string]$Title, $Steps, [hashtable]$States, [string]$Detail = '') {
  Clear-Screen
  [void](Add-Title $Title)
  foreach ($s in $Steps) {
    $row = New-Object Windows.Forms.FlowLayoutPanel
    $row.FlowDirection = [Windows.Forms.FlowDirection]::LeftToRight
    $row.WrapContents = $false; $row.AutoSize = $true
    # No margin, above or below: the text label is already 24px for one 10.5pt line, and the 4px a
    # row used to add on top of it, fourteen times over, made the core list 20px taller than the
    # body (screens.ps1, at 96 DPI). The window never scrolls, so the rows are what gives.
    $row.Margin = New-Object Windows.Forms.Padding(0)
    $g = New-Object Windows.Forms.Label
    $g.AutoSize = $false; $g.Size = [Drawing.Size]::new((S 26), (S 22)); $g.Font = $script:F.Glyph
    $g.Margin = New-Object Windows.Forms.Padding(0)
    $t = New-Object Windows.Forms.Label
    $t.AutoSize = $true; $t.Text = $s.Title; $t.UseMnemonic = $false
    $t.Margin = New-Object Windows.Forms.Padding(0)
    $row.Controls.Add($g); $row.Controls.Add($t)
    $script:Body.Controls.Add($row)
    $script:Rows[$s.Id] = @{ Glyph = $g; Text = $t; Title = $s.Title }
    $st = 'todo'
    if ($States.ContainsKey($s.Id)) { $st = $States[$s.Id] }
    Set-StepRow $s.Id $st
  }
  $script:Detail = Add-Label $Detail $script:F.Small $script:T.Dim 0
  $script:Detail.Margin = New-Object Windows.Forms.Padding((S 26), (S 10), 0, 0)
  Set-BarLink (W 'log.show') { Open-Log }
  Complete-Screen
}
function Set-StepRow([string]$Id, [string]$State) {
  if (-not $script:Rows.ContainsKey($Id)) { return }
  $r = $script:Rows[$Id]
  switch ($State) {
    'done'    { $r.Glyph.Text = $script:G.Done;   $r.Glyph.ForeColor = C $script:T.Green;  $r.Text.ForeColor = C $script:T.Fg;    $r.Text.Font = $script:F.Body }
    'running' { $r.Glyph.Text = $script:G.Run;    $r.Glyph.ForeColor = C $script:T.Teal;   $r.Text.ForeColor = C $script:T.White; $r.Text.Font = $script:F.Strong }
    'checking'{ $r.Glyph.Text = $script:G.Run;    $r.Glyph.ForeColor = C $script:T.Dim;    $r.Text.ForeColor = C $script:T.Fg;    $r.Text.Font = $script:F.Body }
    'failed'  { $r.Glyph.Text = $script:G.Fail;   $r.Glyph.ForeColor = C $script:T.Red;    $r.Text.ForeColor = C $script:T.White; $r.Text.Font = $script:F.Strong }
    'reboot'  { $r.Glyph.Text = $script:G.Reboot; $r.Glyph.ForeColor = C $script:T.Yellow; $r.Text.ForeColor = C $script:T.Fg;    $r.Text.Font = $script:F.Body }
    default   { $r.Glyph.Text = $script:G.Todo;   $r.Glyph.ForeColor = C $script:T.Line;   $r.Text.ForeColor = C $script:T.Dim;   $r.Text.Font = $script:F.Body }
  }
}

function Show-Restart([scriptblock]$OnRestart, [scriptblock]$OnLater) {
  Clear-Screen
  [void](Add-Title (W 'rs.title'))
  [void](Add-Label (W 'rs.a'))
  [void](Add-Label (W 'rs.b'))
  [void](Add-Label (W 'rs.c') -Color $script:T.Dim)
  [void](Add-BarButton (W 'rs.now') $OnRestart -Primary)
  [void](Add-BarButton (W 'rs.later') $OnLater)
  Complete-Screen
}

# Tailscale: @{ Installed; SignedIn; Login } from Get-TailscaleInfo, or $null when not looked at.
# Awake: whether "keep this PC awake while it is plugged in" starts ticked.
function Show-PhoneChoice($Tailscale, [scriptblock]$OnYes, [scriptblock]$OnNotNow, [bool]$Awake = $true) {
  Clear-Screen
  [void](Add-Title (W 'ph.title'))
  [void](Add-Label (W 'ph.intro'))
  $yesTitle = W 'ph.yes.install'
  $yesLine = W 'ph.yes.line.new'
  if ($Tailscale -and $Tailscale.Installed) {
    $found = [string][char]0x2713 + '  ' + (W 'ph.found')
    if ($Tailscale.SignedIn) { $found += (W 'ph.signed') }
    [void](Add-Label $found -Color $script:T.Green)
    $yesTitle = W 'ph.yes.use'
    if ($Tailscale.SignedIn) { $yesLine = W 'ph.yes.line.in' }
    else { $yesLine = W 'ph.yes.line.out' }
  } else {
    [void](Add-Label (W 'ph.none') -Color $script:T.Dim)
  }
  Add-Gap 4
  $script:AwakeBox = Add-Check (W 'ph.awake') $Awake 16
  $yes = Add-Choice $yesTitle $yesLine $OnYes -Primary
  [void](Add-Choice (W 'ph.no') (W 'ph.no.line') $OnNotNow)
  $yes.Select()
  Complete-Screen
}

function Show-Waiting([string]$Text, [string]$Url, [scriptblock]$OnOpenAgain) {
  Clear-Screen
  [void](Add-Title (W 'wt.title'))
  [void](Add-Label $Text)
  $script:WaitLabel = Add-Label ((W 'wt.waiting') + '...') $script:F.Small $script:T.Dim 0
  if ($Url) { [void](Add-BarButton (W 'wt.again') $OnOpenAgain) }
  Set-BarLink (W 'log.show') { Open-Log }
  Complete-Screen
}

# Result: @{ What; Advice; Title; Detail } from the engine. What is a sentence a person can read;
# Detail is whatever the tools printed, kept out of sight under a "Details" link (and in the log).
function Show-Failed($Result, [scriptblock]$OnRetry, [scriptblock]$OnSaveLog, [scriptblock]$OnClose, [switch]$Expanded) {
  Clear-Screen
  [void](Add-Title (W 'fail.title'))
  if ($Result.Title) { [void](Add-Label (W 'fail.at' ([string]$Result.Title)) $script:F.Small $script:T.Dim 14) }
  [void](Add-Label (W 'fail.what.h') $script:F.Strong $script:T.Red 4)
  [void](Add-Label ([string]$Result.What) -After 16)
  [void](Add-Label (W 'fail.do.h') $script:F.Strong $script:T.White 4)
  [void](Add-Label ([string]$Result.Advice) -After 16)
  [void](Add-Label (W 'fail.keep') -Color $script:T.Dim -After 10)
  $detail = ([string]$Result.Detail).Trim()
  if ($detail) {
    if ($detail.Length -gt 4000) { $detail = $detail.Substring(0, 4000) + '...' }
    $box = New-Object Windows.Forms.TextBox
    $box.Multiline = $true; $box.ReadOnly = $true; $box.ScrollBars = [Windows.Forms.ScrollBars]::Vertical
    $box.BorderStyle = [Windows.Forms.BorderStyle]::FixedSingle
    $box.BackColor = C $script:T.Panel; $box.ForeColor = C $script:T.Fg; $box.Font = $script:F.Small
    $box.Text = ($detail -replace "`r?`n", "`r`n")
    $box.Width = S $script:Inner; $box.Height = S 84
    $box.Margin = New-Object Windows.Forms.Padding(0, 0, 0, (S 8))
    $box.Visible = [bool]$Expanded
    $l = New-Object Windows.Forms.LinkLabel
    $l.AutoSize = $true; $l.Font = $script:F.Body
    $l.LinkColor = C $script:T.Teal; $l.ActiveLinkColor = C $script:T.TealHover; $l.VisitedLinkColor = C $script:T.Teal
    $l.Text = $(if ($Expanded) { W 'fail.details.hide' } else { W 'fail.details' })
    $l.Margin = New-Object Windows.Forms.Padding(0, 0, 0, (S 6))
    $l.Tag = $box
    $l.Add_LinkClicked({ $b = $this.Tag; $b.Visible = -not $b.Visible; $this.Text = $(if ($b.Visible) { W 'fail.details.hide' } else { W 'fail.details' }) })
    $script:Body.Controls.Add($l)
    $script:Body.Controls.Add($box)
  }
  [void](Add-BarButton (W 'fail.retry') $OnRetry -Primary)
  [void](Add-BarButton (W 'fail.save') $OnSaveLog)
  Set-BarLink (W 'fail.close') $OnClose
  Complete-Screen
}

# The one-time code, big; or, if the code could not be read out of what fleet-serve printed,
# what it printed, so the person still has it.
function Add-Code($Result, [int]$Indent) {
  if ($Result.Code) { [void](Add-Copyable ([string]$Result.Code) $script:F.Code $script:T.White 10 $Indent); return }
  $t = Add-Copyable ([string]$Result.Printed) $script:F.Mono $script:T.White 10 $Indent
  $t.Multiline = $true; $t.Height = S 90
}
# The wait between this PC's code and the phone's, after Yes (Invoke-Finish): $Pc is
# @{ Code; Printed; Linked } for this PC, whose browser setup has just opened at the tailnet
# address; Linked when the link it opened carries the code (Get-PairLink).
function Show-PcWaiting($Pc, [scriptblock]$OnOpenAgain, [scriptblock]$OnSkip) {
  Clear-Screen
  [void](Add-Title (W 'pw.title'))
  [void](Add-Label (W 'pw.pc') $script:F.Strong $script:T.White 4)
  $say = W 'pw.say'
  if ($Pc.Linked) { $say = W 'pw.say.linked' }
  [void](Add-Label $say -After 8)
  Add-Code $Pc 0
  $script:WaitText = W 'pw.wait'
  $script:WaitLabel = Add-Label ($script:WaitText + '...') $script:F.Small $script:T.Dim 22
  [void](Add-Label (W 'pw.phone') $script:F.Strong $script:T.White 4)
  [void](Add-Label (W 'pw.phone.soon') -Color $script:T.Dim)
  [void](Add-BarButton (W 'pw.open') $OnOpenAgain)
  Set-BarLink (W 'pw.skip') $OnSkip
  $script:PcWaiting = $true
  Complete-Screen
}
# The phone's pairing QR (Get-PairQr), drawn module by module: black on white with its quiet zone,
# a whole number of pixels per module so none is smeared across two by scaling, and at most
# S(180) across. $Rows are strings of 1 (dark) and 0, top to bottom. screens.ps1 reads the
# window's pixels back against the rows, through the Tag.
function New-QrPicture($Rows, [int]$Quiet) {
  $n = @($Rows).Count
  $side = $n + 2 * $Quiet
  $m = [int][math]::Max(3, [math]::Floor((S 180) / $side))
  $bmp = New-Object Drawing.Bitmap(($side * $m), ($side * $m))
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.Clear([Drawing.Color]::White)
  for ($y = 0; $y -lt $n; $y++) {
    $r = [string]$Rows[$y]
    for ($x = 0; $x -lt $n; $x++) {
      if ($r[$x] -eq [char]'1') { $g.FillRectangle([Drawing.Brushes]::Black, [int](($Quiet + $x) * $m), [int](($Quiet + $y) * $m), $m, $m) }
    }
  }
  $g.Dispose()
  $p = New-Object Windows.Forms.PictureBox
  $p.Image = $bmp; $p.Size = $bmp.Size
  $p.SizeMode = [Windows.Forms.PictureBoxSizeMode]::Normal
  $p.AccessibleName = (W 'qr.name')
  $p.AccessibleRole = [Windows.Forms.AccessibleRole]::Graphic
  $p.Margin = New-Object Windows.Forms.Padding(0)
  $p.Tag = @{ Module = $m; Quiet = $Quiet; Rows = @($Rows) }
  return $p
}
# Two columns: what to do on the left, the QR on the right, where a phone app's own pairing
# screen puts it. The labels $Fill adds go in the left column, as wide as the body less the QR.
function Add-QrRow($Rows, [int]$Quiet, [scriptblock]$Fill) {
  $pic = New-QrPicture $Rows $Quiet
  $gap = 24
  $row = New-Object Windows.Forms.FlowLayoutPanel
  $row.FlowDirection = [Windows.Forms.FlowDirection]::LeftToRight; $row.WrapContents = $false
  $row.AutoSize = $true; $row.AutoSizeMode = [Windows.Forms.AutoSizeMode]::GrowAndShrink
  $row.Margin = New-Object Windows.Forms.Padding(0, 0, 0, (S 14))
  $col = New-Object Windows.Forms.FlowLayoutPanel
  $col.FlowDirection = [Windows.Forms.FlowDirection]::TopDown; $col.WrapContents = $false
  $col.AutoSize = $true; $col.AutoSizeMode = [Windows.Forms.AutoSizeMode]::GrowAndShrink
  $inner = $script:Inner - [int][math]::Ceiling($pic.Width / $script:Scale) - $gap
  $col.MinimumSize = [Drawing.Size]::new((S $inner), 0)
  $col.Margin = New-Object Windows.Forms.Padding(0, 0, (S $gap), 0)
  $body = $script:Body; $wide = $script:Inner
  $script:Body = $col; $script:Inner = $inner
  try { & $Fill } finally { $script:Body = $body; $script:Inner = $wide }
  $row.Controls.Add($col); $row.Controls.Add($pic)
  $script:Body.Controls.Add($row)
  $script:QrPicture = $pic
}
# Result: @{ Mode = phone|local; Url; Code; Printed; Linked; PcState; QrQuiet; QrRows } from
# Invoke-Finish. PcState, after Yes: made or had (this PC signs in at the tailnet address),
# skipped, or expired. QrRows, when there are any, are the phone's pairing QR for Code.
# OnNewCode: the "New code" button, a fresh code without running setup again.
function Show-Done($Result, [scriptblock]$OnDone, [scriptblock]$OnSecondary, [scriptblock]$OnNewCode) {
  Clear-Screen
  if (-not $OnNewCode) { $OnNewCode = { } }
  $back = W 'dn.back'
  if ($Result.Mode -eq 'phone') {
    [void](Add-Title (W 'dn.title'))
    [void](Add-Label (W 'dn.next') $script:F.Strong $script:T.White 14)
    [void](Add-Label (W 'pw.pc') $script:F.Strong $script:T.White 4)
    $pc = [string][char]0x2713 + '  ' + (W 'dn.pc.made') + ' ' + $back
    if ($Result.PcState -eq 'skipped') { $pc = (W 'dn.pc.skipped') + ' ' + $back }
    elseif ($Result.PcState -eq 'expired') { $pc = (W 'dn.pc.expired') + ' ' + $back }
    [void](Add-Label $pc -After 14)
    $qr = @($Result.QrRows | Where-Object { $_ })
    if ($qr.Count -and $Result.Code) {
      # Scanning is the way; the address and the code stay on screen for a phone that cannot.
      Add-QrRow $qr ([int]$Result.QrQuiet) {
        [void](Add-Label (W 'dn.phone.h') $script:F.Strong $script:T.White 8)
        [void](Add-Label (W 'dn.step1') -After 10)
        [void](Add-Label (W 'dn.step2.qr') -After 0)
      }
      # A code is typed, so it has a line of its own below the sentence: it cannot split at its hyphen.
      [void](Add-Label (W 'dn.cant' ([string]$Result.Url)) -After 2)
      [void](Add-Label ([string]$Result.Code) $script:F.Strong $script:T.White 6)
      [void](Add-Label (W 'dn.once') $script:F.Small $script:T.Dim)
    } else {
      [void](Add-Label (W 'dn.phone.h') $script:F.Strong $script:T.White 8)
      [void](Add-Label (W 'dn.step1') -After 10)
      [void](Add-Label (W 'dn.step2.addr') -After 4)
      [void](Add-Copyable ([string]$Result.Url) $script:F.Mono $script:T.Teal 10 24)
      [void](Add-Label (W 'dn.step3.code') -After 4)
      Add-Code $Result 24
      [void](Add-Label (W 'dn.once') -Color $script:T.Dim)
    }
    [void](Add-BarButton (W 'dn.done') $OnDone -Primary)
    [void](Add-BarButton (W 'dn.copy') $OnSecondary)
    [void](Add-BarButton (W 'dn.newcode') $OnNewCode)
  } else {
    [void](Add-Title (W 'dn.local.title'))
    [void](Add-Label (W 'dn.next') $script:F.Strong $script:T.White 14)
    $say = W 'dn.local.say'
    if ($Result.Linked) { $say = W 'dn.local.say.linked' }
    [void](Add-Label $say -After 8)
    Add-Code $Result 0
    [void](Add-Label (W 'dn.once') -Color $script:T.Dim -After 20)
    [void](Add-Label ($back + ' ' + (W 'dn.local.later')))
    [void](Add-BarButton (W 'dn.done') $OnDone -Primary)
    [void](Add-BarButton (W 'dn.open') $OnSecondary)
    [void](Add-BarButton (W 'dn.newcode') $OnNewCode)
  }
  # The log is asked for after a good run too (docs/windows-installer-test.md ends with sending
  # it), and from here it is one click instead of a folder to find.
  Set-BarLink (W 'log.save') { Save-LogToDesktop $script:BarLink }
  Complete-Screen
}

function Show-Busy([string]$Title, [string]$Text) {
  Clear-Screen
  [void](Add-Title $Title)
  $script:Detail = Add-Label $Text -Color $script:T.Dim
  Complete-Screen
}

# ---- running setup ----------------------------------------------------------------------------
function Write-UiLog([string]$Line) {
  if (-not $script:LogPath) { return }
  $l = ('{0} ui: {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Line) + "`r`n"
  for ($i = 0; $i -lt 10; $i++) { try { [IO.File]::AppendAllText($script:LogPath, $l, (New-Object Text.UTF8Encoding $false)); return } catch { Start-Sleep -Milliseconds 50 } }
}
function Open-Log { if ($script:LogPath -and (Test-Path -LiteralPath $script:LogPath)) { Start-Process -FilePath 'notepad.exe' -ArgumentList ('"{0}"' -f $script:LogPath) } }
function Save-LogToDesktop($Button) {
  try {
    $dest = Join-Path ([Environment]::GetFolderPath('Desktop')) ('ghostfleet-setup-log-{0}.txt' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Copy-Item -LiteralPath $script:LogPath -Destination $dest -Force
    $Button.Text = (W 'log.saved') + ' ' + [string][char]0x2713
    $Button.Enabled = $false
    Write-UiLog "log saved to $dest"
  } catch {
    $Button.Text = (W 'log.failed')
  }
}
function Open-InBrowser([string]$Url) { if ($Url) { Start-Process -FilePath (Join-Path $env:windir 'explorer.exe') -ArgumentList ('"{0}"' -f $Url) } }
# This PC's page again, from a button: with the code only while it can still be used
# (Get-ReopenUrl). If that cannot be asked, what setup opened.
function Open-PcPage([string]$Url, [string]$Link) {
  $to = $Link
  try { $script:Ctx.State = Read-SetupState $script:Ctx; $to = Get-ReopenUrl $script:Ctx $Url $Link }
  catch { Write-UiLog "reopen: $($_.Exception.Message)" }
  Open-InBrowser $to
}

function Start-Phase([string]$Phase) {
  $script:Phase = $Phase
  $script:States = @{}
  $script:EventsPath = Join-Path $script:RunDir ('events-{0}-{1}.jsonl' -f $Phase, (Get-Date -Format 'HHmmssfff'))
  [IO.File]::WriteAllText($script:EventsPath, '')
  $script:EventsPos = 0L
  $script:GotResult = $false
  Write-UiLog "starting $Phase"
  switch ($Phase) {
    'core'         { $script:PhaseTitle = W 'ph.run.core'; Show-Progress $script:PhaseTitle (Get-PhaseSteps 'core') $script:States (W 'd.checking') }
    'phone'        { $script:PhaseTitle = W 'ph.run.phone'; Show-Progress $script:PhaseTitle (Get-PhaseSteps 'phone') $script:States (W 'd.checking') }
    'finish-local' { $script:PhaseTitle = W 'ph.run.finish'; Show-Busy $script:PhaseTitle (W 'd.code.pc') }
    'finish-phone' { $script:PhaseTitle = W 'ph.run.finish'; Show-Busy $script:PhaseTitle (W 'd.code.phone') }
    'new-code'     { $script:PhaseTitle = W 'ph.run.finish'; Show-Busy $script:PhaseTitle (W 'd.code.new') }
  }
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = Join-Path $env:windir 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $psi.Arguments = ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -Phase {1} -Events "{2}" -Log "{3}"' -f (Join-Path $PSScriptRoot 'Run.ps1'), $Phase, $script:EventsPath, $script:LogPath)
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $script:Worker = [Diagnostics.Process]::Start($psi)
  $script:Timer.Start()
}
function Read-NewEvents {
  $out = New-Object Collections.ArrayList
  $fs = [IO.File]::Open($script:EventsPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
  try {
    $len = $fs.Length - $script:EventsPos
    if ($len -le 0) { return ,$out }
    [void]$fs.Seek($script:EventsPos, [IO.SeekOrigin]::Begin)
    $buf = New-Object byte[] $len
    $n = $fs.Read($buf, 0, $len)
    $last = [Array]::LastIndexOf($buf, [byte]10, $n - 1)
    if ($last -lt 0) { return ,$out }
    $script:EventsPos += ($last + 1)
    $text = (New-Object Text.UTF8Encoding $false).GetString($buf, 0, $last + 1)
    foreach ($line in ($text -split "`n")) {
      if ($line.Trim()) { try { [void]$out.Add(($line | ConvertFrom-Json)) } catch { Write-UiLog "unreadable event, $($line.Length) characters" } }
    }
  } finally { $fs.Close() }
  return ,$out
}
function Get-Field($o, [string]$Name) { if (Test-Prop $o $Name) { return $o.$Name } return $null }
function On-Tick {
  foreach ($e in (Read-NewEvents)) { On-Event $e }
  if (-not $script:GotResult -and $script:Worker -and $script:Worker.HasExited) {
    # Anything it wrote on the way out is read once more before deciding it said nothing.
    foreach ($e in (Read-NewEvents)) { On-Event $e }
    if (-not $script:GotResult) {
      $script:Timer.Stop()
      Write-UiLog "worker for $($script:Phase) exited ($($script:Worker.ExitCode)) without a result"
      Show-FailedNow @{ Title = $script:PhaseTitle; What = (W 'fail.worker'); Advice = (W 'fail.worker.do'); Detail = "The setup worker exited ($($script:Worker.ExitCode)) without a result." }
    }
  }
  if ($script:WaitLabel) {
    $dots = '.' * (1 + ([int]((Get-Date).Second) % 3))
    $script:WaitLabel.Text = $script:WaitText + $dots
  }
}
function On-Event($e) {
  $t = Get-Field $e 't'
  switch ($t) {
    'step' {
      $id = [string](Get-Field $e 'id'); $st = [string](Get-Field $e 'state')
      $script:States[$id] = $st
      if (-not $script:Rows.ContainsKey($id) -and ($script:Phase -eq 'core' -or $script:Phase -eq 'phone')) {
        # Back from the browser: the list again, as it stands.
        Show-Progress $script:PhaseTitle (Get-PhaseSteps $script:Phase) $script:States ''
      }
      Set-StepRow $id $st
      if ($st -eq 'running' -and $script:Detail) { $script:Detail.Text = '' }
    }
    'detail' { if ($script:Detail) { $script:Detail.Text = [string](Get-Field $e 'text') } }
    'pc-code' {
      $script:PcUrl = [string](Get-Field $e 'url')
      Write-UiLog "this PC's code is on screen; waiting for its passkey at $($script:PcUrl)"
      # What setup opened, to open again: it may carry the code, so it is never logged.
      $script:PcLink = [string](Get-Field $e 'link')
      Show-PcWaiting @{ Code = [string](Get-Field $e 'code'); Printed = [string](Get-Field $e 'printed'); Linked = [bool](Get-Field $e 'linked') } { Open-PcPage $script:PcUrl $script:PcLink } { Skip-PcPasskey }
    }
    'wait' {
      $script:WaitUrl = [string](Get-Field $e 'url')
      Show-Waiting ([string](Get-Field $e 'text')) $script:WaitUrl { Open-InBrowser $script:WaitUrl }
    }
    'result' {
      $script:GotResult = $true
      $script:Timer.Stop()
      $r = @{}
      foreach ($p in $e.PSObject.Properties) { $r[$p.Name] = $p.Value }
      Write-UiLog "$($script:Phase) result: $($r.Result)"
      On-Result $r
    }
  }
}
# The worker polls for this file between its checks for the passkey (Invoke-Finish), so the
# phone's code follows within a few seconds.
function Skip-PcPasskey {
  try { [IO.File]::WriteAllText($script:Ctx.SkipPcPath, 'skip') } catch { Write-UiLog "skip: $($_.Exception.Message)" }
  Write-UiLog 'skip this PC'
  $script:BarLink.Text = (W 'pw.skipping')
  $script:BarLink.Enabled = $false
}
# No closures in this file: a GetNewClosure() block is bound to a module of its own and cannot see
# the functions defined here. Handlers read $script: state instead; Try again reruns the phase that
# failed, which is still $script:Phase.
function Show-FailedNow($r) {
  Show-Failed $r { Start-Phase $script:Phase } { param($b) Save-LogToDesktop $b } { $script:Form.Close() }
}
function On-Result($r) {
  switch ($r.Result) {
    'failed' { Show-FailedNow $r }
    'reboot' {
      Show-Restart {
        Write-UiLog 'restarting now'
        Start-Process -FilePath (Join-Path $env:windir 'System32\shutdown.exe') -ArgumentList ('/r /t 10 /c "{0}"' -f (W 'rs.shutdown')) -WindowStyle Hidden
        $script:Form.Close()
      } { $script:Form.Close() }
    }
    'done' {
      switch ($script:Phase) {
        'core' {
          $st = Read-SetupState $script:Ctx
          if ($st.Phone -eq 'yes') { Start-Phase 'phone' } else { Show-PhoneQuestion }
        }
        'phone' { Start-Phase 'finish-phone' }
        default {
          # A new code keeps what the first run found about this PC's own passkey.
          if ($script:Phase -eq 'new-code' -and $script:Final -and $script:Final.ContainsKey('PcState') -and -not $r.ContainsKey('PcState')) { $r.PcState = $script:Final.PcState }
          $script:Final = $r
          $sec = { param($b) [Windows.Forms.Clipboard]::SetText([string]$script:Final.Url); $b.Text = (W 'copied') + ' ' + [string][char]0x2713 }
          if ($r.Mode -ne 'phone') { $sec = { Open-PcPage ([string]$script:Final.Url) ([string]$script:Final.OpenLink) } }
          Show-Done $r { $script:Form.Close() } $sec { param($b) $b.Enabled = $false; Start-Phase 'new-code' }
        }
      }
    }
  }
}
function Set-PhoneChoice([string]$Choice) {
  $script:Ctx.State = Read-SetupState $script:Ctx
  $script:Ctx.State.Phone = $Choice
  Save-SetupState $script:Ctx
  $awake = 'no'
  if ($script:AwakeBox -and $script:AwakeBox.Checked) { $awake = 'yes' }
  $script:Ctx.State.Awake = $awake
  Save-SetupState $script:Ctx
  Write-UiLog "phone: $Choice, keep awake: $awake"
}
function Show-PhoneQuestion {
  $ts = $null
  try { $ts = Get-TailscaleInfo $script:Ctx } catch { Write-UiLog "tailscale status: $($_.Exception.Message)" }
  Show-PhoneChoice $ts { Set-PhoneChoice 'yes'; Start-Phase 'phone' } { Set-PhoneChoice 'not-now'; Start-Phase 'finish-local' } ($script:Ctx.State.Awake -ne 'no')
}

# The first screen: what can stop the install, asked before anything is downloaded. Nothing in
# the way goes on to the welcome screen; something does, to a screen that says what and what to do,
# and asks again on the button (the person fixes it and does not have to open the installer again).
function Start-Preflight {
  Show-Busy (W 'pf.checking.title') (W 'pf.checking.text')
  [Windows.Forms.Application]::DoEvents()
  $problems = @()
  try { $problems = @(Get-PcCheck $script:Ctx) } catch { Write-UiLog "pc check: $($_.Exception.Message)" }
  if ($problems.Count) {
    Write-UiLog ('pc check: in the way: ' + ((@($problems | ForEach-Object { $_.Id })) -join ', '))
    Show-Preflight $problems { Start-Preflight } { $script:Form.Close() }
    return
  }
  Write-UiLog 'pc check: nothing in the way'
  Show-Welcome 'first' { param($b) $b.Enabled = $false; Start-Phase 'core' } { $script:Form.Close() }
}

function Start-SetupUi([switch]$Resume) {
  $root = Join-Path $env:LOCALAPPDATA 'ghostfleet'
  $script:RunDir = Join-Path $root 'setup'
  [IO.Directory]::CreateDirectory($script:RunDir) | Out-Null
  [IO.Directory]::CreateDirectory((Join-Path $root 'logs')) | Out-Null
  $script:LogPath = Join-Path $root ('logs\setup-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
  $appDir = Split-Path -Parent $PSScriptRoot
  $script:Ctx = New-SetupContext -AppDir $appDir -Sys (New-RealSys -LogPath $script:LogPath)
  $commit = [string]$script:Ctx.Build.commit
  if ($commit.Length -gt 7) { $commit = $commit.Substring(0, 7) }
  $build = 'ghostfleet {0} ({1})' -f $script:Ctx.Build.version, $commit
  $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
  Write-UiLog ("start: {0}, resume={1}, Windows {2} build {3}.{4}, PowerShell {5}" -f $build, [bool]$Resume, $cv.DisplayVersion, $cv.CurrentBuildNumber, $cv.UBR, $PSVersionTable.PSVersion)

  $form = New-SetupForm $build
  $script:Timer = New-Object Windows.Forms.Timer
  $script:Timer.Interval = 300
  $script:Timer.Add_Tick({ try { On-Tick } catch { Write-UiLog "tick: $($_ | Out-String)" } })
  $form.Add_FormClosing({
    if ($script:Worker -and -not $script:Worker.HasExited) {
      $q = W 'q.work'
      if ($script:PcWaiting) { $q = W 'pw.q.skip' }
      $a = [Windows.Forms.MessageBox]::Show($script:Form, $q, (W 'win.title'), 'YesNo', 'Warning')
      if ($a -ne [Windows.Forms.DialogResult]::Yes) { $_.Cancel = $true; return }
      Write-UiLog 'stopped by the person while working'
      Start-Process -FilePath (Join-Path $env:windir 'System32\taskkill.exe') -ArgumentList "/PID $($script:Worker.Id) /T /F" -WindowStyle Hidden -Wait
    }
  })

  $script:Resuming = [bool]$Resume
  $state = $script:Ctx.State
  if ($Resume -or $state.ResumePending) { Complete-Resume $script:Ctx }
  $script:WelcomeMode = 'first'
  if ($state.LinuxUser -and $state.Phone -eq 'not-now') { $script:WelcomeMode = 'add-phone' }
  elseif ($state.LinuxUser -and $state.Phone -eq 'yes') { $script:WelcomeMode = 'repair' }
  $form.Add_Shown({
    $script:Form.Activate()
    if ($script:Resuming) { Start-Phase 'core'; return }
    if ($script:WelcomeMode -eq 'first') { Start-Preflight; return }
    Show-Welcome $script:WelcomeMode { param($b) $b.Enabled = $false; Start-Phase 'core' } { $script:Form.Close() }
  })
  [void]$form.ShowDialog()
  $script:Timer.Stop()
  foreach ($f in @(Get-ChildItem -LiteralPath $script:RunDir -Filter 'events-*.jsonl' -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $f.FullName -Force -ErrorAction SilentlyContinue }
}

if ($env:GF_UI_NO_MAIN -ne '1') {
  try { Start-SetupUi -Resume:$Resume }
  catch {
    $msg = $_.Exception.Message
    try { Write-UiLog "fatal: $($_ | Out-String)" } catch {}
    # The words may be what failed to load, so this one box can speak English without them.
    $head = 'ghostfleet setup could not start. Close it and open the installer again.'; $more = 'Details:'; $ttl = 'ghostfleet setup'
    try { $head = W 'fail.fatal'; $more = W 'fail.fatal.details'; $ttl = W 'win.title' } catch {}
    [void][Windows.Forms.MessageBox]::Show($head + "`n`n" + $more + "`n" + $msg, $ttl, 'OK', 'Error')
  }
}
