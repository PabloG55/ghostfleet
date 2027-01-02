// lib/ghost-browser.mjs — a ghost's own browser: one Chromium per ghost session, headless unless the
// owner shows it, driven over a pipe, with the ghost's tools on top (mcp/ghost-browser.mjs).
//
// docs/ghosts/browser.md is the contract, and its names are the names here: findBrowser, the
// profile in the ghost's state folder (lib/ghost-state.mjs), the tools of §2, the check of §3, the fill of §4, the
// control socket of §5.
//
// NO PORT. The browser is driven over --remote-debugging-pipe: Chrome reads requests on its fd 3 and
// writes answers on its fd 4, each one JSON message ended by a NUL byte. A debugging port is a
// socket any process of any user on the machine can connect to, and whoever connects drives a
// browser that is signed in as the ghost. A pipe is reachable only by the process that started it.
// The one exception is a window on a Mac (show {how:'window'}): it has to be started by `open -g`,
// which is what keeps it from taking the front, and `open` cannot hand a pipe through; that mode
// alone uses a port, on loopback, read from the profile's DevToolsActivePort.
//
// THE GHOST NEVER SEES A SECRET, AND NEITHER DOES THIS TOOL'S SIDE OF THE SERVER. `password` and
// `code` ask the server to fill a sign-in's value into the field at a ref (POST
// /api/ghosts/browser-fill), with a ticket made here for that one field; the server reads the value
// and hands it to this process's control socket (`fill`, below), which sets it in the field only for
// a ticket it is still waiting on. The server's answer is `filled` or fixed words, and no endpoint
// returns a value. The value is in one local variable for that set, and every error on that path is
// replaced by fixed words, so it cannot ride an exception's message into a result, a log or stderr.
// The field is remembered as secret: `tree` shows [secret] for it, `look` covers it, and `type`
// sends the server only how many characters went into it. What the page does with the value after
// that is not the field's business, so three more things follow the VALUE (§4): a form that would
// send it in an address (a GET form) is never filled, and the server is not even asked; every
// result, and every check, is rid of every value filled in this browser session, in every spelling
// an address or a quote gives it, before it leaves; and any field that holds one, wherever the page
// moved it, is covered as the field it was set into is.
//
// WHAT IS JUDGED IS WHAT IS THERE. A press is asked of the server (POST /api/ghosts/browser-check)
// with what this file read at the ref just before it — the element's role and name from the
// browser's own accessibility tree, its tag, whether it submits, its form's method and action,
// the origin of its frame from the browser's frame tree — never what the ghost said it was. And the
// click lands only if that same element is what is at the point clicked: something laid over it
// would take the click instead, so a covered element is refused, not clicked.
//
// NOT A WAY AROUND THE GUARD. The browser runs as the owner's user, and what it loads, tree and look
// read back to the ghost. The guard refuses the ghost's own curl to fleet-serve and its Read of a
// file; a page that loads them would undo both, and a top-level GET or a frame sends no Origin for
// fleet-serve to refuse. So every request of every target (each page, each frame in whichever
// process, each worker, redirects included) is paused at the Request stage and let through only by
// refusalOf: http, https, data and blob, and never this machine's own fleet. THE HOLD IS THE BROWSER'S
// OWN SESSION'S (guard), on before any tab is used: a tab's own session ends with the tab, and Chromium
// then lets go what it held. Each target is armed before it runs a line (auto-attach waits for the
// debugger). Downloads are denied, file choosers are never filled, and permission prompts are answered no.
//
// THE PRESS'S WRITES. What a press does is not only what its element says: a button of no type can
// run a script that POSTs, a form's onsubmit can send it by fetch and stay on the page, a beacon
// leaves as the page goes. So from a ghost's press until the page has taken it and then sent nothing for
// a second (PRESS_QUIET_MS, and PRESS_MAX_MS at most; see taking), the first request of any target that is not a read
// (GET, HEAD, OPTIONS) is asked of the server again: the same press, with what it sent (`sent`),
// which the guard judges as a submit whatever else it is. Allowed, that press's writes go; held or
// refused, none leaves, and the press says so: a script's write is failed (Fetch.failRequest), and a
// page load is answered 204 No Content, so the page stays as it was (see write). A press
// the owner's Once or a sign-in's grant let through is not asked again: both are spent by then.
//   Under the owner's Skip permissions a yes is for one write and not for the press (`each`, in the server's
// answer): every write is asked about, with whether its address or its body says money (`sent.money`, moneyIn) or cannot be read,
// so an order that follows a page's analytics is stopped like one that comes first.
// A press has a limit (Limit), and a write not answered for by then is stopped, never let go (tooLate).
// A page can also wait before it sends, and the press's answer does not wait for that: so the press is
// watched past its answer, for ten seconds from when the page took it (WATCHED), and a write that comes then
// is that press's too, but for what the page was sending before it by itself. While the press lasts only a write
// that is the same to the byte as one the page was sending by itself is let be (repeated).
// Fetch cannot stop a WebSocket's frames, or a connection the page opened before the press.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, execFileSync } from 'node:child_process';
import { CHROME_PATHS, isFile, cdpOver, connect, processTree, removeStaying, present, sleep } from './browser.mjs';
import { inSpace } from './space.mjs';
import { memoryEnded } from './space-room.mjs';
import { readMemory } from './ghost-capacity.mjs';
import { stateDirOf, PROFILE_OF, SOCK_OF, TOKEN_OF, SOCK_MOST } from './ghost-state.mjs';
import { addressKey, digest, fold, watchSaid, WATCH_OVER } from './ghost-watch.mjs';
import { startProxy, hostBlocked, stubbed, stubPorts } from './ghost-net.mjs';
import { pressSays, saysAct, saysSecret, writePays, writeSays } from './ghost-guard.mjs';
import { ANSWERS_FN, DOC_FN, IDENTS_FN, SESSION_FN, STAY, Filled, accepts, isBlank, privateOf, sessionSaid, sessionWords } from './ghost-forms.mjs';

export const VIEWPORT = { width: 1280, height: 900 };
// The ghost's own .browser folder holds only where a download would land: a download is its work.
// The profile and the control socket are NOT the ghost's, and live in its state folder
// (lib/ghost-state.mjs stateDir), out of the ghost's folder and out of the ghosts home.
export const BROWSER_DIR = (dir) => path.join(dir, '.browser');
export const DOWNLOADS_DIR = (dir) => path.join(BROWSER_DIR(dir), 'downloads');
// Each from the GHOST'S folder, through its state folder (null when it has none: no .ghost.json, or
// one that names another slug). A caller that already has the state folder uses lib/ghost-state.mjs.
const inState = (of) => (dir) => { const s = stateDirOf(dir); return s ? of(s) : null; };
export const PROFILE_DIR = inState(PROFILE_OF);
export const CONTROL_SOCK = inState(SOCK_OF);
export const CONTROL_TOKEN = inState(TOKEN_OF);
export const SINGLETONS = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

const GRACE_MS = 3000;           // for the browser to answer Browser.close and go
// A browser starting on a loaded machine is slow. In a space on a server it is slower: after a restart of the machine
// the browser is read from the disk, and a space may read only so fast (ee/ghosts-team/host/disk.sh speed).
export const startMs = (space = inSpace()) => (space ? 75000 : 30000);
const SEE_MS = 1000;             // while it is shown, how often what is in it is read again (see)
const SEEN_AT = new Set(['Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.frameStoppedLoading', 'Target.targetInfoChanged']);
const CALL_MS = 30000;           // one CDP call; a screenshot of a tall page is the slowest
const LOAD_MS = 30000;           // open waits this long for a page to load
const ASK_MS = 20000;            // the owner's server, asked whether something may be done
const LOOKUP_MS = 10000;         // the name a press's write goes to, looked up before it is asked about
const WAIT_DEFAULT_S = 10, WAIT_MAX_S = 60, WAIT_POLL_MS = 250;
const TREE_LINES = 500, TREE_CHARS = 30000;
const CHOICES = 12, CHOICES_ALL = 80;   // how many of a list's choices tree says: beside the rest of a page, and of its fields alone
const MASK_COLOR = '#111111';
const SETTLED_MS = 50;           // of the page's time, for it to write a typed value its own way

export const OWNER_HAS = 'the owner has the browser; wait for them to give it back. Nothing was done.';
export const GONE = 'that ref is gone: the page changed since your last tree. Read the page again (tree) and use a ref from it.';
// The page, or the frame it was in, went while it was being read for a press (still).
const WENT = 'the page went away while it was being read, so nobody was asked and nothing was pressed. Look at tabs, and read the page again (tree).';
// A site with no sign-in kept for it: the owner signs in, in this browser, and it goes on from there.
const NO_SIGNIN = 'For a site that is not here, open its sign-in page and ask the owner to sign in there: `fleet-ghost ask --browser "Sign in to …"`. '
  + 'When they give the browser back it is still signed in, on the page they left: go on from there with tree.';
// Why a fill did not go in, in fixed words (SET_FN's answer): never the page's, never a value's.
const FILL_WORDS = { gone: 'the field is gone from the page', origin: 'the page is no longer on the sign-in\'s site',
  kind: 'that is not a field this goes into', disabled: 'the field is disabled or read-only' };
// A form that would put the value in an address (sendsGet): nothing is filled, and the ghost is told
// why in fixed words, and to tell the owner, who sees the same in the audit (browser_did, unfilled).
const GET_WORDS = (what) => `nothing was filled: this form would send the ${what} in the page's address (a GET form), where the `
  + 'browser\'s history, the site\'s logs and every page after it would keep it. Do not try another way; tell the owner in one line '
  + `that this site's form would put the ${what} in its address.`;
// What `key` says to a key that copies, cuts or pastes while a field holds a value the fill set
// (movesText): fixed words, and nothing was pressed or asked.
const MOVES_WORDS = 'no key was pressed: that key copies, cuts or pastes, and a field in this browser holds a value a sign-in filled, '
  + 'which nothing may carry anywhere else. To put text in a field, use type.';
// What every result says in place of a value the fill set (scrub).
export const MARK = '[secret]';
// How long a password or code set into a form lets that form's submit through (filledFor): the
// server keeps the same few minutes (lib/ghosts.mjs FILLED_S), and the guard (SIGNIN_S).
const FILLED_MS = 300 * 1000;

// ── finding it ─────────────────────────────────────────────────────────────────────────────────
// Edge and the per-user Mac install, beyond the places lib/browser.mjs already knows.
const MORE_PATHS = [
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/opt/microsoft/msedge/msedge',
];
const USER_APPS = ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Chromium.app/Contents/MacOS/Chromium',
  'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
