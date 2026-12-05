# test/helpers/screen-standin.ps1 - a stand-in for a Windows desktop accounting app, for the
# windows-latest job (test/helpers/screen-windows-check.mjs).
#
# What the ghost's screen meets in a legacy app, and nothing more: fields with names, a password
# field, a "Guardar" that writes what the fields say, an "Emitir" that writes that it issued, and a
# button with no name at all. Each button leaves a file behind when it runs, so a row can tell a
# click that happened from one that was only reported.
param([Parameter(Mandatory = $true)][string]$Out)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Stand-in invoices'
$form.ClientSize = New-Object System.Drawing.Size(420, 300)
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(120, 140)
$form.TopMost = $true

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

function Button([string]$text, [int]$x, [scriptblock]$onClick) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = $text
  $b.Location = New-Object System.Drawing.Point($x, 150)
  $b.Size = New-Object System.Drawing.Size(110, 36)
  $b.Add_Click($onClick)
  $form.Controls.Add($b)
  return $b
}
$null = Button 'Guardar' 16 {
  # The password field by its length only: the row proves it arrived without writing it anywhere.
  # UTF-8 without a byte-order mark, which [Text.Encoding]::UTF8 would put at the front.
  [System.IO.File]::WriteAllText((Join-Path $Out 'saved.txt'), ('cliente=' + $cliente.Text + ';monto=' + $monto.Text + ';clave=' + $clave.Text.Length), (New-Object System.Text.UTF8Encoding($false)))
}
$null = Button 'Emitir' 140 {
  [System.IO.File]::WriteAllText((Join-Path $Out 'emitted.txt'), 'emitted')
}
# No text and no accessible name: what a legacy app's icon-only button looks like to UI Automation.
$blank = Button '' 264 {
  [System.IO.File]::WriteAllText((Join-Path $Out 'unnamed.txt'), 'unnamed')
}
$blank.BackColor = [System.Drawing.Color]::SteelBlue

$form.Add_Shown({ $form.Activate(); [System.IO.File]::WriteAllText((Join-Path $Out 'ready.txt'), [string]$PID) })
[System.Windows.Forms.Application]::Run($form)
