// lib/ghost-screen.mjs — a ghost's hands and eyes on a Windows desktop or a Mac's: the hop to the
// helper, the helper's protocol, and when the screen is the ghost's to use.
//
// On Windows the ghost runs in WSL on the PC whose screen it uses, so its tools (mcp/ghost-screen.mjs)
// cross to Windows through WSL's interop: `powershell.exe` started from Linux is a Windows process
// with the person's own desktop, and lib/screen/ghost-screen.ps1 compiles the helper there from
// Windows' own parts. Nothing is installed on either side. On a Mac the helper is an app of its own,
// made once from lib/screen/GhostScreenMac.swift (THE MAC, below), since macOS lets an app, and not a
// script, read and press other apps' windows. Both speak the same lines, and everything from Screen
// down is the same for both but the ways a press is tried in the background.
//
// NOTHING THE GHOST SAYS RIDES THE COMMAND LINE. A command line from Linux to a Windows program is
// re-joined into one string and split again by that program's own rules, which are not a shell's:
// a quote or a backslash in a field's text would come out as a different string, or as a second
// argument. So the command line is fixed (helperCommand, and the suite checks it word for word
// against a stub), and every request goes over stdin as a JSON line with each character above
// 0x7e escaped, both ways, so no code page between the two halves can change a name.
//
// THE PERSON'S MOUSE AND KEYBOARD STAY THEIRS (Screen, below). The ghost works in the background:
// it sees one window at a time, even covered (PrintWindow), reads it through UI Automation, and
// presses through what the app offers (its UI Automation patterns) or a message to the window, and
// neither moves the cursor or the focus. Each press is read again after, and the answer and the
// audit say which way it went. Only when no way works does the ghost ask the owner for the person's
// mouse and keyboard, with the same box as any held call; once allowed, that is this request (until
// `done`, or RELEASE_MS without a call), or that program from now on. With them, a banner says so,
// a move of the person's mouse does not stop it (the helper puts the cursor back and the banner turns
// to an alert), typing makes it wait for them, and ONE Esc from them stops it at once: every call then
// answers "paused" until their own next word, a message or their answer to a box (lib/ghost-watch.mjs
// keeps when, in files the ghost cannot write), and not until any prompt that starts it a turn.
//
// EVERY PRESS IS ASKED FIRST (`check`): the server (lib/ghosts.mjs screenCheck) says whether the
// ghost may use the screen at all, and holds a press on something that issues, sends, pays, deletes
// or voids, or that has no name (lib/ghost-guard.mjs screenDecide), and one that only finishes something
// (Confirm) where its window shows that money leaves (readWindow). What it is shown is what the
// helper read at the target, and the helper reads it again just before each way it tries: if
// something else is there by then, nothing is pressed. A press in the background is a press.
//
// A PASSWORD MANAGER'S WINDOW IS NEVER LOOKED INSIDE (barred, below; lib/ghost-vaults.mjs says which are
// one's). That is asked before the guard and before the helper reads, pictures or presses anything, so no
// Always, no switch and no yes of the owner's reaches it.
//
// A WINDOW IS LET SETTLE after a press before what it holds is told (settled, below), and SEVERAL STEPS GO
// IN ONE CALL (steps). Neither knows a way of its own to press: each step is the call it would have been.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as spawnChild, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { amountsIn, browserRefusal, finishesHow, moneyWord, noticeSays, screenKinds, windowAsked, windowSays } from './ghost-guard.mjs';
import { stubPorts } from './ghost-net.mjs';
import { profileWords } from './screen-open.mjs';
import { Vaults, addressVaultWords, macApps, macDrawn, screenVaultWords, vaultPage, vaultTitle, vaultWords } from './ghost-vaults.mjs';
import { addressKey, digest, dropPause, factsOf, keepPause, liftedSince, movedOn, pauseOf, readTree, tabNow, tabsOf, watchSaid, WATCH_OVER } from './ghost-watch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HELPER_SCRIPT = path.join(ROOT, 'lib', 'screen', 'ghost-screen.ps1');
export const WIN_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
export const RELEASE_MS = 20000;
export const LOOKS_KEPT = 10;

// ── the hop ──────────────────────────────────────────────────────────────────────────────────
export function isWsl(env = process.env, read = (f) => fs.readFileSync(f, 'utf8')) {
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return true;
  try { return /microsoft|wsl/i.test(read('/proc/sys/kernel/osrelease')); } catch { return false; }
}
// powershell.exe as WSL's PATH has it (it carries Windows' own PATH by default), else where
// Windows keeps it: a WSL whose PATH was trimmed of Windows' still has the drive.
export function findPowershell(env = process.env, exists = fs.existsSync) {
  for (const d of String(env.PATH || '').split(':').filter(Boolean)) {
    const f = path.join(d, 'powershell.exe');
    if (exists(f)) return f;
  }
  return exists(WIN_POWERSHELL) ? WIN_POWERSHELL : null;
}
// WHETHER THE SCREEN PATH CAN WORK ON THIS MACHINE, in a word, for the Edit sheet's switch and the
// route that turns it on: 'ok' on Windows itself and in a WSL that can start Windows PowerShell;
// 'no-powershell' in a WSL that cannot; on a Mac, 'ok' once its helper is made and both of its
// switches in System Settings are on, else 'mac-setup', 'mac-tools' (nothing to make it with) or
// 'mac-old' (before macOS 14); 'not-windows' anywhere else (a Linux box, a company container). On
// Windows it starts no process, since the ghosts list asks it; on a Mac it asks the helper's own
// --status, the one way to know what macOS has let that app do. GHOSTFLEET_SCREEN_ROOT stands a
// folder in for the machine, as GHOSTFLEET_MEMORY_ROOT does for memory: its
// proc/sys/kernel/osrelease says whether it is WSL, and the powershell.exe under its mnt/c whether
// Windows can be reached; a SystemVersion.plist under it makes it a Mac, whose helper says what
// its ghostfleet-screen.json says. The real machine's environment is not read under it, so a check
// on a Mac can draw the switch as it is on a Windows PC, and the other way round.
export const screenHere = (o = {}) => screenState(o).here;
export function screenState({ platform = process.platform, env = process.env, root = env.GHOSTFLEET_SCREEN_ROOT || null,
                              exists = fs.existsSync, read = (f) => fs.readFileSync(f, 'utf8'), run = execFileSync } = {}) {
  if (root ? exists(path.join(root, MAC_VERSION_FILE)) : platform === 'darwin') return macState({ root, env, exists, read, run });
  return { here: windowsHere({ platform, env, root, exists, read }) };
}
function windowsHere({ platform, env, root, exists, read }) {
  if (root) {
    let wsl = false;
    try { wsl = /microsoft|wsl/i.test(read(path.join(root, 'proc/sys/kernel/osrelease'))); } catch {}
    if (!wsl) return 'not-windows';
    return exists(path.join(root, WIN_POWERSHELL)) ? 'ok' : 'no-powershell';
  }
  if (platform === 'win32') return 'ok';
  if (platform !== 'linux' || !isWsl(env, read)) return 'not-windows';
  return findPowershell(env, exists) ? 'ok' : 'no-powershell';
}
// ── THE MAC ──────────────────────────────────────────────────────────────────────────────────
// The helper is an app of its own (lib/screen/GhostScreenMac.swift), made here from its source with
// Apple's compiler and signed with no identity ("ad hoc"): Accessibility and Screen Recording are
// switches macOS keeps for an app, by its id and its signature, so the switches the owner turns on
// are this app's and no other program's. An ad-hoc signature is the hash of the program itself, so
// the switches hold for as long as the program is the same: an update of ghostfleet that does not
// change the source keeps them, and one that does makes the app again (macOS then asks for both
// again, and a row left by the old program does not count for the new one, so the sheet says to remove
// it with − and press Open). GHOSTFLEET_SCREEN_SIGN names a signing
// identity of the owner's own instead, whose signature survives being made again.
//   It is made only by the owner's own button (screenSetup in lib/ghosts.mjs), never by a ghost and
// never when the list is read. GHOSTFLEET_SCREEN_APP puts it somewhere else (a check, a worktree).
export const MAC_SOURCE = path.join(ROOT, 'lib', 'screen', 'GhostScreenMac.swift');
export const MAC_ID = 'dev.ghostfleet.screen';
export const MAC_NAME = 'Ghostfleet Screen';
export const MAC_MIN = 14;
const MAC_VERSION_FILE = 'System/Library/CoreServices/SystemVersion.plist';
// How it is made, which decides with the source whether it must be made again.
const MAC_RECIPE = 'xcrun swiftc -O -swift-version 5 -target macos14.0; codesign --identifier dev.ghostfleet.screen; plist 1';
export const macApp = (env = process.env) => env.GHOSTFLEET_SCREEN_APP || path.join(os.homedir(), 'Library', 'Application Support', 'ghostfleet', `${MAC_NAME}.app`);
export const macBinary = (app) => path.join(app, 'Contents', 'MacOS', 'ghost-screen');
// EVERY START OF THE MAC'S HELPER goes through lib/screen/mac-start.js, which makes it its own program
// to macOS whoever started it (that file says why it cannot do so alone, and why this lends nothing):
// the ghost's tool (helperCommand), what the sheet reads (macStatus) and what asks macOS to list it
// (screenSetup in lib/ghosts.mjs). One way in, because two of them disagreed: the sheet's --status ran
// under a fleet-serve that was alive and said both switches were on, while the ghost's own helper,
// under a tmux server whose starter had gone, was refused.
export const MAC_START = path.join(ROOT, 'lib', 'screen', 'mac-start.js');
export const macCommand = (app, args) => ({ file: '/usr/bin/osascript', args: ['-l', 'JavaScript', MAC_START, macBinary(app), ...args] });
export function macSourceHash(read = (f) => fs.readFileSync(f)) {
  return createHash('sha256').update(MAC_RECIPE).update(read(MAC_SOURCE)).digest('hex').slice(0, 16);
}
// 'current' (made from this source), 'stale' (from another), or 'missing'.
export function macBuilt(app = macApp(), { exists = fs.existsSync, read = (f) => fs.readFileSync(f, 'utf8'), hash = null } = {}) {
  if (!exists(macBinary(app))) return 'missing';
  let plist = '';
  try { plist = read(path.join(app, 'Contents', 'Info.plist')); } catch { return 'missing'; }
  const m = /<key>GhostfleetSourceHash<\/key>\s*<string>([0-9a-f]+)<\/string>/.exec(plist);
  return m && m[1] === (hash || macSourceHash()) ? 'current' : 'stale';
}
// Apple's compiler, without asking for it: xcode-select -p says where the developer tools are and
// opens nothing (xcrun, on a Mac without them, opens a box offering to install them).
export function macTools({ run = execFileSync, exists = fs.existsSync } = {}) {
  let dev = '';
  try { dev = String(run('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })).trim(); } catch { return false; }
  return !!dev && [path.join(dev, 'Toolchains', 'XcodeDefault.xctoolchain', 'usr', 'bin', 'swiftc'), path.join(dev, 'usr', 'bin', 'swiftc')].some(f => exists(f));
}
// What macOS has let the helper do, asked of the helper itself: {accessibility, recording, …}.
export function macStatus(app = macApp(), { run = execFileSync } = {}) {
  try {
    const c = macCommand(app, ['--status']);
    const out = String(run(c.file, c.args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }));
    return JSON.parse(out.trim().split('\n').pop());
  } catch { return null; }
}
// REFUSED BY macOS, said from here and not in the helper's words. Those send the owner to "which switch
// to turn on" whatever the reason, and once sent one to a sheet with both switches on, where there was
// nothing to turn on. `what` is the switch the helper was refused, `mac` what the Mac says of its
// switches now (screenState's `mac`), read after the refusal.
const MAC_GRANTS = { accessibility: ['Accessibility', 'nothing in a window can be read or pressed'],
                     recording: ['Screen & System Audio Recording', 'no window can be seen (tree, click and type still work)'] };
export const refusedWhat = (v) => (v === 'recording' ? 'recording' : 'accessibility');
// Whether the refusal is one no switch explains.
export const refusedWhileOn = (what, mac) => !!mac && mac.built === 'current' && mac[refusedWhat(what)] === true;
export function refusedWords(what, mac = null) {
  const [name, lost] = MAC_GRANTS[refusedWhat(what)];
  const so = `macOS refused ghostfleet's screen helper ${name}, so ${lost}. Nothing was done.`;
  if (refusedWhileOn(what, mac)) {
    return `${so} That switch IS on for it on this Mac, so do not send the owner to turn one on: none is missing. The helper was stopped and your next call starts a new one, so try once more. `
      + 'If it is refused again, tell the owner in one line: both switches are on and macOS still refuses, and turning Use the screen off and on again in the Edit sheet of this ghost restarts it.';
  }
  if (mac) return `${so} Tell the owner in one line: the Edit sheet of this ghost, under Use the screen, names what is off on this Mac.`;
  return `${so} Ghostfleet could not be asked whether that switch is on, so do not say that it is off. Tell the owner in one line what was refused.`;
}
// SOMEONE IS SIGNED IN AT A MAC'S SCREEN when its console is this user's: loginwindow gives
// /dev/console to whoever signs in at the screen, takes it back for root at the login window, and
// gives it to the other user after a switch. It is asked here, of the Mac, and not of the helper,
// whose `interactive` is false on every Mac. It looks in CGSessionCopyCurrentDictionary() under the
// string "kCGSessionOnConsoleKey", which is the NAME of Apple's constant: the constant's value, the
// key the dictionary really has, is "kCGSSessionOnConsoleKey", with two S's. Measured on a Mac with
// its owner at the screen, the key as written read false in a tmux pane (launchd's Background
// session), in an app started by LaunchServices and in a LaunchAgent (both Aqua), and the two-S key
// read true in all three. So the session never mattered; the spelling did.
//   The helper has the right key now. The console is still asked here, because an owner's helper is
// made again only when they set it up again, and the one they have may be the old one.
export function macSignedIn({ stat = fs.statSync, uid = typeof process.getuid === 'function' ? process.getuid() : -1 } = {}) {
  try { return stat('/dev/console').uid === uid; } catch { return false; }
}
// Whether THIS user's screen is locked. With it locked, the Accessibility API answers every app with
// no windows at all, so a ghost reads an empty list as "the tool cannot see" when the tool is fine and
// the person has to unlock. The console user's entry in IOConsoleUsers carries CGSSessionScreenIsLocked
// (and the kCGSSessionUserIDKey of whose it is); one `ioreg` read answers, with no helper in it, so
// not a byte of lib/screen/GhostScreenMac.swift moves (every byte of that is in macSourceHash).
// Anything unreadable is NOT locked: a parse failure must never block a screen that works.
export function macLocked({ run = (cmd, args, opts) => execFileSync(cmd, args, opts), uid = typeof process.getuid === 'function' ? process.getuid() : -1 } = {}) {
  try {
    const xml = String(run('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'], { encoding: 'utf8', timeout: 2000, maxBuffer: 8 << 20, stdio: ['ignore', 'pipe', 'ignore'] }));
    const at = xml.indexOf('<key>IOConsoleUsers</key>');
    if (at < 0) return false;
    const arr = xml.slice(at).match(/<array>([\s\S]*?)<\/array>/);
    if (!arr) return false;
    for (const d of arr[1].split('</dict>')) {
      const id = d.match(/<key>kCGSSessionUserIDKey<\/key>\s*<integer>(\d+)<\/integer>/);
      if (!id || Number(id[1]) !== uid) continue;
      return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(d);
    }
    return false;
  } catch { return false; }
}
export const LOCKED = 'this Mac\'s screen is locked, so no window can be seen or pressed; it works again once the person unlocks it';
// WHETHER A WINDOW IS STILL OPEN, WHEN ACCESSIBILITY SAYS IT IS NOT. An app lists its windows of the
// Space in view only, so one the person left on another Space reads exactly like one they closed. The
// window server lists them all, by the same numbers. true, false, or null when it did not answer.
const THERE = `function run(argv) { ObjC.import('CoreGraphics');
  const l = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0));
  for (let i = 0; i < l.count; i++) if (Number(ObjC.unwrap(l.objectAtIndex(i).objectForKey('kCGWindowNumber'))) === Number(argv[0])) return 'yes';
  return l.count > 0 ? 'no' : ''; }`;
export function macWindowThere(handle, { run = execFileSync } = {}) {
  try { const s = String(run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', THERE, String(handle)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })).trim(); return s === 'yes' ? true : s === 'no' ? false : null; }
  catch { return null; }
}
export const macPlist = (hash) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${MAC_ID}</string>
  <key>CFBundleName</key><string>${MAC_NAME}</string>
  <key>CFBundleDisplayName</key><string>${MAC_NAME}</string>
  <key>CFBundleExecutable</key><string>ghost-screen</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>${hash}</string>
  <key>LSMinimumSystemVersion</key><string>${MAC_MIN}.0</string>
  <key>LSUIElement</key><true/>
  <key>GhostfleetSourceHash</key><string>${hash}</string>
</dict>
</plist>
`;
// Made beside where it goes and put in its place in one rename, so a helper that is running, or a
// look at the app halfway through, never finds half an app. { ok, text }.
export function macBuild({ app = macApp(), run = execFileSync, sign = process.env.GHOSTFLEET_SCREEN_SIGN || '-', arch = process.arch } = {}) {
  const hash = macSourceHash();
  const dir = path.dirname(app);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(dir, '.ghost-screen-build-'));
  try {
    const out = path.join(tmp, path.basename(app));
    fs.mkdirSync(path.join(out, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(out, 'Contents', 'Info.plist'), macPlist(hash));
    const target = `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos${MAC_MIN}.0`;
    run('/usr/bin/xcrun', ['-sdk', 'macosx', 'swiftc', '-O', '-swift-version', '5', '-target', target, '-module-cache-path', path.join(tmp, 'cache'),
                           MAC_SOURCE, '-o', macBinary(out)], { timeout: 600000, stdio: ['ignore', 'pipe', 'pipe'] });
    run('/usr/bin/codesign', ['--force', '--sign', sign, '--identifier', MAC_ID, out], { timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
    const old = path.join(tmp, 'old.app');
    if (fs.existsSync(app)) fs.renameSync(app, old);
    fs.renameSync(out, app);
    return { ok: true, text: `${MAC_NAME} was made at ${app.replace(os.homedir(), '~')}` };
  } catch (e) {
    const err = String(e.stderr || e.message || e).trim().split('\n').filter(Boolean).slice(-3).join(' ');
    return { ok: false, text: `${MAC_NAME} could not be made: ${err.slice(0, 400)}` };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
function macState({ root, env, exists, read, run }) {
  let macos = '';
  try { macos = /<key>ProductVersion<\/key>\s*<string>([\d.]+)<\/string>/.exec(read(root ? path.join(root, MAC_VERSION_FILE) : `/${MAC_VERSION_FILE}`))?.[1] || ''; } catch {}
  const app = macApp(env);
  let mac;
  if (root) {
    let j = {};
    try { j = JSON.parse(read(path.join(root, 'ghostfleet-screen.json'))); } catch {}
    mac = { macos, built: ['current', 'stale', 'missing'].includes(j.built) ? j.built : 'missing', tools: j.tools !== false,
            accessibility: j.accessibility === true, recording: j.recording === true };
  } else {
    const built = macBuilt(app, { exists });
    const st = built === 'current' ? macStatus(app, { run }) : null;
    mac = { macos, built, tools: built === 'current' || macTools({ run, exists }), accessibility: st?.accessibility === true, recording: st?.recording === true };
  }
  const major = parseInt(macos, 10) || 0;
  const here = major && major < MAC_MIN ? 'mac-old'
    : mac.built !== 'current' && !mac.tools ? 'mac-tools'
    : mac.built === 'current' && mac.accessibility && mac.recording ? 'ok' : 'mac-setup';
  return { here, mac: { ...mac, app: app.replace(os.homedir(), '~') } };
}

// A Linux path as Windows names it: wslpath, run with the path as its own argument (never a shell).
export function wslWinPath(p, run = (f, a) => execFileSync(f, a, { encoding: 'utf8', timeout: 10000 })) {
  const out = String(run('wslpath', ['-w', p])).replace(/\r?\n$/, '');
  if (!out || /[\r\n]/.test(out)) throw new Error(`wslpath gave no single path for ${p}`);
  return out;
}
// The fixed command line that starts the helper: { file, args, cwd }, or { error } in words.
export function helperCommand({ platform = process.platform, wsl = null, env = process.env, script = HELPER_SCRIPT, exists = fs.existsSync,
                                 winPath = wslWinPath, selfTest = false } = {}) {
  const tail = ['-Serve', ...(selfTest ? ['-SelfTest'] : [])];
  const head = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
  // A Mac: its own helper app, once the owner has had it made from this source.
  if (platform === 'darwin') {
    const app = macApp(env), built = macBuilt(app, { exists });
    if (built === 'current') return { ...macCommand(app, ['--serve', ...(selfTest ? ['--self-test'] : [])]), cwd: undefined };
    return { error: built === 'missing'
      ? 'the screen helper is not set up on this Mac yet. Nothing was done. Tell the owner in one line: the Edit sheet of this ghost, under Use the screen, sets it up'
      : 'the screen helper on this Mac is from another version of ghostfleet. Nothing was done. Tell the owner in one line: the Edit sheet of this ghost, under Use the screen, sets it up again' };
  }
  if (platform === 'win32') {
    const root = env.SystemRoot || 'C:\\Windows';
    return { file: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: [...head, script, ...tail], cwd: undefined };
  }
  const inWsl = wsl === null ? platform === 'linux' && isWsl(env) : wsl;
  if (!inWsl) return { error: 'this computer has no screen to use: the screen tools work on a Mac, and on a Windows PC from its WSL' };
  const ps = findPowershell(env, exists);
  if (!ps) return { error: 'Windows PowerShell is not reachable from WSL here (interop is off, or the C: drive is not mounted)' };
  let win;
  try { win = winPath(script); } catch (e) { return { error: `the helper's path could not be given to Windows: ${e.message}` }; }
  // A Windows program started from a folder inside WSL gets a \\wsl.localhost path as its folder,
  // which some refuse; the C: drive is a folder every one of them takes.
  return { file: ps, args: [...head, win, ...tail], cwd: exists('/mnt/c') ? '/mnt/c' : undefined };
}

// ── the helper's protocol ────────────────────────────────────────────────────────────────────
export const asciiJson = (v) => JSON.stringify(v).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
export class Helper {
  constructor(cmd, { spawn = spawnChild, timeoutMs = 30000, startMs = 90000 } = {}) {
    this.cmd = cmd; this.spawn = spawn; this.timeoutMs = timeoutMs; this.startMs = startMs;
    this.proc = null; this.waiting = new Map(); this.seq = 0; this.err = ''; this.buf = '';
  }
  get running() { return !!this.proc && this.proc.exitCode === null && !this.proc.killed; }
  start() {
    if (this.running) return;
    const p = this.spawn(this.cmd.file, this.cmd.args, { cwd: this.cmd.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc = p;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        let j = null;
        try { j = JSON.parse(line); } catch { continue; }
        const w = j && this.waiting.get(j.id);
        if (w) { this.waiting.delete(j.id); clearTimeout(w.timer); w.resolve(j); }
      }
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => { this.err = (this.err + d).slice(-2000); });
    // One closed and started again (refused, below) may end after the new one was asked something:
    // what is waiting is the new one's by then.
    const gone = (why) => {
      if (this.proc && this.proc !== p) return;
      for (const [, w] of this.waiting) { clearTimeout(w.timer); w.resolve({ ok: false, error: 'helper-gone', text: `the screen helper stopped (${why})${this.err.trim() ? `: ${this.err.trim().split('\n').slice(-3).join(' ')}` : ''}` }); }
      this.waiting.clear();
    };
    p.on('exit', (code) => gone(`exit ${code}`));
    p.on('error', (e) => gone(e.message));
    p.stdin.on('error', () => {});
  }
  request(op, args = {}, { timeoutMs = null } = {}) {
    this.start();
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve({ ok: false, error: 'timeout', text: `the screen helper did not answer ${op}` }); },
        timeoutMs ?? (id === 1 ? this.startMs : this.timeoutMs));
      this.waiting.set(id, { resolve, timer });
      try { this.proc.stdin.write(`${asciiJson({ ...args, op, id })}\n`); }
      catch (e) { clearTimeout(timer); this.waiting.delete(id); resolve({ ok: false, error: 'helper-gone', text: e.message }); }
    });
  }
  close() {
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch {}
    const p = this.proc; this.proc = null;
    setTimeout(() => { if (p.exitCode === null) { try { p.kill(); } catch {} } }, 3000).unref();
  }
}

