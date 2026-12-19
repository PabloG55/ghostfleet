# test/helpers/screen-chromium-probe.ps1 - every way of pressing Enter in a Chromium window that is
# BEHIND another one, tried one at a time on the stand-in chat page (screen-chat.html), with what the
# page says after each. Run by screen-chromium-probe.mjs, which opens the windows; this only measures.
#
# A ROW IS A MEASUREMENT, NOT AN ASSERTION. Each one starts from the same place (the page's own Reset,
# pressed by UI Automation: "hola" in the box, the caret at its end, the box the page's focus), makes
# one delivery, waits, and reads the page's title, the foreground window and the cursor. "sent" is the
# page's own count going up; "kept" is the person's window having the foreground before and after.
#
# The last rows use the person's hands (SendInput after bringing the window forward), the way the
# helper's hands path does, so they say nothing about the background and are marked so.
param([Parameter(Mandatory = $true)][string]$Target, [string]$Chat = 'Stand-in chat', [string]$Cover = 'Stand-in cover', [int]$WaitMs = 60000)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

namespace ChatProbe
{
    public static class N
    {
        public const uint WM_ACTIVATE = 0x0006, WM_SETFOCUS = 0x0007, WM_KILLFOCUS = 0x0008, WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_CHAR = 0x0102;
        public delegate bool EnumProc(IntPtr h, IntPtr l);
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO { public int cbSize; public uint flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
        [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
        [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
        [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
        [DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr res);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO g);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
        [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint c, uint t);
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] i, int cb);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
    }

    public static class Probe
    {
        static IntPtr Top, Cov;
        static int Scan;

        public static string Text(IntPtr h) { StringBuilder sb = new StringBuilder(1024); N.GetWindowText(h, sb, sb.Capacity); return sb.ToString(); }
        public static string Class(IntPtr h) { if (h == IntPtr.Zero) return "(none)"; StringBuilder sb = new StringBuilder(256); N.GetClassName(h, sb, sb.Capacity); return sb.ToString(); }
        public static IntPtr Find(string prefix)
        {
            IntPtr found = IntPtr.Zero;
            N.EnumProc f = delegate (IntPtr h, IntPtr l)
            {
                if (N.IsWindowVisible(h) && Text(h).StartsWith(prefix, StringComparison.Ordinal)) { found = h; return false; }
                return true;
            };
            N.EnumWindows(f, IntPtr.Zero);
            GC.KeepAlive(f);
            return found;
        }
        public static IntPtr Wait(string prefix, int ms)
        {
            for (int t = 0; t <= ms; t += 250) { IntPtr h = Find(prefix); if (h != IntPtr.Zero) return h; Thread.Sleep(250); }
            return IntPtr.Zero;
        }
        public static List<IntPtr> Children(IntPtr top)
        {
            List<IntPtr> all = new List<IntPtr>();
            N.EnumProc f = delegate (IntPtr h, IntPtr l) { all.Add(h); return true; };
            N.EnumChildWindows(top, f, IntPtr.Zero);
            GC.KeepAlive(f);
            return all;
        }
        public static IntPtr ChildOf(IntPtr top, string cls) { foreach (IntPtr h in Children(top)) if (Class(h) == cls) return h; return IntPtr.Zero; }
        public static IntPtr ThreadFocus(IntPtr top)
        {
            uint pid;
            uint tid = N.GetWindowThreadProcessId(top, out pid);
            N.GUITHREADINFO gi = new N.GUITHREADINFO();
            gi.cbSize = Marshal.SizeOf(typeof(N.GUITHREADINFO));
            return tid != 0 && N.GetGUIThreadInfo(tid, ref gi) ? gi.hwndFocus : IntPtr.Zero;
        }
        public static Dictionary<string, string> State()
        {
            Dictionary<string, string> d = new Dictionary<string, string>();
            foreach (string part in Text(Top).Split('|')) { int i = part.IndexOf('='); if (i > 0) d[part.Substring(0, i)] = part.Substring(i + 1); }
            return d;
        }
        static string Get(Dictionary<string, string> d, string k) { string v; return d.TryGetValue(k, out v) ? v : "?"; }
        static string Cell(string s) { return (s ?? "").Replace("|", "\\|").Replace("\r", "").Replace("\n", " "); }