const ON_PATH = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];
// A Playwright cache holds one folder per revision. A full browser is preferred to a headless shell,
// which cannot be shown, and a newer revision to an older one. The layouts differ by revision and
// by platform, so each is a list.
const PW_FULL = [['chrome-linux', 'chrome'], ['chrome-linux64', 'chrome'], ['chrome-linux-arm64', 'chrome'],
  ['chrome-mac', 'Chromium.app/Contents/MacOS/Chromium'], ['chrome-mac-arm64', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'],
  ['chrome-mac-x64', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'],
  ['chrome-mac-arm64', 'Chromium.app/Contents/MacOS/Chromium'], ['chrome-mac', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing']];
const PW_SHELL = [['chrome-linux', 'headless_shell'], ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
  ['chrome-headless-shell-linux-arm64', 'chrome-headless-shell'], ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
  ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'], ['chrome-mac', 'headless_shell']];
const isShell = (p) => /(^|\/)(headless_shell|chrome-headless-shell)$/.test(p);
// The .app a Mac browser is inside, which `open -a` takes.
export function appOf(p) {
  const i = p.lastIndexOf('.app/Contents/MacOS/');
  return i < 0 ? null : p.slice(0, i + 4);
}

// In a person's space on a server the browser comes with the space, and nobody in it can install one.
export function installWords(platform = process.platform, space = inSpace()) {
  if (space) return 'The browser of this space is missing. It comes with the space, so nothing the person can install brings it back: whoever runs the server has to repair it.';
  if (platform === 'darwin') return 'No browser for the ghost was found on this Mac: no Google Chrome, Chromium or Microsoft Edge, and none from Playwright. Install Google Chrome (https://www.google.com/chrome/), or set GHOSTFLEET_BROWSER to a Chromium-based browser. Nothing was installed.';
  return 'No browser for the ghost was found on this machine: no google-chrome, chromium or microsoft-edge, and none from Playwright. Install Chromium (for example "sudo apt install chromium", or "npx playwright install chromium"), or set GHOSTFLEET_BROWSER to a Chromium-based browser. Nothing was installed.';
}

// In a space the common reason is its memory, and the machine's own words for that do not name it. It is named only where
// it is so (`short`): said of every start that failed, it sent people to end their work for a browser that was only slow.
export const notStarted = (e, space = inSpace(), short = false) => `the browser did not start: ${clip(e.message, 300)}${space
  ? `${short || /ENOMEM|allocate memory/i.test(e.message) ? '. This space may be out of memory: finish what else is running in it and try once more' : '. Try once more'}. If it still does not start, tell the person that whoever runs the server has to look at it; nothing they can install would help.` : ''}`;
// What is left of a space's memory, in bytes; elsewhere nothing is said of it.
const spaceLeft = () => (inSpace() ? readMemory()?.available ?? Infinity : Infinity);
const SHORT = 256 * 1024 * 1024;   // where the space's guard begins to end programs (ee/ghosts-team/space/room.mjs)

// { ok: true, path, shell, app } or { ok: false, text, install }. Nothing is installed, ever.
// GHOSTFLEET_BROWSER_ROOT stands a folder in for the machine, as GHOSTFLEET_SCREEN_ROOT does for the
// screen: every place is looked for under it, and PATH is not read, so a check can ask this machine
// what a machine with no browser would answer.
export function findBrowser({ env = process.env, platform = process.platform, home = os.homedir(), exists = isFile,
                              list = (d) => fs.readdirSync(d) } = {}) {
  const named = env.GHOSTFLEET_BROWSER;
  // A named browser that is not there is an error, not a hint: falling through to another one would
  // run a browser nobody asked for (lib/browser.mjs findChrome says how that hid once).
  if (named) {
    if (!exists(named)) return { ok: false, text: `GHOSTFLEET_BROWSER names ${named}, which is not there. Nothing was installed.`, install: installWords(platform) };
    return { ok: true, path: named, shell: isShell(named), app: appOf(named) };
  }
  const root = env.GHOSTFLEET_BROWSER_ROOT || '';
  const at = (p) => (root ? path.join(root, p) : p);
  const has = (p) => exists(at(p));
  const ls = (d) => { try { return list(at(d)); } catch { return []; } };
  const found = (p) => ({ ok: true, path: at(p), shell: isShell(p), app: appOf(at(p)) });
  for (const p of [...CHROME_PATHS, ...MORE_PATHS]) if (has(p)) return found(p);
  if (platform === 'darwin') for (const p of USER_APPS) { const f = path.join(home, 'Applications', p); if (has(f)) return found(f); }
  if (!root) {
    for (const d of String(env.PATH || '').split(':').filter(Boolean)) {
      for (const n of ON_PATH) { const f = path.join(d, n); if (has(f)) return found(f); }
    }
  }
  const caches = [env.PLAYWRIGHT_BROWSERS_PATH, path.join(home, '.cache', 'ms-playwright'), path.join(home, 'Library', 'Caches', 'ms-playwright')].filter(Boolean);
  const revs = (prefix) => caches.flatMap(c => ls(c).filter(n => n.startsWith(`${prefix}-`)).map(n => ({ dir: path.join(c, n), rev: Number(n.slice(prefix.length + 1)) || 0 })))
    .sort((a, b) => b.rev - a.rev);
  for (const { dir } of revs('chromium')) for (const [sub, exe] of PW_FULL) { const f = path.join(dir, sub, exe); if (has(f)) return found(f); }
  for (const { dir } of revs('chromium_headless_shell')) for (const [sub, exe] of PW_SHELL) { const f = path.join(dir, sub, exe); if (has(f)) return found(f); }
  return { ok: false, text: installWords(platform), install: installWords(platform) };
}
// For the roster: 'ok' when a browser is here, else 'none' (and installWords says what to install).
export const browserHere = (o = {}) => (findBrowser(o).ok ? 'ok' : 'none');

// ── the profile ────────────────────────────────────────────────────────────────────────────────
// What a browser that is signed in as the ghost must never keep: a password it was given (the
// password manager), a field it was given (autofill), and the last session reopened on the next
// start ("continue where you left off"). Written into every launch, not only the first: a shown
// window is the owner's, and a switch turned on in it must not outlive it.
export const PREFS = {
  credentials_enable_service: false,
  credentials_enable_autosignin: false,
  profile: { password_manager_enabled: false, exit_type: 'Normal', exited_cleanly: true },
  autofill: { enabled: false, profile_enabled: false, credit_card_enabled: false },
  session: { restore_on_startup: 5 },
  browser: { check_default_browser: false, has_seen_welcome_page: true },
  // No page is fetched ahead of a click (prefetch, prerender): a load the ghost did not make.
  net: { network_prediction_options: 2 },
  // WebRTC sends UDP of its own (STUN, ICE checks) that no proxy sees: measured, a page reached a
  // loopback and a LAN UDP port. This is the one setting that stopped every packet.
  webrtc: { ip_handling_policy: 'disable_non_proxied_udp' },
};
const merge = (a, b) => {
  const o = a && typeof a === 'object' && !Array.isArray(a) ? { ...a } : {};
  for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(o[k], v) : v;
  return o;
};
// A folder the ghost could have put a link at is not followed: the browser's folder is the ghost's
// but not its to touch (the guard refuses a tool call that names it), and this is the second line.
function plainDir(p, mode) {
  let st = null;
  try { st = fs.lstatSync(p); } catch {}
  if (st && (st.isSymbolicLink() || !st.isDirectory())) throw new Error(`${p} is not a plain folder`);
  if (!st) fs.mkdirSync(p, { mode });
  fs.chmodSync(p, mode);
}
// The state folder, made 0700 with its root: <root>/<key>, never through a link.
export function prepareState(state) {
  if (!state) throw new Error('this ghost has no name and date it was made to keep its browser by');
  fs.mkdirSync(path.dirname(path.dirname(state)), { recursive: true });
  plainDir(path.dirname(state), 0o700);
  plainDir(state, 0o700);
  return state;
}
// A profile an older build kept in the ghost's own folder moves to its state folder, so the sessions
// it holds stay signed in and no longer sit where the ghost's reads go; one already there wins, and
// the old copy is removed. Its old control socket goes too.
function moveOldProfile(dir, state) {
  const old = path.join(BROWSER_DIR(dir), 'profile');
  try { fs.rmSync(path.join(BROWSER_DIR(dir), 'control.sock'), { force: true }); } catch {}
  let st = null;
  try { st = fs.lstatSync(old); } catch { return; }
  if (!st.isDirectory() || st.isSymbolicLink()) { fs.rmSync(old, { force: true }); return; }
  const to = PROFILE_OF(state);
  if (present(to)) { fs.rmSync(old, { recursive: true, force: true }); return; }
  try { fs.renameSync(old, to); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.cpSync(old, to, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(old, { recursive: true, force: true });
  }
}
export function prepareProfile(dir, state = stateDirOf(dir)) {
  prepareState(state);
  plainDir(BROWSER_DIR(dir), 0o700);
  moveOldProfile(dir, state);
  const profile = PROFILE_OF(state);
  plainDir(profile, 0o700);
  plainDir(path.join(profile, 'Default'), 0o700);
  const f = path.join(profile, 'Default', 'Preferences');
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
  const tmp = `${f}.ghostfleet-${process.pid}`;
  // Downloads are denied (start); were one ever let through, it lands in the browser's own folder,
  // which the guard keeps the ghost out of, and never in the owner's Downloads.
  const dl = DOWNLOADS_DIR(dir);
  const where = { download: { default_directory: dl, prompt_for_download: false, directory_upgrade: true }, savefile: { default_directory: dl } };
  fs.writeFileSync(tmp, JSON.stringify(merge(merge(cur, PREFS), where)), { mode: 0o600 });
  fs.renameSync(tmp, f);
  return profile;
}

// The command line. `visible` drops --headless; `pipe` is every launch but a Mac's window.
export function browserArgs({ profile, platform = process.platform, visible = false, pipe = true, shell = false, env = process.env, proxy = 0 } = {}) {
  return [
    // Every connection goes through lib/ghost-net.mjs's proxy, loopback's too (<-loopback>).
    ...(proxy ? [`--proxy-server=socks5://127.0.0.1:${proxy}`, '--proxy-bypass-list=<-loopback>'] : []),
    ...(visible ? [] : [shell ? '--headless' : '--headless=new']),
    pipe ? '--remote-debugging-pipe' : '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--mute-audio',
    // A prompt is answered no; nothing is fetched in the background (component and list updates, the
    // password leak check), so what the browser loads is what a page asked for.
    '--deny-permission-prompts', '--disable-background-networking', '--disable-features=PasswordLeakDetection',
    // Never the person's own store: a Mac's Keychain asks on their screen, and a Linux keyring may.
    platform === 'darwin' ? '--use-mock-keychain' : '--password-store=basic',
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    // Headless draws at one device pixel per CSS pixel, so a look is the size of the page.
    ...(visible ? [] : ['--force-device-scale-factor=1']),
    ...(visible && platform === 'linux' && !env.DISPLAY && env.WAYLAND_DISPLAY ? ['--ozone-platform-hint=auto'] : []),
    'about:blank',
  ];
}

// Whether a window can be shown here, in a word and in words.
export function canShowWindow({ platform = process.platform, env = process.env, browser } = {}) {
  if (browser && browser.shell) return { ok: false, why: 'headless-shell', text: 'the browser found here is a headless shell, which cannot be shown. Install Google Chrome or Chromium to see it.' };
  if (platform === 'darwin') {
    if (browser && !browser.app) return { ok: false, why: 'not-an-app', text: 'the browser named here is not inside an app, so it cannot be opened behind the others on a Mac.' };
    return { ok: true };
  }
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return { ok: true };
  return { ok: false, why: 'no-display', text: 'this machine has no display to show a window on.' };
}

// ── what a ref is ──────────────────────────────────────────────────────────────────────────────
// A name, id or label that READS AS a code: split into its words ("verificationCode" is
// verification and code, "otp_input" is otp and input), and any one of them a word for a code. Split
// rather than searched, because a substring search finds "pin" in "shipping" and "code" in
// "postcode", and a field covered for no reason is one the ghost cannot read back. "code" after a
// word that makes it an address or a price ("zip code", "promo code", "country code") is not one.
const CODE_WORDS = new Set(['otp', 'totp', 'hotp', '2fa', 'mfa', 'code', 'pin', 'passcode', 'verification', 'verify']);
const NOT_CODE = new Set(['zip', 'postal', 'post', 'promo', 'promotion', 'coupon', 'discount', 'gift', 'voucher', 'referral', 'invite',
  'invitation', 'country', 'area', 'dial', 'phone', 'tracking', 'product', 'sku', 'item', 'color', 'colour', 'currency', 'lang',
  'language', 'airport', 'iata', 'tax', 'source', 'qr', 'bar', 'zipcode']);
export function readsAsCode(...names) {
  for (const n of names) {
    if (!n) continue;
    const s = String(n);
    if (/one.?time/i.test(s)) return true;
    const words = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (words.some((w, i) => CODE_WORDS.has(w) && !(w === 'code' && i > 0 && NOT_CODE.has(words[i - 1])))) return true;
  }
  return false;
}
// The same rule in the page: these functions run in an isolated world of the frame (their own
// prototypes, which the page's scripts cannot reach), so they are sent as source.
const PAGE_CODE_WORDS = `const CODE_WORDS = new Set(${JSON.stringify([...CODE_WORDS])});
  const NOT_CODE = new Set(${JSON.stringify([...NOT_CODE])});
  const readsAsCode = ${readsAsCode.toString()};
  const attr = (el, n) => Element.prototype.getAttribute.call(el, n);
  const isSecretField = (el) => { if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
    const t = (attr(el, 'type') || '').toLowerCase(); if (el instanceof HTMLInputElement && t === 'password') return true;
    return /one-time-code/i.test(attr(el, 'autocomplete') || '') || readsAsCode(attr(el, 'name'), attr(el, 'id'), attr(el, 'aria-label')); };`;

// What is at a ref, read in the element's own frame. A form's own properties are read through the
// prototype: a control named "action" or "method" inside a form shadows form.action and form.method
// (`<input name=action>` makes form.action that input), and the guard must be shown the real ones.
const READ_FN = `function () {
  ${PAGE_CODE_WORDS}
  const el = this;
  const tag = (el.localName || '').toLowerCase();
  const type = (attr(el, 'type') || '').toLowerCase();
  const get = (proto, k, o) => { const d = Object.getOwnPropertyDescriptor(proto, k); return d && d.get ? d.get.call(o) : undefined; };
  const form = (el instanceof HTMLButtonElement || el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)
    ? get(Object.getPrototypeOf(el).constructor.prototype, 'form', el) || null : el.closest && el.closest('form');
  const submits = (tag === 'button' && (type === 'submit' || (!el.hasAttribute('type') && !!form))) || (tag === 'input' && (type === 'submit' || type === 'image'));
  let f;
  if (form) {
    let action = get(HTMLFormElement.prototype, 'action', form);
    let method = (attr(form, 'method') || 'get').toLowerCase();
    // A submit button may send its form elsewhere, by another method: what pressing it does is that.
    if (submits && el.hasAttribute('formaction')) action = get(Object.getPrototypeOf(el).constructor.prototype, 'formAction', el) || action;
    if (submits && el.hasAttribute('formmethod')) method = (attr(el, 'formmethod') || method).toLowerCase();
    f = { method: method === 'post' ? 'post' : method === 'dialog' ? 'dialog' : 'get', action: String(action) };
  }
  const a = el.closest && el.closest('a[href]');
  const editable = (el instanceof HTMLInputElement && !['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden'].includes(type))
    || el instanceof HTMLTextAreaElement || el.isContentEditable === true;
  return { tag, type, href: a ? String(a.href) : undefined, submits, form: f,
    password: el instanceof HTMLInputElement && type === 'password',
    otp: (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !(type === 'password')
      && (/one-time-code/i.test(attr(el, 'autocomplete') || '') || readsAsCode(attr(el, 'name'), attr(el, 'id'), attr(el, 'aria-label'))),
    editable, disabled: el.disabled === true, connected: el.isConnected,
    called: { attrs: [attr(el, 'name') || '', attr(el, 'id') || ''], hint: attr(el, 'placeholder') || '', autocomplete: attr(el, 'autocomplete') || '' } };
}`;
// Why a field takes no text, or not only text, for the words that say what to do instead (notTyped, typed):
// whether it is read-only now that it has the focus, is a list to pick from, or filters one as it is typed in.
const TAKES_FN = `function () {
  const attr = (n) => String(Element.prototype.getAttribute.call(this, n) || '').toLowerCase();
  const role = attr('role'), type = attr('type'), popup = attr('aria-haspopup');
  const text = this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement;
  return { readonly: text && this.readOnly === true, file: this instanceof HTMLInputElement && type === 'file',
    tick: ['checkbox', 'radio', 'switch'].includes(role) || (this instanceof HTMLInputElement && ['checkbox', 'radio'].includes(type)),
    slide: role === 'slider' || (this instanceof HTMLInputElement && type === 'range'),
    opens: ['combobox', 'listbox'].includes(role) || ['listbox', 'menu', 'tree', 'grid', 'dialog', 'true'].includes(popup) || this instanceof HTMLElement && this.hasAttribute('aria-expanded'),
    filters: text && (role === 'combobox' || ['list', 'both'].includes(attr('aria-autocomplete')) || popup === 'listbox') };
}`;
// The one box to type in inside a control that wraps it (a combobox drawn round its input), or null.
const INNER_FN = `function () {
  const all = [...this.querySelectorAll('input, textarea')].filter((el) => !(el instanceof HTMLInputElement && ['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden'].includes(String(el.type).toLowerCase())));
  return all.length === 1 ? all[0] : null;
}`;
// A select's choices, and the setting of one: by the browser's own setter, with the events a person's pick
// has. The browser draws the list outside the page, where no click of this tool's lands.
const OPTIONS_FN = `function () { return [...this.options].map((o) => ({ text: o.text.replace(/\\s+/g, ' ').trim(), value: o.value, disabled: o.disabled || !!(o.parentElement instanceof HTMLOptGroupElement && o.parentElement.disabled) })); }`;
const CHOOSE_FN = `function (i, text) {
  const o = this.options[i];
  if (!this.isConnected || !o || o.text.replace(/\\s+/g, ' ').trim() !== text) return false;
  if (this.multiple) o.selected = true; else Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex').set.call(this, i);
  for (const type of ['input', 'change']) this.dispatchEvent(new Event(type, { bubbles: true, composed: type === 'input' }));
  return true;
}`;
const CHOSEN_FN = `function () { return this.isConnected ? [...this.selectedOptions].map((o) => o.text.replace(/\\s+/g, ' ').trim()).join(', ') : null; }`;
// THE FIELD A PAGE PUT IN PLACE OF ANOTHER, which some do at every change: the same kind of field with the same
// id or, with none, the same name and label, and only when there is one. Asked with the old one's own marks.
const MARKS_FN = `function () { return { tag: this.localName, type: this.type || '', id: this.id || '', name: this.getAttribute('name') || '', label: this.getAttribute('aria-label') || [...(this.labels || [])].map((l) => l.textContent.trim()).join(' ') }; }`;
const AGAIN_FN = `function (m) {
  if (!m.id && !m.name && !m.label) return null;
  const marks = ${MARKS_FN};
  const out = [];
  const visit = (root) => { for (const el of root.querySelectorAll('*')) { if (el.localName === m.tag && (el.type || '') === m.type) { const n = marks.call(el); if (m.id ? n.id === m.id : n.name === m.name && n.label === m.label) out.push(el); } if (el.shadowRoot) visit(el.shadowRoot); } };
  visit(document);
  return out.length === 1 ? out[0] : null;
}`;
// What else the form of the thing pressed asks for: whether one is a password, and what its fields are called, and
// its frames, since a card is often asked for in one of another site. What is in no form counts as one. A field in
// a shadow root is in the form around that.
const BESIDE_FN = `function () {
  const attr = (x, n) => Element.prototype.getAttribute.call(x, n) || '';
  const form = (x) => { for (let n = x; n; n = n.getRootNode().host) { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(n).constructor.prototype, 'form'), f = d && d.get ? d.get.call(n) : n.closest('form'); if (f) return f; } return null; };
  const mine = this instanceof Element ? form(this) : null, out = { password: false, fields: '', frames: '' };
  const visit = (root) => { for (const x of root.querySelectorAll('*')) {
    if (x.shadowRoot) visit(x.shadowRoot);
    const field = x instanceof HTMLInputElement;
    if ((!field && !(x instanceof HTMLIFrameElement)) || form(x) !== mine) continue;
    if (field && attr(x, 'type').toLowerCase() === 'password') out.password = true;
    out[field ? 'fields' : 'frames'] += ' ' + ['name', 'id', 'autocomplete', 'placeholder', 'aria-label', 'title', ...(field ? [] : ['src'])].map((n) => attr(x, n)).join(' ') + ' ' + [...(x.labels || [])].map((l) => l.textContent).join(' ');
  } };
  visit(document);
  return out;
}`;
// The button Enter in a field presses: its form's default button, the first of its submit buttons in
// the form's own order (form.elements), read through the prototypes as READ_FN reads the form.
const DEFAULT_BUTTON_FN = `function () {
  const get = (proto, k, o) => { const d = Object.getOwnPropertyDescriptor(proto, k); return d && d.get ? d.get.call(o) : undefined; };
  const form = this instanceof HTMLInputElement ? get(HTMLInputElement.prototype, 'form', this) : null;
  if (!form) return null;
  for (const x of get(HTMLFormElement.prototype, 'elements', form) || []) {
    const tag = (x.localName || '').toLowerCase(), type = String(x.getAttribute('type') || '').toLowerCase();
    if ((tag === 'button' && (type === 'submit' || !x.hasAttribute('type'))) || (tag === 'input' && (type === 'submit' || type === 'image'))) return x;
  }
  return null;
}`;
// Whether the element is what is at a point of its own frame (the centre a click goes to), through
// any shadow roots on the way down. Something laid over it would get the click instead.
const HIT_FN = `function (x, y) {
  let h = document.elementFromPoint(x, y);
  while (h && h.shadowRoot) { const d = h.shadowRoot.elementFromPoint(x, y); if (!d || d === h) break; h = d; }
  for (let n = h; n; n = n.parentNode || n.host) if (n === this) return true;
  return false;
}`;
// A RADIO OR A CHECKBOX A PAGE DRAWS ITSELF has its real input under its label's own drawing, or with
// no size, or clipped to a pixel, or off the page: a person presses the label, and the input is what
// it sets. So for one of those, a point where its OWN label is what a click lands on, in the frame's
// coordinates: the input's own centre first (`at`, when it has one), then places on the label and on
// what is in it. Its own is the label whose control is this input, asked of the browser. Never a place
// where the label holds something that is pressed for itself (a link to the terms, a button): that
// would get the click, and the ghost asked for the input. Null when there is none, and it is refused.
const LABEL_FN = `function (at) {
  const get = (p, k, o) => Object.getOwnPropertyDescriptor(p, k).get.call(o);
  if (!(this instanceof HTMLInputElement) || !['radio', 'checkbox'].includes(get(HTMLInputElement.prototype, 'type', this))) return null;
  const top = (x, y) => { let h = document.elementFromPoint(x, y);
    while (h && h.shadowRoot) { const d = h.shadowRoot.elementFromPoint(x, y); if (!d || d === h) break; h = d; } return h; };
  const itself = 'a[href], button, input, select, textarea, summary, label, iframe, object, embed, audio, video, [tabindex], [contenteditable], [role=button], [role=link]';
  for (const l of get(HTMLInputElement.prototype, 'labels', this) || []) {
    if (get(HTMLLabelElement.prototype, 'control', l) !== this) continue;
    const lands = (x, y) => { for (let n = top(x, y); n; n = n.parentNode || n.host) { if (n === l || n === this) return true; if (n.nodeType === 1 && n.matches(itself)) return false; } return false; };
    if (at && lands(at[0], at[1])) return at;
    l.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    for (const el of [l, ...l.querySelectorAll('*')]) for (const r of el.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      for (const v of [0.5, 0.2, 0.8]) for (const h of [0.5, 0.25, 0.75, 0.05, 0.95, 0.01, 0.99]) {
        const x = r.left + r.width * h, y = r.top + r.height * v;
        if (lands(x, y)) return [x, y];
      }
    }
  }
  return null;
}`;
// Whether a radio, a checkbox or a switch is on, as it is now: the input's own state, or what a page's
// own one says of itself (aria-checked). Null for anything else, and for one that left the page.
const CHECKED_FN = `function () {
  if (!this.isConnected) return null;
  if (this instanceof HTMLInputElement) {
    const get = (k) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, k).get.call(this);
    if (!['radio', 'checkbox'].includes(get('type'))) return null;
    return get('type') === 'checkbox' && get('indeterminate') ? 'mixed' : get('checked') ? 'on' : 'off';
  }
  const attr = (n) => String(Element.prototype.getAttribute.call(this, n) || '').toLowerCase();
  if (!['radio', 'checkbox', 'switch', 'menuitemradio', 'menuitemcheckbox'].includes(attr('role'))) return null;
  return { true: 'on', false: 'off', mixed: 'mixed' }[attr('aria-checked')] || null;
}`;
const CHECKED_WORDS = { on: 'It is now checked.', off: 'It is now not checked.', mixed: 'It is now partly checked.' };
// The deepest focused element of a frame, and whether it is a frame of its own.
const ACTIVE_FN = `function () {
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  return a;
}`;
// What the page shows, for a wait and for "did the press change anything". Input values count only
// by how many characters, so a secret field's value never leaves the page in any form.
const SIGNATURE_FN = `function () {
  const b = document.body; if (!b) return '';
  let s = b.innerText;
  for (const el of document.querySelectorAll('input, select, textarea')) s += '|' + (el.checked ? 1 : 0) + ':' + (el.selectedIndex ?? '') + ':' + String(el.value || '').length;
  for (const el of document.querySelectorAll('[aria-checked]')) s += '|' + el.getAttribute('aria-checked');
  let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return s.length + ':' + h + ':' + document.getElementsByTagName('*').length;
}`;
// A solid box over each secret field of this frame (and over each field passed in, the fields a
// secret was typed into), in the top layer when the browser has one so a dialog cannot be above it.
// And over each part of a text node passed in (`texts`, the handle TEXTS_FN made, and `spans`, each
// [which node, from, to]): where the engine found a filled value in it, measured here as a Range,
// a box per line it is drawn on. Text inside a select is drawn by the select, so the select is
// covered. It notes whether the page took a box away before it is taken off again.
const MASK_FN = `function (nonce, color, texts, spans, ...extra) {
  ${PAGE_CODE_WORDS}
  const fields = new Set(extra.filter(Boolean));
  const visit = (root) => {
    for (const el of root.querySelectorAll('input, textarea')) if (isSecretField(el)) fields.add(el);
    for (const h of root.querySelectorAll('*')) if (h.shadowRoot) visit(h.shadowRoot);
  };
  visit(document);
  const rects = [];
  for (const el of fields) if (el.isConnected) rects.push(...el.getClientRects());
  for (const [i, from, to] of (texts && spans) || []) {
    const n = texts[i];
    if (!n || !n.isConnected) continue;
    const sel = n.parentElement && n.parentElement.closest('select');
    if (sel) { rects.push(...sel.getClientRects()); continue; }
    const g = n.ownerDocument.createRange();
    try { g.setStart(n, Math.min(from, n.length)); g.setEnd(n, Math.min(to, n.length)); } catch { continue; }
    rects.push(...g.getClientRects());
  }
  const made = [];
  for (const r of rects) {
    if (!r.width || !r.height) continue;
    const d = document.createElement('div');
    d.setAttribute('data-gf-mask', nonce);
    d.style.cssText = 'all: initial !important; position: fixed !important; display: block !important; box-sizing: border-box !important;'
      + 'margin: 0 !important; padding: 0 !important; border: 0 !important; inset: auto !important; opacity: 1 !important;'
      + 'pointer-events: none !important; z-index: 2147483647 !important; background: ' + color + ' !important;'
      + 'left: ' + (r.left - 2) + 'px !important; top: ' + (r.top - 2) + 'px !important; width: ' + (r.width + 4) + 'px !important; height: ' + (r.height + 4) + 'px !important;';
    document.documentElement.appendChild(d);
    try { d.popover = 'manual'; d.showPopover(); } catch {}
    made.push(d);
  }
  const state = { removed: 0 };
  const mo = new MutationObserver((ms) => { for (const m of ms) for (const n of m.removedNodes) if (made.includes(n)) state.removed++; });
  mo.observe(document.documentElement, { childList: true });
  globalThis.__gfMask = { nonce, made, mo, state };
  return new Promise((res) => { let done = false; const go = () => { if (!done) { done = true; res(made.length); } };
    requestAnimationFrame(() => requestAnimationFrame(go)); setTimeout(go, 300); });
}`;
const UNMASK_FN = `function (nonce) {
  const m = globalThis.__gfMask;
  let removed = 0;
  if (m && m.nonce === nonce) { m.mo.takeRecords().forEach(r => { for (const n of r.removedNodes) if (m.made.includes(n)) m.state.removed++; }); m.mo.disconnect(); removed = m.state.removed; }
  for (const d of document.querySelectorAll('[data-gf-mask]')) { try { d.hidePopover(); } catch {} d.remove(); }
  if (m && m.nonce === nonce) delete globalThis.__gfMask;
  return removed;
}`;
const SELECT_ALL_FN = `function () {
  if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) { try { this.select(); return true; } catch { return false; } }
  if (this.isContentEditable) { const r = document.createRange(); r.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; }
  return false;
}`;
// WHETHER A FIELD'S FORM SENDS IT IN AN ADDRESS (§4). A GET form puts every field's value in the
// address it goes to, and an address is kept everywhere: the history, the site's logs, the next
// page's Referer, and every result that says where the page is. A form with no method, or one the
// browser does not know, is a GET form; so is one with any submit button whose formmethod says get,
// as a button outside the form that names it by form= does, and an image button, which
// form.elements leaves out. Each is read through the prototype, as READ_FN reads a form: a control
// named "method" shadows form.method. A field in no form sends nothing by itself, and is filled.
const PAGE_SENDS_GET = `const sendsGet = (el) => {
    const desc = (proto, k, o) => { const d = Object.getOwnPropertyDescriptor(proto, k); return d && d.get ? d.get.call(o) : undefined; };
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
    const form = desc(el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'form', el);
    if (!form) return false;
    if (desc(HTMLFormElement.prototype, 'method', form) === 'get') return true;
    for (const b of Node.prototype.getRootNode.call(form).querySelectorAll('button, input')) {
      const p = b instanceof HTMLButtonElement ? HTMLButtonElement.prototype : HTMLInputElement.prototype;
      if (desc(p, 'form', b) !== form) continue;
      const type = String(desc(p, 'type', b) || '').toLowerCase();
      if (type !== 'submit' && !(b instanceof HTMLInputElement && type === 'image')) continue;
      if (Element.prototype.hasAttribute.call(b, 'formmethod') && desc(p, 'formMethod', b) === 'get') return true;
    }
    return false;
  };`;
const GET_FN = `function () { ${PAGE_SENDS_GET} return sendsGet(this); }`;
// WHAT A FIELD HOLDS, for the engine to compare with what it filled (holds). It comes back to the
// engine and goes no further: not into a result, a check or a log. Never the other way: a value is
// not sent into a page to be compared there, since a frame of another site would then be given a
// sign-in that is not its own.
const VALUE_FN = `function () {
  const p = this instanceof HTMLInputElement ? HTMLInputElement.prototype : this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : null;
  return p ? String(Object.getOwnPropertyDescriptor(p, 'value').get.call(this) ?? '') : '';
}`;
// WHAT A FIELD HOLDS AFTER IT WAS TYPED INTO (type), an editor's text too, `ms` of the page's own time
// from now: a page that writes a value its own way may do it in a task of its own. Null when the
// field left the page. For the engine to compare, as VALUE_FN is.
const HELD_FN = `function (ms) {
  const value = ${VALUE_FN};
  const held = () => (!this.isConnected ? null : this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement ? value.call(this) : String(this.innerText ?? ''));
  return ms ? new Promise((r) => setTimeout(() => r(held()), ms)) : held();
}`;
// A FIELD THE BROWSER DRAWS A DATE OR A TIME IN holds no text: text put into it goes nowhere, and keys
// go to its parts in the order of the browser's own locale, which differs between machines. So its
// value is set, in the one form it has, and the page is told as it is when a person picks one. What
// the browser cannot read as that kind leaves the field as it was, and so does one that is read-only.
const PICKED = { date: 'a date as YYYY-MM-DD', time: 'a time as HH:MM, 24 hours', month: 'a month as YYYY-MM', week: 'a week as YYYY-Www', 'datetime-local': 'a date and time as YYYY-MM-DDTHH:MM' };
const PICK_FN = `function (text) {
  const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (this.readOnly) return false;
  const was = d.get.call(this);
  d.set.call(this, text);
  if (text && d.get.call(this) === '') { d.set.call(this, was); return false; }
  for (const type of ['input', 'change']) this.dispatchEvent(new Event(type, { bubbles: true, composed: type === 'input' }));
  return true;
}`;
// WHETHER A SITE TURNED THIS BROWSER AWAY, or asks for what only a person can do: read from the page's
// own answer (403, 429), its title and its headings, and a captcha's frame with a size to it. Not from
// the rest of its text, where an ordinary page may say any of these words; and not reCAPTCHA's
// invisible kind, which asks nothing of anyone and is on a great many pages.
const WALL_FN = `function () {
  const status = performance.getEntriesByType('navigation')[0]?.responseStatus || 0;
  const said = [document.title, ...[...document.querySelectorAll('h1, h2')].slice(0, 6).map((h) => h.innerText)].join(' | ');
  const captcha = [...document.querySelectorAll('iframe')].some((f) => { const r = f.getBoundingClientRect(), of = f.title + ' ' + f.src;
    return r.width >= 100 && r.height >= 40 && /captcha|challenges\\.cloudflare\\.com|arkoselabs/i.test(of) && !/size=invisible/i.test(of); });
  return { status, captcha,
    denied: /access (is |was )?denied|(you have been|you are|request) blocked|unusual traffic|attention required|pardon our interruption/i.test(said),
    human: /(verify|confirm|prove)( that)? you( are|'re|\u2019re) (a )?human|are you (a )?(robot|human)|not a robot|checking your browser/i.test(said) };
}`;
const HAND_OVER = 'Ask the owner with `fleet-ghost ask --browser "what you need"`, and go on in this same page once they give the browser back.';
// In a person's space the browser goes out from the server's address whoever is using it, so the owner's hands
// in it are turned away as the ghost's were.
const NOT_FROM_HERE = 'Do not hand the browser to the owner for this: in it they would go out from this same server, and be turned away too. Tell them in plain words that this site does not let this server in, and that it needs a ghost on their own computer.';
// Every input and textarea of a frame, through its open shadow roots, as one array the engine keeps a
// handle to; then what each holds, in the same order.
const FIELDS_FN = `function () {
  const out = [];
  const visit = (root) => { for (const el of root.querySelectorAll('input, textarea')) out.push(el); for (const h of root.querySelectorAll('*')) if (h.shadowRoot) visit(h.shadowRoot); };
  visit(document);
  return out;
}`;
const VALUES_FN = `function () { const v = ${VALUE_FN}; return this.map(el => v.call(el)); }`;
const NTH_FN = 'function (i) { return this[i]; }';
// WHAT A PAGE'S TEXT SAYS, for the cover to follow a value into it (look) as it follows one into a
// field. Every text node of a frame, through its open shadow roots, as one array the engine keeps a
// handle to; then what each says, in the same order, which comes back to the engine and goes no
// further, as what a field holds does. The engine finds the values in it, and the page is sent back
// only which node and where in it (MASK_FN): never a value. Script and style say nothing drawn.
const TEXTS_FN = `function () {
  const out = [];
  const skip = new Set(['script', 'style', 'noscript', 'template']);
  const filter = { acceptNode: (n) => (n.nodeType === 1 && skip.has(n.localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) };
  const visit = (root) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, filter);
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.nodeType === 3) out.push(n); else if (n.shadowRoot) visit(n.shadowRoot); }
  };
  visit(document);
  return out;
}`;
const TEXT_DATA_FN = `function () { const d = Object.getOwnPropertyDescriptor(CharacterData.prototype, 'data').get; return this.map(n => String(d.call(n))); }`;
// A CODE THE PAGE SPLITS INTO ONE-CHARACTER BOXES (codeBoxes). The groups of one-character boxes of
// the frame's document, when it still holds a field a code was set into (those are passed in): a box
// is a text-entry field whose maxlength is 1, and a group is a run of them that are consecutive among
// the document's text-entry fields (no other one between them), each beside the one before it under
// the same parent or in the same form. Two or more make a group. Each group says whether a field the
// code went into is one of its boxes; what the boxes hold comes back to the engine (BOXES_DATA_FN),
// which decides, so no code is ever sent in.
const BOXES_FN = `function (...landed) {
  const here = landed.filter(el => el && el.isConnected && el.ownerDocument === document);
  if (!here.length) return null;
  const NOT = ['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden'];
  const entry = (el) => el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !NOT.includes(String(el.type).toLowerCase()));
  const fields = [];
  const visit = (root) => { for (const el of root.querySelectorAll('*')) { if (entry(el)) fields.push(el); if (el.shadowRoot) visit(el.shadowRoot); } };
  visit(document);
  const near = (a, b) => a.parentNode === b.parentNode || (!!a.form && a.form === b.form);
  const groups = [];
  let run = [];
  const close = () => { if (run.length >= 2) groups.push(run); run = []; };
  for (const el of fields) {
    if (el.maxLength !== 1) { close(); continue; }
    if (run.length && !near(run[run.length - 1], el)) close();
    run.push(el);
  }
  close();
  const els = [], out = [];
  for (const g of groups) { out.push({ start: els.length, n: g.length, landed: g.some(el => here.includes(el)) }); els.push(...g); }
  return { els, groups: out };
}`;
const BOXES_DATA_FN = `function () { const v = ${VALUE_FN}; return { groups: this.groups, values: this.els.map(el => v.call(el)) }; }`;
const BOX_FN = 'function (i) { return this.els[i]; }';
// THE FILL (§4): the value is set in the field itself, in this tool's own world of the field's
// frame, and never typed. Typing needs the focus, and a page can move the focus between the moment it
// is checked and the keystrokes (to a frame of another site, which would get every one of them); a
// value set on an element goes to that element or nowhere. The frame's site is checked in the same
// call, so a frame that navigated in between gets nothing. The setter is the browser's own (this
// world's prototype, which no page script can reach or replace), and input and change are fired so
// the page's own code hears what a person's typing would have told it.
// A password goes only into a password field, and a code only into a field that reads as one, as the
// guard says (lib/ghost-guard.mjs browserDecide): checked here again, in the page, as it is set.
// `wasCode`: a code was set into this very field before, whose autocomplete this turned off since.
// And neither goes into a form that would send it in an address (sendsGet): asked before the value is
// fetched (GET_FN), and here again, in the same call that would set it, for a form changed in between.
const SET_FN = `function (value, origin, want, wasCode) {
  ${PAGE_CODE_WORDS}
  ${PAGE_SENDS_GET}
  if (!this.isConnected || this.ownerDocument !== document) return 'gone';
  if (location.origin !== origin) return 'origin';
  const input = this instanceof HTMLInputElement, area = this instanceof HTMLTextAreaElement;
  if (!input && !area) return 'kind';
  const type = input ? String(this.type || '').toLowerCase() : '';
  if (input && ['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden'].includes(type)) return 'kind';
  if (want === 'password' && type !== 'password') return 'kind';
  if (want === 'code' && (type === 'password' || !(wasCode === true || /one-time-code/i.test(attr(this, 'autocomplete') || '')
      || readsAsCode(attr(this, 'name'), attr(this, 'id'), attr(this, 'aria-label'))))) return 'kind';
  if ((want === 'password' || want === 'code') && sendsGet(this)) return 'get';
  if (this.disabled || this.readOnly) return 'disabled';
  // Kept out of the page's saved state: a browser saves what is in a form's fields with the page's
  // history entry, unless the field says autocomplete=off.
  try { Element.prototype.setAttribute.call(this, 'autocomplete', 'off'); } catch {}
  Object.getOwnPropertyDescriptor(input ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value').set.call(this, value);
  this.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText' }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return 'set';
}`;
// Whether a press is on the form a sign-in's password was just set into (filledFor): the pressed
// element's own form (a submit button's, by the browser's getter) or the form it is inside.
const SAME_FORM_FN = `function (pw) {
  const formOf = (el) => { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el).constructor.prototype, 'form');
    return d && d.get ? d.get.call(el) : (el.closest ? el.closest('form') : null); };
  if (!pw || !pw.isConnected || !this.isConnected) return false;
  const f = formOf(pw);
  return !!f && formOf(this) === f;
}`;
// The form an element is in, as an object (formKey names it by its node).
const FORM_FN = `function () {
  const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this).constructor.prototype, 'form');
  return (d && d.get ? d.get.call(this) : (this.closest ? this.closest('form') : null)) || null;
}`;
// What a sign-in's form holds (signinForm), read as its password is set and again as it is pressed:
// how many password fields, whether a field asks for a new password, whether the ghost typed into a
// password field of it, and whether it typed into ANY field of it (typedAny: a new email typed beside
// the current password makes an account's settings, not a sign-in). A username the server filled is
// no longer typed (fillTicket drops its mark). `typed` are the fields it typed into and `was` whether
// each was a password field then: one that is a password field now counts too. The browser's own getters.
const FACTS_FN = `function (was, nTyped, ...els) {
  const typed = els.slice(0, nTyped), asked = els.slice(nTyped);
  const formOf = (el) => { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el).constructor.prototype, 'form');
    return d && d.get ? d.get.call(el) : (el.closest ? el.closest('form') : null); };
  const f = formOf(this);
  if (!f) return null;
  const typeOf = (el) => (el instanceof HTMLInputElement ? String(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'type').get.call(el)).toLowerCase() : '');
  const asks = (el) => String(Element.prototype.getAttribute.call(el, 'autocomplete') || '').toLowerCase().split(/\\s+/).includes('new-password');
  let passwords = 0, newPassword = false;
  for (const el of Array.from(Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements').get.call(f))) {
    if (typeOf(el) === 'password') passwords++;
    if (asks(el)) newPassword = true;
  }
  const mine = (el) => !!el && el.isConnected && formOf(el) === f;
  const typedPassword = typed.some((el, i) => mine(el) && (was[i] === true || typeOf(el) === 'password'));
  if (asked.some(mine)) newPassword = true;
  return { passwords, newPassword, typedPassword, typedAny: typed.some(mine) };
}`;
// Whether a field asks for a new password, read before a value is set into it: SET_FN turns its
// autocomplete off, and that would leave FACTS_FN nothing to read it by (askedNew).
const ASKS_NEW_FN = `function () { return String(Element.prototype.getAttribute.call(this, 'autocomplete') || '').toLowerCase().split(/\\s+/).includes('new-password'); }`;
const TEXT_FN = `function (t) { return !!(document.body && document.body.innerText.includes(t)); }`;
// The page's text itself, for a wait once a value is filled: scrubbed in the engine before it is asked.
// One frame, for a watch (lib/ghost-watch.mjs): its main heading, whether what the watch names is there,
// and whether the page says it is busy. What can be seen only, in open shadow roots too. The words of a
// button are its text, its label or a button's own value; never what a field holds. With `raw` the words
// themselves are given back, to be compared in the engine (watchLook says when).
const WATCH_FN = `function (gone, appears, raw) {
  const fold = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/\\s+/g, ' ').trim();
  const seen = (el) => { try { return el.checkVisibility({ checkVisibilityCSS: true }); } catch { return el.getClientRects().length > 0; } };
  const roots = [document];
  for (let i = 0; i < roots.length && i < 200; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const all = (css) => roots.flatMap(r => [...r.querySelectorAll(css)]).filter(seen);
  const heads = all('h1,h2,h3,h4,h5,h6,[role="heading"]').map(el => ({ l: Number(el.getAttribute('aria-level') || (/^H[1-6]$/.test(el.tagName) ? el.tagName[1] : 2)), t: (el.innerText || el.getAttribute('aria-label') || '').trim() })).filter(h => h.t);
  const main = heads.find(h => h.l === 1) || heads.find(h => h.l === 2) || heads[0];
  const out = { heading: main ? main.t.slice(0, 400) : '',
    busy: all('[aria-busy="true"],[role="progressbar"]:not([aria-valuenow]),progress:not([value])').length > 0 };
  if (!gone && !appears) return out;
  const words = [document.body ? document.body.innerText : '',
    ...roots.slice(1).flatMap(r => [...r.children].map(el => el.innerText || '')),
    ...all('[aria-label],[title],img[alt]').map(el => el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || ''),
    ...all('input[type="submit"],input[type="button"],input[type="reset"]').map(el => el.value)];
  if (raw) return { ...out, words };
  const has = (s) => !!s && words.some(w => fold(w).includes(fold(s)));
  return { ...out, there: has(gone), shown: has(appears) };
}`;
const LOOK_MS = 5000;            // a watch's look at a page that does not answer is given up on after this
// What changes the page it is done in, so a watch there is over (run).
const ENDED = (pg) => `the page at ${pg.url} is not empty, it is gone: ${pg.ended.memory ? 'this space ran out of memory and closed it' : 'the program that showed it ended, mostly for want of memory'}. `
  + 'What was typed there and not sent is lost; what was sent stands. Call done, then open the page again by itself. If it happens again, tell your person in plain words that this page needs more memory than there is here.';
const WORKS = new Set(['open', 'click', 'type', 'key', 'password', 'code', 'refill']);
const TOLD = new Set(['click', 'type', 'key', 'wait']);
const SESSION_MS = 3000;         // a page that does not say is not waited for longer (session)
const BODY_TEXT_FN = `function () { return document.body ? document.body.innerText : ''; }`;

// What a control that takes no text is told as, and what to do instead (TAKES_FN).
const notTyped = (x = {}) => (x.tick ? 'is ticked, not typed into. Nothing was typed. Click it.'
  : x.file ? 'takes a file, and a ghost\'s browser never gives a page one. Nothing was typed.'
  : x.slide ? 'is a slider, not a field to type into. Nothing was typed. Move it with key: "right" and "left", with its ref.'
  : x.opens ? 'is a list to pick from, not a field to type into. Nothing was typed. Click it, read the page (tree), and click the one you want.'
  : 'is not a field to type into. Nothing was typed. If it opens one, click it and read the page again (tree).');

// ── keys ───────────────────────────────────────────────────────────────────────────────────────
const NAMED = {
  enter: ['Enter', 'Enter', 13, '\r'], return: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27],
  esc: ['Escape', 'Escape', 27], backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], space: [' ', 'Space', 32, ' '],
  up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40], left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39],
  arrowup: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40], arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34],
};
for (let i = 1; i <= 12; i++) NAMED[`f${i}`] = [`F${i}`, `F${i}`, 111 + i];
const MODS = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
// "ctrl+a" → { key, code, keyCode, text?, modifiers, name: 'ctrl+a' }, or null.
export function parseKey(spec) {
  const parts = String(spec || '').trim().split('+').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  let modifiers = 0;
  const mods = [];
  for (const m of parts.slice(0, -1)) { const b = MODS[m.toLowerCase()]; if (!b) return null; modifiers |= b; mods.push(Object.keys(MODS).find(k => MODS[k] === b && k.length <= 5) || m.toLowerCase()); }
  const last = parts[parts.length - 1];
  const low = last.toLowerCase();
  let k;
  if (NAMED[low]) { const [key, code, keyCode, text] = NAMED[low]; k = { key, code, keyCode, text }; }
  else if (/^[a-z]$/i.test(last)) { const up = last.toUpperCase(); k = { key: modifiers & 8 ? up : last.toLowerCase(), code: `Key${up}`, keyCode: up.charCodeAt(0), text: modifiers & 8 ? up : last.toLowerCase() }; }
  else if (/^[0-9]$/.test(last)) k = { key: last, code: `Digit${last}`, keyCode: last.charCodeAt(0), text: last };
  else return null;
  // A modified key types nothing: ctrl+a selects, it does not insert an "a".
  if (modifiers & 7) k.text = undefined;
  const name = [...mods, NAMED[low] ? (low === 'return' ? 'enter' : low === 'esc' ? 'escape' : low.replace(/^arrow/, '')) : low].join('+');
  return { ...k, modifiers, name };
}
// WHAT A DATE, A PHONE NUMBER OR AN AMOUNT IS WRITTEN WITH, each as the key a US keyboard has it on
// (typeKeys). Digits and these only: a letter is a page's shortcut as often as it is text, and `key`
// asks the owner about one. A space is put in as text, since as a key it presses a button that has
// the focus.
const PUNCT = { '/': ['Slash', 191], '-': ['Minus', 189], '.': ['Period', 190], ',': ['Comma', 188], ':': ['Semicolon', 186, 8], '(': ['Digit9', 57, 8],
  ')': ['Digit0', 48, 8], '+': ['Equal', 187, 8], '$': ['Digit4', 52, 8], '%': ['Digit5', 53, 8], '#': ['Digit3', 51, 8] };