// ── the screen, as the ghost's tools use it ──────────────────────────────────────────────────
export const PAUSED = 'paused: the person pressed Esc. Nothing more was done. Stop here: say in one short line what you were doing, and end your turn. You can go on after their next message.';
// A helper that started again while the ghost had the person's mouse was not listening for Esc
// while it was down, so that counts as one.
export const PAUSED_LOST = 'paused: the screen helper started again while you had the person\'s mouse, so an Esc from them could have been missed. Nothing more was done. Stop here: say in one short line what you were doing, and end your turn. You can go on after their next message.';
// How long after the person's last key the ghost goes on typing with their keyboard.
export const QUIET_MS = 1500;
// How long it waits for a person who keeps typing before it gives the keyboard up for this call.
export const TYPE_WAIT_MS = 30000;
// How long a press is remembered as tried in the background: as long as an Allow once lasts
// (lib/ghost-guard.mjs LIMITS.onceTtl), so the ghost's retry after the owner answers is the same press.
export const MEMO_MS = 30 * 60 * 1000;
const fail = (text) => ({ isError: true, content: [{ type: 'text', text }] });
const say = (text) => ({ content: [{ type: 'text', text }] });
const clip = (s, n) => String(s ?? '').slice(0, n);
const thing = (t) => (t.name ? `"${t.name}"` : `the ${t.type || 'thing'} with no name`);
const low = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
const upper = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
// In which window, and by its handle when the ghost chose the window by one: so it can tell the person
// which of two windows with one title it used.
const inW = (w, win = null) => (w.title ? ` in "${w.title}"${win ? ` (handle ${win.handle})` : ''}` : '');

// WINDOWS THAT SHARE A TITLE. The helper offers only windows a person could use (shown, not cloaked,
// a Store app's frame and its content as one), so two left with one title are two real windows, and
// the ghost chooses between them by the handle the windows tool gives each: never the helper, by a
// guess. A handle is a whole number; the tools take it beside `window`, or instead of it.
const WINDOW_TOOLS = new Set(['focus', 'look', 'tree', 'click', 'type', 'watch']);
export function handleOf(v) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d{1,16}\s*$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// One window as the ghost is told of it: what tells two with one title apart is their program, their
// size and place, whether one is minimized, and which is in front.
export function windowLine(w, front = false) {
  const r = Array.isArray(w.rect) && w.rect.length === 4 && w.rect[2] > 0 && w.rect[3] > 0 ? `, ${w.rect[2]}×${w.rect[3]} at ${w.rect[0]},${w.rect[1]}` : '';
  return `- handle ${w.handle}: ${w.veil || `"${w.title}"`} (${w.process}${w.minimized ? ', minimized' : ''})${r}${front ? ' — in front' : ''}`;
}

