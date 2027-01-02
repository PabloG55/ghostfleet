// lib/screen/GhostScreen.cs - a ghost's hands and eyes on a Windows desktop, from Windows' own parts.
//
// Compiled when the helper starts (lib/screen/ghost-screen.ps1, Add-Type), so nothing is installed:
// .NET Framework, Windows Forms, GDI+ and UI Automation ship with every Windows 10 and 11. Add-Type in
// Windows PowerShell compiles with the framework's own C# 5 compiler, so this file is C# 5: no
// string interpolation, no `=>` members, no `?.`, no nameof. And it is ASCII only, because
// Get-Content reads a file without a byte-order mark in the machine's ANSI code page: the
// Spanish banner is spelled with \u escapes.
//
// ONE REQUEST PER LINE IN, ONE ANSWER PER LINE OUT (Helper.Serve). Every answer is JSON with every
// character above 0x7e escaped, so no code page between here and WSL can change a name: a
// console's output encoding is the OEM page by default, which turns an accented button name into
// a different one. Nothing the ghost says ever rides the command line; lib/ghost-screen.mjs says why.
//
// THE PERSON'S MOUSE AND KEYBOARD STAY THEIRS. A press is made in the background first (`bg`): by
// what the app offers through UI Automation (Invoke, Toggle, SelectionItem, ExpandCollapse, Value,
// and the old accessibility default action, through oleacc, since managed UI Automation has no
// pattern for it), or by a message to the window (BM_CLICK, WM_SETTEXT, EM_REPLACESEL, mouse and key
// messages at the window's own coordinates). None of them moves the cursor or the focus, and each one
// is read again after: `done` when the window changed, `none` when it surely did nothing, `unclear`
// when it was delivered and nothing that can be read moved. SendInput, which IS the person's mouse
// and keyboard, is used only after `watch` foreground, which the ghost asks only once the owner said
// yes.
//
// THREE THREADS. The main one answers requests. The hooks have a thread of their own that does
// nothing but pump messages, because Windows drops a low-level hook whose callback is late, silently,
// and from then on an Esc would not be heard. The banner has the third. Input the hooks see is TOLD
// APART BY ITS INJECTED FLAG, never by idle time: what SendInput sends carries LLMHF_INJECTED /
// LLKHF_INJECTED, and a hand on the mouse does not. While the person's mouse is in use, a move of
// theirs is FOUGHT, not obeyed (the banner turns to an alert, and the cursor goes back where they had
// it after the press), and ONE Esc of theirs stops everything until the ghost's next `watch`.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

namespace GhostScreen
{
    public static class Native
    {
        public const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;
        public const uint LLMHF_INJECTED = 0x1, LLKHF_INJECTED = 0x10;
        public const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
        public const uint MOUSEEVENTF_MOVE = 0x1, MOUSEEVENTF_LEFTDOWN = 0x2, MOUSEEVENTF_LEFTUP = 0x4,
            MOUSEEVENTF_RIGHTDOWN = 0x8, MOUSEEVENTF_RIGHTUP = 0x10, MOUSEEVENTF_ABSOLUTE = 0x8000, MOUSEEVENTF_VIRTUALDESK = 0x4000;
        public const uint KEYEVENTF_EXTENDEDKEY = 0x1, KEYEVENTF_KEYUP = 0x2, KEYEVENTF_UNICODE = 0x4;
        public const int WM_MOUSEMOVE = 0x200, WM_KEYDOWN_LL = 0x100, WM_SYSKEYDOWN_LL = 0x104;
        public const uint WM_ACTIVATE = 0x0006, WM_SETTEXT = 0x000C, WM_GETTEXT = 0x000D, WM_GETTEXTLENGTH = 0x000E,
            WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_CHAR = 0x0102,
            WM_LBUTTONDOWN = 0x0201, WM_LBUTTONUP = 0x0202, WM_LBUTTONDBLCLK = 0x0203, WM_RBUTTONDOWN = 0x0204, WM_RBUTTONUP = 0x0205,
            BM_CLICK = 0x00F5, EM_SETSEL = 0x00B1, EM_REPLACESEL = 0x00C2, SMTO_ABORTIFHUNG = 0x2;
        // What our own SendInput carries in dwExtraInfo, so a hook can count its own input and say it
        // is alive (Helper.Probe). It decides nothing about the person: the injected flag does.
        public static readonly IntPtr MARK = new IntPtr(0x47485354);

