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
// THREE THREADS. The main one answers requests: UI Automation, capture, SendInput. The hooks have
// a thread of their own that does nothing but pump messages, because Windows drops a low-level hook
// whose callback is late, silently, and from then on a person moving the mouse would not stop
// anything. The banner has the third. Input the hooks see is TOLD APART BY ITS INJECTED FLAG, never
// by idle time: what SendInput sends carries LLMHF_INJECTED / LLKHF_INJECTED, and a hand on the
// mouse does not.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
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
        public const int WM_MOUSEMOVE = 0x200;
        // What our own SendInput carries in dwExtraInfo, so the hook can count its own input and say
        // it is alive (Helper.Probe). It decides nothing about the person: the injected flag does.
        public static readonly IntPtr MARK = new IntPtr(0x47485354);

        public delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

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
    }

    // -- the person's hand: the hooks, and whether they took the screen ------------------------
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
        public static volatile bool Watching;   // physical input now pauses the ghost
        public static volatile bool Paused;
        public static string PausedBy = "";
        public static long Physical, Injected, Ours, LastPhysicalMs;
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
        // The hook procedures. Public so the self-test can hand one a record of its own: the same
        // procedure, on the path a hand on the mouse takes (Helper "simulate").
        public static IntPtr MouseProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                Native.MSLLHOOKSTRUCT info = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.MSLLHOOKSTRUCT));
                Seen("mouse", (info.flags & Native.LLMHF_INJECTED) != 0, info.dwExtraInfo);
            }
            return Native.CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
        }
        public static IntPtr KeyProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                Native.KBDLLHOOKSTRUCT info = (Native.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.KBDLLHOOKSTRUCT));
                Seen("keyboard", (info.flags & Native.LLKHF_INJECTED) != 0, info.dwExtraInfo);
            }
            return Native.CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
        }
        // Nothing here may be slow: it runs inside every mouse move on the machine.
        static void Seen(string device, bool injected, IntPtr extra)
        {
            if (injected)
            {
                Interlocked.Increment(ref Injected);
                if (extra == Native.MARK) Interlocked.Increment(ref Ours);
                return;
            }
            Interlocked.Increment(ref Physical);
            Interlocked.Exchange(ref LastPhysicalMs, Helper.NowMs());
            if (Watching && !Paused)
            {
                PausedBy = device;
                Paused = true;
                Banner.Say(Banner.PausedText(), 3000);
            }
        }
    }

    // -- the banner: topmost, click-through, never focused, and left out of every capture ------
    public sealed class Banner : Form
    {
        static Banner form;
        static Thread thread;
        static readonly ManualResetEvent ready = new ManualResetEvent(false);
        public static bool CaptureExcluded;
        readonly Label label;
        System.Windows.Forms.Timer hideTimer;

        public static bool Spanish()
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "es";
        }
        public static string UsingText(string name)
        {
            string who = string.IsNullOrEmpty(name) ? "Ghost" : name;
            return Spanish()
                ? who + " est\u00e1 usando la pantalla \u2014 mueve el mouse para detenerlo"
                : who + " is using the screen \u2014 move the mouse to stop";
        }
        public static string PausedText()
        {
            return Spanish() ? "En pausa \u2014 la pantalla es tuya" : "Paused \u2014 the screen is yours";
        }

        Banner()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(20, 24, 28);
            Opacity = 0.92;
            label = new Label();
            label.Dock = DockStyle.Fill;
            label.ForeColor = Color.White;
            label.TextAlign = ContentAlignment.MiddleCenter;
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
        // whose point would fall under it.
        public static void Show(string text, bool low)
        {
            OnUi(delegate
            {
                form.hideTimer.Stop();
                form.label.Text = text;
                Rectangle wa = Screen.PrimaryScreen.WorkingArea;
                int w = Math.Min(wa.Width - 20, 640), h = 40;
                form.Bounds = new Rectangle(wa.Left + (wa.Width - w) / 2, low ? wa.Bottom - h - 6 : wa.Top + 6, w, h);
                if (!form.Visible) form.Show();
                form.TopMost = true;
            });
        }
        public static void Say(string text, int hideAfterMs)
        {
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
        static string ghostName = "";
        static readonly DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        public static long NowMs() { return (long)(DateTime.UtcNow - epoch).TotalMilliseconds; }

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
                case "banner": return DoBanner(req);
                case "release": return Release();
                case "state": return State();
                case "look": return Look(req);
                case "tree": return Tree(req);
                case "resolve": return Resolve(req);
                case "focused": return Focused();
                case "windows": return Windows();
                case "focus": return Focus(req);
                case "click": return Click(req);
                case "type": return TypeKeys(req);
                case "simulate": return Simulate(req);
            }
            throw new Problem("bad-request", "no such op: " + op);
        }

        static Dictionary<string, object> Hello()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["version"] = 1;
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

        // A new request from the person: watching starts (or starts again), unpaused, banner up.
        static Dictionary<string, object> DoWatch(Dictionary<string, object> req)
        {
            ghostName = Str(req, "name");
            if (ghostName.Length > 40) ghostName = ghostName.Substring(0, 40);
            if (!Watch.Start()) throw new Problem("no-hook", "the stop-on-mouse safety could not start: " + Watch.Error);
            Banner.Start();
            Watch.Paused = false;
            Watch.PausedBy = "";
            Watch.Watching = true;
            Banner.Show(Banner.UsingText(ghostName), false);
            return State();
        }
        // The ghost is done with the screen, or has been idle: the person's hand stops nothing now,
        // because nothing is happening, and the banner says nothing that is true.
        static Dictionary<string, object> Release()
        {
            Watch.Watching = false;
            Banner.HideNow();
            return State();
        }
        static Dictionary<string, object> DoBanner(Dictionary<string, object> req)
        {
            if (Bool(req, "show"))
            {
                if (Watch.Paused) throw Paused();
                Banner.Start();
                Banner.Show(Banner.UsingText(ghostName), false);
            }
            else Banner.HideNow();
            return State();
        }
        static Dictionary<string, object> State()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["watching"] = Watch.Watching;
            d["paused"] = Watch.Paused;
            d["pausedBy"] = Watch.PausedBy;
            d["hook"] = Watch.Installed;
            d["physical"] = Interlocked.Read(ref Watch.Physical);
            d["injected"] = Interlocked.Read(ref Watch.Injected);
            d["ours"] = Interlocked.Read(ref Watch.Ours);
            d["captureExcluded"] = Banner.CaptureExcluded;
            d["banner"] = Banner.Showing();
            return d;
        }
        static Problem Paused()
        {
            return new Problem("paused", "paused: the person took the screen");
        }

        // THE SAFETY IS PROVED BEFORE EVERY INPUT, not assumed: an injected move of zero pixels must
        // reach the hook marked as ours. A hook Windows dropped would otherwise leave a ghost typing
        // through a person's hand on the mouse, and nothing would say so.
        static void Probe()
        {
            if (Watch.Paused) throw Paused();
            if (!Watch.Watching || !Watch.Installed) throw new Problem("not-watching", "the screen is not taken: watch first");
            long before = Interlocked.Read(ref Watch.Ours);
            // One pixel there and back: a move of nothing may never reach a hook at all.
            Native.INPUT[] two = new Native.INPUT[2];
            two[0].type = two[1].type = Native.INPUT_MOUSE;
            two[0].U.mi.dwFlags = two[1].U.mi.dwFlags = Native.MOUSEEVENTF_MOVE;
            two[0].U.mi.dx = 1; two[1].U.mi.dx = -1;
            two[0].U.mi.dwExtraInfo = two[1].U.mi.dwExtraInfo = Native.MARK;
            Native.SendInput(2, two, Marshal.SizeOf(typeof(Native.INPUT)));
            for (int i = 0; i < 40 && Interlocked.Read(ref Watch.Ours) == before; i++) Thread.Sleep(10);
            if (Interlocked.Read(ref Watch.Ours) == before)
            {
                Watch.Stop(); Watch.Start();
                throw new Problem("no-hook", "the stop-on-mouse safety is not answering, so nothing was done");
            }
            if (Watch.Paused) throw Paused();
        }

        // -- look --
        static Dictionary<string, object> Look(Dictionary<string, object> req)
        {
            int max = Int(req, "max", 1568);
            IntPtr hwnd = WindowArg(req, false);
            Rectangle r;
            Bitmap shot;
            bool hid = false;
            if (!Banner.CaptureExcluded && Banner.Where() != Rectangle.Empty) { Banner.HideNow(); hid = true; Thread.Sleep(80); }
            try
            {
                if (hwnd != IntPtr.Zero)
                {
                    Native.RECT wr;
                    Native.GetWindowRect(hwnd, out wr);
                    r = new Rectangle(wr.Left, wr.Top, Math.Max(1, wr.Right - wr.Left), Math.Max(1, wr.Bottom - wr.Top));
                    shot = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppArgb);
                    using (Graphics g = Graphics.FromImage(shot))
                    {
                        IntPtr hdc = g.GetHdc();
                        // PW_RENDERFULLCONTENT: the window as it draws itself, even under another one.
                        bool ok = Native.PrintWindow(hwnd, hdc, 2);
                        g.ReleaseHdc(hdc);
                        if (!ok) g.CopyFromScreen(r.Left, r.Top, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
                    }
                }
                else
                {
                    r = SystemInformation.VirtualScreen;
                    shot = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppArgb);
                    using (Graphics g = Graphics.FromImage(shot)) g.CopyFromScreen(r.Left, r.Top, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
                }
            }
            finally { if (hid && Watch.Watching && !Watch.Paused) Banner.Show(Banner.UsingText(ghostName), false); }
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
            if (hwnd != IntPtr.Zero) d["window"] = WindowInfo(hwnd);
            outBmp.Dispose();
            return d;
        }

        // -- what an element is, as the guard reads it --
        static string RuntimeId(AutomationElement e)
        {
            int[] id = e.GetRuntimeId();
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < id.Length; i++) { if (i > 0) sb.Append('.'); sb.Append(id[i]); }
            return sb.ToString();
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
        static Dictionary<string, object> WindowInfo(IntPtr hwnd)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["handle"] = hwnd.ToInt64();
            string title = "";
            try { title = AutomationElement.FromHandle(hwnd).Current.Name ?? ""; } catch { }
            d["title"] = title;
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            d["pid"] = (long)pid;
            string proc = "";
            try { proc = Process.GetProcessById((int)pid).ProcessName; } catch { }
            d["process"] = proc;
            Native.RECT wr;
            if (Native.GetWindowRect(hwnd, out wr)) d["rect"] = new object[] { wr.Left, wr.Top, wr.Right - wr.Left, wr.Bottom - wr.Top };
            d["minimized"] = Native.IsIconic(hwnd);
            return d;
        }

        // A window by its handle or by words in its title; `need` refuses none.
        static IntPtr WindowArg(Dictionary<string, object> req, bool need)
        {
            long h = Long(req, "handle", 0);
            if (h != 0) return new IntPtr(h);
            string title = Str(req, "window");
            if (title.Length == 0) return need ? Native.GetForegroundWindow() : IntPtr.Zero;
            List<IntPtr> found = new List<IntPtr>();
            List<string> names = new List<string>();
            foreach (AutomationElement w in AutomationElement.RootElement.FindAll(TreeScope.Children, Condition.TrueCondition))
            {
                string n = w.Current.Name ?? "";
                if (n.IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0 && w.Current.NativeWindowHandle != 0)
                {
                    found.Add(new IntPtr(w.Current.NativeWindowHandle)); names.Add(n);
                }
            }
            if (found.Count == 1) return found[0];
            if (found.Count == 0) throw new Problem("no-window", "no window's title has \"" + title + "\" in it");
            Dictionary<string, object> extra = new Dictionary<string, object>();
            extra["windows"] = names.ToArray();
            throw new Problem("ambiguous", "more than one window's title has \"" + title + "\" in it", extra);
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
        static Dictionary<string, object> Resolve(Dictionary<string, object> req)
        {
            AutomationElement el;
            int x, y;
            if (req.ContainsKey("x") && req.ContainsKey("y"))
            {
                x = Int(req, "x", 0); y = Int(req, "y", 0);
                el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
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
            d["target"] = Element(el, false);
            d["point"] = new object[] { x, y };
            IntPtr top = TopWindowOf(el);
            if (top != IntPtr.Zero) d["window"] = WindowInfo(top);
            return d;
        }
        static Dictionary<string, object> Focused()
        {
            AutomationElement el = AutomationElement.FocusedElement;
            if (el == null) throw new Problem("not-found", "nothing has the focus");
            Dictionary<string, object> d = new Dictionary<string, object>();
            Dictionary<string, object> t = Element(el, false);
            t["editable"] = Editable(el);
            d["target"] = t;
            IntPtr top = TopWindowOf(el);
            if (top != IntPtr.Zero) d["window"] = WindowInfo(top);
            return d;
        }

        // -- windows --
        static Dictionary<string, object> Windows()
        {
            List<object> list = new List<object>();
            foreach (AutomationElement w in AutomationElement.RootElement.FindAll(TreeScope.Children, Condition.TrueCondition))
            {
                int h = w.Current.NativeWindowHandle;
                if (h == 0 || !Native.IsWindowVisible(new IntPtr(h))) continue;
                if (string.IsNullOrEmpty(w.Current.Name)) continue;
                list.Add(WindowInfo(new IntPtr(h)));
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["windows"] = list.ToArray();
            d["foreground"] = Native.GetForegroundWindow().ToInt64();
            return d;
        }
        static Dictionary<string, object> Focus(Dictionary<string, object> req)
        {
            Probe();
            IntPtr hwnd = WindowArg(req, false);
            if (hwnd == IntPtr.Zero) throw new Problem("bad-request", "say which window");
            Bring(hwnd);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["window"] = WindowInfo(hwnd);
            d["foreground"] = Native.GetForegroundWindow() == hwnd;
            return d;
        }
        static void Bring(IntPtr hwnd)
        {
            if (Native.IsIconic(hwnd)) Native.ShowWindow(hwnd, 9 /* SW_RESTORE */);
            if (Native.GetForegroundWindow() == hwnd) return;
            try { AutomationElement.FromHandle(hwnd).SetFocus(); } catch { }
            if (Native.GetForegroundWindow() != hwnd)
            {
                // Windows gives the foreground to the process that sent the last input; an injected
                // Alt tap makes that this one.
                Key(0x12, false); Key(0x12, true);
                Native.SetForegroundWindow(hwnd);
            }
            for (int i = 0; i < 30 && Native.GetForegroundWindow() != hwnd; i++) Thread.Sleep(10);
        }

        // -- click: only on what the guard was shown --
        static Dictionary<string, object> Click(Dictionary<string, object> req)
        {
            int x = Int(req, "x", int.MinValue), y = Int(req, "y", int.MinValue);
            if (x == int.MinValue || y == int.MinValue) throw new Problem("bad-request", "a click needs x and y");
            string expect = Str(req, "expect");
            long win = Long(req, "handle", 0);
            Probe();
            if (win != 0) Bring(new IntPtr(win));
            // The banner never stands between a click and its target.
            Rectangle b = Banner.Where();
            if (b.Contains(x, y)) { Banner.Show(Banner.UsingText(ghostName), b.Top < 100); Thread.Sleep(60); }
            // THE TARGET IS READ AGAIN AT THE LAST MOMENT. What the guard allowed was an element; a
            // dialog that opened since, or a list that scrolled, puts something else under the point.
            AutomationElement now = AutomationElement.FromPoint(new System.Windows.Point(x, y));
            if (expect.Length > 0 && !Is(now, expect))
            {
                Dictionary<string, object> extra = new Dictionary<string, object>();
                if (now != null) extra["now"] = Element(now, false);
                throw new Problem("changed", "the screen changed: something else is at that point now, so nothing was clicked", extra);
            }
            bool right = Str(req, "button") == "right";
            int times = Bool(req, "double") ? 2 : 1;
            Rectangle vs = SystemInformation.VirtualScreen;
            List<Native.INPUT> seq = new List<Native.INPUT>();
            Native.INPUT mv = new Native.INPUT();
            mv.type = Native.INPUT_MOUSE;
            mv.U.mi.dx = (int)Math.Round((x - vs.Left) * 65535.0 / Math.Max(1, vs.Width - 1));
            mv.U.mi.dy = (int)Math.Round((y - vs.Top) * 65535.0 / Math.Max(1, vs.Height - 1));
            mv.U.mi.dwFlags = Native.MOUSEEVENTF_MOVE | Native.MOUSEEVENTF_ABSOLUTE | Native.MOUSEEVENTF_VIRTUALDESK;
            mv.U.mi.dwExtraInfo = Native.MARK;
            seq.Add(mv);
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
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["clicked"] = new object[] { x, y };
            return d;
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

        // -- type: characters as characters, keys as keys --
        static Dictionary<string, object> TypeKeys(Dictionary<string, object> req)
        {
            string expect = Str(req, "expect");
            Probe();
            if (expect.Length > 0)
            {
                AutomationElement f = AutomationElement.FocusedElement;
                if (f == null || RuntimeId(f) != expect) throw new Problem("changed", "the focus moved since it was checked, so nothing was typed");
            }
            string text = Str(req, "text");
            List<Native.INPUT> seq = new List<Native.INPUT>();
            foreach (char ch in text)
            {
                Native.INPUT down = new Native.INPUT(), up = new Native.INPUT();
                down.type = up.type = Native.INPUT_KEYBOARD;
                down.U.ki.wScan = up.U.ki.wScan = ch;
                down.U.ki.dwFlags = Native.KEYEVENTF_UNICODE;
                up.U.ki.dwFlags = Native.KEYEVENTF_UNICODE | Native.KEYEVENTF_KEYUP;
                down.U.ki.dwExtraInfo = up.U.ki.dwExtraInfo = Native.MARK;
                seq.Add(down); seq.Add(up);
            }
            Send(seq);
            object keys;
            int pressed = 0;
            if (req.TryGetValue("keys", out keys) && keys is List<object>)
            {
                foreach (object k in (List<object>)keys)
                {
                    if (Watch.Paused) throw Paused();
                    Chord(Convert.ToString(k));
                    pressed++;
                }
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["typed"] = text.Length;
            d["keys"] = pressed;
            return d;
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

        // -- the self-test: the hook's own procedure on the path a hand on the mouse takes --
        static Dictionary<string, object> Simulate(Dictionary<string, object> req)
        {
            if (!selfTest) throw new Problem("bad-request", "simulate is for the self-test only");
            bool injected = Bool(req, "injected");
            Native.MSLLHOOKSTRUCT info = new Native.MSLLHOOKSTRUCT();
            info.flags = injected ? Native.LLMHF_INJECTED : 0;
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
        static string Str(Dictionary<string, object> d, string k)
        {
            object v;
            return d.TryGetValue(k, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : "";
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