// A WEB PAGE, by its address: what the ghost is told (no query and no fragment, where a token rides),
// and what says two readings are of one page (a page that moves by its fragment, `#/clients`, is
// another page at each).
export function pageKey(url) {
  try { const u = new URL(String(url)); return `${u.host ? `${u.protocol}//${u.host}` : u.protocol}${u.pathname}${/^#[!/]/.test(u.hash) ? u.hash.split('?')[0] : ''}`.slice(0, 500); }
  catch { return ''; }
}
export const pageWords = (p) => `${p?.title ? `"${clip(p.title, 80)}" ` : ''}${clip(pageKey(p?.url), 200)}`.trim() || 'a page with no address';
// THIS COMPUTER'S OWN GHOSTFLEET, open in the owner's browser, is where the owner answers a ghost's
// holds. A page in a browser can be read and pressed, so a ghost could allow itself what it asked for:
// it never presses there. `fleet` is { ports, hosts }: the server's own port on this machine, and the
// names it answers on.
export function fleetPage(page, fleet = {}) {
  return [page?.url, ...(Array.isArray(page?.frames) ? page.frames : [])].filter(Boolean).some((u) => {
    if (browserRefusal(u, fleet.ports || [], [])?.why === 'fleet') return true;
    try { return (fleet.hosts || []).includes(new URL(u).hostname.toLowerCase()); } catch { return false; }
  });
}
// A PAGE WHOSE WINDOW IS FULLY COVERED. macOS tells the browser it cannot be seen, and the browser stops
// saying what it shows, though a press still reaches it. That is never a reason for the person's mouse:
// what is missing is a look, and a strip of the window gives it.
export const COVERED = 'Nothing of that window shows on the screen (it looks fully covered by others, or is minimized or on another Space), and a browser does not say what such a page shows. Ask the person in one line to let a part of it show, then call tree on it again; or call open with the page\'s address, for a window of your own. Never ask for their mouse for this.';
const VAULT_WATCH = 'that window shows a password manager now, which a ghost never looks inside';
// While a window is watched, how often its whole page is read (watchLook).
export const FULL_MS = 15000;
// How long a window that `open` asked for is waited for, and how often it is looked for.
export const OPEN_MS = 12000;
const OPEN_EVERY = 100;

// What text is typed at and is picked from instead, by the type the helpers give it (press).
const PICKED_FROM = new Set(['ComboBox', 'List', 'ListItem', 'Button', 'SplitButton', 'MenuItem', 'RadioButton', 'CheckBox', 'DataItem', 'TreeItem']);

// THE WAYS A PRESS IS TRIED IN THE BACKGROUND, in order, none of which moves the person's cursor or
// focus: first what the app says the thing does (a UI Automation pattern), then a message to its
// window. Each one is read again after (the helper's `bg`): `done` when the window changed, `none`
// when it surely did nothing (not offered, refused, or a state that can be read and did not move),
// and `unclear` when it was delivered and nothing readable changed. `none` goes on to the next way;
// `unclear` stops, since a second way after a press that did work would press twice.
//   A click on an item of a list, a tree or a set of tabs SELECTS it, and its Invoke is what a double
// click does (opens the file, the record), so a single click on one is never an Invoke.
const ITEM_TYPES = new Set(['ListItem', 'TreeItem', 'DataItem', 'TabItem', 'RadioButton']);
export function clickRoutes({ type = '', button = 'left', double = false } = {}) {
  if (button === 'right') return ['mouse'];
  if (double) return ITEM_TYPES.has(type) ? ['invoke', 'default', 'mouse'] : ['mouse'];
  if (ITEM_TYPES.has(type)) return ['select', 'mouse'];
  return ['invoke', 'toggle', 'expand', 'select', 'default', 'bm_click', 'mouse'];
}
// Keys a message can carry. A key with a modifier cannot: a posted message does not change what the
// app reads as held down (GetKeyState), so Ctrl+S would arrive as S. Those need the person's keyboard.
export const POSTED_KEYS = new Set(['enter', 'tab', 'escape', 'space', 'backspace', 'delete', 'insert', 'up', 'down', 'left', 'right',
  'home', 'end', 'pageup', 'pagedown', ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)]);
export const keyPostable = (k) => POSTED_KEYS.has(String(k).toLowerCase());
export const PATTERN_ROUTES = new Set(['invoke', 'toggle', 'select', 'expand', 'default', 'value']);
// ON A MAC every way in the background is the app's own accessibility, since a key or a click posted
// to an app goes to whatever has the person's mouse and keyboard, not to that app: AXPress (and
// AXPick) on what can be pressed, AXSelected on a row of a list, AXOpen for a double click. A right
// click opens a menu, and a native menu holds the mouse and keyboard while it is open, so it is the
// person's hands or nothing; the helper says the same of a pop-up button pressed in the background.
export function macClickRoutes({ type = '', button = 'left', double = false } = {}) {
  if (button === 'right') return [];
  if (double) return ITEM_TYPES.has(type) ? ['open'] : [];
  if (type === 'ListItem' || type === 'TreeItem' || type === 'DataItem') return ['select', 'press'];
  if (type === 'TabItem' || type === 'RadioButton') return ['press'];
  return ['press', 'pick'];
}
export const macClickWhy = ({ button = 'left', double = false } = {}) => (button === 'right'
  ? 'a right click opens a menu, and on a Mac a menu holds the mouse and keyboard while it is open'
  : double ? 'a double click on a Mac is made only with the mouse' : '');
// The keys a field offers as its own actions: Enter as AXConfirm, Esc as AXCancel. Any other key
// exists only on the keyboard.
export const MAC_KEYS = new Set(['enter', 'escape']);
export const macKeyable = (k) => MAC_KEYS.has(String(k).toLowerCase().replace(/^return$/, 'enter').replace(/^esc$/, 'escape'));
const MAC_HOW = { press: 'AXPress', pick: 'AXPick', confirm: 'AXConfirm', open: 'AXOpen', select: 'AXSelected', expand: 'AXDisclosing',
                  value: 'AXValue', seltext: 'AXSelectedText', keys: 'AXConfirm/AXCancel' };
// A FIELD THAT CANNOT BE SET NOW MAY BE A MOMENT LATER: one that had taken text in the background answered
// that its text could not be set, once, and its owner, away from the Mac, was asked for the keyboard. So a
// field is looked at again for this long before anyone is asked, and only while every answer was one the
// helper gives BEFORE it sends anything (its deliver(), in these words): after any other the text may be in
// the field, and would go in twice.
export const LOOK_AGAIN_MS = 1800;
const LOOK_AGAIN_EVERY = 200;
export const MAC_UNSET = 'its text cannot be set';
export const MAC_UNSENT = new Set([MAC_UNSET, 'it takes no text at its caret', 'its caret cannot be put at its end',
  'a page\'s field takes no text at its caret from outside']);
// A PRESS IS ANSWERED BEFORE WHAT IT STARTED IS OVER: the helper waits for the first thing that changes, and
// a page says "Checking…" first. So a reading soon after a press is taken again until two of them, STILL_MS
// apart, are the same, and at most until SETTLE_MS after the last press, however long the ghost took to ask.
// A window that is still changing then (a stopwatch, a video in a picture) is told as it is, with the words
// that say so. STILL_MS is longer than most things take to slide or fade, and what ticks slower than that
// (a clock with seconds) counts as still between two ticks, since waiting it out would cost every reading
// of that window the whole four seconds.
export const SETTLE_MS = 4000;
export const STILL_MS = 300;
// What a window shows while it works, which can stand still in what is read of it while it turns on the
// screen: a progress bar, or words like "Loading…". One that was there when the ghost last read the window does
// not count (File Explorer keeps a progress bar in its address bar for good); in a window it never read, any does.
// The words are any "Saving…" or "Guardando…", and not the "Save as…" of a button that opens a dialog.
const WORKING = /^(\p{L}+(ing|ando|iendo|yendo)|please wait|espere|un momento)([ ,][^.…]{0,60})?(\.\.\.|…)$/iu;
const signsOf = (r) => (r.elements || []).filter(e => e.type === 'ProgressBar' || WORKING.test(String(e.name || '').trim())).map(e => `${e.type} ${e.name || ''}`);
// A reading as one string to compare with the next: the picture, or everything the tree says but the ids.
const sight = (op, r) => (op === 'look' ? String(r.png) : JSON.stringify([r.window?.title, r.page?.url, (r.elements || []).map(e => [e.depth, e.type, e.name, e.value, e.enabled, e.rect, e.selected])]));
export const MOVING = (again) => ` It was still changing ${SETTLE_MS / 1000} seconds after your last press (something in it that moves by itself, or that is not done yet), so this is how it was at that moment. If what you wait for is not in it, ${again}.`;
// SEVERAL STEPS IN ONE CALL, at most this many: the fields of an ordinary form, its button and a look at what
// came. Each can wait SETTLE_MS, so a call stays under a minute, and what the ghost chose without seeing the
// window in between stays short.
export const STEPS_MAX = 8;
const STEP_PRESSES = new Set(['click', 'type']), STEP_READS = new Set(['tree', 'look']);
const STEP_KEEPS = { click: ['name', 'automationId', 'index', 'button', 'double'], type: ['name', 'automationId', 'index', 'text', 'keys', 'replace'], tree: ['depth'], look: [] };
export const STOPPED = 'stopped: this call was taken back before it was over. Nothing more was done.';
export function routeHow(route, { button = 'left', double = false, replace = false } = {}, mac = false) {
  if (mac) return MAC_HOW[route] || route;
  return { invoke: 'Invoke', toggle: 'Toggle', select: 'SelectionItem.Select', expand: 'ExpandCollapse', default: 'LegacyIAccessible.DoDefaultAction',
           value: 'Value.SetValue', bm_click: 'BM_CLICK', settext: replace ? 'WM_SETTEXT' : 'EM_REPLACESEL', keys: 'WM_KEYDOWN/WM_CHAR',
           mouse: button === 'right' ? 'WM_RBUTTONDOWN/UP' : double ? 'WM_LBUTTONDBLCLK' : 'WM_LBUTTONDOWN/UP' }[route] || route;
}
// AFTER AN ENTER the helper reads the field again (its answer's `stayed`, given only after an Enter):
// one that sends on Enter is emptied by it, so text still in it is a message that did not go.
// Whatever pressed it, a person's own Enter would do the same there, so the ghost is pointed at the
// window and not at the person (a chat app built on Chromium took a background Enter as a line
// break, and the ghost told the person to press it).
export const STAYED = ' The field still holds its text after Enter, so if Enter was meant to send it, it did not: look at the window, and if it has a button that sends, click that. Do not ask the person to press Enter.';
// A press made with the person's mouse and keyboard that failed is not handed back to them.
export const NO_HAND_BACK = ' You had the person\'s mouse and keyboard for this, so do not ask them to press it themselves: look again, and say in one line what did not work.';
const wayWords = (d) => (d.way === 'foreground'
  ? `with the person's mouse and keyboard (allowed ${d.by === 'always' ? `for ${d.process || 'this program'}` : 'once'} by the owner)`
  : `in the background, by ${d.route} ${d.how}`);

const SEE_IT = ' Look again to see what it did.';
const wordsOf = (out) => (out.content || []).map(c => c.text || '').filter(Boolean).join(' ').trim();
// A step as the ghost is told of it: by what the ghost itself called it, and never what it types.
const stepWords = (s) => (STEP_READS.has(s.do) ? s.do : `${s.do === 'type' ? (typeof s.text === 'string' && s.text ? 'type into' : `press ${(s.keys || []).join(', ')} in`) : s.button === 'right' ? 'right-click' : s.double === true ? 'double-click' : 'click'} "${clip(s.name || s.automationId, 80)}"`);
// What is wrong with a list of steps before any of it is done, in words, or ''. Its shape only: whether a step
// may be made is asked when its turn comes.
export function stepsWrong(list) {
  if (!list.length) return 'steps takes a list of steps, each with do: click, type, tree or look';
  if (list.length > STEPS_MAX) return `that is ${list.length} steps, and one call takes at most ${STEPS_MAX}: send the first ones, and look before the rest`;
  for (const [i, s] of list.entries()) {
    const n = `step ${i + 1}`;
    if (!s || typeof s !== 'object' || !(STEP_PRESSES.has(s.do) || STEP_READS.has(s.do))) return `${n} says no do of click, type, tree or look`;
    if (['window', 'handle'].some(k => s[k] !== undefined)) return `${n} names a window of its own: all the steps are in the one window beside them`;
    if (['x', 'y'].some(k => s[k] !== undefined)) return `${n} is a point of a picture, which is only for a click of its own: name the thing as tree shows it`;
    const odd = Object.keys(s).find(k => k !== 'do' && s[k] !== undefined && !STEP_KEEPS[s.do].includes(k));
    if (odd) return `${n} has ${clip(odd, 40)}, which a ${s.do} step does not take`;
    if (STEP_READS.has(s.do)) { if (i < list.length - 1) return `${n} is a ${s.do}, which can only be the last: what comes after it has to be chosen once you have read it`; continue; }
    if (![s.name, s.automationId].some(v => typeof v === 'string' && v.trim())) return `${n} names nothing: each click and field is said by its name or its automation id, as tree shows it`;
    if (s.do === 'type' && !(typeof s.text === 'string' && s.text) && !(Array.isArray(s.keys) && s.keys.length)) return `${n} has no text to type and no keys to press`;
  }
  return '';
}

// WHAT THE WINDOW SAYS AROUND A PRESS, from the tree the helper gives (lib/ghost-guard.mjs windowAsked says for which
// presses): { shows: { read, amounts, word }, more }. An amount with a currency and a word that says money leaves, each
// found by the guard's own lists, and nothing else of the window.
//   WHERE IT LOOKS is the nearest thing around the button that is a window, a dialog or a sheet; else the page, and with no page
// the window. A GROUP IS NONE OF THESE, whatever text it has: a browser on a Mac gives one for many a plain div, and a footer
// that said "Step 2 of 2" beside Confirm hid the sum above it. So did one that said "By continuing you accept our Privacy Policy".
//   WHOSE WORDS COUNT: every text's, and the names of the other controls by the one list of words that say money leaves. What only a page
// says ("You send") counts in its text alone. No other control's name counts for a button that only goes on, Next: a page of
// results has a Buy beside every price. Nor for the answer to a notice about cookies: a group that says so, with no amount in
// it, and a button that is how one answers it (finishesHow). The page's own text counts for these too.
//   `read` is false when nothing but buttons, menus and titles could be read there, or the button is not in the tree: an app
// that draws its own text names its buttons and says nothing of the sum beside them. `more`: what was left out of a
// tree cut at its limit could still say it.
const SILENT = new Set(['Window', 'TitleBar', 'Button', 'SplitButton', 'MenuItem', 'MenuBar', 'Menu', 'ToolBar', 'ScrollBar', 'Thumb', 'Separator', 'Pane', 'Image', 'Tab', 'TabItem',
  'Document', 'Group', 'ProgressBar']);