        // -- UI Automation --
        static AutomationElement ById(string id, int ms)
        {
            for (int t = 0; t <= ms; t += 250)
            {
                try
                {
                    AutomationElement e = AutomationElement.FromHandle(Top).FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, id));
                    if (e != null) return e;
                }
                catch (Exception) { }
                Thread.Sleep(250);
            }
            return null;
        }
        // A pattern's call on a thread of its own, as the helper makes it: given 1.5 s.
        static string Run(ThreadStart a)
        {
            Exception err = null;
            Thread t = new Thread(delegate () { try { a(); } catch (Exception e) { err = e; } });
            t.IsBackground = true;
            t.Start();
            if (!t.Join(1500)) return "still running after 1.5 s";
            return err == null ? "" : err.GetType().Name + ": " + err.Message;
        }
        static string Invoke(AutomationElement e)
        {
            object p;
            if (e == null) return "not found";
            if (!e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) return "offers no Invoke";
            InvokePattern ip = (InvokePattern)p;
            return Run(delegate { ip.Invoke(); });
        }
        static string Patterns(AutomationElement e)
        {
            if (e == null) return "(not found)";
            List<string> names = new List<string>();
            foreach (AutomationPattern p in e.GetSupportedPatterns()) names.Add(p.ProgrammaticName.Replace("PatternIdentifiers.Pattern", ""));
            AutomationElement.AutomationElementInformation c = e.Current;
            return c.ControlType.ProgrammaticName.Replace("ControlType.", "") + " \"" + c.Name + "\", framework " + (c.FrameworkId == "" ? "(none)" : c.FrameworkId)
                + ", own window " + c.NativeWindowHandle + ", keyboard focus " + c.HasKeyboardFocus + ", patterns " + string.Join(" ", names.ToArray());
        }
        // "reset": Enter sends; "plain": Enter is the editor's own line break.
        static string Reset(string id)
        {
            string how = Invoke(ById(id, 5000));
            string snd = id == "plain" ? "0" : "1";
            for (int t = 0; t < 4000; t += 100)
            {
                Dictionary<string, string> s = State();
                if (Get(s, "box") == "\"hola\"" && Get(s, "kd") == "0:" && Get(s, "act") == "1" && Get(s, "snd") == snd) return how;
                Thread.Sleep(100);
            }
            return (how.Length > 0 ? how + "; " : "") + "the page did not reset: " + Text(Top);
        }
        // The person's window is still ABOVE the app: in front is not enough, since a window can be
        // raised over another without taking the foreground, and the person would see it.
        static bool Below(IntPtr top)
        {
            for (IntPtr h = N.GetWindow(Cov, 2 /* GW_HWNDNEXT */); h != IntPtr.Zero; h = N.GetWindow(h, 2)) if (h == top) return true;
            return false;
        }

        // -- the person's mouse and keyboard, for the hands rows and to put their window back in front --
        static N.INPUT KeyIn(int vk, bool up)
        {
            N.INPUT k = new N.INPUT();
            k.type = 1;
            k.U.ki.wVk = (ushort)vk;
            k.U.ki.wScan = (ushort)N.MapVirtualKey((uint)vk, 0);
            k.U.ki.dwFlags = up ? 2u : 0u;
            return k;
        }
        static void Input(params N.INPUT[] seq) { N.SendInput((uint)seq.Length, seq, Marshal.SizeOf(typeof(N.INPUT))); }
        public static void Front(IntPtr h)
        {
            if (N.GetForegroundWindow() == h) return;
            Input(KeyIn(0x12, false), KeyIn(0x12, true));
            N.SetForegroundWindow(h);
            for (int i = 0; i < 100 && N.GetForegroundWindow() != h; i++) Thread.Sleep(20);
        }

        // -- messages --
        static bool Msg(IntPtr h, uint m, int w, uint l, bool post)
        {
            IntPtr lp = new IntPtr(unchecked((int)l));
            if (post) return N.PostMessage(h, m, new IntPtr(w), lp);
            IntPtr res;
            return N.SendMessageTimeout(h, m, new IntPtr(w), lp, 0x2 /* SMTO_ABORTIFHUNG */, 2000, out res) != IntPtr.Zero;
        }
        // Enter as messages: lParam is the repeat count, the scan code at bit 16, the extended bit at 24;
        // a key-up also carries the previous-state and transition bits.
        static string Enter(IntPtr h, bool withChar, bool post, int scan, bool ext, int repeat)
        {
            if (h == IntPtr.Zero) return "there is no such window";
            uint b = (uint)(repeat & 0xFFFF) | ((uint)scan << 16) | (ext ? 1u << 24 : 0u);
            bool ok = Msg(h, N.WM_KEYDOWN, 0x0D, b, post);
            if (withChar) ok = Msg(h, N.WM_CHAR, 0x0D, b, post) && ok;
            ok = Msg(h, N.WM_KEYUP, 0x0D, b | 0xC0000000u, post) && ok;
            return ok ? "" : "Windows did not take a message (error " + Marshal.GetLastWin32Error() + ")";
        }

