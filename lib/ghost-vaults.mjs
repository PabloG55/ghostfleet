// lib/ghost-vaults.mjs — A GHOST NEVER LOOKS INSIDE A PASSWORD MANAGER: which windows are one's, and the
// words it is told instead. lib/ghost-screen.mjs asks this before every call that uses a window.
//
// WHY. Use the screen shows a ghost any window, and a manager's was one like the rest: its title (which
// names the sign-in that is open), what `tree` reads in it, its picture, kept on disk with the others. A
// password that was only on the owner's screen was then in a model's context, a transcript and a file.
//
// BEFORE, NOT AFTER. A window is judged from the windows list, by its app, before the helper is asked to
// read, picture or press anything in it. What the helper then answers is judged again (the window it
// really used, the page it really found), since a window can change between the two, and an answer that
// turns out to be a manager's is dropped where it stands: never returned, kept or audited.
//
// BY THE APP, NOT BY THE TITLE. A title is written by whoever wrote the window, and a web page can call
// itself anything. The app is what the system says it is: on a Mac its bundle id, asked of macOS by the
// window's process (the helper gives the process and not the id); on Windows its program's name. An app
// that cannot be told is treated as one that could be a manager: refused, with words that say so.
//   A BROWSER is one app for every page, so its page is judged by its address where that can be read,
// and only then by its title, by the names the managers' own pages carry. docs/ghosts.md (Use the screen)
// says what that does not cover, and it must go on saying it: a list like this one is never complete.
//
// Nothing here is a setting. An Always, Use this computer and Skip permissions say what a ghost may do
// without asking, and this is asked before any of them is read.
import { execFileSync } from 'node:child_process';

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[®™©]/g, '').toLowerCase().trim();
// A program's name as it is compared: "KeePassXC.exe", "KeePassXC" and "keepassxc" are one.
const flat = (s) => fold(s).replace(/\.(exe|app)$/, '').replace(/[^a-z0-9]+/g, '');