const LABELLED = new Set(['Button', 'SplitButton', 'MenuItem', 'TabItem', 'Hyperlink', 'CheckBox', 'RadioButton']);
const CONTROLS = new Set(['Button', 'SplitButton', 'MenuItem', 'TabItem', 'Hyperlink']);
const OWN_TEXT = new Set(['Text', 'ListItem', 'DataItem', 'TreeItem']);
const A_COIN = /^(?:[\p{Sc}]|[a-z]{1,2}[$]|s\/\.?|bs\.?|[a-z]{3})$/iu, A_NUMBER = /^[-+]?\d[\d.,'’ ]*$/;
// A dialog by its type, or by its class: a Mac's subrole ends in it, and so does a page's "modal-dialog". "dialog-footer" is
// only the part with the button, and the sum is above it.
const isDialog = (e) => e.type === 'Window' || /dialog(?=\s|$)/i.test(e.className || '');
export const SHOWS_MAX = 2000;
export function readWindow(r, target, typed = null) {
  const all = r.elements || [], at = all.findIndex(e => e.runtimeId && e.runtimeId === target.runtimeId), cut = r.truncated === true;
  if (at < 0) return { shows: { read: false, amounts: [], word: '' }, more: cut };
  const depth = (i) => all[i].depth || 0, endOf = (i) => { let j = i + 1; while (j < all.length && depth(j) > depth(i)) j++; return j; };
  // What is inside the button is the button, and so for every other label.
  const inside = (is) => new Set(all.flatMap((e, i) => (is(e, i) ? Array.from({ length: endOf(i) - i - 1 }, (_, k) => i + 1 + k) : [])));
  const label = inside((e, i) => LABELLED.has(e.type) || i === at), named = inside((e, i) => CONTROLS.has(e.type) || i === at), control = (i) => named.has(i) || CONTROLS.has(all[i].type);
  const how = typed ? {} : finishesHow(all[at]);
  const words = (e) => (e.password ? [e.name] : [e.name, e.help, ['Document', 'Hyperlink'].includes(e.type) || /^[a-z][a-z+.-]*:\/\//i.test(e.value || '') ? '' : e.value]).map(x => String(x || '').trim()).filter(Boolean);
  const says = (i, own) => { for (let j = i + 1, to = endOf(i); j < to; j++) if (j !== at && !label.has(j) && (own ? OWN_TEXT.has(all[j].type) : !SILENT.has(all[j].type)) && words(all[j]).length) return true; return false; };
  const up = [];
  for (let i = at - 1, d = depth(at); i >= 0; i--) if (depth(i) < d) { up.push(i); d = depth(i); }
  const page = up.filter(i => all[i].type === 'Document').at(-1) ?? 0;
  const scan = (from, others = true) => {
    const amounts = [];
    let word = '', was = [];
    for (let i = from, to = endOf(from); i < to; i++) {
      if (i === at && typed === null) continue;
      let said = words(all[i]);
      // What is about to be typed there is what Enter would send.
      if (i === at && !all[i].password && typed.text) said = [...[all[i].name, all[i].help].filter(Boolean), `${typed.replace ? '' : all[i].value || ''}${typed.text}`];
      if (!said.length) continue;
      for (const x of said) { if (others || !control(i)) word ||= moneyWord(x, { page: !control(i) }); for (const sum of amountsIn(x)) amounts.push([i, sum]); }
      // A page often gives "$" and "250.00" as two texts, one after the other.
      for (const [a, b] of was.flatMap(a => said.map(b => [a, b]))) if ((A_COIN.test(a) && A_NUMBER.test(b)) || (A_NUMBER.test(a) && A_COIN.test(b))) for (const sum of amountsIn(`${a} ${b}`)) amounts.push([i, sum]);
      was = said;
    }
    return { amounts, word };
  };
  const around = up.find(i => i > page && isDialog(all[i]) && says(i, false)) ?? page;
  const aside = (i) => { for (let j = i, to = endOf(i); j < to; j++) if ((j === i || (OWN_TEXT.has(all[j].type) && !label.has(j))) && words(all[j]).some(noticeSays)) return true; return false; };
  const notice = how.answers && up.some(i => i > around && all[i].type === 'Group' && says(i, true) && aside(i) && !scan(i).amounts.length);
  const from = around, to = endOf(from), { amounts, word } = scan(from, !how.goesOn && !notice);
  const sums = [...new Set(amounts.sort((a, b) => Math.abs(a[0] - at) - Math.abs(b[0] - at)).map(([, sum]) => sum))].slice(0, 20), money = sums.length > 0 && (!!word || how.enough === true);
  // A browser whose page is not shown says its own buttons and no more.
  const read = money || (says(from, false) && !(r.pageMissing && from === 0));
  return { shows: { read, amounts: sums, word: sums.length ? word : '' }, more: cut && !money && to === all.length };
}

// helper: a Helper (or anything with request/close); check(req) → {verdict, reason?, text?, by?};
// dir: the ghost's folder, where the person's last word and an Esc of theirs are kept (lib/ghost-watch.mjs),
// and without which an Esc is never lifted; shots: where looks are kept; signedIn():
// whether someone is signed in at a Mac's screen (macSignedIn; Windows' helper answers that itself).
export class Screen {
  constructor({ helper, check, name = 'Ghost', dir = null, shots = null, now = () => Date.now(), releaseMs = RELEASE_MS,
                timers = { setTimeout, clearTimeout }, sleep = null, signedIn = macSignedIn, locked = macLocked, there = macWindowThere, opener = null, fleet = () => ({}),
                apps = macApps, drawn = macDrawn }) {
    this.helper = helper; this.check = check; this.name = name; this.dir = dir; this.shots = shots; this.signedIn = signedIn; this.locked = locked;
    this.now = now; this.releaseMs = releaseMs; this.timers = timers;
    this.sleep = sleep || ((ms) => new Promise(r => this.timers.setTimeout(r, ms)));
    this.taken = false; this.mode = null; this.where = null;
    // An Esc from before this session started is still one.
    const p = dir ? pauseOf(dir) : null;
    this.pausedAt = p ? p.at : 0; this.pausedWhy = p && p.lost ? PAUSED_LOST : PAUSED;
    // opener: what opens an address in the owner's browser (lib/screen-open.mjs Opener), on a Mac;
    // fleet(): this computer's own ghostfleet, whose page a ghost never presses in (fleetPage).
    this.opener = opener; this.fleet = fleet;
    // The watch on a window the owner has a step in (lib/ghost-watch.mjs Watcher), given by its server.
    this.watcher = null; this.watchOver = false; this.there = there;
    // The page each window showed when the ghost last read it, by the window's handle.
    this.read = new Map();
    this.vaults = new Vaults({ request: (op, a) => this.request(op, a), mac: () => this.mac, now, apps, drawn });
    // The windows `open` made, by handle: the ghost's own, and the only ones it moves (showMine).
    this.mine = new Set();
    this.lastLook = null; this.idle = null; this.hello = null; this.lookN = 0; this.mac = false; this.noGrant = null;
    // The person's mouse and keyboard, once the owner allows them: for that program, until `done`
    // or RELEASE_MS without a call (decision: Allow once is this request, not this press).
    this.grant = null;
    // Presses tried in the background, by what they are: which way is next, and whether the guard
    // let this press through and it was never pressed (every way said `none`).
    this.memo = new Map();
    // The last press that went, or may have: { handle, pid, at }; and whether the last call was a press that
    // went and did what was asked, with nothing else said of it. Only press() says so, and steps() goes on
    // by nothing else.
    this.pressed = null; this.clean = false;
    // The signs of work each window showed when it was last read (signsOf), and the call of several steps
    // that is running: whether it was taken back (`over`), and its window as the first step found it.
    this.signs = new Map(); this.batch = null;
  }
  async ready() {
    // A screen can lock in the middle of a session, so a Mac is asked on EVERY call, not at hello only.
    if (this.hello && this.helper.running !== false) return this.mac && this.locked() ? LOCKED : null;
    const h = await this.helper.request('hello');
    if (h.error === 'no-grant') return this.refused('accessibility');
    if (!h.ok) return h.text || 'the screen helper did not start';
    // A Mac's helper says so: its ways in the background are other ones (macClickRoutes). Whether
    // someone is at its screen is asked of the Mac (macSignedIn says why not of its helper).
    const mac = h.platform === 'mac';
    if (mac ? !this.signedIn() : h.interactive === false) return 'nobody is signed in at this computer\'s screen, so there is nothing to see or press';
    if (mac && this.locked()) return LOCKED;
    this.hello = h;
    this.mac = mac;
    // A helper that started again in the middle of a request was not listening while it was down:
    // with the person's mouse in use, nothing says they did not press Esc then.
    if (this.taken && this.mode === 'foreground') this.stop(true);
    this.taken = false; this.mode = null;
    return null;
  }
  // The screen is the ghost's for this call, in the background or with the person's mouse, or the
  // words that say why not.
  async take(mode = this.grant ? 'foreground' : 'background', where = '') {
    const st = await this.helper.request('state');
    if (st.ok && st.paused && !this.pausedAt) this.stop();
    if (this.held()) return this.pausedWhy;
    if (this.pausedAt) { this.pausedAt = 0; this.pausedWhy = PAUSED; this.taken = false; dropPause(this.dir); }
    if (!this.taken || !st.ok || !st.watching || st.mode !== mode || (where && where !== this.where)) {
      const w = await this.helper.request('watch', { name: this.name, mode, where: clip(where, 120) });
      if (!w.ok) { if (this.paused(w)) return this.pausedWhy; return w.text || 'the screen could not be taken'; }
      this.taken = true; this.mode = mode; if (where) this.where = where;
    }
    return null;
  }
  // One Esc from the person: the mouse is theirs again at once, and every call says so until their
  // next message. `lost`: one that could have been missed.
  stop(lost = false) {
    if (!this.pausedAt) { this.pausedAt = this.now(); this.pausedWhy = lost ? PAUSED_LOST : PAUSED; if (this.dir) keepPause(this.dir, this.pausedAt, lost); }
    this.taken = false; this.mode = null; this.grant = null;
  }
  // ONLY THE PERSON'S OWN WORDS LIFT IT: a message they wrote, or their answer to a box. It used to be any
  // prompt at all, and most of what starts a ghost's turn is not them: the note that a page it watched moved
  // on, a check-in, a routine, another ghost. Each gave the ghost the screen back over the person's Esc.
  held() { return !!this.pausedAt && !(this.dir && liftedSince(this.dir, this.pausedAt)); }
  keepAlive() {
    if (this.idle) this.timers.clearTimeout(this.idle);
    this.idle = this.timers.setTimeout(() => { this.idle = null; this.release(); }, this.releaseMs);
    if (this.idle && this.idle.unref) this.idle.unref();
  }
  async release() {
    if (this.idle) { this.timers.clearTimeout(this.idle); this.idle = null; }
    this.grant = null;
    if (!this.taken) return;
    this.taken = false; this.mode = null; this.where = null;
    // An Esc since the last call is heard here, or it would count from the next one: after the message
    // that was the person's leave to go on, which would then not be enough.
    const r = await this.helper.request('release');
    if (r && r.paused) this.stop();
    // Giving the screen back also takes back what makes a browser say what its page shows, and one that
    // is asked again only once it is covered never does. A window under watch is asked at once.
    const w = this.watcher?.w;
    if (w && this.mac) this.helper.request('page', { handle: w.handle }).catch(() => {});
  }
  // A helper answer that says the person pressed Esc while the ghost was at it.
  paused(r) {
    if (r && r.error === 'paused') { this.stop(); return true; }
    return false;
  }
  // macOS WOULD NOT LET THE HELPER (`no-grant`). The refused one is stopped, since what macOS told it
  // when it started is what it goes on answering, and the next call starts another. The server is
  // told, which reads the Mac's switches now, keeps the refusal for the Edit sheet when no switch
  // explains it, and gives the words (refusedWords); without it, the words claim nothing of a switch.
  async refused(what) {
    this.helper.close(); this.hello = null;
    let r = null;
    try { r = await this.check({ refused: what }); } catch {}
    return r && typeof r.reason === 'string' && r.reason ? r.reason : refusedWords(what);
  }
  async ask(req) {
    // A Mac whose helper may record says so with each call: that is what ends a refusal kept for it.
    if (this.mac && this.hello?.recording === true) req = { ...req, sees: true };
    let r;
    try { r = await this.check(req); } catch (e) { r = { verdict: 'error', text: e.message }; }
    if (r && r.verdict === 'allow') return { ok: true, by: r.by || null, text: r.text || '' };
    if (r && typeof r.reason === 'string' && r.reason) return { ok: false, text: r.reason };
    return { ok: false, text: `Ghostfleet could not ask whether this may be done (${r?.text || 'no answer'}), so nothing was done. Say so in one line and stop.` };
  }
  // Which way a press went, for the audit: a row of its own after the press.
  async report(req, did) {
    try { await this.check({ ...req, did }); } catch {}
  }
  // Points of the last look, as screen pixels.
  toScreen(x, y) {
    const L = this.lastLook;
    return [Math.round(L.origin[0] + Number(x) / L.scale), Math.round(L.origin[1] + Number(y) / L.scale)];
  }
  toLook(x, y) {
    const L = this.lastLook;
    return [Math.round((Number(x) - L.origin[0]) * L.scale), Math.round((Number(y) - L.origin[1]) * L.scale)];
  }

  async call(tool, args = {}) {
    // Its steps come back here one by one.
    if (tool === 'steps') return this.steps(args && typeof args === 'object' ? args : {});
    this.noGrant = null; this.clean = false;
    const out = await this.called(tool, args);
    if (this.watchOver) { this.watchOver = false; out.content.push({ type: 'text', text: WATCH_OVER }); }
    return this.granted(out);
  }
  async granted(out) {
    const no = this.noGrant;
    if (!no) return out;
    // Refused in the middle of a call: the screen goes back first, as `done` gives it back, so the
    // helper that is stopped is not one the person was counting on to hear their Esc. Its words are
    // changed where they stand, which keeps what the answer said of a part that went before it. An
    // answer that did not need what was refused has none of them, and stands.
    await this.release();
    const words = await this.refused(no.what), text = out.content?.[0]?.text || '';
    return no.text && text.includes(no.text) ? fail(text.replace(no.text, () => words)) : out;
  }
  // Every request a call makes of the helper, so a refusal is seen whichever of them met it.
  async request(op, args) {
    const r = await this.helper.request(op, args);
    if (r && r.error === 'no-grant') this.noGrant = { what: op === 'look' && /record the screen/.test(r.text || '') ? 'recording' : 'accessibility', text: r.text || '' };
    return r;
  }
  async called(tool, args) {
    const a = args && typeof args === 'object' ? args : {};
    if (tool === 'done') { await this.release(); return say('The screen is the person\'s again.'); }
    const notReady = await this.ready();
    if (notReady) return fail(notReady);
    // Paused by the person: said before a window is looked for, so that nothing wakes a browser meanwhile.
    // `take` would say the same, and it is what hears a new Esc; `watch` is allowed, and `open` asks it.
    if (tool !== 'watch' && tool !== 'open' && this.held()) return fail(this.pausedWhy);
    // A WINDOW BY ITS HANDLE is one the windows list has now, found before the screen is taken or
    // anything is asked or read: a handle from an old list may be another window's by now.
    let win = null;
    if (WINDOW_TOOLS.has(tool) && a.handle !== undefined && a.handle !== null && a.handle !== '') {
      const h = handleOf(a.handle);
      if (!h) return fail('a handle is the number the windows tool gives for a window: call windows, and pass that number as handle');
      const r = await this.request('windows');
      if (!r.ok) return this.paused(r) ? fail(this.pausedWhy) : fail(r.text);
      win = (r.windows || []).find(w => w.handle === h) || null;
      if (!win) return fail(`no window open now has the handle ${h}: call windows again, and use a handle from that list`);
      // Before its title is compared with anything: an answer to that would say what is in it.
      const no = await this.barred(await this.vaults.window(win, { picture: tool === 'look' }), tool);
      if (no) return no;
      if (typeof a.window === 'string' && a.window.trim() && !fold(win.title).includes(fold(a.window.trim()))) {
        return fail(`the window with the handle ${h} does not have "${clip(a.window, 120)}" in its title: give the handle alone, or words from that window's own title`);
      }
      const odd = this.batch && await this.unlike(win, r.windows || [], tool);
      if (odd) return fail(odd);
    }
    if (tool === 'open') return this.open(a);
    if (tool === 'watch') return this.watch(a, win);
    if (WINDOW_TOOLS.has(tool)) { const no = await this.barredWindow(tool, a, win); if (no) return no; }
    const busy = await this.take(undefined, win ? win.title || '' : typeof a.window === 'string' ? a.window : '');
    if (busy) return fail(busy);
    this.keepAlive();
    await this.showMine();
    const out = await this.run(tool, a, win);
    return out;
  }

  // A PASSWORD MANAGER'S WINDOW: `v` is what lib/ghost-vaults.mjs says of it, and this is the answer that
  // refuses, or null. The server is told, for a row of its own in the audit: which manager and what was
  // asked for, never the window's title. What it answers changes nothing here.
  async barred(v, tool, words = vaultWords) {
    if (!v) return null;
    if (!v.hidden) try { await this.check({ vault: v.vault || '', action: tool }); } catch {}
    // A browser was asked what its page is, which nothing gives back when the call ends here.
    if ((v.page || v.hidden) && !this.watcher?.w) await this.watchEnded();
    return fail(words(v));
  }
  // The window a call would use when it gives no handle, found as the helper would find it and judged
  // before the helper is asked: by the words in its title, by the picture a point is of, or the one in
  // front. With words that fit several, the helper reads none and answers with their list (twins).
  async barredWindow(tool, a, win) {
    if (win && !(tool === 'look' && this.grant && !this.mac)) return null;
    const words = !win && typeof a.window === 'string' ? clip(a.window, 120).trim() : '', whole = tool === 'look' && !win && !words;
    const named = ['name', 'automationId'].some(k => typeof a[k] === 'string' && a[k]);
    // Calls that run() refuses by themselves, having read nothing.
    if ((whole && !this.grant) || (!win && !words && (tool === 'focus' || (tool === 'type' && !named)))) return null;
    const r = await this.request('windows');
    if (!r.ok) return fail(this.paused(r) ? this.pausedWhy : r.text);
    const ws = r.windows || [];
    if (whole) return this.barred(await this.vaults.onScreen(ws), tool, screenVaultWords);
    let one = win;
    if (!win && tool === 'click' && a.x !== undefined && a.y !== undefined) {
      one = this.lastLook?.handle ? ws.find(w => w.handle === this.lastLook.handle) : null;
      if (!one) return null;
    } else if (words) {
      const hits = ws.filter(w => fold(w.title).includes(fold(words))), same = this.mac ? [] : hits.filter(w => fold(w.title).trim() === fold(words));
      one = (same.length ? same : hits).length === 1 ? (same[0] || hits[0]) : null;
      if (!one) return null;
    } else if (!win) {
      one = ws.find(w => w.handle === r.foreground) || await this.frontOf(r);
      if (!one) return null;
    }
    const no = win ? null : await this.barred(await this.vaults.window(one, { picture: tool === 'look' }), tool);
    if (no || tool !== 'look' || !this.grant) return no;
    return this.barred(await this.vaults.over(one, ws), tool, screenVaultWords);
  }
  // The window in front when the list does not have it, one with no title: whose it is, and nothing of
  // what it holds. A Mac says which app is in front; Windows' helper gives a window's own line alone.
  async frontOf(r) {
    if (this.mac) {
      const st = await this.request('state');
      return st.front?.pid ? { handle: r.foreground || 0, title: '', pid: st.front.pid, process: st.front.process || '' } : null;
    }
    if (!r.foreground) return null;
    const t = await this.request('tree', { window: '', depth: 0, max: 1 });
    return t.ok && t.window ? t.window : null;
  }
  // What the helper answered, before any of it is returned, kept, pressed or audited.
  async barredAnswer(r, tool) { return this.barred(await this.vaults.answer(r), tool); }

  // TWO REAL WINDOWS WITH ONE TITLE, as the helper answered: nothing was done, and the ghost is told
  // each one, so it chooses and can say which. A Mac's helper names them only: the windows list has
  // the rest of each.
  async twins(r) {
    let each = (r.windows || []).filter(w => w && typeof w === 'object' && w.handle);
    let fg = null;
    if (!each.length) {
      const names = new Set((r.windows || []).filter(n => typeof n === 'string'));
      const all = await this.request('windows');
      if (all.ok) { each = (all.windows || []).filter(w => names.has(w.title)); fg = all.foreground ?? null; }
    }
    each = await this.vaults.veil(each);
    const lines = each.map(w => windowLine(w, w.front === true || (fg !== null && w.handle === fg)));
    return fail(`${r.text || 'more than one window has that title'}${lines.length ? `:\n${lines.join('\n')}` : ''}\n`
      + 'Nothing was done. Call again with handle set to the one you mean, from this list, and tell the person in one line which window you chose and why.');
  }

  async run(tool, a, win = null) {
    const H = this;
    // Chosen by its handle, the window goes to the helper by that handle and by nothing else; the guard
    // is told its own title and program.
    const window = win ? '' : typeof a.window === 'string' ? clip(a.window, 120) : '';
    const where = win ? { handle: win.handle } : { window };
    const seen = win ? { title: win.title || '', process: win.process || '' } : { title: window };
    const named = (title) => `"${title}"${win ? ` (handle ${win.handle})` : ''}`;
    const failed = (r) => (this.paused(r) ? fail(this.pausedWhy) : r.error === 'ambiguous' && r.windows ? this.twins(r) : fail(r.text));
    if (tool === 'windows') {
      const no = await this.ask({ action: 'windows', target: {}, window: {} });
      if (!no.ok) return fail(no.text);
      const r = await H.request('windows');
      if (!r.ok) return this.paused(r) ? fail(this.pausedWhy) : fail(r.text);
      const shown = await this.vaults.veil(r.windows);
      const lines = shown.map(w => windowLine(w, w.handle === r.foreground));
      const titles = shown.filter(w => !w.veil).map(w => fold(w.title));
      const shared = titles.some((t, i) => titles.indexOf(t) !== i);
      return say(lines.length ? `Open windows:\n${lines.join('\n')}${shared ? '\nSome windows share a title: say which one with its handle (handle, beside window or instead of it), and tell the person which one you chose.' : ''}`
        : 'No windows are open.');
    }
    if (tool === 'focus') {
      if (!window && !win) return fail('say which window, by words in its title or by its handle');
      const no = await this.ask({ action: 'focus', target: {}, window: seen });
      if (!no.ok) return fail(no.text);
      // In the background a window is made ready without being brought to the front: a minimized
      // one is shown behind the others, so the person keeps the window they are in.
      const fore = !!this.grant;
      const r = await H.request('focus', { ...where, activate: fore });
      if (!r.ok) return failed(r);
      const title = named(r.window?.title || win?.title || window);
      // A Mac cannot open a minimized window without bringing it forward, so it is left as it is.
      if (!fore && r.minimized) return say(`${title} is minimized, and on a Mac a minimized window cannot be opened without bringing it to the front, so it was left as it is. tree, click and type still work in it; look does not. To see it, ask the owner in one line to open it.`);
      if (!fore) return say(`${title} is ready${r.restored ? ' (it was minimized, and is now open behind the others)' : ''}; it was not brought to the front, so the person keeps the window they are in. Look, click and type work in it from here.`);
      return say(`${title} is ${r.foreground ? 'in front' : `not in front: ${this.mac ? 'macOS' : 'Windows'} kept another window there`}.`);
    }
    if (tool === 'look') {
      // One window at a time, even covered (PrintWindow); the whole screen is what the person sees,
      // so only while the ghost has their mouse.
      if (!window && !win && !this.grant) return fail('say which window to look at, by words in its title or by its handle: you see one window at a time, even one that is covered. The whole screen is only while you have the person\'s mouse.');
      const no = await this.ask({ action: 'look', target: {}, window: seen });
      if (!no.ok) return fail(no.text);
      const { r, bar, moving } = await this.settled(tool, { ...where, max: 1568, whole: !window && !win });
      if (bar) return bar;
      if (!r.ok) return failed(r);
      this.saw(r);
      this.lastLook = { origin: r.origin, scale: r.scale, width: r.width, height: r.height, handle: r.window?.handle || win?.handle || 0 };
      const saved = this.keepLook(r.png);
      return { content: [{ type: 'image', data: r.png, mimeType: 'image/png' },
        { type: 'text', text: `${r.window ? `The window ${named(r.window.title)}` : 'The whole screen'}, ${r.width}×${r.height}${r.restored ? ' (it was minimized: it is now open behind the others)' : ''}.${saved ? ` Kept at ${saved}.` : ''} A click at a point uses this picture's own x and y.${r.covered && r.page ? ' Nothing of that window shows on the screen, so its page in this picture may be an old one.' : ''}${moving ? MOVING('look again in a moment') : ''}` }] };
    }
    if (tool === 'tree') {
      const no = await this.ask({ action: 'tree', target: {}, window: seen });
      if (!no.ok) return fail(no.text);
      const { r, bar, moving } = await this.settled(tool, { ...where, ...this.whole(a.depth) });
      if (bar) return bar;
      if (!r.ok) return failed(r);
      this.saw(r);
      const lines = r.elements.filter(e => e.depth > 0).map((e) => {
        const at = e.rect && this.lastLook ? ` at ${this.toLook(e.rect[0] + e.rect[2] / 2, e.rect[1] + e.rect[3] / 2).join(',')}` : '';
        const bits = [e.enabled ? '' : 'disabled', e.password ? 'password' : '', e.automationId ? `id ${e.automationId}` : '', e.value ? `value "${clip(e.value, 60)}"` : ''].filter(Boolean);
        // Another tab on a manager's page is there, and its title is not told either.
        const name = e.type === 'TabItem' && vaultTitle(e.name) ? '(a password manager\'s tab)' : e.name ? `"${e.name}"` : '(no name)';
        return `${'  '.repeat(Math.max(0, e.depth - 1))}- ${e.type} ${name}${bits.length ? ` [${bits.join(', ')}]` : ''}${at}`;
      });
      const page = r.page?.url ? `\nThe page is ${pageWords(r.page)}.` : r.pageMissing
        ? `\n${r.covered ? `${COVERED} What is below is the browser's own buttons.` : 'This browser did not show its page yet, only its own buttons: call tree again in a moment. Never ask for the person\'s mouse for this.'}` : '';
      return say(`In ${named(r.window.title)} (${r.window.process}):${page}\n${lines.join('\n')}${r.truncated ? '\n… and more: ask for a smaller depth.' : ''}${moving ? `\n${MOVING('call tree again in a moment').trim()}` : ''}`);
    }
    if (tool === 'click') return this.click(a, window, win);
    if (tool === 'type') return this.type(a, window, win);
    return fail(`no such screen tool: ${tool}`);
  }

  // The one window whose title has these words, or the answer that says why there is not one.
  async titled(title) {
    const words = typeof title === 'string' ? title.trim() : '';
    if (!words) return { no: fail('say which window, by words in its title or by its handle') };
    const all = await this.request('windows');
    if (!all.ok) return { no: fail(this.paused(all) ? this.pausedWhy : all.text) };
    const hits = (all.windows || []).filter(w => fold(w.title).includes(fold(words))), whole = hits.filter(w => fold(w.title).trim() === fold(words));
    const found = whole.length ? whole : hits;
    if (!found.length) return { no: fail(`no window's title has "${clip(words, 120)}" in it`) };
    if (found.length > 1) return { no: await this.twins({ text: `more than one window's title has "${clip(words, 120)}" in it`, windows: found }) };
    return { win: found[0] };
  }

  // WHAT THE WINDOW SHOWS AROUND THIS PRESS, put on its request (`shows`) for the presses that are judged by it and for no
  // other: null, or the answer that ends the call. The tree is read once, and a second time, longer, only when it was cut
  // before the button, or inside what holds it, with no money found: a page puts its dialogs last. Then what was read decides.
  async seeAround(req, at, typed = null) {
    const asked = windowAsked(req);
    if (!asked) return null;
    let shows = { read: false, amounts: [], word: '' };
    const handle = at.window?.handle;
    for (const max of handle ? [this.whole().max, SHOWS_MAX] : []) {
      const r = await this.request('tree', { handle, depth: 40, max });
      if (!r.ok) { if (this.paused(r)) return fail(this.pausedWhy); break; }
      const bar = await this.barredAnswer(r, req.action);
      if (bar) return bar;
      const got = readWindow(r, at.target, asked === 'enter' ? typed || {} : null);
      shows = got.shows;
      if (!got.more) break;
    }
    req.shows = shows;
    return null;
  }

  // ── after a press ──────────────────────────────────────────────────────────────────────────
  // How much of a window one reading of it takes.
  whole(depth) { return { depth: Number(depth) || (this.mac ? 40 : 12), max: this.mac ? 600 : 300 }; }
  // A READING (`tree` or `look`), taken again until the window has settled (SETTLE_MS) when something was just
  // pressed in it or in another window of its program: { r, moving }, or { bar }, the answer that refuses. Each
  // one is judged as the first was, before it is asked for and after: in those seconds the window can turn
  // into a password manager's, and the person can press Esc.
  //   THE LAST READING IS THE ANSWER, all but what a reading DID, which the next one finds done: a look on
  // Windows opens a minimized window behind the others, and only that look says so (`restored`). The rest of
  // what look and tree say (the page, covered, cut short, the size) is how things are, and the last is right.
  async settled(op, args) {
    let from = this.now(), r = await this.request(op, args), was = null, restored = false;
    for (;;) {
      if (!r.ok) return { r };
      restored = restored || r.restored === true;
      const bar = await this.barredAnswer(r, op);
      if (bar) return { bar };
      const handle = r.window?.handle || 0, p = this.pressed, had = this.signs.get(handle) || [], signs = signsOf(r), now = sight(op, r);
      const soon = !!p && !!handle && (handle === p.handle || (!!p.pid && r.window.pid === p.pid)) && this.now() - p.at < SETTLE_MS;
      const still = was === now && !signs.some(x => !had.includes(x));
      if (still || !soon) {
        if (op === 'tree') this.signs.set(handle, signs);
        // One that was read once only, long after the press, says nothing of whether it moves.
        return { r: restored ? { ...r, restored } : r, moving: was !== null && !still };
      }
      was = now;
      // Apart from the start of one to the start of the next, which is how far apart each thing in it is read:
      // a big window takes that long to read by itself.
      await this.sleep(Math.max(1, Math.min(from + STILL_MS, p.at + SETTLE_MS) - this.now()));
      const no = await this.recheck(handle, op);
      if (no) return { bar: no };
      from = this.now();
      r = await this.request(op, { ...args, window: undefined, handle });
    }
  }
  // Before a window is read again within one call: an Esc, a call taken back, and what window it is now. The
  // answer that ends the call, or null.
  async recheck(handle, tool) {
    if (this.batch?.over) return fail(STOPPED);
    const st = await this.request('state');
    if (st.ok && st.paused) { this.stop(); return fail(this.pausedWhy); }
    const all = await this.request('windows');
    if (!all.ok) return fail(this.paused(all) ? this.pausedWhy : all.text);
    const w = (all.windows || []).find(x => x.handle === handle);
    if (!w) return fail(`the window with the handle ${handle} closed while it was being read: call windows to see what is open`);
    const no = await this.barred(await this.vaults.window(w, { picture: tool === 'look' }), tool);
    // With the person's mouse a picture on Windows can be the screen's own, as in barredWindow.
    if (no || tool !== 'look' || !this.grant || this.mac) return no;
    return this.barred(await this.vaults.over(w, all.windows || []), tool, screenVaultWords);
  }
  // WHAT A CLICK OR A FIELD IS NAMED BY, found: { at }, the helper's answer, or { no }. A step can be there a
  // moment after the one before it (a page that comes, a button that is grey until a field is filled), so in
  // a call of several one that is not there, or is grey, is looked for until the window has had its time.
  // Nothing was asked of the guard yet, and nothing pressed.
  async named(by, tool) {
    for (;;) {
      const at = await this.request('resolve', by), p = this.pressed;
      const late = at.ok ? at.target?.enabled === false : at.error === 'not-found';
      if (!this.batch || !late || !p || !by.handle || this.now() - p.at >= SETTLE_MS) return { at };
      await this.sleep(STILL_MS);
      const no = await this.recheck(by.handle, tool);
      if (no) return { no };
    }
  }

  // ── several steps in one call ──────────────────────────────────────────────────────────────
  // EACH STEP IS THE CALL IT WOULD HAVE BEEN (`call`, above), made when its turn comes: the lock, the Esc,
  // the password managers, the screen taken, what is at the target, the guard's word on it, the person's
  // mouse and keyboard, and its own rows in the audit. Nothing is asked ahead for a later step and nothing
  // is kept of an earlier one, so there is no yes here to carry over.
  //   IT GOES ON ONLY AFTER A STEP THAT DID WHAT WAS ASKED (`clean`). Held, refused, failed, delivered with
  // nothing to show for it, an Enter that sent nothing, a window that came to the front or opened, one that
  // is still changing, the person moving the mouse or typing while the ghost had them: the rest is not done,
  // and never by itself later. The ghost is told which ran.
  //   NARROWER THAN THE CALLS, where a step is chosen before the one before it was seen. One window, by its
  // handle once it is found. A thing by its name, never at a point of a picture taken before. And a look or
  // a tree only at the end: a page the ghost has not read is not pressed in (pageBar), and one in the middle
  // would count as read by a ghost that has not had its answer.
  async steps(a) {
    const list = Array.isArray(a.steps) ? a.steps : [], wrong = stepsWrong(list);
    if (wrong) return fail(`${wrong}. Nothing was done.`);
    // From the first request on, so a call taken back while its window is looked for is taken back.
    this.batch = { over: false, first: null, fresh: '' };
    try { return await this.stepped(list, a, this.batch); } finally { this.batch = null; }
  }
  async stepped(list, a, B) {
    this.noGrant = null;
    const notReady = await this.ready();
    if (notReady) return fail(notReady);
    if (this.held()) return fail(this.pausedWhy);
    let where = { handle: a.handle, ...(typeof a.window === 'string' ? { window: a.window } : {}) };
    if (a.handle === undefined || a.handle === null || a.handle === '') {
      const found = await this.titled(a.window);
      if (found.no) return this.granted(found.no);
      where = { handle: found.win.handle };
    }
    // ran: the answer of each step that ran. stop: why the next one is not done. went: that one was pressed.
    const n = list.length, ran = [];
    let stop = '', went = false;
    for (const [i, step] of list.entries()) {
      stop = B.over ? STOPPED : i ? await this.between(list[i - 1], step, handleOf(where.handle)) : '';
      if (stop) break;
      const { do: tool, ...args } = step;
      const out = await this.call(tool, { ...args, ...where });
      where = { handle: where.handle };
      went = !out.isError && STEP_PRESSES.has(tool) && !this.clean && i < n - 1;
      if (out.isError || went) { stop = wordsOf(out); break; }
      ran.push(out);
    }
    const read = !stop && STEP_READS.has(list[n - 1].do) ? ran.pop() : null;
    const lines = ran.map((out, i) => `\n${i + 1}. ${i < n - 1 ? wordsOf(out).replace(SEE_IT, '') : wordsOf(out)}`).join('');
    if (read) return { content: [{ type: 'text', text: `All ${n} steps ran.${lines}\n${n}. ${upper(list[n - 1].do)}:` }, ...read.content, ...(B.fresh ? [{ type: 'text', text: `Another window of that program opened since the first step:\n${B.fresh}` }] : [])] };
    if (!stop) return say(`All ${n} steps ran.${lines}`);
    const k = ran.length + 1, never = list.slice(k).map((x, i) => `${k + i + 1} (${stepWords(x)})`).join(', ');
    return fail(`${ran.length ? `${ran.length} of ${n} steps ran:${lines}\n` : ''}Step ${k} of ${n} (${stepWords(list[k - 1])}) ${went ? 'was sent, and what came of it stopped the rest' : 'did not go through, and stopped the rest'}: ${stop}\n`
      + `${never ? `Never ran: ${never}. ` : ''}Nothing that did not run will run by itself, after a yes either.${ran.length ? ' What ran is done: do not send it again.' : ''}${went ? ' Look before you go on.' : ` If you go on, go on from step ${k}.`}`);
  }
  // Before the next step: the words that stop it, or ''. After text the helper read back in its field, one that
  // goes by its name goes at once. One that goes by its place among several of that name (`index`) does not: text
  // in a search box moves the list under it a moment later. After a click or a key the window is let settle first,
  // and a press is not made in one that is still changing; a reading does its own waiting (settled), and says so.
  async between(was, step, handle) {
    if (STEP_READS.has(step.do) || (was.do === 'type' && !(was.keys || []).length && !Number.isInteger(step.index))) return '';
    const no = await this.recheck(handle, step.do);
    if (no) return wordsOf(no);
    const { r, bar, moving } = await this.settled('tree', { handle, ...this.whole() });
    if (bar) return wordsOf(bar);
    // Refused by macOS: the step's own call meets the same, and says it in the words for it (granted).
    if (!r.ok) return this.paused(r) ? this.pausedWhy : r.error === 'no-grant' ? '' : r.text || 'the window could not be read';
    return moving ? `the window was still changing ${SETTLE_MS / 1000} seconds after the step before it, so nothing more was pressed in it. Look at it first` : '';
  }
  // What is not as it was when the first step began: the handle is another program's window now, or, for a press,
  // the program opened a window of its own since. The words that stop it, or ''; a reading only says so (fresh).
  async unlike(win, ws, tool) {
    const B = this.batch, own = ws.filter(w => w.pid === win.pid && w.process === win.process);
    if (!B.first) { B.first = { pid: win.pid, process: win.process, had: new Set(own.map(w => w.handle)) }; return ''; }
    if (win.pid !== B.first.pid || win.process !== B.first.process) return 'that handle is another program\'s window now, so nothing was done in it: call windows again';
    const fresh = own.filter(w => !B.first.had.has(w.handle));
    B.fresh = fresh.length ? (await this.vaults.veil(fresh)).map(w => windowLine(w)).join('\n') : '';
    return B.fresh && STEP_PRESSES.has(tool) ? `another window of that program opened since the first step, so nothing more was pressed:\n${B.fresh}\nLook at it first` : '';
  }
  // The call that is running was taken back (Stop in the ghost's chat, or its session ended): no step after
  // the one that is being made.
  cancel() { if (this.batch) this.batch.over = true; }

  // A STEP IN THIS WINDOW IS THE OWNER'S (lib/ghost-watch.mjs). The screen goes back to them with it,
  // banner and all: the ghost is done with it until the page moves on. Allowed while an Esc holds, since it
  // only reads and gives the screen back; it does not end the Esc, and its answer says so.
  async watch(a, win) {
    if (!this.watcher) return fail('watching is not set up here');
    if (!win) {
      const found = await this.titled(a.window);
      if (found.no) return found.no;
      win = found.win;
      const bar = await this.barred(await this.vaults.window(win), 'watch');
      if (bar) return bar;
    }
    const no = await this.ask({ action: 'watch', target: {}, window: { title: win.title || '', process: win.process || '' } });
    if (!no.ok) return fail(no.text);
    // Read before the screen goes back: that turns off what makes a browser say what its page holds, and
    // a covered page asked again after it says nothing until it is next in view (release).
    const r = await this.watcher.start(a, { handle: win.handle });
    if (!r.ok) return fail(r.text);
    await this.release();
    return say(`${watchSaid(`"${win.title}" (handle ${win.handle})`, r, { paused: this.held() })} The screen is the person's again.`);
  }
  // One look at it. Between whole ones, the cheap question: is it the same address and the same title?
  // That needs neither the page's insides nor a picture. A whole one every FULL_MS finds what those two
  // do not say: a page that draws its next step in place.
  async watchLook(w, { sure = false, first = false } = {}) {
    // `ready` asks about the lock each time too, so it is for a helper that is not up.
    const no = this.hello && this.helper.running !== false ? null : await this.ready();
    if (no) return no === LOCKED ? { unknown: no } : { fail: no };
    const r = await this.watchRead(w, { sure, first });
    // A locked Mac answers about its windows, and answers nonsense: asked only when there is something to
    // disbelieve, since it is one more process each time.
    if (this.mac && (r.closed || r.fail || (r.facts && movedOn(w, r.facts))) && this.locked()) return { unknown: LOCKED };
    return r;
  }
  async watchRead(w, { sure, first }) {
    const H = this.helper, handle = w.handle, t = this.now();
    const all = await H.request('windows');
    if (!all.ok) return { fail: all.text || 'the windows could not be listed' };
    const win = (all.windows || []).find(x => x.handle === handle);
    // The page the owner is at may lead to their manager, or turn into it: nothing of that is read, and it
    // is waited out like any page that cannot be seen.
    if (win) { await this.vaults.know([win]); if (await this.vaults.judge(win, { shallow: true })) return { unknown: VAULT_WATCH }; }
    if (win?.minimized) return { unknown: 'that window is minimized, so its page cannot be read. Ask the person to open it first' };
    if (!sure && w.seen && t - w.seen.at < FULL_MS && win && digest(w.id, win.title) === w.seen.title) {
      if (!this.mac || !w.seen.address) return { same: true };
      const p = await H.request('page', { handle });
      if (p.ok && p.shown && digest(w.id, addressKey(p.page?.url)) === w.seen.address) return { same: true };
    }
    const r = await H.request('tree', { handle, depth: this.mac ? 40 : 24, max: this.mac ? 600 : 400 });
    if (!r.ok) {
      if (r.error !== 'gone') return { fail: r.text || 'the window could not be read' };
      return (this.mac ? this.there(handle) : r.there === true) === false ? { closed: true } : { unknown: 'that window is on another desktop now, so its page cannot be read' };
    }
    if (await this.vaults.answer(r)) return { unknown: VAULT_WATCH };
    if (r.pageMissing) return { unknown: r.covered ? COVERED : 'this browser did not show its page yet: call tree on it, and start the watch once tree lists the page' };
    const p = readTree(r, w);
    // What only part of the page was read for is not gone: a covered window's page is as old as the last
    // time it was seen, and a long page is cut short.
    if (p.there === false && r.covered) p.there = undefined;
    if (p.there === false && r.truncated) {
      const f = await H.request('resolve', { name: w.gone, handle });
      p.there = f.ok || f.error === 'ambiguous' ? true : f.error === 'not-found' ? false : undefined;
    }
    if (first) w.tabs = tabsOf(w.id, p.tabs, p.title);
    else {
      const tab = tabNow(w.id, w.tabs, p.tabs);
      if (tab === 'closed') return { closed: true };
      if (tab === 'other') return { unknown: 'another tab is in front in that window' };
    }
    p.facts = factsOf(w.id, p);
    if (first || !movedOn(w, p.facts)) {
      w.tabs = tabsOf(w.id, p.tabs, p.title);
      w.seen = { at: t, title: digest(w.id, r.window?.title), address: p.facts.address };
    }
    return p;
  }
  // The watch is over: what was asked of the browser for it is taken back, unless the ghost is at the
  // screen again, which gives it back by itself.
  async watchEnded() { if (!this.taken && this.helper.running) await this.helper.request('release'); }

  // THE GHOST'S OWN WINDOWS KEEP A STRIP IN VIEW, behind the person's: a browser stops saying what a
  // page shows once its window is fully covered, and the ghost would press without seeing. Each is
  // moved, never put in front, and only when the person's windows have come to cover all of it.
  async showMine() {
    for (const h of [...this.mine]) {
      const r = await this.request('strip', { handle: h });
      if (!r.ok && r.code === 'gone') { this.mine.delete(h); this.read.delete(h); }
    }
  }
  // Why a name was not found, when the browser shows no page to look for it in.
  notThere(r) { return r.pageMissing ? `${r.text}. ${r.covered ? COVERED : 'The browser did not show its page yet: call tree on the window, and go on from what it lists.'}` : r.text; }
  // What the ghost has just read of a window: the page it showed.
  saw(r) { if (r.window?.handle) this.read.set(r.window.handle, pageKey(r.page?.url)); }
  // BEFORE A PRESS OR A KEY IN A WEB PAGE: the page is not ghostfleet's own, and it is the one the
  // ghost read in that window. The person can change the tab or follow a link between the ghost's
  // reading and its press, and a button of the same name on another page is another button. The words
  // that say why not, or null.
  pageBar(at) {
    if (!at.page) return null;
    if (fleetPage(at.page, this.fleet())) return 'that page is this computer\'s own ghostfleet, where the owner answers you: you never press or type there. Nothing was done. Ask the owner in your chat';
    const key = pageKey(at.page.url);
    if (!key) return null;
    const h = at.window?.handle || 0, was = this.read.get(h);
    if (was === key) return null;
    return `that window shows ${pageWords(at.page)}, and ${was ? `you last read ${clip(was, 200)} in it` : 'you have not read that page yet'}. Nothing was done: call tree on the window with the handle ${h}, and go on if it is the page you mean`;
  }

  // AN ADDRESS, in a window of the ghost's own in the owner's browser (lib/screen-open.mjs says why
  // this is a tool). The guard is asked as for any press, by the words of the address.
  async open(a) {
    const H = this;
    if (!this.mac || !this.opener) return fail('open works on a Mac only, for now: ask the person in one line to open that address');
    let u = null;
    try { u = new URL(String(a.url || '').trim()); } catch {}
    if (!u || !/^https?:$/.test(u.protocol)) return fail('open takes a whole web address, starting with https:// or http://');
    if (u.username || u.password) return fail('an address with a name or a password in it is not opened: give it without them');
    const no = fleetPage({ url: u.href }, this.fleet()) ? { why: 'fleet' } : browserRefusal(u.href, this.fleet().ports || [], stubPorts());
    if (no) return fail(no.why === 'fleet' ? 'that address is this computer\'s own ghostfleet, which a ghost never opens' : `that address is this computer or its network (${u.host}), which a ghost does not open: ask the person in one line to open it`);
    const vault = vaultPage(u.href);
    if (vault) return this.barred({ vault }, 'open', (v) => addressVaultWords(v.vault));
    const c = this.opener.choose({ browser: a.browser, profile: a.profile });
    if (!c.one) return fail(c.text);
    const p = c.one, bare = `${u.origin}${u.pathname}`;
    // A query can hold a secret, so it is never written down; but one that says what the address does
    // (?do=delete) is said by those words, which are the guard's own and no one's secret.
    const doing = [...new Set(u.search.split(/[^A-Za-z]+/).filter(w => { const k = screenKinds({ name: `${w} record` }); return w && (k.has('issue') || k.has('void')); }))].join(' ');
    const asked = await this.ask({ action: 'click', target: { name: clip(`Open ${bare}`, 120), help: clip(doing, 120), type: 'Address', automationId: '' }, window: { title: '', process: p.app } });
    if (!asked.ok) return fail(asked.text);
    const busy = await this.take(undefined, p.name);
    if (busy) return fail(busy);
    this.keepAlive();
    const before = await H.request('windows'), st0 = await H.request('state');
    if (!before.ok) return fail(this.paused(before) ? this.pausedWhy : before.text);
    const had = new Set(before.windows.map(w => w.handle));
    const wrong = await this.opener.start(p, u.href);
    if (wrong) return fail(`${p.name} could not be started: ${clip(wrong, 200)}`);
    this.opener.remember(p);
    // ITS OWN WINDOW is one that was not there before, of that browser, showing a web page. The person
    // may open one in the same moment, and a browser that was closed opens its old ones again: with
    // more than one, the page's site says which, and if it does not, none is taken.
    const until = this.now() + OPEN_MS;
    let mine = null, fresh = [], gaveBack = null;
    const back = async () => {
      const st = await H.request('state');
      const pid = st.front?.pid || 0, was = st0.front?.pid || 0;
      if (!was || !fresh.some(w => w.pid === pid && (pid !== was || (st.foreground === w.handle && st0.foreground !== w.handle)))) return;
      const r = await H.request('handback', { from: pid, pid: was, handle: st0.foreground || 0 });
      gaveBack = r.ok && r.gaveBack === true;
    };
    while (!mine && this.now() < until) {
      await this.sleep(OPEN_EVERY);
      const r = await H.request('windows');
      if (!r.ok) return fail(this.paused(r) ? this.pausedWhy : r.text);
      fresh = r.windows.filter(w => !had.has(w.handle) && w.process === p.app);
      if (!fresh.length) continue;
      await back();
      if (fresh.length === 1) await H.request('strip', { handle: fresh[0].handle });
      const pages = [];
      for (const w of fresh) {
        const g = await H.request('page', { handle: w.handle });
        if (g.ok && /^https?:/.test(g.page?.url || '')) pages.push({ w: g.window || w, page: g.page });
      }
      const same = pages.filter(x => { try { return new URL(x.page.url).host === u.host; } catch { return false; } });
      if (same.length === 1) mine = same[0];
      else if (!same.length && pages.length === 1 && fresh.length === 1) mine = pages[0];
      else if (same.length > 1) break;
    }
    await back();
    this.keepAlive();
    // An address can lead to another: the page that came up is judged, not the one that was asked for.
    const bar = mine && await this.barredAnswer({ window: mine.w, page: mine.page }, 'open');
    if (bar) return bar;
    if (mine) this.mine.add(mine.w.handle);
    if (!mine) {
      fresh = await this.vaults.veil(fresh);
      return fail(`${bare} was sent to ${profileWords(p)}, and ${fresh.length ? `which window is yours could not be told:\n${fresh.map(w => windowLine(w)).join('\n')}\nDo not press in any of them` : 'no new window of its own was seen'}. Do not open it again: say so to the person in one line.`);
    }
    const front = gaveBack === null ? 'It was opened without bringing it to the front.'
      : gaveBack ? 'The browser came to the front as it opened it, and the person\'s window was put back in front.' : 'The browser came to the front as it opened it, and the person\'s window could not be put back: tell them in one line.';
    return say(`Opened ${pageWords(mine.page)} in a window of your own: handle ${mine.w.handle}, in ${profileWords(p)}. ${front} Use that handle for every call, and leave the person's other windows and tabs alone. Call tree on it next.`);
  }

  // What a press is, for the memo: the same press asked again is the same entry.
  memoOf(key) {
    const m = this.memo.get(key);
    if (m && this.now() - m.at < MEMO_MS) return m;
    if (m) this.memo.delete(key);
    return null;
  }
  // THE ORDER, for one press: the guard first (it reads what the helper resolved; the helper reads
  // it again before each way), then each way in the background, then the person's own mouse and
  // keyboard, which the owner is asked for unless they already allowed them for this program.
  //   parts: [{ routes, args }] — a click is one part, typing is its text and then its keys.
  // `looks` is a part looked at again while it cannot be set (LOOK_AGAIN_MS): the text, on a Mac.
  //   fore(parts left) presses those with the person's mouse and keyboard.
  //   anew() finds a field that was replaced while it was looked at again: what to press now (all of the
  // above for it), null when there is none yet, false when it cannot be told which it is.
  async press({ key, req, t, w, parts, again, verb, fore, covered = false, anew = null }) {
    // The same press again goes on from where it stopped: past every way in the background (`hands`,
    // the retry after the owner answers), or, after `unclear` and only when the ghost says it did
    // nothing, from the next way.
    const tried = this.memoOf(key);
    const exhausted = !!tried && tried.hands;
    // At work in the window it left to the owner: whatever moves there now may be its own doing.
    if (this.watcher?.w && w.handle && w.handle === this.watcher.w.handle) this.watchOver = await this.watcher.drop({ tell: true });
    // Sent once and not seen: a second time would press or type twice, and the ghost cannot know it did
    // nothing while the page is covered.
    if (tried && tried.sent && covered) return fail(`that was already sent to the page, and nothing was done again. ${COVERED}`);
    const memo = exhausted ? tried : again ? tried : null;
    // What the window shows now that makes this a press that pays, or '': an amount that changed since is another question,
    // and a price that changed in a window where no money leaves is none.
    const says = req.shows ? windowSays(req) : {}, shown = says.sums || says.unread ? JSON.stringify(says) : '';
    // A press the guard let through that was never pressed (every way said `none`) is not asked of the
    // owner again on its retry: an Allow once for it is still unspent. One that may have been pressed
    // (`unclear`) is asked again, since nothing says it was not.
    //   `answered` says it had its yes: whether the window counts for an Enter is the server's to say (screenDecide).
    if (!exhausted || (shown && tried.shown !== shown)) {
      const no = await this.ask(exhausted ? { ...req, answered: true } : req);
      if (!no.ok) return fail(no.text);
      if (exhausted) tried.shown = shown;
    }
    if (t.enabled === false) return fail(`${thing(t)} is disabled, so a ${verb} would do nothing.`);
    if (this.batch?.over) return fail(STOPPED);
    let part = memo ? memo.part : 0, next = memo ? memo.next : 0;
    const notes = memo ? [...memo.notes] : [];
    const done = [];
    // The app may bring one of its own windows to the front when it is pressed (a dialog opening):
    // that is the app, not the ghost, and the person is told rather than the window sent back.
    let moved = '', stayed = '';
    for (; !exhausted && part < parts.length; part++, next = 0) {
      let P = parts[part];
      let went = null;
      if (!P.routes.length && P.why) notes.push(P.why);
      // Looking again (LOOK_AGAIN_MS): from the first way, with only the last look's words kept. Not for a
      // press that goes on from an `unclear`, whose text may be in the field already.
      const had = notes.length;
      let unsent = P.looks === true && !memo, until = 0;
      const restart = () => { notes.length = had; next = -1; };
      const lookLater = async () => { await this.sleep(Math.min(LOOK_AGAIN_EVERY, until - this.now())); this.keepAlive(); restart(); };
      for (; next < P.routes.length; next++) {
        const route = P.routes[next], at = this.now();
        const r = await this.request('bg', { route, ...P.args });
        if (!r.ok) {
          if (this.paused(r)) return fail(this.pausedWhy);
          if (r.error === 'gone' && until && unsent && anew) {
            const n = await anew();
            if (n) {
              // Another element than the one the guard was shown, so it is asked again, once; an Esc since
              // the last look is heard before the owner could get a box for it.
              const busy = await this.take();
              if (busy) return fail(busy);
              const no = await this.ask(n.req);
              if (!no.ok) return fail(no.text);
              ({ key, req, t, w, parts, fore } = n);
              P = parts[part]; anew = null; restart();
              continue;
            }
            if (n === null && this.now() < until) { await lookLater(); continue; }
          }
          this.memo.delete(key);
          return fail(`${r.text || 'it could not be pressed'}${done.length ? ` (${done.join('; ')} went first)` : ''}`);
        }
        if (r.focusMoved) moved = ' The app brought one of its windows to the front by itself when it was pressed.';
        // The helper names the way when it is not the route's usual one (keys to a Chromium window).
        const how = r.how || routeHow(route, P.args, this.mac);
        if (r.result === 'none') {
          notes.push(`${how} (${r.why || 'nothing happened'})`);
          unsent = unsent && MAC_UNSENT.has(r.why);
          if (unsent && r.why === MAC_UNSET && next === P.routes.length - 1) {
            until = until || this.now() + LOOK_AGAIN_MS;
            if (this.now() < until) await lookLater();
          }
          continue;
        }
        this.pressed = { handle: w.handle || 0, pid: w.pid || 0, at };
        const did = { way: 'background', route: this.mac ? 'accessibility' : PATTERN_ROUTES.has(route) ? 'pattern' : 'message', how, effect: r.result === 'done' ? 'done' : 'unclear' };
        await this.report(P.req || req, did);
        if (r.result === 'unclear') {
          // Its retry (nothingHappened) goes on from the next way of this same part; past the last one,
          // that is the person's hands for what is left.
          const last = next === P.routes.length - 1;
          this.memo.set(key, { at: this.now(), part, next: next + 1, notes, hands: false, sent: r.covered === true, shown });
          if (r.covered === true) return say(`${P.said} ${wayWords(did)}. It was sent to the page, and what the page did cannot be read. Do not send it again. ${COVERED}${moved}`);
          return say(`${P.said} ${wayWords(did)}, but ${(this.mac && r.why) || 'nothing in the window changed that could be read'}${done.length ? ` (${done.join('; ')} went first and worked)` : ''}. Look to see whether it did something. `
            + `If it did nothing, call ${verb} again the same way with nothingHappened: true, and ${last ? 'the owner is asked for their mouse and keyboard' : 'the next way is tried'}.${moved}`);
        }
        if (r.stayed === true) stayed = STAYED;
        went = did; break;
      }
      if (!went) break;
      done.push(`${low(P.said)} ${wayWords(went)}`);
    }
    if (part >= parts.length) { this.memo.delete(key); this.clean = !moved && !stayed; return say(`${upper(done.join(', then '))}.${moved}${stayed}${verb === 'click' ? SEE_IT : ''}`); }
    // NOTHING WORKED IN THE BACKGROUND: the person's mouse and keyboard, asked of the owner, for what
    // is left (typing whose text went in the background and whose shortcut did not: the shortcut).
    this.memo.set(key, { at: this.now(), part, next: 0, notes, hands: true, shown });
    const left = parts.slice(part);
    const tries = notes.length ? `It could not be done in the background: ${notes.join(', ')}. ` : 'It cannot be done in the background. ';
    let by = this.grant && this.grant.process === w.process ? this.grant.by : null;
    if (!by) {
      // A LIST TAKES NO TEXT, AND A CLICK ON IT WORKS IN THE BACKGROUND: a ghost that typed a country into a
      // drawn list was answered with a request for the owner's mouse and keyboard, for a field it could have
      // filled without them. So the way that needs nobody is said first, once; the same call again asks.
      if (verb === 'type' && !exhausted && !done.length && t.editable !== true && PICKED_FROM.has(t.type)) {
        return fail(`${tries}Nothing was typed, and nobody was asked. It is something to pick from: click it, look again, and click the one you want. If that does not work, call type again the same way and the owner is asked for their mouse and keyboard.`);
      }
      const h = await this.ask({ action: 'hands', window: req.window, press: left.length === 1 && left[0].req ? left[0].req : req });
      if (!h.ok) return fail(`${tries}${h.text}`);
      by = h.by === 'always' ? 'always' : 'once';
      this.grant = { process: w.process, by };
    }
    const busy = await this.take('foreground', w.title || '');
    if (busy) return fail(busy);
    this.pressed = { handle: w.handle || 0, pid: w.pid || 0, at: this.now() };
    const r = await fore(left);
    this.pressed.at = this.now();
    if (r.error) {
      const paused = r.error.startsWith(this.pausedWhy);
      return fail(`${done.length ? `${done.join(', then ')}; then ` : ''}${r.error}${paused ? '' : NO_HAND_BACK}`);
    }
    this.memo.delete(key);
    const did = { way: 'foreground', by, process: w.process };
    for (const P of left) await this.report(P.req || req, did);
    const fought = r.fought ? ' The person moved the mouse while it was pressing; it was put back, and the banner told them Esc stops it.' : '';
    const waited = r.waited ? ` The person typed meanwhile, so it waited for them ${r.waited === 1 ? 'once' : `${r.waited} times`}.` : '';
    if (r.stayed === true) stayed = STAYED;
    // The person's hand on the mouse or the keys meanwhile: the press went, and what comes next is for the
    // ghost to choose once it has looked.
    this.clean = !moved && !stayed && !r.fought && !r.waited;
    return say(`${upper([...done, ...left.map(P => `${low(P.said)} ${wayWords(did)}`)].join(', then '))}.${fought}${waited}${stayed}${verb === 'click' ? SEE_IT : ''}`);
  }

  async click(a, window, win = null) {
    const H = this;
    const by = {};
    const where = win ? { handle: win.handle } : { window };
    if (Number.isFinite(Number(a.x)) && Number.isFinite(Number(a.y)) && a.x !== undefined && a.y !== undefined) {
      if (!this.lastLook) return fail('look first: a point is a point of your last look');
      // A point is of the last look's window: with another window's handle it would land somewhere else.
      // Words are held to the same: part of a title can be another window's of the same program.
      if (window) {
        const all = await H.request('windows');
        if (!all.ok) return fail(this.paused(all) ? this.pausedWhy : all.text);
        const hit = (all.windows || []).filter(w => fold(w.title).includes(fold(window)));
        if (hit.length > 1) return this.twins({ text: `more than one window's title has "${window}" in it`, windows: hit });
        if (!hit.length || hit[0].handle !== this.lastLook.handle) return fail(`your last look was not of the window "${window}": look at it first, then click a point of that picture`);
      }
      if (win && this.lastLook.handle !== win.handle) return fail(`your last look was not of the window with the handle ${win.handle}: look at it first, then click a point of that picture`);
      [by.x, by.y] = this.toScreen(a.x, a.y);
      // A point of a window's own picture is found in that window, covered or not.
      if (this.lastLook.handle) by.handle = this.lastLook.handle;
    } else if (typeof a.name === 'string' && a.name) { by.name = clip(a.name, 120); Object.assign(by, where); }
    else if (typeof a.automationId === 'string' && a.automationId) { by.automationId = clip(a.automationId, 80); Object.assign(by, where); }
    else return fail('say what to click: its name, its automation id, or a point of your last look');
    if (Number.isInteger(a.index)) by.index = a.index;
    const { at, no } = await this.named(by, 'click');
    if (no) return no;
    if (!at.ok) {
      if (this.paused(at)) return fail(this.pausedWhy);
      if (at.error === 'ambiguous' && at.windows) return this.twins(at);
      if (at.error === 'ambiguous' && at.candidates) {
        return fail(`${at.text}:\n${at.candidates.map((c, i) => `${i}: ${c.type} "${c.name}"${c.automationId ? ` (id ${c.automationId})` : ''}`).join('\n')}`);
      }
      return fail(this.notThere(at));
    }
    const vault = await this.barredAnswer(at, 'click');
    if (vault) return vault;
    const bar = this.pageBar(at);
    if (bar) return fail(bar);
    const t = at.target, w = at.window || {};
    const button = a.button === 'right' ? 'right' : 'left', double = a.double === true;
    const req = { action: 'click', target: { name: t.name, help: t.help || '', type: t.type, automationId: t.automationId },
                  window: { title: w.title || '', process: w.process || '' }, button, double };
    const not = await this.seeAround(req, at);
    if (not) return not;
    const args = { x: at.point[0], y: at.point[1], expect: t.runtimeId, handle: w.handle || 0, button, double, ...(at.page?.url ? { page: at.page.url } : {}) };
    const said = `${double ? 'Double-clicked' : button === 'right' ? 'Right-clicked' : 'Clicked'} ${thing(t)}${inW(w, win)}`;
    const key = JSON.stringify(['click', t.runtimeId, t.name, t.type, w.process, w.title, button, double]);
    return this.press({ key, req, t, w, verb: 'click', again: a.nothingHappened === true, covered: at.covered === true,
      parts: [this.mac ? { routes: macClickRoutes({ type: t.type, button, double }), args, said, why: macClickWhy({ button, double }) }
        : { routes: clickRoutes({ type: t.type, button, double }), args, said }],
      fore: async () => {
        const r = await H.request('click', args);
        if (!r.ok) return { error: this.paused(r) ? this.pausedWhy : r.text };
        return { fought: r.fought || 0 };
      } });
  }

  // TYPING goes into a field by its name, or into what has the focus in a window: in the background
  // the text is set on the field (a message to its window, or its Value pattern) and read back, and
  // keys are posted to it. A key with a modifier cannot be posted, so it goes with the person's.
  // THE MESSAGE FIRST. Value.SetValue on a Windows text field brought the field's window to the
  // front: measured on the windows-latest stand-in, the person's window had the foreground before
  // the call and the app had it straight after, with nothing else sent between. A message to the
  // field's own window sets the same text and activates nothing. Value is for a field its app draws
  // itself, which has no window to send a message to.
  async type(a, window, chosen = null) {
    const H = this;
    const text = typeof a.text === 'string' ? a.text : '';
    const keys = Array.isArray(a.keys) ? a.keys.filter(k => typeof k === 'string').slice(0, 20) : [];
    if (!text && !keys.length) return fail('say the text to type, or the keys to press');
    if (text.length > 2000) return fail('that is more than 2000 characters at once');
    let f, no;
    const where = chosen ? { handle: chosen.handle } : { window };
    if (typeof a.name === 'string' && a.name) ({ at: f, no } = await this.named({ name: clip(a.name, 120), ...where, ...(Number.isInteger(a.index) ? { index: a.index } : {}) }, 'type'));
    else if (typeof a.automationId === 'string' && a.automationId) ({ at: f, no } = await this.named({ automationId: clip(a.automationId, 80), ...where, ...(Number.isInteger(a.index) ? { index: a.index } : {}) }, 'type'));
    else if (window || chosen) f = await H.request('focused', where);
    else return fail('say where to type: the field by its name, or the window (words in its title, or its handle) whose focused field it is');
    if (no) return no;
    if (!f.ok) {
      if (this.paused(f)) return fail(this.pausedWhy);
      if (f.error === 'ambiguous' && f.windows) return this.twins(f);
      if (f.error === 'ambiguous' && f.candidates) return fail(`${f.text}:\n${f.candidates.map((c, i) => `${i}: ${c.type} "${c.name}"${c.automationId ? ` (id ${c.automationId})` : ''}`).join('\n')}`);
      return fail(this.notThere(f));
    }
    const vault = await this.barredAnswer(f, 'type');
    if (vault) return vault;
    if (f.target.addressBar) return fail('that is the browser\'s own address bar, where a typed address needs an Enter only the person\'s keyboard has. Nothing was typed: call open with the address, which opens it in a window of your own');
    const bar = this.pageBar(f);
    if (bar) return fail(bar);
    const what = { text, keys, replace: a.replace === true, chosen };
    const go = this.typing(f, what);
    // Text that went in already, and whose Enter did not, is in the field and not to come.
    const typed = this.memoOf(go.key)?.part > 0 ? {} : what;
    const not = await this.seeAround(go.req, f, typed);
    if (not) return not;
    for (const P of go.parts) if (go.req.shows && P.req.keys.length) P.req.shows = go.req.shows;
    return this.press({ ...go, verb: 'type', again: a.nothingHappened === true, covered: f.covered === true,
      anew: async () => { const g = await this.sameField(f); if (!g) return g; const n = this.typing(g, what); return (await this.seeAround(n.req, g, what)) ? false : n; } });
  }
  // What typing into the field `f` (as the helper resolved it) is, for press.
  typing(f, { text, keys, replace, chosen }) {
    const t = f.target, w = f.window || {};
    // `multiline` and `search`: as Windows' helper says of a field of its own, and by a Mac's own roles.
    const target = { name: t.name, help: t.help || '', type: t.type, automationId: t.automationId, editable: t.editable === true, password: t.password === true,
      ...(t.multiline === true || t.role === 'AXTextArea' ? { multiline: true } : {}), ...(t.role === 'AXSearchField' ? { search: true } : {}) };
    const win = { title: w.title || '', process: w.process || '' };
    // A password field's text goes to Windows only: the server is told how long it is.
    const req = { action: 'type', target, window: win, keys, length: text.length, ...(t.password ? {} : { text }) };
    const base = { expect: t.runtimeId, handle: w.handle || 0, password: t.password === true, ...(f.page?.url ? { page: f.page.url } : {}) };
    const into = `${thing(t)}${inW(w, chosen)}`;
    const parts = [];
    // On a Mac the text goes in at the field's caret (AXSelectedText), which an editor hears as typing,
    // and only then by setting its whole value.
    if (text) parts.push({ looks: this.mac, routes: this.mac ? ['seltext', 'value'] : ['settext', 'value'], args: { ...base, text, replace }, said: `${replace ? 'Replaced the text of' : 'Typed'} ${text.length} characters ${replace ? '' : 'into '}${into}`.replace('of  ', 'of '),
                           req: { ...req, keys: [] } });
    const chord = keys.find(k => !(this.mac ? macKeyable(k) : keyPostable(k)));
    if (keys.length) parts.push({ routes: chord ? [] : ['keys'], args: { ...base, keys }, said: `Pressed ${keys.join(', ')} in ${into}`,
                                  why: !chord ? '' : this.mac ? `${chord} cannot be pressed in the background on a Mac: only Enter and Esc can, on a field that offers them, and any other key only with the keyboard`
                                    : `${chord} is a key with Ctrl, Alt, Shift or Win, which only a keyboard can press`,
                                  req: { ...req, length: 0, text: undefined } });
    const key = JSON.stringify(['type', t.runtimeId, t.name, t.type, w.process, w.title, t.password ? `#${text.length}` : text, keys, replace]);
    return { key, req, t, w, parts, fore: (left) => this.typeFore(left, { t, w, into }) };
  }
  // THE SAME FIELD AGAIN, when the element the guard was shown is gone: the one element with its name, type
  // and automation id, in the same window and the same page and frame, read as `resolve` reads it. null when
  // there is none yet. false when it cannot be told: there are two, the window holds more than was read, or
  // it had neither a name nor an id. The whole window is counted, since `resolve` alone passes over a
  // second one that is scrolled out of sight.
  async sameField(f) {
    const { name, type, automationId, password } = f.target, handle = f.window?.handle;
    if (!handle || !(name || automationId)) return false;
    const all = await this.request('tree', { handle, depth: 40, max: 600 });
    if (!all.ok || all.truncated) return false;
    const hits = all.elements.filter(e => e.name === name && e.type === type && e.automationId === automationId);
    if (hits.length !== 1) return hits.length ? false : null;
    const g = await this.request('resolve', { ...(automationId ? { automationId } : { name }), handle });
    const page = (p) => JSON.stringify([p?.url || '', p?.frames || []]);
    if (!g.ok || g.target.runtimeId !== hits[0].runtimeId || g.window?.handle !== handle || page(g.page) !== page(f.page)) return false;
    if ((g.target.password === true) !== (password === true) || g.target.addressBar) return false;
    return g.target.enabled === false ? null : g;
  }
  // TYPING WITH THE PERSON'S KEYBOARD does not fight them: while they type the helper refuses
  // (`typing`), and the ghost waits until QUIET_MS after their last key, reads the field again, and
  // goes on only if it is still the one it was typing into.
  async typeFore(left, { t, w, into }) {
    const H = this;
    let text = '', keys = [], replace = false;
    for (const P of left) { if (P.args.text !== undefined) { text = P.args.text; replace = P.args.replace; } if (P.args.keys) keys = P.args.keys; }
    const total = text.length;
    let waited = 0, fought = 0;
    const started = this.now();
    for (;;) {
      const r = await H.request('type', { text, keys, replace, expect: t.runtimeId, handle: w.handle || 0, quietMs: QUIET_MS });
      fought += r.fought || 0;
      if (r.ok) return { waited, fought, stayed: r.stayed };
      if (this.paused(r)) return { error: `${this.pausedWhy}${total - text.length ? ` (${total - text.length} of ${total} characters were typed first)` : ''}` };
      if (r.error !== 'typing') return { error: r.text || 'it could not type' };
      // Replacing is select-all first: once that went, what is left is typed after it.
      text = text.slice(Math.max(0, Number(r.sent) || 0)); keys = keys.slice(Math.max(0, Number(r.keysSent) || 0)); replace = replace && !r.replaced;
      waited++;
      if (this.now() - started > TYPE_WAIT_MS) {
        return { error: `The person kept typing, so the ghost let go of the keyboard: ${total - text.length} of ${total} characters went into ${into}, and nothing more. Look again, and say in one line what is left to type.` };
      }
      await this.sleep(Math.max(100, Number(r.waitMs) || QUIET_MS));
      const again = await H.request('focused', {});
      if (!again.ok) return { error: this.paused(again) ? this.pausedWhy : again.text };
      if (again.target?.runtimeId !== t.runtimeId) {
        return { error: `The person typed meanwhile and the focus is no longer on ${into}: ${total - text.length} of ${total} characters went in, and nothing more. Look again before going on.` };
      }
      this.keepAlive();
    }
  }

  keepLook(b64) {
    if (!this.shots) return null;
    try {
      fs.mkdirSync(this.shots, { recursive: true });
      const f = path.join(this.shots, `look-${String(++this.lookN).padStart(4, '0')}.png`);
      fs.writeFileSync(f, Buffer.from(b64, 'base64'));
      const all = fs.readdirSync(this.shots).filter(n => /^look-\d+\.png$/.test(n)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - LOOKS_KEPT))) fs.rmSync(path.join(this.shots, old), { force: true });
      return f;
    } catch { return null; }
  }
  close() { if (this.idle) this.timers.clearTimeout(this.idle); this.helper.close(); }
}

// The ghost's own folder from its tool's arguments, with its name for the banner.
export function ghostName(dir) {
  try { const m = JSON.parse(fs.readFileSync(path.join(dir, '.ghost.json'), 'utf8')); return typeof m.name === 'string' && m.name ? m.name.slice(0, 40) : 'Ghost'; }
  catch { return 'Ghost'; }
}
export const SHOTS_DIR = (dir) => path.join(dir, '.screen');
export const BROWSER_KEPT = (dir) => path.join(SHOTS_DIR(dir), 'browser.json');
export const tmpRoot = () => os.tmpdir();