const FORMATTED = /^(?=.*[0-9])[0-9 /.,:()+$%#-]{1,40}$/;
const charKey = (c) => (PUNCT[c] ? { key: c, code: PUNCT[c][0], keyCode: PUNCT[c][1], text: c, modifiers: PUNCT[c][2] || 0, name: c } : parseKey(c));
// WHETHER A FIELD HOLDS WHAT WAS TYPED INTO IT: 'same' (it is all it holds), 'added' (what it held,
// with this put into it), 'format' (the same letters and digits, written the field's own way), or 'no'.
// Two amounts are the same only when they are the same number: a field that takes cents makes 1250
// into $12.50, digit for digit.
const amount = (s) => (/^[$ ]*[0-9][0-9,]*(\.[0-9]+)?$/.test(s.trim()) ? Number(s.replace(/[$, ]/g, '')) : NaN);
export function heldAs(was, text, now) {
  const n = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  const a = n(was), b = n(text), c = n(now);
  if (c === b) return 'same';
  if (a && b && c.length === a.length + b.length) for (let i = c.indexOf(b); i >= 0; i = c.indexOf(b, i + 1)) if (c.slice(0, i) + c.slice(i + b.length) === a) return 'added';
  const bare = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (!bare(b) || bare(b) !== bare(c)) return 'no';
  const x = amount(b), y = amount(c);
  return Number.isNaN(x) || Number.isNaN(y) || x === y ? 'format' : 'no';
}
// THE KEYS THAT MOVE TEXT THROUGH THE CLIPBOARD (§4): Control or Meta with C, X or V, whatever else
// is held with them and in either case, and Shift+Insert, Control+Insert and Shift+Delete. Read from
// what the ghost asked for, before parseKey, so a spelling this tool does not know yet is one too.
// On Linux the browser maps these itself, headless included (on a Mac, headless, they moved
// nothing): Show password, then Control+A and Control+C in the field and Control+V in a search box,
// carried a filled password into that box and on to the next page's address and text.
export function movesText(spec) {
  const parts = String(spec || '').trim().split('+').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (parts.length < 2) return false;
  const mods = new Set(parts.slice(0, -1).map(m => MODS[m]));
  const last = parts[parts.length - 1];
  if ((mods.has(2) || mods.has(4)) && ['c', 'x', 'v'].includes(last)) return true;
  if (['insert', 'ins'].includes(last) && (mods.has(8) || mods.has(2))) return true;
  return ['delete', 'del'].includes(last) && mods.has(8);
}

const fail = (text) => ({ isError: true, content: [{ type: 'text', text }] });
const say = (text) => ({ content: [{ type: 'text', text }] });
// Every browser of this process that has filled something (GhostBrowser.remember): what clip cuts is
// rid of their values first, so a value cut short is never half there.
const FILLING = new Set();
const clip = (s, n) => {
  let t = String(s ?? '');
  for (const gb of FILLING) t = gb.scrub(t);
  t = t.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
// A NAME CUT AT 200 loses its end, which is where "Pay $20" stands after the card, the address and the total. What the guard
// reads for paying (lib/ghost-guard.mjs wholeOf) is the whole of it, and of one past WHOLE its beginning and its end.
const WHOLE = 4000;
export const wholeName = (s) => {
  const t = clip(s, Infinity);
  return t.length <= 200 ? undefined : t.length <= WHOLE ? t : `${t.slice(0, WHOLE / 2)} … ${t.slice(-WHOLE / 2)}`;
};
// A VALUE IN EVERY SPELLING A RESULT CAN GIVE IT (scrub), each character as: itself; JSON's escape
// of it (a name the tree quotes); its UTF-8 percent-encoded (an address, as a form, a script or the
// browser itself spells it); a run of white space also as +, as a form spells a space, and as however
// much white space clip and the tree leave of it; and with a space allowed between two characters, for
// a page that breaks the value over two elements, which the tree joins with one. Case is ignored, of
// the hex and of the letters both. A value with nothing but white space in it has no pattern.
const reEsc = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
const spellingsOf = (ch) => [...new Set([reEsc(ch), reEsc(JSON.stringify(ch).slice(1, -1)), [...Buffer.from(ch, 'utf8')].map(b => `%${b.toString(16).padStart(2, '0')}`).join('')])];
export function patternOf(v) {
  const parts = [];
  let ws = null, solid = false;
  for (const ch of String(v ?? '')) {
    if (/\s/u.test(ch)) { ws = ws || new Set(['\\s', '\\+']); for (const a of spellingsOf(ch)) ws.add(a); continue; }
    if (ws) { parts.push(`(?:${[...ws].join('|')})*`); ws = null; }
    else if (parts.length) parts.push('\\s?');
    parts.push(`(?:${spellingsOf(ch).join('|')})`);
    solid = true;
  }
  return solid ? parts.join('') : null;
}
const q = (s) => JSON.stringify(String(s));
const originOf = (u) => { try { const x = new URL(u); return x.origin === 'null' ? '' : x.origin; } catch { return ''; } };
// A browser of this profile that is already running: the pid its SingletonLock names (`<host>-<pid>`),
// if that process is alive and is a browser of this very profile.
function lockPid(profile) {
  let link = '';
  try { link = fs.readlinkSync(path.join(profile, 'SingletonLock')); } catch { return 0; }
  const pid = Number(link.slice(link.lastIndexOf('-') + 1));
  return Number.isInteger(pid) && pid > 1 ? pid : 0;
}
const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Every process whose command line carries this profile, by pid. The profile is the ghost's alone, so
// this finds its browser's processes and nothing of anyone else's, in whatever group each one is.
function profilePids(profile, run = execFileSync) {
  let out = '';
  try { out = String(run('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 })); } catch { return []; }
  const want = `--user-data-dir=${profile}`;
  const pids = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid) continue;
    const at = m[2].indexOf(want);
    // The flag must end there: a profile that is this one's name with more after it is another's.
    if (at >= 0 && /^(\s|$)/.test(m[2].slice(at + want.length))) pids.push(pid);
  }
  return pids;
}
const wireOfPipe = (child) => {
  const w = child.stdio[3], r = child.stdio[4];
  const onText = [], onClose = [];
  let buf = Buffer.alloc(0), closed = false;
  const close = () => { if (closed) return; closed = true; for (const f of onClose) { try { f(); } catch {} } };
  r.on('data', (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    let i;
    while ((i = buf.indexOf(0)) >= 0) { const t = buf.subarray(0, i).toString('utf8'); buf = buf.subarray(i + 1); for (const f of onText) f(t); }
  });
  r.on('close', close); r.on('error', close); w.on('error', close);
  child.on('exit', close);
  return { onMessage: (f) => onText.push(f), onClose: (f) => onClose.push(f), send: (t) => { if (!closed) w.write(`${t}\0`); }, close: () => { try { w.end(); } catch {} } };
};

// ── what a page may load ───────────────────────────────────────────────────────────────────────
// Every scheme but these is refused: file: (any file of the owner's), chrome:, chrome-extension:,
// devtools:, view-source:, filesystem:, ftp: and whatever comes next. A data: or blob: document is
// still held to the rest.
const SCHEMES = new Set(['http:', 'https:', 'data:', 'blob:']);
// This machine, by address: 127.0.0.0/8, localhost and its subdomains, ::1, the unspecified
// addresses (which a connect turns into this machine), and the v4-in-v6 spellings of them. The URL
// is the browser's, already made canonical, so 2130706433 and 0x7f.1 have become 127.0.0.1 by here.
// A NAME that resolves here (a DNS answer of 127.0.0.1) is not seen by this: the proxy refuses it.
export function loopbackHost(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (/^(127|0)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (h === '[::1]' || h === '[::]') return true;
  const m = /^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/.exec(h);
  return !!m && [0x7f, 0].includes(parseInt(m[1].padStart(4, '0').slice(0, 2), 16));
}
// Chrome's own PDF viewer is an extension page drawn in a frame of its own, and it draws nothing
// without its own scripts and Chrome's shared styles: a PDF (an invoice) would be a blank page. Those
// two, as what a document loads and never as a page to go to, are let through. They are Chrome's
// own files, and hold nothing of the owner's.
const VIEWER = ['chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/', 'chrome://resources/'];
const apiPath = (p) => {
  let d = String(p || '');
  try { d = decodeURIComponent(d); } catch {}
  d = d.replace(/\/+/g, '/').toLowerCase();
  return d === '/api' || d.startsWith('/api/');
};
export const REFUSED = {
  scheme: (scheme) => `that was a ${scheme} address, and a ghost's browser loads only web pages (http and https): nothing was loaded.`,
  fleet: 'that page tried to reach this computer\'s ghostfleet, which a ghost\'s browser never may: nothing was loaded.',
  local: (where) => `that page tried to reach this computer or its network (${where}), which a ghost's browser never may: nothing was loaded.`,
};
// null, or why not. `ports`: the fleet's own (serve.json's, the server's answer's, a shown window's
// debugging port). On this machine those ports are refused whatever the path, and any port is for a
// path under /api/; every other address of this machine or its network is refused too (ghost-net.mjs).
// `part`: a document's subresource (a script, a style), not a page. `stub`: the suite's ports.
export function refusalOf(url, ports = [], part = false, stub = []) {
  let u;
  try { u = new URL(url); } catch { return { why: 'scheme', scheme: 'unreadable', text: REFUSED.scheme('unreadable'), where: '' }; }
  if (!SCHEMES.has(u.protocol)) {
    if (part && VIEWER.some(v => u.href.startsWith(v))) return null;
    return { why: 'scheme', scheme: u.protocol, text: REFUSED.scheme(u.protocol), where: u.protocol };
  }
  if ((u.protocol === 'http:' || u.protocol === 'https:') && loopbackHost(u.hostname)) {
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    if (ports.includes(port) || apiPath(u.pathname)) return { why: 'fleet', text: REFUSED.fleet, where: `${u.origin}${clip(u.pathname, 120)}` };
  }
  if ((u.protocol === 'http:' || u.protocol === 'https:') && hostBlocked(u.hostname) && !stubbed(u.hostname, u.port || (u.protocol === 'https:' ? 443 : 80), stub))
    return { why: 'local', text: REFUSED.local(u.host), where: u.host };
  return null;
}
// Asked no, whatever the page: where the machine is, its notifications, clipboard, camera and
// microphone. (--deny-permission-prompts answers any other prompt the same way.)
const DENIED = ['geolocation', 'notifications', 'clipboard-read', 'clipboard-write', 'camera', 'microphone', 'midi'];
// The targets whose requests are judged. Any other is the browser's own (arm).
const ARMED = new Set(['page', 'iframe', 'worker', 'shared_worker', 'service_worker']);
const FETCH = { patterns: [{ urlPattern: '*', requestStage: 'Request' }] };
const judged = (t) => ARMED.has(t.type) && (t.type === 'page' || t.type === 'iframe' || !OWN_PAGES.test(t.url || ''));
const OWN_PAGES = /^(chrome|chrome-extension|chrome-untrusted|devtools):/i;      // the browser's own
// How long a request waits for its tab, frame or worker to be heard of (whose): less than an answer waits for what
// is being asked about (lateWords), so that what became of it is said there.
const HEARD_MS = 500;
const SENDERS_MOST = 2000;       // tabs, frames and workers kept, those that have gone dropped first
// THE PRESS'S WRITES (above): how long a press lasts, and what a write is not.
const PRESS_QUIET_MS = 1000, PRESS_MAX_MS = 10000;
const WATCH_MS = PRESS_MAX_MS;   // and how long it is watched past its answer, from when the page took it (WATCHED)
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// What a write is told by, to know one the page was sending already (WATCHED): its method, its site and its path,
// where a number or an id that is another one each time counts as the same. '' is never known, so it is asked about.
const ID = /^(?:\d+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?=[a-f]*\d)[0-9a-f]{8,}|(?=(?:[a-z]*\d){2})[a-z0-9]{16,})$/i;
const kindOf = (method, url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? `${method} ${u.origin}${u.pathname.split('/').map((x) => (ID.test(x) ? '*' : x)).join('/')}` : ''; } catch { return ''; } };
const OWN_MOST = 500;            // kinds kept for a page, and names for a kind: past them a new one is not learned, and is asked about
// AND BY THE OPERATION ITS BODY NAMES, for a site that has one address for everything: what a page reads by itself
// and the order a press sends are then the same method and path. The name is read where bodies usually carry one:
// GraphQL's operationName, or its query's text when it has none; JSON-RPC's method; `action`, in a form or in JSON;
// and each entry of a batch. Never the whole body: analytics carry the time, and no two are the same. `unread`:
// there is a body, and what it names cannot be told.
const BODY_MOST = 1 << 18;
function namesOf(r) {
  const all = Array.isArray(r?.postDataEntries) ? r.postDataEntries : [];
  let text = typeof r?.postData === 'string' ? r.postData : '', unread = all.some((x) => typeof x?.bytes !== 'string');
  if (!text && all.length) text = Buffer.concat(all.map((x) => Buffer.from(x?.bytes || '', 'base64'))).toString('utf8');
  if (!text) return { names: [], unread: unread || r?.hasPostData === true };
  if (text.length > BODY_MOST) return { names: [], unread: true };
  const names = new Set(), word = (k, v) => { if (['string', 'number'].includes(typeof v) && String(v)) names.add(`${k} ${String(v).slice(0, 200)}`); };
  const one = (o) => {
    if (!o || typeof o !== 'object') return;
    if (typeof o.operationName === 'string' && o.operationName) word('operation', o.operationName);
    else if (typeof o.query === 'string' && o.query.includes('{')) word('query', crypto.createHash('sha256').update(o.query.replace(/\s+/g, ' ').trim()).digest('hex'));
    word('method', o.method); word('action', o.action);
  };
  const json = (t) => { try { const x = JSON.parse(t); for (const o of Array.isArray(x) ? x : [x]) one(o); } catch { unread = true; } };
  const fields = (m) => { one({ operationName: m.get('operationName'), query: m.get('query'), method: m.get('method'), action: m.get('action') }); if (m.get('operations')) json(m.get('operations')); };
  const t = text.trimStart();
  if (/^[[{]/.test(t)) json(t);
  else if (/^--/.test(t) && /content-disposition: *form-data/i.test(t)) {
    // Its first line is what stands between its parts; a file is no field.
    fields(new Map(t.split(t.split(/\r?\n/, 1)[0]).flatMap((x) => {
      const m = /\r?\n\r?\n/.exec(x), name = m && /; *name="([^"]*)" *(?:\r?\n|$)/i.exec(x.slice(0, m.index));
      return name ? [[name[1], x.slice(m.index + m[0].length).replace(/\r?\n$/, '')]] : [];
    })));
  }
  else if (/^[^\s=&]+=/.test(t)) fields(new URLSearchParams(t));
  else unread = true;
  return { names: [...names], unread };
}
// Whether a write says that it spends money, by its address or its body: the server is told this and never the body.
// 'unread' where the browser did not give all of the body (a stream, a file in a form) and the rest says nothing, which the guard takes for
// a yes. `unread` beside a no: it gave one that is compressed or binary, so the no is only of what could be read. The
// words of a compressed one are chance, and are not looked for.
const PACKED = /^(\x1f\x8b|\x28\xb5\x2f\xfd|\x78[\x01\x5e\x9c\xda])/;
export function moneyIn(r) {
  const all = Array.isArray(r?.postDataEntries) ? r.postDataEntries : [], text = typeof r?.postData === 'string' ? r.postData : '';
  const raw = Buffer.concat(all.map((x) => Buffer.from(typeof x?.bytes === 'string' ? x.bytes : '', 'base64')));
  const body = raw.length ? raw.toString('utf8') : text, head = (k) => String(Object.entries(r?.headers || {}).find(([n]) => n.toLowerCase() === k)?.[1] || '');
  const binary = /[\0-\x08\x0e-\x1a\ufffd]/.test(body), packed = binary && (PACKED.test(raw.toString('latin1', 0, 4)) || /\b(gzip|deflate|br|zstd|compress)\b/i.test(head('content-encoding')));
  if (writePays(String(r?.url || ''), packed ? '' : body)) return { money: true };
  if (all.some((x) => typeof x?.bytes !== 'string') || (!body && r?.hasPostData === true)) return { money: 'unread' };
  return { money: false, ...(binary || (body && /protobuf|grpc|msgpack|cbor/i.test(head('content-type'))) ? { unread: true } : {}) };
}
// A WRITE TO THE BYTE, to know one the page repeats (repeated): its method, its whole address, its kind, its headers and
// its body; null where the body cannot be read whole. The two headers the browser writes by itself are left out, the
// cookies and the address of the page, and the others are not: some sites name the operation in one.
function bytesOf(p, method) {
  const r = p.request || {}, all = r.postDataEntries || [], url = String(r.url || '');
  if (!/^https?:/i.test(url) || all.some((x) => typeof x?.bytes !== 'string') || (!all.length && (r.hasPostData || r.postData))) return null;
  const body = Buffer.concat(all.map((x) => Buffer.from(x.bytes, 'base64')));
  if (body.length > BODY_MOST) return null;
  const heads = Object.entries(r.headers || {}).map(([k, v]) => [k.toLowerCase(), v]).filter(([k]) => k !== 'cookie' && k !== 'referer').sort();
  return { key: crypto.createHash('sha256').update(JSON.stringify([method, url, p.resourceType, heads])).update(body).digest('hex'), url, body: body.toString('utf8') };
}
// HOW LONG A PRESS TAKES AT MOST, from the call to its answer, whatever the machine or the page: 18 s.
// PRESS_READ_MS to read what is there and make sure of it, or nothing is pressed; the ten seconds its
// writes are watched for, which are never cut short; and PRESS_END_MS to finish and say it. It had none: a
// press on a page that never stops loading frames took 10 s on a quiet machine and up to 49 on a slow one.
//   Two things are waited for past that, and nothing past PRESS_LAST_MS: the page itself going somewhere
// (LOAD_MS, as a page that is opened), and the owner's server asked whether the press may be made (ASK_MS):
// a yes that came after the press was given up on would be the owner's Allow once, spent on nothing.
//   A LIMIT THAT COMES IS SAID, and what was cut off by it is never read as an answer: nothing is pressed on
// a page that was not read, a write still being asked about is stopped (tooLate), and what could not be
// read after is said not to be known.
const PRESS_READ_MS = 6000, PRESS_END_MS = 2000, PRESS_LAST_MS = 40000;
const LISTEN_MS = 100;           // between two of the questions that say the page is not busy (listening)
const PRESS_SAY_MS = 1000;       // of any of these, kept for what comes after the waiting: one more look at the page, and the words
const PRESSES = new Set(['click', 'key', 'type']);
class Late extends Error { constructor() { super('the time a press has was up'); } }
// The limit of the press being answered, for the calls made on its way and for no others: what the page
// sends in the meantime is judged in a context with none (start), and so is a fill (fillTicket).
const LIMIT = new AsyncLocalStorage();
class Limit {
  constructor() { this.from = Date.now(); this.by = this.from + PRESS_READ_MS; this.last = this.from + PRESS_LAST_MS; this.more = null; this.cuts = 0; this.off = false; this.press = null; }
  // The moment it comes. `more`: a later one while something is still on its way (settle).
  at() { return Math.min(this.last, Math.max(this.by, this.more ? this.more() : 0)); }
  left() { return this.at() - Date.now(); }
  late() { return this.cuts > 0 || this.left() <= 0; }
  // `p`'s own answer, or Late when the limit comes first.
  of(p) {
    return new Promise((res, rej) => {
      let t;
      const look = () => { const n = this.left(); if (n > 0) t = setTimeout(look, n); else { this.cuts++; rej(new Late()); } };
      p.then((x) => { clearTimeout(t); res(x); }, (e) => { clearTimeout(t); rej(e); });
      look();
    });
  }
  // The same limit `ms` sooner, with a count of its own: for what a press can do without (before).
  sooner(ms) { const l = Object.create(Limit.prototype, { cuts: { value: 0, writable: true } }); l.at = () => this.at() - ms; return l; }
}
const inTime = (p, ms, otherwise) => { let t; return Promise.race([p, new Promise((r) => { t = setTimeout(() => r(otherwise), ms); })]).finally(() => clearTimeout(t)); };
const TOO_SLOW = (did = 'nothing was pressed') => `the page took too long to be read (more than ${PRESS_READ_MS / 1000} s), so ${did}. It may still be loading: wait a little, read it again (tree), then try once more.`;
const NOT_YET = 'the page has not taken the last press yet, so nothing was pressed. It is busy, or stuck: wait a little and try again, or load the page again (open).';
const LAST_ON = 'something the last press began is still being stopped, so nothing was pressed. Wait a little, then try again.';
const NOT_TAKEN = (what) => `${what} was sent, but the page had not taken it after ${PRESS_MAX_MS / 1000} s, so what it did is not known. Read the page (tree) before you press anything again.`;
// A request as the server is told it: no query and no fragment, which is where a token rides.
// What a press says when what it did could not be read (settle, didWords).
const NOT_KNOWN = {
  gone: 'The tab it was in is gone, so what it did there is not known.',
  unread: 'Whether anything on the page changed is not known: it was too slow to be read whole. Read it (tree) before you press anything again.',
  going: 'The page is on its way somewhere and had not arrived when the time for a press was up, so where it went is not known. Wait for it (wait), then read it (tree), before you press anything again.',
  busy: 'The page was still busy, and answered nothing, when the time for a press was up, so what it did is not known. Whatever it still sends because of it is stopped. Read it (tree) before you press anything again.',
  loading: 'Nothing readable on the page had changed yet, but a part of it was still loading when the time for a press was up, so what it did is not known. Read it (tree) before you press anything again.',
};
// Whether something a press sent was stopped, or may have left all the same: it is never said to have gone well.
const cutOff = (w) => w.stopped.length > 0 || w.lost.length > 0;
const sentWords = (list) => `${list.slice(0, 3).map((x) => `a ${x.method} to ${x.where}`).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
// A press as its own later answer names it.
const pressSaid = ({ action, key, target: t }) => {
  const on = t && t.role ? `${t.role} ${q(clip(t.name, 80))}` : '';
  return action === 'key' ? `press of ${key}${on ? ` in ${on}` : ''}` : action === 'type' ? `choice in ${on}` : `click on ${on || 'the page'}`;
};
const pathOf = (u) => { try { return new URL(String(u)).pathname; } catch { return ''; } };
const bareOf = (u) => { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? `${x.origin}${x.pathname}`.slice(0, 300) : x.protocol; } catch { return ''; } };

// ── the browser ────────────────────────────────────────────────────────────────────────────────
// dir: the ghost's folder. check(req) → { verdict, reason?, text? } (POST browser-check);
// fill(req) → { ok: true } | { ok: false, why?, text } (POST browser-fill: the server sets the value
// through fillTicket, and answers with no value); signins() → { signins } | { error } (POST
// browser-signins). Every tool call and every show/hide runs one at a time; a fill from the control
// socket does not, since the tool call that asked for it is waiting on it.
export class GhostBrowser {
  constructor({ dir, state = null, check, fill, signins, ports = [], env = process.env, platform = process.platform, find = findBrowser, opener = null }) {
    this.dir = dir; this.check = check; this.fillOf = fill; this.signinsOf = signins;
    // Its state folder (lib/ghost-state.mjs): not `state`, which is the method the control socket's
    // state op calls, and which a field of that name would hide.
    this.stateDir = state || (dir ? stateDirOf(dir, env) : null);
    this.fleetPorts = new Set(ports.map(Number).filter(n => Number.isInteger(n) && n > 0));
    this.env = env; this.platform = platform; this.find = find;
    this.stub = stubPorts(env);
    this.opener = opener || env.GHOSTFLEET_BROWSER_OPENER || '/usr/bin/open';
    this.profile = this.stateDir ? PROFILE_OF(this.stateDir) : null;
    this.mode = 'headless';
    this.b = null;              // the running browser: { cdp, pid, child, tree, visible, via }
    this.pages = new Map();     // targetId → { targetId, sessionId, url, title, navSeq, loadSeq, loading, lastPress }
    this.sessions = new Map();  // sessionId → { page: targetId, parent: sessionId|null, frameId }
    this.order = [];            // page targetIds, in the order they were found: the tab numbers
    this.current = null;
    this.refs = new Map();      // 'e12' → { sid, node, frameId, page }
    this.worlds = new Map();    // `${sid}:${frameId}` → the isolated world's context id
    this.secrets = new Map();   // `${sid}:${node}` → { sid, node, frameId }
    this.codeFields = new Map(); // `${sid}:${node}` a code was set into → { sid, frameId, node }: still a field for one once SET_FN turned its autocomplete off
    this.codes = new Set();     // the values of those that were codes, in memory only, as `values` (codeBoxes)
    this.filled = {};           // 'password' | 'code' → the field a sign-in's value was last set into: { sid, frameId, node, signin, origin, at }
    this.values = new Set();    // every value the fill set in this browser session, in memory only: no result holds one (scrub)
    this.scrubRe = null;        // the pattern of all of them, made again when one is added
    this.tickets = new Map();   // a fill's ticket → { f, what, signin }: what the tool is waiting on the server to set (fillTicket)
    this.formKeys = new Map();  // `${sid}:${node}` of a form → the key it is named by to the server (formKey)
    this.typed = new Map();     // `${sid}:${node}` of a field typed into → { sid, frameId, node, password } (signinForm)
    this.askedNew = new Map();  // `${sid}:${node}` of a password field that asked for a new one before SET_FN turned that off (signinForm)
    this.forms = new Filled();  // what the ghost put into forms, in memory only, for refill (lib/ghost-forms.mjs)
    this.lastTyped = null;      // the text field typed into last: { sid, node, objectId, held, field, t } (leftBehind)
    this.listFor = null;        // the control pressed last that opens a list: { origin, path, field } (pressed)
    this.renewed = new Map();   // origin → when a page of it was found to be a new one, its session ended or refilled: { at, times, told } (since)
    this.newDocs = new Set();   // the documents it was found of, by their own mark (session)
    this.loadedDocs = new Set();   // those that are a page it had worked on, loaded again
    this.toldDocs = new Set();  // and those the ghost was told of, with what
    this.armed = new Map();     // sessionId → the promise of its arming: true, or false (it does not run)
    this.inside = new Map();    // a frame → the frame it is in, whichever process either is in (point)
    this.refused = [];          // the last refused requests: { seq, why, where, nav, top, page }
    this.refusedSeq = 0;
    this.notes = [];            // what the page did on its own (a dialog), said with the next answer
    this.press = null;          // a press's writes while they last (THE PRESS'S WRITES): see pressStart
    this.watches = [];          // the presses whose later writes are still theirs, the oldest first (WATCHED)
    this.handAt = 0;            // when the ghost last did anything on a page (repeated)
    this.asking = new Set();    // the writes kept back while they are asked about: { p, of, late, done } (paused)
    this.senders = new Map();   // a tab's, a frame's or a worker's id → { page, own, same, ui, gone }: who sent a request (whose)
    this.unheard = new Map();   // an id nothing is known of yet → what waits for it (whose)
    this.workers = new Map();   // a worker's sessionId → its id: one can have several
    this.guarded = false;       // whether the browser holds every request for us (guard)
    this.named = new Set();     // the kinds a body with a name in it was ever sent to, by anyone (watching)
    this.sink = null;           // the control client that has frames on
    this.queue = Promise.resolve();
    this.handover = false;
    this.last = null;           // while it is shown: what a relaunch would keep of it, as last seen (see)
    this.left = null;           // the same, of a shown browser that has gone: the next launch's (begin)
    this.seer = null; this.seeing = false; this.seeAgain = false;
    this.watcher = null;        // the watch on a page the owner has a step in (lib/ghost-watch.mjs), given by its server
    this.watched = null;        // the tab it is on: a targetId, carried over a relaunch (tabsNow, restore)
    this.first = new Map();     // the pages and workers there were before the hold: id → address (guard)
  }
  serial(fn) { const p = this.queue.then(fn, fn); this.queue = p.catch(() => {}); return p; }

  // ── what a result may never hold (§4) ──
  // Each value the fill set, recorded where it is set, before it goes in. Held in this process's
  // memory and nowhere else: never written, never sent, never logged. Kept across a relaunch, whose
  // tabs come back at the addresses they had, and when the owner closes a window, whose do too;
  // dropped on done, when a headless browser closes on its own, and with the process.
  remember(value) {
    if (typeof value !== 'string' || !patternOf(value) || this.values.has(value)) return;
    this.values.add(value); this.scrubRe = null; FILLING.add(this);
  }
  forget() { this.left = null; this.forms.clear(); this.lastTyped = null; this.listFor = null; this.values.clear(); this.codes.clear(); this.scrubRe = null; FILLING.delete(this); }
  // Every one of them in every spelling, as one pattern. The longest goes first, so a value inside
  // another does not leave the rest of that one behind.
  pattern() {
    if (!this.scrubRe) this.scrubRe = new RegExp([...this.values].sort((a, b) => b.length - a.length).map(patternOf).filter(Boolean).join('|'), 'giu');
    return this.scrubRe;
  }
  // A string with every one of them said as MARK.
  scrub(s) {
    if (!this.values.size || typeof s !== 'string' || !s) return s;
    return s.replace(this.pattern(), MARK);
  }
  // Where in a string they are, as [from, to) in its UTF-16 units: what a text node is covered over
  // (heldText), found here so a value is never sent into a page to be looked for there.
  spansOf(s) {
    if (!this.values.size || typeof s !== 'string' || !s) return [];
    return [...s.matchAll(this.pattern())].map(m => [m.index, m.index + m[0].length]);
  }
  // Whether what a box holds is a part of a code that was filled (codeBoxes): compared here.
  partOfCode(v) {
    const t = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return !!t && [...this.codes].some(c => c.toLowerCase().includes(t));
  }
  // Whether what a field holds has a filled value in it: compared here, in the engine.
  holds(v) { return typeof v === 'string' && v !== '' && this.scrub(v) !== v; }
  // A tool's answer, every text of it scrubbed (pictures are covered instead, look).
  scrubbed(out) {
    if (!this.values.size || !out || !Array.isArray(out.content)) return out;
    return { ...out, content: out.content.map(c => (c && c.type === 'text' && typeof c.text === 'string' ? { ...c, text: this.scrub(c.text) } : c)) };
  }
  // What is sent to the server (a check, a did): an address there would put a value in its audit.
  scrubDeep(o) { return this.values.size ? JSON.parse(JSON.stringify(o), (k, v) => (typeof v === 'string' ? this.scrub(v) : v)) : o; }
  page() { return this.current ? this.pages.get(this.current) : null; }
  // `heard`: called with the answer the moment it is read off the wire, before any later message is
  // handled (cdpOver), where a .then() runs only once everything read with it has been.
  // On a press's way it ends at that press's limit, and none is sent past it but the ones that let go of
  // what the page holds for this process.
  callOn(sid, m, p = {}, heard) {
    const l = LIMIT.getStore();
    if (!l || l.off) return this.b.cdp.send(m, p, sid, heard);
    if (l.left() <= 0 && m !== 'Runtime.releaseObject') { l.cuts++; return Promise.reject(new Late()); }
    const c = this.b.cdp.send(m, p, sid, heard, l.press ? Infinity : undefined);
    return l.of(l.press ? this.taking(l.press, c) : c);
  }

  // ── starting and stopping ──
  async start(visible = false) {
    const b = this.find({ env: this.env, platform: this.platform });
    if (!b.ok) return b.text;
    this.browser = b;
    try { prepareProfile(this.dir, this.stateDir); } catch (e) { return `the browser's folder could not be made ready: ${e.message}`; }
    // A browser of this profile already running (another session of this ghost) would take the
    // launch over, and the one started here would exit at once.
    const held = lockPid(this.profile);
    if (held && alive(held) && profilePids(this.profile).includes(held)) return 'this ghost\'s browser is already open in another of its sessions. Nothing was done.';
    for (const f of SINGLETONS) { try { fs.rmSync(path.join(this.profile, f), { force: true }); } catch {} }
    const macWindow = visible && this.platform === 'darwin', had = spaceLeft();
    // Asked before the browser is ended, which gives its memory back.
    const failed = async (e) => { const short = Math.min(had, spaceLeft()) < SHORT || memoryEnded(); await this.stop(); return notStarted(e, undefined, short); };
    try {
      await this.ensureProxy();
      if (macWindow) await this.startMacWindow(b);
      else await this.startPiped(b, visible);
    } catch (e) { return failed(e); }
    this.b.visible = visible;
    const cdp = this.b.cdp;
    cdp.onEvent((m, p, sid) => LIMIT.run(null, () => this.event(m, p, sid)));
    cdp.onClose(() => this.lost());
    try {
      // Nothing a ghost clicks is saved to the person's disk, and a page asking is told no.
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true });
      for (const name of DENIED) await cdp.send('Browser.setPermission', { permission: { name }, setting: 'denied' }).catch(() => {});
      const there = await this.guard(cdp);
      await cdp.send('Target.setDiscoverTargets', { discover: true });
      // Every page there is and every one that comes (a tab a page opens included) is attached, and a
      // new one waits until it is armed (arm).
      await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      for (const t of there) if (t.type === 'page') this.found(t);
      if (!this.order.length) { const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }); this.found({ targetId, url: 'about:blank', title: '' }); }
      await this.attach(this.order[0]);
      this.current = this.order[0];
    } catch (e) { return failed(e); }
    if (visible) { this.seer = setInterval(() => this.see(), SEE_MS); this.seer.unref?.(); }
    return null;
  }
  // THE HOLD, before any tab is used: every request of every target is paused in the browser's own session,
  // which ends only with the browser. Each tab, frame and worker held its own before, and one that ended let go
  // what it held: a window that sent something and closed itself got it out with nobody asked (docs/ghosts/
  // browser.md §1). If it cannot be turned on, there is no browser (start), and no tab is used (attach).
  //   A PAGE THAT WAS THERE FIRST IS NOT HELD: it goes on sending past it (measured), so it is loaded again
  // (arm). Returns what was there.
  async guard(cdp) {
    await cdp.send('Fetch.enable', FETCH);
    this.guarded = true;
    const { targetInfos } = await cdp.send('Target.getTargets');
    this.first = new Map(targetInfos.filter((t) => t.url && t.url !== 'about:blank' && !OWN_PAGES.test(t.url)).map((t) => [t.targetId, t.url]));
    return targetInfos;
  }
  // Headless, for a call that needs a browser: with what the owner left in one they closed, once.
  async begin() {
    const why = await this.start(false);
    if (!why) await this.giveBack();
    return why;
  }
  // Held until a launch has worked: one that fails leaves it for the next (lost).
  async giveBack() { const k = this.left; this.left = null; await this.restore(k); }
  async startPiped(b, visible) {
    const args = browserArgs({ profile: this.profile, platform: this.platform, visible, pipe: true, shell: b.shell, env: this.env, proxy: this.proxy.port });
    // detached: the browser leads a process group of its own, which is how all of it is ended.
    const child = spawn(b.path, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: true, env: this.env });
    let err = '';
    // Read, or the browser blocks once the pipe's buffer is full; only the tail is kept, for a start
    // that fails.
    child.stderr.on('data', (d) => { err = (err + String(d)).slice(-4000); });
    child.on('error', (e) => { err += String(e.message || e); });
    const tree = processTree({ pid: child.pid, exited: () => child.exitCode !== null || child.signalCode !== null, killSelf: () => child.kill('SIGKILL') });
    const cdp = cdpOver(wireOfPipe(child), CALL_MS);
    this.b = { cdp, pid: child.pid, child, tree, via: 'pipe' };
    const exited = new Promise(r => child.once('exit', () => r('exit')));
    const most = startMs(), ready = cdp.send('Browser.getVersion', {}, undefined, null, Infinity);
    const t = sleep(most).then(() => 'timeout');
    const r = await Promise.race([ready.then(() => 'ok', () => 'exit'), exited, t]);
    if (r !== 'ok') {
      // What a slow one wrote meanwhile is not why it is slow.
      const why = /existing browser session/i.test(err) ? 'this profile is open in another browser' : r === 'timeout' ? `it took too long, no answer in ${most / 1000}s` : err.trim().split('\n').filter(Boolean).pop() || 'it stopped at once';
      throw new Error(why);
    }
  }
  // A MAC'S WINDOW. `open -g` starts an app without bringing it forward, and `-n` makes it a new
  // instance even when the person's own Chrome is running (without it, the person's browser would
  // be brought forward and the arguments dropped). `open` starts the app through launchd, so it is
  // no child of this process and no pipe can reach it: the debugging port is loopback-only and
  // read from the profile, and the browser's pid from its SingletonLock.
  async startMacWindow(b) {
    const args = browserArgs({ profile: this.profile, platform: this.platform, visible: true, pipe: false, shell: b.shell, env: this.env, proxy: this.proxy.port });
    const port = path.join(this.profile, 'DevToolsActivePort');
    try { fs.rmSync(port, { force: true }); } catch {}
    await new Promise((res, rej) => {
      const o = spawn(this.opener, ['-g', '-n', '-a', b.app, '--args', ...args], { stdio: ['ignore', 'ignore', 'pipe'], env: this.env });
      let e = '';
      o.stderr.on('data', d => { e += String(d); });
      o.on('error', rej);
      o.on('exit', (c) => (c === 0 ? res() : rej(new Error(`open said: ${clip(e, 200) || `exit ${c}`}`))));
    });
    let ws = '';
    for (let i = 0; i < startMs() / 50 && !ws; i++) {
      try {
        const [p, rest] = fs.readFileSync(port, 'utf8').split('\n');
        if (p && rest) ws = `ws://127.0.0.1:${p.trim()}${rest.trim()}`;
      } catch {}
      if (!ws) await sleep(50);
    }
    if (!ws) throw new Error(`it took too long, no answer in ${startMs() / 1000}s`);
    const pid = lockPid(this.profile);
    const cdp = await connect(ws, CALL_MS);
    const tree = processTree({ pid, exited: () => !alive(pid) });
    // Its debugging port is the fleet's too while it is open: no page of it may reach it.
    this.b = { cdp, pid, child: null, tree, via: 'port', port: Number(new URL(ws).port) };
  }
  // The browser went away on its own (the owner closed the window, or it crashed): the next call
  // starts it again, headless.
  lost() {
    if (!this.b || this.stopping) return;
    const b = this.b, k = b.visible ? this.last : null;
    // Whatever of it is still there (a helper of a browser that crashed) goes, and so do its locks.
    try { this.killAll(b); } catch {}
    this.sweepFiles();
    this.reset();
    // Shown, it was the owner who closed it, and what they did in it is the ghost's to go on from, as
    // when they hide it (see). The values stay with it: its tabs come back at the addresses they had.
    // One that goes as it starts, before it was given what is held, takes none of it along.
    if (!this.left) { if (k) this.left = k; else this.forget(); }
    this.mode = 'headless';
    this.notes.push(`The browser had closed${memoryEnded() ? ' because this space ran out of memory' : ''}; it was started again.`);
  }
  reset() {
    clearInterval(this.seer); this.seer = null; this.last = null;
    this.b = null; this.pages.clear(); this.sessions.clear(); this.order = []; this.current = null; this.watched = null; this.refs.clear(); this.worlds.clear(); this.sink = null; this.castOn = null;
    this.armed.clear(); this.inside.clear(); this.filled = {}; this.codeFields.clear(); this.formKeys.clear(); this.typed.clear(); this.askedNew.clear(); this.press = null; this.lastTyped = null; this.listFor = null;
    this.unwatch(); this.asking.clear(); this.named.clear();
    this.guarded = false; this.first.clear(); this.senders.clear(); this.workers.clear();
    for (const f of [...this.unheard.values()].flat()) f(null);
    this.unheard.clear();
  }
  // 1. ask it to close; 2. end its group if it is still there after a grace, and every process of
  // this profile with it; 3. take its Singleton* files away, and check they stayed away. The profile
  // stays: it is what keeps the ghost signed in.
  async stop() {
    const b = this.b;
    this.closeProxy();
    if (!b) { this.sweepFiles(); return; }
    this.stopping = true;
    try {
      // A write still being asked about does not leave as the browser goes, and what became of it is said.
      await this.halted([...this.asking]);
      try { await Promise.race([b.cdp.send('Browser.close'), sleep(GRACE_MS)]); } catch {}
      try { b.cdp.close(); } catch {}
      const t0 = Date.now();
      const gone = () => (b.child ? b.child.exitCode !== null || b.child.signalCode !== null : !alive(b.pid));
      while (!gone() && Date.now() - t0 < GRACE_MS) await sleep(25);
      const kill = () => this.killAll(b);
      kill();
      const links = this.singletonTargets();
      const { left } = await removeStaying(SINGLETONS.map(f => path.join(this.profile, f)), kill);
      for (const d of links) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
      if (left.length) process.emitWarning(`the ghost's browser left ${left.map(p => path.basename(p)).join(', ')} behind`, 'GhostBrowserWarning');
    } finally {
      this.stopping = false;
      this.reset();
    }
  }
  // By group (a child of this process, or a Mac window's leader while it is still the browser), and
  // by profile, which reaches a helper that left the group.
  killAll(b) {
    if (b.child || (b.pid && profilePids(this.profile).includes(b.pid))) b.tree.kill();
    for (const pid of profilePids(this.profile)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  }
  // The folder a SingletonSocket link points into, which a browser that was killed leaves in the
  // temp folder. Only a folder named the way Chrome names it.
  singletonTargets() {
    const out = [];
    for (const f of ['SingletonSocket', 'SingletonCookie']) {
      try {
        const d = path.dirname(fs.readlinkSync(path.join(this.profile, f)));
        if (/^\.(com\.google\.Chrome|org\.chromium\.Chromium|com\.microsoft\.Edge)[^/]*$/.test(path.basename(d)) && !out.includes(d)) out.push(d);
      } catch {}
    }
    return out;
  }
  sweepFiles() { for (const f of SINGLETONS) { try { fs.rmSync(path.join(this.profile, f), { force: true }); } catch {} } }
  // The way out that has no later turn (exit, a signal): synchronous, by group and by profile.
  hardStop() {
    const b = this.b;
    this.closeProxy();
    if (b) { try { this.killAll(b); } catch {} }
    for (const d of this.singletonTargets()) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
    this.sweepFiles();
    this.b = null;
    this.forget();
  }

  // ── tabs and frames ──
  found(t) { if (!this.pages.has(t.targetId)) { this.pages.set(t.targetId, { targetId: t.targetId, sessionId: null, url: t.url || '', title: t.title || '', navSeq: 0, loadSeq: 0, loading: false, subNav: 0, asked: 0, busy: new Map(), loads: 0, here: false, lastPress: 0, own: new Map(), ownAt: '', opening: false, at: Date.now() }); this.order.push(t.targetId); this.knows(t.targetId, this.pages.get(t.targetId)); } }
  // A tab is attached by the browser itself (start's auto-attach), so this waits for that session
  // and for its arming: a tab whose requests could not be guarded is not used.
  async attach(targetId) {
    const p = this.pages.get(targetId);
    if (!p) throw new Error('no such tab');
    if (!this.guarded) throw new Error('what the browser sends could not be guarded');
    const t0 = Date.now();
    while (!p.sessionId && this.b && Date.now() - t0 < CALL_MS) await sleep(10);
    if (!p.sessionId) throw new Error('the tab was not reached');
    if (!(await this.armed.get(p.sessionId))) throw new Error('the tab could not be guarded, so it was closed');
    return p;
  }
  // Every target the browser attaches is armed before it runs a line: what it starts is attached too, and it
  // asks nobody for a file. One that cannot be is never let go on: a page is closed, and any other stays
  // where it waits, which runs nothing and loads nothing.
  attached(p, parentSid) {
    const info = p.targetInfo || {}, sid = p.sessionId;
    if (info.type === 'page' && !parentSid) {
      this.found(info);
      const pg = this.pages.get(info.targetId);
      if (pg.sessionId && pg.sessionId !== sid) return;
      pg.sessionId = sid;
      this.sessions.set(sid, { page: info.targetId, parent: null, frameId: null });
    } else if (info.type === 'iframe' && parentSid && this.sessions.has(parentSid)) {
      // A frame of another site runs in a process of its own, and is reached by a session of its own.
      this.sessions.set(sid, { page: this.sessions.get(parentSid).page, parent: parentSid, frameId: info.targetId });
      this.knows(info.targetId, this.pages.get(this.sessions.get(sid).page) || null);
    } else if (info.type !== 'worker') {
      // A worker of no page, or something of the browser's own. (A page's own worker sends as its page's frame.)
      this.workers.set(sid, info.targetId);
      this.knows(info.targetId, null, !judged(info));
    }
    this.armed.set(sid, this.arm(sid, info, !!p.waitingForDebugger, !parentSid));
  }
  async arm(sid, info, waiting, top) {
    const c = (m, x) => this.callOn(sid, m, x);
    const go = () => (waiting ? c('Runtime.runIfWaitingForDebugger').catch(() => {}) : null);
    // The browser's own (its UI, a built-in extension's worker) is not a page's, and is let be.
    if (!judged(info)) { await go(); return true; }
    try {
      // What this one starts (a frame of another site, a worker) is attached the same way, and waits.
      await c('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    } catch {
      if (info.type === 'page') this.b?.cdp.send('Target.closeTarget', { targetId: info.targetId }).catch(() => {});
      return false;
    }
    if (info.type === 'page' || info.type === 'iframe') await this.ready(sid, info.type === 'page' && top).catch(() => {});
    if (info.type === 'page' && top) {
      try {
        const { frameTree } = await c('Page.getFrameTree');
        const s = this.sessions.get(sid);
        if (s) s.frameId = frameTree.frame.id;
        const pg = this.pages.get(info.targetId);
        this.knows(frameTree.frame.id, pg || null);
        if (pg && frameTree.frame.url) pg.url = frameTree.frame.url;
      } catch {}
    }
    await go();
    // There before the hold (guard): a page is loaded again, and a worker is ended.
    if (this.first.has(info.targetId)) {
      if (info.type === 'page') await c('Page.navigate', { url: this.first.get(info.targetId) }).catch(() => {});
      else if (info.type !== 'iframe' && info.type !== 'worker') this.b?.cdp.send('Target.closeTarget', { targetId: info.targetId }).catch(() => {});
      this.first.delete(info.targetId);
    }
    return true;
  }
  // WHOSE A REQUEST IS. The hold is the browser's, so a paused request comes with no session: it names the frame
  // that sent it, or the worker (a page's own worker names its page's frame). Each is kept from when it is first
  // heard of, and for a while after it has gone, since what a window sends as it closes is paused when it is no
  // longer there: { page, own, ui, gone }. `page`: the tab it is in, or null. `own`: what a worker of no page
  // sends by itself, as a page's (learn). `same`: what its document has sent by itself, to the byte (repeated), counted
  // anew from each time it is heard of: a frame attached, gone somewhere, or moved to a process of its own. `ui`: the
  // browser's own, whose requests are let be.
  knows(id, page, ui = false) {
    if (!id) return;
    const x = this.senders.get(id);
    if (!x || x.page !== page || x.ui !== ui) this.senders.set(id, { page, own: new Map(), same: new Map(), ui, gone: false });
    else { x.gone = false; x.same.clear(); }
    for (const f of this.unheard.get(id) || []) f(this.senders.get(id));
    this.unheard.delete(id);
    if (this.senders.size > SENDERS_MOST) for (const [k, y] of this.senders) {
      if (y.gone || (y.page && this.pages.get(y.page.targetId) !== y.page)) this.senders.delete(k);
      if (this.senders.size <= SENDERS_MOST) break;
    }
  }
  // It has gone. A page's list stays with the page; a worker's goes with it, and one that starts again starts anew.
  leaves(id) { const x = this.senders.get(id); if (x) { x.gone = true; x.own = new Map(); x.same.clear(); } }
  // THE FIRST REQUEST OF A TAB CAN COME BEFORE THE TAB DOES, so one that hangs on whose it is waits for that. Null
  // when it is never heard of: a write is then asked about, and never taken for a page's own (watching).
  whose(id) {
    if (!id || this.senders.has(id)) return Promise.resolve(this.senders.get(id) || null);
    return inTime(new Promise((r) => { this.unheard.set(id, [...(this.unheard.get(id) || []), r]); }), HEARD_MS, null);
  }
  async ready(sid, isPage) {
    const c = (m, x) => this.callOn(sid, m, x).catch(() => null);
    await c('Page.enable');
    // A file chooser would wait for a person, and an upload is a way out for any file of the owner's:
    // it is never opened, in a page or in a frame of another site.
    await c('Page.setInterceptFileChooserDialog', { enabled: true });
    if (isPage) {
      if (!this.b.visible) {
        // A page that is not in front still gets focus and blur, so typing lands where it was put.
        await c('Emulation.setFocusEmulationEnabled', { enabled: true });
        // A headless window is drawn with room for a toolbar nobody sees, so the page itself is that
        // much shorter than the window: the page is given the size, not the window.
        await c('Emulation.setDeviceMetricsOverride', { width: VIEWPORT.width, height: VIEWPORT.height, deviceScaleFactor: 1, mobile: false });
      }
    }
  }
  // The fleet's ports as they stand: serve.json's, any the server named, a shown window's own.
  fleet() { return [...this.fleetPorts, ...(this.b?.port ? [this.b.port] : [])]; }
  refusal(url, part = false) { return refusalOf(url, this.fleet(), part, this.stub); }
  ensureProxy() { return (this.proxyP ||= startProxy({ stub: this.stub, fleet: () => this.fleet(), refused: (r) => this.proxyRefused(r) }).then(x => (this.proxy = x))); }
  closeProxy() { if (this.proxy) this.proxy.close(); this.proxy = null; this.proxyP = null; }
  // A connection the proxy refused (a name that answered this machine or its network, a WebSocket):
  // audited with the page's own refusals, and said once.
  proxyRefused({ host, port }) {
    const where = `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
    this.refused.push({ seq: ++this.refusedSeq, why: 'local', where, nav: false, page: null, top: false, proxy: true });
    if (this.refused.length > 200) this.refused.splice(0, this.refused.length - 100);
    this.note(REFUSED.local(where));
  }
  // Where a URL's connection would go, as the proxy will judge it (the same lookup, kept): a refusal
  // for this computer or its network, or null.
  async reaches(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    if (!/^(https?|wss?):$/.test(u.protocol)) return null;
    const c = await (this.proxy || await this.ensureProxy()).check(u.hostname, Number(u.port || (/^(https|wss):$/.test(u.protocol) ? 443 : 80)));
    return c.why === 'local' ? { why: 'local', text: REFUSED.local(u.host), where: u.host } : null;
  }
  // A paused request: let through, or failed as the client's block, which is what the page sees.
  paused(p) {
    const who = this.senders.get(p.frameId) || null;
    if (who?.ui) return this.letGo(p);
    const w = this.pressOn(), method = String(p.request?.method || 'GET').toUpperCase();
    const r = this.refusal(p.request?.url || '', !!p.resourceType && p.resourceType !== 'Document');
    if (!r && !READ_METHODS.has(method) && this.repeated(who, p, method, w)) return this.letGo(p);
    // Any other request the page sends keeps a press's window open: it is still doing what the press began. Past
    // the press's limit only a write does.
    if (w && !(w.late && READ_METHODS.has(method))) w.last = Date.now();
    const what = READ_METHODS.has(method) ? null : { kind: kindOf(method, p.request?.url || ''), ...namesOf(p.request) };
    if (!r && !what) return this.letGo(p);
    // A write of the window keeps it open while it is looked at (hold). A later one opens none: the page's own
    // would then be taken for the press's again.
    const wait = w ? (x) => this.hold(w, x) : (x) => x, one = { p, of: w ? [w] : [], late: !w };
    if (who || !p.frameId) return this.sift(one, who, r, what, method, wait);
    this.asking.add(one);
    one.done = wait(this.whose(p.frameId)).then(() => (this.asking.delete(one) ? this.sift(one, this.senders.get(p.frameId) || null, r, what, method, wait) : undefined));
    return one.done;
  }
  // Now that it is known whose it is, or that it is not going to be.
  sift(one, who, r, what, method, wait) {
    const { p } = one;
    if (who?.ui) return this.letGo(p);
    if (r) return this.refuse(r, p, who);
    if (what.names.length) this.named.add(what.kind);
    if (!one.of.length) one.of = this.watching(who, what);
    if (!one.of.length) {
      if (what.kind) this.learn(who, what);
      return this.letGo(p);
    }
    // A press's write that the proxy would refuse is refused here, and the server is never asked
    // about it: no answer could send it, and an owner's Once would be spent on nothing.
    this.asking.add(one);
    one.done = wait(inTime(this.reaches(p.request?.url || '').catch(() => null), LOOKUP_MS, null))
      .then((no) => (no ? this.asking.delete(one) && this.refuse(no, p, who) : this.write(one, method, wait)));
    return one.done;
  }
  // THE PAGE'S OWN CONTACT, WHILE A PRESS LASTS. A page that keeps itself alive every second sent one in every
  // press's window: the press took all of its ten seconds, was asked about, and each beat was stopped. So a write
  // that is the same TO THE BYTE as one this very frame had sent by itself is no press's: it goes, and it does not
  // keep the window open.
  //   BY ITSELF: at least twice in this document before the ghost did anything on a page since it came (`handAt`), and
  // not while an earlier press is watched. So what a press of the ghost's caused, then or at any time later, is never
  // counted, and never passes for the next one. Only one already counted goes on being heard between presses.
  //   THE LAST OF THEM IN THE TEN SECONDS BEFORE THE PRESS. Measured: a beat of 1 s comes every 997 to 1003 ms, and
  // 3.0 s after the last on a page that was busy for 3; ten is the longest a press waits for a busy page. One that
  // beats slower meets the second a press lasts less than one time in ten, and is asked about then as it was.
  //   NEVER one that says money, deleting or a message to a person, or carries a password or a card (writeSays); nor
  // any while a press lasts that says so itself, or is in a form that asks for one (`asks`, besides). Nor a worker's
  // that is no page's own.
  //   WHAT A HOSTILE PAGE GAINS: nothing it did not have. Before the press nobody is asked about what it sends, so
  // it could send that same write then, to the same place, with the same cookies (docs/ghosts/browser.md §3).
  repeated(who, p, method, w) {
    const pg = who?.page, one = pg && bytesOf(p, method);
    if (!one) return false;
    const x = who.same.get(one.key);
    if (w) return !w.asks && x?.n > 1 && w.start - x.last <= PRESS_MAX_MS;
    if (!(x?.n > 1) && (this.mode !== 'headless' || this.handAt >= pg.at || this.watches.some((y) => this.stillWatched(y) && !y.left.has(pg.targetId)))) return false;
    if (!x && writeSays(method, one.url, one.body)) return false;
    who.same.delete(one.key);
    who.same.set(one.key, { n: (x?.n || 0) + 1, last: Date.now() });
    if (who.same.size > OWN_MOST) who.same.delete(who.same.keys().next().value);     // the one not heard for longest
    return false;
  }
  // Whether the form of what is pressed asks for a password or a card, or that could not be read.
  async besides(pg, t) {
    const x = await (t ? this.fn(t.sid, t.objectId, BESIDE_FN) : this.inFrame(pg.sessionId, this.sessions.get(pg.sessionId)?.frameId, BESIDE_FN)).catch(() => null);
    return !x || x.password || saysSecret(x.fields) || saysSecret(x.frames) || saysAct(x.frames);
  }
  // What is done with it, always in the session that holds it: the browser's.
  letGo(p) { return this.callOn(undefined, 'Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}); }
  refuse(r, p, who) {
    this.callOn(undefined, 'Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    const pg = who?.page, nav = p.resourceType === 'Document';
    this.refused.push({ seq: ++this.refusedSeq, why: r.why, where: r.where, nav, page: pg?.targetId || null,
      top: nav && !!pg && p.frameId === (this.sessions.get(pg.sessionId)?.frameId || pg.targetId) });
    if (this.refused.length > 200) this.refused.splice(0, this.refused.length - 100);
    this.note(r.text);
  }
  note(t) { if (!this.notes.includes(t)) this.notes.push(t); }
  // THE PRESS'S WRITES. Opened just before a press goes to the page, with the request the press was
  // asked as and how it was let through: by the owner's Once or a sign-in's grant, its writes go.
  pressStart(pg, req, by, asks = true) {
    const now = Date.now(), { action, key, origin, target, text } = req;
    this.press = { req, state: by === 'once' || by === 'signin' ? 'pass' : 'judge', start: now, last: now, pending: 0, judging: null, text: '', stopped: [], said: 0, lost: [], late: false, told: false, did: null, asks: asks || pressSays(req), page: pg, name: this.scrub(pressSaid(req)), input: new Set(), took: 0,
      taken: 0, ended: false, known: new Map([...this.pages.values()].map((x) => [x.targetId, x.own])), left: new Set(), same: JSON.stringify([action, key, origin, target, text]) };
    this.press.over = new Promise((r) => { this.press.end = r; });
    this.replaced(this.press);
    this.watches = [...this.watches.filter((w) => this.stillWatched(w) || this.unsaid(w)), this.press];
    return this.press;
  }
  // WATCHED: A PRESS'S WRITE THAT COMES AFTER ITS ANSWER. A page can wait before it sends ("sending in 3
  // seconds", work in a worker or in another site's frame, a next page whose server is slow), and the second of
  // quiet that ends the press's window has passed by then: each left with nobody asked. So for WATCH_MS from
  // when the page took it, a press is still watched, whatever the ghost does meanwhile, and a write that comes
  // has the verdict it would have had in the window: it goes where the press was let through whole, is stopped
  // where one of it was already held, and is asked about otherwise.
  //   BUT FOR WHAT THE PAGE WAS SENDING BEFORE THE PRESS, a keep-alive or its analytics: held, it could sign the
  // ghost out. Each page keeps what it has sent by itself since it was loaded (`own`, learn): the kind (kindOf),
  // and the operations named to it (namesOf). A press keeps the lists as they stood (`known`), for the page it may
  // lead to; and a page that is loaded again at the same address goes on with its own (arrived). What came of a
  // press is never on one, or the same button pressed again would send late with nobody asked; nor is what the
  // owner sent by hand. A name not on it is asked about, and so is a body that cannot be read, where names go.
  //   MORE THAN ONE PRESS CAN BE WATCHED, and nothing says which of them a write is of. So it goes only if every
  // one it may be of lets it (write), the newest asked first. Not one whose page has gone: a page that comes
  // while a newer press is being answered is that one's, and one the ghost opens is no press's (left).
  stillWatched(w, now = Date.now()) { return !w.ended && now < (w.taken || w.start) + WATCH_MS; }
  // `who`: the sender (whose). One that is not known has nothing of its own, so whatever it sends is asked about.
  watching(who, { kind, names, unread }) {
    const page = who?.page?.targetId ?? null;
    const has = (own) => !!own?.has(kind) && names.every((n) => own.get(kind).has(n)) && !(unread && this.named.has(kind));
    if (has(who?.page ? who.page.own : who?.own)) return [];
    return this.watches.filter((w) => this.stillWatched(w) && !w.left.has(page) && !has(w.known.get(page))).reverse();
  }
  learn(who, { kind, names }) {
    if (this.mode !== 'headless') return;
    const own = who?.page ? who.page.own : who?.own;
    if (!own) return;
    if (!own.has(kind) && own.size < OWN_MOST) own.set(kind, new Set());
    for (const n of names) if (own.has(kind) && own.get(kind).size < OWN_MOST) own.get(kind).add(n);
  }
  // Another document in a tab: what it sends by itself is not known yet, unless it is the same page again; and
  // which presses it may be of (above).
  arrived(pg, url) {
    const at = bareOf(url);
    if (!at || at !== pg.ownAt) pg.own = new Map();
    pg.ownAt = at;
    if (pg.opening || this.press?.page === pg) for (const w of this.watches) if (pg.opening || w !== this.press) w.left.add(pg.targetId);
  }
  // Watched no more. One with something stopped that the ghost was not told of is kept until it is.
  unwatch() { for (const w of this.watches) w.ended = true; this.watches = this.watches.filter((w) => this.unsaid(w)); }
  unsaid(w) { return w.said < w.stopped.length || w.lost.length > 0; }
  // What a press's window waits for: it stays open until `p` ends, and a second more. The one who waits here
  // stops at the press's limit (tooLate); the window goes on counting `p` all the same.
  hold(w, p) {
    w.pending++;
    const end = () => { w.pending--; w.last = Date.now(); };
    p.then(end, end);
    return Promise.race([p, w.over]);
  }
  // A PRESS IS NOT MADE UNTIL THE PAGE HAS TAKEN IT. A page busy with its own work leaves it waiting, so the
  // second of quiet passed with nothing done yet, and what the press then sent left with nobody asked. The
  // browser answers an input once the page's code for it has run (and a choice made in the page, once it is
  // made), however late, so the window is open until then and a second more. A page that goes takes the press
  // it had not taken with it (replaced), and no more of that press is sent: it would land on the new page.
  taking(w, c) {
    const one = { at: Date.now(), press: true }, end = () => { if (w.input.delete(one)) w.took = w.taken = Date.now(); };
    w.input.add(one);
    c.then(end, end);
    return Promise.race([c, w.next.then(() => { throw new Error('the page went somewhere else before it answered'); })]);
  }
  // ANOTHER PAGE IN THE PLACE OF THE ONE THAT WAS PRESSED ends every wait on the old one: `next` is that moment.
  // The old page's own answer may come before it, after it or never, and nothing may depend on which, since the
  // page that came is watched as the old one was, and can be as busy before it sends (listening).
  replaced(w) {
    if ([...w.input].some((x) => x.press)) w.taken = Date.now();
    if (w.input.size) { w.input.clear(); w.took = Date.now(); }
    w.arrive?.();
    w.next = new Promise((r) => { w.arrive = r; });
  }
  // Whether the page has left the press, or a question, with no answer for a second. A question that was only
  // just asked says nothing: one is on its way most of the time (listening). The press itself is always older
  // than that by the time this is asked, since none of it is sent in the last second (callOn, pressEnd).
  unanswered(w) { return [...w.input].some((x) => Date.now() - x.at >= PRESS_QUIET_MS); }
  // AND A PAGE THAT IS BUSY AFTER IT HAS NOT BEEN QUIET. One that takes the press at once and hands the work to
  // a timer sends nothing while it works, and its write came after the second. So it is asked something it can
  // always answer, over and over while the window is open, and the time it does not is not counted as quiet;
  // more than a second of it, and the page has a second more, past PRESS_MAX_MS too. A page that is not busy
  // answers at once, and its press takes no longer. Asked in the frame the press was in as well, and of a page
  // that comes in its place from the moment it does, for as long as the window is open: past the press's own
  // answer too, when that was that the page had not taken it (tooLate), though not for good.
  async listening(w, sid) {
    while (this.pressOn() === w && Date.now() - w.start < PRESS_LAST_MS) {
      const one = { at: Date.now() }, asked = LIMIT.run(null, () => this.b.cdp.send('Runtime.evaluate', { expression: '0' }, sid, null, Infinity)).catch(() => {});
      w.input.add(one);
      await Promise.race([asked, w.next]);
      const here = w.input.delete(one), busy = Date.now() - one.at;
      if (!this.sessions.has(sid)) return;
      if (!here) continue;                   // another page came: that one is asked, at once
      w.last += busy;
      if (busy >= PRESS_QUIET_MS) w.took = Date.now();
      await sleep(LISTEN_MS);
    }
  }
  // The open window, or null: a second of quiet ends it, and so does PRESS_MAX_MS, but never while the page
  // has not taken the press, nor in the second after, nor while a write of it is still being asked about.
  pressOn(now = Date.now()) {
    const w = this.press;
    return w && (w.pending > 0 || w.input.size > 0 || now - w.took < PRESS_QUIET_MS || (now - w.start < (w.late ? PRESS_LAST_MS : PRESS_MAX_MS) && now - w.last < PRESS_QUIET_MS)) ? w : null;
  }
  // THE PRESS'S LIMIT CAME WHILE A WRITE OF IT WAS STILL BEING ASKED ABOUT. That write is stopped and never
  // let through, whatever the answer says when it comes, and so is every later one of that press: its window
  // stays open past the press's own answer, until a second after the last write, and asks nobody. Not for
  // good: a page that writes by the clock would leave no press possible on it again, so PRESS_LAST_MS ends it
  // but for a write still being looked at. A press the owner has said yes to has nothing left to ask, and
  // its writes go; not one the page has not taken by then, or is still busy with, answered as not known.
  async tooLate(w, untaken = false) {
    if (w.state === 'pass' && !untaken) return;
    if (w.state === 'judge' || w.state === 'pass') w.state = 'late';
    w.late = true; w.end();
    await this.halted([...this.asking].filter((x) => x.of.includes(w)), w);
  }
  // Waited for before another press is made: inside that window its writes would be taken for the last one's,
  // or the last one's for its own. False when the time to read ran out first.
  async lastOver() {
    const l = LIMIT.getStore() || new Limit();
    while (this.pressOn()) { if (l.left() <= 0) return false; await sleep(50); }
    return true;
  }
  // The press waits its window out, so its answer can say what became of what it sent. Its last second is
  // for that: a write stopped at the limit is listed once the browser has answered the stop (halt), and a press
  // that did not wait for it said that nothing had happened.
  async pressEnd(w, l) {
    while (this.press === w && this.pressOn() === w && !w.late) {
      if (l.left() > PRESS_SAY_MS) { await sleep(50); continue; }
      await this.tooLate(w, this.unanswered(w));
      break;
    }
    // Also one that came after the window, as the page the press went to loaded: this answer says it.
    const asked = w.late ? [] : [...this.asking].filter((x) => x.of.includes(w)).map((x) => x.done);
    if (asked.length) await l.sooner(PRESS_SAY_MS).of(Promise.all(asked)).catch(() => this.tooLate(w));
    if (this.press === w && !w.late) this.press = null;
  }
  // THE PRESS ITSELF, once it may be made: `go` sends it, then what it led to is waited for (settle) and its
  // window waited out (pressEnd). A press the page did not take in the time it has, or whose page went as it
  // was sent, is not known to have done anything, and is not known not to have. One that failed on the way is
  // waited out the same before it says so: a part of it may have reached the page.
  async pressing(pg, before, req, by, sid, go) {
    const l = LIMIT.getStore(), w = this.pressStart(pg, req, by, before.asks);
    const end = w.start + PRESS_MAX_MS + PRESS_END_MS;
    l.by = w.start + PRESS_MAX_MS; l.press = w;
    let d = null, failed = null;
    try {
      try { await go(); } catch (e) {
        if (!(e instanceof Late) && this.still(pg)) failed = e;
        else d = { effect: 'unknown', why: this.still(pg) ? 'untaken' : 'gone', url: pg.url, opened: [] };
      } finally { l.press = null; }
      for (const s of new Set([pg.sessionId, sid || pg.sessionId])) this.listening(w, s).catch(() => {});
      l.by = end;       // taken at the last moment, it still has a second for its writes and one to say it
      d = this.didOf(d || await this.settle(pg, before), before, pg);
      l.more = null;
      // Only a page that was waited for on its way somewhere has more: past the end, any other has no time left.
      l.by = Math.max(end, d.effect === 'navigated' || d.why === 'going' ? Date.now() + PRESS_END_MS : 0);
      await this.pressEnd(w, l);
      // THE PAGE WAS READ ABOUT A SECOND AFTER THE PRESS, and its window can stay open for longer: one that went
      // somewhere in between, or is on its way there, was said to be a page on which nothing had changed.
      if (d.effect !== 'refused' && d.why !== 'untaken' && d.why !== 'gone') {
        const { why, ...rest } = d;
        if (pg.navSeq !== before.navSeq) d = { ...rest, effect: 'navigated', url: pg.url };
        else if (d.effect === 'none' && this.begun(pg, before.busy, true)) d = { ...d, effect: 'unknown', why: 'going' };
      }
      // Read before it got busy, or not at all: what it is doing now is what the press did.
      if (w.late && this.unanswered(w) && !d.why) d = { ...d, effect: 'unknown', why: 'busy' };
      // Failed because the page went as it was pressed: that is what the press did.
      if (failed && d.effect !== 'navigated' && !cutOff(w)) throw failed;
    } finally { if (this.press === w && !w.late) this.press = null; }
    return { d, w };
  }
  // The owner told what a press did. It is sent whatever the time; the press waits for it only while it has some.
  async tell(req, d, w) {
    w.did = { effect: d.effect, url: d.url, ...(d.why ? { why: d.why } : {}), ...(d.refused ? { refused: d.refused } : {}) };
    const l = LIMIT.getStore(), p = this.report(req, { ...w.did, ...(w.stopped.length ? { stopped: w.stopped, stop: w.state } : {}), ...(w.lost.length ? { lost: w.lost.slice(0, 20) } : {}) });
    await (l ? l.of(p).catch(() => {}) : p);
  }
  // A write that is one press's, or may be one of several's (WATCHED). The first of a press asks; every one of
  // that press has the same answer, but for a yes that was for that write alone (judge). It goes if each press it may be of lets it, and a press the owner has said
  // yes to speaks for the same press made before it, whose write they had been asked about.
  async write(one, method, wait) {
    const { p } = one, yes = new Set();
    let w = null;
    for (const x of one.of) {
      if (!this.asking.has(one)) return;       // the browser went before this one was asked about, and it with it
      if (yes.has(x.same)) continue;
      const goes = x.state === 'judge' ? await wait(this.judge(x, p, method)) : x.state === 'pass';
      if (!goes) { w = x; break; }
      yes.add(x.same);
    }
    // Not on the list any more: stopped meanwhile (halted), or gone with the browser.
    if (!w) return this.asking.delete(one) ? this.letGo(p) : undefined;
    return this.halt(one, w);
  }
  // A WRITE THAT MAY NOT GO IS STOPPED, once, and listed by what the browser says of it. Not said to be stopped
  // where the browser could not stop it (block), or has not confirmed it in a second: whether that one left is not
  // known, and the owner's Once would send it a second time (lateWords).
  halt(one, w) {
    return (one.halted ||= (async () => {
      const { p } = one;
      // Not there when the browser went by itself meanwhile (reset): it went with it. Asked outside the press's
      // limit, which would end the wait with an answer nobody gave.
      const left = this.asking.has(one) && await inTime(LIMIT.run(null, () => this.block(p)), PRESS_SAY_MS, true);
      this.asking.delete(one);
      if (!w) return;
      const what = { method: String(p.request?.method || 'GET').toUpperCase(), where: this.scrub(bareOf(p.request?.url || '')) };
      if (left) w.lost.push(what); else if (w.stopped.length - w.said < 20) w.stopped.push(what);
      if (!this.watches.includes(w)) this.watches.push(w);      // said with the next answer, however late (lateWords)
      // The owner was told what the press did without this one.
      if (w.did && (left ? w.lost : w.stopped).length <= 5) this.report(w.req, { ...w.did, ...(left ? { lost: [what] } : { stopped: [what], stop: w.state }) });
    })());
  }
  // Those still being asked about, stopped now with no answer to wait for. Whatever is on its way to one finds it
  // gone from the list, and does nothing.
  halted(list, w) {
    return Promise.all(list.map((x) => {
      const of = w || x.of[0], done = this.halt(x, of);
      this.asking.delete(x);
      if (of?.state === 'judge') of.state = 'late';
      return done;
    }));
  }
  // Whether this write goes. One is asked about at a time, and those that come meanwhile wait for its answer: a no
  // is the press's, and so is a yes, unless it was for that write alone (`each`) and not the owner's Once or a
  // sign-in's grant. Then the press stays as it was, and the next one is asked about too.
  async judge(w, p, method) {
    while (w.state === 'judge' && w.judging) await w.judging;
    if (w.state !== 'judge') return w.state === 'pass';
    let goes = false;
    w.judging = this.ask({ ...w.req, sent: { method, url: bareOf(p.request?.url || ''), type: String(p.resourceType || '').slice(0, 20), ...moneyIn(p.request) } })
      .then((no) => {
        if (w.state !== 'judge') return;
        goes = no.ok;
        if (!no.ok) { w.state = no.verdict === 'hold' ? 'held' : 'refused'; w.text = no.text; }
        else if (!no.each || no.by === 'once' || no.by === 'signin') w.state = 'pass';
      }).finally(() => { w.judging = null; });
    await w.judging;
    return goes;
  }
  // A page load (a form's POST) is answered 204, which cancels it: the page stays as it was, its
  // form still filled, so the owner's Once has something to press again. Failed, it would commit
  // an error page in its place, and that entry keeps the form's body in the profile's session
  // file, where a code filled into it was found. A script's write is failed, as the page should
  // see: a 204 would tell it the write went through.
  //   True when it may have left all the same. One the browser says it has no longer went with its page, which
  // is not a way out: held here, only our own word or this session's end lets one go (measured). Any other no
  // says that it was not held.
  block(p) {
    const how = p.resourceType === 'Document' ? ['Fetch.fulfillRequest', { responseCode: 204, responseHeaders: [] }] : ['Fetch.failRequest', { errorReason: 'BlockedByClient' }];
    return this.callOn(undefined, how[0], { requestId: p.requestId, ...how[1] }).then(() => false, (e) => /"code":/.test(e.message) && !/Invalid InterceptionId/i.test(e.message));
  }
  // What a press says when what it sent was stopped: the press happened, the write did not leave. One that may have
  // left is said beside it (lateWords), in the same answer.
  stoppedWords(did, w) {
    if (!w.stopped.length) return `${did}.`;
    const what = sentWords(w.stopped.slice(w.said));
    w.said = w.stopped.length;
    if (w.state === 'late') return `${did}, and the page then sent ${what}: whether it may be sent was not answered in the time a press has, so it was stopped before it left. Say so in one line, and do not press it again before the owner has answered.`;
    return w.state === 'held' ? `${did}, and the page then sent ${what}: it was stopped before it left. ${w.text}`
      : `${did}, and the page then sent ${what}: it was refused, and nothing left. ${w.text}`;
  }
  // What was stopped of a press after its answer, with the answer to whatever the ghost calls next, and which
  // press it was of. One being asked about just now is waited for, a second at most.
  async lateAsked() {
    const asked = [...this.asking].filter((x) => x.late).map((x) => x.done);
    if (asked.length) await inTime(Promise.all(asked), PRESS_SAY_MS);
  }
  lateWords() {
    const out = [];
    for (const w of this.watches) {
      if (w.said < w.stopped.length) {
        const what = sentWords(w.stopped.slice(w.said));
        w.said = w.stopped.length;
        out.push(`${w.told ? 'After its answer, your' : 'Your'} ${w.name} ${w.told ? 'still ' : ''}sent ${what}: ${w.state === 'refused' ? 'it was refused, and nothing left.' : 'it was stopped before it left.'}${w.text ? ` ${w.text}` : ''}`);
      }
      if (w.lost.length) out.push(`Your ${w.name} sent ${sentWords(w.lost.splice(0))}, and whether it left is not known: the browser did not confirm that it was stopped, so it may have reached the site. Tell the owner so in one line, and do not press it again before they have answered.`);
      w.told = true;
    }
    return out.join(' ');
  }
  event(m, p, sid) {
    if (this.b?.visible && SEEN_AT.has(m)) this.see();
    if (m === 'Target.targetCreated' && p.targetInfo?.type === 'page') return this.found(p.targetInfo);
    if (m === 'Target.targetInfoChanged' && p.targetInfo?.type === 'page') {
      const pg = this.pages.get(p.targetInfo.targetId);
      if (pg) { pg.title = p.targetInfo.title; if (p.targetInfo.url) pg.url = p.targetInfo.url; }
      return;
    }
    if (m === 'Target.targetDestroyed') {
      if (this.pages.has(p.targetId)) {
        const pg = this.pages.get(p.targetId);
        this.pages.delete(p.targetId); this.order = this.order.filter(x => x !== p.targetId);
        if (pg.sessionId) this.sessions.delete(pg.sessionId);
        if (this.current === p.targetId) { this.current = this.order[0] || null; this.refs.clear(); }
      }
      return;
    }
    // THE PROCESS THAT SHOWED A PAGE ENDED, for want of memory as a rule. Its tab stays, with its address and
    // nothing in it, and "the page shows nothing to read" had the ghost take it for an empty page.
    if (m === 'Target.targetCrashed') { const pg = this.pages.get(p.targetId); if (pg) pg.ended = { memory: memoryEnded() }; return; }
    if (m === 'Fetch.requestPaused') return this.paused(p);
    if (m === 'Target.attachedToTarget') return this.attached(p, sid);
    if (m === 'Browser.downloadWillBegin') return this.note(`that page started a download${p.suggestedFilename ? ` (${q(clip(p.suggestedFilename, 80))})` : ''}, and a ghost's browser never saves one: nothing was saved.`);
    if (m === 'Page.fileChooserOpened') {
      // Not chosen, and the page told so, as when a person closes the box.
      if (p.backendNodeId) this.callOn(sid, 'DOM.resolveNode', { backendNodeId: p.backendNodeId }).then(({ object }) => this.callOn(sid, 'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.dispatchEvent(new Event("cancel", { bubbles: true })); }' })).catch(() => {});
      return this.note('that opened a file chooser, and a ghost\'s browser never gives a page a file: it was closed with nothing chosen.');
    }
    if (m === 'Target.detachedFromTarget') {
      this.armed.delete(p.sessionId);
      const worker = this.workers.get(p.sessionId);
      this.workers.delete(p.sessionId);
      if (worker && ![...this.workers.values()].includes(worker)) this.leaves(worker);
      const gone = this.sessions.get(p.sessionId);
      this.sessions.delete(p.sessionId);
      const pg = gone && this.pages.get(gone.page);
      if (pg) for (const k of [...pg.busy.keys()]) if (k.startsWith(`${p.sessionId}:`)) pg.busy.delete(k);
      return;
    }
    const s = sid && this.sessions.get(sid);
    if (!s) return;
    // A frame that navigated has a new document, and the world made in the old one is gone with it.
    if (m === 'Page.frameNavigated' && p.frame) this.worlds.delete(`${sid}:${p.frame.id}`);
    if (m === 'Page.frameDetached') this.worlds.delete(`${sid}:${p.frameId}`);
    // A frame that moves to a process of its own is detached here too ('swap'), and is still inside it.
    if (m === 'Page.frameAttached') this.inside.set(p.frameId, p.parentFrameId);
    if (m === 'Page.frameDetached' && p.reason !== 'swap') { this.inside.delete(p.frameId); this.leaves(p.frameId); }
    const pg = this.pages.get(s.page);
    if (!pg) return;
    if (m === 'Page.frameAttached') this.knows(p.frameId, pg);
    if (m === 'Page.frameNavigated') this.knows(p.frame?.id, pg);
    // Every frame of the page that is loading, in whichever process: a press that sent a form in a
    // frame has its effect there, and is waited out like one in the page.
    // Each load has a number of its own, so one that was going on before a press is not taken for the
    // press's (begun): the browser says a frame started again when it goes somewhere mid-load.
    if (m === 'Page.frameStartedLoading') pg.busy.set(`${sid}:${p.frameId}`, ++pg.loads);
    if (m === 'Page.frameStoppedLoading' || m === 'Page.frameDetached') pg.busy.delete(`${sid}:${p.frameId}`);
    if (m === 'Page.frameNavigated' && (p.frame?.parentId || pg.sessionId !== sid)) pg.subNav++;
    if (pg.sessionId !== sid) return;
    if (m === 'Page.frameNavigated' && !p.frame?.parentId) {
      pg.navSeq++; pg.here = true; pg.url = p.frame.url;
      // A page brought back as it was can still be doing what a press on it began: nothing of it is counted (repeated).
      pg.at = p.type === 'BackForwardCacheRestore' ? 0 : Date.now();
      this.arrived(pg, p.frame.url);
      if (this.press?.page === pg) this.replaced(this.press);
      return;
    }
    if (m === 'Page.navigatedWithinDocument' && p.frameId === s.frameId) { pg.navSeq++; pg.url = p.url; pg.ownAt = bareOf(p.url); return; }
    // The page asking to go somewhere in this tab: sent in the same breath as the page's own code asks
    // (a form.submit(), a location= ), before anything has started loading. settle() reads it.
    if (m === 'Page.frameRequestedNavigation' && p.frameId === s.frameId && p.disposition === 'currentTab') { pg.asked++; return; }
    if (m === 'Page.frameStartedLoading' && p.frameId === s.frameId) { pg.loading = true; pg.here = false; return; }
    if (m === 'Page.frameStoppedLoading' && p.frameId === s.frameId) { pg.loading = false; return; }
    if (m === 'Page.loadEventFired') { pg.loadSeq++; return; }
    if (m === 'Page.screencastFrame') {
      this.callOn(sid, 'Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
      if (this.sink && pg.targetId === this.current) this.sink({ frame: p.data, w: p.metadata?.deviceWidth, h: p.metadata?.deviceHeight });
      return;
    }
    if (m === 'Page.javascriptDialogOpening') {
      // A dialog stops the page until it is answered. Cancel is the answer that does nothing (a
      // confirm() before a delete is not a yes), except leaving a page, which is what was asked.
      const leave = p.type === 'beforeunload';
      this.callOn(sid, 'Page.handleJavaScriptDialog', { accept: leave }).catch(() => {});
      this.notes.push(`The page showed a ${p.type} box${p.message ? ` saying ${q(clip(p.message, 160))}` : ''}; it was ${leave ? 'let leave' : 'dismissed'}.`);
    }
  }
  // Whether the page, and the frame of it something was read in, are still there. NO ANSWER IS NOT A YES: a
  // call to a session that has gone fails, and much that is read before a press takes a failure as nothing
  // there (the button Enter presses, a sign-in's claim, the page's own question). So a press asks this
  // before the guard is asked, and again before anything is sent to the page.
  still(pg, sid = pg.sessionId) { return this.pages.get(pg.targetId) === pg && this.sessions.has(pg.sessionId) && this.sessions.has(sid); }
  // Every frame of the current page: { sid, frameId, url, origin, parentFrame }. A frame of another
  // site is listed by its own session.
  async frames(pg = this.page()) {
    const out = [];
    const sids = [...this.sessions.entries()].filter(([, s]) => s.page === pg.targetId).map(([sid]) => sid);
    const own = new Set(sids.map(sid => this.sessions.get(sid).frameId));
    // Asked all at once: one after another, thirty frames on a slow machine took seconds of every press.
    const trees = await Promise.all(sids.map(sid => this.callOn(sid, 'Page.getFrameTree').then(r => r.frameTree, () => null)));
    for (const [i, sid] of sids.entries()) {
      const ft = trees[i];
      if (!ft) continue;
      const walk = (n, parentFrame) => {
        const f = n.frame;
        if (f.id !== this.sessions.get(sid)?.frameId && own.has(f.id)) return;
        out.push({ sid, frameId: f.id, url: f.url, origin: f.securityOrigin || originOf(f.url), parentFrame, top: sid === pg.sessionId && parentFrame === null });
        for (const c of n.childFrames || []) walk(c, f.id);
      };
      walk(ft, null);
    }
    return out;
  }
  // The isolated world of a frame, made once and kept until the frame's document goes (a call into
  // it then fails, and it is made again once).
  async world(sid, frameId, fresh = false) {
    const k = `${sid}:${frameId}`;
    if (!fresh && this.worlds.has(k)) return this.worlds.get(k);
    const { executionContextId } = await this.callOn(sid, 'Page.createIsolatedWorld', { frameId, worldName: 'ghostfleet', grantUniveralAccess: false });
    this.worlds.set(k, executionContextId);
    return executionContextId;
  }
  async inWorld(sid, frameId, f) {
    try { return await f(await this.world(sid, frameId)); }
    catch (e) { if (!/context|does not belong/i.test(String(e.message))) throw e; return f(await this.world(sid, frameId, true)); }
  }
  async fn(sid, objectId, src, args = []) {
    const r = await this.callOn(sid, 'Runtime.callFunctionOn', { objectId, functionDeclaration: src, arguments: args.map(a => (a && a.objectId ? a : { value: a })), returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(clip(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'the page threw', 160));
    return r.result?.value;
  }
  async inFrame(sid, frameId, src, args = []) {
    const r = await this.inWorld(sid, frameId, (ctx) => this.callOn(sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: src,
      arguments: args.map(a => (a && a.objectId ? a : { value: a })), returnByValue: true, awaitPromise: true }));
    if (r.exceptionDetails) throw new Error(clip(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'the page threw', 160));
    return r.result?.value;
  }
  async resolve(sid, frameId, node) {
    const { object } = await this.inWorld(sid, frameId, (ctx) => this.callOn(sid, 'DOM.resolveNode', { backendNodeId: node, executionContextId: ctx }));
    return object.objectId;
  }

  // ── what is at a ref, fresh ──
  async read(ref) {
    const r = this.refs.get(String(ref || ''));
    if (!r || r.page !== this.current || !this.sessions.has(r.sid)) return null;
    let objectId, info;
    try {
      objectId = await this.resolve(r.sid, r.frameId, r.node);
      info = await this.fn(r.sid, objectId, READ_FN);
    } catch { return null; }
    if (!info || !info.connected) return null;
    let role = r.role, name = r.name;
    try {
      const { nodes } = await this.callOn(r.sid, 'Accessibility.getPartialAXTree', { backendNodeId: r.node, fetchRelatives: false });
      const n = nodes.find(x => x.backendDOMNodeId === r.node) || nodes[0];
      if (n) { role = n.role?.value || role; name = n.name?.value ?? name; }
    } catch {}
    // A line of text the page made something to press, with no role or name of its own (tree): it is what it says.
    if (r.text) { role = 'text'; if (!name) { try { name = String(await this.fn(r.sid, objectId, "function () { return this.innerText || ''; }")).replace(/\s+/g, ' ').trim(); } catch {} } }
    // Not in the page any more, or not read: the guard is asked with the site a thing is on, and is never
    // asked with none because a call for it went unanswered.
    const frame = (await this.frames()).find(f => f.sid === r.sid && f.frameId === r.frameId);
    if (!frame) return null;
    const origin = frame.origin;
    // A field that holds a filled value, wherever the page put it, is a secret field from here on:
    // read before every press and every key, so a key that would change its value finds it covered
    // already, and it stays covered after (holds is asked of the value, the cover is kept by node).
    const key = `${r.sid}:${r.node}`;
    if (info.editable && this.values.size && !this.secrets.has(key)) {
      let v = '';
      try { v = await this.fn(r.sid, objectId, VALUE_FN); } catch {}
      if (this.holds(v)) this.secrets.set(key, { sid: r.sid, node: r.node, frameId: r.frameId });
    }
    const secret = this.secrets.has(key);
    const whole = wholeName(name);
    const target = { role, name: clip(name, 200), ...(whole ? { whole } : {}), tag: info.tag, type: info.type, ...(info.href ? { href: info.href } : {}),
      submits: !!info.submits, ...(info.form ? { form: info.form } : {}), password: !!info.password,
      otp: !!info.otp || this.codeFields.has(`${r.sid}:${r.node}`), secret, editable: !!info.editable };
    const field = { label: `${name} ${info.called?.hint || ''}`, attrs: info.called?.attrs || [], autocomplete: info.called?.autocomplete || '' };
    return { ...r, objectId, origin, target, editable: info.editable, disabled: info.disabled, field, path: pathOf(frame.url) };
  }
  // Where a frame's own page starts in its session's coordinates, and the element that holds it there.
  // A frame of the same site shares its session with the page around it: the boxes the browser gives
  // are the session's, and elementFromPoint takes the frame's own. Taken as one, they had every
  // control of such a frame refused as covered by something, with nothing on it.
  async frameAt(sid, frameId) {
    if (frameId === this.sessions.get(sid)?.frameId) return { x: 0, y: 0, node: null };
    await this.callOn(sid, 'DOM.getDocument', { depth: 0 });
    const { backendNodeId } = await this.callOn(sid, 'DOM.getFrameOwner', { frameId });
    const { model } = await this.callOn(sid, 'DOM.getBoxModel', { backendNodeId });
    return { x: model.content[0], y: model.content[1], node: backendNodeId };
  }
  // The point a click goes to, in the page's own coordinates: the centre of the element's content
  // box, moved by each frame of another site it is inside. And whether the element is what is at that
  // point, in its frame and in every frame around it. For a radio or a checkbox that is not, a point
  // of its own label (LABEL_FN), `label` in the answer, held to the same in every frame around it.
  async point(t) {
    await this.callOn(t.sid, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: t.node }).catch(() => {});
    let { quads } = await this.callOn(t.sid, 'DOM.getContentQuads', { backendNodeId: t.node });
    let x = 0, y = 0, label = false, why = 'it takes no room on the page (it is hidden), so there is nothing to click';
    let f = await this.frameAt(t.sid, t.frameId);
    // A second time in the middle of the window: brought into view at its edge, a thing far down a page is
    // under whatever the page keeps there, a bar at the foot of every form that has one.
    for (let middle = false; quads && quads.length; middle = true) {
      const qd = quads[0];
      x = (qd[0] + qd[2] + qd[4] + qd[6]) / 4; y = (qd[1] + qd[3] + qd[5] + qd[7]) / 4;
      why = await this.fn(t.sid, t.objectId, HIT_FN, [x - f.x, y - f.y]) ? '' : 'something else is on top of it at that point, so a click would land on that instead';
      if (!why || middle) break;
      await this.fn(t.sid, t.objectId, "function () { this.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); }").catch(() => {});
      ({ quads } = await this.callOn(t.sid, 'DOM.getContentQuads', { backendNodeId: t.node }));
      f = await this.frameAt(t.sid, t.frameId);
    }
    if (why && t.target.tag === 'input' && ['radio', 'checkbox'].includes(t.target.type)) {
      const at = await this.fn(t.sid, t.objectId, LABEL_FN, [quads && quads.length ? [x - f.x, y - f.y] : null]);
      // Asked again: bringing the label into view can have moved the frame.
      if (at) { f = await this.frameAt(t.sid, t.frameId); x = at[0] + f.x; y = at[1] + f.y; label = true; why = ''; }
    }
    if (why) return { why };
    for (let sid = t.sid, frameId = t.frameId, node = f.node; ;) {
      const s = this.sessions.get(sid);
      let around;
      if (node) around = (await this.frames()).find(z => z.sid === sid && z.frameId === frameId)?.parentFrame || s.frameId;
      else if (s && s.parent) {
        sid = s.parent;
        await this.callOn(sid, 'DOM.getDocument', { depth: 0 });
        node = (await this.callOn(sid, 'DOM.getFrameOwner', { frameId })).backendNodeId;
        const { model } = await this.callOn(sid, 'DOM.getBoxModel', { backendNodeId: node });
        x += model.content[0]; y += model.content[1];
        around = this.inside.get(frameId) || this.sessions.get(sid).frameId;
      } else return { x, y, label };
      const at = await this.frameAt(sid, around);
      if (!(await this.fn(sid, await this.resolve(sid, around, node), HIT_FN, [x - at.x, y - at.y]))) return { why: 'something else is on top of the frame it is in, so a click would land on that instead' };
      frameId = around; node = at.node;
    }
  }
  // What the main frame shows now, to tell a press that changed something from one that did not.
  async signature(pg) {
    return (await Promise.all((await this.frames(pg)).map(f => this.inFrame(f.sid, f.frameId, SIGNATURE_FN).then(x => `|${x}`, () => '')))).join('');
  }
  async pageTargets() { try { return (await this.callOn(undefined, 'Target.getTargets')).targetInfos.filter(t => t.type === 'page').map(t => t.targetId); } catch { return []; } }
  // Time as the page counts it: a timer of its own, set in the isolated world of its main frame, so the
  // page cannot see it or change it. Waited for at most LOAD_MS, for a page whose thread never yields.
  // A call cut short by the page leaving is over; one that found its world stale is made again once;
  // and a page whose time cannot be read at all is given the same time on this process's clock, so a
  // window is never shorter than it was.
  async pageTime(pg, ms) {
    const sid = pg.sessionId, frameId = this.sessions.get(sid)?.frameId, nav = pg.navSeq;
    const wait = async (fresh) => this.callOn(sid, 'Runtime.callFunctionOn', { executionContextId: await this.world(sid, frameId, fresh),
      functionDeclaration: 'function (ms) { return new Promise((r) => setTimeout(r, ms)); }', arguments: [{ value: ms }], awaitPromise: true, returnByValue: true });
    const capped = async (fresh) => {
      let cap;
      try { await Promise.race([wait(fresh), new Promise((r) => { cap = setTimeout(r, LOAD_MS); cap.unref?.(); })]); } finally { clearTimeout(cap); }
    };
    if (frameId) {
      try { await capped(false); return; }
      catch (e) {
        if (pg.navSeq !== nav || e instanceof Late) return;
        if (/context|does not belong/i.test(String(e.message))) { try { await capped(true); return; } catch {} }
      }
    }
    if (pg.navSeq === nav) await sleep(ms);
  }
  // THE FIRST WINDOW OF A PRESS, ARMED BEFORE THE PRESS IS SENT (settle says why). A timer of the
  // page's own, due `ms` from now on its clock, and known to be set when this returns: a page handles
  // one session's calls in the order they are sent, so once the empty call sent after it is answered,
  // the timer is there, and the press's handler can only run after it. What the page is doing when
  // the timer's answer comes is taken the moment that answer is read off the wire (callOn's `heard`):
  // whether anything of it is loading, and where it is. A .then() would take it too late: an answer
  // read in one go with the events after it runs only once those events have been handled, so a frame
  // that started loading after the window would be counted inside it, which is the very race this
  // is here to end. The .then() stays as the fallback for a wire that cannot say when it heard.
  // Ended by LOAD_MS at the latest, for a page whose thread never yields; and a timer that could not
  // be set, or whose page went before it ran, is the same moment on this process's clock.
  async pageWindow(pg, ms, was) {
    const w = { heard: false, busy: false, loads: Infinity, navSeq: pg.navSeq, subNav: pg.subNav };
    const hear = () => { if (w.heard) return; w.heard = true; w.busy = this.begun(pg, was); w.loads = pg.loads; w.navSeq = pg.navSeq; w.subNav = pg.subNav; };
    const t0 = Date.now(), sid = pg.sessionId, frameId = this.sessions.get(sid)?.frameId;
    const at = (n) => { const t = setTimeout(hear, Math.max(0, n)); t.unref?.(); };
    at(LOAD_MS);
    const arm = async (fresh) => {
      const ctx = await this.world(sid, frameId, fresh);
      const tick = this.callOn(sid, 'Runtime.callFunctionOn', { executionContextId: ctx,
        functionDeclaration: 'function (ms) { return new Promise((r) => setTimeout(r, ms)); }', arguments: [{ value: ms }], awaitPromise: true, returnByValue: true }, hear);
      tick.catch(() => {});
      await this.callOn(sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: 'function () {}', returnByValue: true });
      return { tick };   // in a box: an async function returning the promise itself would wait it out
    };
    let tick = null;
    if (frameId) {
      try { ({ tick } = await arm(false)); }
      catch (e) { if (/context|does not belong/i.test(String(e.message))) { try { ({ tick } = await arm(true)); } catch {} } }
    }
    if (tick) tick.then(hear, () => at(t0 + ms - Date.now()));
    else at(t0 + ms - Date.now());
    return w;
  }
  // Whether anything of the page is loading that was not when a press was made (`was`, before()'s copy
  // of pg.busy): in any frame of it, or in the page itself (`own`).
  //   A LOAD THAT WAS GOING ON ALREADY IS NOT THE PRESS'S. All of them were waited out, and a page
  // with thirty frames has one that never answers (an ad's, a tracker's): its load never ends, so
  // every press on that page took the whole LOAD_MS, 30 s for each radio and each key of a form.
  //   NOR IS ONE A FRAME BEGINS AFTER THE PRESS'S FIRST WINDOW (`upto`, the last load begun by then): a
  // page that keeps swapping its ads is always loading one, and that press took the 30 s too. What a
  // press put in a frame is still waited out whole, since a frame is loading while what is in it is.
  begun(pg, was, own = false, upto = Infinity) {
    const page = `${pg.sessionId}:${this.sessions.get(pg.sessionId)?.frameId}`;
    for (const [k, n] of pg.busy) if (was.get(k) !== n && (k === page || (!own && n <= upto))) return true;
    return false;
  }
  // After a press: whether it went to another page, changed this one, or did nothing readable.
  // Within the press's limit, which is later while the page itself is on its way somewhere.
  async settle(pg, before) {
    // Its own reads end a second sooner, kept for what is read of the thing that was pressed; its waiting
    // ends a second before those.
    const l = LIMIT.getStore(), part = l.sooner(PRESS_SAY_MS), soon = (f) => LIMIT.run(part, f);
    const moved = () => pg.navSeq !== before.navSeq || pg.subNav !== before.subNav;
    const busy = () => this.begun(pg, before.busy, false, before.window.loads), loading = () => this.begun(pg, before.busy, true);
    // A press that starts loading something does so within a moment; then that is waited out, in the
    // page and in each of its frames. A navigation inside the document (a history change) loads
    // nothing, and is not waited for.
    //   THE MOMENTS ARE THE PAGE'S OWN TIME, NOT THIS PROCESS'S. The windows were this process's clock:
    // 600 ms for a load to start, 150 more, and the page read. A page that sends a form 680 ms after
    // the press, by a timer of its own, was answered "none" on a loaded macOS runner, its own address
    // with it, and the new page arrived after the answer had gone: the page's timer ran late on this
    // clock, and this process's reads did not wait for it. A timer of the page's own cannot be
    // outrun that way: the page runs its timers in the order they are due.
    //   AND EACH WINDOW IS COUNTED FROM THE SIDE OF THE PRESS THAT KEEPS IT WHAT IT SAYS. Both were
    // set after the press, so each ran from whenever this process got there. For the second that is
    // the safe side. For the first it was not: an ad frame the page reloads by a timer of its own
    // 700 ms after the press started loading inside a "600 ms" window that was set more than 100 ms
    // after the press on a loaded macOS runner, was waited out (its answer held 4 s), and the press
    // that changed nothing was answered "changed". Put 1 s between the press and this line and it
    // happens every time. So:
    //   - The first window is anything starting to load, in the page or any of its frames, which is
    // then waited out as the press's. It is armed before the press is sent (before() → pageWindow),
    // so it ends 600 ms after a moment that comes before the press's handler runs, and what is loading
    // is taken in the page's own order, when the window's answer is read: a frame whose timer the
    // handler set for 700 ms starts loading after it, however late this process gets to look. It ends
    // at most 600 ms after the handler (less the press's own three calls, a few ms on a quiet
    // machine), where it ended at least 600 ms after it, and later the more this process lagged.
    //   - The second window is the page itself going somewhere (a form it sends, a location= it sets),
    // and nothing else: a frame that starts loading in it is not waited for. It is set here, after
    // the press, so it is due 750 ms after the press's handler ran at the least, and a timer of the
    // page's set by that handler for 750 ms or less runs before it. That is where it was (600, then
    // 150 more, set after the press); it is no longer shortened by a first window that ended early.
    // A page's code that asks to go somewhere is heard in the same breath it asks
    // (Page.frameRequestedNavigation, measured before the next line of the page's code), while its
    // load starts in a task of its own queued behind it (measured before a 0 ms timer set after the
    // ask): so one more turn of the page's loop, and that load has started, or it never will (a link
    // to a mail app asks and loads nothing).
    //   The two pull apart, and what tells them apart is whose load it is: the page's own (pg.asked,
    // pg.loading, its navSeq), or a frame's. A frame's late load cannot hold the answer, and the
    // page's late navigation cannot be missed, whichever side of the press this process lags on.
    const w = before.window, t0 = Date.now();
    const went = () => pg.navSeq !== before.navSeq || pg.url !== before.url;
    const going = () => loading() || went();
    l.more = () => (going() ? Math.min(t0 + LOAD_MS + 2 * PRESS_SAY_MS, l.last - PRESS_END_MS) : 0);
    const tail = soon(() => this.pageTime(pg, 750));
    while (!w.heard && !moved() && !busy() && part.left() > PRESS_SAY_MS) await sleep(50);
    const t1 = Date.now(), on = () => part.left() > PRESS_SAY_MS && Date.now() - t1 < LOAD_MS;
    // Heard first: what was loading when the window ended, as the page ordered it. Moved or loading
    // first: that, as before.
    if (!w.heard || w.busy) while (busy() && on()) await sleep(50);
    if (pg.navSeq === before.navSeq) await tail;
    if (pg.navSeq === before.navSeq && !loading() && pg.asked !== before.asked) await soon(() => this.pageTime(pg, 0));
    const opened = (await this.pageTargets()).filter(id => !before.pages.includes(id));
    // A page can start going somewhere after that moment: a form that answers in its own time sends
    // itself after the window above, and its new document arrives while the targets or the signature
    // are being read. Reading the address once, before them, answered "changed" on the page it was
    // leaving. So until this returns, a navigation of the page itself that has begun (its main frame
    // loading) or has landed is where the press went: it is waited out as the first one is, within
    // the same LOAD_MS, and its address is the answer. A frame of the page that starts loading now
    // does not begin that wait, so a press beside an ad that reloads is no slower; and a load that
    // ends with no new document (a 204) is read as the page it left.
    let sig, whole;
    for (;;) {
      if (going()) {
        while (busy() && on()) await sleep(50);
        if (went()) return { effect: 'navigated', url: pg.url, opened };
      }
      const n = part.cuts;
      sig = await soon(() => this.signature(pg));
      whole = part.cuts === n;
      if (!going() || !on()) break;
    }
    // Nothing was read of a page that has gone, which is not a page that did not change.
    if (!this.still(pg)) return { effect: 'unknown', why: 'gone', url: pg.url, opened };
    if (loading()) return { effect: 'unknown', why: 'going', url: pg.url, opened };
    if (!whole || !before.whole) return { effect: 'unknown', why: 'unread', url: pg.url, opened };
    if (sig && sig !== before.sig) return { effect: 'changed', url: pg.url, opened };
    return busy() ? { effect: 'unknown', why: 'loading', url: pg.url, opened } : { effect: 'none', url: pg.url, opened };
  }
  // What the page is before a press, and the press's first window (settle), armed last of all so
  // that it starts as close to the press as it can.
  async before(pg, t = null) {
    // What the page shows is only for saying what changed: a page too slow to be read whole is pressed all
    // the same, with a second kept for the rest, and what changed is then not known.
    const l = LIMIT.getStore(), part = l ? l.sooner(PRESS_SAY_MS) : null, look = (f) => (part ? LIMIT.run(part, f) : f());
    const b = { url: pg.url, navSeq: pg.navSeq, subNav: pg.subNav, asked: pg.asked, sig: await look(() => this.signature(pg)), whole: !part?.cuts, asks: await look(() => this.besides(pg, t)), pages: await this.pageTargets(), refused: this.refusedSeq };
    // What is loading already (begun). Not the page's own load while its new document is still to come:
    // that is a page on its way out, and a press on it is waited for as one that went there.
    const busy = new Map(pg.busy);
    if (pg.loading && !pg.here) busy.delete(`${pg.sessionId}:${this.sessions.get(pg.sessionId)?.frameId}`);
    return { ...b, busy, window: await this.pageWindow(pg, 600, busy) };
  }
  // What a press led to, with any page it tried to load and was refused: the audit's row of it.
  // `refused` as the effect: this tab's own page was the one turned away (a tab it opened is said
  // by `opened`, and its refusal is listed all the same).
  didOf(d, before, pg) {
    const refused = this.refused.filter(x => x.seq > before.refused && x.nav);
    if (!refused.length) return d;
    return { ...d, effect: refused.some(x => x.top && x.page === pg.targetId) ? 'refused' : d.effect, refused: refused.map(({ why, where }) => ({ why, where })) };
  }
  didWords(d) {
    const more = d.opened && d.opened.length ? ` It opened ${d.opened.length === 1 ? 'a new tab' : `${d.opened.length} new tabs`}: see tabs, and focus one to work there.` : '';
    if (d.effect === 'refused') return `It tried to load a page that a ghost's browser never may, and nothing was loaded.${more}`;
    if (d.effect === 'navigated') return `The page went to ${d.url}.${more}`;
    if (d.effect === 'changed') return `Something on the page changed.${more}`;
    if (d.effect === 'unknown') return `${NOT_KNOWN[d.why] || NOT_KNOWN.unread}${more}`;
    return `Nothing readable on the page changed.${more}`;
  }

  // ── asking ──
  // What is sent is scrubbed (scrubDeep): an address or a name the page gave can carry a value.
  async ask(req) {
    let r;
    try { r = await inTime(this.check(this.scrubDeep(req)), ASK_MS, { verdict: 'error', text: `no answer in ${ASK_MS / 1000} s` }); } catch { r = { verdict: 'error', text: 'no answer' }; }
    // The ports the server answers on, which only it knows for sure (a listener moved, a second one).
    if (r && Array.isArray(r.ports)) for (const n of r.ports.map(Number)) if (Number.isInteger(n) && n > 0) this.fleetPorts.add(n);
    // `by`: how an allow came (once, signin, always), which says whether the press's writes are asked.
    if (r && r.verdict === 'allow') return { ok: true, ...(typeof r.by === 'string' ? { by: r.by } : {}), ...(r.each === true ? { each: true } : {}) };
    if (r && typeof r.reason === 'string' && r.reason) return { ok: false, verdict: r.verdict, text: r.reason };
    if (r && (r.verdict === 'hold' || r.verdict === 'deny') && typeof r.text === 'string' && r.text) return { ok: false, verdict: r.verdict, text: r.text };
    return { ok: false, text: `Ghostfleet could not ask whether this may be done (${r?.text || 'no answer'}), so nothing was done. Say so in one line and stop.` };
  }
  // Whether a press may be made. The time it takes is not the page's, and is added to the press's (Limit).
  async askPress(req) {
    const l = LIMIT.getStore(), t0 = Date.now();
    try { return await this.ask(req); } finally { if (l) l.by += Date.now() - t0; }
  }
  async report(req, did) { try { await this.check(this.scrubDeep({ ...req, did })); } catch {} }

  // ── the tools ──
  // Every answer leaves through here, scrubbed, an error's included: nothing on the way may throw past it.
  call(tool, args = {}) {
    return this.serial(async () => {
      let out;
      try { out = await this.run(tool, args && typeof args === 'object' ? args : {}); }
      catch (e) { out = fail(`the browser tool failed: ${clip(e && e.message, 300)}`); }
      await this.lateAsked();
      const late = this.lateWords();
      if (late && out && out.content) out.content.push({ type: 'text', text: late });
      return this.scrubbed(out);
    });
  }
  async run(tool, a) {
    // The one tool there is while the owner has it: it takes nothing of theirs, and is how a ghost that
    // asked for a step is told that it was done.
    if (tool === 'watch') return this.watch(a);
    if (this.mode !== 'headless') return fail(OWNER_HAS);
    // At work again on the page it left to the owner, so what moves there now may be its own doing.
    if (this.watcher?.w && (tool === 'done' || (WORKS.has(tool) && this.current === this.watched && a.tab !== 'new'))) {
      if (await this.watcher.drop({ tell: true })) this.notes.push(WATCH_OVER);
    }
    if (tool === 'done') { await this.lateAsked(); await this.stop(); this.forget(); return say('The browser is closed. What it is signed in to stays for next time.'); }
    if (tool === 'signins') return this.signins();
    if (WORKS.has(tool) && tool !== 'open') this.handAt = Date.now();
    if (tool === 'open') return this.open(a);
    if (!this.b) { const why = await this.begin(); if (why) return fail(why); }
    return PRESSES.has(tool) ? LIMIT.run(new Limit(), () => this.answer(tool, a)) : this.answer(tool, a);
  }
  async answer(tool, a) {
    let out;
    try { out = await this.tool(tool, a); }
    catch (e) { out = fail(e instanceof Late ? TOO_SLOW() : `the browser tool failed: ${clip(e.message, 300)}`); }
    // What the page says of its session now, once for each page: a ghost that goes on typing under a "Are you
    // still there?", or presses on a page whose session has ended, is told with the answer.
    if (TOLD.has(tool) && this.b && this.page() && out && out.content) {
      const s = await this.session(this.page(), { once: true });
      if (s) out.content.push({ type: 'text', text: s.words });
    }
    if (this.notes.length && out && out.content) { const n = this.notes.splice(0).join(' '); out.content.push({ type: 'text', text: n }); }
    return out;
  }
  async tool(tool, a) {
    const pg = this.page();
    if (!pg) return fail('no tab is open. open a page first.');
    if (pg.ended && tool !== 'tabs' && tool !== 'focus') return fail(ENDED(pg));
    if (tool === 'tree') {
      const no = await this.ask({ action: 'tree', url: pg.url, origin: originOf(pg.url), target: {} });
      if (!no.ok) return fail(no.text);
      const out = say(await this.tree(pg, Number(a.depth) > 0 ? Math.min(Number(a.depth), 60) : 40, { fields: a.fields === true }));
      const s = await this.session(pg, { blank: true });
      const wall = s ? s.words : await this.wall(pg);
      if (wall) out.content.push({ type: 'text', text: wall });
      return out;
    }
    if (tool === 'refill') return this.refill(pg);
    if (tool === 'look') {
      const no = await this.ask({ action: 'look', url: pg.url, origin: originOf(pg.url), target: {} });
      if (!no.ok) return fail(no.text);
      return this.look(pg);
    }
    if (tool === 'click') return this.click(pg, a);
    if (tool === 'type') return this.type(pg, a);
    if (tool === 'key') return this.key(pg, a);
    if (tool === 'wait') return this.wait(pg, a);
    if (tool === 'tabs') {
      const no = await this.ask({ action: 'tabs', url: pg.url, origin: originOf(pg.url), target: {} });
      if (!no.ok) return fail(no.text);
      return say(this.tabsText());
    }
    if (tool === 'focus') return this.focusTab(pg, a);
    if (tool === 'password' || tool === 'code') return this.fill(pg, tool, a);
    return fail(`no such browser tool: ${tool}`);
  }
  // A STEP ON THIS PAGE IS THE OWNER'S (lib/ghost-watch.mjs).
  async watch(a) {
    if (!this.watcher) return fail('watching is not set up here');
    if (!this.b && this.left && this.mode === 'headless') { const why = await this.begin(); if (why) return fail(why); }
    const pg = this.b && this.page();
    if (!pg) return fail('no page is open to watch. open one first.');
    const no = await this.ask({ action: 'watch', url: pg.url, origin: originOf(pg.url), target: {} });
    if (!no.ok) return fail(no.text);
    const was = this.watched;
    this.watched = pg.targetId;
    const r = await this.watcher.start(a);
    if (r.ok) return say(watchSaid(`this page (${pg.url})`, r));
    this.watched = was;
    return fail(r.text);
  }
  // One look at it, made in the queue every call is made in (its Watcher's `serial`).
  async watchLook(w, { first = false } = {}) {
    if (!this.b) {
      // The owner closed the window: the address they left it at says whether they had done it first.
      const url = this.left ? this.left.tabs[this.left.watched] : '';
      return url && digest(w.id, addressKey(this.scrub(url))) !== w.address ? { url, heading: '' } : { closed: true };
    }
    const pg = this.pages.get(this.watched);
    if (!pg) return { closed: true };
    let cap;
    try {
      if (!pg.sessionId) await this.attach(pg.targetId);
      const r = await Promise.race([this.watchRead(pg, w), new Promise(res => { cap = setTimeout(() => res({ fail: 'the page did not answer' }), LOOK_MS); })]);
      if (first) w.wasBusy = r.busy;
      return { ...r, busy: r.busy && !w.wasBusy };
    } catch (e) { return this.pages.has(this.watched) ? { fail: clip(e && e.message, 200) } : { closed: true }; } finally { clearTimeout(cap); }
  }
  // Compared here and not in the page once a sign-in's value is somewhere in it, scrubbed as any answer
  // is: a watch for part of a password would otherwise say yes or no to each guess at it, as a wait would.
  async watchRead(pg, w) {
    const raw = this.values.size > 0, out = { url: this.scrub(pg.url), heading: '', busy: pg.loading === true };
    if (w.gone) out.there = false;
    if (w.appears) out.shown = false;
    const has = (words, s) => !!s && words.some(x => fold(this.scrub(String(x ?? ''))).includes(fold(s)));
    for (const f of await this.frames(pg)) {
      if (!f.top && !w.gone && !w.appears) continue;
      let x;
      // A frame can go while it is asked. The page itself has to answer.
      try { x = await this.inFrame(f.sid, f.frameId, WATCH_FN, [w.gone || '', w.appears || '', raw]); } catch (e) { if (f.top) throw e; continue; }
      if (f.top) { out.heading = this.scrub(x.heading); out.busy = out.busy || x.busy; }
      if (w.gone && (raw ? has(x.words, w.gone) : x.there)) out.there = true;
      if (w.appears && (raw ? has(x.words, w.appears) : x.shown)) out.shown = true;
    }
    return out;
  }
  tabsText() {
    const lines = this.order.map((id, i) => { const p = this.pages.get(id); return `${i + 1}. ${q(clip(p.title || '(no title)', 80))} ${p.url}${id === this.current ? ' (you are here)' : ''}`; });
    return lines.length ? `Tabs:\n${lines.join('\n')}` : 'No tabs are open.';
  }

  async open(a) {
    let url = typeof a.url === 'string' ? a.url.trim() : '';
    if (!url) return fail('say which page: open takes a url.');
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
    let u;
    try { u = new URL(url); } catch { return fail(`${q(clip(url, 200))} is not an address.`); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return fail('only web pages can be opened (http or https). Nothing was done.');
    const req = { action: 'open', url: u.href, origin: u.origin, target: {}, ...(a.tab === 'new' ? { tab: 'new' } : {}) };
    const no = await this.ask(req);
    if (!no.ok) return fail(no.text);
    // After the ask, so a port the server names in its answer is one of the fleet's already.
    const out0 = this.refusal(u.href) || await this.reaches(u.href);
    if (out0) {
      await this.report(req, { effect: 'refused', url: u.href, refused: [{ why: out0.why, where: out0.where }] });
      return fail(out0.text.replace(/^that page tried to reach/, 'that address is'));
    }
    if (!this.b) { const why = await this.begin(); if (why) return fail(why); }
    let pg = this.page();
    try {
      if (a.tab === 'new' || !pg) {
        const { targetId } = await this.b.cdp.send('Target.createTarget', { url: 'about:blank' });
        this.found({ targetId, url: 'about:blank', title: '' });
        pg = await this.attach(targetId);
        this.current = targetId;
        if (this.mode === 'headless' && !this.b.visible) await this.b.cdp.send('Target.activateTarget', { targetId }).catch(() => {});
      }
      this.refs.clear();
      const loads = pg.loadSeq, n0 = this.refusedSeq;
      pg.opening = true;         // what comes in this tab now is no press's (arrived)
      pg.ended = null;
      const r = await this.callOn(pg.sessionId, 'Page.navigate', { url: u.href });
      // Sent somewhere it may not go (a redirect): said in the refusal's words, and audited as one.
      const turned = this.refused.filter(x => x.seq > n0 && ((x.top && x.page === pg.targetId) || (x.proxy && r.errorText)));
      if (turned.length) {
        await this.report(req, { effect: 'refused', url: u.href, refused: turned.map(({ why, where }) => ({ why, where })) });
        const out = fail(`${u.href} was not opened: it sent the browser on to a page a ghost's browser never may load.`);
        if (this.notes.length) out.content.push({ type: 'text', text: this.notes.splice(0).join(' ') });
        return out;
      }
      if (r.errorText) {
        // A refusal with no body is an error to the browser, which draws a page of its own with the answer's status.
        const wall = await this.drew(pg, r.loaderId) ? await this.wall(pg) : '';
        return fail(wall ? `${u.href} was not opened. ${wall}` : `${u.href} could not be opened: ${r.errorText}.`);
      }
      const t0 = Date.now();
      while ((pg.loadSeq === loads || pg.loading) && Date.now() - t0 < LOAD_MS) await sleep(50);
      try { const { targetInfo } = await this.b.cdp.send('Target.getTargetInfo', { targetId: pg.targetId }); pg.title = targetInfo.title; pg.url = targetInfo.url; } catch {}
      const slow = pg.loadSeq === loads ? ' It is still loading.' : '';
      const out = say(`Opened ${q(clip(pg.title || '(no title)', 120))} at ${pg.url}${a.tab === 'new' ? ' in a new tab' : ''}.${slow} Read it with tree.`);
      const s = await this.session(pg);
      const wall = s ? s.words : await this.wall(pg);
      if (wall) out.content.push({ type: 'text', text: wall });
      if (this.notes.length) out.content.push({ type: 'text', text: this.notes.splice(0).join(' ') });
      return out;
    } catch (e) { return fail(`the browser tool failed: ${clip(e.message, 300)}`); } finally { if (pg) pg.opening = false; }
  }

  // Whether what the tab shows is what this navigation ended in. An address that never becomes a page (a 204, a
  // download) leaves the one before it there, and that one's status is no answer of this address.
  async drew(pg, loaderId) {
    let cap;
    try {
      const r = await Promise.race([this.callOn(pg.sessionId, 'Page.getFrameTree'), new Promise((res) => { cap = setTimeout(res, 3000); })]);
      return !!loaderId && r?.frameTree?.frame?.loaderId === loaderId;
    } catch { return false; } finally { clearTimeout(cap); }
  }
  // What to do on a page that turned the browser away or wants a person (WALL_FN), or ''. Said with the
  // page, by open and tree, since the page's own words read as one more thing to get past.
  async wall(pg) {
    let w, cap;
    // Not waited for on a page whose thread never yields: open answered on one before this was asked.
    try { w = await Promise.race([this.inFrame(pg.sessionId, this.sessions.get(pg.sessionId).frameId, WALL_FN), new Promise((r) => { cap = setTimeout(r, 3000); })]); }
    catch { return ''; } finally { clearTimeout(cap); }
    if (!w) return '';
    const person = w.captcha || w.human, space = inSpace();
    // A refusal that shows a captcha is one a person can get past, from a space too.
    if ((w.denied || w.status === 403 || w.status === 429) && !(space && person)) {
      return `This site turned the browser away${w.status >= 400 ? ` (${w.status})` : ''}. Stop here: do not load it again, try another way in, or make the browser look like another one. ${space ? NOT_FROM_HERE : HAND_OVER}`;
    }
    return person ? `This page asks for proof of a person (a captcha). That part is the owner's: never answer it or press it yourself. ${HAND_OVER}` : '';
  }

  // ── tree ──
  // `fields`: only what a form is made of (headings, groups, fields, open lists, what sends it), and after
  // it which fields are still empty: what to ask the owner for before anything is filled.
  async tree(pg, maxDepth, { fields = false } = {}) {
    this.refs = new Map();
    let n = 0, cut = false, chars = 0;
    const lines = [], empty = { must: [], other: [] };
    const push = (depth, s) => {
      if (cut) return;
      if (lines.length >= TREE_LINES || chars + s.length > TREE_CHARS) { cut = true; return; }
      lines.push(`${'  '.repeat(depth)}${s}`); chars += s.length + 1;
    };
    const frames = await this.frames(pg);
    // The boxes of a code the page split up are secret fields before a line is written (codeBoxes).
    for (const f of frames) { try { await this.codeBoxes(f); } catch {} }
    const doms = new Map();   // sid → Map(backendNodeId → dom info)
    const textOf = (node) => (node.nodeType === 3 ? String(node.nodeValue || '') : (node.children || []).map(textOf).join(''));
    // A select's own choices, but the one with no value that stands for none of them.
    const choicesOf = (node) => (node.children || []).flatMap((c) => {
      const tag = String(c.localName || '').toLowerCase(), at = c.attributes || [], i = at.indexOf('value');
      if (tag === 'optgroup') return choicesOf(c);
      return tag === 'option' && !(i >= 0 && i % 2 === 0 && at[i + 1] === '') ? [textOf(c).replace(/\s+/g, ' ').trim()] : [];
    }).filter(Boolean);
    const dom = async (sid) => {
      if (doms.has(sid)) return doms.get(sid);
      const m = new Map();
      try {
        const { root } = await this.callOn(sid, 'DOM.getDocument', { depth: -1, pierce: true });
        const byId = new Map();
        const walk = (node, form) => {
          if (node.nodeType === 1) {
            const at = {};
            for (let i = 0; i + 1 < (node.attributes || []).length; i += 2) at[node.attributes[i]] = node.attributes[i + 1];
            const tag = String(node.localName || node.nodeName || '').toLowerCase();
            if (tag === 'form') form = node.backendNodeId;
            if (at.id) byId.set(at.id, node.backendNodeId);
            m.set(node.backendNodeId, { tag, at, form, ...(tag === 'select' ? { choices: choicesOf(node) } : {}) });
          }
          for (const c of node.children || []) walk(c, form);
          for (const c of node.shadowRoots || []) walk(c, form);
          if (node.contentDocument) walk(node.contentDocument, null);
        };
        walk(root, null);
        for (const v of m.values()) if (v.at.form && byId.has(v.at.form)) v.form = byId.get(v.at.form);
      } catch {}
      doms.set(sid, m);
      return m;
    };
    const flagsOf = (d, sid, node) => {
      const out = { password: false, otp: false, submits: false, secret: this.secrets.has(`${sid}:${node}`) };
      if (!d) return out;
      const type = String(d.at.type || '').toLowerCase();
      out.password = d.tag === 'input' && type === 'password';
      out.otp = (d.tag === 'input' || d.tag === 'textarea') && !out.password
        && (/one-time-code/i.test(d.at.autocomplete || '') || readsAsCode(d.at.name, d.at.id, d.at['aria-label']) || this.codeFields.has(`${sid}:${node}`));
      out.submits = (d.tag === 'button' && (type === 'submit' || (!('type' in d.at) && !!d.form))) || (d.tag === 'input' && (type === 'submit' || type === 'image'));
      return out;
    };
    // WHAT A FIELD OFFERS AS IT IS TYPED IN, when the page says nothing of it: lines of text with a listener
    // and no role, which had no ref, so what the field wanted picked could not be. The browser knows which
    // nodes answer a click. Asked only after the ghost typed into a field here, and only a short text is one:
    // a page that listens on its whole body has not made a button of every word.
    const presses = new Map();   // sid → Map(backendNodeId of a text → that of what answers a click for it)
    const pressable = async (sid) => {
      if (presses.has(sid)) return presses.get(sid);
      const m = new Map();
      presses.set(sid, m);
      if (this.lastTyped?.sid !== sid) return m;
      try {
        const { documents } = await this.callOn(sid, 'DOMSnapshot.captureSnapshot', { computedStyles: [] });
        for (const { nodes } of documents) {
          const on = new Set(nodes.isClickable?.index || []);
          nodes.nodeType.forEach((type, i) => {
            if (type !== 3) return;
            for (let up = nodes.parentIndex[i], hop = 0; up >= 0 && hop < 3; up = nodes.parentIndex[up], hop++) if (on.has(up)) { m.set(nodes.backendNodeId[i], nodes.backendNodeId[up]); break; }
          });
        }
      } catch {}
      return m;
    };
    const REF = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton',
      'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'listbox', 'treeitem', 'DisclosureTriangle', 'ListBoxOption',
      'MenuListOption', 'PopUpButton', 'ToggleButton', 'textField', 'TextField', 'SearchBox']);
    const LEAF = new Set([...REF, 'heading', 'img', 'image', 'StaticText']);
    // A LIST IS READ WITH WHAT IS IN IT. It was a leaf, so one a page draws itself opened as "listbox" and
    // nothing under it: its choices had no ref, and there was no way to pick one.
    LEAF.delete('listbox');
    const ENTRY = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'textField', 'TextField', 'SearchBox', 'Date', 'DateTime', 'InputTime']);
    // What `fields` keeps of a page.
    const ASKED = new Set([...ENTRY, 'checkbox', 'radio', 'switch', 'slider', 'listbox', 'option', 'ListBoxOption', 'button', 'heading', 'group', 'radiogroup', 'alert', 'dialog', 'alertdialog']);
    const FLAT = new Set(['generic', 'none', 'presentation', 'LineBreak', 'paragraph', 'Section', 'div', 'Pre', 'Abbr', 'emphasis', 'strong',
      'mark', 'time', 'subscript', 'superscript', 'code', 'blockquote', 'Ruby', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell', 'RootWebArea',
      'WebArea', 'GenericContainer', 'Unknown', 'Canvas', 'Iframe', 'IframePresentational']);
    const FLAT_UNNAMED = new Set(['list', 'listitem', 'form', 'group', 'region', 'main', 'navigation', 'banner', 'contentinfo', 'complementary',
      'article', 'section', 'search', 'figure', 'DescriptionList', 'DescriptionListTerm', 'DescriptionListDetail', 'term', 'definition', 'LabelText', 'Legend', 'legend']);
    let lastText = -1;
    const renderFrame = async (f, depth) => {
      let nodes;
      try { nodes = (await this.callOn(f.sid, 'Accessibility.getFullAXTree', f.parentFrame === null && this.sessions.get(f.sid)?.frameId === f.frameId ? {} : { frameId: f.frameId })).nodes; }
      catch { return; }
      const d = await dom(f.sid);
      const byId = new Map(nodes.map(x => [x.nodeId, x]));
      const root = nodes.find(x => !x.parentId) || nodes[0];
      if (!root) return;
      const walk = async (x, depth, underLabel) => {
        if (cut || depth > maxDepth + 1) return;
        const role = x.role?.value || '';
        const name = String(x.name?.value ?? '').trim();
        const kids = (x.childIds || []).map(id => byId.get(id)).filter(Boolean);
        if (role === 'InlineTextBox') return;
        if (role === 'Iframe' || role === 'IframePresentational') {
          let fid = null;
          try { fid = (await this.callOn(f.sid, 'DOM.describeNode', { backendNodeId: x.backendDOMNodeId })).node.frameId; } catch {}
          const child = fid && frames.find(y => y.frameId === fid);
          if (child) { push(depth, `- frame ${child.origin || child.url}${name ? ` ${q(clip(name, 80))}` : ''}`); lastText = -1; await renderFrame(child, depth + 1); }
          return;
        }
        if (x.ignored || FLAT.has(role) || (FLAT_UNNAMED.has(role) && !name)) {
          for (const k of kids) await walk(k, depth, underLabel || role === 'LabelText');
          return;
        }
        if (role === 'StaticText') {
          if (underLabel || !name) return;
          const at = !fields && name.length <= 120 ? (await pressable(f.sid)).get(x.backendDOMNodeId) : 0;
          if (at && !['label', 'body', 'html', 'form', 'a', 'button'].includes(d.get(at)?.tag)) {
            const ref = `e${++n}`;
            this.refs.set(ref, { sid: f.sid, node: at, frameId: f.frameId, page: pg.targetId, role: 'text', name, text: true });
            push(depth, `- text ${q(clip(name, 100))} [${ref}, can be clicked]`); lastText = -1;
            return;
          }
          if (lastText === depth && lines.length && !cut && !fields) {
            const prev = lines[lines.length - 1];
            const m = /^(\s*- text ")(.*)"$/.exec(prev);
            if (m) { const joined = clip(`${JSON.parse(`"${m[2]}"`)} ${name}`, 300); chars += joined.length - m[2].length; lines[lines.length - 1] = `${m[1]}${JSON.stringify(joined).slice(1, -1)}"`; return; }
          }
          if (!fields) push(depth, `- text ${q(clip(name, 300))}`);
          lastText = depth;
          return;
        }
        lastText = -1;
        const node = x.backendDOMNodeId;
        const props = Object.fromEntries((x.properties || []).map(pr => [pr.name, pr.value?.value]));
        const bits = [];
        let ref = '';
        if (node && (REF.has(role) || props.focusable === true && name && !['heading', 'img', 'image'].includes(role))) {
          ref = `e${++n}`;
          this.refs.set(ref, { sid: f.sid, node, frameId: f.frameId, page: pg.targetId, role, name });
          bits.push(ref);
        }
        const fl = node ? flagsOf(d.get(node), f.sid, node) : { password: false, otp: false, submits: false, secret: false };
        if (fl.password) bits.push('password');
        if (fl.otp) bits.push('code');
        if (fl.submits) bits.push('submits');
        if (props.disabled === true) bits.push('disabled');
        if (props.checked === 'true' || props.checked === true) bits.push('checked');
        if (props.expanded === true) bits.push('expanded');
        if (props.focused === true) bits.push('focused');
        const must = props.required === true || (!!node && d.get(node)?.at.required !== undefined);
        if (must) bits.push('required');
        if (role === 'heading' && props.level) bits.push(`level ${props.level}`);
        const value = x.value?.value;
        // Covered by what it holds as well as by what it is: a field the page put a filled value in
        // (a "show password" that swaps the field for a text one, a copy of it) is a secret field from
        // here on, kept by node, so the key that changes its value next leaves it covered.
        const held = !!node && value !== undefined && value !== null && this.holds(String(value));
        if (held) this.secrets.set(`${f.sid}:${node}`, { sid: f.sid, node, frameId: f.frameId });
        const masked = fl.password || fl.otp || fl.secret || held;
        let tail = '';
        if (masked) tail = value ? ' [secret]' : ' [secret, empty]';
        else if (value !== undefined && value !== '' && value !== name && ['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'textField', 'TextField'].includes(role)) tail = ` value ${q(clip(value, 80))}`;
        // A box to type in that a page wraps in its combobox, and the list it opens there, are under it.
        const wraps = role === 'combobox' && node && !['input', 'select', 'textarea'].includes(d.get(node)?.tag) && holdsAny(kids, new Set([...ENTRY, 'option', 'listbox']));
        const picks = node ? d.get(node)?.choices : null;
        if (picks && picks.length) {
          const most = fields ? CHOICES_ALL : CHOICES;
          tail += ` choices ${picks.slice(0, most).map((c) => q(clip(c, 60))).join(', ')}${picks.length > most ? ` and ${picks.length - most} more` : ''}`;
        }
        const said = !fields || ASKED.has(role);
        const drawn = role === 'Date' || role === 'DateTime';
        const filled = picks ? picks.includes(String(value ?? '').trim()) : drawn ? !partly(kids) : role === 'InputTime' || !!value;
        if (fields && drawn && filled) bits.push('filled');
        if (said) push(depth, `- ${role}${name ? ` ${q(clip(name, 100))}` : ''}${bits.length ? ` [${bits.join(', ')}]` : ''}${tail}`);
        if (fields && ref && ENTRY.has(role) && props.disabled !== true && !filled && !wraps) (must ? empty.must : empty.other).push(`${q(clip(name || role, 80))} [${ref}]`);
        // A field the browser draws in parts (a date's month, day and year) is typed into whole, by its own ref.
        if (fields && ['Date', 'DateTime', 'InputTime'].includes(role)) return;
        if (LEAF.has(role) && !wraps) return;
        if (kids.length && kids.every(k => k.role?.value === 'StaticText') && kids.map(k => String(k.name?.value ?? '').trim()).join(' ').trim() === name) return;
        for (const k of kids) await walk(k, said ? depth + 1 : depth, false);
      };
      const holdsAny = (list, roles, hop = 0) => hop < 8 && list.some((k) => roles.has(k.role?.value) || holdsAny((k.childIds || []).map((id) => byId.get(id)).filter(Boolean), roles, hop + 1));
      // A date the browser draws says nothing of itself: it is empty while a part of it is.
      const partly = (list) => list.some((k) => (k.role?.value === 'spinbutton' && !Number(k.value?.value)) || partly((k.childIds || []).map((id) => byId.get(id)).filter(Boolean)));
      await walk(root, depth, false);
    };
    const main = frames.find(f => f.top);
    if (main) await renderFrame(main, 0);
    try { const { targetInfo } = await this.b.cdp.send('Target.getTargetInfo', { targetId: pg.targetId }); pg.title = targetInfo.title; pg.url = targetInfo.url; } catch {}
    const head = `${q(clip(pg.title || '(no title)', 120))} at ${pg.url}`;
    const tail = cut ? `\n… cut here: the page has more than ${lines.length} lines. ${fields ? 'Look at the rest.' : 'Ask for its fields alone (fields: true) or a smaller depth, or look.'}` : '';
    const left = !fields ? '' : `${empty.must.length ? `\nEmpty, and required: ${empty.must.join(', ')}.` : ''}${empty.other.length ? `\nEmpty, and not marked as required: ${empty.other.join(', ')}.` : ''}`;
    return `${head}\n${lines.join('\n') || (fields ? '(no field on this page)' : '(the page shows nothing to read)')}${tail}${left}`;
  }

  // ── look ──
  async look(pg) {
    const frames = await this.frames(pg);
    const nonce = Math.random().toString(36).slice(2, 10);
    const masked = [];
    let removed = 0, shot = null;
    try {
      for (const f of frames) {
        const extra = [];
        let text = null;
        try {
          masked.push(f);
          // And every field of the frame that holds a filled value, wherever the page put it; every
          // box of a code the page split into one-character boxes; and every piece of its text that
          // says one. A frame whose fields or text cannot be read is a frame that cannot be covered.
          extra.push(...await this.heldFields(f), ...await this.codeBoxes(f));
          text = await this.heldText(f);
          // The secret fields last, so a box codeBoxes just found is one of them.
          for (const s of this.secrets.values()) {
            if (s.sid !== f.sid || s.frameId !== f.frameId) continue;
            try { extra.push({ objectId: await this.resolve(s.sid, s.frameId, s.node) }); } catch {}
          }
          await this.inFrame(f.sid, f.frameId, MASK_FN, [nonce, MASK_COLOR, text ? text.texts : null, text ? text.spans : null, ...extra]);
        } catch {
          // A frame that could not be covered is not photographed: a secret in it would show.
          if (f.top || f.url !== 'about:blank') throw new Error('a frame of the page could not be covered, so no picture was taken');
        } finally {
          if (text) this.callOn(f.sid, 'Runtime.releaseObject', { objectId: text.texts.objectId }).catch(() => {});
        }
      }
      shot = (await this.callOn(pg.sessionId, 'Page.captureScreenshot', { format: 'png' })).data;
    } catch (e) {
      shot = null;
      var why = e.message;
    } finally {
      for (const f of masked) { try { removed += Number(await this.inFrame(f.sid, f.frameId, UNMASK_FN, [nonce])) || 0; } catch {} }
    }
    if (!shot) return fail(`no picture was taken: ${clip(why || 'the browser did not answer', 200)}.`);
    // The page took a cover away while the picture was taken: what is under it may be in the picture.
    if (removed) return fail('no picture: the page removed a cover over a secret field while it was being taken.');
    return { content: [{ type: 'image', data: shot, mimeType: 'image/png' },
      { type: 'text', text: `${q(clip(pg.title || '(no title)', 120))} at ${pg.url}, ${VIEWPORT.width}×${VIEWPORT.height}. Password, code and other secret fields are covered.` }] };
  }

  // The fields of a frame that hold a filled value (holds), as handles for MASK_FN: what each holds
  // comes back here to be compared, and goes no further. Each becomes a secret field (this.secrets),
  // so it stays covered after a key changes what it holds.
  async heldFields(f) {
    if (!this.values.size) return [];
    const r = await this.inWorld(f.sid, f.frameId, (ctx) => this.callOn(f.sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: FIELDS_FN, returnByValue: false }));
    const all = r.result?.objectId;
    if (!all) throw new Error('the fields of a frame could not be read');
    const out = [];
    try {
      const vals = await this.fn(f.sid, all, VALUES_FN);
      for (let i = 0; i < (Array.isArray(vals) ? vals.length : 0); i++) {
        if (!this.holds(vals[i])) continue;
        const el = await this.callOn(f.sid, 'Runtime.callFunctionOn', { objectId: all, functionDeclaration: NTH_FN, arguments: [{ value: i }], returnByValue: false });
        const objectId = el.result?.objectId;
        if (!objectId) continue;
        out.push({ objectId });
        try { const { node } = await this.callOn(f.sid, 'DOM.describeNode', { objectId }); this.secrets.set(`${f.sid}:${node.backendNodeId}`, { sid: f.sid, node: node.backendNodeId, frameId: f.frameId }); } catch {}
      }
    } finally { this.callOn(f.sid, 'Runtime.releaseObject', { objectId: all }).catch(() => {}); }
    return out;
  }
  // THE COVER FOLLOWS THE VALUE INTO TEXT: the pieces of a frame's text that say a filled value, for
  // MASK_FN. What every text node says comes back here and is looked through here, in every spelling
  // scrub knows (spansOf); the page is handed back only the text nodes' own array and, for each piece,
  // which node and from where to where. Null when there is nothing to cover; it throws when the text
  // cannot be read, and the frame is then one that cannot be covered.
  async heldText(f) {
    if (!this.values.size) return null;
    const r = await this.inWorld(f.sid, f.frameId, (ctx) => this.callOn(f.sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: TEXTS_FN, returnByValue: false }));
    const all = r.result?.objectId;
    if (!all) throw new Error('the text of a frame could not be read');
    let spans = [];
    try {
      const texts = await this.fn(f.sid, all, TEXT_DATA_FN);
      if (!Array.isArray(texts)) throw new Error('the text of a frame could not be read');
      texts.forEach((t, i) => { for (const [from, to] of this.spansOf(t)) spans.push([i, from, to]); });
    } catch (e) { spans = null; throw e; }
    finally { if (!spans || !spans.length) this.callOn(f.sid, 'Runtime.releaseObject', { objectId: all }).catch(() => {}); }
    return spans.length ? { texts: { objectId: all }, spans } : null;
  }
  // A CODE SPLIT INTO ONE-CHARACTER BOXES (§4): in a frame whose document still holds a field a code
  // was set into, every box of a group (BOXES_FN) that the code went into, or that holds a part of a
  // code (partOfCode, compared here: what each box holds comes back, and no code goes in), is a secret
  // field from then on, kept by node, as a field found holding a value is; as handles for MASK_FN.
  // Asked while a code is remembered: until done, or the browser closes by itself.
  async codeBoxes(f) {
    if (!this.codes.size) return [];
    const landed = [];
    for (const c of this.codeFields.values()) {
      if (c.sid !== f.sid || c.frameId !== f.frameId) continue;
      try { landed.push({ objectId: await this.resolve(c.sid, c.frameId, c.node) }); } catch {}
    }
    if (!landed.length) return [];
    const r = await this.inWorld(f.sid, f.frameId, (ctx) => this.callOn(f.sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: BOXES_FN, arguments: landed, returnByValue: false }));
    if (r.exceptionDetails) throw new Error('the fields of a frame could not be read');
    const all = r.result?.objectId;
    if (!all) return [];
    const out = [];
    try {
      const d = await this.fn(f.sid, all, BOXES_DATA_FN);
      for (const g of (d && Array.isArray(d.groups) ? d.groups : [])) {
        if (!g.landed && !d.values.slice(g.start, g.start + g.n).some(v => this.partOfCode(v))) continue;
        for (let i = g.start; i < g.start + g.n; i++) {
          const el = await this.callOn(f.sid, 'Runtime.callFunctionOn', { objectId: all, functionDeclaration: BOX_FN, arguments: [{ value: i }], returnByValue: false });
          const objectId = el.result?.objectId;
          if (!objectId) continue;
          out.push({ objectId });
          try { const { node } = await this.callOn(f.sid, 'DOM.describeNode', { objectId }); this.secrets.set(`${f.sid}:${node.backendNodeId}`, { sid: f.sid, node: node.backendNodeId, frameId: f.frameId }); } catch {}
        }
      }
    } finally { this.callOn(f.sid, 'Runtime.releaseObject', { objectId: all }).catch(() => {}); }
    return out;
  }
  // WHETHER A FILLED VALUE IS IN A FIELD ANYWHERE IN THIS BROWSER, for a key that would move text
  // (movesText): in any field of any tab and frame, or anything at all in a field marked secret (what is
  // left of a value a key took a character off is still part of it). A tab not attached yet, and a
  // frame whose fields cannot be read, are taken to hold one.
  async anyHeld() {
    if (!this.values.size || !this.b) return false;
    for (const s of this.secrets.values()) {
      if (!this.sessions.has(s.sid)) continue;
      let v = '';
      try { v = await this.fn(s.sid, await this.resolve(s.sid, s.frameId, s.node), `function () { return this.isConnected ? (${VALUE_FN}).call(this) : ''; }`); } catch { continue; }
      if (v) return true;
    }
    for (const id of this.order) {
      const pg = this.pages.get(id);
      if (!pg) continue;
      if (!pg.sessionId) return true;
      const frames = await this.frames(pg);
      if (!frames.some(f => f.top)) return true;
      for (const f of frames) {
        try {
          const r = await this.inWorld(f.sid, f.frameId, (ctx) => this.callOn(f.sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: FIELDS_FN, returnByValue: false }));
          const all = r.result?.objectId;
          if (!all) throw new Error('unread');
          let vals;
          try { vals = await this.fn(f.sid, all, VALUES_FN); } finally { this.callOn(f.sid, 'Runtime.releaseObject', { objectId: all }).catch(() => {}); }
          if (!Array.isArray(vals)) throw new Error('unread');
          if (vals.some(v => this.holds(v))) return true;
        } catch { if (f.top || f.url !== 'about:blank') return true; }
      }
    }
    return false;
  }

  // ── presses ──
  async click(pg, a) {
    const l = LIMIT.getStore();
    if (!(await this.lastOver())) return fail(this.press && this.unanswered(this.press) ? NOT_YET : LAST_ON);
    const t = await this.read(a.ref);
    if (l.late()) return fail(TOO_SLOW());
    if (!t) return this.gone(pg);
    // Under a page's "Are you still there?" nothing is pressed, so the owner is not asked for it either: their
    // yes would come to a page that has gone, or be for whatever is there by then.
    const s = await this.session(pg, { peek: true });
    if (s?.kind === 'ending' && (await this.point(t)).why) { this.toldDocs.add(s.key); return fail(`${t.target.role} ${q(clip(t.target.name, 80))} was not clicked, and nobody was asked: the page's own question is on top of it. ${s.words}`); }
    const req = { action: 'click', url: pg.url, origin: t.origin, target: t.target, ...await this.filledFor(t, { script: !t.target.submits }), ...await this.since(pg, t) };
    if (l.late()) return fail(TOO_SLOW());
    if (!this.still(pg, t.sid)) return fail(WENT);
    const no = await this.askPress(req);
    if (!no.ok) return fail(no.text);
    if (req.field === 'code') this.spend(req.signin);
    if (t.disabled) return fail(`${t.target.role} ${q(clip(t.target.name, 80))} is disabled, so a click would do nothing.`);
    const at = await this.point(t);
    if (at.why) return fail(`${t.target.role} ${q(clip(t.target.name, 80))} was not clicked: ${at.why}. Look, then try again.`);
    const before = await this.before(pg, t);
    if (l.late()) return fail(TOO_SLOW());
    if (!this.still(pg, t.sid)) return fail(WENT);
    const t0 = Date.now();
    const m = (type, extra = {}) => this.callOn(pg.sessionId, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1, ...extra });
    const { d, w } = await this.pressing(pg, before, req, no.by, t.sid, async () => {
      await m('mouseMoved', { button: 'none', clickCount: 0 });
      await m('mousePressed');
      await m('mouseReleased');
    });
    if (t.target.submits || d.effect === 'navigated') pg.lastPress = t0;
    if (d.effect === 'navigated' || d.effect === 'refused') this.refs.clear();
    await this.tell(req, d, w);
    const did = `Clicked ${t.target.role} ${q(clip(t.target.name, 80))}${at.label ? ' by its label' : ''}`;
    if (cutOff(w)) return fail(this.stoppedWords(did, w));
    if (d.why === 'untaken') return fail(NOT_TAKEN(`A click on ${t.target.role} ${q(clip(t.target.name, 80))}`));
    // What a radio or a checkbox is now, read after: a page can put back what a click set.
    let on = null;
    if (d.effect !== 'navigated' && d.effect !== 'refused') { try { on = await this.fn(t.sid, t.objectId, CHECKED_FN); } catch {} await this.pressed(t, on); }
    const now = CHECKED_WORDS[on] || (l.late() && ['radio', 'checkbox'].includes(t.target.type) ? 'Whether it is checked now is not known.' : '');
    return say(`${did}. ${now ? `${now} ` : ''}${this.didWords(d)}`);
  }
  // The name of the button Enter in this field presses: its form's default one (the first submit
  // button of the form, in its own order), as the accessibility tree says it. '' when there is none.
  async defaultButton(t) {
    try {
      const r = await this.callOn(t.sid, 'Runtime.callFunctionOn', { objectId: t.objectId, functionDeclaration: DEFAULT_BUTTON_FN, returnByValue: false });
      if (!r.result || !r.result.objectId) return '';
      const { node } = await this.callOn(t.sid, 'DOM.describeNode', { objectId: r.result.objectId });
      const { nodes } = await this.callOn(t.sid, 'Accessibility.getPartialAXTree', { backendNodeId: node.backendNodeId, fetchRelatives: false });
      const n = nodes.find(x => x.backendDOMNodeId === node.backendNodeId) || nodes[0];
      return String(n?.name?.value || '');
    } catch { return ''; }
  }
  async focusNode(t) {
    await this.callOn(t.sid, 'DOM.focus', { backendNodeId: t.node });
    return !!(await this.fn(t.sid, t.objectId, `function () { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a === this; }`));
  }
  // Keys and text go to the page's own session, whatever frame the field is in: the browser sends
  // them on to the frame that has the focus, as it does a person's.
  async clear(t, pg) {
    if (!(await this.fn(t.sid, t.objectId, SELECT_ALL_FN))) return;
    await this.keyEvent(pg.sessionId, parseKey('backspace'));
  }
  async keyEvent(sid, k) {
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers: k.modifiers };
    await this.callOn(sid, 'Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    await this.callOn(sid, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  async type(pg, a) {
    const text = typeof a.text === 'string' ? a.text : '';
    // Typing is no press, and has no limit but its own calls'. A choice of a list is one, from the call on: so
    // what it is has to be read before the last moment such a press could still be made.
    const l = LIMIT.getStore();
    if (l) l.by = l.last - PRESS_MAX_MS - PRESS_END_MS;
    let t = await this.read(a.ref);
    if (l?.late()) return fail(TOO_SLOW('nothing was typed'));
    if (!t) return this.gone(pg);
    // A control that is drawn round the one box to type in is that box, for typing: asked of the guard as it.
    if (!t.editable && t.target.tag !== 'select') t = await this.inner(t) || t;
    if (l?.late()) return fail(TOO_SLOW('nothing was typed'));
    if (t.target.tag === 'select') {
      if (!l) return LIMIT.run(new Limit(), () => this.choose(pg, t, text));
      l.by = l.from + PRESS_READ_MS;
      return this.choose(pg, t, text);
    }
    if (l) l.off = true;
    // Typed into a field a sign-in's value was set into: that value is no longer the one the server
    // gave, so its submit is no longer a sign-in's (filledFor).
    this.unfill(t);
    const masked = t.target.password || t.target.otp || t.target.secret;
    // A card, an identity number (lib/ghost-forms.mjs): the ghost reads its own typing back, and nobody else
    // is told what it was. `sure`, by what the field is called or the number's own shape.
    const hush = !masked && privateOf(t.field, text)?.sure === true;
    const target = hush ? { ...t.target, private: true } : t.target;
    // Into a secret field only how many characters goes to the server, never what they were.
    const req = { action: 'type', url: pg.url, origin: t.origin, target, length: text.length, ...(masked || hush ? {} : { text }), ...(a.replace ? { replace: true } : {}) };
    const no = await this.ask(req);
    if (!no.ok) return fail(no.text);
    const field = `${t.target.role} ${q(clip(t.target.name, 80))}`;
    let takes = {};
    try { takes = await this.fn(t.sid, t.objectId, TAKES_FN); } catch {}
    if (!t.editable) return fail(`${field} ${notTyped(takes)}`);
    if (t.disabled) return fail(`${field} is disabled. Nothing was typed. Something else on the page may turn it on: a box to tick, or a field before it.`);
    if (!(await this.focusNode(t))) return fail(`${field} could not be given the focus. Nothing was typed. It may be hidden until something is opened: look at the page.`);
    // Asked again now that it has the focus: some fields are read-only only until then.
    try { takes = await this.fn(t.sid, t.objectId, TAKES_FN); } catch {}
    if (takes.readonly) return fail(`${field} is read-only: the page lets nothing be typed into it. Nothing was typed. It is filled by picking: click it, read the page (tree), and click what you want (a day, a choice).`);
    let marks = null;
    try { marks = await this.fn(t.sid, t.objectId, MARKS_FN); } catch {}
    const held = async (ms) => { try { return await this.fn(t.sid, t.objectId, HELD_FN, [ms]); } catch { return null; } };
    // What it holds, in the field the page put in its place when it did.
    const holding = async () => { const v = await held(SETTLED_MS); if (v !== null) return v; const n = await this.again(t, marks); if (!n) return null; t = n; return held(0); };
    const was = await held(0);
    const kind = t.target.tag === 'input' && Object.hasOwn(PICKED, t.target.type) ? PICKED[t.target.type] : '';
    let now, moved = false;
    if (kind) {
      if (!(await this.fn(t.sid, t.objectId, PICK_FN, [text]))) return fail(`${field} takes ${kind}, and did not take ${q(clip(text, 40))}. It was left as it was.`);
      now = await holding();
    } else {
      if (a.replace) await this.clear(t, pg);
      if (text) await this.callOn(pg.sessionId, 'Input.insertText', { text });
      now = await holding();
      // A field with a mask bound to its keys takes text put into it as none, or puts back what it had:
      // a date, a phone number or an amount is then typed key by key, as a person would. Only where that
      // takes nothing away that was there before, and never a secret (docs/ghosts/browser.md §4: no
      // keystroke carries one, since a page can move the focus between two of them).
      const blank = a.replace || !/[\p{L}\p{N}]/u.test(was || '');
      if (!masked && now !== null && t.target.tag === 'input' && FORMATTED.test(text) && (blank || now === was) && heldAs(blank ? '' : was, text, now) === 'no') {
        const r = await this.typeKeys(t, pg, text, blank, marks);
        moved = !r.ok; t = r.t;
        now = await holding();
      }
    }
    // A filled value the page wrote into this field while it was typed into is not said either: cut to
    // fit the answer, a part of it would be nothing scrub knows.
    const quiet = masked || this.holds(was) || this.holds(now);
    const out = this.typedWords({ field, text, was: a.replace || kind ? '' : was || '', now, moved, masked: quiet, hush, replaced: !!a.replace, filters: takes.filters === true, keysOnly: !now && !FORMATTED.test(text) });
    if (!out.isError || (now !== null && now !== was)) await this.keepTyped(t, { text, was, now, quiet: quiet || this.holds(text), as: heldAs(a.replace || kind ? '' : was, text, now), filters: takes.filters === true });
    await this.leftBehind(t, quiet || hush ? null : now);
    return out;
  }
  // The box to type in inside a control that is none itself, read as a ref is; null when there is not one.
  async inner(t) {
    try {
      const r = await this.callOn(t.sid, 'Runtime.callFunctionOn', { objectId: t.objectId, functionDeclaration: INNER_FN, returnByValue: false });
      return r.result?.objectId ? await this.readAt(r.result.objectId, t) : null;
    } catch { return null; }
  }
  // An element of the frame `t` is in, by its handle, read as a ref is (read) without being one.
  async readAt(objectId, t) {
    const { node } = await this.callOn(t.sid, 'DOM.describeNode', { objectId });
    const id = `at-${node.backendNodeId}`;
    this.refs.set(id, { sid: t.sid, node: node.backendNodeId, frameId: t.frameId, page: this.current, role: t.target?.role || '', name: t.target?.name || '' });
    try { return await this.read(id); } finally { this.refs.delete(id); }
  }
  // The field the page put in place of `t`, which left it (AGAIN_FN): one the ghost could type into as it
  // could into that one, on the same site, and never one that has become a secret's.
  async again(t, marks) {
    if (!marks) return null;
    try {
      const r = await this.inWorld(t.sid, t.frameId, (ctx) => this.callOn(t.sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: AGAIN_FN, arguments: [{ value: marks }], returnByValue: false }));
      const n = r.result?.objectId ? await this.readAt(r.result.objectId, t) : null;
      const secret = (x) => x.target.password || x.target.otp || x.target.secret;
      return n && n.editable && !n.disabled && n.origin === t.origin && !!secret(n) === !!secret(t) ? n : null;
    } catch { return null; }
  }
  // A CHOICE OF A SELECT, by its words. A press (lib/ghost-guard.mjs browserAct): what the page sends when it
  // hears of it is held as a key's or a click's is, and the audit says what was chosen.
  async choose(pg, t, text) {
    const field = `${t.target.role} ${q(clip(t.target.name, 80))}`, l = LIMIT.getStore();
    if (!(await this.lastOver())) return fail(this.press && this.unanswered(this.press) ? NOT_YET : LAST_ON);
    if (l.late()) return fail(TOO_SLOW('nothing was chosen'));
    if (t.disabled) return fail(`${field} is disabled. Nothing was chosen. Something else on the page may turn it on: a box to tick, or a field before it.`);
    const all = await this.fn(t.sid, t.objectId, OPTIONS_FN), want = fold(text);
    let i = all.findIndex((x) => x.text === text.trim());
    if (i < 0) { const same = all.flatMap((x, n) => (want && fold(x.text) === want ? [n] : [])); if (same.length === 1) i = same[0]; }
    const names = all.filter((x) => x.text && x.value !== '').map((x) => q(clip(x.text, 60)));
    const list = `${names.slice(0, CHOICES_ALL).join(', ')}${names.length > CHOICES_ALL ? ` and ${names.length - CHOICES_ALL} more` : ''}`;
    if (i < 0) return fail(`${field} is a list, and ${q(clip(text, 60))} is not one of its choices. Nothing was chosen. It has: ${list || 'none'}.`);
    if (all[i].disabled) return fail(`${field} does not let ${q(clip(all[i].text, 60))} be chosen. Nothing was chosen.`);
    const choice = all[i].text;
    const req = { action: 'type', url: pg.url, origin: t.origin, target: t.target, length: choice.length, text: choice, ...await this.since(pg, t) };
    if (l.late()) return fail(TOO_SLOW('nothing was chosen'));
    if (!this.still(pg, t.sid)) return fail(WENT);
    const no = await this.askPress(req);
    if (!no.ok) return fail(no.text);
    await this.focusNode(t).catch(() => false);
    const before = await this.before(pg, t);
    if (l.late()) return fail(TOO_SLOW('nothing was chosen'));
    if (!this.still(pg, t.sid)) return fail(WENT);
    let set = null;        // null: the page went before it said
    const { d, w } = await this.pressing(pg, before, req, no.by, t.sid, async () => { set = await this.fn(t.sid, t.objectId, CHOOSE_FN, [i, choice]); });
    if (d.effect === 'navigated' || d.effect === 'refused') this.refs.clear();
    await this.tell(req, d, w);
    if (d.why === 'untaken') return fail(NOT_TAKEN(`The choice of ${q(clip(choice, 80))} in ${field}`));
    if (set === false) return fail(`${field} changed as it was being set. Nothing was chosen. Read the page again (tree).`);
    const did = `Chose ${q(clip(choice, 80))} in ${field}`;
    if (cutOff(w)) return fail(this.stoppedWords(did, w));
    let now = null;
    try { now = await this.fn(t.sid, t.objectId, CHOSEN_FN); } catch {}
    if (d.effect === 'navigated' || d.effect === 'refused') { await this.keepTyped(t, { text: choice, was: '', now: choice, as: 'same', gone: true }); return say(`${did}. ${this.didWords(d)}`); }
    if (now !== null && !now.split(', ').includes(choice) && now !== choice) return fail(`${did}, but the page put it back: it now says ${q(clip(now, 80))}.`);
    await this.keepTyped(t, { text: choice, was: '', now: choice, as: 'same' });
    await this.leftBehind(t, choice);
    const why = d.effect === 'unknown' ? ` ${this.didWords(d)}` : '';
    return say(`${did}. ${now !== null ? `It is chosen now.${why}` : why ? why.trim() : 'The field then left the page. Read the page again (tree).'}`);
  }
  // Text as the keys that write it, one at a time, each only while the field still has the focus: a page
  // moves it (to the next box of a number, to a frame of another site), and the keys after would go
  // there. Not `ok` when it moved, and the rest was not typed. A field its page makes again at each key is
  // followed into the one put in its place, when that one has the focus (`t`, the field as it is now).
  async typeKeys(t, pg, text, blank, marks = null) {
    const here = async () => {
      const f = await this.focused(pg);
      if (f && f.sid === t.sid && f.node === t.node) return true;
      const n = f && marks && f.sid === t.sid && f.frameId === t.frameId ? await this.again(t, marks) : null;
      if (!n || n.node !== f.node) return false;
      t = n;
      return true;
    };
    if (blank && await here()) await this.clear(t, pg);
    for (const c of text) {
      if (!(await here())) return { ok: false, t };
      if (c === ' ') await this.callOn(pg.sessionId, 'Input.insertText', { text: c });
      else await this.keyEvent(pg.sessionId, charKey(c));
    }
    return { ok: true, t };
  }
  // What typing answers, from what the field holds now. It used to say how many characters were SENT,
  // and a date field that had taken none of them was "Typed 10 characters".
  //   A SECRET FIELD IS ONLY EVER "it holds what you typed" or "it does not": never what it holds, nor
  // how much. And neither, when it held something before and this was added to it: whether one more
  // character still fits says how long what was there is.
  //   `hush`, a card or an identity number: whether it is there is said, and what it is is not said again.
  typedWords({ field, text, was, now, moved, masked, hush = false, replaced, filters = false, keysOnly = false }) {
    const into = `Typed ${masked ? '' : `${text.length} character${text.length === 1 ? '' : 's'} `}into ${field}${replaced ? ', in place of what it held' : ''}`;
    if (now === null) return fail(`${into}, and the field then left the page. Read the page again (tree).`);
    if (masked && was) return say(`${into}, beside what it already held. Whether it took all of it is not said: use replace to have only this in it.`);
    const as = heldAs(was, text, now);
    if (masked) return as === 'no' || as === 'format' ? fail(`${into}, but it does not hold what you typed.`) : say(`${into}. It holds what you typed.`);
    const holds = !now.trim() ? 'it is empty' : hush ? 'it holds something else' : `it holds ${q(clip(now, 80))}`;
    if (as === 'no') {
      const cents = amount(now) * 100 === amount(text) ? ` It counts the last two digits as cents: type ${q(`${text.trim()}.00`)}, with replace.` : '';
      const none = !now.trim() && text && keysOnly ? ' Its page may take only keys pressed one by one, and this tool puts such a text in whole: ask the owner to type it there, with `fleet-ghost ask --browser "what to type, and where"`.' : '';
      return fail(`${into}, but it does not hold what you typed: ${holds}.${moved ? ' The page moved the focus to something else on the way, so the rest was not typed.' : ''}${cents}${none}`);
    }
    const pick = filters ? ' It has a list, and typing picks nothing from it: when the page wants one of its choices, read the page (tree) and click the one you want, or this may not stay.' : '';
    return say(`${as === 'same' ? `${into}. It holds what you typed.` : hush ? `${into}. It holds what you typed${as === 'added' ? ', with what was there' : ', in its own format'}.` : `${into}. ${as === 'added' ? 'With what was there' : 'In its own format'}, ${holds}.`}${pick}`);
  }
  // THE FIELD TYPED INTO BEFORE THIS ONE, now that the focus has left it. A list that filters as it is typed
  // in empties itself when it is left with nothing picked, after the answer had said it held the text: the
  // ghost went on, and the form was refused for a field it had filled. So it is read once more, and said.
  async leftBehind(t, now) {
    const p = this.lastTyped;
    this.lastTyped = t && now !== null && t.target.tag !== 'select' ? { sid: t.sid, node: t.node, objectId: t.objectId, held: now, field: `${t.target.role} ${q(clip(t.target.name, 80))}`, t } : null;
    if (!p || !p.held || (t && p.sid === t.sid && p.node === t.node)) return;
    let v = null;
    try { v = await this.fn(p.sid, p.objectId, HELD_FN, [0]); } catch {}
    if (v === null || v.trim()) return;
    this.notes.push(`${p.field} no longer holds what you typed there: it emptied when you left it. It may take only what is picked from its list: type in it again, read the page (tree) before anything else, and click the one you want.`);
    await this.keepTyped(p.t, { text: '', was: '', now: '', as: 'same' });
  }
  // The element that has the focus, as a ref of its own: in the page, and down through a frame that
  // has it, whichever process that frame is in.
  async focused(pg) {
    let sid = pg.sessionId, frameId = this.sessions.get(sid).frameId;
    for (let hop = 0; hop < 8; hop++) {
      const r = await this.inWorld(sid, frameId, (ctx) => this.callOn(sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: ACTIVE_FN, returnByValue: false }));
      if (!r.result || !r.result.objectId) return null;
      const { node } = await this.callOn(sid, 'DOM.describeNode', { objectId: r.result.objectId });
      const tag = String(node.localName || '').toLowerCase();
      if ((tag === 'iframe' || tag === 'frame') && node.frameId) {
        const child = [...this.sessions.entries()].find(([, s]) => s.page === pg.targetId && s.frameId === node.frameId);
        if (child) { sid = child[0]; frameId = node.frameId; continue; }
        frameId = node.frameId;   // a frame of the same process
        continue;
      }
      if (tag === 'body' || tag === 'html') return null;
      return { sid, node: node.backendNodeId, frameId, page: pg.targetId, role: '', name: '' };
    }
    return null;
  }
  async key(pg, a) {
    // A key that copies, cuts or pastes, while a field anywhere in this browser holds a filled value:
    // nothing is pressed, and nothing is asked, since nothing will be done.
    const l = LIMIT.getStore();
    if (!(await this.lastOver())) return fail(this.press && this.unanswered(this.press) ? NOT_YET : LAST_ON);
    const held = movesText(a.key) && await this.anyHeld();
    if (l.late()) return fail(TOO_SLOW('no key was pressed'));
    if (held) return fail(MOVES_WORDS);
    const k = parseKey(a.key);
    if (!k) return fail(`${q(clip(a.key, 40))} is not a key this tool knows. Use enter, tab, escape, backspace, delete, space, up, down, left, right, home, end, pageup, pagedown, f1–f12, a letter or a digit, with ctrl, alt, shift or meta before it ("ctrl+a").`);
    let t = null;
    if (a.ref !== undefined && a.ref !== null && a.ref !== '') {
      t = await this.read(a.ref);
      if (l.late()) return fail(TOO_SLOW('no key was pressed'));
      if (!t) return this.gone(pg);
    } else {
      const f = await this.focused(pg);
      if (f) {
        const id = `focus-${Date.now()}`; this.refs.set(id, f); t = await this.read(id); this.refs.delete(id);
        if (l.late()) return fail(TOO_SLOW('no key was pressed'));
        // Something has the focus and it could not be read: a key there is not asked about as a key on nothing.
        if (!t) return fail('what had the focus left the page as it was being read, so nobody was asked and no key was pressed. Read the page again (tree).');
      }
      // Pressed with no reading of the page before it, so whether it is the page it was is asked here.
      await this.session(pg, { blank: true, peek: true });
    }
    const submits = t && (k.name === 'enter' || (k.name === 'space' && t.target.submits)) && (t.target.form || t.target.submits);
    // Any other key in a filled field can change what is in it, as typing does.
    if (t && k.name !== 'enter' && k.name !== 'tab') this.unfill(t);
    // Enter in a field presses its form's default button, and is judged by that button's words too.
    if (t && k.name === 'enter' && t.editable && t.target.form) { const b = await this.defaultButton(t), all = wholeName(b); if (b) Object.assign(t.target, { button: clip(b, 200) }, all ? { buttonWhole: all } : {}); }
    const req = { action: 'key', key: k.name, url: pg.url, origin: t ? t.origin : originOf(pg.url), target: t ? t.target : {}, ...(submits ? await this.filledFor(t, { key: true }) : {}), ...await this.since(pg, t) };
    if (l.late()) return fail(TOO_SLOW('no key was pressed'));
    if (!this.still(pg, t?.sid)) return fail(WENT);
    const no = await this.askPress(req);
    if (!no.ok) return fail(no.text);
    if (req.field === 'code') this.spend(req.signin);
    if (t && a.ref && !(await this.focusNode(t))) return fail(`${t.target.role} ${q(clip(t.target.name, 80))} could not be given the focus. No key was pressed.`);
    const before = await this.before(pg, t);
    if (l.late()) return fail(TOO_SLOW('no key was pressed'));
    if (!this.still(pg, t?.sid)) return fail(WENT);
    const t0 = Date.now();
    const { d, w } = await this.pressing(pg, before, req, no.by, t?.sid, () => this.keyEvent(pg.sessionId, k));
    const sends = t && ((k.name === 'enter' && (t.target.form || t.target.submits)) || ((k.name === 'enter' || k.name === 'space') && t.target.submits));
    if (sends || d.effect === 'navigated') pg.lastPress = t0;
    if (d.effect === 'navigated' || d.effect === 'refused') this.refs.clear();
    else if (t && !['enter', 'escape'].includes(k.name)) await this.keyed(t, k);
    await this.tell(req, d, w);
    const did = `Pressed ${k.name}${t ? ` in ${t.target.role} ${q(clip(t.target.name, 80))}` : ''}`;
    if (cutOff(w)) return fail(this.stoppedWords(did, w));
    if (d.why === 'untaken') return fail(NOT_TAKEN(`${k.name}${t ? ` in ${t.target.role} ${q(clip(t.target.name, 80))}` : ''}`));
    return say(`${did}. ${this.didWords(d)}`);
  }
  async wait(pg, a) {
    const text = typeof a.text === 'string' ? a.text : '';
    const url = typeof a.url === 'string' ? a.url : '';
    if (!text && !url) return fail('say what to wait for: text on the page, or words in its address (url).');
    const secs = Math.min(WAIT_MAX_S, Math.max(1, Number(a.timeout) > 0 ? Number(a.timeout) : WAIT_DEFAULT_S));
    const no = await this.ask({ action: 'wait', url: pg.url, origin: originOf(pg.url), target: {}, ...(text ? { text } : {}), ...(url ? { want: url } : {}) });
    if (!no.ok) return fail(no.text);
    const t0 = Date.now();
    // Matched against the page as the ghost may read it, scrubbed: a wait for part of a value would
    // otherwise say yes or no to each guess at it, one character at a time.
    for (;;) {
      if (this.handover) return fail(OWNER_HAS);
      if (url && this.scrub(pg.url).includes(url)) return say(`The address is ${pg.url}.`);
      if (text) {
        for (const f of await this.frames(pg)) {
          let hit = false;
          try { hit = this.values.size ? this.scrub(String(await this.inFrame(f.sid, f.frameId, BODY_TEXT_FN) ?? '')).includes(text) : await this.inFrame(f.sid, f.frameId, TEXT_FN, [text]); } catch {}
          if (hit) return say(`${q(clip(text, 80))} is on the page${f.top ? '' : ` (in a frame of ${f.origin})`}.`);
        }
      }
      if (Date.now() - t0 >= secs * 1000) return fail(`waited ${secs} s: ${text ? `${q(clip(text, 80))} is not on the page` : ''}${text && url ? ', and ' : ''}${url ? `the address is ${pg.url}` : ''}.`);
      await sleep(WAIT_POLL_MS);
    }
  }
  // ── a form that is worked for a while (lib/ghost-forms.mjs) ──
  // A ref that is gone, and what the page there now says of its session, when that is why.
  async gone(pg) { const s = await this.session(pg); return fail(s ? `${GONE} ${s.words}` : GONE); }
  // What the page says of its session, or that a page the ghost had filled came back empty (`blank`): { kind,
  // words }, or null. In the page and in its frames, since the form is often in one. `once`: only the first
  // time for each document, for the answers that are not a reading of the page. `peek`: asked for this process
  // to act on, so it does not count as told.
  async session(pg, { once = false, blank = false, peek = false } = {}) {
    let cap;
    const read = async () => {
      const frames = (await this.frames(pg)).slice(0, 10);
      for (const f of frames) {
        let x = null;
        try { x = await this.inFrame(f.sid, f.frameId, SESSION_FN, [STAY]); } catch {}
        const s = sessionSaid(x);
        if (s) return { ...s, doc: x.doc, origin: f.origin };
      }
      if (!blank) return null;
      for (const f of frames) {
        const have = this.forms.on(f.origin, pathOf(f.url));
        if (!have.length) continue;
        const p = await this.answers(f).catch(() => null);
        if (!p) continue;
        // Loaded again since the ghost worked on it, whatever it holds now: no yes from before is for it. Not
        // only when it is seen to be empty: of a page of ticks and picks nothing was typed, and nothing is.
        if (have.some((e) => e.doc !== p.doc) && !this.loadedDocs.has(p.doc)) { this.loadedDocs.add(p.doc); const r = this.renewed.get(f.origin); this.renew(f.origin, r?.times, r?.told); }
        // Its fields as they were in another document: in the same one, the page or the ghost emptied them.
        const mine = this.forms.beside(f.origin, p).filter(({ e, i }) => i >= 0 && !e.search);
        if (mine.length && mine.every(({ e, i }) => e.doc !== p.doc && isBlank(e, p.fields[i].value))) return { kind: 'blank', doc: p.doc, origin: f.origin, names: mine.map(({ e }) => e.said) };
      }
      return null;
    };
    let s = null;
    try { s = await Promise.race([read(), new Promise((r) => { cap = setTimeout(() => r(null), SESSION_MS); })]); } catch {} finally { clearTimeout(cap); }
    if (!s) return null;
    if (s.kind !== 'ending' && !this.newDocs.has(s.doc)) {
      this.newDocs.add(s.doc);
      // The empty form opened after an ended session is that same time, not another.
      const r = this.renewed.get(s.origin);
      this.renew(s.origin, (r?.times || 0) + (s.kind === 'blank' && r?.told ? 0 : 1), s.kind !== 'blank');
    }
    const key = `${s.doc}:${s.kind}`, times = this.renewed.get(s.origin)?.times || 1;
    // Not said of a page the ghost has filled in again since (refill): that is the new one.
    const again = this.toldDocs.has(key);
    if ((once && again) || (s.kind !== 'ending' && this.toldDocs.has(`${s.doc}:refilled`))) return null;
    if (!peek) this.toldDocs.add(key);
    return { kind: s.kind, key, words: sessionWords({ ...s, kept: this.forms.any(s.origin) || this.forms.any(originOf(pg.url)), times, again: again && s.kind !== 'blank' }) };
  }
  // A PAGE THAT IS NOT THE ONE A YES WAS FOR. The owner's Allow once is for one press, on the page as it was,
  // and is kept by what the press is: "Continue" on a page that came back after its session ended is the same
  // press by every word of it, and a yes given for the old one would have let it through. So from the moment a
  // page is found to be a new one, or is filled in again, every press on that site says since when, and the
  // server lets no yes through that was asked for before (lib/ghosts.mjs holdOrOnce).
  renew(origin, times = this.renewed.get(origin)?.times || 0, told = false) { if (origin) this.renewed.set(origin, { at: Date.now(), times, told }); }
  async since(pg, t) {
    const at = Math.max(this.renewed.get(t?.origin)?.at || 0, this.renewed.get(originOf(pg.url))?.at || 0);
    return at ? { since: at } : {};
  }
  // The fields of a frame that hold an answer, what each is and holds, and a handle on them (`all`, `free`).
  async fieldsOf(f) {
    const r = await this.inWorld(f.sid, f.frameId, (ctx) => this.callOn(f.sid, 'Runtime.callFunctionOn', { executionContextId: ctx, functionDeclaration: ANSWERS_FN, returnByValue: false }));
    const all = r.result?.objectId;
    if (!all) throw new Error('the fields of the page could not be read');
    return { all, free: () => { this.callOn(f.sid, 'Runtime.releaseObject', { objectId: all }).catch(() => {}); } };
  }
  async answers(f) { const { all, free } = await this.fieldsOf(f); try { return await this.fn(f.sid, all, IDENTS_FN); } finally { free(); } }
  // What was put into a field, remembered (Filled): its text, or only that there was one when it is private.
  // Asked of the field as it is now, by the label and name the page gives it.
  async keepTyped(t, { text, was, now, as, quiet = false, filters = false }) {
    try {
      const { all, free } = await this.fieldsOf(t);
      let p;
      try { p = await this.fn(t.sid, all, IDENTS_FN, [{ objectId: t.objectId }]); } finally { free(); }
      const f = p.fields.find(Boolean), at = { path: p.path, doc: p.doc, said: clip(t.target.name, 80) };
      if (!f) return;
      const e = { ...at, label: f.label, name: f.name, tag: f.tag, type: f.type, nth: f.nth, search: f.search || f.get };
      if (quiet) return this.forms.put(t.origin, { ...e, kind: 'private', what: 'a secret' });
      const kept = as === 'added' ? now : text;
      if (as === 'no' || !String(kept || '').trim()) return this.forms.drop(t.origin, e);
      this.forms.typed(t.origin, at, f, kept, was);
      if (filters && !privateOf(t.field, kept)) this.forms.put(t.origin, { ...e, kind: 'pick', text: clip(kept, 80) });
    } catch {}
  }
  // A key that changed what a field holds, or what a select says: what it is now is what is remembered.
  async keyed(t, k) {
    if (t.target.tag !== 'select' && (!t.editable || ['tab', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown'].includes(k.name))) { if (k.name === 'tab') await this.leftBehind(null, ''); return; }
    let now = null;
    try { now = await this.fn(t.sid, t.objectId, t.target.tag === 'select' ? CHOSEN_FN : HELD_FN, [0]); } catch {}
    if (now === null) return;
    if (this.lastTyped?.node === t.node && this.lastTyped.sid === t.sid) this.lastTyped.held = now;
    await this.keepTyped(t, { text: now, was: '', now, as: 'same', quiet: t.target.password || t.target.otp || t.target.secret || this.holds(now) });
  }
  // What a click chose: a radio or a checkbox, and a choice of a list, which is remembered for the field the
  // list is of. Told by the ghost's own next presses only (refill presses nothing).
  async pressed(t, on) {
    let doc = '';
    try { doc = await this.inFrame(t.sid, t.frameId, DOC_FN); } catch {}
    const at = { doc, path: t.path, label: clip(t.target.name, 200), said: clip(t.target.name, 80), name: t.field.attrs[0] || '', tag: t.target.tag, type: t.target.type };
    if (on) { this.forms.put(t.origin, { ...at, kind: 'press', role: t.target.type || t.target.role, on: on !== 'off' }); return; }
    // The field typed into last, when a press gave it another text: that was picked from its list.
    const p = this.lastTyped;
    let v = null;
    if (p) { try { v = await this.fn(p.sid, p.objectId, HELD_FN, [0]); } catch {} }
    if (v && v.trim() && v !== p.held) {
      p.held = v;
      await this.keepTyped(p.t, { text: v, was: '', now: v, as: 'same', filters: true, quiet: p.t.target.password || p.t.target.otp || p.t.target.secret || this.holds(v) });
      return;
    }
    if (['option', 'ListBoxOption', 'MenuListOption', 'menuitemradio', 'treeitem'].includes(t.target.role) && this.listFor && this.listFor.origin === t.origin) {
      const { field, path } = this.listFor, no = privateOf(field, t.target.name);
      this.forms.put(t.origin, { doc, path, label: field.label, said: clip(field.said, 80), name: field.attrs[0] || '', tag: 'list', type: '', kind: no ? 'private' : 'pick', ...(no ? { what: no.what } : { text: clip(t.target.name, 80) }) });
      return;
    }
    let takes = {};
    try { takes = await this.fn(t.sid, t.objectId, TAKES_FN); } catch {}
    if (takes.opens) this.listFor = { origin: t.origin, path: t.path, field: { ...t.field, said: t.target.name } };
  }
  // PUT BACK WHAT THE GHOST HAD TYPED on this page, after its session ended or it was loaded again: each field
  // through `type`, so each is asked of the guard and is a row of the audit as the first time. Only into a field
  // of the very origin it was typed on, only where the field is empty, and nothing is pressed: a radio, a
  // checkbox and a pick from a list are named for the ghost to press, and what accepts terms for the owner.
  async refill(pg) {
    const nav = pg.navSeq, back = [], there = [], other = [], not = [], again = [], owner = [];
    let mine = 0, stopped = '';
    for (const f of await this.frames(pg)) {
      const have = this.forms.on(f.origin, pathOf(f.url));
      if (!have.length || stopped) continue;
      mine += have.length;
      const docs = new Set();
      for (const e of have.filter((x) => x.kind === 'text' || x.kind === 'private')) {
        if (pg.navSeq !== nav) { stopped = 'The page went somewhere else on the way, so the rest was not filled.'; break; }
        // Read again for each: filling one field can bring another, or take one away.
        const { all, free } = await this.fieldsOf(f);
        try {
          const p = await this.fn(f.sid, all, IDENTS_FN), hit = this.forms.beside(f.origin, p).find((x) => x.e === e);
          if (!hit || hit.i < 0) { not.push([e, docs, 'it is not on the page now, and may come after a press']); continue; }
          docs.add(e.doc);
          const x = p.fields[hit.i];
          if (!isBlank(e, x.value)) { (e.kind === 'text' && heldAs('', e.text, x.value) !== 'no' ? there : other).push(e.said); continue; }
          if (e.kind === 'private') { not.push([e, null, `${e.what}, which is never kept: put it in the way you did before`]); continue; }
          const el = await this.callOn(f.sid, 'Runtime.callFunctionOn', { objectId: all, functionDeclaration: NTH_FN, arguments: [{ value: hit.i }], returnByValue: false });
          const { node } = await this.callOn(f.sid, 'DOM.describeNode', { objectId: el.result.objectId });
          // Private by what this field is called now, whatever it was when it was typed into.
          if (privateOf({ label: `${x.label} ${x.hint}`, attrs: [x.name, x.id], autocomplete: x.autocomplete }, e.text)) { not.push([e, null, 'the page now calls it something private']); continue; }
          const ref = `refill-${node.backendNodeId}`;
          this.refs.set(ref, { sid: f.sid, node: node.backendNodeId, frameId: f.frameId, page: pg.targetId, role: '', name: e.said });
          let r;
          try { r = await this.type(pg, { ref, text: e.text, replace: !!x.value.trim() && x.value === e.blank }); } finally { this.refs.delete(ref); }
          if (r.isError) not.push([e, null, clip(r.content[0].text, 260)]); else back.push({ e, f });
        } finally { free(); }
      }
      for (const e of have.filter((x) => x.kind === 'pick')) again.push(`${q(e.said)} (pick ${q(e.text)} from its list)`);
      for (const e of have.filter((x) => x.kind === 'press')) (accepts(e.said) ? owner : again).push(accepts(e.said) ? q(e.said) : `${e.role} ${q(e.said)}${e.on ? '' : ' (it was left off)'}`);
      if (back.some((x) => x.f === f)) { this.renew(f.origin); for (const d of await Promise.all((await this.frames(pg)).map((x) => this.inFrame(x.sid, x.frameId, DOC_FN).catch(() => '')))) this.toldDocs.add(`${d}:refilled`); }
    }
    if (back.length) this.renew(originOf(pg.url));
    if (!mine) return fail(`Nothing you filled on this page is remembered${this.forms.any(originOf(pg.url)) ? ': what you typed on this site was on another page of it. Go on to that page, and call refill there' : ''}. Only what you typed on this very site since this browser opened is, and never a password, a code, a card or an identity number.`);
    // Read once more at the end: a page can put back what it was given, or empty a field that wanted a pick.
    const lost = [];
    for (const f of new Set(back.map((x) => x.f))) {
      const p = await this.answers(f).catch(() => null);
      if (p) for (const { e, i } of this.forms.beside(f.origin, p)) if (back.some((x) => x.e.said === e.said && x.e.label === e.label) && i >= 0 && isBlank(e, p.fields[i].value)) lost.push(e.said);
    }
    const kept = back.map((x) => x.e.said).filter((n) => !lost.includes(n)), names = (l) => l.map((n) => q(n)).join(', ');
    // A field of another step that has the same address is not said to be missing from this one.
    const gone = not.filter(([e, docs]) => !docs || docs.has(e.doc)).map(([e, , why]) => `${q(e.said)} (${why})`);
    const out = [kept.length ? `Put back ${kept.length} field${kept.length === 1 ? '' : 's'}: ${names(kept)}.` : 'Nothing was put back.',
      there.length ? `Already there: ${names(there)}.` : '', other.length ? `Left as it is, since it holds something else: ${names(other)}.` : '',
      gone.length ? `Not put back: ${gone.join('; ')}.` : '', lost.length ? `Emptied again by the page after it was filled: ${names(lost)}.` : '',
      again.length ? `Not pressed, which is yours to do again where it still holds: ${again.join('; ')}.` : '',
      owner.length ? `Accepting is the owner's to say again, for this new page: ${owner.join('; ')}.` : '', stopped,
      'Nothing was sent. Read the page with tree and check it: no yes the owner gave before counts for this page.'].filter(Boolean).join(' ');
    return say(out);
  }
  async focusTab(pg, a) {
    const want = a.tab;
    let id = null;
    if (typeof want === 'number' || /^\d+$/.test(String(want))) id = this.order[Number(want) - 1] || null;
    else if (typeof want === 'string') id = this.order.find(x => x === want) || null;
    if (!id) return fail(`there is no tab ${q(clip(want, 40))}. ${this.tabsText()}`);
    const p = this.pages.get(id);
    const no = await this.ask({ action: 'focus', url: p.url, origin: originOf(p.url), target: {} });
    if (!no.ok) return fail(no.text);
    await this.attach(id);
    this.current = id;
    this.refs.clear();
    // Bringing a tab forward in a window someone can see would bring the window forward too.
    if (this.mode === 'headless' && !this.b.visible) await this.b.cdp.send('Target.activateTarget', { targetId: id }).catch(() => {});
    return say(`Now in tab ${this.order.indexOf(id) + 1}: ${q(clip(p.title || '(no title)', 80))} ${p.url}. Read it with tree.`);
  }

  async signins() {
    const pg = this.page();
    const no = await this.ask({ action: 'signins', url: pg ? pg.url : '', origin: pg ? originOf(pg.url) : '', target: {} });
    if (!no.ok) return fail(no.text);
    let r;
    try { r = await this.signinsOf(); } catch { r = null; }
    if (!r || !Array.isArray(r.signins)) return fail(`the sign-ins could not be read (${(r && r.text) || 'no answer'}).`);
    if (!r.signins.length) return say(`The owner keeps no sign-ins for you. ${NO_SIGNIN}`);
    const how = { none: 'no code', totp: 'a code from an authenticator', email: 'a code by email', sms: 'a code by text message' };
    const lines = r.signins.map(s => `- ${clip(s.id, 40)}: ${q(clip(s.label, 80))} on ${clip(s.origin, 120)}, ${how[s.code] || 'no code'}`);
    return say(`Your sign-ins (use the id with password and code):\n${lines.join('\n')}\n${NO_SIGNIN}`);
  }

  // ── password and code ──
  // The tool asks the server to fill, and the server sets the value through fillTicket: this side
  // never has it. Every failure on the way answers in fixed words: an error's own message is never
  // used, since a value could be inside it.
  async fill(pg, tool, a) {
    const signin = typeof a.signin === 'string' ? a.signin : '';
    if (!signin) return fail(`say which sign-in: ${tool} takes the id signins gives.`);
    const t = await this.read(a.ref);
    if (!t) return fail(GONE);
    let u = null;
    if (tool === 'password' && a.username_ref !== undefined && a.username_ref !== null && a.username_ref !== '') {
      u = await this.read(a.username_ref);
      if (!u) return fail(GONE);
      if (u.origin !== t.origin) return fail('the username field is on another site than the password field. Nothing was typed.');
    }
    const no = await this.ask({ action: tool, url: pg.url, origin: t.origin, target: t.target, signin });
    if (!no.ok) return fail(no.text);
    // A form that would send it in an address is never filled, and the value is not even asked for.
    let get;
    try { get = await this.fn(t.sid, t.objectId, GET_FN); } catch { return fail(`${FILL_WORDS.gone}. Nothing was filled.`); }
    if (get === true) return this.unfilled(pg, tool, t, signin);
    const since = pg.lastPress || Date.now();
    const steps = tool === 'code' ? [['code', t]] : [['password', t], ...(u ? [['username', u]] : [])];
    for (const [what, f] of steps) {
      if (!f.editable || f.disabled) return fail(`${f.target.role} ${q(clip(f.target.name, 80))} is not a field to fill. Nothing more was typed.`);
      // The server sets the value through the control socket, for this ticket and this field alone.
      const ticket = crypto.randomBytes(16).toString('hex');
      this.tickets.set(ticket, { f, what, signin });
      let r;
      try { r = await this.fillOf({ signin, what, ticket, origin: f.origin, target: f.target, since }); } catch { r = null; } finally { this.tickets.delete(ticket); }
      if (r && r.ok !== true && r.why === 'get') return this.unfilled(pg, tool, f, signin);
      if (!r || r.ok !== true) {
        const words = r && Object.hasOwn(FILL_WORDS, r.why) ? FILL_WORDS[r.why] : r && typeof r.text === 'string' && r.text ? clip(r.text, 300) : `the ${what} could not be filled`;
        return fail(`${words}. Nothing ${steps[0][1] === f ? 'was' : 'more was'} filled.`);
      }
    }
    return say('filled');
  }
  // A fill refused because its form would put the value in an address: the owner hears of it the way
  // they hear of every refused press, as a row of the audit (a did, which allows nothing), and the
  // ghost gets fixed words.
  async unfilled(pg, tool, t, signin) {
    await this.report({ action: tool, url: pg.url, origin: t.origin, target: t.target, signin }, { effect: 'unfilled', why: 'get' });
    return fail(GET_WORDS(tool === 'code' ? 'code' : 'password'));
  }
  // THE FILL'S OTHER HALF: the control socket's `fill` (serveControl), which only fleet-serve calls,
  // with the token. It sets a value only into the field of a ticket the tool's own fill is waiting
  // on (one field, one sign-in, one kind, the field's own site), once. Without the value it only
  // says whether that ticket is waited on, so the server reads no secret for a fill nobody asked
  // for. The answer is fixed words, and with the form facts the server records for the submit.
  async fillTicket(m) {
    const k = typeof m.ticket === 'string' ? this.tickets.get(m.ticket) : null;
    if (!k || k.what !== m.what || k.signin !== m.signin) return { ok: false, why: 'ticket' };
    if (m.origin !== k.f.origin) return { ok: false, why: 'origin' };
    if (this.mode !== 'headless' || !this.b) return { ok: false, why: 'owner' };
    if (!Object.hasOwn(m, 'value')) return { ok: true, asked: true };
    this.tickets.delete(m.ticket);
    if (typeof m.value !== 'string') return { ok: false, why: 'failed' };
    const { f, what, signin } = k;
    let asksNew = false;
    if (what === 'password') { try { asksNew = (await this.fn(f.sid, f.objectId, ASKS_NEW_FN, [])) === true; } catch {} }
    let value = m.value, done;
    m.value = null;
    try {
      // Remembered as secret before the value goes in, so nothing reads it in between: the field, and
      // the value itself, which no result may hold from here on (scrub) and which covers any field
      // the page moves it to (holds).
      this.secrets.set(`${f.sid}:${f.node}`, { sid: f.sid, node: f.node, frameId: f.frameId });
      this.remember(value);
      if (what === 'code' && patternOf(value)) this.codes.add(value);
      done = await this.fn(f.sid, f.objectId, SET_FN, [value, f.origin, what, what === 'code' && this.codeFields.has(`${f.sid}:${f.node}`)]);
    } catch {
      return { ok: false, why: 'failed' };
    } finally {
      value = null;
    }
    // The form would send it in an address after all (its method moved since fill() looked): the
    // tool says so as unfilled() does.
    if (done === 'get') return { ok: false, why: 'get' };
    if (done !== 'set') return { ok: false, why: Object.hasOwn(FILL_WORDS, done) ? done : 'failed' };
    if (what === 'password' || what === 'code') this.filled[what] = { sid: f.sid, frameId: f.frameId, node: f.node, signin, origin: f.origin, at: Date.now() };
    if (what === 'code') this.codeFields.set(`${f.sid}:${f.node}`, { sid: f.sid, frameId: f.frameId, node: f.node });
    if (asksNew) this.askedNew.set(`${f.sid}:${f.node}`, { sid: f.sid, frameId: f.frameId, node: f.node });
    // What it holds now is the server's, whatever was typed into it before.
    this.typed.delete(`${f.sid}:${f.node}`);
    const form = what === 'username' ? null : await this.signinForm(f);
    return { ok: true, ...(form ? { form } : {}) };
  }
  // The form a field or a press is in, to the server: the key this engine names it by (made here,
  // random, once per form element by its node, which no page script can change), and what it holds
  // (FACTS_FN). Null when no form holds it or it cannot be read, and the press is then any press.
  async signinForm(t) {
    try {
      const r = await this.callOn(t.sid, 'Runtime.callFunctionOn', { objectId: t.objectId, functionDeclaration: FORM_FN, returnByValue: false });
      if (r.exceptionDetails || !r.result || !r.result.objectId) return null;
      const { node } = await this.callOn(t.sid, 'DOM.describeNode', { objectId: r.result.objectId });
      const id = `${t.sid}:${node.backendNodeId}`;
      if (!this.formKeys.has(id)) this.formKeys.set(id, crypto.randomBytes(16).toString('hex'));
      const typed = [], was = [], asked = [];
      for (const x of this.typed.values()) {
        if (x.sid !== t.sid || x.frameId !== t.frameId) continue;
        try { typed.push({ objectId: await this.resolve(x.sid, x.frameId, x.node) }); was.push(x.password); } catch {}
      }
      for (const [k, x] of this.askedNew) {
        if (!this.sessions.has(x.sid)) { this.askedNew.delete(k); continue; }
        if (x.sid !== t.sid || x.frameId !== t.frameId) continue;
        try { asked.push({ objectId: await this.resolve(x.sid, x.frameId, x.node) }); } catch {}
      }
      const facts = await this.fn(t.sid, t.objectId, FACTS_FN, [was, typed.length, ...typed, ...asked]);
      if (!facts || typeof facts !== 'object') return null;
      return { key: this.formKeys.get(id), passwords: facts.passwords, newPassword: facts.newPassword, typedPassword: facts.typedPassword, typedAny: facts.typedAny === true };
    } catch { return null; }
  }
  // A press that submits the form a sign-in's password was just set into says so (signin, filled):
  // the guard lets that one through unheld, once the server has checked it gave that very password
  // for that site (lib/ghost-guard.mjs browserDecide). The form its code was set into says so with
  // field: 'code', for a click on that form's submit or Enter in that very field (key), and is let
  // through once, within minutes of the password. Anything else, or anything it cannot read, says
  // nothing, and the press is judged as any other.
  //   `script`: a press in that form that submits nothing (a type=button whose script signs in by
  // fetch) claims the password too, never the code: the guard grants it nothing at the press, and
  // judges the write it sends against the sign-in's login page (THE PRESS'S WRITES).
  async filledFor(t, { key = false, script = false } = {}) {
    if (!t) return {};
    for (const what of script ? ['password'] : ['code', 'password']) {
      const f = this.filled[what];
      if (!f || Date.now() - f.at > FILLED_MS || f.sid !== t.sid || f.frameId !== t.frameId || f.origin !== t.origin) continue;
      if (what === 'code' && key && t.node !== f.node && !t.target.submits) continue;
      try {
        const el = await this.resolve(f.sid, f.frameId, f.node);
        if ((await this.fn(t.sid, t.objectId, SAME_FORM_FN, [{ objectId: el }])) !== true) continue;
        const form = await this.signinForm(t);
        return { signin: f.signin, filled: true, ...(what === 'code' ? { field: 'code' } : {}), ...(form ? { signinForm: form } : {}) };
      } catch {}
    }
    return {};
  }
  // The field typed into, or edited by a key, is no longer as the server filled it. And it is a field
  // the ghost typed into: a password field typed into makes its form no sign-in's (signinForm).
  unfill(t) {
    for (const [what, f] of Object.entries(this.filled)) if (f && f.sid === t.sid && f.node === t.node) delete this.filled[what];
    for (const [k, x] of this.typed) if (!this.sessions.has(x.sid)) this.typed.delete(k);
    this.typed.set(`${t.sid}:${t.node}`, { sid: t.sid, frameId: t.frameId, node: t.node, password: t.target.password === true });
  }
  // A code's submit went: its grant is spent, and the password step of that sign-in with it (the
  // server spends both on its side too, lib/ghosts.mjs spendCode).
  spend(signin) {
    for (const [what, f] of Object.entries(this.filled)) if (f && f.signin === signin) delete this.filled[what];
  }

  // ── showing it (§5) ──
  state() {
    const pg = this.page();
    const s = (x) => this.scrub(x);
    const tabs = this.order.map(id => { const p = this.pages.get(id); return { id, title: s(p.title), url: s(p.url), current: id === this.current }; });
    return { ok: true, mode: this.mode, running: !!this.b, pid: this.b ? this.b.pid : null, url: pg ? s(pg.url) : '', title: pg ? s(pg.title) : '', tabs };
  }
  // What a relaunch keeps: the cookies (a sign-in is mostly a cookie the browser only keeps in
  // memory, and the profile does not restore a session), and the tabs. Held here, in memory, for the
  // relaunch only, or until the next launch when the owner closed the window (see).
  async keep() {
    const b = this.b;
    // Shown and with no tab left, it is a browser that may be ending: not asked, as what it answers
    // is worth nothing (see). What it had while the owner was still in it is.
    const ask = b && (this.order.length || !this.last);
    let cookies = null;
    if (ask) { try { cookies = await this.cookies(); } catch {} }
    // It can go while it is asked, and then what was held of it has moved (lost) and it has no tab
    // here (reset): so this is read after the answer.
    const k = this.last || this.left;
    if (k && !this.order.length) return k;
    return b ? { cookies: cookies || k?.cookies || [], ...this.tabsNow() } : null;
  }
  async cookies() { return (await this.b.cdp.send('Storage.getCookies', {})).cookies || []; }
  tabsNow() {
    const ids = this.order.filter(id => /^https?:/.test(this.pages.get(id).url)), tabs = ids.map(id => this.pages.get(id).url);
    const cur = this.page();
    return { tabs, current: cur ? tabs.indexOf(cur.url) : -1, watched: ids.indexOf(this.watched) };
  }
  // WHAT THE OWNER LEAVES IN A WINDOW THEY CLOSE. On Linux the browser ends with its last tab, and on a
  // Mac when it is quit, and by the time that is known there is nothing left to ask: a cookie with no
  // expiry, which most sign-ins are, was only in its memory. An owner who signed in for the ghost and
  // closed the window, rather than press Hide, had signed in for nothing. So while it is shown, what a
  // relaunch would keep is read as they go: at each page that loads or changes its address, and every
  // SEE_MS for one that signs in without either. Held in memory, as a relaunch's is, and given to the
  // next launch (lost, begin). Never with no tab open: that is a browser that may be ending.
  async see() {
    const b = this.b;
    if (!b || !b.visible || this.stopping || !this.order.length) return;
    if (this.seeing) { this.seeAgain = true; return; }
    this.seeing = true;
    try {
      do {
        this.seeAgain = false;
        const cookies = await this.cookies();
        if (this.b !== b || !this.order.length) return;
        this.last = { cookies, ...this.tabsNow() };
      } while (this.seeAgain);
    } catch {} finally { this.seeing = false; }
  }
  async restore(k) {
    if (!k || !this.b) return;
    const cookies = k.cookies.map(c => {
      const o = { name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly };
      if (c.sameSite) o.sameSite = c.sameSite;
      if (!c.session && c.expires > 0) o.expires = c.expires;
      if (c.priority) o.priority = c.priority;
      if (c.sourceScheme) o.sourceScheme = c.sourceScheme;
      if (c.sourcePort !== undefined) o.sourcePort = c.sourcePort;
      if (c.partitionKey) o.partitionKey = c.partitionKey;
      return o;
    });
    if (cookies.length) await this.b.cdp.send('Storage.setCookies', { cookies }).catch(() => {});
    k.cookies = [];
    for (let i = 0; i < k.tabs.length; i++) {
      let pg = this.pages.get(this.order[i]);
      if (!pg) {
        const { targetId } = await this.b.cdp.send('Target.createTarget', { url: 'about:blank' });
        this.found({ targetId, url: 'about:blank', title: '' });
        pg = this.pages.get(targetId);
      }
      await this.attach(pg.targetId);
      const loads = pg.loadSeq;
      await this.callOn(pg.sessionId, 'Page.navigate', { url: k.tabs[i] }).catch(() => {});
      const t0 = Date.now();
      while ((pg.loadSeq === loads || pg.loading) && Date.now() - t0 < LOAD_MS) await sleep(50);
      try { const { targetInfo } = await this.b.cdp.send('Target.getTargetInfo', { targetId: pg.targetId }); pg.title = targetInfo.title; pg.url = targetInfo.url; } catch {}
    }
    if (k.current >= 0 && this.order[k.current]) this.current = this.order[k.current];
    if (k.watched >= 0 && this.order[k.watched]) this.watched = this.order[k.watched];
  }
  async relaunch(visible) {
    await this.watcher?.glance();
    this.left = await this.keep();
    await this.stop();
    const why = await this.start(visible);
    if (!why) await this.giveBack();
    if (!why && visible) await this.watcher?.rebase();
    // The window could not be made: the ghost's browser comes back as it was. Nor could a headless
    // one: it does at the next call that needs it.
    else if (visible) await this.begin();
    return why;
  }
  show(how) {
    this.handover = true;
    return this.serial(async () => {
      try {
        // What the owner does in it is theirs, not the last press's (tooLate): waited for, though not for long.
        await this.lastOver();
        if (how === 'view') {
          if (this.b && this.b.visible) { const why = await this.relaunch(false); if (why) return { ok: false, why: 'launch-failed', text: why }; }
          if (!this.b) { const why = await this.begin(); if (why) return { ok: false, why: 'launch-failed', text: why }; }
          this.mode = 'view';
          return { ok: true, mode: this.mode };
        }
        if (how !== 'window') return { ok: false, why: 'bad-how', text: 'show takes how: window or view' };
        if (this.mode === 'visible' && this.b) return { ok: true, mode: this.mode };
        const b = this.find({ env: this.env, platform: this.platform });
        if (!b.ok) return { ok: false, why: 'no-browser', text: b.text };
        const can = canShowWindow({ platform: this.platform, env: this.env, browser: b });
        if (!can.ok) return can;
        await this.framesOff();
        const why = await this.relaunch(true);
        if (why) { this.mode = 'headless'; return { ok: false, why: 'launch-failed', text: why }; }
        this.mode = 'visible';
        return { ok: true, mode: this.mode };
      } finally { this.handover = false; }
    });
  }
  hide() {
    return this.serial(async () => {
      await this.framesOff();
      if (this.b && this.b.visible) {
        this.mode = 'headless';
        const why = await this.relaunch(false);
        if (why) return { ok: false, why: 'launch-failed', text: why };
      }
      this.mode = 'headless';
      return { ok: true, mode: this.mode };
    });
  }
  async framesOn(sink) {
    if (this.mode !== 'view' || !this.b) return { ok: false, why: 'not-view', text: 'frames are for the live view: show it with how "view" first' };
    const pg = this.page();
    if (!pg) return { ok: false, why: 'no-tab', text: 'no tab is open' };
    this.sink = sink;
    // A newer view takes a cast already running on this tab: the sink above is the whole move.
    // Starting it again is refused ("Screencast is already active"), and that refusal used to
    // leave the sink with a view that then closed, and neither view with a frame.
    if (this.castOn === pg.sessionId) return { ok: true };
    this.castOn = pg.sessionId;
    // ...so a start that failed must not stay marked as running, or every later view is told yes
    // and gets nothing.
    try {
      await this.callOn(pg.sessionId, 'Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
    } catch (e) { if (this.castOn === pg.sessionId) this.castOn = null; throw e; }
    return { ok: true };
  }
  async framesOff(sink) {
    if (sink && this.sink !== sink) return { ok: true };
    this.sink = null;
    if (this.castOn && this.b) { await this.callOn(this.castOn, 'Page.stopScreencast').catch(() => {}); }
    this.castOn = null;
    return { ok: true };
  }
  // The owner's own mouse, keys and text in the live view. Theirs, so never asked of anyone.
  async input(ev = {}) {
    if (this.mode !== 'view' || !this.b) return { ok: false, why: 'not-view', text: 'input is for the live view only' };
    const pg = this.page();
    if (!pg) return { ok: false, why: 'no-tab' };
    // From the owner's first press or key on, what the page sends is theirs, not the ghost's last press's.
    if (ev.kind !== 'mouse' || ev.type === 'mousePressed') { this.unwatch(); this.handAt = Date.now(); }
    try {
      if (ev.kind === 'mouse') {
        const type = ['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel'].includes(ev.type) ? ev.type : null;
        if (!type || !Number.isFinite(Number(ev.x)) || !Number.isFinite(Number(ev.y))) return { ok: false, why: 'bad-input' };
        await this.callOn(pg.sessionId, 'Input.dispatchMouseEvent', { type, x: Number(ev.x), y: Number(ev.y),
          button: ['left', 'right', 'middle', 'none'].includes(ev.button) ? ev.button : (type === 'mouseMoved' || type === 'mouseWheel' ? 'none' : 'left'),
          clickCount: Number(ev.clickCount) || (type === 'mousePressed' || type === 'mouseReleased' ? 1 : 0),
          ...(type === 'mouseWheel' ? { deltaX: Number(ev.deltaX) || 0, deltaY: Number(ev.deltaY) || 0 } : {}) });
        return { ok: true };
      }
      if (ev.kind === 'key') {
        const k = parseKey(ev.key);
        if (!k) return { ok: false, why: 'bad-input' };
        await this.keyEvent(pg.sessionId, k);
        return { ok: true };
      }
      if (ev.kind === 'text') {
        if (typeof ev.text !== 'string') return { ok: false, why: 'bad-input' };
        await this.callOn(pg.sessionId, 'Input.insertText', { text: ev.text });
        return { ok: true };
      }
    } catch { return { ok: false, why: 'failed' }; }
    return { ok: false, why: 'bad-input' };
  }
}

// ── the control socket (§5) ────────────────────────────────────────────────────────────────────
// <state>/control.sock, 0600 in the 0700 state folder: one JSON line per request, one JSON line per
// answer, and while frames are on, a { frame, w, h } line for each frame. fleet-serve is its one
// client. Made when the tool starts, before any browser, so the owner can always reach it.
//   IT IS TAKEN AT EVERY LAUNCH, whatever is there. It used to be left to another live process of
// this ghost that answered on it, which is exactly what a listener the ghost put there itself
// looks like (with Use this computer on it can run anything as this account): fleet-serve never
// learns who answers at the path, so the planted one went on getting the token and every value a
// fill set, the newer browser had no socket at all, and the owner was shown the wrong one. Now the
// newest launch always has the path and a token of its own. An older session of the same ghost
// keeps running but is no longer the ghost's browser to fleet-serve: the owner's show, frames and
// fills reach the newer one, a fill the older one asked for is refused there (its ticket is not the
// newer one's) and is never set anywhere, and the older one's token is refused by the newer.
//   It is bound at a short name of its own beside the path and RENAMED onto it, which replaces
// whatever was there in one step. Two reasons: a listener cannot slip in between an unlink and a
// bind, and closing a listening socket unlinks the path it was BOUND at (libuv's uv__pipe_close),
// so one bound at control.sock would, at its close, remove a newer launch's socket. Its own close
// removes the socket and the token only while they are still this launch's.
//   EVERY REQUEST CARRIES THE TOKEN of this launch: 32 random bytes, written 0600 to
// <state>/control.token once the socket is at its path and read by its clients when they call. A line
// without it, or with another (a wrong one, the last launch's), is refused and the connection closed.
// A socket file is reachable by any process of this account; the token is what makes a process read
// the state folder first, which the guard refuses a ghost (docs/ghosts/browser.md §5).
const tokenHash = (t) => crypto.createHash('sha256').update(String(t)).digest();
export async function serveControl(gb, state) {
  if (!state) return { error: 'the control socket cannot be made: this ghost has no name and date it was made to keep it by' };
  const sockPath = SOCK_OF(state), tokPath = TOKEN_OF(state);
  try { prepareState(state); } catch (e) { return { error: e.message }; }
  const most = SOCK_MOST();
  if (Buffer.byteLength(sockPath) > most) return { error: `the control socket cannot be made: its path is ${Buffer.byteLength(sockPath)} bytes, and a socket's may be at most ${most} here` };
  const token = crypto.randomBytes(32).toString('hex');
  const want = tokenHash(token);
  const server = net.createServer((conn) => {
    let buf = '', refused = false;
    const send = (o) => { if (refused) return; try { conn.write(`${JSON.stringify(o)}\n`); } catch {} };
    const sink = (fr) => send(fr);
    conn.setEncoding('utf8');
    conn.on('data', (d) => {
      if (refused) return;
      buf += d;
      if (buf.length > 1 << 20) { conn.destroy(); return; }
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let m = null;
        try { m = JSON.parse(line); } catch {}
        if (!m || typeof m !== 'object' || typeof m.token !== 'string' || !crypto.timingSafeEqual(tokenHash(m.token), want)) {
          refused = true;
          try { conn.end(`${JSON.stringify({ ok: false, why: 'bad-token' })}\n`); } catch {}
          setTimeout(() => { try { conn.destroy(); } catch {} }, 500).unref();
          return;
        }
        handle(m).then(send, () => send({ ok: false, why: 'failed' }));
      }
    });
    conn.on('close', () => { gb.framesOff(sink).catch(() => {}); });
    conn.on('error', () => {});
    async function handle(m) {
      if (m.op === 'state') return gb.state();
      if (m.op === 'show') return gb.show(m.how);
      if (m.op === 'hide') return gb.hide();
      if (m.op === 'frames') return m.on ? gb.framesOn(sink) : gb.framesOff(sink);
      if (m.op === 'input') return gb.input(m);
      if (m.op === 'fill') return gb.fillTicket(m);
      return { ok: false, why: 'bad-op' };
    }
  });
  // `sock.` and six hex digits: no longer than control.sock, so a path that fits fits here too.
  const bindPath = path.join(state, `sock.${crypto.randomBytes(3).toString('hex')}`);
  let mine = null;
  try {
    await new Promise((res, rej) => { server.once('error', rej); server.listen(bindPath, res); });
    fs.chmodSync(bindPath, 0o600);
    fs.renameSync(bindPath, sockPath);
    const st = fs.lstatSync(sockPath);
    mine = { dev: st.dev, ino: st.ino };
  } catch (e) {
    try { server.close(); } catch {}
    try { fs.rmSync(bindPath, { force: true }); } catch {}
    return { error: `the control socket could not be made: ${e.code || e.message}` };
  }
  const ours = () => { try { const st = fs.lstatSync(sockPath); return st.dev === mine.dev && st.ino === mine.ino; } catch { return false; } };
  // The token once the path is this launch's, never before: written first, it would be read by a
  // caller whose connect still reached what the path held until now.
  try {
    const tmp = `${tokPath}.${process.pid}`;
    fs.writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, tokPath);
  } catch (e) {
    try { server.close(); } catch {}
    if (ours()) { try { fs.rmSync(sockPath, { force: true }); } catch {} }
    return { error: `the control socket's token could not be written: ${e.code || e.message}` };
  }
  const ourToken = () => { try { return fs.readFileSync(tokPath, 'utf8') === `${token}\n`; } catch { return false; } };
  return { server, close: () => {
    const sock = ours(), tok = ourToken();
    try { server.close(); } catch {}
    if (sock) { try { fs.rmSync(sockPath, { force: true }); } catch {} }
    if (tok) { try { fs.rmSync(tokPath, { force: true }); } catch {} }
  } };
}