// ── the managers ─────────────────────────────────────────────────────────────────────────────
// `ids` is how a Mac's bundle id starts, in lower case. `apps` is the program's name wherever it is seen.
// `loose` is a name another app could have too, so it counts only where the system gives no id.
export const MANAGERS = [
  { name: '1Password', ids: ['com.1password.', 'com.agilebits.'], apps: ['1password', '1password7'] },
  { name: 'Bitwarden', ids: ['com.bitwarden.', 'com.8bit.bitwarden'], apps: ['bitwarden'] },
  { name: 'LastPass', ids: ['com.lastpass.'], apps: ['lastpass'] },
  { name: 'Dashlane', ids: ['com.dashlane.'], apps: ['dashlane'] },
  { name: 'KeePass', ids: ['org.keepassxc.', 'org.keepassx.', 'com.hicknhacksoftware.macpass', 'com.markmcguill.strongbox', 'com.keepassium.', 'net.antelle.keeweb'],
    apps: ['keepass', 'keepass2', 'keepassx', 'keepassxc', 'macpass', 'strongbox', 'strongboxpro', 'keepassium', 'keepassiumpro', 'keeweb'] },
  { name: 'Proton Pass', ids: ['me.proton.pass.'], apps: ['protonpass'] },
  { name: 'NordPass', ids: ['com.nordsec.nordpass', 'com.nordpass.'], apps: ['nordpass'] },
  { name: 'Enpass', ids: ['in.sinew.'], apps: ['enpass'] },
  { name: 'Keeper', ids: ['com.callpod.keeper', 'com.keepersecurity.'], apps: ['keeperpasswordmanager'], loose: ['keeper'] },
  { name: 'RoboForm', ids: ['com.sibersystems.'], apps: ['roboform'] },
  { name: 'Zoho Vault', ids: ['com.zoho.vault'], apps: ['zohovault'] },
  { name: 'Secrets', ids: ['com.outercorner.secrets'], apps: [], loose: ['secrets'] },
  { name: 'Elpass', ids: ['app.elpass.'], apps: ['elpass'] },
  { name: 'SafeInCloud', ids: ['com.safeincloud.'], apps: ['safeincloud'] },
  { name: 'mSecure', ids: ['com.mseven.msecure'], apps: ['msecure'] },
  { name: 'Codebook', ids: ['net.zetetic.strip'], apps: [], loose: ['codebook'] },
  { name: 'Passwarden', ids: ['com.keepsolid.passwarden'], apps: ['passwarden'] },
  { name: 'Norton Password Manager', ids: ['com.symantec.nortonpasswordmanager'], apps: ['nortonpasswordmanager'] },
  { name: 'Buttercup', ids: [], apps: ['buttercup'] },
  // The systems' own.
  { name: 'Apple Passwords', ids: ['com.apple.passwords'], apps: [], loose: ['passwords', 'contrasenas'] },
  { name: 'Keychain Access', ids: ['com.apple.keychainaccess'], apps: ['keychainaccess', 'accesoallaveros'] },
  { name: 'a macOS password prompt', ids: ['com.apple.securityagent', 'com.apple.localauthentication.'], apps: ['securityagent', 'coreautha'] },
  { name: 'a Windows credential screen', ids: [], apps: ['credentialuibroker', 'logonui', 'credwiz'], loose: ['consent'] },
];
// The names an app goes by: its process, and each .app in the path it runs from, since a manager's
// helper lives inside the manager.
const namesOf = (app) => [flat(app.process), ...String(app.path || '').split('/').filter(p => /\.app$/i.test(p)).map(flat)].filter(Boolean);
// Which manager this app is, or ''. app: { process, id, path }, as the system gives them.
export function vaultApp(app = {}) {
  const id = fold(app.id), names = namesOf(app);
  const m = MANAGERS.find(x => (id && x.ids.some(p => id.startsWith(p))) || names.some(n => x.apps.includes(n) || (!id && (x.loose || []).includes(n))));
  return m ? m.name : '';
}
// A window of an app that is not a manager, and that holds passwords: the settings page macOS 14 keeps
// them in, Windows' Credential Manager, and the box an older Windows program asks for a password in,
// which that program draws itself. The app says which of its windows these are, so the title is asked only
// of the app that has one.
const PASSWORDS = new Set(['passwords', 'contrasenas']);
const MAC_KEPT = 'the passwords macOS keeps', WIN_KEPT = 'Windows Credential Manager';
function vaultWindow(app, title) {
  const id = fold(app.id), name = flat(app.process), t = fold(title);
  if (/^com\.apple\.(systempreferences|safari)$/.test(id)) return PASSWORDS.has(t) ? MAC_KEPT : '';
  if (id) return '';
  if (name === 'explorer' && /(^|\\)(credential manager|administrador de credenciales)$/.test(t)) return WIN_KEPT;
  if (name === 'rundll32' && /user names and passwords|nombres de usuario y contrasenas/.test(t)) return WIN_KEPT;
  // The app called Windows Security (the antivirus) has that title too, and asks for no password.
  if (/^(windows security|seguridad de windows)$/.test(t) && !['sechealthui', 'applicationframehost'].includes(name)) return 'a Windows credential screen';
  return '';
}

// ── a page in a browser ──────────────────────────────────────────────────────────────────────
const BROWSER_IDS = ['com.google.chrome', 'org.chromium.', 'com.brave.', 'com.microsoft.edgemac', 'com.operasoftware.', 'com.vivaldi.', 'company.thebrowser.',
  'com.apple.safari', 'org.mozilla.firefox', 'org.mozilla.nightly', 'app.zen-browser.', 'com.duckduckgo.macos', 'com.openai.atlas', 'ai.perplexity.comet', 'com.kagi.', 'org.torproject.'];
const BROWSER_APPS = new Set(['chrome', 'googlechrome', 'chromium', 'brave', 'bravebrowser', 'msedge', 'microsoftedge', 'opera', 'vivaldi', 'arc', 'dia', 'safari',
  'firefox', 'zen', 'librewolf', 'waterfox', 'duckduckgo', 'comet', 'orion', 'torbrowser', 'iexplore']);
