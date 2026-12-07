# test/helpers/screen-standin.ps1 - a stand-in for a Windows desktop accounting app, for the
# windows-latest job (test/helpers/screen-windows-check.mjs).
#
# What the ghost's screen meets in a legacy app, and nothing more: fields with names, a password
# field, a "Guardar" that writes what the fields say, an "Emitir" that writes that it issued, a
# button with no name at all, and "Marcar", a surface the app draws itself that answers only a real
# mouse: it acts on a button-down only when Windows says the left button IS down (Control.MouseButtons
# reads GetKeyState), which a posted message never makes true, and it offers no pattern. It is how the
# check forces every way in the background to fail, so the ghost has to ask for the person's mouse.
# "Minimizar" minimizes the window, for the row that has the ghost open it again behind the others.
# Each action leaves a file behind, so a row can tell one that happened from one that was reported.
#
# -Cover opens a second window instead: one flat colour over the stand-in, in front, the way the
# person's own work would be while the ghost works behind it.
param([Parameter(Mandatory = $true)][string]$Out, [switch]$Cover)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$utf8 = New-Object System.Text.UTF8Encoding($false)

if ($Cover) {
  $c = New-Object System.Windows.Forms.Form
  $c.Text = 'Stand-in cover'
  $c.StartPosition = 'Manual'
  $c.Location = New-Object System.Drawing.Point(60, 80)
  $c.ClientSize = New-Object System.Drawing.Size(640, 460)
  $c.BackColor = [System.Drawing.Color]::FromArgb(40, 120, 60)
  $c.Add_Shown({ $c.Activate(); [System.IO.File]::WriteAllText((Join-Path $Out 'cover-ready.txt'), [string]$PID) })
  [System.Windows.Forms.Application]::Run($c)
  return
}

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Stand-in invoices'
$form.ClientSize = New-Object System.Drawing.Size(420, 300)
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(120, 140)

function Field([string]$name, [int]$y, [bool]$secret) {
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $name
  $label.Location = New-Object System.Drawing.Point(16, ($y + 3))
  $label.Size = New-Object System.Drawing.Size(80, 20)
  $form.Controls.Add($label)
  $box = New-Object System.Windows.Forms.TextBox
  $box.Name = 'txt' + $name
  $box.AccessibleName = $name
  $box.Location = New-Object System.Drawing.Point(100, $y)
  $box.Size = New-Object System.Drawing.Size(290, 24)
  if ($secret) { $box.UseSystemPasswordChar = $true }
  $form.Controls.Add($box)
  return $box
}
$cliente = Field 'Cliente' 20 $false
$monto = Field 'Monto' 56 $false
$clave = Field 'Clave' 92 $true

function Button([string]$text, [int]$x, [int]$y, [scriptblock]$onClick) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = $text
  $b.Location = New-Object System.Drawing.Point($x, $y)
  $b.Size = New-Object System.Drawing.Size(110, 36)
  $b.Add_Click($onClick)
  $form.Controls.Add($b)
  return $b
}
$null = Button 'Guardar' 16 150 {
  # The password field by its length only: the row proves it arrived without writing it anywhere.
  [System.IO.File]::WriteAllText((Join-Path $Out 'saved.txt'), ('cliente=' + $cliente.Text + ';monto=' + $monto.Text + ';clave=' + $clave.Text.Length), $utf8)
}
$null = Button 'Emitir' 140 150 {
  [System.IO.File]::WriteAllText((Join-Path $Out 'emitted.txt'), 'emitted')
}
# No text and no accessible name: what a legacy app's icon-only button looks like to UI Automation.
$blank = Button '' 264 150 {
  [System.IO.File]::WriteAllText((Join-Path $Out 'unnamed.txt'), 'unnamed')
}
$blank.BackColor = [System.Drawing.Color]::SteelBlue
$null = Button 'Minimizar' 264 200 { $form.WindowState = 'Minimized' }

# A surface the app draws and handles itself. Its accessible name is all UI Automation knows of it:
# no Invoke, no Toggle, no default action, not a Windows button.
$canvas = New-Object System.Windows.Forms.Panel
$canvas.AccessibleName = 'Marcar'
$canvas.AccessibleRole = 'Graphic'
$canvas.Location = New-Object System.Drawing.Point(16, 200)
$canvas.Size = New-Object System.Drawing.Size(234, 80)
$canvas.BackColor = [System.Drawing.Color]::Goldenrod
$canvas.Add_MouseDown({
  param($s, $e)
  if (([System.Windows.Forms.Control]::MouseButtons -band [System.Windows.Forms.MouseButtons]::Left) -ne 0) {
    [System.IO.File]::WriteAllText((Join-Path $Out 'marked.txt'), 'marked')
  } else {
    [System.IO.File]::AppendAllText((Join-Path $Out 'posted.txt'), "a button-down with no button down`n")
  }
})
$form.Controls.Add($canvas)

$form.Add_Shown({ $form.Activate(); [System.IO.File]::WriteAllText((Join-Path $Out 'ready.txt'), [string]$PID) })
[System.Windows.Forms.Application]::Run($form)