        public delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x; public int y; }
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] public struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct KBDLLHOOKSTRUCT { public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
        [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
        [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
        [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
        [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO { public int cbSize; public uint flags; public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture; public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret; public RECT rcCaret; }
        [StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT { public int length; public int flags; public int showCmd; public POINT ptMinPosition; public POINT ptMaxPosition; public RECT rcNormalPosition; }

        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool UnhookWindowsHookEx(IntPtr hhk);
        [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] public static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
        [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG lpMsg);
        [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG lpMsg);
        [DllImport("user32.dll")] public static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string lpModuleName);
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
        [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint affinity);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
        [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);
        [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT p);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int max);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong(IntPtr hWnd, int index);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
        [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT p);
        [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmGetWindowAttributeI(IntPtr hwnd, int attr, out int value, int size);
        [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmGetWindowAttributeR(IntPtr hwnd, int attr, out RECT value, int size);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
        [DllImport("gdi32.dll")] public static extern int CombineRgn(IntPtr dest, IntPtr a, IntPtr b, int mode);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr SendMessageTimeoutS(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam, uint flags, uint timeout, out IntPtr result);
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr SendMessageTimeoutB(IntPtr hWnd, uint Msg, IntPtr wParam, StringBuilder lParam, uint flags, uint timeout, out IntPtr result);
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", SetLastError = true)]
        public static extern IntPtr SendMessageTimeoutI(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
        [DllImport("oleacc.dll")]
        public static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint dwId, ref Guid riid, [MarshalAs(UnmanagedType.IDispatch)] out object ppvObject);
    }

    // -- the person's hand: the hooks, the fight, and their Esc ------------------------------
    public static class Watch
    {
        static Thread thread;
        static uint threadId;
        static IntPtr mouseHook = IntPtr.Zero, keyHook = IntPtr.Zero;
        // Held in static fields: a delegate the garbage collector frees while Windows still calls it
        // is a crash in the middle of somebody's typing.
        static readonly Native.HookProc mouseProc = MouseProc;
        static readonly Native.HookProc keyProc = KeyProc;
        static readonly ManualResetEvent ready = new ManualResetEvent(false);
        public static volatile bool Installed;
        // "" (nothing taken), "background", "foreground" (the person's mouse and keyboard), or
        // "stopped" (the person pressed Esc).
        public static volatile string Mode = "";
        public static volatile bool Paused;
        public static string PausedBy = "";
        public static long Physical, Injected, OursMouse, OursKey, LastPhysicalMs, LastKeyMs, Fought;
        // Where the person's own mouse last was, to put the cursor back there after a press.
        public static int LastX, LastY;
        static int alerted;
        public static string Error = "";

        public static bool Start()
        {
            if (thread != null) return Installed;
            ready.Reset();
            thread = new Thread(Run);
            thread.IsBackground = true;
            thread.Start();
            ready.WaitOne(5000);
            return Installed;
        }
        static void Run()
        {
            threadId = Native.GetCurrentThreadId();
            IntPtr mod = Native.GetModuleHandle(null);
            mouseHook = Native.SetWindowsHookEx(Native.WH_MOUSE_LL, mouseProc, mod, 0);
            int e1 = Marshal.GetLastWin32Error();
            keyHook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, keyProc, mod, 0);
            int e2 = Marshal.GetLastWin32Error();
            Installed = mouseHook != IntPtr.Zero && keyHook != IntPtr.Zero;
            if (!Installed) Error = "SetWindowsHookEx failed (mouse " + e1 + ", keyboard " + e2 + ")";
            ready.Set();
            Native.MSG msg;
            while (Native.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { Native.TranslateMessage(ref msg); Native.DispatchMessage(ref msg); }
            if (mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(mouseHook);
            if (keyHook != IntPtr.Zero) Native.UnhookWindowsHookEx(keyHook);
            Installed = false;
        }
        public static void Stop()
        {
            if (thread == null) return;
            Native.PostThreadMessage(threadId, 0x12 /* WM_QUIT */, IntPtr.Zero, IntPtr.Zero);
            thread.Join(2000);
            thread = null;
        }
        public static void Begin(string mode)
        {
            Paused = false;
            PausedBy = "";
            Interlocked.Exchange(ref alerted, 0);
            Mode = mode;
        }
        // The hook procedures. Public so the self-test can hand one a record of its own: the same
        // procedure, on the path a hand on the mouse or the keyboard takes (Helper "simulate").
        public static IntPtr MouseProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                Native.MSLLHOOKSTRUCT info = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.MSLLHOOKSTRUCT));
                Seen(false, (info.flags & Native.LLMHF_INJECTED) != 0, info.dwExtraInfo, 0, false, info.pt);
            }
            return Native.CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
        }
        public static IntPtr KeyProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                Native.KBDLLHOOKSTRUCT info = (Native.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.KBDLLHOOKSTRUCT));
                int w = wParam.ToInt32();
                Seen(true, (info.flags & Native.LLKHF_INJECTED) != 0, info.dwExtraInfo, (int)info.vkCode,
                     w == Native.WM_KEYDOWN_LL || w == Native.WM_SYSKEYDOWN_LL, new Native.POINT());
            }
            return Native.CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
        }
        // Nothing here may be slow: it runs inside every mouse move and key on the machine.
        static void Seen(bool key, bool injected, IntPtr extra, int vk, bool down, Native.POINT pt)
        {
            if (injected)
            {
                Interlocked.Increment(ref Injected);
                if (extra == Native.MARK) { if (key) Interlocked.Increment(ref OursKey); else Interlocked.Increment(ref OursMouse); }
                return;
            }
            Interlocked.Increment(ref Physical);
            long now = Helper.NowMs();
            Interlocked.Exchange(ref LastPhysicalMs, now);
            if (key) Interlocked.Exchange(ref LastKeyMs, now);
            else { LastX = pt.x; LastY = pt.y; }
            if (Mode != "foreground" || Paused) return;
            if (key)
            {
                // ONE Esc of the person's stops it, at once and for everything.
                if (vk == 0x1B && down)
                {
                    PausedBy = "escape";
                    Paused = true;
                    Mode = "stopped";
                    Banner.Show(Banner.StoppedText(), false, false);
                    Banner.Say(Banner.StoppedText(), 4000);
                }
                return;
            }
            // A move of the person's mouse does not stop the ghost: it is counted, the cursor goes back
            // after the press, and the banner turns to an alert so they see what is happening.
            Interlocked.Increment(ref Fought);
            if (Interlocked.Exchange(ref alerted, 1) == 0) Banner.Show(Banner.AlertText(Helper.GhostName), false, true);
        }
    }

    // -- the banner: topmost, click-through, never focused, and left out of every capture ------
    public sealed class Banner : Form
    {
        static Banner form;
        static Thread thread;
        static readonly ManualResetEvent ready = new ManualResetEvent(false);
        public static bool CaptureExcluded;
        public static volatile bool Alerting;
        static string lastText = "";
        static bool lastAlert;
        readonly Label label;
        System.Windows.Forms.Timer hideTimer;
        static readonly Color Calm = Color.FromArgb(20, 24, 28), Alarm = Color.FromArgb(176, 28, 28);

        public static bool Spanish()
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "es";
        }
        static string Who(string name) { return string.IsNullOrEmpty(name) ? "Ghost" : name; }
        static string In(string where, bool es) { return string.IsNullOrEmpty(where) ? "" : (es ? " en " : " in ") + where; }
        public static string BackgroundText(string name, string where)
        {
            return Spanish()
                ? Who(name) + " est\u00e1 trabajando en segundo plano" + In(where, true)
                : Who(name) + " is working in the background" + In(where, false);
        }
        public static string ForegroundText(string name, string where)
        {
            return Spanish()
                ? Who(name) + " est\u00e1 usando tu mouse y teclado" + In(where, true) + " \u2014 Esc lo detiene"
                : Who(name) + " is using your mouse and keyboard" + In(where, false) + " \u2014 Esc stops it";
        }
        public static string AlertText(string name)
        {
            return Spanish()
                ? Who(name) + " est\u00e1 usando tu mouse \u2014 Esc para detenerlo"
                : Who(name) + " is using your mouse \u2014 Esc to stop it";
        }
        public static string StoppedText()
        {
            return Spanish() ? "Detenido \u2014 la pantalla es tuya" : "Stopped \u2014 the screen is yours";
        }

        Banner()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Calm;
            Opacity = 0.92;
            label = new Label();
            label.Dock = DockStyle.Fill;
            label.ForeColor = Color.White;
            label.TextAlign = ContentAlignment.MiddleCenter;
            label.AutoEllipsis = true;
            label.Font = new Font("Segoe UI", 11f, FontStyle.Bold);
            Controls.Add(label);
            hideTimer = new System.Windows.Forms.Timer();
            hideTimer.Tick += delegate { hideTimer.Stop(); Hide(); };
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                // TOPMOST | TOOLWINDOW | NOACTIVATE | TRANSPARENT | LAYERED: above the app, out of
                // Alt-Tab, never takes the focus from the app the ghost is typing into, and lets a
                // click through to whatever is under it.
                cp.ExStyle |= 0x8 | 0x80 | 0x08000000 | 0x20 | 0x80000;
                return cp;
            }
        }
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            // WDA_EXCLUDEFROMCAPTURE (Windows 10 2004 and later): the banner is not in the ghost's
            // own screenshots. Older Windows refuses it, and Helper.Look hides the banner instead.
            try { CaptureExcluded = Native.SetWindowDisplayAffinity(Handle, 0x11); } catch { CaptureExcluded = false; }
        }

        public static void Start()
        {
            if (thread != null) return;
            ready.Reset();
            thread = new Thread(delegate ()
            {
                form = new Banner();
                IntPtr unused = form.Handle;   // the handle, and with it the display affinity, now
                ready.Set();
                Application.Run();
            });
            thread.IsBackground = true;
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            ready.WaitOne(5000);
        }
        static void OnUi(MethodInvoker f)
        {
            if (form == null) return;
            try { form.BeginInvoke(f); } catch { }
        }
        // Shown at the top of the primary screen; `low` puts it at the bottom instead, for a click
        // whose point would fall under it. `alert` is red: the person's mouse is being fought.
        public static void Show(string text, bool low, bool alert)
        {
            lastText = text; lastAlert = alert; Alerting = alert;
            OnUi(delegate
            {
                form.hideTimer.Stop();
                form.label.Text = text;
                form.BackColor = alert ? Alarm : Calm;
                Rectangle wa = Screen.PrimaryScreen.WorkingArea;
                int w = Math.Min(wa.Width - 20, 720), h = 40;
                form.Bounds = new Rectangle(wa.Left + (wa.Width - w) / 2, low ? wa.Bottom - h - 6 : wa.Top + 6, w, h);
                if (!form.Visible) form.Show();
                form.TopMost = true;
            });
        }
        public static void ShowAgain(bool low) { Show(lastText, low, lastAlert); }
        public static void Say(string text, int hideAfterMs)
        {
            lastText = text;
            OnUi(delegate
            {
                form.label.Text = text;
                form.hideTimer.Stop();
                form.hideTimer.Interval = Math.Max(100, hideAfterMs);
                form.hideTimer.Start();
            });
        }
        public static void HideNow()
        {
            Alerting = false;
            OnUi(delegate { form.hideTimer.Stop(); form.Hide(); });
        }
        // What the banner says while it is up, and "" while it is not: what `state` reports, so a
        // check can read the words a person sees rather than trusting that a window exists. Up as
        // WINDOWS has it, not as WinForms does: form.Visible is what was asked for, and a window
        // can be asked to show and still be hidden.
        public static string Showing()
        {
            string s = "";
            if (form == null) return s;
            try { form.Invoke((MethodInvoker)delegate { s = Native.IsWindowVisible(form.Handle) ? form.label.Text : ""; }); } catch { }
            return s;
        }
        public static Rectangle Where()
        {
            Rectangle r = Rectangle.Empty;
            if (form == null) return r;
            try { form.Invoke((MethodInvoker)delegate { r = form.Visible ? form.Bounds : Rectangle.Empty; }); } catch { }
            return r;
        }
        public static void Stop()
        {
            OnUi(delegate { form.Close(); Application.ExitThread(); });
        }
    }

    // -- the requests --------------------------------------------------------------------------
    public static class Helper
    {
        static bool selfTest;
        public static string GhostName = "";
        static readonly DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        public static long NowMs() { return (long)(DateTime.UtcNow - epoch).TotalMilliseconds; }
        delegate void Act();

        public static void Serve(bool test)
        {
            selfTest = test;
            DpiAware();
            Stream inS = Console.OpenStandardInput();
            Stream outS = Console.OpenStandardOutput();
            StreamReader reader = new StreamReader(inS, new UTF8Encoding(false));
            StreamWriter writer = new StreamWriter(outS, new ASCIIEncoding());
            writer.AutoFlush = true;
            writer.NewLine = "\n";
            string line;
            while ((line = reader.ReadLine()) != null)
            {
                line = line.Trim();
                if (line.Length == 0) continue;
                Dictionary<string, object> answer;
                object id = null;
                try
                {
                    Dictionary<string, object> req = Json.Parse(line) as Dictionary<string, object>;
                    if (req == null) throw new Problem("bad-request", "a request is a JSON object");
                    req.TryGetValue("id", out id);
                    answer = Handle(req);
                    answer["ok"] = true;
                }
                catch (Problem p)
                {
                    answer = new Dictionary<string, object>();
                    answer["ok"] = false; answer["error"] = p.Code; answer["text"] = p.Message;
                    if (p.Extra != null) foreach (KeyValuePair<string, object> kv in p.Extra) answer[kv.Key] = kv.Value;
                }
                catch (Exception e)
                {
                    answer = new Dictionary<string, object>();
                    answer["ok"] = false; answer["error"] = "failed"; answer["text"] = e.GetType().Name + ": " + e.Message;
                }
                answer["id"] = id;
                writer.WriteLine(Json.Write(answer));
            }
            Watch.Stop();
            Banner.Stop();
        }

        static void DpiAware()
        {
            // Per-monitor v2 first (Windows 10 1703): UI Automation rectangles, SendInput's
            // coordinates and a capture are then all the same physical pixels. Unaware, a PC at 150%
            // scaling would click two thirds of the way to every button.
            try { if (Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
            try { Native.SetProcessDPIAware(); } catch { }
        }

        static Dictionary<string, object> Handle(Dictionary<string, object> req)
        {
            string op = Str(req, "op");
            switch (op)
            {
                case "hello": return Hello();
                case "watch": return DoWatch(req);
                case "release": return Release();
                case "state": return State();
                case "look": return Look(req);
                case "tree": return Tree(req);
                case "resolve": return Resolve(req);
                case "focused": return Focused(req);
                case "windows": return Windows(req);
                case "focus": return Focus(req);
                case "bg": return Bg(req);
                case "click": return Click(req);
                case "type": return TypeKeys(req);
                case "simulate": return Simulate(req);
            }
            throw new Problem("bad-request", "no such op: " + op);
        }

        static Dictionary<string, object> Hello()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["version"] = 2;
            d["background"] = true;
            d["pid"] = Process.GetCurrentProcess().Id;
            d["selfTest"] = selfTest;
            Rectangle vs = SystemInformation.VirtualScreen;
            d["virtual"] = new object[] { vs.Left, vs.Top, vs.Width, vs.Height };
            d["monitors"] = Screen.AllScreens.Length;
            IntPtr desk = Native.OpenInputDesktop(0, false, 0x0100 /* DESKTOP_SWITCHDESKTOP */);
            d["interactive"] = Environment.UserInteractive && desk != IntPtr.Zero;
            if (desk != IntPtr.Zero) Native.CloseDesktop(desk);
            d["spanish"] = Banner.Spanish();
            return d;
        }

        // A new request from the ghost: in the background (the banner says so, nothing else changes) or
        // with the person's mouse and keyboard, which needs the hooks, since an Esc of theirs must be
        // heard. Either way it starts unpaused.
        static Dictionary<string, object> DoWatch(Dictionary<string, object> req)
        {
            GhostName = Clip(Str(req, "name"), 40);
            string where = Clip(Str(req, "where"), 120);
            string mode = Str(req, "mode") == "foreground" ? "foreground" : "background";
            Banner.Start();
            if (mode == "foreground" && !Watch.Start())
                throw new Problem("no-hook", "the Esc safety could not start, so the person's mouse and keyboard were not used: " + Watch.Error);
            Watch.Begin(mode);
            Banner.Show(mode == "foreground" ? Banner.ForegroundText(GhostName, where) : Banner.BackgroundText(GhostName, where), false, false);
            return State();
        }
        // The ghost is done with the screen, or has been idle: nothing is happening, so the banner
        // says nothing that is true.
        static Dictionary<string, object> Release()
        {
            Watch.Mode = "";
            Banner.HideNow();
            return State();
        }
        static Dictionary<string, object> State()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            string mode = Watch.Mode;
            d["watching"] = mode == "background" || mode == "foreground";
            d["mode"] = mode;
            d["paused"] = Watch.Paused;
            d["pausedBy"] = Watch.PausedBy;
            d["hook"] = Watch.Installed;
            d["physical"] = Interlocked.Read(ref Watch.Physical);
            d["injected"] = Interlocked.Read(ref Watch.Injected);
            d["oursMouse"] = Interlocked.Read(ref Watch.OursMouse);
            d["oursKey"] = Interlocked.Read(ref Watch.OursKey);
            d["ours"] = Interlocked.Read(ref Watch.OursMouse) + Interlocked.Read(ref Watch.OursKey);
            d["fought"] = Interlocked.Read(ref Watch.Fought);
            long k = Interlocked.Read(ref Watch.LastKeyMs);
            d["sinceKeyMs"] = k == 0 ? -1 : NowMs() - k;
            Native.POINT c;
            if (Native.GetCursorPos(out c)) d["cursor"] = new object[] { c.x, c.y };
            d["foreground"] = Native.GetForegroundWindow().ToInt64();
            d["captureExcluded"] = Banner.CaptureExcluded;
            d["banner"] = Banner.Showing();
            d["alert"] = Banner.Alerting;
            return d;
        }
        static Problem Paused()
        {
            return new Problem("paused", "paused: the person pressed Esc");
        }
        static void NeedForeground()
        {
            if (Watch.Paused) throw Paused();
            if (Watch.Mode != "foreground")
                throw new Problem("not-foreground", "the person's mouse and keyboard were not taken: that needs the owner's yes first");
        }

        // AN ESC MUST BE HEARD BEFORE ANYTHING IS PRESSED WITH THE PERSON'S MOUSE AND KEYBOARD, and
        // that is proved every time, not assumed: a move of one pixel there and back must reach the
        // mouse hook, and the release of a key no keyboard has (0xE8) the keyboard hook, both marked as
        // ours. A hook Windows dropped would otherwise leave the ghost pressing while the person's Esc
        // went nowhere, and nothing would say so.
        static void Probe()
        {
            NeedForeground();
            if (!Watch.Installed) throw new Problem("no-hook", "the Esc safety is not running, so nothing was pressed");
            long m0 = Interlocked.Read(ref Watch.OursMouse), k0 = Interlocked.Read(ref Watch.OursKey);
            Native.INPUT[] probe = new Native.INPUT[3];
            probe[0].type = probe[1].type = Native.INPUT_MOUSE;
            probe[0].U.mi.dwFlags = probe[1].U.mi.dwFlags = Native.MOUSEEVENTF_MOVE;
            probe[0].U.mi.dx = 1; probe[1].U.mi.dx = -1;
            probe[0].U.mi.dwExtraInfo = probe[1].U.mi.dwExtraInfo = Native.MARK;
            probe[2] = KeyInput(0xE8, true);
            Native.SendInput(3, probe, Marshal.SizeOf(typeof(Native.INPUT)));
            for (int i = 0; i < 40 && (Interlocked.Read(ref Watch.OursMouse) == m0 || Interlocked.Read(ref Watch.OursKey) == k0); i++) Thread.Sleep(10);
            if (Interlocked.Read(ref Watch.OursMouse) == m0 || Interlocked.Read(ref Watch.OursKey) == k0)
            {
                Watch.Stop(); Watch.Start();
                throw new Problem("no-hook", "an Esc could not have been heard (the safety hook is not answering), so nothing was pressed");
            }
            if (Watch.Paused) throw Paused();
        }

        // -- look --
        // One window, as it draws itself, even under another one (PrintWindow): what the ghost works
        // in. The whole screen is what the person is looking at, so only while their mouse is in use.
        static Dictionary<string, object> Look(Dictionary<string, object> req)
        {
            int max = Int(req, "max", 1568);
            IntPtr hwnd = WindowArg(req, false);
            if (hwnd == IntPtr.Zero)
            {
                if (!Bool(req, "whole")) throw new Problem("bad-request", "say which window to look at");
                if (Watch.Mode != "foreground") throw new Problem("not-foreground", "the whole screen is what the person sees: only while their mouse and keyboard are in use");
            }
            bool restored = false;
            Rectangle r;
            Bitmap shot;
            if (hwnd != IntPtr.Zero)
            {
                if (Native.IsIconic(hwnd)) { ShowBehind(hwnd); restored = true; Thread.Sleep(250); }
                Native.RECT wr;
                Native.GetWindowRect(hwnd, out wr);
                r = new Rectangle(wr.Left, wr.Top, Math.Max(1, wr.Right - wr.Left), Math.Max(1, wr.Bottom - wr.Top));
                shot = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppArgb);
                bool ok;
                using (Graphics g = Graphics.FromImage(shot))
                {
                    IntPtr hdc = g.GetHdc();
                    // PW_RENDERFULLCONTENT: the window as it draws itself, even under another one.
                    ok = Native.PrintWindow(hwnd, hdc, 2);
                    g.ReleaseHdc(hdc);
                    // The screen's pixels are that window's only when it is in front, and then only
                    // while the ghost has the person's mouse; otherwise they are someone else's window.
                    if (!ok && Watch.Mode == "foreground" && Native.GetForegroundWindow() == hwnd)
                    {
                        g.CopyFromScreen(r.Left, r.Top, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
                        ok = true;
                    }
                }
                if (!ok) { shot.Dispose(); throw new Problem("no-picture", "that window would not draw itself into a picture, so it cannot be seen while it is behind another one"); }
            }
            else
            {
                bool hid = false;
                if (!Banner.CaptureExcluded && Banner.Where() != Rectangle.Empty) { Banner.HideNow(); hid = true; Thread.Sleep(80); }
                try
                {
                    r = SystemInformation.VirtualScreen;
                    shot = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppArgb);
                    using (Graphics g = Graphics.FromImage(shot)) g.CopyFromScreen(r.Left, r.Top, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
                }
                finally { if (hid && Watch.Mode == "foreground" && !Watch.Paused) Banner.ShowAgain(false); }
            }
            double scale = Math.Min(1.0, (double)max / Math.Max(r.Width, r.Height));
            Bitmap outBmp = shot;
            if (scale < 1.0)
            {
                outBmp = new Bitmap(Math.Max(1, (int)Math.Round(r.Width * scale)), Math.Max(1, (int)Math.Round(r.Height * scale)), PixelFormat.Format32bppArgb);
                using (Graphics g = Graphics.FromImage(outBmp))
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.DrawImage(shot, 0, 0, outBmp.Width, outBmp.Height);
                }
                shot.Dispose();
            }
            string b64;
            using (MemoryStream ms = new MemoryStream()) { outBmp.Save(ms, ImageFormat.Png); b64 = Convert.ToBase64String(ms.ToArray()); }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["png"] = b64;
            d["width"] = outBmp.Width;
            d["height"] = outBmp.Height;
            d["origin"] = new object[] { r.Left, r.Top };
            d["size"] = new object[] { r.Width, r.Height };
            d["scale"] = scale;
            d["restored"] = restored;
            if (hwnd != IntPtr.Zero) d["window"] = WindowInfo(hwnd);
            outBmp.Dispose();
            return d;
        }
        // A minimized window, shown again BEHIND the others and not activated: the person keeps the
        // window they are in, and this one can draw itself and be pressed in.
        static void ShowBehind(IntPtr hwnd)
        {
            Native.ShowWindow(hwnd, 4 /* SW_SHOWNOACTIVATE */);
            Native.SetWindowPos(hwnd, new IntPtr(1) /* HWND_BOTTOM */, 0, 0, 0, 0, 0x10 | 0x2 | 0x1 /* NOACTIVATE | NOMOVE | NOSIZE */);
        }

        // -- what an element is, as the guard reads it --
        static string RuntimeId(AutomationElement e)
        {
            int[] id = e.GetRuntimeId();
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < id.Length; i++) { if (i > 0) sb.Append('.'); sb.Append(id[i]); }
            return sb.ToString();
        }
        static int[] ParseRuntimeId(string s)
        {
            if (string.IsNullOrEmpty(s)) return null;
            string[] parts = s.Split('.');
            int[] id = new int[parts.Length];
            for (int i = 0; i < parts.Length; i++) if (!int.TryParse(parts[i], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out id[i])) return null;
            return id;
        }
        // The element the guard was shown, found again by its runtime id: if it is gone, so is the press.
        static AutomationElement FindByRuntimeId(IntPtr top, string id)
        {
            int[] want = ParseRuntimeId(id);
            if (want == null) return null;
            try
            {
                AutomationElement root = top != IntPtr.Zero ? AutomationElement.FromHandle(top) : AutomationElement.RootElement;
                if (RuntimeId(root) == id) return root;
                return root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.RuntimeIdProperty, want));
            }
            catch (ElementNotAvailableException) { return null; }
        }
        static string TypeName(AutomationElement e)
        {
            string p = e.Current.ControlType.ProgrammaticName;
            return p.StartsWith("ControlType.") ? p.Substring(12) : p;
        }
        static bool Editable(AutomationElement e)
        {
            ControlType t = e.Current.ControlType;
            object vp;
            if (e.TryGetCurrentPattern(ValuePattern.Pattern, out vp))
            {
                if (((ValuePattern)vp).Current.IsReadOnly) return false;
                return t == ControlType.Edit || t == ControlType.Document || t == ControlType.ComboBox;
            }
            return t == ControlType.Edit || t == ControlType.Document;
        }
        // A box of several lines, where Enter is a new line and not the window's default button: by the style of
        // a field that is a window of its own. One that an app or a page draws says nothing of it here.
        static bool Multiline(AutomationElement e)
        {
            AutomationElement.AutomationElementInformation c = e.Current;
            if (c.ControlType != ControlType.Edit || c.NativeWindowHandle == 0) return false;
            IntPtr h = new IntPtr(c.NativeWindowHandle);
            return ClassOf(h).IndexOf("EDIT", StringComparison.OrdinalIgnoreCase) >= 0 && (Native.GetWindowLong(h, -16 /* GWL_STYLE */) & 0x4 /* ES_MULTILINE */) != 0;
        }
        // A NAME THE BUTTON DOES NOT HAVE. Windows' accessibility proxy gives a Win32 control with no
        // text of its own the text of a label near it: measured on the windows-latest stand-in, a
        // button with no text read as "Clave", the password field's label. The guard would take that
        // for its name, and a press on a button with no name would not be held. So a button with no
        // window text whose name is the text of a label in its own window has no name here. A name
        // its app gave it (an accessible name that is no label's) is kept.
        static bool Borrowed(AutomationElement.AutomationElementInformation c)
        {
            if (c.ControlType != ControlType.Button || string.IsNullOrEmpty(c.Name) || c.NativeWindowHandle == 0) return false;
            IntPtr h = new IntPtr(c.NativeWindowHandle);
            if (Native.GetWindowTextLength(h) > 0) return false;
            IntPtr top = Native.GetAncestor(h, 2 /* GA_ROOT */);
            if (top == IntPtr.Zero) return false;
            Condition label = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
                                               new PropertyCondition(AutomationElement.NameProperty, c.Name));
            try { return AutomationElement.FromHandle(top).FindFirst(TreeScope.Descendants, label) != null; } catch { return false; }
        }
        static Dictionary<string, object> Element(AutomationElement e, bool withValue)
        {
            AutomationElement.AutomationElementInformation c = e.Current;
            Dictionary<string, object> d = new Dictionary<string, object>();
            bool borrowed = Borrowed(c);
            d["name"] = borrowed ? "" : c.Name ?? "";
            if (borrowed) d["lentName"] = c.Name;
            // A tooltip is often the only name an icon-only button has.
            d["help"] = c.HelpText ?? "";
            d["type"] = TypeName(e);
            d["automationId"] = c.AutomationId ?? "";
            d["className"] = c.ClassName ?? "";
            d["enabled"] = c.IsEnabled;
            d["password"] = c.IsPassword;
            d["offscreen"] = c.IsOffscreen;
            d["runtimeId"] = RuntimeId(e);
            System.Windows.Rect b = c.BoundingRectangle;
            if (!b.IsEmpty) d["rect"] = new object[] { (int)b.Left, (int)b.Top, (int)b.Width, (int)b.Height };
            // What a watch tells a page by (lib/ghost-watch.mjs): a browser gives a heading as text of a
            // kind of its own, in the PC's language, and says of a tab whether it is the one in front.
            if (withValue && c.ControlType == ControlType.Text) d["kind"] = c.LocalizedControlType ?? "";
            object si;
            if (withValue && c.ControlType == ControlType.TabItem && e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out si))
                d["selected"] = ((SelectionItemPattern)si).Current.IsSelected;
            if (withValue && !c.IsPassword)
            {
                object vp;
                if (e.TryGetCurrentPattern(ValuePattern.Pattern, out vp))
                {
                    string v = ((ValuePattern)vp).Current.Value ?? "";
                    d["value"] = v.Length > 200 ? v.Substring(0, 200) : v;
                }
            }
            return d;
        }
        static IntPtr TopWindowOf(AutomationElement e)
        {
            AutomationElement root = AutomationElement.RootElement;
            TreeWalker w = TreeWalker.RawViewWalker;
            AutomationElement cur = e, last = e;
            for (int i = 0; i < 64 && cur != null && !Automation.Compare(cur, root); i++) { last = cur; cur = w.GetParent(cur); }
            int h = last.Current.NativeWindowHandle;
            if (h != 0) return Native.GetAncestor(new IntPtr(h), 2 /* GA_ROOT */);
            return IntPtr.Zero;
        }
        // The window an element lives in: its own, or the nearest one above it (a list's items, a
        // toolbar's buttons and an app's own drawn fields have none of their own).
        static IntPtr OwnWindow(AutomationElement e, IntPtr top)
        {
            TreeWalker w = TreeWalker.RawViewWalker;
            AutomationElement cur = e;
            for (int i = 0; i < 32 && cur != null; i++)
            {
                int h = 0;
                try { h = cur.Current.NativeWindowHandle; } catch { }
                if (h != 0) return new IntPtr(h);
                cur = w.GetParent(cur);
            }
            return top;
        }
        static string WindowText(IntPtr h)
        {
            StringBuilder sb = new StringBuilder(256);
            Native.GetWindowText(h, sb, sb.Capacity);
            return sb.ToString();
        }
        // A window as the ghost, the guard and the audit know it. A Store app's frame speaks for the app
        // it hosts (FrameContent): every frame belongs to one system process, so by its own an Always
        // for "this program" given in one Store app would be given in all of them. A minimized window's
        // place is where it opens to (in work-area coordinates), not the far corner Windows parks it in.
        static Dictionary<string, object> WindowInfo(IntPtr hwnd)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["handle"] = hwnd.ToInt64();
            d["title"] = Title(hwnd);
            IntPtr content = ClassOf(hwnd) == FrameClass ? FrameContent(hwnd) : IntPtr.Zero;
            uint pid;
            Native.GetWindowThreadProcessId(content != IntPtr.Zero ? content : hwnd, out pid);
            d["pid"] = (long)pid;
            string proc = "";
            try { proc = Process.GetProcessById((int)pid).ProcessName; } catch { }
            d["process"] = proc;
            bool minimized = Native.IsIconic(hwnd);
            Native.RECT wr;
            bool placed = false;
            if (minimized)
            {
                Native.WINDOWPLACEMENT p = new Native.WINDOWPLACEMENT();
                p.length = Marshal.SizeOf(typeof(Native.WINDOWPLACEMENT));
                if (Native.GetWindowPlacement(hwnd, ref p)) { wr = p.rcNormalPosition; placed = true; }
                else wr = new Native.RECT();
            }
            else placed = Native.GetWindowRect(hwnd, out wr);
            if (placed) d["rect"] = new object[] { wr.Left, wr.Top, wr.Right - wr.Left, wr.Bottom - wr.Top };
            d["minimized"] = minimized;
            return d;
        }

        // -- the windows a person could use --
        // ONE FILTER, for the windows list and for a window asked for by its title or by its handle, so
        // the ghost is never offered, and cannot pick, a window the person does not see: not one its
        // program keeps hidden, not one DWM keeps cloaked, not one with no size, and not a child. A
        // Store app showed why: a chat app from the Store was asked for by its title and answered, twice,
        // that two windows had that name, while the person saw one. Such an app is drawn in a frame of
        // the system's (ApplicationFrameWindow) around a content window of its own (CoreWindow); while
        // the app runs, the content is a child of the frame, and while it is suspended or minimized it
        // sits at the top level, cloaked, under the frame's title.
        //   A FRAME AND THE CONTENT IT HOSTS ARE ONE WINDOW, and the one kept is the frame: it is what the
        // person sees, moves and brings forward, so it is what the guard is shown and what is focused. A
        // content window that is at the top level and NOT cloaked beside its frame (as it can be for a
        // moment, while an app comes back) is folded into the frame the same way.
        const string FrameClass = "ApplicationFrameWindow", ContentClass = "Windows.UI.Core.CoreWindow";
        static string ClassOf(IntPtr h)
        {
            StringBuilder sb = new StringBuilder(256);
            Native.GetClassName(h, sb, sb.Capacity);
            return sb.ToString();
        }
        static bool Cloaked(IntPtr h)
        {
            int c;
            return Native.DwmGetWindowAttributeI(h, 14 /* DWMWA_CLOAKED */, out c, 4) == 0 && c != 0;
        }
        // A minimized window is one: the person can open it from the taskbar, and look opens it behind.
        static bool Usable(IntPtr h)
        {
            if (h == IntPtr.Zero || !Native.IsWindow(h) || !Native.IsWindowVisible(h)) return false;
            if (Native.GetAncestor(h, 2 /* GA_ROOT */) != h || Cloaked(h)) return false;
            Native.RECT r;
            return Native.GetWindowRect(h, out r) && r.Right > r.Left && r.Bottom > r.Top;
        }
        // A window's title as UI Automation says it, which is what the guard has always been shown; its
        // window text when UI Automation says nothing.
        static string Title(IntPtr h)
        {
            string n = "";
            try { n = AutomationElement.FromHandle(h).Current.Name ?? ""; } catch { }
            return n.Length > 0 ? n : WindowText(h);
        }
        // The content window a frame hosts: its child while the app runs, or the content at the top level
        // with the frame's title while it is suspended. Zero when there is none.
        static IntPtr FrameContent(IntPtr frame)
        {
            IntPtr c = Native.FindWindowEx(frame, IntPtr.Zero, ContentClass, null);
            if (c != IntPtr.Zero) return c;
            string t = WindowText(frame);
            return t.Length == 0 ? IntPtr.Zero : Native.FindWindowEx(IntPtr.Zero, IntPtr.Zero, ContentClass, t);
        }
        static uint PidOf(IntPtr h)
        {
            uint pid;
            Native.GetWindowThreadProcessId(h, out pid);
            return pid;
        }
        // Every window a person could use, front to back, with its title; none without one (the banner
        // has none, so it is never offered).
        static List<KeyValuePair<IntPtr, string>> UsableWindows()
        {
            List<IntPtr> all = new List<IntPtr>();
            Native.EnumWindowsProc each = delegate (IntPtr h, IntPtr l) { all.Add(h); return true; };
            Native.EnumWindows(each, IntPtr.Zero);
            GC.KeepAlive(each);
            List<KeyValuePair<IntPtr, string>> found = new List<KeyValuePair<IntPtr, string>>();
            Dictionary<string, bool> hosts = new Dictionary<string, bool>();
            foreach (IntPtr h in all)
            {
                if (!Usable(h)) continue;
                string t = Title(h);
                if (t.Length == 0) continue;
                found.Add(new KeyValuePair<IntPtr, string>(h, t));
                if (ClassOf(h) != FrameClass) continue;
                IntPtr c = FrameContent(h);
                if (c != IntPtr.Zero) hosts[PidOf(c) + "\u0000" + t] = true;
            }
            // The fold: a content window whose own app's frame, under the same title, is in the list.
            found.RemoveAll(delegate (KeyValuePair<IntPtr, string> w)
            {
                return ClassOf(w.Key) == ContentClass && hosts.ContainsKey(PidOf(w.Key) + "\u0000" + w.Value);
            });
            return found;
        }

        // EVERY top-level window with a title or of a Store app's two classes, as Windows has it, usable or
        // not: what the self-test reads to know which twin a window is (frame or content, cloaked, hidden)
        // instead of assuming it. For the self-test only: it lists windows the ghost is never offered.
        static Dictionary<string, object> AllWindows()
        {
            if (!selfTest) throw new Problem("bad-request", "every window is for the self-test only");
            List<IntPtr> all = new List<IntPtr>();
            Native.EnumWindowsProc each = delegate (IntPtr h, IntPtr l) { all.Add(h); return true; };
            Native.EnumWindows(each, IntPtr.Zero);
            GC.KeepAlive(each);
            Dictionary<long, bool> usable = new Dictionary<long, bool>();
            foreach (KeyValuePair<IntPtr, string> w in UsableWindows()) usable[w.Key.ToInt64()] = true;
            List<object> list = new List<object>();
            foreach (IntPtr h in all)
            {
                string cls = ClassOf(h), text = WindowText(h);
                bool store = cls == FrameClass || cls == ContentClass;
                if (text.Length == 0 && !store) continue;
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["handle"] = h.ToInt64();
                d["className"] = cls;
                d["text"] = text;
                d["visible"] = Native.IsWindowVisible(h);
                d["cloaked"] = Cloaked(h);
                d["minimized"] = Native.IsIconic(h);
                uint pid = PidOf(h);
                d["pid"] = (long)pid;
                string proc = "";
                try { proc = Process.GetProcessById((int)pid).ProcessName; } catch { }
                d["process"] = proc;
                Native.RECT r;
                if (Native.GetWindowRect(h, out r)) d["rect"] = new object[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
                d["usable"] = usable.ContainsKey(h.ToInt64());
                if (cls == FrameClass)
                {
                    IntPtr child = Native.FindWindowEx(h, IntPtr.Zero, ContentClass, null);
                    d["child"] = child.ToInt64();
                    if (child != IntPtr.Zero) d["childPid"] = (long)PidOf(child);
                }
                list.Add(d);
            }
            Dictionary<string, object> o = new Dictionary<string, object>();
            o["windows"] = list.ToArray();
            o["foreground"] = Native.GetForegroundWindow().ToInt64();
            return o;
        }
        // The window that has the keyboard's focus inside a program's own thread. Every thread keeps
        // its own, in front or not, so this is the field a person would type into on going back there,
        // read without bringing anything to the front.
        static IntPtr ThreadFocus(IntPtr top)
        {
            uint pid;
            uint tid = Native.GetWindowThreadProcessId(top, out pid);
            Native.GUITHREADINFO gi = new Native.GUITHREADINFO();
            gi.cbSize = Marshal.SizeOf(typeof(Native.GUITHREADINFO));
            return tid != 0 && Native.GetGUIThreadInfo(tid, ref gi) ? gi.hwndFocus : IntPtr.Zero;
        }

        // A window by its handle or by words in its title, among the windows a person could use
        // (UsableWindows); with neither, `need` is the window in front.
        //   BY TITLE, the whole title beats a part of it: "Notes" is the window called that, and not also
        // "Notes - archive" beside it. TWO WINDOWS THAT ARE BOTH REAL ARE NEVER CHOSEN BETWEEN HERE: the
        // answer gives each one, by its handle and what would tell them apart, for the ghost to choose and
        // to say which it chose.
        //   BY HANDLE, only one the windows list would show now: a handle is a number, and one the ghost
        // kept from before may be a window that closed, or one no person could use.
        static IntPtr WindowArg(Dictionary<string, object> req, bool need)
        {
            long h = Long(req, "handle", 0);
            if (h != 0)
            {
                foreach (KeyValuePair<IntPtr, string> w in UsableWindows()) if (w.Key.ToInt64() == h) return w.Key;
                // A window on another of the person's desktops is not listed either, and is still there.
                Dictionary<string, object> still = new Dictionary<string, object>();
                still["there"] = Native.IsWindow(new IntPtr(h));
                throw new Problem("gone", "no window open now has the handle " + h + ": list the windows again", still);
            }
            string title = Str(req, "window");
            if (title.Length == 0) return need ? Native.GetForegroundWindow() : IntPtr.Zero;
            string whole = title.Trim();
            List<IntPtr> exact = new List<IntPtr>(), part = new List<IntPtr>();
            foreach (KeyValuePair<IntPtr, string> w in UsableWindows())
            {
                if (string.Equals(w.Value.Trim(), whole, StringComparison.OrdinalIgnoreCase)) exact.Add(w.Key);
                else if (w.Value.IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) part.Add(w.Key);
            }
            List<IntPtr> found = exact.Count > 0 ? exact : part;
            if (found.Count == 1) return found[0];
            if (found.Count == 0) throw new Problem("no-window", "no window's title has \"" + title + "\" in it");
            IntPtr fg = Native.GetForegroundWindow();
            List<object> each = new List<object>();
            foreach (IntPtr w in found)
            {
                Dictionary<string, object> d = WindowInfo(w);
                d["front"] = w == fg;
                each.Add(d);
            }
            Dictionary<string, object> extra = new Dictionary<string, object>();
            extra["windows"] = each.ToArray();
            throw new Problem("ambiguous", exact.Count > 0 ? found.Count + " windows are called \"" + whole + "\""
                : "more than one window's title has \"" + title + "\" in it", extra);
        }

        // -- tree --
        static Dictionary<string, object> Tree(Dictionary<string, object> req)
        {
            IntPtr hwnd = WindowArg(req, true);
            if (hwnd == IntPtr.Zero) throw new Problem("no-window", "there is no window in front");
            int depthMax = Int(req, "depth", 12), max = Int(req, "max", 300);
            AutomationElement root = AutomationElement.FromHandle(hwnd);
            List<object> items = new List<object>();
            Walk(TreeWalker.ControlViewWalker, root, 0, depthMax, max, items);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["window"] = WindowInfo(hwnd);
            d["elements"] = items.ToArray();
            d["truncated"] = items.Count >= max;
            return d;
        }
        static void Walk(TreeWalker w, AutomationElement e, int depth, int depthMax, int max, List<object> items)
        {
            if (items.Count >= max) return;
            Dictionary<string, object> d = Element(e, true);
            d["depth"] = depth;
            items.Add(d);
            if (depth >= depthMax) return;
            AutomationElement c = w.GetFirstChild(e);
            while (c != null && items.Count < max)
            {
                Walk(w, c, depth + 1, depthMax, max, items);
                c = w.GetNextSibling(c);
            }
        }

        // -- resolve: what is at a point, or which element a name means, before anything is done --
        public static string Norm(string s)
        {
            if (s == null) return "";
            string t = s.Replace("&", "").Trim().ToLowerInvariant();
            StringBuilder sb = new StringBuilder();
            foreach (char ch in t.Normalize(NormalizationForm.FormD))
                if (CharUnicodeInfo.GetUnicodeCategory(ch) != UnicodeCategory.NonSpacingMark) sb.Append(ch);
            return sb.ToString().Normalize(NormalizationForm.FormC);
        }
        // What is at a point of a window that may be covered: the window's own elements, the smallest
        // that holds the point, from the top down. What is on the screen at that point is somebody
        // else's window when this one is behind it.
        static AutomationElement ElementAtIn(IntPtr top, int x, int y)
        {
            System.Windows.Point pt = new System.Windows.Point(x, y);
            AutomationElement hit = null;
            try { hit = AutomationElement.FromPoint(pt); } catch { }
            if (hit != null && TopWindowOf(hit) == top) return hit;
            AutomationElement cur = AutomationElement.FromHandle(top);
            TreeWalker w = TreeWalker.ControlViewWalker;
            for (int depth = 0; depth < 40; depth++)
            {
                AutomationElement next = null;
                double best = double.MaxValue;
                for (AutomationElement c = w.GetFirstChild(cur); c != null; c = w.GetNextSibling(c))
                {
                    System.Windows.Rect b;
                    try { b = c.Current.BoundingRectangle; } catch { continue; }
                    if (b.IsEmpty || !b.Contains(pt)) continue;
                    double area = b.Width * b.Height;
                    if (area < best) { best = area; next = c; }
                }
                if (next == null) break;
                cur = next;
            }
            return cur;
        }
        static Dictionary<string, object> Resolve(Dictionary<string, object> req)
        {
            AutomationElement el;
            int x, y;
            if (req.ContainsKey("x") && req.ContainsKey("y"))
            {
                x = Int(req, "x", 0); y = Int(req, "y", 0);
                long h = Long(req, "handle", 0);
                el = h != 0 ? ElementAtIn(new IntPtr(h), x, y) : AutomationElement.FromPoint(new System.Windows.Point(x, y));
                if (el == null) throw new Problem("not-found", "nothing is at that point");
            }
            else
            {
                IntPtr hwnd = WindowArg(req, true);
                if (hwnd == IntPtr.Zero) throw new Problem("no-window", "there is no window in front");
                string name = Norm(Str(req, "name")), aid = Str(req, "automationId");
                if (name.Length == 0 && aid.Length == 0) throw new Problem("bad-request", "say a name, an automation id, or a point");
                List<AutomationElement> hits = new List<AutomationElement>();
                foreach (AutomationElement e in AutomationElement.FromHandle(hwnd).FindAll(TreeScope.Descendants, Condition.TrueCondition))
                {
                    AutomationElement.AutomationElementInformation c = e.Current;
                    if (c.IsOffscreen) continue;
                    if ((aid.Length > 0 && c.AutomationId == aid) || (aid.Length == 0 && Norm(c.Name) == name)) hits.Add(e);
                }
                int index = Int(req, "index", -1);
                if (hits.Count == 0) throw new Problem("not-found", "nothing in that window is called that");
                if (hits.Count > 1 && (index < 0 || index >= hits.Count))
                {
                    List<object> all = new List<object>();
                    foreach (AutomationElement h in hits) all.Add(Element(h, false));
                    Dictionary<string, object> extra = new Dictionary<string, object>();
                    extra["candidates"] = all.ToArray();
                    throw new Problem("ambiguous", hits.Count + " things in that window are called that: say which with index (0 is the first)", extra);
                }
                el = hits[hits.Count > 1 ? index : 0];
                System.Windows.Point p;
                if (!el.TryGetClickablePoint(out p))
                {
                    System.Windows.Rect b = el.Current.BoundingRectangle;
                    if (b.IsEmpty) throw new Problem("not-found", "that has no place on the screen");
                    p = new System.Windows.Point(b.Left + b.Width / 2, b.Top + b.Height / 2);
                }
                x = (int)Math.Round(p.X); y = (int)Math.Round(p.Y);
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            Dictionary<string, object> t = Element(el, false);
            t["editable"] = Editable(el);
            t["multiline"] = Multiline(el);
            d["target"] = t;
            d["point"] = new object[] { x, y };
            IntPtr top = TopWindowOf(el);
            if (top != IntPtr.Zero) d["window"] = WindowInfo(top);
            return d;
        }
        // The field the keyboard would type into: in a window, that window's own focus, read without
        // bringing it to the front; with no window, whatever has the focus on the screen now.
        static Dictionary<string, object> Focused(Dictionary<string, object> req)
        {
            IntPtr top = WindowArg(req, false);
            AutomationElement el;
            if (top == IntPtr.Zero) el = AutomationElement.FocusedElement;
            else if (Chromium(top))
            {
                // A Chromium page's fields have no window of their own, and its thread has no focus window
                // while it is behind; the one it has in front is the page's, whose element is the page
                // and not the field, and a press with the person's hands that put the focus there took
                // it out of the field. UI Automation says which element has the keyboard's focus in the
                // page, in front or behind.
                el = FocusedIn(top);
                if (el == null) throw new Problem("not-found", "nothing in that window has the keyboard's focus: say the field by its name");
            }
            else
            {
                IntPtr f = ThreadFocus(top);
                if (f == IntPtr.Zero || Native.GetAncestor(f, 2 /* GA_ROOT */) != top)
                    throw new Problem("not-found", "nothing in that window has the keyboard's focus: say the field by its name");
                el = AutomationElement.FromHandle(f);
                // An app that draws its own fields keeps its focus on one window for all of them: which
                // field it is can only be asked of UI Automation, and only while that window is in front.
                if (f == top)
                {
                    AutomationElement g = AutomationElement.FocusedElement;
                    if (g == null || TopWindowOf(g) != top) throw new Problem("not-found", "that window does not say which of its fields has the focus: say the field by its name");
                    el = g;
                }
            }
            if (el == null) throw new Problem("not-found", "nothing has the focus");
            Dictionary<string, object> d = new Dictionary<string, object>();
            Dictionary<string, object> t = Element(el, false);
            t["editable"] = Editable(el);
            t["multiline"] = Multiline(el);
            d["target"] = t;
            IntPtr w = TopWindowOf(el);
            if (w != IntPtr.Zero) d["window"] = WindowInfo(w);
            return d;
        }

        // The element that has the keyboard's focus inside a window: the deepest that says so, since the
        // page and the frames around a field may say so too.
        static AutomationElement FocusedIn(IntPtr top)
        {
            AutomationElementCollection all = AutomationElement.FromHandle(top).FindAll(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.HasKeyboardFocusProperty, true));
            return all.Count == 0 ? null : all[all.Count - 1];
        }

        // -- windows --
        // The windows a person could use (UsableWindows), front to back: the same ones a title or a handle
        // can name. `all`, for the self-test only, is every window, usable or not (AllWindows).
        static Dictionary<string, object> Windows(Dictionary<string, object> req)
        {
            if (Bool(req, "all")) return AllWindows();
            List<object> list = new List<object>();
            foreach (KeyValuePair<IntPtr, string> w in UsableWindows()) list.Add(WindowInfo(w.Key));
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["windows"] = list.ToArray();
            d["foreground"] = Native.GetForegroundWindow().ToInt64();
            return d;
        }
        // In the background a window is made ready without coming to the front: a minimized one is
        // shown behind the others. Brought to the front (`activate`) only with the person's mouse.
        static Dictionary<string, object> Focus(Dictionary<string, object> req)
        {
            IntPtr hwnd = WindowArg(req, false);
            if (hwnd == IntPtr.Zero) throw new Problem("bad-request", "say which window");
            bool restored = Native.IsIconic(hwnd);
            if (Bool(req, "activate")) { Probe(); Bring(hwnd); }
            else if (restored) ShowBehind(hwnd);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["window"] = WindowInfo(hwnd);
            d["foreground"] = Native.GetForegroundWindow() == hwnd;
            d["restored"] = restored;
            return d;
        }
        // Only ever with the person's mouse and keyboard (Probe has run): Windows gives the
        // foreground to the process that sent the last input, and an injected Alt tap makes that
        // this one.
        static void Bring(IntPtr hwnd)
        {
            if (Native.IsIconic(hwnd)) Native.ShowWindow(hwnd, 9 /* SW_RESTORE */);
            if (Native.GetForegroundWindow() == hwnd) return;
            try { AutomationElement.FromHandle(hwnd).SetFocus(); } catch { }
            if (Native.GetForegroundWindow() != hwnd)
            {
                Key(0x12, false); Key(0x12, true);
                Native.SetForegroundWindow(hwnd);
            }
            for (int i = 0; i < 30 && Native.GetForegroundWindow() != hwnd; i++) Thread.Sleep(10);
        }

        // -- bg: one way in the background, read again after --
        //   none     it surely did nothing: not offered, refused, or a state that can be read did not move
        //   done     the window changed (a state, a field's text, its tree, its title, its focus, a
        //            window of the program that opened or closed)
        //   unclear  it was delivered, and nothing that can be read changed
        static Dictionary<string, object> Bg(Dictionary<string, object> req)
        {
            if (Watch.Paused) throw Paused();
            string route = Str(req, "route"), expect = Str(req, "expect");
            if (expect.Length == 0) throw new Problem("bad-request", "a press in the background needs what the guard was shown (expect)");
            IntPtr top = new IntPtr(Long(req, "handle", 0));
            // THE TARGET IS READ AGAIN AT THE LAST MOMENT: what the guard allowed was this element, and
            // if it is gone, nothing is pressed.
            AutomationElement el = FindByRuntimeId(top, expect);
            if (el == null) throw new Problem("gone", "it is no longer there: look again");
            if (top == IntPtr.Zero) top = TopWindowOf(el);
            AutomationElement.AutomationElementInformation c = el.Current;
            if (!c.IsEnabled) return Result("none", "it is disabled", false);
            bool password = c.IsPassword;
            string own0 = OwnState(el, route, password);
            if (route == "select" && own0 == "True") return Result("done", "it was already selected", false);
            if ((route == "value" || route == "settext") && Bool(req, "replace") && own0 != null && !password && own0 == Str(req, "text"))
                return Result("done", "it already held that", false);
            // KEYS IN A CHROMIUM WINDOW are judged by the field they went to. Telling the window it is
            // active (ChromiumKeys) fires the page's own focus and blur, and an app may answer those by
            // changing what it shows (an unread count in its title, its thread's focus window), which is
            // not the key: so the focus window is left out of the comparison, and an Enter into a field
            // whose text can be read counts only when that text changed.
            bool chromium = route == "keys" && Chromium(top);
            string field0 = route == "keys" && HasEnter(Strings(req, "keys")) ? FieldNow(el, password) : null;
            if (field0 == Gone) field0 = null;
            string snap0 = Snapshot(top, !chromium);
            IntPtr fg0 = Native.GetForegroundWindow();
            string why;
            if (!Deliver(route, el, top, req, password, own0, out why)) return Keyed(Result("none", why, false), chromium, null);
            int[] waits = new int[] { 150, 250, 400 };
            string verdict = null;
            foreach (int ms in waits)
            {
                Thread.Sleep(ms);
                if (chromium && field0 != null)
                {
                    string now = FieldNow(el, password);
                    verdict = now != null && now != field0 ? "done" : null;
                }
                else verdict = Effect(route, el, top, req, password, own0, snap0, !chromium);
                if (verdict != null) break;
            }
            bool moved = Native.GetForegroundWindow() != fg0;
            object stayed = field0 != null ? Stayed(field0, FieldNow(el, password)) : null;
            if (verdict != null) return Keyed(Result(verdict, verdict == "unclear" ? "it changed, but not as asked" : "", moved), chromium, stayed);
            // A state that can be read and did not move: the app refused it.
            if (own0 != null) return Result("none", RouteWords(route) + " was taken, and nothing it changes changed", moved);
            return Keyed(Result("unclear", "", moved), chromium, null);
        }
        // What a keys answer adds: how it went, in a Chromium window, and after an Enter whether the
        // field still holds its text.
        static Dictionary<string, object> Keyed(Dictionary<string, object> d, bool chromium, object stayed)
        {
            if (chromium) d["how"] = "WM_ACTIVATE, then WM_KEYDOWN/WM_KEYUP";
            if (stayed != null) d["stayed"] = stayed;
            return d;
        }
        // A field's text now, or Gone when the field is no longer there (an app that draws a new box
        // after sending): a change all the same. Null when it cannot be read.
        const string Gone = "\u0000gone";
        static string FieldNow(AutomationElement el, bool password)
        {
            try { return FieldText(el, password); }
            catch (ElementNotAvailableException) { return Gone; }
            catch (InvalidOperationException) { return null; }
        }
        // After an Enter: whether the field still holds what was in it, untouched or with a line break
        // added, which a field that sends on Enter does not. Null when that cannot be told.
        static object Stayed(string before, string after)
        {
            if (before == null || after == null || after == Gone) return null;
            string b = before.Replace("\r\n", "\n").TrimEnd(), a = after.Replace("\r\n", "\n").TrimEnd();
            if (b.Length == 0) return null;
            return a.StartsWith(b, StringComparison.Ordinal);
        }
        static Dictionary<string, object> Result(string result, string why, bool focusMoved)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["result"] = result;
            if (why.Length > 0) d["why"] = why;
            if (focusMoved) d["focusMoved"] = true;
            return d;
        }
        static string RouteWords(string route)
        {
            switch (route)
            {
                case "toggle": return "Toggle";
                case "expand": return "ExpandCollapse";
                case "select": return "SelectionItem.Select";
                case "value": return "Value.SetValue";
                case "settext": return "the text message";
            }
            return route;
        }
        // The one state of the target that a way is meant to change, where it can be read: a toggle's
        // state, whether it is expanded or selected, a field's text (a password field's only by its
        // length). Null when the way changes nothing that can be read on the thing itself.
        static string OwnState(AutomationElement el, string route, bool password)
        {
            object p;
            try
            {
                switch (route)
                {
                    case "toggle":
                        return el.TryGetCurrentPattern(TogglePattern.Pattern, out p) ? ((TogglePattern)p).Current.ToggleState.ToString() : null;
                    case "expand":
                        return el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p) ? ((ExpandCollapsePattern)p).Current.ExpandCollapseState.ToString() : null;
                    case "select":
                        return el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p) ? ((SelectionItemPattern)p).Current.IsSelected.ToString() : null;
                    case "value":
                    case "settext":
                        return FieldText(el, password);
                }
            }
            catch (ElementNotAvailableException) { }
            catch (InvalidOperationException) { }
            return null;
        }
        // A field's text by its own window's messages when it has one (an Edit), or by UI Automation's
        // Value. A password field's text is never read: only how long it is, and only by message.
        static string FieldText(AutomationElement el, bool password)
        {
            AutomationElement.AutomationElementInformation c = el.Current;
            if (c.NativeWindowHandle != 0 && (c.ClassName ?? "").IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0)
                return WindowTextOf(new IntPtr(c.NativeWindowHandle), password);
            if (password) return null;
            object vp;
            return el.TryGetCurrentPattern(ValuePattern.Pattern, out vp) ? (((ValuePattern)vp).Current.Value ?? "") : null;
        }
        static string WindowTextOf(IntPtr h, bool lengthOnly)
        {
            IntPtr res;
            if (Native.SendMessageTimeoutI(h, Native.WM_GETTEXTLENGTH, IntPtr.Zero, IntPtr.Zero, Native.SMTO_ABORTIFHUNG, 1000, out res) == IntPtr.Zero) return null;
            int n = res.ToInt32();
            if (lengthOnly) return "#" + n;
            StringBuilder sb = new StringBuilder(n + 2);
            if (Native.SendMessageTimeoutB(h, Native.WM_GETTEXT, new IntPtr(n + 1), sb, Native.SMTO_ABORTIFHUNG, 1000, out res) == IntPtr.Zero) return null;
            return sb.ToString();
        }
        // What the program shows, as one string to compare: its windows (a dialog that opened, a
        // window that closed), the window's title and its own focus, and up to 300 of its elements'
        // names, states and values. Kept in memory for the comparison and never sent anywhere.
        static string Snapshot(IntPtr top, bool focus)
        {
            StringBuilder sb = new StringBuilder();
            uint pid;
            Native.GetWindowThreadProcessId(top, out pid);
            List<long> wins = new List<long>();
            Native.EnumWindowsProc each = delegate (IntPtr h, IntPtr l)
            {
                uint p;
                Native.GetWindowThreadProcessId(h, out p);
                if (p == pid && Native.IsWindowVisible(h)) wins.Add(h.ToInt64());
                return true;
            };
            Native.EnumWindows(each, IntPtr.Zero);
            GC.KeepAlive(each);
            wins.Sort();
            foreach (long w in wins) sb.Append(w).Append(',');
            sb.Append('|').Append(WindowText(top)).Append('|').Append(focus ? ThreadFocus(top).ToInt64() : 0);
            AutomationProperty[] props = new AutomationProperty[] {
                AutomationElement.NameProperty, AutomationElement.IsEnabledProperty, AutomationElement.IsOffscreenProperty,
                TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty,
                ValuePattern.ValueProperty };
            for (int attempt = 0; attempt < 2; attempt++)
            {
                try
                {
                    CacheRequest cr = new CacheRequest();
                    // A field some app will not give its value to fails the whole read: then without values.
                    for (int i = 0; i < props.Length - attempt; i++) cr.Add(props[i]);
                    cr.Add(AutomationElement.IsPasswordProperty);
                    cr.AutomationElementMode = AutomationElementMode.None;
                    AutomationElementCollection all;
                    using (cr.Activate()) all = AutomationElement.FromHandle(top).FindAll(TreeScope.Descendants, Condition.TrueCondition);
                    int n = 0;
                    foreach (AutomationElement e in all)
                    {
                        if (n++ >= 300) break;
                        bool secret = Cached(e, AutomationElement.IsPasswordProperty) == "True";
                        for (int i = 0; i < props.Length - attempt; i++)
                        {
                            if (secret && props[i] == ValuePattern.ValueProperty) continue;
                            sb.Append('|').Append(Cached(e, props[i]));
                        }
                    }
                    break;
                }
                catch (Exception) { if (attempt == 1) sb.Append("|?"); }
            }
            return sb.ToString();
        }
        static string Cached(AutomationElement e, AutomationProperty p)
        {
            try
            {
                object v = e.GetCachedPropertyValue(p, true);
                return v == null || v == AutomationElement.NotSupported ? "" : Convert.ToString(v, CultureInfo.InvariantCulture);
            }
            catch { return ""; }
        }
        static string Effect(string route, AutomationElement el, IntPtr top, Dictionary<string, object> req, bool password, string own0, string snap0, bool focus)
        {
            if (own0 != null)
            {
                string own1 = OwnState(el, route, password);
                if (own1 == null || own1 == own0) return null;
                if (route == "select") return own1 == "True" ? "done" : null;
                if (route == "value" || route == "settext") return TookText(req, own0, own1, password) ? "done" : "unclear";
                return "done";
            }
            return Snapshot(top, focus) != snap0 ? "done" : null;
        }
        // Whether the field now holds what was typed: the whole of it when it replaced, or what was
        // there with the text added (a password field: by length).
        static bool TookText(Dictionary<string, object> req, string before, string after, bool password)
        {
            string text = Str(req, "text");
            bool replace = Bool(req, "replace");
            if (password)
            {
                int b, a;
                if (!int.TryParse(before.TrimStart('#'), out b) || !int.TryParse(after.TrimStart('#'), out a)) return false;
                return replace ? a == text.Length : a == b + text.Length;
            }
            string t = text.Replace("\r\n", "\n"), got = after.Replace("\r\n", "\n");
            return replace ? got == t : got.Length == before.Replace("\r\n", "\n").Length + t.Length && got.Contains(t);
        }
        static Exception Inner(Exception e)
        {
            TargetInvocationException t = e as TargetInvocationException;
            return t != null && t.InnerException != null ? t.InnerException : e;
        }
        // A pattern's call on a thread of its own, given 1.5 s: an Invoke on a button that opens a
        // dialog does not return until that dialog closes. Late is delivered; the read after decides.
        static Exception Run(Act a)
        {
            Exception err = null;
            Thread t = new Thread(delegate () { try { a(); } catch (Exception e) { err = e; } });
            t.IsBackground = true;
            t.Start();
            if (!t.Join(1500)) return null;
            return err == null ? null : Inner(err);
        }
        static string Refused(string what)
        {
            int e = Marshal.GetLastWin32Error();
            return e == 5 ? "the window belongs to a program run as administrator, which takes no messages from this one" : what + (e != 0 ? " (error " + e + ")" : "");
        }
        static bool Post(IntPtr h, uint msg, int w, IntPtr l)
        {
            return Native.PostMessage(h, msg, new IntPtr(w), l);
        }
        // WINDOWS' OWN ACCESSIBILITY LAYER TAKES THE FOREGROUND. For a control Windows draws itself (a
        // Win32 or WinForms one) and for an app only the old accessibility interface describes, the
        // UI Automation patterns are answered inside this process by providers Windows ships, and those
        // set the focus before an Invoke, a Toggle, a Select or a combo box's Expand. Their SetFocus is
        // SetForegroundWindow, and when Windows refuses it they register a hotkey and press it to be
        // allowed. Measured on the windows-latest stand-in, with nothing else sent between: Invoke on a
        // WinForms button moved the foreground from the person's window to the app, and so did SetValue
        // on its text field. Such an element says so by its framework (Win32 or WinForm, or none for one
        // only the old interface describes). An app that serves its own patterns (WPF, a browser, XAML)
        // names itself and keeps them. The default action asked of the element's own window and the
        // messages never pass through those providers, so they are the ways for the rest.
        const string ProxyTakesFront = "Windows' own accessibility layer would bring the app to the front to do it";
        static bool ProxyServed(AutomationElement.AutomationElementInformation c)
        {
            string f = c.FrameworkId ?? "";
            return f.Length == 0 || f == "Win32" || f == "WinForm";
        }
        static bool Deliver(string route, AutomationElement el, IntPtr top, Dictionary<string, object> req, bool password, string own0, out string why)
        {
            why = "";
            object p;
            Exception err = null;
            AutomationElement.AutomationElementInformation c = el.Current;
            string text = Str(req, "text");
            bool replace = Bool(req, "replace");
            switch (route)
            {
                case "invoke":
                {
                    if (!el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { why = "it offers no Invoke"; return false; }
                    if (ProxyServed(c)) { why = ProxyTakesFront; return false; }
                    InvokePattern ip = (InvokePattern)p;
                    err = Run(delegate { ip.Invoke(); });
                    break;
                }
                case "toggle":
                {
                    if (!el.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { why = "it offers no Toggle"; return false; }
                    if (ProxyServed(c)) { why = ProxyTakesFront; return false; }
                    TogglePattern tp = (TogglePattern)p;
                    err = Run(delegate { tp.Toggle(); });
                    break;
                }
                case "expand":
                {
                    if (!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) { why = "it offers no ExpandCollapse"; return false; }
                    ExpandCollapsePattern ep = (ExpandCollapsePattern)p;
                    ExpandCollapseState s = ep.Current.ExpandCollapseState;
                    if (s == ExpandCollapseState.LeafNode) { why = "it has nothing to expand"; return false; }
                    if (ProxyServed(c)) { why = ProxyTakesFront; return false; }
                    err = Run(delegate { if (s == ExpandCollapseState.Expanded) ep.Collapse(); else ep.Expand(); });
                    break;
                }
                case "select":
                {
                    if (!el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { why = "it offers no SelectionItem"; return false; }
                    if (ProxyServed(c)) { why = ProxyTakesFront; return false; }
                    SelectionItemPattern sp = (SelectionItemPattern)p;
                    err = Run(delegate { sp.Select(); });
                    break;
                }
                case "default":
                {
                    // The old accessibility interface's default action, which managed UI Automation
                    // does not expose: asked of the element's own window through oleacc.
                    if (c.NativeWindowHandle == 0) { why = "it has no window of its own to ask for its default action"; return false; }
                    Guid iid = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
                    object acc;
                    if (Native.AccessibleObjectFromWindow(new IntPtr(c.NativeWindowHandle), 0xFFFFFFFC /* OBJID_CLIENT */, ref iid, out acc) != 0 || acc == null)
                    { why = "it answers no accessibility questions"; return false; }
                    string action = "";
                    try { action = Convert.ToString(acc.GetType().InvokeMember("accDefaultAction", BindingFlags.GetProperty, null, acc, new object[] { 0 })); } catch { }
                    if (string.IsNullOrEmpty(action)) { why = "it has no default action"; return false; }
                    err = Run(delegate { acc.GetType().InvokeMember("accDoDefaultAction", BindingFlags.InvokeMethod, null, acc, new object[] { 0 }); });
                    break;
                }
                case "bm_click":
                {
                    if (c.NativeWindowHandle == 0 || (c.ClassName ?? "").IndexOf("button", StringComparison.OrdinalIgnoreCase) < 0)
                    { why = "it is not a Windows button"; return false; }
                    if (!Post(new IntPtr(c.NativeWindowHandle), Native.BM_CLICK, 0, IntPtr.Zero)) { why = Refused("Windows did not take the message"); return false; }
                    return true;
                }
                case "mouse":
                {
                    // Mouse messages at the window's own coordinates, posted: nothing moves on the screen,
                    // and the app reads the press from the message. An app that asks the mouse itself
                    // whether a button is down (GetKeyState) sees none, which is why this is the last way.
                    int x = Int(req, "x", int.MinValue), y = Int(req, "y", int.MinValue);
                    if (x == int.MinValue || y == int.MinValue) { why = "there is no point to press at"; return false; }
                    IntPtr h = OwnWindow(el, top);
                    if (h == IntPtr.Zero) { why = "it has no window to send to"; return false; }
                    Native.POINT pt; pt.x = x; pt.y = y;
                    Native.ScreenToClient(h, ref pt);
                    IntPtr l = new IntPtr(unchecked((pt.y << 16) | (pt.x & 0xFFFF)));
                    bool ok;
                    if (Str(req, "button") == "right") ok = Post(h, Native.WM_RBUTTONDOWN, 2, l) && Post(h, Native.WM_RBUTTONUP, 0, l);
                    else
                    {
                        ok = Post(h, Native.WM_LBUTTONDOWN, 1, l) && Post(h, Native.WM_LBUTTONUP, 0, l);
                        if (ok && Bool(req, "double")) ok = Post(h, Native.WM_LBUTTONDBLCLK, 1, l) && Post(h, Native.WM_LBUTTONUP, 0, l);
                    }
                    if (!ok) { why = Refused("Windows did not take the message"); return false; }
                    return true;
                }
                case "value":
                {
                    if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) { why = "it offers no Value"; return false; }
                    ValuePattern vp = (ValuePattern)p;
                    if (vp.Current.IsReadOnly) { why = "it is read-only"; return false; }
                    if (ProxyServed(c)) { why = ProxyTakesFront; return false; }
                    string now = text;
                    if (!replace)
                    {
                        // Value sets the whole text, so typing is what was there and the text after it.
                        // A password field's text cannot be read, so one that is not empty is left alone.
                        if (password) { if (own0 != "#0") { why = "a password field that is not empty can only be typed into with a keyboard"; return false; } }
                        else now = (own0 ?? vp.Current.Value ?? "") + text;
                    }
                    err = Run(delegate { vp.SetValue(now); });
                    break;
                }
                case "settext":
                {
                    if (c.NativeWindowHandle == 0 || (c.ClassName ?? "").IndexOf("edit", StringComparison.OrdinalIgnoreCase) < 0)
                    { why = "it is not a Windows text field"; return false; }
                    IntPtr res, eh = new IntPtr(c.NativeWindowHandle);
                    if (!replace)
                    {
                        // EM_REPLACESEL writes at the caret, and a field nobody is in keeps its caret
                        // wherever it was last: at the start, often. Typing is at the end.
                        Native.SendMessageTimeoutI(eh, Native.WM_GETTEXTLENGTH, IntPtr.Zero, IntPtr.Zero, Native.SMTO_ABORTIFHUNG, 1000, out res);
                        Native.SendMessageTimeoutI(eh, Native.EM_SETSEL, res, res, Native.SMTO_ABORTIFHUNG, 1000, out res);
                    }
                    IntPtr ok = replace
                        ? Native.SendMessageTimeoutS(eh, Native.WM_SETTEXT, IntPtr.Zero, text, Native.SMTO_ABORTIFHUNG, 2000, out res)
                        : Native.SendMessageTimeoutS(eh, Native.EM_REPLACESEL, new IntPtr(1), text, Native.SMTO_ABORTIFHUNG, 2000, out res);
                    if (ok == IntPtr.Zero) { why = Refused("it did not answer"); return false; }
                    return true;
                }
                case "keys":
                {
                    List<string> keys = Strings(req, "keys");
                    if (Chromium(top)) return ChromiumKeys(el, top, keys, out why);
                    IntPtr h = new IntPtr(c.NativeWindowHandle);
                    if (h == IntPtr.Zero) h = ThreadFocus(top);
                    if (h == IntPtr.Zero) { why = "there is no window to send the keys to"; return false; }
                    foreach (string k in keys)
                    {
                        int vk;
                        if (k.IndexOf('+') >= 0 || !VK.TryGetValue(k.Trim(), out vk)) { why = k + " cannot be sent as a message"; return false; }
                        uint scan = Native.MapVirtualKey((uint)vk, 0);
                        uint bits = 1u | (scan << 16) | (Extended(vk) ? 1u << 24 : 0u);
                        IntPtr down = new IntPtr(unchecked((int)bits)), up = new IntPtr(unchecked((int)(bits | 0xC0000000u)));
                        bool ok = Post(h, Native.WM_KEYDOWN, vk, down);
                        int ch = CharOf(vk);
                        if (ok && ch != 0) ok = Post(h, Native.WM_CHAR, ch, down);
                        if (ok) ok = Post(h, Native.WM_KEYUP, vk, up);
                        if (!ok) { why = Refused("Windows did not take the message"); return false; }
                    }
                    return true;
                }
                default:
                    throw new Problem("bad-request", "no such way: " + route);
            }
            if (err != null) { why = err.GetType().Name == "ElementNotEnabledException" ? "it is disabled" : err.Message; return false; }
            return true;
        }
        // A Chromium window: a browser's, or an app built on one (Electron). Its pages draw their own
        // fields, with no window of their own, inside one top-level of this class.
        static bool Chromium(IntPtr top)
        {
            if (top == IntPtr.Zero) return false;
            StringBuilder sb = new StringBuilder(64);
            Native.GetClassName(top, sb, sb.Capacity);
            return sb.ToString().StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal);
        }
        // WHETHER ANY OF A WINDOW CAN BE SEEN. Chromium stops drawing a window that others cover wholly,
        // and the page in it then tells UI Automation nothing new: measured on windows-latest, in a
        // browser's app window and in Electron, a focus the page moved to another element and a text it
        // set in its box were not in the tree after six seconds, after a look at the window, or while the
        // window was told it was active; and a page nothing had read before it was covered had no fields
        // in its tree at all. Once any of it showed again, the tree caught up within 60 ms.
        //   So this answers as Chromium does, and errs toward covered: the window's frame as Windows draws
        // it, on the screens, less every visible window above it, each counted at its whole rectangle,
        // invisible borders and all. A window this calls seen is one Chromium draws.
        static bool Unseen(IntPtr top)
        {
            if (!Native.IsWindowVisible(top) || Native.IsIconic(top)) return true;
            int cloaked;
            if (Native.DwmGetWindowAttributeI(top, 14 /* DWMWA_CLOAKED */, out cloaked, 4) == 0 && cloaked != 0) return true;
            Native.RECT f;
            if (Native.DwmGetWindowAttributeR(top, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, out f, Marshal.SizeOf(typeof(Native.RECT))) != 0
                && !Native.GetWindowRect(top, out f)) return true;
            const int NULLREGION = 1, RGN_OR = 2, RGN_DIFF = 4;
            IntPtr seen = Native.CreateRectRgn(0, 0, 0, 0);
            int kind = NULLREGION;
            try
            {
                foreach (Screen sc in Screen.AllScreens)
                {
                    Rectangle b = sc.Bounds;
                    int l = Math.Max(f.Left, b.Left), t = Math.Max(f.Top, b.Top), r = Math.Min(f.Right, b.Right), btm = Math.Min(f.Bottom, b.Bottom);
                    if (l >= r || t >= btm) continue;
                    IntPtr part = Native.CreateRectRgn(l, t, r, btm);
                    kind = Native.CombineRgn(seen, seen, part, RGN_OR);
                    Native.DeleteObject(part);
                }
                for (IntPtr h = Native.GetWindow(top, 3 /* GW_HWNDPREV */); h != IntPtr.Zero && kind > NULLREGION; h = Native.GetWindow(h, 3))
                {
                    if (!Native.IsWindowVisible(h) || Native.IsIconic(h)) continue;
                    int c;
                    if (Native.DwmGetWindowAttributeI(h, 14, out c, 4) == 0 && c != 0) continue;
                    Native.RECT w;
                    if (!Native.GetWindowRect(h, out w) || w.Right <= w.Left || w.Bottom <= w.Top) continue;
                    IntPtr over = Native.CreateRectRgn(w.Left, w.Top, w.Right, w.Bottom);
                    kind = Native.CombineRgn(seen, seen, over, RGN_DIFF);
                    Native.DeleteObject(over);
                }
            }
            finally { Native.DeleteObject(seen); }
            // ERROR (0) too: what cannot be worked out is not counted as seen.
            return kind <= NULLREGION;
        }
        // KEYS TO A CHROMIUM WINDOW BEHIND THE PERSON'S. Chromium hands a key to its page only while its
        // widget is active, and it learns that from WM_ACTIVATE, not from the real foreground: so the
        // window is told it is active, the keys are posted, and it is told it is not. Measured on
        // windows-latest, in a browser's app window and in an Electron one, half and wholly covered:
        // every KEYDOWN/CHAR/KEYUP without it did nothing (posted or sent, to the top-level or to its
        // Chrome_RenderWidgetHostHWND, any scan code, extended or repeat bit, and its thread has no
        // focus window to post to while it is behind); with it, Enter sent the page's message, and the
        // person's window kept the foreground and stayed above it with the cursor still. UI Automation's
        // SetFocus, Invoke and SetValue on the page each brought the app to the front instead.
        //   THE KEYS GO WHERE THE PAGE'S FOCUS IS, so only to the field the guard was shown when it has
        // that focus: putting the focus there from here is one of the ways that brings the app forward,
        // and anywhere else the key would land on something the guard never saw. And only while some of
        // the window can be seen (Unseen): a wholly covered page's tree says where its focus was when it
        // was last drawn, and a key sent on that went, measured, to a button the guard was never shown.
        //   No WM_CHAR: Chromium's own loop makes it from the KEYDOWN, as for a real key, and a second one
        // is a second line break. Its own handling of WM_ACTIVATE is a task it posts to itself, so the
        // keys wait ActivateMs for it, and the WM_ACTIVATE that says inactive is posted behind them, to
        // be taken after them: it always goes, since a window left believing it is active is sent no
        // WM_ACTIVATE when the person really comes back to it, and takes no key from them.
        const int ActivateMs = 80, ChromiumCatchUpMs = 300;
        static bool ChromiumKeys(AutomationElement el, IntPtr top, List<string> keys, out string why)
        {
            why = "";
            List<int> vks = new List<int>();
            foreach (string k in keys)
            {
                int vk;
                if (k.IndexOf('+') >= 0 || !VK.TryGetValue(k.Trim(), out vk)) { why = k + " cannot be sent as a message"; return false; }
                vks.Add(vk);
            }
            if (Unseen(top))
            {
                why = "the window is wholly covered, and an app built on Chromium tells other programs nothing new about a window nobody can see, so where the keys would land, and whether they did anything, cannot be read from here";
                return false;
            }
            bool focused;
            try { focused = el.Current.HasKeyboardFocus; }
            catch (ElementNotAvailableException) { why = "it is no longer there"; return false; }
            if (!focused)
            { why = "it does not have the focus in its window, so the keys would go to something else, and putting the focus on it from here brings the app to the front"; return false; }
            IntPtr fg = Native.GetForegroundWindow(), res;
            bool behind = fg != top;
            if (behind)
            {
                if (Native.SendMessageTimeoutI(top, Native.WM_ACTIVATE, new IntPtr(1) /* WA_ACTIVE */, fg, Native.SMTO_ABORTIFHUNG, 2000, out res) == IntPtr.Zero)
                { why = Refused("it did not answer"); return false; }
                Thread.Sleep(ActivateMs);
            }
            string failed = null;
            foreach (int vk in vks)
            {
                uint bits = 1u | (Native.MapVirtualKey((uint)vk, 0) << 16) | (Extended(vk) ? 1u << 24 : 0u);
                if (!Post(top, Native.WM_KEYDOWN, vk, new IntPtr(unchecked((int)bits))) || !Post(top, Native.WM_KEYUP, vk, new IntPtr(unchecked((int)(bits | 0xC0000000u)))))
                { failed = Refused("Windows did not take the message"); break; }
            }
            if (behind) Post(top, Native.WM_ACTIVATE, 0 /* WA_INACTIVE */, fg);
            if (failed != null) { why = failed; return false; }
            return true;
        }
        static bool HasEnter(List<string> keys)
        {
            foreach (string k in keys) if (string.Equals(k.Trim(), "enter", StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }
        static int CharOf(int vk)
        {
            switch (vk) { case 0x0D: return 0x0D; case 0x09: return 0x09; case 0x20: return 0x20; case 0x08: return 0x08; case 0x1B: return 0x1B; }
            return 0;
        }

        // -- click with the person's mouse: only on what the guard was shown --
        static Dictionary<string, object> Click(Dictionary<string, object> req)
        {
            NeedForeground();
            int x = Int(req, "x", int.MinValue), y = Int(req, "y", int.MinValue);
            if (x == int.MinValue || y == int.MinValue) throw new Problem("bad-request", "a click needs x and y");
            string expect = Str(req, "expect");
            long win = Long(req, "handle", 0);
            Probe();
            if (win != 0) Bring(new IntPtr(win));
            // The banner never stands between a click and its target.
            Rectangle b = Banner.Where();
            if (b.Contains(x, y)) { Banner.ShowAgain(b.Top < 100); Thread.Sleep(60); }
            // THE TARGET IS READ AGAIN AT THE LAST MOMENT. What the guard allowed was an element; a
            // dialog that opened since, or a list that scrolled, puts something else under the point.
            AutomationElement now = AutomationElement.FromPoint(new System.Windows.Point(x, y));
            if (expect.Length > 0 && !Is(now, expect))
            {
                Dictionary<string, object> extra = new Dictionary<string, object>();
                if (now != null) extra["now"] = Element(now, false);
                throw new Problem("changed", "the screen changed: something else is at that point now, so nothing was clicked", extra);
            }
            Native.POINT before;
            Native.GetCursorPos(out before);
            long f0 = Interlocked.Read(ref Watch.Fought);
            bool right = Str(req, "button") == "right";
            int times = Bool(req, "double") ? 2 : 1;
            // One SendInput: Windows puts none of the person's input between its events, so a hand on
            // the mouse cannot move the cursor off the target between the move and the press.
            List<Native.INPUT> seq = new List<Native.INPUT>();
            seq.Add(MoveInput(x, y));
            for (int i = 0; i < times; i++)
            {
                Native.INPUT down = new Native.INPUT(), up = new Native.INPUT();
                down.type = up.type = Native.INPUT_MOUSE;
                down.U.mi.dwFlags = right ? Native.MOUSEEVENTF_RIGHTDOWN : Native.MOUSEEVENTF_LEFTDOWN;
                up.U.mi.dwFlags = right ? Native.MOUSEEVENTF_RIGHTUP : Native.MOUSEEVENTF_LEFTUP;
                down.U.mi.dwExtraInfo = up.U.mi.dwExtraInfo = Native.MARK;
                seq.Add(down); seq.Add(up);
            }
            Send(seq);
            Thread.Sleep(40);
            // The cursor goes back to the person: where they had it, or where they moved it meanwhile.
            long fought = Interlocked.Read(ref Watch.Fought) - f0;
            int cx = fought > 0 ? Watch.LastX : before.x, cy = fought > 0 ? Watch.LastY : before.y;
            List<Native.INPUT> back = new List<Native.INPUT>();
            back.Add(MoveInput(cx, cy));
            Send(back);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["clicked"] = new object[] { x, y };
            d["fought"] = fought;
            d["cursor"] = new object[] { cx, cy };
            return d;
        }
        static Native.INPUT MoveInput(int x, int y)
        {
            Rectangle vs = SystemInformation.VirtualScreen;
            Native.INPUT mv = new Native.INPUT();
            mv.type = Native.INPUT_MOUSE;
            mv.U.mi.dx = (int)Math.Round((x - vs.Left) * 65535.0 / Math.Max(1, vs.Width - 1));
            mv.U.mi.dy = (int)Math.Round((y - vs.Top) * 65535.0 / Math.Max(1, vs.Height - 1));
            mv.U.mi.dwFlags = Native.MOUSEEVENTF_MOVE | Native.MOUSEEVENTF_ABSOLUTE | Native.MOUSEEVENTF_VIRTUALDESK;
            mv.U.mi.dwExtraInfo = Native.MARK;
            return mv;
        }
        // The element at the point is the one expected, or inside it (a button's own text).
        static bool Is(AutomationElement e, string runtimeId)
        {
            TreeWalker w = TreeWalker.RawViewWalker;
            for (int i = 0; i < 4 && e != null; i++)
            {
                if (RuntimeId(e) == runtimeId) return true;
                e = w.GetParent(e);
            }
            return false;
        }

        // -- type with the person's keyboard: characters as characters, keys as keys, never over them --
        // While the person types, nothing is typed: the answer is `typing`, with how much went in and
        // how long until QUIET after their last key, and the ghost comes back then.
        static Dictionary<string, object> TypeKeys(Dictionary<string, object> req)
        {
            NeedForeground();
            string expect = Str(req, "expect");
            IntPtr top = new IntPtr(Long(req, "handle", 0));
            int quiet = Int(req, "quietMs", 1500);
            Probe();
            if (top != IntPtr.Zero) Bring(top);
            // A Chromium window that was wholly covered has had a tree that stopped where the page was last
            // drawn (Unseen): brought forward, the page draws again and its tree catches up, measured within
            // 60 ms. Until then the focus it reports may be somewhere the page's focus no longer is.
            if (top != IntPtr.Zero && Chromium(top)) Thread.Sleep(ChromiumCatchUpMs);
            // THE KEYS GO INTO THE FIELD THE GUARD WAS SHOWN: the focus is put there first, and read back.
            // A window brought forward gives its focus back to its page by a task of its own, so it is
            // read a few times before it counts as somewhere else.
            AutomationElement field = null;
            if (expect.Length > 0)
            {
                AutomationElement f = AutomationElement.FocusedElement;
                if (f == null || RuntimeId(f) != expect)
                {
                    AutomationElement el = FindByRuntimeId(top, expect);
                    if (el == null) throw new Problem("gone", "that field is no longer there: look again");
                    try { el.SetFocus(); } catch { }
                    for (int i = 0; i < 10; i++)
                    {
                        Thread.Sleep(60);
                        f = AutomationElement.FocusedElement;
                        if (f != null && RuntimeId(f) == expect) break;
                    }
                    if (f == null || RuntimeId(f) != expect) throw new Problem("changed", "the focus could not be put on that field, so nothing was typed");
                }
                field = f;
            }
            long f0 = Interlocked.Read(ref Watch.Fought);
            string text = Str(req, "text");
            List<string> keys = Strings(req, "keys");
            bool replaced = false;
            if (Bool(req, "replace")) { Quiet(0, 0, quiet, f0, false); Chord("ctrl+a"); replaced = true; }
            for (int i = 0; i < text.Length; i++)
            {
                Quiet(i, 0, quiet, f0, replaced);
                List<Native.INPUT> seq = new List<Native.INPUT>();
                Native.INPUT down = new Native.INPUT(), up = new Native.INPUT();
                down.type = up.type = Native.INPUT_KEYBOARD;
                down.U.ki.wScan = up.U.ki.wScan = text[i];
                down.U.ki.dwFlags = Native.KEYEVENTF_UNICODE;
                up.U.ki.dwFlags = Native.KEYEVENTF_UNICODE | Native.KEYEVENTF_KEYUP;
                down.U.ki.dwExtraInfo = up.U.ki.dwExtraInfo = Native.MARK;
                seq.Add(down); seq.Add(up);
                Send(seq);
            }
            // An Enter is read by what it did to the field: a field that sends on Enter is emptied by it.
            string held = null;
            bool secret = false;
            if (field != null && HasEnter(keys))
            {
                try { secret = field.Current.IsPassword; } catch (ElementNotAvailableException) { }
                if (text.Length > 0) Thread.Sleep(100);
                held = FieldNow(field, secret);
            }
            for (int j = 0; j < keys.Count; j++)
            {
                Quiet(text.Length, j, quiet, f0, replaced);
                Chord(keys[j]);
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (held != null && held != Gone)
            {
                // Read until it changes, as a press in the background is: an app may empty its box only
                // once its own round trip is back, and a box read too soon would say it never sent.
                object stayed = null;
                foreach (int ms in new int[] { 150, 250, 400, 600 })
                {
                    Thread.Sleep(ms);
                    stayed = Stayed(held, FieldNow(field, secret));
                    if (!(stayed is bool) || !(bool)stayed) break;
                }
                if (stayed != null) d["stayed"] = stayed;
            }
            d["typed"] = text.Length;
            d["keys"] = keys.Count;
            d["fought"] = Interlocked.Read(ref Watch.Fought) - f0;
            d["replaced"] = replaced;
            return d;
        }
        static void Quiet(int sent, int keysSent, int quiet, long f0, bool replaced)
        {
            if (Watch.Paused) throw Paused();
            long last = Interlocked.Read(ref Watch.LastKeyMs);
            long ago = NowMs() - last;
            if (last != 0 && ago < quiet)
            {
                Dictionary<string, object> extra = new Dictionary<string, object>();
                extra["sent"] = sent;
                extra["keysSent"] = keysSent;
                extra["waitMs"] = quiet - ago;
                extra["fought"] = Interlocked.Read(ref Watch.Fought) - f0;
                extra["replaced"] = replaced;
                throw new Problem("typing", "the person is typing", extra);
            }
        }
        static readonly Dictionary<string, int> VK = KeyNames();
        static Dictionary<string, int> KeyNames()
        {
            Dictionary<string, int> k = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            k["enter"] = 0x0D; k["tab"] = 0x09; k["escape"] = 0x1B; k["esc"] = 0x1B; k["backspace"] = 0x08; k["delete"] = 0x2E; k["del"] = 0x2E;
            k["insert"] = 0x2D; k["home"] = 0x24; k["end"] = 0x23; k["pageup"] = 0x21; k["pagedown"] = 0x22; k["left"] = 0x25; k["up"] = 0x26;
            k["right"] = 0x27; k["down"] = 0x28; k["space"] = 0x20; k["ctrl"] = 0x11; k["control"] = 0x11; k["alt"] = 0x12; k["shift"] = 0x10;
            k["win"] = 0x5B;
            for (int i = 1; i <= 24; i++) k["f" + i] = 0x6F + i;
            for (char c = 'a'; c <= 'z'; c++) k[c.ToString()] = 0x41 + (c - 'a');
            for (char c = '0'; c <= '9'; c++) k[c.ToString()] = 0x30 + (c - '0');
            return k;
        }
        static bool Extended(int vk) { return vk == 0x2E || vk == 0x2D || (vk >= 0x21 && vk <= 0x28) || vk == 0x5B; }
        static void Chord(string chord)
        {
            string[] parts = chord.Split('+');
            List<int> vks = new List<int>();
            foreach (string p in parts)
            {
                int vk;
                if (!VK.TryGetValue(p.Trim(), out vk)) throw new Problem("bad-request", "no such key: " + p.Trim());
                vks.Add(vk);
            }
            List<Native.INPUT> seq = new List<Native.INPUT>();
            foreach (int vk in vks) seq.Add(KeyInput(vk, false));
            for (int i = vks.Count - 1; i >= 0; i--) seq.Add(KeyInput(vks[i], true));
            Send(seq);
        }
        static Native.INPUT KeyInput(int vk, bool up)
        {
            Native.INPUT k = new Native.INPUT();
            k.type = Native.INPUT_KEYBOARD;
            k.U.ki.wVk = (ushort)vk;
            // The key's scan code too, as a keyboard sends it: Chromium makes a page's KeyboardEvent.code
            // out of the scan code alone, and without one its code is empty (measured: an Enter that read
            // "Enter" by key and "" by code), so a page that asks which key by code never sees it.
            k.U.ki.wScan = (ushort)Native.MapVirtualKey((uint)vk, 0);
            k.U.ki.dwFlags = (up ? Native.KEYEVENTF_KEYUP : 0) | (Extended(vk) ? Native.KEYEVENTF_EXTENDEDKEY : 0);
            k.U.ki.dwExtraInfo = Native.MARK;
            return k;
        }
        static void Key(int vk, bool up)
        {
            List<Native.INPUT> one = new List<Native.INPUT>();
            one.Add(KeyInput(vk, up));
            Send(one);
        }
        static void Send(List<Native.INPUT> seq)
        {
            if (seq.Count == 0) return;
            uint sent = Native.SendInput((uint)seq.Count, seq.ToArray(), Marshal.SizeOf(typeof(Native.INPUT)));
            if (sent != seq.Count) throw new Problem("blocked", "Windows took " + sent + " of " + seq.Count + " inputs (a window of an administrator, or the lock screen, refuses them)");
        }

        // -- the self-test: a hook's own procedure on the path a hand takes --
        // `device` mouse (a move at x, y) or keyboard (a key down of vk); `injected` says whether the
        // record carries the flag SendInput sets. Nothing reaches any window.
        static Dictionary<string, object> Simulate(Dictionary<string, object> req)
        {
            if (!selfTest) throw new Problem("bad-request", "simulate is for the self-test only");
            bool injected = Bool(req, "injected");
            if (Str(req, "device") == "keyboard")
            {
                Native.KBDLLHOOKSTRUCT k = new Native.KBDLLHOOKSTRUCT();
                k.vkCode = (uint)Int(req, "vk", 0x41);
                k.flags = injected ? Native.LLKHF_INJECTED : 0;
                IntPtr kp = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Native.KBDLLHOOKSTRUCT)));
                try
                {
                    Marshal.StructureToPtr(k, kp, false);
                    Watch.KeyProc(0, new IntPtr(Native.WM_KEYDOWN_LL), kp);
                }
                finally { Marshal.FreeHGlobal(kp); }
                return State();
            }
            Native.MSLLHOOKSTRUCT info = new Native.MSLLHOOKSTRUCT();
            info.flags = injected ? Native.LLMHF_INJECTED : 0;
            info.pt.x = Int(req, "x", 5); info.pt.y = Int(req, "y", 5);
            IntPtr p = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Native.MSLLHOOKSTRUCT)));
            try
            {
                Marshal.StructureToPtr(info, p, false);
                Watch.MouseProc(0, new IntPtr(Native.WM_MOUSEMOVE), p);
            }
            finally { Marshal.FreeHGlobal(p); }
            return State();
        }

        // -- arguments --
        static string Clip(string s, int n) { return s.Length > n ? s.Substring(0, n) : s; }
        static string Str(Dictionary<string, object> d, string k)
        {
            object v;
            return d.TryGetValue(k, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : "";
        }
        static List<string> Strings(Dictionary<string, object> d, string k)
        {
            List<string> list = new List<string>();
            object v;
            if (d.TryGetValue(k, out v) && v is List<object>) foreach (object x in (List<object>)v) if (x != null) list.Add(Convert.ToString(x, CultureInfo.InvariantCulture));
            return list;
        }
        static bool Bool(Dictionary<string, object> d, string k)
        {
            object v;
            return d.TryGetValue(k, out v) && v is bool && (bool)v;
        }
        static int Int(Dictionary<string, object> d, string k, int dflt)
        {
            object v;
            if (!d.TryGetValue(k, out v) || v == null || v is bool || v is string) return dflt;
            return (int)Math.Round(Convert.ToDouble(v, CultureInfo.InvariantCulture));
        }
        static long Long(Dictionary<string, object> d, string k, long dflt)
        {
            object v;
            if (!d.TryGetValue(k, out v) || v == null || v is bool || v is string) return dflt;
            return (long)Math.Round(Convert.ToDouble(v, CultureInfo.InvariantCulture));
        }
    }

    public class Problem : Exception
    {
        public readonly string Code;
        public readonly Dictionary<string, object> Extra;
        public Problem(string code, string text) : base(text) { Code = code; }
        public Problem(string code, string text, Dictionary<string, object> extra) : base(text) { Code = code; Extra = extra; }
    }

    // -- JSON: just enough, and every character above 0x7e escaped on the way out -------------
    public static class Json
    {
        public static string Write(object v)
        {
            StringBuilder sb = new StringBuilder();
            W(sb, v);
            return sb.ToString();
        }
        static void W(StringBuilder sb, object v)
        {
            if (v == null) { sb.Append("null"); return; }
            if (v is bool) { sb.Append((bool)v ? "true" : "false"); return; }
            if (v is string) { S(sb, (string)v); return; }
            if (v is int || v is long || v is uint || v is short) { sb.Append(Convert.ToString(v, CultureInfo.InvariantCulture)); return; }
            if (v is double || v is float) { sb.Append(Convert.ToDouble(v).ToString("R", CultureInfo.InvariantCulture)); return; }
            IDictionary dict = v as IDictionary;
            if (dict != null)
            {
                sb.Append('{');
                bool first = true;
                foreach (DictionaryEntry e in dict)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    S(sb, Convert.ToString(e.Key)); sb.Append(':'); W(sb, e.Value);
                }
                sb.Append('}');
                return;
            }
            IEnumerable list = v as IEnumerable;
            if (list != null)
            {
                sb.Append('[');
                bool first = true;
                foreach (object x in list) { if (!first) sb.Append(','); first = false; W(sb, x); }
                sb.Append(']');
                return;
            }
            S(sb, Convert.ToString(v, CultureInfo.InvariantCulture));
        }
        static void S(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (char c in s)
            {
                if (c == '"') sb.Append("\\\"");
                else if (c == '\\') sb.Append("\\\\");
                else if (c < 0x20 || c > 0x7e) sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            }
            sb.Append('"');
        }

        public static object Parse(string s)
        {
            int i = 0;
            object v = Value(s, ref i);
            Space(s, ref i);
            if (i != s.Length) throw new Problem("bad-request", "trailing characters in the request");
            return v;
        }
        static void Space(string s, ref int i) { while (i < s.Length && char.IsWhiteSpace(s[i])) i++; }
        static object Value(string s, ref int i)
        {
            Space(s, ref i);
            if (i >= s.Length) throw new Problem("bad-request", "the request ended early");
            char c = s[i];
            if (c == '{')
            {
                Dictionary<string, object> d = new Dictionary<string, object>();
                i++; Space(s, ref i);
                if (i < s.Length && s[i] == '}') { i++; return d; }
                for (;;)
                {
                    Space(s, ref i);
                    string k = Str(s, ref i);
                    Space(s, ref i);
                    if (i >= s.Length || s[i] != ':') throw new Problem("bad-request", "expected : in the request");
                    i++;
                    d[k] = Value(s, ref i);
                    Space(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    if (i < s.Length && s[i] == '}') { i++; return d; }
                    throw new Problem("bad-request", "expected , or } in the request");
                }
            }
            if (c == '[')
            {
                List<object> l = new List<object>();
                i++; Space(s, ref i);
                if (i < s.Length && s[i] == ']') { i++; return l; }
                for (;;)
                {
                    l.Add(Value(s, ref i));
                    Space(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    if (i < s.Length && s[i] == ']') { i++; return l; }
                    throw new Problem("bad-request", "expected , or ] in the request");
                }
            }
            if (c == '"') return Str(s, ref i);
            if (s.Substring(i).StartsWith("true")) { i += 4; return true; }
            if (s.Substring(i).StartsWith("false")) { i += 5; return false; }
            if (s.Substring(i).StartsWith("null")) { i += 4; return null; }
            int start = i;
            while (i < s.Length && "+-0123456789.eE".IndexOf(s[i]) >= 0) i++;
            if (i == start) throw new Problem("bad-request", "unexpected character in the request");
            return double.Parse(s.Substring(start, i - start), CultureInfo.InvariantCulture);
        }
        static string Str(string s, ref int i)
        {
            if (s[i] != '"') throw new Problem("bad-request", "expected a string in the request");
            i++;
            StringBuilder sb = new StringBuilder();
            while (i < s.Length && s[i] != '"')
            {
                char c = s[i++];
                if (c != '\\') { sb.Append(c); continue; }
                char e = s[i++];
                switch (e)
                {
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'u': sb.Append((char)Convert.ToInt32(s.Substring(i, 4), 16)); i += 4; break;
                    default: sb.Append(e); break;
                }
            }
            if (i >= s.Length) throw new Problem("bad-request", "an unterminated string in the request");
            i++;
            return sb.ToString();
        }
    }
}