        public delegate string Act();
        class Outcome { public bool Sent, Ready, Kept; public Dictionary<string, string> S0, S1; public string Note, ResetNote; }
        // One delivery from the page's own Reset: "Ready" is the person's window in front and above the
        // app before it; "Kept" is that still so after, and the cursor where it was.
        static Outcome Once(string resetId, Act act)
        {
            Outcome o = new Outcome();
            o.ResetNote = Reset(resetId);
            Front(Cov);
            Thread.Sleep(200);
            IntPtr fg0 = N.GetForegroundWindow();
            N.POINT c0; N.GetCursorPos(out c0);
            bool below0 = Below(Top);
            o.S0 = State();
            try { o.Note = act(); } catch (Exception e) { o.Note = "threw " + e.GetType().Name + ": " + e.Message; }
            Thread.Sleep(900);
            o.S1 = State();
            IntPtr fg1 = N.GetForegroundWindow();
            N.POINT c1; N.GetCursorPos(out c1);
            int n0, n1;
            int.TryParse(Get(o.S0, "sent"), out n0);
            int.TryParse(Get(o.S1, "sent"), out n1);
            o.Sent = n1 > n0;
            o.Ready = fg0 == Cov && below0;
            o.Kept = o.Ready && fg1 == Cov && Below(Top) && c0.x == c1.x && c0.y == c1.y;
            Front(Cov);
            Thread.Sleep(200);
            return o;
        }
        static string Trial(string way, bool hands, Act act)
        {
            Outcome o = Once("reset", act);
            string at = "vis " + Get(o.S0, "vis") + ", focus " + Get(o.S0, "foc") + ", box focused " + Get(o.S0, "act");
            List<string> notes = new List<string>();
            if (o.ResetNote.Length > 0) notes.Add("reset: " + o.ResetNote);
            if (!string.IsNullOrEmpty(o.Note)) notes.Add(o.Note);
            if (!o.Ready) notes.Add("the person's window was not in front of it before");
            return "| " + Cell(way) + " | " + (o.Sent ? "**sent** (" + Cell(Get(o.S1, "via")) + ")" : "no") + " | " + Cell(Get(o.S1, "kd")) + " | " + Cell(Get(o.S1, "kp"))
                + " | " + Cell(Get(o.S1, "in")) + " | " + Cell(Get(o.S1, "box")) + " | " + (hands ? "hands" : o.Kept ? "yes" : "**NO**") + " | " + at + " | " + Cell(string.Join("; ", notes.ToArray())) + " |";
        }
        // The same delivery `times` times: how often it sent, how often the person's window stayed in
        // front and above with the cursor still, how many line breaks went into the box, and the last
        // run's keydowns and box.
        static string Repeat(string way, int times, string resetId, Act act)
        {
            int sent = 0, kept = 0, ready = 0, nl = 0;
            Dictionary<string, string> last = null;
            List<string> notes = new List<string>();
            for (int i = 0; i < times; i++)
            {
                Outcome o = Once(resetId, act);
                string extra = (o.ResetNote.Length > 0 ? "reset: " + o.ResetNote : "") + (string.IsNullOrEmpty(o.Note) ? "" : o.Note);
                if (extra.Length > 0 && !notes.Contains(extra)) notes.Add(extra);
                if (!o.Ready) { if (!notes.Contains("not in front before")) notes.Add("not in front before"); continue; }
                ready++;
                if (o.Sent) sent++;
                if (o.Kept) kept++;
                int n; if (int.TryParse(Get(o.S1, "nl"), out n)) nl += n;
                last = o.S1;
            }
            return "| " + Cell(way) + " | " + sent + " of " + ready + " | " + kept + " of " + ready + " | " + nl + " | " + (last == null ? "" : Cell(Get(last, "kd")) + " | " + Cell(Get(last, "kp")) + " | " + Cell(Get(last, "box")))
                + " | " + Cell(string.Join("; ", notes.ToArray())) + " |";
        }
        // THE WINDOW TOLD IT IS ACTIVE, the keys, and told it is not. Chromium routes a key to the page only
        // while its widget is active, and it learns that from WM_ACTIVATE alone: nothing about the real
        // foreground changes. Its own handling of WM_ACTIVATE runs as a task it posts to itself, so when
        // the keys and the "inactive" go is what these rows vary:
        //   A    activate sent; keys posted; 500 ms; inactive sent (the first table's row)
        //   D    activate sent; keys posted; inactive posted behind them, so taken after them
        //   D80  as D, with 80 ms after the activate for its task to run
        //   B    all four posted          C  all four sent
        static string Behind(int[] vks, bool withChar, string how)
        {
            IntPtr fg = N.GetForegroundWindow();
            uint other = unchecked((uint)fg.ToInt64());
            bool ok = Msg(Top, N.WM_ACTIVATE, 1 /* WA_ACTIVE */, other, how == "B");
            if (how == "D80") Thread.Sleep(80);
            foreach (int vk in vks)
            {
                uint b = 1u | ((uint)N.MapVirtualKey((uint)vk, 0) << 16);
                ok = Msg(Top, N.WM_KEYDOWN, vk, b, how != "C") && ok;
                if (withChar) ok = Msg(Top, N.WM_CHAR, vk, b, how != "C") && ok;
                ok = Msg(Top, N.WM_KEYUP, vk, b | 0xC0000000u, how != "C") && ok;
            }
            if (how == "A") Thread.Sleep(500);
            ok = Msg(Top, N.WM_ACTIVATE, 0 /* WA_INACTIVE */, other, how != "A" && how != "C") && ok;
            return ok ? "" : "Windows did not take a message (error " + Marshal.GetLastWin32Error() + ")";
        }