export function isBrowser(app = {}) {
  const id = fold(app.id);
  return (!!id && BROWSER_IDS.some(p => id.startsWith(p))) || namesOf(app).some(n => BROWSER_APPS.has(n));
}
// Each manager's extension, by the id its store gives it: Chrome's (which Brave, Arc and the rest of them
// use too), then Edge's own. Firefox and Safari give an extension another address on every computer.
const EXTENSIONS = {
  '1Password': ['aeblfdkhhhdcdjpifhhbdiojplfjncoa', 'khgocmkkpikpnmmkgmdnfckapcdkgfaf', 'dppgmdbiimibapkepcbdbmkaabgiofem'],
  Bitwarden: ['nngceckbapebfimnlniiiahkandclblb', 'jbkfoedolllekgbhcbcoahefnbanhhlh'],
  LastPass: ['hdokiejnpimakedhajhdlcegeplioahd', 'bbcinlkgjjkejfdpemiealijmmooekmp'],
  Dashlane: ['fdjamakpfbbddfjaooikfcpapjohcfmg', 'gehmmocbbkpblljhkekmfhjpfbkclbph'],
  'Proton Pass': ['ghmbeldphafepmbegfdlkpapadhbakde', 'gcllgfdnfnllodcaambdaknbipemelie'],
  NordPass: ['eiaeiblijfjekdanodkjadfinkhbfgcd'],
  Keeper: ['bfogiafebfohielmmehodmfbbebbbpei', 'lfochlioelphaglamdcakfjemolpichk'],
  KeePass: ['oboonakemofpalcgghocfoadofidjkkk', 'pdffhmdngciaglkoonimfcmckehcpafo'],
  Enpass: ['kmcfomidfpdkfieipokbalgegidffkal'],
  RoboForm: ['pnlccmojcmeohlpggmfnbbiapkmbliob'],
  'Zoho Vault': ['igkpcodhieompeloncfnbekccinhapdb'],
  'Apple Passwords': ['pejdijmoenmkgeppbflobdenhhabjlaj', 'mfbcdcnpokpoajjciilocoachedjkima'],
};
// Each manager's own web vault. 1Password gives every account a name of its own under its domain, so what
// is listed there is what is NOT an account: its public pages.
const PUBLIC_1P = new Set(['www', 'support', 'blog', 'developer', 'status', 'releases', 'app-updates', 'downloads', 'cache', 'marketing', 'community', 'watchtower']);
const SITES = [
  ['1Password', (h) => { const m = /^(?:(.+)\.)?1password\.(com|eu|ca)$/.exec(h); return !!m && !!m[1] && !PUBLIC_1P.has(m[1]); }],
  ['Bitwarden', (h) => /^vault\.bitwarden\.(com|eu)$/.test(h)],
  ['LastPass', (h, p) => /^(www\.)?lastpass\.(com|eu)$/.test(h) && /^\/(vault|acctsiframe)/.test(p)],
  ['Dashlane', (h) => h === 'app.dashlane.com'],
  ['Proton Pass', (h) => h === 'pass.proton.me'],
  ['NordPass', (h) => h === 'app.nordpass.com'],
  ['Keeper', (h, p) => /^(www\.)?keepersecurity\.[a-z.]+$/.test(h) && /^\/vault/.test(p)],
  ['KeePass', (h) => h === 'app.keeweb.info'],
  ['Zoho Vault', (h) => /^vault\.zoho\.[a-z.]+$/.test(h)],
  ['RoboForm', (h) => h === 'online.roboform.com'],
  ['Google Password Manager', (h) => h === 'passwords.google.com'],
];
const BROWSER_OWN = 'the browser\'s own passwords';
// Which manager's page an address is, or ''. An address bar shows one without its https://.
export function vaultPage(address) {
  const s = String(address ?? '').trim();
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[\w.-]+:\d+(\/|$)/.test(s) ? s : `https://${s}`); } catch { return ''; }
  const host = u.hostname.toLowerCase().replace(/\.$/, ''), p = u.pathname.toLowerCase();
  if (/^https?:$/.test(u.protocol)) return (SITES.find(([, is]) => is(host, p)) || [''])[0];
  if (/extension:$/.test(u.protocol)) return (Object.entries(EXTENSIONS).find(([, ids]) => ids.includes(host)) || [''])[0];
  // The browser's own: chrome://password-manager, edge://wallet/passwords, about:logins and their like.
  if (u.protocol === 'about:') return /^logins/.test(p) ? BROWSER_OWN : '';
  if (host === 'password-manager') return BROWSER_OWN;
  return ['settings', 'wallet', 'preferences'].includes(host) && /(^|\/)passwords(\/|$)/.test(p) ? BROWSER_OWN : '';
}
// THE TITLES THEIR PAGES CARRY, each read on the page itself: a whole part of the title and never a word
// in it, so an article about one is an article. They count where the address could not be read. The last
// ones count at any address, since those are run by whoever installed them, at an address of their own.
const TITLES = { '1password': '1Password', bitwarden: 'Bitwarden', 'my lastpass vault': 'LastPass', 'lastpass vault': 'LastPass', lastpass: 'LastPass', dashlane: 'Dashlane',
  'proton pass': 'Proton Pass', nordpass: 'NordPass', enpass: 'Enpass', 'keeper vault': 'Keeper', 'keeper vault login': 'Keeper', keeweb: 'KeePass', 'zoho vault': 'Zoho Vault',
  roboform: 'RoboForm', 'google password manager': 'Google Password Manager', 'administrador de contrasenas de google': 'Google Password Manager',
  'gestor de contrasenas de google': 'Google Password Manager', 'password manager': BROWSER_OWN, passwords: BROWSER_OWN, contrasenas: BROWSER_OWN };
