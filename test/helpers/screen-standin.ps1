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
#
# -Twins opens windows that share a title, each kind a person could meet, and writes their handles to
# twins.json: "Stand-in messages" three times (shown; shown and then cloaked, as DWM keeps a Store app's
# content while the app is suspended; never shown), "Stand-in messages - archive" beside them, three
# real "Stand-in notes" (the third minimized) whose Guardar writes notes-<n>.txt, and two frames of the
# class a Store app is drawn in (ApplicationFrameWindow): "Stand-in store app" and "Stand-in paused app".
# -Content, in a second process as a Store app's content is, opens that content (Windows.UI.Core.CoreWindow)
# and writes content.json: in the first frame, as its child with a button "Abrir"; at the top level under
# the same title, shown, as an app's content can be for a moment beside its frame; and at the top level
# under the second frame's title, cloaked, as a suspended app's is. -Minimize minimizes one window.
param([Parameter(Mandatory = $true)][string]$Out, [switch]$Cover, [switch]$Twins, [switch]$Content, [long]$Frame = 0, [long]$Minimize = 0)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$utf8 = New-Object System.Text.UTF8Encoding($false)

if ($Twins -or $Content -or $Minimize) {
  # Windows of a class that is not a Windows Forms one, made the way any program makes a window.
  Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StandinWindows
{
    public delegate IntPtr WndProc(IntPtr h, uint m, IntPtr w, IntPtr l);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct WNDCLASSEX { public uint cbSize; public uint style; public WndProc lpfnWndProc; public int cbClsExtra; public int cbWndExtra; public IntPtr hInstance; public IntPtr hIcon; public IntPtr hCursor; public IntPtr hbrBackground; public string lpszMenuName; public string lpszClassName; public IntPtr hIconSm; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern ushort RegisterClassEx(ref WNDCLASSEX c);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateWindowEx(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    // Unicode, as the class and the window are: the default (DefWindowProcA) reads a wide title as an
    // ANSI one and stops at its first character, and the window was called "S".
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DefWindowProc(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string n);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int v, int size);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
    // Kept for as long as the windows live: a delegate the collector took would leave Windows calling nothing.
    static readonly WndProc proc = Default;
    static readonly Dictionary<string, bool> made = new Dictionary<string, bool>();
    static IntPtr Default(IntPtr h, uint m, IntPtr w, IntPtr l) { return DefWindowProc(h, m, w, l); }
    public static IntPtr Make(string cls, string title, uint style, int x, int y, int w, int h, long parent)
    {
        IntPtr inst = GetModuleHandle(null);
        if (cls != "BUTTON" && !made.ContainsKey(cls))
        {
            WNDCLASSEX c = new WNDCLASSEX();
            c.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
            c.lpfnWndProc = proc;
            c.hInstance = inst;
            c.hbrBackground = new IntPtr(6);   // COLOR_WINDOW + 1
            c.lpszClassName = cls;
            if (RegisterClassEx(ref c) == 0) throw new Exception("RegisterClassEx " + cls + ": " + Marshal.GetLastWin32Error());
            made[cls] = true;
        }
        IntPtr hw = CreateWindowEx(0, cls, title, style, x, y, w, h, new IntPtr(parent), IntPtr.Zero, inst, IntPtr.Zero);
        if (hw == IntPtr.Zero) throw new Exception("CreateWindowEx " + cls + ": " + Marshal.GetLastWin32Error());
        return hw;
    }
    // DWMWA_CLOAK: a program may cloak its own top-level window, and DWM then draws it nowhere.
    public static int Cloak(IntPtr h) { int on = 1; return DwmSetWindowAttribute(h, 13, ref on, 4); }
    public static bool Minimize(long h) { return ShowWindowAsync(new IntPtr(h), 6 /* SW_MINIMIZE */); }
}
'@
}
$WS_TOP = 0x10CF0000     # WS_OVERLAPPEDWINDOW | WS_VISIBLE
$WS_KID = 0x50000000     # WS_CHILD | WS_VISIBLE

if ($Minimize) { [void][StandinWindows]::Minimize($Minimize); return }

if ($Twins) {
  function Win([string]$title, [int]$x, [int]$y, [int]$w, [int]$h) {
    $f = New-Object System.Windows.Forms.Form
    $f.Text = $title
    $f.StartPosition = 'Manual'
    $f.Location = New-Object System.Drawing.Point($x, $y)
    $f.Size = New-Object System.Drawing.Size($w, $h)
    return $f
  }
  $messages = Win 'Stand-in messages' 20 470 300 140
  $messages.Show()
  $cloaked = Win 'Stand-in messages' 340 470 300 140
  $cloaked.Show()
  $hidden = Win 'Stand-in messages' 20 470 300 140
  $hiddenHandle = $hidden.Handle        # made, never shown
  $archive = Win 'Stand-in messages - archive' 20 620 300 120
  $archive.Show()
  $notes = @()
  foreach ($n in 1..3) {
    $f = Win 'Stand-in notes' 560 (40 + ($n - 1) * 220) 380 200
    $g = New-Object System.Windows.Forms.Button
    $g.Text = 'Guardar'
    $g.Location = New-Object System.Drawing.Point(16, 16)
    $g.Size = New-Object System.Drawing.Size(110, 36)
    $file = Join-Path $Out ('notes-' + $n + '.txt')
    $g.Add_Click({ [System.IO.File]::WriteAllText($file, ('notes-' + $n)) }.GetNewClosure())
    $f.Controls.Add($g)
    $e = New-Object System.Windows.Forms.Button
    $e.Text = 'Emitir'
    $e.Location = New-Object System.Drawing.Point(140, 16)
    $e.Size = New-Object System.Drawing.Size(110, 36)
    $e.Add_Click({ [System.IO.File]::WriteAllText((Join-Path $Out 'notes-emitted.txt'), 'emitted') })
    $f.Controls.Add($e)
    if ($n -eq 3) { $f.WindowState = 'Minimized' }
    $f.Show()
    $notes += $f
  }
  $store = [StandinWindows]::Make('ApplicationFrameWindow', 'Stand-in store app', $WS_TOP, 40, 40, 460, 260, 0)
  $paused = [StandinWindows]::Make('ApplicationFrameWindow', 'Stand-in paused app', $WS_TOP, 40, 320, 400, 200, 0)
  [System.Windows.Forms.Application]::DoEvents()
  $cloakedBy = [StandinWindows]::Cloak($cloaked.Handle)
  [System.Windows.Forms.Application]::DoEvents()
  $j = '{"pid":' + $PID + ',"messages":' + $messages.Handle.ToInt64() + ',"cloaked":' + $cloaked.Handle.ToInt64() + ',"cloakHr":' + $cloakedBy +
       ',"hidden":' + $hiddenHandle.ToInt64() + ',"archive":' + $archive.Handle.ToInt64() +
       ',"notes":[' + (($notes | ForEach-Object { $_.Handle.ToInt64() }) -join ',') + '],"frame":' + $store.ToInt64() + ',"paused":' + $paused.ToInt64() + '}'
  [System.IO.File]::WriteAllText((Join-Path $Out 'twins.json'), $j)
  [System.Windows.Forms.Application]::Run()
  return
}

if ($Content) {
  $child = [StandinWindows]::Make('Windows.UI.Core.CoreWindow', 'Stand-in store app', $WS_KID, 0, 0, 440, 220, $Frame)
  $null = [StandinWindows]::Make('BUTTON', 'Abrir', $WS_KID, 16, 16, 110, 36, $child.ToInt64())
  $top = [StandinWindows]::Make('Windows.UI.Core.CoreWindow', 'Stand-in store app', $WS_TOP, 520, 620, 200, 100, 0)
  $sleeping = [StandinWindows]::Make('Windows.UI.Core.CoreWindow', 'Stand-in paused app', $WS_TOP, 40, 320, 400, 200, 0)
  $hr = [StandinWindows]::Cloak($sleeping)
  [System.Windows.Forms.Application]::DoEvents()
  [System.IO.File]::WriteAllText((Join-Path $Out 'content.json'),
    ('{"pid":' + $PID + ',"child":' + $child.ToInt64() + ',"top":' + $top.ToInt64() + ',"sleeping":' + $sleeping.ToInt64() + ',"cloakHr":' + $hr + '}'))
  [System.Windows.Forms.Application]::Run()
  return
}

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