        public static List<string> Measure(IntPtr top, IntPtr cover, string layout)
        {
            Top = top; Cov = cover;
            Scan = (int)N.MapVirtualKey(0x0D, 0);
            List<string> rows = new List<string>();
            Front(Cov);
            Thread.Sleep(300);
            IntPtr R = ChildOf(top, "Chrome_RenderWidgetHostHWND");
            IntPtr F = ThreadFocus(top);
            List<string> kids = new List<string>();
            foreach (IntPtr h in Children(top)) kids.Add(Class(h));
            uint pid;
            N.GetWindowThreadProcessId(top, out pid);
            string version = "";
            try { Process p = Process.GetProcessById((int)pid); version = p.ProcessName + " " + p.MainModule.FileVersionInfo.ProductVersion; } catch (Exception e) { version = "(version: " + e.Message + ")"; }
            N.RECT wr; N.GetWindowRect(top, out wr);
            Reset("reset");
            rows.Add("**" + layout + "** - " + version + "; window " + Class(top) + " at " + wr.Left + "," + wr.Top + " " + (wr.Right - wr.Left) + "x" + (wr.Bottom - wr.Top)
                + "; its child windows: " + (kids.Count == 0 ? "none" : string.Join(", ", kids.ToArray())) + "; its thread's focus window: " + Class(F) + (F == top ? " (the top-level itself)" : F == R && R != IntPtr.Zero ? " (the RenderWidgetHostHWND)" : "")
                + "; in front: " + Class(N.GetForegroundWindow()) + " \"" + Text(N.GetForegroundWindow()) + "\"");
            rows.Add("");
            rows.Add("- the box: " + Patterns(ById("box", 3000)));
            rows.Add("- the Send button: " + Patterns(ById("send", 3000)));
            rows.Add("");
            rows.Add("| way (Enter, \"hola\" in the box) | sent? | keydowns the page saw | keypress | beforeinput | box after | person's window kept in front, cursor still | the page when it was sent | notes |");
            rows.Add("|---|---|---|---|---|---|---|---|---|");
            rows.Add(Trial("KEYDOWN + CHAR + KEYUP posted to the thread's focus window (today's way)", false, delegate { return Enter(ThreadFocus(Top), true, true, Scan, false, 1); }));
            rows.Add(Trial("KEYDOWN + CHAR + KEYUP posted to the top-level Chrome_WidgetWin_1", false, delegate { return Enter(Top, true, true, Scan, false, 1); }));
            rows.Add(Trial("KEYDOWN + CHAR + KEYUP posted to Chrome_RenderWidgetHostHWND", false, delegate { return Enter(R, true, true, Scan, false, 1); }));
            rows.Add(Trial("KEYDOWN + KEYUP posted (no WM_CHAR) to the top-level", false, delegate { return Enter(Top, false, true, Scan, false, 1); }));
            rows.Add(Trial("KEYDOWN + KEYUP posted (no WM_CHAR) to Chrome_RenderWidgetHostHWND", false, delegate { return Enter(R, false, true, Scan, false, 1); }));
            rows.Add(Trial("KEYDOWN + KEYUP posted to the top-level, scan code 0", false, delegate { return Enter(Top, false, true, 0, false, 1); }));
            rows.Add(Trial("KEYDOWN + KEYUP posted to the top-level, extended bit (keypad Enter)", false, delegate { return Enter(Top, false, true, Scan, true, 1); }));
            rows.Add(Trial("KEYDOWN + KEYUP posted to the top-level, repeat count 0", false, delegate { return Enter(Top, false, true, Scan, false, 0); }));
            rows.Add(Trial("KEYDOWN + KEYUP sent (SendMessage) to the top-level", false, delegate { return Enter(Top, false, false, Scan, false, 1); }));
            rows.Add(Trial("KEYDOWN + CHAR + KEYUP sent (SendMessage) to the top-level", false, delegate { return Enter(Top, true, false, Scan, false, 1); }));
            rows.Add(Trial("KEYDOWN + KEYUP sent (SendMessage) to Chrome_RenderWidgetHostHWND", false, delegate { return Enter(R, false, false, Scan, false, 1); }));
            rows.Add(Trial("WM_CHAR 0x0D alone, posted to the top-level", false, delegate { return Msg(Top, N.WM_CHAR, 0x0D, 1u | ((uint)Scan << 16), true) ? "" : "not taken"; }));
            rows.Add(Trial("WM_SETFOCUS sent to the top-level, then KEYDOWN + KEYUP posted", false, delegate {
                Msg(Top, N.WM_SETFOCUS, 0, 0, false);
                string r = Enter(Top, false, true, Scan, false, 1);
                Thread.Sleep(500);
                Msg(Top, N.WM_KILLFOCUS, 0, 0, false);
                return r;
            }));
            rows.Add(Trial("WM_ACTIVATE (active) sent to the top-level, then KEYDOWN + KEYUP posted, then WM_ACTIVATE (inactive)", false, delegate {
                Msg(Top, N.WM_ACTIVATE, 1 /* WA_ACTIVE */, 0, false);
                string r = Enter(Top, false, true, Scan, false, 1);
                Thread.Sleep(500);
                Msg(Top, N.WM_ACTIVATE, 0 /* WA_INACTIVE */, 0, false);
                return r;
            }));
            rows.Add(Trial("UI Automation SetFocus on the box, then KEYDOWN + KEYUP posted to the top-level", false, delegate {
                AutomationElement b = ById("box", 2000);
                string f = b == null ? "no box" : Run(delegate { b.SetFocus(); });
                Thread.Sleep(200);
                return (f.Length > 0 ? "SetFocus: " + f + "; " : "") + Enter(Top, false, true, Scan, false, 1);
            }));
            rows.Add(Trial("UI Automation Invoke on the Send button", false, delegate { return Invoke(ById("send", 2000)); }));
            rows.Add(Trial("UI Automation Value.SetValue(\"hola mundo\") on the box (typing, not Enter)", false, delegate {
                AutomationElement b = ById("box", 2000);
                object p;
                if (b == null) return "no box";
                if (!b.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return "offers no Value";
                ValuePattern vp = (ValuePattern)p;
                return Run(delegate { vp.SetValue("hola mundo"); });
            }));
            rows.Add(Trial("hands, as today when the ghost typed by window: brought forward, focus put on the thread's focus window's element, Enter by SendInput", true, delegate {
                Front(Top);
                IntPtr f = ThreadFocus(Top);
                AutomationElement e = AutomationElement.FromHandle(f != IntPtr.Zero ? f : Top);
                string r = Run(delegate { e.SetFocus(); });
                Thread.Sleep(150);
                Input(KeyIn(0x0D, false), KeyIn(0x0D, true));
                return "focused " + Patterns(e).Split(',')[0] + (r.Length > 0 ? " (" + r + ")" : "");
            }));
            rows.Add(Trial("hands: brought forward, nothing else focused, Enter by SendInput", true, delegate {
                Front(Top);
                Thread.Sleep(150);
                Input(KeyIn(0x0D, false), KeyIn(0x0D, true));
                AutomationElement fe = AutomationElement.FocusedElement;
                return "focused after: " + (fe == null ? "(none)" : Patterns(fe).Split(',')[0]);
            }));
            rows.Add(Trial("hands: brought forward, focus put on the box by UI Automation, Enter by SendInput", true, delegate {
                Front(Top);
                AutomationElement b = ById("box", 2000);
                string r = b == null ? "no box" : Run(delegate { b.SetFocus(); });
                Thread.Sleep(150);
                Input(KeyIn(0x0D, false), KeyIn(0x0D, true));
                return r;
            }));
            int[] enter = new int[] { 0x0D }, back = new int[] { 0x08 };
            rows.Add("");
            rows.Add("Activated by message, ten times each:");
            rows.Add("");
            rows.Add("| way | sent | person's window kept in front and above, cursor still | line breaks into the box, all runs | keydowns (last run) | keypress (last run) | box after (last run) | notes |");
            rows.Add("|---|---|---|---|---|---|---|---|");
            rows.Add(Repeat("A: WM_ACTIVATE sent, KEYDOWN + KEYUP posted, 500 ms, WM_ACTIVATE (inactive) sent", 10, "reset", delegate { return Behind(enter, false, "A"); }));
            rows.Add(Repeat("D: WM_ACTIVATE sent, KEYDOWN + KEYUP posted, WM_ACTIVATE (inactive) posted behind them", 10, "reset", delegate { return Behind(enter, false, "D"); }));
            rows.Add(Repeat("D80: as D, 80 ms after the WM_ACTIVATE", 10, "reset", delegate { return Behind(enter, false, "D80"); }));
            rows.Add(Repeat("B: all four posted", 10, "reset", delegate { return Behind(enter, false, "B"); }));
            rows.Add(Repeat("C: all four sent (SendMessage)", 10, "reset", delegate { return Behind(enter, false, "C"); }));
            rows.Add(Repeat("D80 with WM_CHAR posted too", 3, "reset", delegate { return Behind(enter, true, "D80"); }));
            rows.Add(Repeat("D80, on a page that does not catch Enter (one line break is what a real Enter makes)", 3, "plain", delegate { return Behind(enter, false, "D80"); }));
            rows.Add(Repeat("D80 with WM_CHAR posted too, on a page that does not catch Enter", 3, "plain", delegate { return Behind(enter, true, "D80"); }));
            rows.Add(Repeat("A, on a page that does not catch Enter", 3, "plain", delegate { return Behind(enter, false, "A"); }));
            rows.Add(Repeat("D80, Backspace (\"hola\" should be \"hol\")", 3, "reset", delegate { return Behind(back, false, "D80"); }));
            return rows;
        }
        public static void Move(IntPtr top, int x, int y, int w, int h)
        {
            N.SetWindowPos(top, IntPtr.Zero, x, y, w, h, 0x10 | 0x4 /* NOACTIVATE | NOZORDER */);
        }
    }
}
'@

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$refs = @(
  [System.Windows.Automation.AutomationElement].Assembly.Location,
  [System.Windows.Automation.ControlType].Assembly.Location,
  [System.Windows.Point].Assembly.Location,
  [System.Diagnostics.Process].Assembly.Location
)
Add-Type -TypeDefinition $source -ReferencedAssemblies $refs -Language CSharp

$top = [ChatProbe.Probe]::Wait($Chat, $WaitMs)
if ($top -eq [IntPtr]::Zero) { Write-Output "**$Target**: no window's title starts with `"$Chat`""; exit 0 }
$cov = [ChatProbe.Probe]::Wait($Cover, $WaitMs)
if ($cov -eq [IntPtr]::Zero) { Write-Output "**$Target**: the covering window did not open"; exit 0 }

# Half of it out from under the person's window, then all of it under: a Chromium window that is
# wholly covered is marked occluded and its page hidden, which can change what reaches it.
[ChatProbe.Probe]::Move($top, 400, 200, 520, 420)
Start-Sleep -Milliseconds 1500
[ChatProbe.Probe]::Measure($top, $cov, "$Target, half covered") | ForEach-Object { Write-Output $_ }
Write-Output ''
[ChatProbe.Probe]::Move($top, 100, 120, 480, 380)
Start-Sleep -Milliseconds 2500
[ChatProbe.Probe]::Measure($top, $cov, "$Target, wholly covered") | ForEach-Object { Write-Output $_ }