const ANYWHERE = { 'bitwarden web vault': 'Bitwarden', 'vaultwarden web': 'Vaultwarden', 'vaultwarden web vault': 'Vaultwarden' };
export function vaultTitle(title, { known = false } = {}) {
  for (const part of fold(title).split(/\s+[-–—·•:]\s+|\s*\|\s*/)) {
    const hit = ANYWHERE[part] || (known ? '' : Object.hasOwn(TITLES, part) ? TITLES[part] : '');
    if (hit) return hit;
  }
  return '';
}
// Every name a window can be refused by, for the audit's row: what the tool says is one of these or nothing.
export const VAULT_NAMES = new Set([...MANAGERS.map(m => m.name), ...SITES.map(([n]) => n), ...Object.values(TITLES), ...Object.values(ANYWHERE),
  MAC_KEPT, WIN_KEPT]);
// The address a window shows, out of its tree: what Windows has instead of the Mac's `page`. The page's
// own document says it, and so does the address bar, a field that is in no document. Either is enough.
export function addressesIn(elements) {
  const els = (Array.isArray(elements) ? elements : []).filter(e => e && typeof e === 'object'), out = [];
  let doc = -1;
  for (const e of els) {
    if (doc >= 0 && e.depth <= doc) doc = -1;
    const v = typeof e.value === 'string' ? e.value.trim() : '';
    if (e.type === 'Document') { if (doc < 0) { doc = e.depth; if (/^[a-z][a-z0-9+.-]*:/i.test(v)) out.push(v); } }
    else if (doc < 0 && (e.type === 'Edit' || e.type === 'ComboBox') && (/^[a-z][a-z-]*:(\/\/|logins)/i.test(v) || /^[\w-]+(\.[\w-]+)+([/:?#]|$)/.test(v))) out.push(v);
  }
  return out;
}

// ── what a Mac says of an app ────────────────────────────────────────────────────────────────
// The helper answers with a window's process and its name. Its bundle id is asked of macOS here, by that
// process, and not of the helper, whose source cannot change without the owner setting it up again.
const APPS = `function run(argv) { ObjC.import('AppKit');
  const s = (v) => { const x = ObjC.unwrap(v); return typeof x === 'string' ? x : ''; };
  return JSON.stringify(argv.map((p) => { const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(p));
    if (a.isNil()) return null;
    const u = a.bundleURL.isNil() ? a.executableURL : a.bundleURL;
    return [Number(p), s(a.bundleIdentifier), u.isNil() ? '' : s(u.path)]; }).filter(Boolean)); }`;
const RUN = { encoding: 'utf8', timeout: 5000, maxBuffer: 8 << 20, stdio: ['ignore', 'pipe', 'ignore'] };
// process -> { id, path }, for each one macOS knows. One it does not answer for is asked of `ps`, which
// gives where it runs from: a manager is still told by the .app it is in.
export function macApps(pids, { run = execFileSync } = {}) {
  const out = new Map(), ask = pids.filter(p => Number.isSafeInteger(p) && p > 0);
  if (!ask.length) return out;
  try {
    for (const [pid, id, path] of JSON.parse(String(run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', APPS, ...ask.map(String)], RUN)))) if (id || path) out.set(pid, { id, path });
  } catch {}
  const left = ask.filter(p => !out.has(p));
  if (left.length) {
    try {
      for (const l of String(run('/bin/ps', ['-ww', '-o', 'pid=,comm=', '-p', left.join(',')], RUN)).split('\n')) {
        const m = /^\s*(\d+)\s+(\/.+)$/.exec(l);
        if (m) out.set(Number(m[1]), { id: '', path: m[2] });
      }
    } catch {}
  }
  return out;
}
// Everything drawn on the screen now, a manager's quick-access panel or a password prompt with no title
// among it, which the windows list leaves out: [{ pid, process }], or null when macOS did not answer. An
// icon in the menu bar is a window too, no taller than the bar, and shows nothing of a vault.
const DRAWN = `function run() { ObjC.import('CoreGraphics');
  const l = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0)), out = [];
  for (let i = 0; i < l.count; i++) { const g = (k) => ObjC.deepUnwrap(l.objectAtIndex(i).objectForKey(k)), b = g('kCGWindowBounds') || {};
    out.push([Number(g('kCGWindowOwnerPID')), String(g('kCGWindowOwnerName') || ''), Number(g('kCGWindowAlpha')), Number(b.Height) || 0]); }
  return JSON.stringify(out); }`;
const BAR_HEIGHT = 44;
export function macDrawn({ run = execFileSync } = {}) {
  try {
    const all = JSON.parse(String(run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', DRAWN], RUN)));
    return all.length ? all.filter(([, , alpha, high]) => alpha > 0 && high > BAR_HEIGHT).map(([pid, process]) => ({ pid, process })) : null;
  } catch { return null; }
}

// ── what the ghost is told ───────────────────────────────────────────────────────────────────
const INSTEAD = 'Do not try another way to it: ask the owner in one line to do that step themselves, and never ask them for a password.';
export function vaultWords(v) {
  if (v.hidden) {
    return 'Which page that browser window shows could not be read, so it could be a password manager\'s and no picture of it was taken. A window that is fully covered says no page: '
      + 'ask the person in one line to let a part of it show, or call open with the page\'s address, for a window of your own. Never ask for their mouse for this.';
  }
  if (v.unknown) {
    return 'Which app that window belongs to could not be told, so it could be a password manager\'s, and a ghost never looks inside one. Nothing in it was read, pictured or pressed. '
      + 'Try once more, with the window\'s handle; if it is the same again, ask the owner in one line to do that step themselves.';
  }
  const what = v.page ? `That window shows a password manager's page (${v.vault})` : `That window is a password manager's (${v.vault})`;
  return `${what}, and a ghost never looks inside one, whatever the owner has allowed. Nothing in it was read, pictured or pressed. ${INSTEAD}`;
}
export const screenVaultWords = (v) => (v.unknown
  ? 'Which apps are on the screen could not all be told, and one could be a password manager, so no picture of the whole screen was taken. Look at one window instead, by its handle.'
  : `A password manager (${v.vault}) is on the screen, and a ghost never looks inside one, so no picture was taken that could show it. Look at one window that it does not cover, by its handle, or ask the owner in one line to close it.`);
export const addressVaultWords = (name) => `That address is a password manager's (${name}), and a ghost never looks inside one, so it was not opened. ${INSTEAD}`;

// ── the check itself, for one screen ─────────────────────────────────────────────────────────
// How long the address read out of a Windows browser's tree is good for, while its title stays the same.
const ADDRESS_MS = 10000;
export class Vaults {
  // request(op, args): the helper's; mac(): whether it is a Mac's; apps and drawn: macApps and macDrawn.
  constructor({ request, mac, now = () => Date.now(), apps = macApps, drawn = macDrawn }) {
    this.request = request; this.mac = mac; this.now = now; this.lookup = apps; this.drawn = drawn;
    this.apps = new Map();
    // By a browser window's handle, with the title each was read under: the addresses it showed, and the
    // manager whose page it was on, which the windows list goes by.
    this.pages = new Map(); this.seen = new Map();
  }
  key(w) { return `${w.pid}\0${w.process || ''}`; }
  async know(ws) {
    if (!this.mac()) return;
    for (let i = 0; i < 2; i++) {
      const ask = ws.filter(w => w.pid && !this.apps.has(this.key(w)));
      if (!ask.length) return;
      let got = null;
      try { got = await this.lookup([...new Set(ask.map(w => w.pid))]); } catch {}
      for (const w of ask) { const a = got && got.get(w.pid); if (a && (a.id || a.path)) this.apps.set(this.key(w), a); }
    }
  }
  // null: it cannot be told which app this is.
  appOf(w) {
    if (!this.mac()) return w.process ? { process: w.process, id: '', path: '' } : null;
    const a = this.apps.get(this.key(w));
    return a ? { process: w.process || '', ...a } : null;
  }
  // The pages a browser's window shows now, or [] when they cannot be read. A Mac's helper says it for the
  // asking; on Windows it is read out of the window's tree, which costs more and so is kept a moment.
  async address(w) {
    const was = this.pages.get(w.handle);
    if (!this.mac() && was && was.title === w.title && this.now() - was.at < ADDRESS_MS) return was.urls;
    const r = await this.request(this.mac() ? 'page' : 'tree', { handle: w.handle, ...(this.mac() ? {} : { depth: 12, max: 300 }) });
    const urls = !r || !r.ok ? [] : this.mac() ? [r.page?.url].filter(Boolean) : addressesIn(r.elements);
    // Covered since it was read, and still under the title it had then: still that page. A window on another
    // site has another title, so what is not known stays not known.
    if (!urls.length && was && was.title === w.title && was.urls.length) return was.urls;
    this.pages.set(w.handle, { at: this.now(), title: w.title, urls });
    return urls;
  }
  // What one window is: null (not a manager's), { vault, page? }, or { unknown }. `urls` is what an answer
  // of the helper's already says it shows; without it a browser is asked, unless `shallow`. `picture`: it is
  // for one, and a Mac's browser that does not say its page is { hidden }. Fully covered, a browser gives no
  // page to read or press but can still be pictured, with whatever it last drew.
  async judge(w, { urls = null, shallow = false, picture = false } = {}) {
    const app = this.appOf(w), named = vaultApp(app || { process: w.process });
    if (named) return { vault: named };
    if (!app) return { unknown: true };
    const own = vaultWindow(app, w.title);
    if (own) return { vault: own };
    const browser = isBrowser(app), at = urls || (browser && !shallow ? await this.address(w) : []);
    const vault = at.map(vaultPage).find(Boolean) || (browser ? vaultTitle(w.title, { known: at.length > 0 }) : '');
    if (vault) { this.seen.set(w.handle, { title: w.title, vault }); return { vault, page: true }; }
    const was = this.seen.get(w.handle);
    if (at.length) this.seen.delete(w.handle);
    if (picture && browser && this.mac() && !at.length) return { hidden: true };
    return shallow && was && was.title === w.title ? { vault: was.vault, page: true } : null;
  }
  // One window of the windows list, before anything is asked of it.
  async window(w, o) { await this.know([w]); return this.judge(w, o); }
  // An answer of the helper's, before anything of it goes further: the window it used and what it found.
  // One that says nothing of the page (a press on the browser's own buttons) goes by what was just read.
  async answer(r) {
    if (!r || !r.window) return null;
    await this.know([r.window]);
    const was = this.pages.get(r.window.handle);
    let urls = [r.page?.url, ...(Array.isArray(r.page?.frames) ? r.page.frames : [])].filter(Boolean);
    if (!urls.length && !this.mac() && r.elements) urls = addressesIn(r.elements);
    if (!urls.length && was && was.title === r.window.title) urls = was.urls;
    return this.judge(r.window, { urls });
  }
  // The windows as the ghost may be told of them: a manager's keeps its handle, its program, its size and
  // place, and loses its title (`veil` is said in its stead). No page is asked for: that wakes a browser.
  async veil(ws) {
    await this.know(ws);
    const out = [];
    for (const w of ws) {
      const v = await this.judge(w, { shallow: true });
      out.push(v ? { ...w, title: '', veil: v.unknown ? 'an app that could not be told, so its title is not given' : `a password manager's ${v.page ? 'page' : 'window'}, which a ghost never looks inside` } : w);
    }
    return out;
  }
  // What a picture of the whole screen would show of a manager.
  async onScreen(ws) {
    await this.know(ws);
    for (const w of ws.filter(x => !x.minimized)) { const v = await this.judge(w); if (v) return v; }
    if (!this.mac()) return null;
    const drawn = await this.drawn();
    if (!drawn) return { unknown: true };
    await this.know(drawn);
    for (const d of drawn) { const vault = vaultApp(this.appOf(d) || { process: d.process }); if (vault) return { vault }; }
    return null;
  }
  // A manager's window lying over this one. Only Windows needs it: a Mac's picture is of that window
  // alone, while Windows', when a window will not draw itself, is the screen where it stands.
  async over(w, ws) {
    if (this.mac() || !Array.isArray(w.rect)) return null;
    const [x, y, wide, high] = w.rect;
    for (const o of ws) {
      if (o.handle === w.handle || o.minimized || !Array.isArray(o.rect)) continue;
      const [a, b, c, d] = o.rect;
      if (a >= x + wide || a + c <= x || b >= y + high || b + d <= y) continue;
      const v = await this.judge(o, { shallow: true });
      if (v) return v;
    }
    return null;
  }
}
