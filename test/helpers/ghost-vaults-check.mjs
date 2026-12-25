// test/helpers/ghost-vaults-check.mjs — a ghost never looks inside a password manager
// (lib/ghost-vaults.mjs, asked by lib/ghost-screen.mjs before every call that uses a window).
//
// The windows, the helper and macOS's answers are made up: no password manager is opened, and no window.
// Whatever the made-up helper reads out of a window says SECRET, so one row can ask of everything that
// left the tool (its answers, what it told the server, the pictures it keeps) that none of it is there.
// And each row that refuses has one beside it that does not: a check that refuses every window would pass
// the first half alone.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows; #NA is a
// question that does not arise on this machine, with why.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Screen } from '../../lib/ghost-screen.mjs';
import * as V from '../../lib/ghost-vaults.mjs';

const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const tmp = fs.mkdtempSync(path.join(under, 'vaults-'));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const na = (n, why) => rows.push(['#NA', n, why].join('\x1f'));
const words = (r) => (r.content || []).map(c => c.text || '').join(' ');
const INSIDE = 'SECRET hunter2', TITLE = 'SECRET Acme Bank sign-in';

// A desk of windows. Each: { app (its name), id, path, title, url, frames, minimized, rect }.
const app = (process, id, o = {}) => ({ process, id, path: '', title: TITLE, rect: [0, 0, 800, 600], ...o });
const NOTES = app('Notes', 'com.example.notes', { title: 'Groceries' });
const CHROME = (url, title = 'A page', o = {}) => app('Google Chrome', 'com.google.Chrome', { title, url, ...o });
let desks = 0;
function desk(windows, { mac = true, front = 0, plan = {}, apps, drawn = async () => [], grant = false, says = async () => ({ verdict: 'allow', by: 'always' }) } = {}) {
  const ws = windows.map((w, i) => ({ handle: 100 + i, pid: 1000 + i, minimized: false, ...w }));
  const info = (w) => ({ handle: w.handle, pid: w.pid, process: w.process, title: w.title, minimized: w.minimized, rect: w.rect });
  const d = { ws, sent: [], asked: [], did: [], looked: 0, shots: path.join(tmp, `shots-${++desks}`) };
  const find = (a) => ws.find(w => w.handle === a.handle) || (a.window ? ws.find(w => w.title.toLowerCase().includes(String(a.window).toLowerCase())) : ws[front]);
  const pageOf = (w) => (w.url ? { page: { url: w.url, title: w.title, frames: w.frames || [] } } : {});
  const bar = (w) => (w.url ? [{ depth: 2, type: 'Edit', name: 'Address and search bar', value: w.url.replace(/^https:\/\//, '') }] : []);
  d.helper = {
    running: true, close() {},
    async request(op, a = {}) {
      d.sent.push(op === 'bg' ? `bg:${a.route}` : op === 'tree' && a.max === 1 ? 'whose' : op);
      const own = plan[op] && plan[op](a, d);
      if (own) return own;
      if (op === 'hello') return { ok: true, platform: mac ? 'mac' : 'win', interactive: true };
      if (op === 'state') return { ok: true, watching: true, mode: grant ? 'foreground' : 'background', ...(mac ? { front: { pid: ws[front]?.pid, process: ws[front]?.process } } : {}) };
      if (op === 'windows') return { ok: true, windows: ws.filter(w => w.title).map(info), foreground: ws[front]?.handle };
      const w = a.whole ? null : find(a);
      if (op === 'look') return { ok: true, png: Buffer.from(INSIDE).toString('base64'), width: 8, height: 6, origin: [0, 0], scale: 1, ...(w ? { window: info(w), ...(mac ? pageOf(w) : {}) } : {}) };
      if (op === 'page') return { ok: true, window: info(w), shown: !!w.url, ...pageOf(w) };
      if (op === 'tree') {
        return { ok: true, window: info(w), ...(mac ? pageOf(w) : {}),
          elements: [{ depth: 0, type: 'Window', name: w.title }, ...(a.max === 1 ? [] : [...(mac ? [] : bar(w)), ...(w.tabs || []).map(name => ({ depth: 2, type: 'TabItem', name })), { depth: 1, type: 'Text', name: INSIDE }])] };
      }
      if (op === 'resolve') return { ok: true, target: { name: a.name || INSIDE, type: 'Button', enabled: true, runtimeId: '1' }, point: [5, 5], window: info(w), ...(mac ? pageOf(w) : {}) };
      if (op === 'focused') return { ok: true, target: { name: INSIDE, type: 'Edit', editable: true, enabled: true, runtimeId: '2' }, window: info(w), ...(mac ? pageOf(w) : {}) };
      if (op === 'bg') { d.did.push(a.route); return { ok: true, result: 'done' }; }
      if (op === 'click' || op === 'type') { d.did.push(op); return { ok: true }; }
      return { ok: true, window: w ? info(w) : undefined };
    },
  };
  d.s = new Screen({ helper: d.helper, check: async (q) => { d.asked.push(q); return says(q); }, shots: d.shots, signedIn: () => true, locked: () => false, drawn,
    apps: apps || (async (pids) => new Map(ws.filter(w => pids.includes(w.pid) && (w.id || w.path)).map(w => [w.pid, { id: w.id, path: w.path }]))) });
  if (grant) d.s.grant = { process: 'any', by: 'once' };
  d.call = async (tool, a = {}) => { d.sent.splice(0); d.asked.splice(0); const r = await d.s.call(tool, a); d.said = `${d.said || ''}${JSON.stringify(r)}`; return r; };
  // Anything of a window's that left the tool.
  d.leaked = () => {
    const kept = fs.existsSync(d.shots) ? fs.readdirSync(d.shots) : [];
    return [...(/SECRET/.test(d.said || '') || (d.said || '').includes(Buffer.from(INSIDE).toString('base64')) ? ['answer'] : []), ...(/SECRET/.test(JSON.stringify(d.asked)) ? ['server'] : []), ...(kept.length ? ['picture'] : [])];
  };
  return d;
}
const refusedFor = (r) => r.isError === true && /ghost never looks inside one/.test(words(r));
const READS = new Set(['look', 'tree', 'resolve', 'focused', 'focus', 'strip']);
const touched = (d) => d.sent.filter(op => READS.has(op) || op.startsWith('bg:') || op === 'click' || op === 'type');
const VERBS = { look: {}, tree: {}, focus: {}, click: { name: 'Copy' }, type: { name: 'Search', text: 'acme' }, watch: { reason: 'x', gone: 'Copy' } };

// ── every verb, every way of naming the window ───────────────────────────────────────────────
for (const mac of [true, false]) {
  const where = mac ? 'a Mac' : 'Windows';
  const vault = mac ? app('1Password', 'com.1password.1password') : app('1Password', '');
  const got = [], ran = [];
  for (const [tool, a] of Object.entries(VERBS)) for (const by of [{ handle: 101 }, { window: 'acme bank' }, ...(['tree', 'click', 'type'].includes(tool) ? [{}] : [])]) {
    const d = desk([NOTES, vault], { mac, front: 1 }); d.s.watcher = { start: async () => { d.sent.push('look'); return { ok: true }; } };
    const r = await d.call(tool, { ...a, ...by });
    if (!refusedFor(r) || touched(d).length || d.leaked().length || d.asked.some(q => q.vault !== '1Password' || q.window || q.target)) got.push([tool, by, words(r).slice(0, 80), touched(d), d.leaked(), d.asked]);
    const e = desk([NOTES, vault], { mac, front: 0 }); e.s.watcher = { start: async () => ({ ok: true, minutes: 1 }) };
    if ((await e.call(tool, { ...a, ...(Object.keys(by).length ? { handle: 100 } : {}) })).isError) ran.push([tool, by]);
  }
  is(`on ${where}, a password manager's window is refused to look, tree, focus, click, type and watch, by its handle, by its title and as the one in front: before the helper reads, pictures or presses, and the server is told only which one`, [], got);
  is('… and the window beside it is used by every one of them as before', [], ran);
}
{
  const d = desk([NOTES, app('Bitwarden', 'com.bitwarden.desktop')]);
  const t = words(await d.call('look', { handle: 101 }));
  is('the ghost is told why, that nothing was done, and to ask the owner instead, never for a password', [true, true, true, true],
     [/password manager's \(Bitwarden\)/.test(t), /Nothing in it was read, pictured or pressed/.test(t), /ask the owner in one line to do that step themselves/.test(t), /never ask them for a password/.test(t)]);
  const l = words(await d.call('windows'));
  is('the windows list says one is there, with its handle and program, and not its title; the others as before', [true, true, []],
     [/- handle 101: a password manager's window, which a ghost never looks inside \(Bitwarden\), 800×600 at 0,0/.test(l), /- handle 100: "Groceries" \(Notes\)/.test(l), d.leaked()]);
}

{
  // Words that fit two windows, one of them a manager's: the question back lists both and names one.
  for (const mac of [true, false]) {
    const plan = { tree: (a, d) => (a.handle || a.max === 1 ? null : { ok: false, error: 'ambiguous', text: 'more than one window has "acme" in its title', windows: d.ws.map(w => (mac ? w.title : { handle: w.handle, title: w.title, process: w.process, rect: w.rect })) }) };
    const d = desk([app('Notes', 'com.example.notes', { title: 'Acme orders' }), app('KeePassXC', 'org.keepassxc.keepassxc')], { mac, plan });
    const t = words(await d.call('tree', { window: 'acme' }));
    is(`words that fit two windows, one a manager's, are asked back about with the manager's title left out, on ${mac ? 'a Mac' : 'Windows'}`, [true, true, []], [/handle 100: "Acme orders"/.test(t), /handle 101: a password manager's window/.test(t), d.leaked()]);
  }
}

// ── which apps ───────────────────────────────────────────────────────────────────────────────
// Told by the id, whatever the app calls itself and its window.
const quiet = { title: 'Untitled' };
const vaultsOn = async (list, mac) => { const out = []; for (const w of list) { const d = desk([w], { mac }); if (!refusedFor(await d.call('look', { handle: 100 }))) out.push(w.id || w.process); } return out; };
is('on a Mac each is told by its bundle id, under any name and title: 1Password, Bitwarden, LastPass, Dashlane, the KeePass family, Proton Pass, NordPass, Enpass, Keeper, Passwords, Keychain Access, the system\'s password prompts', [],
   await vaultsOn(['com.1password.1password', 'com.agilebits.onepassword7', 'com.bitwarden.desktop', 'com.lastpass.LastPass', 'com.lastpass.lastpassmacdesktop', 'com.dashlane.dashlanephonefinal', 'org.keepassxc.keepassxc', 'com.hicknhacksoftware.MacPass',
     'com.markmcguill.strongbox.mac', 'com.keepassium.ios', 'me.proton.pass.electron', 'com.nordsec.nordpass', 'in.sinew.Enpass-Desktop', 'com.callpod.keepermac.lite', 'com.keepersecurity.passwordmanager', 'com.apple.Passwords', 'com.apple.keychainaccess',
     'com.apple.SecurityAgent', 'com.apple.LocalAuthentication.UIAgent', 'com.sibersystems.RoboFormMac'].map(id => app('Untitled', id, quiet)), true));
is('on Windows by the program: each of them, and the screens that ask for the PC\'s own password', [],
   await vaultsOn(['1Password', 'Bitwarden', 'LastPass', 'Dashlane', 'KeePass', 'KeePassXC', 'Proton Pass', 'ProtonPass', 'NordPass', 'Enpass', 'keeperpasswordmanager', 'CredentialUIBroker', 'consent', 'LogonUI', 'credwiz'].map(p => app(p, '', quiet)), false));
is('… and by the window, for a program that has others: Credential Manager in Control Panel, saved names and passwords, a program\'s own Windows Security box', [],
   await vaultsOn([app('explorer', '', { title: 'Control Panel\\User Accounts\\Credential Manager' }), app('explorer', '', { title: 'Administrador de credenciales' }), app('rundll32', '', { title: 'Stored User Names and Passwords' }), app('mstsc', '', { title: 'Windows Security' })], false));
const NOT = { mac: [app('Notes', 'com.example.notes', { title: '1Password recovery steps' }), app('Keynote', 'com.apple.iWork.Keynote', quiet), app('System Settings', 'com.apple.systempreferences', { title: 'Wi-Fi' }), app('Secrets', 'com.example.secrets', quiet), app('Passport', 'com.example.passport', quiet)],
              win: [app('notepad', '', { title: 'Bitwarden - Notepad' }), app('explorer', '', { title: 'Documents' }), app('SecHealthUI', '', { title: 'Windows Security' }), app('KeepassiumLike', '', quiet)] };
const opened = async (list, mac) => { const out = []; for (const w of list) { const d = desk([w], { mac }); const r = await d.call('tree', { handle: 100 }); if (r.isError) out.push([w.process, w.title]); } return out; };
is('a window whose title names one is not one: notes about it, another app of a like name, another page of System Settings, the antivirus', [[], []], [await opened(NOT.mac, true), await opened(NOT.win, false)]);

// ── an app that cannot be told ───────────────────────────────────────────────────────────────
{
  const got = [];
  for (const [why, mac, o] of [['macOS did not answer', true, { apps: async () => { throw new Error('timeout'); } }], ['macOS does not know it', true, { apps: async () => new Map() }], ['Windows gives no program', false, {}]]) {
    for (const [tool, a] of Object.entries(VERBS)) {
      const d = desk([app(mac ? 'Untitled' : '', '')], { mac, ...o }); d.s.watcher = { start: async () => ({ ok: true }) };
      const r = await d.call(tool, { ...a, handle: 100 });
      if (!r.isError || !/could not be told/.test(words(r)) || touched(d).length || d.leaked().length) got.push([why, tool, words(r).slice(0, 80)]);
    }
    const d = desk([app(mac ? 'Untitled' : '', '')], { mac, ...o });
    const l = words(await d.call('windows'));
    if (d.leaked().length || !/an app that could not be told, so its title is not given/.test(l)) got.push([why, 'windows', l]);
  }
  is('an app that cannot be told is refused as one that could be a manager, on both systems, and its title is not listed', [], got);
  let n = 0;
  const d = desk([NOTES], { apps: async (pids) => (++n < 3 ? new Map() : new Map(pids.map(p => [p, { id: 'com.example.notes', path: '' }]))) });
  const a = await d.call('tree', { handle: 100 }), b = await d.call('tree', { handle: 100 }), c = await d.call('tree', { handle: 100 });
  is('… and is asked about again on the next call, then known for good: macOS is not asked each time', [true, false, false, 3], [a.isError === true, b.isError === true, c.isError === true, n]);
  // macOS's own list first, then where the process runs from.
  const run = (file, args) => { if (/osascript/.test(file)) return JSON.stringify([[41, 'com.example.notes', '/Applications/Notes.app']]); return args.at(-1) === '42,43' ? '   42 /Applications/1Password.app/Contents/Library/Helper.app/Contents/MacOS/Helper\n   43 /usr/local/bin/tool\n' : ''; };
  const m = V.macApps([41, 42, 43], { run });
  is('a process macOS has no app for is told by where it runs from: a helper inside a manager is the manager', ['', '1Password', ''], [41, 42, 43].map(p => V.vaultApp({ process: 'x', ...m.get(p) })));
}

// ── the window changed between the list and the helper's answer ──────────────────────────────
{
  const got = [], turned = { process: 'LastPass', pid: 2000, handle: 100, title: TITLE, minimized: false };
  for (const [tool, op, a] of [['look', 'look', {}], ['tree', 'tree', {}], ['click', 'resolve', { name: 'Copy' }], ['type', 'resolve', { name: 'Search', text: 'x' }], ['type', 'focused', { text: 'x' }]]) {
    const full = { look: { png: Buffer.from(INSIDE).toString('base64'), width: 8, height: 6, origin: [0, 0], scale: 1 }, tree: { elements: [{ depth: 1, type: 'Text', name: INSIDE }] } }[op] || { target: { name: INSIDE, type: 'Button', enabled: true, editable: true, runtimeId: '1' }, point: [1, 1] };
    const d = desk([NOTES], { plan: { [op]: () => ({ ok: true, window: turned, ...full }) }, apps: async (pids) => new Map(pids.map(p => [p, { id: p === 2000 ? 'com.lastpass.LastPass' : 'com.example.notes', path: '' }])) });
    const r = await d.call(tool, { ...a, handle: 100 });
    if (!refusedFor(r) || d.did.length || d.leaked().length) got.push([tool, op, words(r).slice(0, 80), d.did, d.leaked()]);
  }
  is('a window that turns out to be a manager\'s in the helper\'s answer: none of it is said, kept as a picture or pressed', [], got);
}

// ── a page in a browser ──────────────────────────────────────────────────────────────────────
const VAULTS = ['https://my.1password.com/app', 'https://acme.1password.eu/vaults/all', 'https://vault.bitwarden.com/#/vault', 'https://vault.bitwarden.eu/', 'https://lastpass.com/vault/', 'https://app.dashlane.com/logins', 'https://pass.proton.me/u/0/',
  'https://app.nordpass.com/passwords', 'https://keepersecurity.com/vault/', 'https://keepersecurity.eu/vault/', 'https://app.keeweb.info/', 'https://passwords.google.com/', 'https://vault.zoho.com/', 'chrome://password-manager/passwords', 'chrome://settings/passwords',
  'edge://wallet/passwords', 'edge://settings/autofill/passwords', 'brave://password-manager/passwords', 'about:logins', 'chrome-extension://nngceckbapebfimnlniiiahkandclblb/popup/index.html', 'chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/popup/index.html'];
const PAGES = ['https://1password.com/pricing', 'https://support.1password.com/', 'https://bitwarden.com/help/', 'https://www.lastpass.com/pricing', 'https://proton.me/pass', 'https://acme.example/vault', 'https://acme.example/blog/1password.com', 'https://my.1password.com.acme.example/',
  'https://myaccount.google.com/', 'chrome://settings/', 'chrome://extensions/', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/popup.html', 'about:blank'];
for (const mac of [true, false]) {
  const go = async (url, tool, a) => { const w = mac ? CHROME(url) : app('chrome', '', { title: 'A page', url }); const d = desk([NOTES, w], { mac, front: 1 }); const r = await d.call(tool, { ...a, handle: 101 }); return { r, d }; };
  const missed = [], over = [];
  for (const u of VAULTS) for (const [tool, a] of [['look', {}], ['click', { name: 'Copy' }], ['tree', {}]]) { const { r, d } = await go(u, tool, a); if (!refusedFor(r) || d.did.length || d.leaked().length) missed.push([u, tool]); }
  for (const u of PAGES) { const { r } = await go(u, 'look', {}); if (r.isError) over.push([u, words(r).slice(0, 60)]); }
  is(`${mac ? 'on a Mac' : 'on Windows, by its address bar,'} a manager's web vault, a browser's own password page and an extension's page are told by the address`, [], missed);
  is('… and their public pages, an address that only mentions one, and another extension are not', [], over);
}
{
  const refusedAt = async (w, o) => refusedFor(await desk([w], o).call('tree', { handle: 100 }));
  is('with no address to read, by the title their own page carries, whole; an article about one is an article', [true, true, true, true, false, false],
     [await refusedAt(CHROME('', 'Bitwarden Web vault - Google Chrome')), await refusedAt(CHROME('', 'My LastPass Vault')), await refusedAt(app('firefox', '', { title: 'Passwords — Mozilla Firefox' }), { mac: false }), await refusedAt(CHROME('', 'Acme Bank | 1Password')),
      await refusedAt(CHROME('', 'Is 1Password safe? - Acme Blog')), await refusedAt(CHROME('', 'Passwords and you - Acme Blog'))]);
  is('… a page with an address of its own is not refused for calling itself 1Password, and a vault someone runs themselves is, at any address', [false, true, true],
     [await refusedAt(CHROME('https://acme.example/1password', '1Password')), await refusedAt(CHROME('https://vault.acme.example/', 'Bitwarden Web vault')), await refusedAt(CHROME('https://acme.example/pw', 'Vaultwarden Web'))]);
  const h = desk([CHROME('', 'Acme')]), look = await h.call('look', { handle: 100 }), kept = h.leaked(), was = h.sent.includes('look');
  is('… and a Mac\'s browser that does not say its page is not pictured, since a covered one is drawn as it last was; what it does say of itself is read', [true, true, [], false, false],
     [look.isError === true, /could not be read, so it could be a password manager's/.test(words(look)), kept, was, (await h.call('tree', { handle: 100 })).isError === true]);
  const c = desk([CHROME('https://acme.example/', 'Acme')]); await c.call('tree', { handle: 100 }); c.ws[0].url = '';
  const same = (await c.call('look', { handle: 100 })).isError === true; c.ws[0].title = 'Somewhere else';
  is('… unless it was read before it was covered and has the title it had then: it goes on being pictured, and not once the title is another', [false, true], [same, (await c.call('look', { handle: 100 })).isError === true]);
  const f = desk([CHROME('https://acme.example/login', 'Sign in', { frames: ['chrome-extension://nngceckbapebfimnlniiiahkandclblb/overlay/menu.html'] })]);
  is('a manager\'s own frame inside another page (its list under a sign-in field) is not pressed', [true, []], [refusedFor(await f.call('click', { name: 'Copy', handle: 100 })), f.did]);
  const d = desk([CHROME('https://my.1password.com/app', TITLE), CHROME('https://acme.example/', 'Acme')]);
  await d.call('look', { handle: 100 }); d.said = '';
  const l = words(await d.call('windows'));
  is('a browser window once seen on one keeps its title out of the list while it is the same, and the list asks no page of any browser', [true, [], []], [/handle 100: a password manager's page/.test(l), d.leaked(), d.sent.filter(op => op === 'page' || op === 'tree')]);
  d.ws[0].url = 'https://acme.example/orders'; d.ws[0].title = 'Orders';
  is('… and is used again once it has moved on', false, (await d.call('tree', { handle: 100 })).isError === true);
  const t = desk([CHROME('https://acme.example/', 'Acme', { tabs: ['Acme', 'SECRET | 1Password'] })]);
  t.helper.request = ((was) => async (op, a) => { const r = await was(op, a); if (op === 'tree') r.elements = r.elements.filter(e => e.name !== INSIDE); return r; })(t.helper.request);
  const tw = words(await t.call('tree', { handle: 100 }));
  is('another tab on one is named as that and not by its title', [true, []], [/TabItem \(a password manager's tab\)/.test(tw) && /TabItem "Acme"/.test(tw), t.leaked()]);
}
{
  // The page moved on between a look and the click at a point of it.
  const d = desk([CHROME('https://acme.example/', 'Acme')]);
  await d.call('look', { handle: 100 }); d.said = ''; fs.rmSync(d.shots, { recursive: true });
  d.ws[0].url = 'https://my.1password.com/app';
  is('a click at a point of a picture is refused once that window shows a vault', [true, [], []], [refusedFor(await d.call('click', { x: 1, y: 1 })), touched(d), d.leaked()]);
}

// ── the whole screen, and a window lying over another ────────────────────────────────────────
{
  const VAULT = app('Bitwarden', 'com.bitwarden.desktop'), whole = async (ws, o) => { const d = desk(ws, { grant: true, ...o }); const r = await d.call('look'); return [r.isError === true, touched(d).length + d.leaked().length > 0]; };
  is('a picture of the whole screen is not taken while a manager is on it, on either system; with it minimized or gone it is', [[true, false], [true, false], [false, true], [false, true]],
     [await whole([NOTES, VAULT]), await whole([app('notepad', ''), app('Bitwarden', '')], { mac: false }), await whole([NOTES, { ...VAULT, minimized: true }]), await whole([NOTES])]);
  is('… nor with a vault in a browser window, a manager\'s panel that no list has, or when what is drawn cannot be told', [[true, false], [true, false], [true, false]],
     [await whole([NOTES, CHROME('https://my.1password.com/app')]), await whole([NOTES], { drawn: async () => [{ pid: 5, process: '1Password' }] }), await whole([NOTES], { drawn: async () => null })]);
  const run = () => JSON.stringify([[5, '1Password', 1, 24], [6, 'Notes', 1, 600], [7, 'Bitwarden', 0, 500]]);
  is('… and a manager\'s icon in the menu bar, or a window of one that is not shown, is not one on the screen', [{ pid: 6, process: 'Notes' }], V.macDrawn({ run }));
  const over = async (rect, o) => { const d = desk([app('notepad', '', { title: 'Groceries' }), app('KeePass', '', { rect })], { mac: false, ...o }); const r = await d.call('look', { handle: 100 }); return [r.isError === true, d.leaked().includes('picture')]; };
  is('on Windows, with the person\'s mouse, a window a manager lies over is not pictured (its picture can be the screen\'s); beside it, or in the background, it is', [[true, false], [false, true], [false, true]],
     [await over([700, 500, 300, 300], { grant: true }), await over([900, 0, 300, 300], { grant: true }), await over([700, 500, 300, 300], {})]);
}

// ── open, and a watch ────────────────────────────────────────────────────────────────────────
{
  const started = [];
  const opens = (lands) => {
    const d = desk([NOTES]);
    d.s.opener = { choose: () => ({ one: { name: 'Chrome', app: 'Google Chrome', profile: 'work', domain: '' } }), remember() {},
      start: async (_, url) => { started.push(url); d.ws.push({ handle: 150, pid: 1050, minimized: false, ...CHROME(lands, TITLE) }); return null; } };
    d.s.sleep = async () => {};
    return d;
  };
  const a = opens('https://my.1password.com/app'), ra = await a.call('open', { url: 'https://my.1password.com/app' });
  is('open does not open a vault\'s address, and does not ask the owner whether it may', [true, [], [{ vault: '1Password', action: 'open' }]], [refusedFor(ra), started, a.asked]);
  const b = opens('https://vault.bitwarden.com/#/login'), rb = await b.call('open', { url: 'https://acme.example/go' });
  is('… and one that leads to a vault is refused there: the page is not named, and the window is not the ghost\'s to use', [true, true, []], [refusedFor(rb), refusedFor(await b.call('tree', { handle: 150 })), b.leaked()]);
  const w = desk([CHROME('https://acme.example/apply', 'Apply')]);
  const at = { id: 'aaaaaaaaaaaa', handle: 100 };
  const first = await w.s.watchLook(at, { sure: true, first: true });
  w.ws[0].url = 'https://my.1password.com/app'; w.ws[0].title = TITLE;
  const then = await w.s.watchLook(at, { sure: true });
  w.sent.splice(0);
  const again = await w.s.watchLook(at, { sure: true });
  is('a page the owner has a step in that turns into their vault: nothing of it is taken for the page moving on, and it is not read again while it is one', [true, ['unknown'], ['unknown'], false],
     [!!first.facts, Object.keys(then), Object.keys(again), w.sent.includes('tree')]);
}

// ── what the owner allowed before, and what they are asked ───────────────────────────────────
{
  const d = desk([app('Dashlane', 'com.dashlane.dashlanephonefinal')], { grant: true, says: async () => ({ verdict: 'allow', by: 'always' }) });
  const all = [];
  for (const [tool, a] of Object.entries(VERBS)) { d.s.watcher = { start: async () => ({ ok: true }) }; all.push(refusedFor(await d.call(tool, { ...a, handle: 100 })) && d.asked.every(q => 'vault' in q) && !d.did.length); }
  is('an Always, the person\'s mouse in hand and a server that says yes to everything open none: the guard is never asked, so no box asks the owner either', Array(6).fill(true), all);
  const p = desk([app('Dashlane', 'com.dashlane.dashlanephonefinal')], { says: async () => { throw new Error('ECONNREFUSED'); } });
  is('… and it is refused the same with no server to tell', true, refusedFor(await p.call('look', { handle: 100 })));
}

// ── macOS itself, asked of this Mac ──────────────────────────────────────────────────────────
const REAL = 'macOS names a real app by its process (Finder), and a process that is no app (launchd) by where it runs from';
if (process.platform !== 'darwin') na(REAL, 'only a Mac has it');
else {
  let finder = 0;
  try { finder = Number(execFileSync('/usr/bin/pgrep', ['-x', 'Finder'], { encoding: 'utf8' }).trim().split('\n')[0]); } catch {}
  if (!finder) na(REAL, 'no Finder runs here: nobody is signed in at this Mac');
  else {
    const m = V.macApps([finder, 1]);
    is(REAL, ['com.apple.finder', { id: '', path: '/sbin/launchd' }], [m.get(finder)?.id, m.get(1)]);
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(rows.join('\n'));
process.exit(0);
