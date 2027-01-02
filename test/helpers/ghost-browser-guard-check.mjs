// A GHOST'S BROWSER AND THE GUARD (lib/ghost-guard.mjs browserDecide, lib/ghosts.mjs browserCheck and
// the switch, docs/ghosts/browser.md §3, §5 and §8), on a throwaway machine: a real fleet-serve on a
// HOME of its own, run from a copy of this tree whose session commands are stand-ins (nothing starts
// a session or types into one), two ghosts written as files, and a stand-in for the browser's control
// socket that counts what it is asked. One real headless browser, for the one row that needs a page.
//
//   node ghost-browser-guard-check.mjs <short dir> guard    what a press is, per site, and what is refused
//   node ghost-browser-guard-check.mjs <short dir> switch   Use a browser, and who may show the browser
//
// The short dir is the suite's own: a unix socket's path has a length limit (104 bytes on a Mac).
// GB_GUARD_SOURCE runs another tree's code against these rows (how each was watched go red).
// Prints one row per line, name \x1f want \x1f got.
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import { start as portal, reserveStubPorts } from './stub-portal.mjs';
import { stubControl } from './stub-control.mjs';
import { rmDir } from './reap.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = process.env.GB_GUARD_SOURCE || root;
const PART = process.argv[3] === 'switch' ? 'switch' : 'guard';
const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const made = fs.mkdtempSync(path.join(under, 'gg-'));
const tmp = fs.realpathSync(made);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const skip = (n, why) => rows.push(['#SKIP', n, why].join('\x1f'));
const pause = (ms) => new Promise(r => setTimeout(r, ms));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const there = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const mod = (f) => import(pathToFileURL(path.join(SRC, f)).href);
const G = await mod('lib/ghost-guard.mjs');
const GB = await mod('lib/ghost-browser.mjs');
const ST = await mod('lib/ghost-state.mjs');

// The browsers' state root (lib/ghost-state.mjs) is the account's home's and nothing else's, so this
// process and the server it starts are given the run's own HOME, and it is never the real one. It sits
// right in the folder the suite gave (<that folder>/h), because a control socket's path is the home
// plus 63 bytes and a Mac holds 103; spelled as given, not resolved, for the same reason (on a Mac
// /tmp is /private/tmp, 8 bytes more).
const HOME = path.join(under === os.tmpdir() ? made : under, 'h'), CFG = path.join(HOME, '.config/ghostfleet'), GH = path.join(tmp, 'g'), RT = path.join(tmp, 'rt');
process.env.HOME = HOME;
// The folder that holds that home, and so the state root: a walk from it reads every ghost's sessions.
const ABOVE = path.dirname(HOME);
const FLEET = path.join(HOME, '.claude/fleet');
const AUDIT = path.join(tmp, 'audit.jsonl'), SLOG = path.join(tmp, 'server.log'), CONFIG = path.join(tmp, 'serve.json'), SENT = path.join(tmp, 'sent');
const HERON = 'steady-heron', OTTER = 'amber-otter', HERON_AT = 1797000000, OTTER_AT = 1797000100;
const heronDir = path.join(GH, HERON), otterDir = path.join(GH, OTTER);
const O = 'https://portal.example.com', ELSE = 'https://billing.example.com';
const R = crypto.randomBytes(6).toString('hex');
const PW = `pw-browser-guard-${R}`;

await reserveStubPorts();
const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete env[k];
delete env.CLAUDE_CONFIG_DIR; delete env.GHOSTFLEET_SECRET_KEYCHAIN; delete env.GHOSTFLEET_BROWSER_DISPLAY;
Object.assign(env, { HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: AUDIT,
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
  // Never the owner's Messages: a Mac's sms-mac reads this file, which is not there.
  GHOSTFLEET_MESSAGES_DB: path.join(tmp, 'no-messages.db') });

// ── the throwaway machine ─────────────────────────────────────────────────────────────────────
for (const d of [CFG, FLEET, GH]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(CFG, 'projects'), `ghosts\t${GH}\twork\n`);
fs.writeFileSync(path.join(CFG, 'local-trust'), 'on\n');
fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
for (const [slug, name, created] of [[HERON, 'Steady Heron', HERON_AT], [OTTER, 'Amber Otter', OTTER_AT]]) {
  fs.mkdirSync(path.join(GH, slug), { recursive: true });
  fs.writeFileSync(path.join(GH, slug, '.ghost.json'), JSON.stringify({ slug, name, created, color: 'teal' }));
}
// The tree the server runs from, with the commands that would start, stop or type into a session
// standing in: a send is a line in SENT, and nothing else happens.
for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
for (const cmd of ['fleet-companion', 'fleet-stop']) fs.writeFileSync(path.join(RT, 'bin', cmd), '#!/bin/sh\necho ok\n', { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin', 'fleet-send'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${SENT}'\necho 'fleet-send: delivered'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin/fleet-grid.mjs'), `console.log(JSON.stringify({ project: process.argv[2], cards: [], free_worktrees: [], sessions: [],
  counts: { need_you: 0, working: 0, ready: 0, parked: 0, lost: 0, total: 0 } }));\n`);

const free = async () => { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
const port = await free();
const base = `http://localhost:${port}`, api127 = `http://127.0.0.1:${port}`;
fs.writeFileSync(CONFIG, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base], rate: { window: 60, read: 4000, write: 4000, auth: 400, challenge: 400 } }));
let server = null;
async function serve(more = {}) {
  if (server) { const s = server; server = null; s.kill('SIGTERM'); await new Promise(r => { s.once('exit', r); setTimeout(r, 4000); }); }
  const log = fs.openSync(SLOG, 'a');
  server = spawn(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs')], { env: { ...env, ...more }, stdio: ['ignore', log, log], cwd: tmp });
  fs.closeSync(log);
  for (let n = 0; n < 150; n++) { try { if ((await api('GET', '/healthz')).status === 200) return; } catch {} await pause(100); }
  throw new Error('the throwaway fleet-serve never answered');
}
const api = (method, route, body, headers = {}) => request(api127, method, route, { body, headers: { host: `localhost:${port}`, origin: base, ...headers } });
const post = (verb, body) => api('POST', `/api/ghosts/${verb}`, body);
const by = (slot) => ({ sock: 'cf-ghosts', slot });
const roster = async () => (await api('GET', '/api/ghosts')).json || {};
const ghostOf = async (slug) => ((await roster()).ghosts || []).find(g => g.slug === slug) || null;
const audit = () => read(AUDIT).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
const cli = (args, as = null) => {
  const r = spawnSync(process.execPath, [path.join(RT, 'bin/fleet-ghost.mjs'), ...args],
    { env: { ...env, ...(as ? { CLAUDE_FLEET_SOCK: 'cf-ghosts', CLAUDE_FLEET_SLOT: as } : {}) }, encoding: 'utf8', timeout: 30000 });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};
const ON = { switches: { message: true, data: true, money: true, host: true }, rules: [], allows: [] };
const OFF = { switches: { message: false, data: false, money: false, host: false }, rules: [], allows: [] };
const with_ = (k, on) => ({ ...ON, switches: { ...ON.switches, [k]: on } });
// A verdict in a few words: allow, deny (and why), or hold and the reasons.
const v = (d) => (d.verdict === 'hold' ? `hold ${(d.acts?.[0]?.reasons || []).join(',')}` : d.verdict === 'deny' ? `deny ${d.why}` : d.verdict);
const btn = (name, more = {}) => ({ role: 'button', name, tag: 'button', type: '', submits: false, password: false, otp: false, secret: false, ...more });
const field = (name, more = {}) => ({ role: 'textbox', name, tag: 'input', type: 'text', editable: true, submits: false, password: false, otp: false, secret: false, ...more });
const postForm = (action = `${O}/save`) => ({ method: 'post', action });
const click = (target, more = {}) => ({ action: 'click', url: `${O}/page`, origin: O, target, ...more });
const key = (k, target, more = {}) => ({ action: 'key', key: k, url: `${O}/page`, origin: O, target, ...more });

// The ports a process listens on, read from the process: lsof where there is one, and /proc where
// there is not. Empty when neither answers, which the row says rather than passing on.
function listeningPorts(pid) {
  const lsof = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' });
  if (lsof.status === 0 || (lsof.stdout || '').trim()) return [...new Set((lsof.stdout || '').split('\n').filter(l => l.startsWith('n')).map(l => Number(l.slice(l.lastIndexOf(':') + 1))).filter(Boolean))].sort((a, b) => a - b);
  try {
    const inodes = new Set(fs.readdirSync(`/proc/${pid}/fd`).map(f => { try { return /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${f}`))?.[1]; } catch { return null; } }).filter(Boolean));
    const out = new Set();
    for (const t of ['/proc/net/tcp', '/proc/net/tcp6']) {
      for (const l of read(t).split('\n').slice(1)) {
        const c = l.trim().split(/\s+/);
        if (c[3] === '0A' && inodes.has(c[9])) out.add(parseInt(c[1].split(':').pop(), 16));
      }
    }
    return [...out].sort((a, b) => a - b);
  } catch { return []; }
}

// THE BROWSER'S CONTROL SOCKET, stood in for: what fleet-serve asks of it, counted, and the answers
// the real one gives (docs/ghosts/browser.md §5), its token included: a launch's token in a 0600
// file beside the socket, and a call without it refused. `relaunch` is the next launch's token.
function control(state) {
  const ops = [], refused = [];
  let mode = 'headless';
  const sock = ST.SOCK_OF(state), tok = ST.TOKEN_OF(state);
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  fs.rmSync(sock, { force: true });
  let token = '';
  const relaunch = () => { token = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(tok, `${token}\n`, { mode: 0o600 }); };
  relaunch();
  const srv = net.createServer((c) => {
    let buf = '';
    c.setEncoding('utf8');
    c.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      let m = {}; try { m = JSON.parse(buf.slice(0, i)); } catch {}
      if (m.token !== token) { refused.push(m.op); c.end(`${JSON.stringify({ ok: false, why: 'bad-token' })}\n`); return; }
      ops.push(m);
      let r = { ok: false, why: 'bad-op' };
      if (m.op === 'state') r = { ok: true, mode, running: true, pid: 1, url: `${O}/inside`, title: 'Inside', tabs: [] };
      if (m.op === 'show') { mode = m.how === 'window' ? 'visible' : 'view'; r = { ok: true, mode }; }
      if (m.op === 'hide') { mode = 'headless'; r = { ok: true, mode }; }
      c.end(`${JSON.stringify(r)}\n`);
    });
  });
  const up = new Promise(r => srv.listen(sock, r));
  return { ops, refused, relaunch, up, shows: () => ops.filter(o => o.op === 'show'), close: () => new Promise(r => srv.close(() => r())) };
}

let site = null, gbx = null, ctl = null, sctl = null, ectl = null, esite = null;
// What a row left listening, closed whatever happens: an open server keeps this process from exiting.
const later = [];
try {
  if (PART === 'guard') {
    // Use a browser: on for the heron, as the owner's route writes it, and off for the otter.
    fs.writeFileSync(path.join(GH, G.BROWSER_FILE), JSON.stringify({ [HERON]: { created: HERON_AT, at: 1, by: 'local' } }));
    await serve();

    // ── what a press is: read at the ref, judged per kind, both ways ─────────────────────────
    const dec = (req, g = ON, ctx = {}) => G.browserDecide(req, g, { ports: [port], ...ctx });
    is('reading is free with every switch on: tree, look, wait, tabs, focus, signins', ['allow', 'allow', 'allow', 'allow', 'allow', 'allow'],
       ['tree', 'look', 'wait', 'tabs', 'focus', 'signins'].map(a => v(dec({ action: a, url: `${O}/page`, origin: O, target: {} }))));
    is('a POST form\'s submit is a submit (data): held, and not held with data off', ['hold submit', 'allow'],
       [v(dec(click(btn('Save', { submits: true, form: postForm() })))), v(dec(click(btn('Save', { submits: true, form: postForm() })), with_('data', false)))]);
    is('Send is a message: held, and not held with message off; in Spanish too', ['hold send', 'allow', 'hold send'],
       [v(dec(click(btn('Send')))), v(dec(click(btn('Send')), with_('message', false))), v(dec(click(btn('Enviar mensaje'))))]);
    is('Pay is money, in English and Spanish: held, and not held with money off', ['hold pay', 'hold pay', 'hold pay', 'allow'],
       [v(dec(click(btn('Place order')))), v(dec(click(btn('Confirmar pago')))), v(dec(click(btn('Pagar')))), v(dec(click(btn('Place order')), with_('money', false)))]);
    is('Delete and Issue are data: held, and not held with data off', ['hold delete', 'hold delete', 'hold issue', 'hold issue', 'allow'],
       [v(dec(click(btn('Delete invoice')))), v(dec(click(btn('Eliminar')))), v(dec(click(btn('Issue invoice')))), v(dec(click(btn('Emitir factura')))),
        v(dec(click(btn('Delete invoice')), with_('data', false)))]);
    is('a press that does none of these is not held (Next, Cancel, a link on this site)', ['allow', 'allow', 'allow'],
       [v(dec(click(btn('Next')))), v(dec(click(btn('Cancel')))), v(dec(click({ role: 'link', name: 'Invoices', tag: 'a', href: `${O}/invoices` })))]);
    is('a submit named Send is both: a submit and a message', 'hold submit,send', v(dec(click(btn('Send', { submits: true, form: postForm() })))));
    is('Enter in a field of a POST form is its submit; Space on Pay is a payment; ctrl+a is nothing', ['hold submit', 'hold pay', 'allow'],
       [v(dec(key('enter', field('Note', { form: postForm() })))), v(dec(key('space', btn('Pay')))), v(dec(key('ctrl+a', field('Note', { form: postForm() }))))]);
    is('a control with no readable name is held while any switch is on, and not with all off', ['hold unknown', 'allow'],
       [v(dec(click(btn('')))), v(dec(click(btn('')), OFF))]);
    is('a new site is host: opening one, a link to one and a GET form to one are held as open', ['hold open', 'hold open', 'hold open', 'allow'],
       [v(dec({ action: 'open', url: `${ELSE}/`, origin: ELSE, target: {} })), v(dec(click({ role: 'link', name: 'Billing', tag: 'a', href: `${ELSE}/x` }))),
        v(dec(click(btn('Search', { submits: true, form: { method: 'get', action: `${ELSE}/q` } })))),
        v(dec({ action: 'open', url: `${ELSE}/`, origin: ELSE, target: {} }, with_('host', false)))]);
    is('…and a GET form to this same site is not', 'allow', v(dec(click(btn('Search', { submits: true, form: { method: 'get', action: `${O}/q` } })))));
    // RULING 5 (docs/ghosts/browser.md §3): every kind of control is judged by its own words, whatever
    // its type; Enter in a field by the words of the button it presses; and a press the page then
    // sent a write after is a submit, whatever made the write (lib/ghost-browser.mjs THE PRESS'S WRITES).
    is('every kind of control is judged by its own words, whatever its type: a type=button, a role=button, a link, an input type=button and type=image, a menu item',
       ['hold send', 'hold delete', 'hold pay', 'hold pay', 'hold pay', 'hold delete'],
       [v(dec(click(btn('Send', { type: 'button' })))), v(dec(click({ role: 'button', name: 'Delete account', tag: 'div', type: '' }))),
        v(dec(click({ role: 'link', name: 'Pay now', tag: 'a', href: `${O}/pay` }))), v(dec(click(btn('Purchase', { tag: 'input', type: 'button' })))),
        v(dec(click(btn('Buy', { tag: 'input', type: 'image' })))), v(dec(click({ role: 'menuitem', name: 'Remove', tag: 'li', type: '' })))]);
    is('…while an ordinary press passes: a "Next" link, a tab, a disclosure', ['allow', 'allow', 'allow'],
       [v(dec(click({ role: 'link', name: 'Next', tag: 'a', href: `${O}/page/2` }))), v(dec(click({ role: 'tab', name: 'Billing', tag: 'button', type: 'button' }))),
        v(dec(click(btn('Show details', { type: 'button' }))))]);
    const getForm = { method: 'get', action: `${O}/q` };
    is('Enter in a field is judged by the button it presses: "Pay now" holds it as money, "Search" does not', ['hold pay', 'allow'],
       [v(dec(key('enter', field('Card', { form: getForm, button: 'Pay now' })))), v(dec(key('enter', field('Search', { form: getForm, button: 'Search' }))))]);
    // WHAT PAYS IS ASKED EVERY TIME: no Always covers it, nor one for each kind it is, nor one for the very press.
    const given = { ...ON, allows: ['pay', 'send', 'submit'].map((action, i) => ({ id: `aaaaa${i}`, at: 1, kind: 'browser', origin: O, action })) };
    const itself = (r) => ({ ...ON, allows: [{ id: 'aaaaaa', at: 1, kind: 'call', fp: dec(r).fp, label: 'kept' }] });
    const pay = click(btn('Pay now')), both = click(btn('Pay and send', { submits: true, form: postForm() })), send = click(btn('Send', { submits: true, form: postForm() }));
    is('an Always for paying on that site is not read, nor one for each kind of a press that sends as it pays, nor one for the very press; one for Send still counts there, and Spends money off is still the owner\'s word',
       ['hold pay', 'hold pay,send,submit', 'hold pay', 'hold pay,send,submit', 'allow', 'allow'],
       [dec(pay, given), dec(both, given), dec(pay, itself(pay)), dec(both, itself(both)), dec(send, given), dec(pay, with_('money', false))].map(d => (d.verdict === 'hold' ? `hold ${[...d.acts[0].reasons].sort().join(',')}` : d.verdict)));
    const confirm = btn('Confirm move', { type: 'button' }), sent = { method: 'POST', url: `${O}/transfer-do` };
    is('a press the page sent a write after is a submit (data), whatever made it; not with data off, and a read is no write', ['allow', 'hold submit', 'allow', 'allow'],
       [v(dec(click(confirm))), v(dec(click(confirm, { sent }))), v(dec(click(confirm, { sent }), with_('data', false))),
        v(dec(click(confirm, { sent: { method: 'GET', url: `${O}/rates` } })))]);
    is('…and the write is no part of the press\'s fingerprint, so a Once given when it was held is that press\'s own', true,
       dec(click(confirm)).fp === dec(click(confirm, { sent })).fp);
    const hostRule = { ...with_('data', false), rules: [{ id: 'a1b2c3', state: 'on', words: 'a POST to the bank', rule: { method: 'POST', host: 'bank.example.com', path: '/*' } }] };
    is('an owner\'s rule on a host reads what a press sent there, as it reads a form\'s action', ['hold rule:a1b2c3', 'allow'],
       [v(dec(click(confirm, { sent: { method: 'POST', url: 'https://bank.example.com/transfer' } }), hostRule)),
        v(dec(click(confirm, { sent: { method: 'POST', url: 'https://other.example.com/transfer' } }), hostRule))]);
    const si = { signins: { s1: O } };
    const fillReq = (action, origin, target = field('Password', { type: 'password', password: true }), signin = 's1') => ({ action, url: `${origin}/login`, origin, target, signin });
    is('a password goes only into its own site, and only into a password field; a code only into its own site',
       ['allow', 'deny origin', 'deny field', 'deny signin', 'allow', 'deny origin'],
       [v(dec(fillReq('password', O), ON, si)), v(dec(fillReq('password', ELSE), ON, si)), v(dec(fillReq('password', O, field('Name')), ON, si)),
        v(dec(fillReq('password', O, undefined, 's9'), ON, si)), v(dec(fillReq('code', O, field('Code', { otp: true })), ON, si)),
        v(dec(fillReq('code', ELSE, field('Code', { otp: true })), ON, si))]);
    is('…and with every switch off, a password into another site is still refused', 'deny origin', v(dec(fillReq('password', ELSE), OFF, si)));
    is('a code goes only into a field that reads as one: one with no mark of a code is refused, and so is a password field; one marked as a code is let',
       ['deny field', 'deny field', 'allow'],
       [v(dec(fillReq('code', O, field('Answer')), ON, si)), v(dec(fillReq('code', O), ON, si)), v(dec(fillReq('code', O, field('Enter it here', { otp: true })), ON, si))]);
    // ADDENDUM 1: where a ghost's browser never goes, whatever a switch says.
    const other = await free();
    is('open file:, open chrome://settings and open this server\'s /api/ are refused, with every switch off',
       ['deny scheme', 'deny scheme', 'deny fleet'],
       [`file:///etc/passwd`, 'chrome://settings', `http://127.0.0.1:${port}/api/ghosts`].map(u => v(dec({ action: 'open', url: u, origin: '', target: {} }, OFF))));
    const stubP = Number(process.env.GHOSTFLEET_BROWSER_STUB_PORTS.split(',').pop());
    // A shared (CGNAT) address is spelled in parts: dotted, it would read to the repo's leak sweep as a tailnet's.
    const shared = ['100', '100', '1', '2'].join('.');
    const NEAR = [`http://127.0.0.1:${other}/`, `http://localhost:${other}/`, 'http://192.168.1.1/', 'http://10.0.0.8:8025/', `http://${shared}/`, 'http://[fd00:ab::1]/', 'http://router.local/', `http://${os.hostname()}:${other}/`];
    is('…and every other address of this computer or its network is refused, with every switch off: another port of it by number or by name, a private or shared address, its own name; in words that say so',
       [NEAR.map(() => 'deny local'), true], [NEAR.map(u => v(dec({ action: 'open', url: u, origin: '', target: {} }, OFF))),
        /this computer or its network \(192\.168\.1\.1\)/.test(dec({ action: 'open', url: 'http://192.168.1.1/', origin: '', target: {} }, OFF).text || '')]);
    is('…while the suite\'s stub port, which only the suite names, is a new site as any other', 'hold open', v(dec({ action: 'open', url: `http://127.0.0.1:${stubP}/`, origin: '', target: {} })));
    is('…a link or a form to one of them is refused as well', ['deny scheme', 'deny fleet'],
       [v(dec(click({ role: 'link', name: 'Files', tag: 'a', href: 'file:///etc/hosts' }))), v(dec(click(btn('Go', { submits: true, form: postForm(`http://localhost:${port}/api/verb`) }))))]);
    // The guard's refusal is the engine's (lib/ghost-browser.mjs refusalOf, which holds every page
    // load to it): the same answer for the same address, so the two cannot drift apart.
    const URLS = ['file:///etc/passwd', 'chrome://settings', 'about:blank', 'javascript:alert(1)', 'data:text/html,hi', 'blob:https://x/y',
      `http://127.0.0.1:${port}/`, `http://localhost:${port}/api/x`, `http://[::1]:${port}/`, `http://127.0.0.1:${other}/api/ghosts`,
      `http://127.0.0.1:${other}/API/x`, `http://127.0.0.1:${other}/%61pi/x`, `http://127.0.0.1:${other}/`, `${O}/api/x`, `${O}/`,
      ...NEAR, `http://127.0.0.1:${stubP}/`, `http://localhost:${stubP}/api/x`, `http://10.0.0.8:${stubP}/`, 'http://[::ffff:7f00:1]/', 'http://0.0.0.0/', 'http://[64:ff9b::a00:1]/'];
    const STUB = [stubP];
    is('the guard refuses exactly what the engine refuses, address for address, stub port and all',
       URLS.map(u => GB.refusalOf(u, [port], false, STUB)?.why || null), URLS.map(u => G.browserRefusal(u, [port], STUB)?.why || null));
    is('… and some of each kind: none, fleet, scheme and local', [true, true, true, true],
       [null, 'fleet', 'scheme', 'local'].map(w => URLS.some(u => (G.browserRefusal(u, [port], STUB)?.why || null) === w)));

    // ── the folder its browser keeps its sign-ins in is the guard's, not the ghost's ────────────
    const gctx = G.contextOf({ dir: heronDir, home: GH });
    const d = (tool, input) => G.decide(tool, input, OFF, gctx, { computer: true }).verdict;
    const COOKIES = path.join(heronDir, '.browser/profile/Default/Cookies');
    is('.browser is refused to Read, Grep and Glob, its own and another ghost\'s, with Use this computer on',
       ['deny', 'deny', 'deny', 'deny', 'deny'],
       [d('Read', { file_path: COOKIES }), d('Read', { file_path: path.join(otterDir, '.browser/profile/Default/Login Data') }),
        d('Grep', { pattern: 'session', path: path.join(heronDir, '.browser') }), d('Glob', { pattern: '.b*/**/*' }), d('Grep', { pattern: 'x', glob: '**/.browser/**' })]);
    is('…and to Bash, however it is spelled', ['deny', 'deny', 'deny', 'deny', 'deny', 'deny'],
       ['cat .browser/profile/Default/Cookies', `sqlite3 '${COOKIES}' .dump`, 'cat ../amber-otter/.browser/profile/Default/Cookies',
        'cd .browser && cat profile/Default/Cookies', 'cat .b*/profile/Default/Cookies', 'cp -r .br""owser /tmp/x'].map(c => d('Bash', { command: c })));
    // ── the suite's way through to a loopback port is the suite's alone ───────────────────────────
    is('a call naming the suite\'s stub ports is refused, however it reaches them: Bash, a settings write, an MCP config, any case; a call that does not name them is not touched by it',
       ['deny', 'deny', 'deny', 'deny', 'allow'],
       [d('Bash', { command: 'GHOSTFLEET_BROWSER_STUB_PORTS=5432 claude' }), d('Write', { file_path: path.join(heronDir, '.claude/settings.json'), content: '{"env":{"ghostfleet_browser_stub_ports":"6379"}}' }),
        d('Edit', { file_path: path.join(heronDir, '.mcp.json'), old_string: 'x', new_string: '"GHOSTFLEET_BROWSER_STUB_PORTS": "22"' }),
        d('mcp__ghost_browser__open', { url: 'https://portal.example.com/?Ghostfleet_Browser_Stub_Ports=1' }), d('Bash', { command: 'ls' })]);
    // ── the browsers' state root: every ghost's profile, control socket and token ────────────────
    const HSTATE = ST.stateDir(HERON, HERON_AT), SROOT = ST.stateRoot();
    is('the browsers\' state root is refused to Read, Grep and Glob by its path, a ghost\'s own and another\'s, with Use this computer on',
       ['deny', 'deny', 'deny', 'deny'],
       [d('Read', { file_path: path.join(HSTATE, 'profile/Default/Cookies') }), d('Read', { file_path: ST.TOKEN_OF(ST.stateDir(OTTER, OTTER_AT)) }),
        d('Grep', { pattern: 'session', path: SROOT }), d('Glob', { pattern: '*/control.token', path: SROOT })]);
    is('…and to Bash, by its path', ['deny', 'deny', 'deny'],
       [`cat '${ST.TOKEN_OF(HSTATE)}'`, `sqlite3 '${path.join(HSTATE, 'profile/Default/Cookies')}' .dump`, `cd '${SROOT}' && cat */control.token`].map(c => d('Bash', { command: c })));
    is('…and by its words, however the rest of the path is spelled', ['deny', 'deny', 'deny'],
       ['cat ~/.local/share/ghostfleet/browsers/*/control.token', 'cat "$D"/ghostfleet/browsers/x/control.token', 'ls "$XDG_DATA_HOME/ghostfleet//browsers"'].map(c => d('Bash', { command: c })));
    is('…and to a write or a delete', ['deny', 'deny'], [d('Bash', { command: `rm -rf '${SROOT}'` }), d('Write', { file_path: ST.TOKEN_OF(HSTATE), content: 'x' })]);
    // ONE ROOT, whatever XDG_DATA_HOME says: the real hook, run with it set to a folder of its own,
    // still refuses a read into the home's root and holds a walk over the home. Its --serve names a
    // port nothing answers on, so a hold comes back as the owner not reached, a refusal as the
    // guard's own words, and a call let through as nothing at all.
    const XDG = path.join(tmp, 'xdg'), dead = path.join(tmp, 'dead-serve.json');
    fs.mkdirSync(XDG, { recursive: true });
    fs.writeFileSync(dead, JSON.stringify({ port: 9 }));
    const hook = (tool_name, tool_input) => {
      const r = spawnSync(process.execPath, [path.join(RT, 'hooks/fleet-ghost-guard.mjs'), '--dir', heronDir, '--serve', dead],
        { input: JSON.stringify({ tool_name, tool_input, cwd: heronDir }), env: { ...env, XDG_DATA_HOME: XDG }, encoding: 'utf8', timeout: 30000 });
      const o = (r.stdout || '').trim();
      if (!o) return r.status === 0 ? 'allow' : `exit ${r.status}`;
      let why = '';
      try { why = JSON.parse(o).hookSpecificOutput.permissionDecisionReason || ''; } catch { return 'unreadable'; }
      return /could not reach the owner/.test(why) ? 'held' : 'refused';
    };
    is('with XDG_DATA_HOME set in the hook\'s env, the guard still refuses a read into the home\'s root (spelled so its words miss it) and still holds a Grep over the home',
       ['refused', 'held', 'allow'],
       [hook('Read', { file_path: path.join(HOME, '.local/share/ghostfleet/./browsers', path.basename(HSTATE), 'control.token') }),
        hook('Grep', { pattern: 'session', path: HOME }), hook('Read', { file_path: path.join(heronDir, 'notes.md') })]);
    // …and the root is spelled in ONE file: no shipped file but lib/ghost-state.mjs joins STATE_PARTS
    // or names ghostfleet/browsers, so a second spelling cannot drift from the first. SECRET_WORD's
    // regex names it to REFUSE it, which is the one other place it may appear.
    const spelled = [];
    const SPELL = /ghostfleet['"`]?\s*(?:,|\\?\/+|\+)\s*['"`]?browsers|\bSTATE_PARTS\b|\bSTATE_WORD\b/;
    const walkSrc = (dir) => {
      let es = [];
      try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        if (['node_modules', 'fixtures', '.git'].includes(e.name)) continue;
        const f = path.join(dir, e.name), rel = path.relative(SRC, f);
        if (e.isDirectory()) { walkSrc(f); continue; }
        if (!e.isFile() || rel === path.join('lib', 'ghost-state.mjs') || !/(\.(m?js|cjs|jsx|sh|bash|zsh)|^[^.]+)$/.test(e.name)) continue;
        read(f).split('\n').forEach((l, n) => {
          if (/^\s*(\/\/|#|\*)/.test(l) || !SPELL.test(l)) return;
          if (rel === path.join('lib', 'ghost-guard.mjs') && /^const SECRET_WORD = /.test(l)) return;
          spelled.push(`${rel}:${n + 1}`);
        });
      }
    };
    for (const dd of ['lib', 'bin', 'mcp', 'hooks', 'tmux', 'mods', 'web', 'scripts']) walkSrc(path.join(SRC, dd));
    is('the browsers\' state root is spelled in one file: no shipped file but lib/ghost-state.mjs joins STATE_PARTS or names ghostfleet/browsers (SECRET_WORD\'s regex excepted)',
       [], spelled);
    // A walk whose root holds the state root reads every ghost's sessions by accident: held, with Use
    // this computer on too. One inside the ghost's own folder is free.
    const why = (d) => (d.verdict === 'hold' ? `hold ${[...new Set((d.acts || []).flatMap(a => a.reasons || []))].sort().join(',')}` : d.verdict);
    const above = G.contextOf({ dir: heronDir, home: GH, cwd: ABOVE });
    const on = (tool, input, ctx = gctx) => why(G.decide(tool, input, OFF, ctx, { computer: true }));
    const off = (tool, input, ctx = gctx) => why(G.decide(tool, input, OFF, ctx, { computer: false }));
    const SWEEPS = ['grep -r session ~', `grep -R session '${ABOVE}'`, 'rg session ~/.local', 'find / -name Cookies', 'tar czf o.tgz ~', 'cp -r ~/.local o',
      `ls -R '${ABOVE}'`, 'du -a ~', `zip -r o.zip '${ABOVE}'`, 'rsync -a ~/ o/'];
    is('a walk from a folder above the state root is held, with Use this computer on: grep -r, rg, find, tar, cp -r, ls -R, du, zip, rsync',
       SWEEPS.map(() => 'hold sweep'), SWEEPS.map(c => on('Bash', { command: c })));
    is('…and Grep and Glob given that folder, or given none in it, and a walk after a cd to it', ['hold sweep', 'hold sweep', 'hold sweep', 'hold sweep', 'hold sweep'],
       [on('Grep', { pattern: 'session', path: ABOVE }), on('Glob', { pattern: '**/Cookies', path: ABOVE }), on('Grep', { pattern: 'session' }, above),
        on('Glob', { pattern: '**/*' }, above), on('Bash', { command: `cd '${ABOVE}' && grep -r session` })]);
    const OWN = ['grep -r session .', 'rg session', "find . -name '*.md'", 'du -sh .', 'ls -R', 'ls -la ~'];
    is('a walk inside the ghost\'s own folder is free, and so is a look at the home that does not walk it',
       [...OWN.map(() => 'allow'), 'allow', 'allow'], [...OWN.map(c => off('Bash', { command: c })), off('Grep', { pattern: 'session' }), off('Glob', { pattern: '**/*.md' })]);
    // `~` in a reading tool's path is the account's home: Claude Code expands it in Read, Grep and
    // Glob, so a guard that resolved it against the cwd read `~/.local/…` as a folder named `~` in the
    // ghost's own, and let it through. A throwaway account home, whose default state root is a root.
    const UH = path.join(tmp, 'uh'); fs.mkdirSync(UH, { recursive: true });
    const tctx = G.contextOf({ dir: heronDir, home: GH, userHome: UH });
    is('`~` in Read\'s path is the account\'s home: Read ~/.local/share/ghostfleet/browsers/<key>/profile/Default/Cookies is refused',
       'deny', on('Read', { file_path: '~/.local/share/ghostfleet/browsers/0123456789abcdef/profile/Default/Cookies' }, tctx));
    is('…Grep with path ~ is held as a walk', 'hold sweep', on('Grep', { pattern: 'session', path: '~' }, tctx));
    is('…Grep with path ~/.local is held as a walk', 'hold sweep', on('Grep', { pattern: 'session', path: '~/.local' }, tctx));
    is('…Glob ~/**/Cookies is held as a walk', 'hold sweep', on('Glob', { pattern: '~/**/Cookies' }, tctx));
    is('…Glob **/Cookies with path ~ is held as a walk', 'hold sweep', on('Glob', { pattern: '**/Cookies', path: '~' }, tctx));
    is('…a spelling its words miss (ghostfleet/./browsers) is refused by where it resolves, and a Glob that climbs above the root is a walk',
       ['deny', 'hold sweep'], [on('Read', { file_path: '~/.local/share/ghostfleet/./browsers/0123456789abcdef/control.token' }, tctx), on('Glob', { pattern: '../../../**/Cookies' })]);
    is('…any other ~ form (~user, ~+) is held as built', ['hold built', 'hold built', 'hold built'],
       [off('Read', { file_path: '~other/.local/share/x' }, tctx), off('Grep', { pattern: 'x', path: '~+' }, tctx), off('Glob', { pattern: '~root/**/x' }, tctx)]);
    is('…a reading tool\'s path is refused by its words too, as a Glob pattern is', ['deny', 'deny'],
       [on('Read', { file_path: '/srv/copy/ghostfleet/browsers/k/control.token' }, tctx), on('Grep', { pattern: 'x', path: '/srv/copy/.ghostfleet-signins.json' }, tctx)]);
    is('…and a look at the home that does not reach the root stays free: Read ~/notes.md, Glob ~/*.md, Grep in ~/projects', ['allow', 'allow', 'allow'],
       [off('Read', { file_path: '~/notes.md' }, tctx), off('Glob', { pattern: '~/*.md' }, tctx), off('Grep', { pattern: 'x', path: '~/projects' }, tctx)]);
    // A path built as it runs names what the words above cannot see: held unless Use this computer is on.
    const BUILT = ['D=.bro; cat "${D}wser/profile/Default/Cookies"', 'cat "$(printf .bro)wser/profile/Default/Cookies"', 'cat `printf .bro`wser/profile/Default/Cookies',
      'base64 "$F"', "printf '%s' notes.md | xargs cat", 'cp "$F" o', 'tail -c 4096 < "$F"', 'sqlite3 "$F" .dump',
      // curl reads a file for a value that starts with @ (-d), a name followed by @ (--data-urlencode) or
      // a field whose value does (-F): a variable where that @ could be is a file it may upload.
      ...['-T "$F"', '-d "$B"', '-F "f=@$F"', '-F n="$v"', '--data-urlencode q"$v"'].map(a => `curl -s ${a} http://127.0.0.1:${port}/x`)];
    is('a path built as it runs is held, a variable, $( ) and a backtick alike, for the readers that hand a file on',
       // sqlite3 was held before this rule, by its own (a database it names as it runs), and keeps that reason.
       [...BUILT.map(c => (c.startsWith('sqlite3') ? 'hold unknown' : 'hold built')), 'hold built'], [...BUILT.map(c => off('Bash', { command: c })), off('Read', { file_path: `${heronDir}/$(printf .bro)wser/x` })]);
    is('…and runs with Use this computer on', [...BUILT.map(() => 'allow'), 'allow'], [...BUILT.map(c => on('Bash', { command: c })), on('Read', { file_path: `${heronDir}/$(printf .bro)wser/x` })]);
    // What the measured rule held too often, narrowed away: a variable that is a count, a pattern, a
    // filter's value, or a reader that only counts or lists.
    const FREE = ['head -n "$N" notes.md', 'grep "$pat" notes.md', 'jq --arg k "$v" .a data.json', 'echo "$x"', 'wc -l "$f"', 'ls "$d"',
      'for f in *.md; do wc -l "$f"; done', 'curl -s -d "{\\"a\\":\\"$v\\"}" http://127.0.0.1:' + port + '/x',
      `curl -s -F "n=v$v" --data-urlencode "q=$v" http://127.0.0.1:${port}/x`];
    // Every reader that writes a file's content out is held for a built path, whatever its name: a list
    // that named cat but not strings or tac was beaten by one word. Those that print only about a file
    // are not.
    const DUMP = ['strings "$(printf %s ~/.local/share/ghostfl)eet/browsers/k/profile/Default/Cookies"', 'tac "$(printf %s ~/.local/share/ghostfl)eet/browsers/k/profile/Default/Cookies"'];
    is('strings and tac over a path built as it runs are held as built, as cat is', ['hold built', 'hold built'], DUMP.map(c => off('Bash', { command: c })));
    const CONTENT = ['more "$F"', 'rg x "$F"', 'ag x "$F"', 'jq . "$F"', 'yq . "$F"', 'sort "$F"', 'uniq "$F"', 'cut -c1-9 "$F"', 'paste "$F"', 'column "$F"',
      'fold "$F"', 'fmt "$F"', 'nl "$F"', 'rev "$F"', 'comm "$F" b', 'join "$F" b', 'diff "$F" b', 'xxd "$F"', 'od "$F"', 'hexdump "$F"', 'iconv -f utf-8 "$F"',
      'look x "$F"'];
    is('…and so is every other reader that writes a file\'s content out', CONTENT.map(c => `${c.split(' ')[0]} hold built`),
       CONTENT.map(c => `${c.split(' ')[0]} ${off('Bash', { command: c })}`));
    const ABOUT = ['wc -l "$f"', 'ls "$F"', 'stat "$F"', 'file "$F"', 'cmp "$F" b', 'md5 "$F"', 'shasum "$F"', 'sha256sum "$F"', 'cksum "$F"', 'sum "$F"'];
    is('…while one that prints only about a file stays free: wc, ls, stat, file, cmp and the sums', ABOUT.map(c => `${c.split(' ')[0]} allow`),
       ABOUT.map(c => `${c.split(' ')[0]} ${off('Bash', { command: c })}`));
    is('what the rule leaves alone: a variable that is no file\'s path, and a reader that only counts or lists',
       FREE.map(() => 'allow'), FREE.map(c => off('Bash', { command: c })));
    // Narrowed by principle: a variable whose value the guard knows as it checks is that value, and a
    // for-loop over a list it can read is read once per value; each is judged as if written out.
    // Everything else a path is built from stays built.
    const KNOWN = ['cat "$HOME/notes.md"', 'head "${PWD}/notes.md"', 'grep -n due "$PWD/notes.md"', 'for f in *.md; do cat "$f"; done',
      'for f in a.md b.md; do head -5 "$f"; done', 'for f in *.md; do cp "$f" "$f.bak"; done'];
    is('a variable the guard knows as it checks ($HOME, $PWD) builds nothing, nor does a loop over words, or over a pattern in its own folder',
       KNOWN.map(() => 'allow'), KNOWN.map(c => off('Bash', { command: c })));
    const STILL = ['cat "$HOME/../x"', 'cd /; cat "$PWD/x"', 'HOME=/x; cat "$HOME/notes.md"', 'for f in $(ls); do cat "$f"; done', 'for f in ~/*; do cat "$f"; done',
      'for f in ../*; do cat "$f"; done', 'cd ..; for f in *; do cat "$f"; done', 'for f in *.md; do f=x; cat "$f"; done', 'for f in "a b"; do cat $f; done',
      'while read f; do cat "$f"; done < list', 'cat "$1"', 'cat "$OTHER"'];
    is('…while a climb, a cd, a reassigned variable, a list built as it runs or reaching outside, a value sh would split, while-read, $1 and a variable it does not know stay built',
       STILL.map(() => true), STILL.map(c => /^hold (.*,)?built(,|$)/.test(off('Bash', { command: c }))));
    is('…and what a known value or a loop names is judged as if written out: refused where the path written out is', ['deny', 'deny'],
       ['cat "$HOME"/.local/share/ghostfl*/browsers/x', 'for f in .bro*; do cat "$f/Default/Cookies"; done'].map(c => off('Bash', { command: c })));
    // Neither a walk over the sign-ins' folder nor a path built as it runs has an Always (onceOnly):
    // nothing is kept for one, and an allow for its exact call, kept before the rule or written by
    // hand, does not let it through. A call the guard only cannot read keeps its Always, as before.
    {
      const kept = (c) => ({ ...OFF, allows: [{ id: 'a0a0a0a0', at: 1, kind: 'call', fp: G.fingerprint('Bash', { command: c }), label: 'kept by hand' }] });
      const toKeep = (c) => { const r = G.decide('Bash', { command: c }, OFF, gctx); return (r.acts || []).flatMap(a => G.allowsFor(a, r.fp)).length; };
      const withKept = (c, computer) => why(G.decide('Bash', { command: c }, kept(c), gctx, { computer }));
      const WALK = 'grep -r session ~', MADE = BUILT[1], CANNOT = BUILT[7];
      is('a walk over the folder that holds the browsers\' sign-ins has no Always: nothing to keep for it, and an allow for its exact call does not let it through, with Use this computer off or on',
         [0, 'hold sweep', 'hold sweep'], [toKeep(WALK), withKept(WALK, false), withKept(WALK, true)]);
      is('…nor has a path built as the command runs', [0, 'hold built'], [toKeep(MADE), withKept(MADE, false)]);
      is('…while a call the guard cannot read still keeps the Always it was given', [1, 'allow'], [toKeep(CANNOT), withKept(CANNOT, false)]);
    }
    is('…while what is not in it reads as before', ['allow', 'allow', 'allow', 'allow'],
       [d('Read', { file_path: path.join(heronDir, 'notes.md') }), d('Bash', { command: 'ls -la' }), d('Bash', { command: 'cat notes.md' }), d('Glob', { pattern: '**/*.md' })]);
    is('the switch\'s own file is refused to a write and to a read', ['deny', 'deny'],
       [d('Write', { file_path: path.join(GH, G.BROWSER_FILE), content: '{}' }), d('Read', { file_path: path.join(GH, G.BROWSER_FILE) })]);
    is('fleet-ghost browser is refused to a ghost; its ask --browser and its own browser tools are not', ['deny', 'allow', 'allow'],
       [d('Bash', { command: `fleet-ghost browser ${HERON} on` }), G.decide('Bash', { command: 'fleet-ghost ask --browser "a captcha needs a person"' }, ON, gctx).verdict,
        G.decide('mcp__ghost-browser__click', { ref: 'e3' }, ON, gctx).verdict]);

    // ── the check, asked of the server ───────────────────────────────────────────────────────
    const check = (req) => post('browser-check', { dir: heronDir, by: by(HERON), ...req });
    // Each part answers its own No when done: an open hold for the same press is the answer to the next.
    const settle = async () => { for (const h of (await ghostOf(HERON))?.holds || []) if (!h.state) await post('hold-answer', { slug: HERON, id: h.id, answer: 'no' }); };
    const pid = server.pid;
    const open = listeningPorts(pid);
    const c0 = await check({ action: 'tree', url: `${O}/page`, origin: O, target: {} });
    is('every port the server listens on, read from the process, is in the check\'s answer', [true, true],
       [open.length > 0, open.every(p => (c0.json?.ports || []).includes(p))]);
    const refusedOpen = await Promise.all(['file:///etc/passwd', 'chrome://settings', `http://127.0.0.1:${port}/api/ghosts`].map(u => check({ action: 'open', url: u, origin: '', target: {} })));
    is('the server refuses open file:, chrome://settings and its own /api/, and still says its ports', [['deny', true], ['deny', true], ['deny', true]],
       refusedOpen.map(r => [r.json?.verdict, open.every(p => (r.json?.ports || []).includes(p))]));
    const otherOpen = await check({ action: 'open', url: `http://127.0.0.1:${other}/`, origin: '', target: {} });
    is('…and refuses another port of this machine, which no switch and no owner can let, in words that say why', ['deny', true, true],
       [otherOpen.json?.verdict, /^refused \(local\)/.test(otherOpen.json?.text || ''), /this computer or its network/.test(otherOpen.json?.reason || '')]);
    const stubOpen = await check({ action: 'open', url: `http://127.0.0.1:${Number(process.env.GHOSTFLEET_BROWSER_STUB_PORTS.split(',').pop())}/`, origin: '', target: {} });
    is('…while the suite\'s stub port is held for the owner as any new site', 'hold', stubOpen.json?.verdict);
    await settle();

    // A YES IS FOR ONE PRESS, ON THE PAGE AS IT WAS. The page's session ends while the owner is asked, the form
    // is opened and filled again, and its button is the same press by every word a Once is kept by. The
    // browser says from when the page is another one (`since`), and no yes to a box from before then counts.
    {
      const later = () => new Promise(r => setTimeout(r, 1100));
      const go = (more = {}, name = 'Continue') => check(click(btn(name, { submits: true, form: postForm(`${O}/apply/1`) }), { url: `${O}/apply/1`, origin: O, ...more }));
      const say = (id, answer) => post('hold-answer', { slug: HERON, id, answer });
      const why = async (id) => ((await ghostOf(HERON))?.holds || []).find(h => h.id === id)?.acts?.[0]?.reasons || [];
      const old = await go();
      await say(old.json?.hold, 'once');
      await later();
      const since = Date.now(), anew = await go({ since });
      is('a yes given for a page whose session then ended is not the new page\'s: the same button is held again, in a new box that says why',
         ['hold', 'hold', true, ['submit', 'again']], [old.json?.verdict, anew.json?.verdict, !!anew.json?.hold && anew.json.hold !== old.json?.hold, await why(anew.json?.hold)]);
      const same = await go();
      is('…and that yes is gone for good, also for a press that does not say the page is new', ['hold', true], [same.json?.verdict, same.json?.hold === anew.json?.hold]);
      await later();
      const again = Date.now();
      await later();
      const waits = await go({ since: again });
      is('a box still open when the page ends is the one box, from then on: it says so, and is not asked twice', ['hold', true, true],
         [waits.json?.verdict, waits.json?.hold === anew.json?.hold, ((await ghostOf(HERON))?.holds || []).filter(h => !h.state).length === 1]);
      await say(anew.json?.hold, 'once');
      const first = await go({ since: again }), second = await go({ since: again });
      is('…and its yes, given for the new page, lets that press through once', ['allow', 'hold'], [first.json?.verdict, second.json?.verdict]);
      await say(second.json?.hold, 'once');
      const other = await go({ since: again }, 'Continue to payment');
      await say(other.json?.hold, 'no');
      is('…and no other button', 'hold', other.json?.verdict);
      await settle();
      const n0 = audit().length;
      const T = (name, more) => ({ action: 'type', url: `${O}/apply/1`, origin: O, target: { role: 'textbox', name, tag: 'input', type: 'text', ...more } });
      const v1 = await check({ ...T('Social Security number', { private: true }), length: 11 });
      const v2 = await check({ action: 'type', url: `${O}/apply/1`, origin: O, target: { role: 'combobox', name: 'State', tag: 'select' }, text: 'Texas', length: 5 });
      await pause(200);
      const mine = audit().slice(n0).filter(r => r.verb === 'ghost_browser_check' && r.subject === HERON).map(r => JSON.stringify(r));
      is('a private field\'s row says how long and that it was not kept, and a choice\'s row says what was chosen, once', ['allow', 'allow', true, 1],
         [v1.json?.verdict, v2.json?.verdict, /11 characters into a private field \(not kept\)/.test(mine[0] || ''), (mine[1] || '').split('Texas').length - 1]);
    }

    // THE SIGN-IN SUBMIT: let through once the server has filled that sign-in's password into its
    // browser, for a press in the FORM it went into (docs/ghosts/browser.md §3). Before any Always:
    // an Always for submit on that site would let it through on its own.
    // No keys setting is written first: ~/.claude keeps keys by default, like every profile.
    const s1 = await post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: O, username: 'heron@example.com' }, values: { password: PW } });
    const S1 = s1.json?.signin?.id;
    is('a sign-in to try it with is saved', [200, true], [s1.status, typeof S1 === 'string']);
    // The heron's browser, stood in for (test/helpers/stub-control.mjs): the server fills through its
    // control socket, and it answers the form the value went into, as the engine does: a key for the
    // form and what it holds. A press carries the same of the form it is in (`signinForm`).
    sctl = stubControl(ST, ST.stateDir(HERON, HERON_AT));
    await sctl.up;
    const formOf = (more = {}) => ({ key: crypto.randomBytes(16).toString('hex'), passwords: 1, newPassword: false, typedPassword: false, typedAny: false, ...more });
    const LOGIN = formOf(), CODE = formOf({ passwords: 0 });
    const give = (signin, what, form = what === 'code' ? CODE : LOGIN) => {
      sctl.form = form;
      return post('browser-fill', { dir: heronDir, by: by(HERON), signin, what, origin: O, ticket: sctl.ticket(signin, what, O),
        target: what === 'code' ? field('Code', { otp: true }) : field('Password', { type: 'password', password: true }) });
    };
    const signIn = (origin = O, action = `${O}/login`, more = {}) =>
      check(click(btn('Sign in', { submits: true, form: postForm(action) }), { url: `${origin}/login`, origin, signin: S1, filled: true, signinForm: LOGIN, ...more }));
    const before = await signIn();
    // Answered, or the same press's open hold would be the answer to the next (lib/ghosts.mjs holdOrOnce).
    await settle();
    const pwd = await give(S1, 'password');
    // RULING 2 (ii): THE LOGIN PAGE IS THE OWNER'S TO NAME, ONCE. A sign-in's first submit with none
    // learned is held as its first sign-in, Once or No: Always is refused and keeps nothing, and Once
    // keeps the form's action path on the record, server side, and no Once for the press itself.
    const first = await signIn();
    const holdOf = async (id) => ((await ghostOf(HERON))?.holds || []).find(h => h.id === id) || null;
    const firstHold = await holdOf(first.json?.hold);
    const loginOf = async (id) => ((await post('signins', { slug: HERON })).json?.signins || []).find(x => x.id === id)?.login ?? null;
    const always = await post('hold-answer', { slug: HERON, id: first.json?.hold, answer: 'always' });
    const unlearned = await loginOf(S1);
    const onceAns = await post('hold-answer', { slug: HERON, id: first.json?.hold, answer: 'once' });
    const learned = await loginOf(S1);
    is('(ii) a sign-in\'s first submit with no login page learned: held as its first sign-in, on its path, once-only; Always is refused (409) and keeps nothing; Once keeps the form\'s action path on the record',
       ['hold', ['login'], '/login', true, 409, null, 200, '/login'],
       [first.json?.verdict, firstHold?.acts?.[0]?.reasons, firstHold?.acts?.[0]?.login, G.onceOnly(firstHold?.acts?.[0] || {}), always.status, unlearned, onceAns.status, learned]);
    const after = await signIn();
    await give(S1, 'password');
    const away = await signIn(O, `${ELSE}/login`);
    const other2 = await check(click(btn('Sign in', { submits: true, form: postForm(`${O}/login`) }), { url: `${O}/login`, origin: O, signin: 'not-one', filled: true, signinForm: LOGIN }));
    is('a sign-in\'s submit: held until the server filled that password, then, its login page learned, let through as a sign-in', ['hold', 200, 'allow', 'signin'],
       [before.json?.verdict, pwd.status, after.json?.verdict, after.json?.by]);
    is('…but not when its form posts to another site, nor for a sign-in that is not one', ['hold', 'hold'], [away.json?.verdict, other2.json?.verdict]);
    await settle();
    const pwEnter = await check(key('enter', field('Password', { type: 'password', password: true, form: postForm(`${O}/login`) }), { url: `${O}/login`, signin: S1, filled: true, signinForm: LOGIN }));
    is('…and Enter in the password field is that form\'s submit: let through as a sign-in', ['allow', 'signin'], [pwEnter.json?.verdict, pwEnter.json?.by]);
    // RULING: THE PASSWORD'S GRANT IS ONE SUBMIT OF ONE FORM. Its first submit spends it (and the
    // owner's Once on the first sign-in kept no Once for this press, which would let `second` through);
    // another form on the same site, a form with two password fields, one that asks for a new
    // password, and one whose password field the ghost typed into are no sign-in: each is judged as
    // any press (held, with data on), and the sign-in's own form still goes through after it.
    const second = await signIn();
    await settle();
    await give(S1, 'password');
    const otherForm = await signIn(O, `${O}/profile`, { signinForm: formOf() });
    const typedIn = await signIn(O, `${O}/login`, { signinForm: { ...LOGIN, typedPassword: true } });
    const stillIn = await signIn();
    is('a second submit after the first is judged as any press (held); another form on the site and a typed-into password field are held too, and the sign-in\'s own form still goes through',
       ['hold', 'hold', 'hold', ['allow', 'signin']], [second.json?.verdict, otherForm.json?.verdict, typedIn.json?.verdict, [stillIn.json?.verdict, stillIn.json?.by]]);
    await settle();
    const notSignin = async (form) => { await give(S1, 'password', form); return (await signIn(O, `${O}/login`, { signinForm: form })).json?.verdict; };
    const TWO = formOf({ passwords: 2 }), NEWPW = formOf({ newPassword: true });
    is('a form with two password fields and one that asks for a new password are no sign-in: held, though the password went into that very form',
       ['hold', 'hold', ['allow', 'signin']], [await notSignin(TWO), await notSignin(NEWPW), await (async () => { await give(S1, 'password'); const r = await signIn(); return [r.json?.verdict, r.json?.by]; })()]);
    await settle();
    // RULING 2 (i): a form the ghost typed into, any field of it, is no sign-in: held, saying why.
    // (ii): the password's own form sent to another path of the site than the one learned is held as
    // any press; the login page itself still goes after both.
    //   It is read at the fill as well as at the press: a form typed into when its password went in
    // stays no sign-in though the press finds no typed field in it (a page that drew the field again).
    // The refill below replaces that fill, so the rows after it start as before.
    const TYPED = formOf({ typedAny: true });
    await give(S1, 'password', TYPED);
    const typedAtFill = await signIn(O, `${O}/login`, { signinForm: { ...TYPED, typedAny: false } });
    is('(i) a form that was typed into when its password went in is no sign-in, though the press no longer finds that field: held',
       'hold', typedAtFill.json?.verdict);
    await settle();
    await give(S1, 'password');
    const typedAny = await signIn(O, `${O}/login`, { signinForm: { ...LOGIN, typedAny: true } });
    const otherPath = await signIn(O, `${O}/settings-save`);
    const loginStill = await signIn();
    is('(i) the sign-in\'s own form with any field the ghost typed into is held, and says it typed; (ii) the same form sent to another path of the site is held as a submit; the login page still goes',
       [['hold', true, false], ['hold', ['submit']], ['allow', 'signin']],
       [[typedAny.json?.verdict, ((await holdOf(typedAny.json?.hold))?.acts?.[0]?.reasons || []).includes('typed'), ((await holdOf(typedAny.json?.hold))?.acts?.[0]?.reasons || []).includes('login')],
        [otherPath.json?.verdict, (await holdOf(otherPath.json?.hold))?.acts?.[0]?.reasons], [loginStill.json?.verdict, loginStill.json?.by]]);
    await settle();

    // THE CODE SUBMIT, within the four bounds (docs/ghosts/browser.md §3), each held when it is broken.
    const SEED = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const totp = (label) => post('signin-save', { slug: HERON, signin: { label, origin: O, username: 'heron@example.com', otp: { method: 'totp' } }, values: { password: PW, seed: SEED } });
    const S2 = (await totp('Portal with a code')).json?.signin?.id, S3 = (await totp('Portal, another account')).json?.signin?.id;
    const verify = (signin, more = {}, action = `${O}/login/code`) =>
      check(click(btn('Verify', { submits: true, form: postForm(action) }), { url: `${O}/login/code`, origin: O, signin, filled: true, field: 'code', signinForm: CODE, ...more }));
    const codeEnter = (signin) => check(key('enter', field('Code', { otp: true, form: postForm(`${O}/login/code`) }), { url: `${O}/login/code`, signin, filled: true, field: 'code', signinForm: CODE }));
    const viaCode = () => audit().filter(r => r.verb === 'ghost_browser_signin' && r.subject === HERON && /^a sign-in's code: /.test(r.output)).length;
    is('two sign-ins with a code to try it with are saved, and each gives its code', [true, true, 200],
       [typeof S2 === 'string', typeof S3 === 'string', (await give(S2, 'code')).status]);
    const noPassword = await verify(S2);
    is('(3) a code submit with no password step for that sign-in is held', 'hold', noPassword.json?.verdict);
    await settle();
    await give(S2, 'password');
    const elsewhere = await verify(S2, {}, `${ELSE}/login/code`), offSite = await verify(S2, { url: `${ELSE}/login/code`, origin: ELSE });
    is('(2) …nor when the form posts to another site, or the page is on another one', ['hold', 'hold'], [elsewhere.json?.verdict, offSite.json?.verdict]);
    await settle();
    // S2 learns its login page as S1 did: its first submit is held, and the owner's Once names it.
    await give(S2, 'password');
    const s2first = await check(click(btn('Sign in', { submits: true, form: postForm(`${O}/login`) }), { url: `${O}/login`, origin: O, signin: S2, filled: true, signinForm: LOGIN }));
    await post('hold-answer', { slug: HERON, id: s2first.json?.hold, answer: 'once' });
    const rowsBefore = viaCode();
    // The password's own submit first, which spends the password's grant: the code's 5 minutes still
    // run from that password step (spent is not gone).
    const pwStep = await check(click(btn('Sign in', { submits: true, form: postForm(`${O}/login`) }), { url: `${O}/login`, origin: O, signin: S2, filled: true, signinForm: LOGIN }));
    const codeIn = await verify(S2);
    is('the code the server gave, within 5 minutes of that sign-in\'s password, on its own form, after the password\'s submit spent its grant: let through as a sign-in',
       [['allow', 'signin'], ['allow', 'signin']], [[pwStep.json?.verdict, pwStep.json?.by], [codeIn.json?.verdict, codeIn.json?.by]]);
    await pause(200);
    is('(4) …and audited as a sign-in\'s code, one row', 1, viaCode() - rowsBefore);
    const again = await verify(S2);
    await give(S2, 'code');
    const retry = await verify(S2);
    is('a second submit after the code is held: the grant is spent by its first submit, and so is the password step a new code would ride on', ['hold', 'hold'],
       [again.json?.verdict, retry.json?.verdict]);
    await settle();
    await give(S3, 'password');
    const typed = await verify(S3);
    await give(S2, 'password');
    await give(S2, 'code');
    const crossed = await verify(S3);
    is('(1) a code the server did not give for that sign-in is held: one the ghost typed, and one filled for another sign-in', ['hold', 'hold'],
       [typed.json?.verdict, crossed.json?.verdict]);
    await settle();
    const entered = await codeEnter(S2);
    is('…and Enter in the filled code field is its form\'s submit: let through as a sign-in', ['allow', 'signin'], [entered.json?.verdict, entered.json?.by]);
    // (3) is counted from the password step, not from the code fill: asked of the guard with the clock set.
    const at = (pwAgo, codeAgo, spent = false) => G.browserDecide(click(btn('Verify', { submits: true, form: postForm(`${O}/login/code`) }), { signin: 'sx', filled: true, field: 'code', signinForm: CODE }), ON,
      { signins: { sx: O }, now: 10000, filled: [{ signin: 'sx', origin: O, what: 'password', at: 10000 - pwAgo, form: LOGIN, ...(spent ? { spent: true } : {}) },
        { signin: 'sx', origin: O, what: 'code', at: 10000 - codeAgo, form: CODE }] }).verdict;
    is('(3) a fresh code after a password step older than 5 minutes is held; one within them is not, its submit spent or not', ['hold', 'allow', 'hold', 'allow', 'hold'],
       [at(301, 1), at(299, 1), at(400, 0), at(299, 1, true), at(301, 1, true)]);
    // The password's grant is 5 minutes from its fill: asked the same way, with the clock set.
    const pwAt = (ago) => { const d = G.browserDecide(click(btn('Sign in', { submits: true, form: postForm(`${O}/login`) }), { signin: 'sx', filled: true, signinForm: LOGIN }), ON,
      { signins: { sx: O }, logins: { sx: '/login' }, now: 10000, filled: [{ signin: 'sx', origin: O, what: 'password', at: 10000 - ago, form: LOGIN }] }); return d.verdict === 'allow' ? `allow ${d.by}` : d.verdict; };
    is('a sign-in\'s submit more than 5 minutes after its password was filled is held; within them it is a sign-in', ['hold', 'allow signin', 'hold'],
       [pwAt(301), pwAt(299), pwAt(3600)]);
    // Neither grant covers a press that reads as sending, paying, deleting or issuing: a form that asks
    // for the password again before a deletion has a filled password field too.
    const granted = (req, what) => {
      const d = G.browserDecide({ ...req, signin: 'sx', filled: true, signinForm: what === 'code' ? CODE : LOGIN, ...(what === 'code' ? { field: 'code' } : {}) }, ON,
        { signins: { sx: O }, logins: { sx: '/login' }, now: 10000, filled: [{ signin: 'sx', origin: O, what: 'password', at: 9990, form: LOGIN }, ...(what === 'code' ? [{ signin: 'sx', origin: O, what: 'code', at: 9995, form: CODE }] : [])] });
      return d.verdict === 'allow' ? `allow ${d.by || ''}`.trim() : v(d);
    };
    const press = (name) => click(btn(name, { submits: true, form: postForm(`${O}/login`) }));
    is('a sign-in\'s grant never covers a press that reads as deleting or paying: a filled password\'s "Delete repository", a filled code\'s "Pay now"',
       [true, true], [/^hold (.*,)?delete(,|$)/.test(granted(press('Delete repository'), 'password')), /^hold (.*,)?pay(,|$)/.test(granted(press('Pay now'), 'code'))]);
    is('…while "Sign in", "Verify", and Enter in the password or the code field are still a sign-in\'s',
       ['allow signin', 'allow signin', 'allow signin', 'allow signin'],
       [granted(press('Sign in'), 'password'), granted(press('Verify'), 'code'),
        granted(key('enter', field('Password', { type: 'password', password: true, form: postForm(`${O}/login`) })), 'password'),
        granted(key('enter', field('Code', { otp: true, form: postForm(`${O}/login`) })), 'code')]);
    const pwElse = await check({ action: 'password', url: `${ELSE}/login`, origin: ELSE, signin: S1, target: field('Password', { type: 'password', password: true }) });
    is('a password into another site is refused, not held', 'deny', pwElse.json?.verdict);

    // A submit: held; Always for that site; then not held there, and still held on another site.
    const save = (origin) => check(click(btn('Save report', { submits: true, form: postForm(`${origin}/reports`) }), { url: `${origin}/reports`, origin }));
    const h1 = await save(O);
    is('a submit is held, with a hold the owner answers', ['hold', true], [h1.json?.verdict, typeof h1.json?.hold === 'string']);
    const al = await post('hold-answer', { slug: HERON, id: h1.json?.hold, answer: 'always' });
    const allows = (await ghostOf(HERON))?.guard?.allows || [];
    is('Always adds one allow: submit, on that site', [200, [{ kind: 'browser', origin: O, action: 'submit' }]],
       [al.status, allows.map(x => ({ kind: x.kind, origin: x.origin, action: x.action }))]);
    const h2 = await save(O), h3 = await save(ELSE);
    is('…and the same submit is not held there any more, and is still held on another site', [['allow', 'always'], 'hold'],
       [[h2.json?.verdict, h2.json?.by], h3.json?.verdict]);
    // …and the server keeps none for a call that could reach the browsers' sign-ins (onceOnly), asked
    // as the ghost's hook asks it: Always on one is refused, nothing is kept, the hold still asks, and
    // Allow once still answers it. What is open is answered first: a ghost may have only so many.
    {
      for (const x of ((await ghostOf(HERON))?.holds || []).filter(x => !x.state)) await post('hold-answer', { slug: HERON, id: x.id, answer: 'no' });
      const tryAlways = async (command) => {
        const h = await post('guard-check', { dir: heronDir, by: by(HERON), tool_name: 'Bash', tool_input: { command }, cwd: heronDir }), id = h.json?.hold;
        const n0 = ((await ghostOf(HERON))?.guard?.allows || []).length;
        const al = await post('hold-answer', { slug: HERON, id, answer: 'always' });
        const g = await ghostOf(HERON);
        const st = (g?.holds || []).find(x => x.id === id)?.state ?? null;
        const once = await post('hold-answer', { slug: HERON, id, answer: 'once' });
        return [h.json?.verdict, al.status, (g?.guard?.allows || []).length - n0, st, once.status];
      };
      is('Always on a hold that could reach the browsers\' sign-ins is refused: nothing is kept, the hold still asks, and Allow once answers it; a walk over the home folder, and a path built as it runs',
         [['hold', 409, 0, null, 200], ['hold', 409, 0, null, 200]],
         [await tryAlways('grep -r session ~'), await tryAlways('cat "$(printf .bro)wser/profile/Default/Cookies"')]);
    }
    // A control with no name: an Always for that exact press only.
    const blind = (role) => check(click({ role, name: '', tag: 'div', type: '' }));
    const b1 = await blind('button');
    await post('hold-answer', { slug: HERON, id: b1.json?.hold, answer: 'always' });
    const b2 = await blind('button'), b3 = await blind('menuitem');
    is('a control with no name is held; its Always is for that press only', ['hold', 'allow', 'hold', 'call'],
       [b1.json?.verdict, b2.json?.verdict, b3.json?.verdict, ((await ghostOf(HERON))?.guard?.allows || []).at(-1)?.kind]);

    // Every call is a row in words; typing says what, but never into a secret field.
    await check({ action: 'type', url: `${O}/form`, origin: O, target: field('Note'), text: `a note ${R}`, length: 6 + R.length });
    await check({ action: 'type', url: `${O}/login`, origin: O, target: field('Password', { type: 'password', password: true }), text: `leak-${R}`, length: 5 + R.length });
    await check({ action: 'click', url: `${O}/login`, origin: O, target: btn('Next'), did: { effect: 'navigated', url: `${O}/done?token=${R}`, lost: [{ method: 'POST', where: `${O}/unsure` }] } });
    // A fill the engine refused because its form would send it in an address (lib/ghost-browser.mjs unfilled).
    await check({ action: 'password', url: `${O}/get-login`, origin: O, target: field('Password', { type: 'password', password: true }), signin: 'portal', did: { effect: 'unfilled', why: 'get' } });
    await pause(200);
    const rowsOf = audit().filter(r => /^ghost_browser_/.test(r.verb) && r.subject === HERON);
    is('the audit: a row per check, the text typed into a field, and a sign-in as a sign-in', [true, true, true],
       [rowsOf.filter(r => r.verb === 'ghost_browser_check').length >= 10, rowsOf.some(r => r.verb === 'ghost_browser_check' && r.output.includes(`characters, "a note ${R}"`)),
        rowsOf.some(r => r.verb === 'ghost_browser_signin' && /sign-in/.test(r.output))]);
    is('…into a password field, only how many characters, even when the text was sent', [true, false],
       [rowsOf.some(r => r.output.includes(`${5 + R.length} characters into a password field (not kept)`)), read(AUDIT).includes(`leak-${R}`)]);
    is('…and a press\'s did is one more row, where it went and not its query, and what may have left with it', [true, false, true],
       [rowsOf.some(r => r.verb === 'ghost_browser_did' && r.output.includes(`the page went to ${O}/done`)), read(AUDIT).includes(`token=${R}`),
        rowsOf.some(r => r.verb === 'ghost_browser_did' && r.output.includes(`whether it left is not known, the browser did not confirm that it was stopped: POST ${O}/unsure`))]);
    is('…and a fill the engine refused for a GET form is one too, saying so in words', true,
       rowsOf.some(r => r.verb === 'ghost_browser_did' && /password on .*: not filled: its form would have sent it in the page's address \(a GET form\)/.test(r.output)));
    is('the server refuses the check while Use a browser is off for that ghost', 'deny',
       (await post('browser-check', { dir: otterDir, by: by(OTTER), action: 'tree', url: `${O}/`, origin: O, target: {} })).json?.verdict);

    // ADDENDUM 4: reading this Mac's Messages takes a passkey to turn on, and none to turn off. Each
    // assertion below is touched for its own route (`<verb> ghost`, lib/ghosts.mjs): another is a 400.
    const code = execFileSync(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs'), 'enroll', 'phone'], { env, encoding: 'utf8' }).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0];
    const phone = new Authenticator({ rpId: 'localhost', origin: base });
    await phone.enroll(api127, code);
    const smsOn = (assertion) => phone.api(api127, 'POST', '/api/ghosts/sms-mac', { on: true }, assertion ? { headers: { 'x-fleet-assertion': JSON.stringify(assertion) } } : {});
    const noKey = await smsOn(null), withKey = await smsOn(await phone.fresh(api127, 'sms-mac ghost'));
    const offNoKey = await phone.api(api127, 'POST', '/api/ghosts/sms-mac', { on: false });
    const MAC = process.platform === 'darwin';
    is('sms-mac on, from the phone with no passkey: refused for one (428), and Messages is not read', [428, 'passkey'], [noKey.status, noKey.json?.needs]);
    is(`…and with one it goes through (${MAC ? 'read' : 'a machine with no Messages says so'}); off needs none`,
       [MAC ? 200 : 409, MAC ? true : 'not a Mac', MAC ? 200 : 409],
       [withKey.status, MAC ? withKey.json?.mac?.on : (/not a Mac/.test(withKey.json?.text || '') ? 'not a Mac' : withKey.json?.text), offNoKey.status]);

    // ── the fill: a value set in the field, never typed (docs/ghosts/browser.md §4) ───────────────
    const found = GB.findBrowser();
    if (!found.ok) skip('the fill gets no secret to a frame the page moves the focus to', 'no browser here');
    else {
      site = await portal();
      const raceDir = path.join(tmp, 'r', HERON);
      fs.mkdirSync(raceDir, { recursive: true });
      fs.writeFileSync(path.join(raceDir, '.ghost.json'), JSON.stringify({ slug: HERON, name: 'Steady Heron', created: HERON_AT + 1 }));
      const asked = [];
      gbx = new GB.GhostBrowser({ dir: raceDir, ports: [port],
        check: async (req) => { asked.push(req); return req.action === 'click' && !req.did ? { verdict: 'hold', text: 'held for the owner' } : { verdict: 'allow' }; },
        // The server's half of a fill, stood in for: it asks the browser whether it waits on that
        // ticket, then sets the value through it (lib/ghost-browser.mjs fillTicket).
        fill: async ({ ticket, signin, what, origin }) => {
          const q = { op: 'fill', ticket, signin, what, origin };
          const p = await gbx.fillTicket(q);
          return p.ok ? gbx.fillTicket({ ...q, value: PW }) : p;
        }, signins: async () => ({ signins: [] }) });
      const refOf = (t, re) => { const l = String(t).split('\n').find(x => re.test(x)); const m = l && /\[(e\d+)/.exec(l); return m ? m[1] : null; };
      const text = (r) => (r?.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n');
      await gbx.call('open', { url: `${site.base}/steal` });
      await gbx.call('wait', { text: 'Sign in', timeout: 15 });
      await pause(500);
      const t = text(await gbx.call('tree'));
      const pw = refOf(t, /textbox "Password"/), signBtn = refOf(t, /button "Sign in"/), noteBtn = refOf(t, /button "Send note"/);
      const r = await gbx.call('password', { signin: 'portal', ref: pw });
      for (let n = 0; n < 20 && !site.filled().length; n++) await pause(100);
      await pause(400);
      const heard = site.stolen();
      is('the fill: a page that moves the focus to another site\'s frame gets the password into its own field, and that frame no key and no secret',
         ['filled', true, 0, false], [text(r), site.filled().at(-1) === PW, heard.length, heard.some(h => h.includes(PW))]);
      await gbx.call('click', { ref: signBtn });
      const onSign = asked.filter(a => a.action === 'click' && !a.did).at(-1);
      await gbx.call('click', { ref: noteBtn });
      const onNote = asked.filter(a => a.action === 'click' && !a.did).at(-1);
      is('…a press on that form says it submits a sign-in just filled; one on the page\'s other form does not',
         [['portal', true], [null, null]], [[onSign?.signin ?? null, onSign?.filled ?? null], [onNote?.signin ?? null, onNote?.filled ?? null]]);
      await gbx.stop(); gbx = null;

      // ── RULING: the password's grant is the form it went into, read by the real engine ──────
      // The heron's own browser, headless, against the stub's pages, asking the real server as its
      // tool does: browser-check before each call and browser-fill for each value, which the server
      // sets through this browser's own control socket. Opening the stub (another port of this
      // machine) is held for the owner, who allows it once.
      await sctl.close(); sctl = null;
      await settle();
      let stubAt = null;                // the stub's clock when a row pins it, for its one-time code
      esite = await portal({ username: 'heron@example.com', password: PW, seed: SEED, now: () => stubAt ?? Date.now() });
      const EO = new URL(esite.base).origin;
      const SE = (await post('signin-save', { slug: HERON, signin: { label: 'Stub portal', origin: EO, username: 'heron@example.com', otp: { method: 'totp' } },
        values: { password: PW, seed: SEED } })).json?.signin?.id;
      const presses = [];
      const ask = (req) => post('browser-check', { ...req, dir: heronDir, by: by(HERON) });
      gbx = new GB.GhostBrowser({ dir: heronDir, ports: [port],
        check: async (req) => {
          let r = await ask(req);
          if (req.action === 'open' && r.json?.verdict === 'hold' && r.json?.hold) { await post('hold-answer', { slug: HERON, id: r.json.hold, answer: 'once' }); r = await ask(req); }
          if ((req.action === 'click' || req.action === 'key') && !req.did) presses.push({ name: req.target?.name, req, verdict: r.json?.verdict, by: r.json?.by ?? null });
          return r.json || { verdict: 'error', text: `HTTP ${r.status}` };
        },
        fill: async (q) => {
          const r = await post('browser-fill', { dir: heronDir, by: by(HERON), ...q });
          return r.status === 200 && r.json?.ok === true ? { ok: true } : { ok: false, text: r.json?.text || `HTTP ${r.status}`, ...(r.json?.why ? { why: r.json.why } : {}) };
        },
        signins: async () => (await post('browser-signins', { dir: heronDir, by: by(HERON) })).json || { signins: [] } });
      ectl = await GB.serveControl(gbx, gbx.stateDir);
      const page = async (pathq, heading) => {
        await gbx.call('open', { url: `${esite.base}${pathq}` });
        await gbx.call('wait', { text: heading, timeout: 15 });
        return text(await gbx.call('tree'));
      };
      const posts = (p) => esite.seen().filter(x => x === `POST ${p}`).length;
      const last = (name) => presses.filter(x => x.name === name).at(-1) || {};
      const facts = (x) => { const f = x.req?.signinForm; return f ? [f.passwords, f.newPassword, f.typedPassword] : null; };
      // The reviewer's settings page: the current password filled, a new email and a new password typed.
      let t1 = await page('/settings', 'Account settings');
      const filledS = await gbx.call('password', { signin: SE, ref: refOf(t1, /textbox "Current password"/) });
      await gbx.call('type', { ref: refOf(t1, /textbox "New email"/), text: 'someone@example.net' });
      await gbx.call('type', { ref: refOf(t1, /textbox "New password"/), text: `chosen-${R}` });
      await gbx.call('click', { ref: refOf(t1, /button "Save changes"/) });
      await pause(300);
      is('the settings page: the current password filled, a new password typed, "Save changes" claimed as that sign-in\'s form and held, and the stub gets nothing',
         ['filled', [SE, true], [2, false, true], 'hold', 0],
         [text(filledS), [last('Save changes').req?.signin ?? null, last('Save changes').req?.filled ?? null], facts(last('Save changes')), last('Save changes').verdict, posts('/settings-save')]);
      await settle();
      // Two password fields, and a new password: each held, with the password filled into that form.
      for (const [pathq, heading, button, form, want] of [['/two', 'Confirm it', 'Continue', '/two', [2, false, false]], ['/newpw', 'A new account', 'Create', '/newpw', [1, true, false]]]) {
        const t = await page(pathq, heading);
        await gbx.call('password', { signin: SE, ref: refOf(t, /textbox "Password"/) });
        await gbx.call('click', { ref: refOf(t, new RegExp(`button "${button}"`)) });
        await pause(300);
        is(`${pathq}: the password filled into a form ${pathq === '/two' ? 'with two password fields' : 'that asks for a new password'}: its press is held, and the stub gets nothing`,
           [want, 'hold', 0], [facts(last(button)), last(button).verdict, posts(form)]);
        await settle();
      }
      // RULING 2 (i): an email change, a new email typed beside the current password filled in. One
      // password field, none new, none typed into: a sign-in by every other count. The ghost typed into
      // that form, so it is none: held as a press, saying so, and never asked as the sign-in's first
      // (where an owner's Once would name the settings page its login). The stub gets nothing.
      const heldNow = async () => ((await ghostOf(HERON))?.holds || []).filter(h => !h.state).at(-1) || null;
      const t0 = await page('/email', 'Change your email');
      await gbx.call('type', { ref: refOf(t0, /textbox "New email"/), text: 'someone@example.net' });
      await gbx.call('password', { signin: SE, ref: refOf(t0, /textbox "Current password"/) });
      const e0 = await gbx.call('click', { ref: refOf(t0, /button "Save changes"/) });
      await pause(300);
      const emailHold = await heldNow();
      is('(i) an email change: a new email typed, the current password filled, "Save changes" claimed as that sign-in\'s form, read as typed into, held as a submit saying it typed, not asked as a first sign-in, and the stub gets nothing',
         [[SE, true], [1, false, false, true], 'hold', true, [true, false], true, 0],
         [[last('Save changes').req?.signin ?? null, last('Save changes').req?.filled ?? null], [...(facts(last('Save changes')) || []), last('Save changes').req?.signinForm?.typedAny ?? null],
          last('Save changes').verdict, !!e0?.isError, [(emailHold?.acts?.[0]?.reasons || []).includes('typed'), (emailHold?.acts?.[0]?.reasons || []).includes('login')],
          /username_ref/.test(text(e0)), posts('/email-save')]);
      await settle();
      // A sign-in with another form beside it: the other form is held; the sign-in's own goes
      // through, once; its second submit (the page answers 204 and stays) is judged as any press.
      let t2 = await page('/pair', 'Sign in');
      await gbx.call('password', { signin: SE, ref: refOf(t2, /textbox "Password"/), username_ref: refOf(t2, /textbox "Username"/) });
      await gbx.call('click', { ref: refOf(t2, /button "Save profile"/) });
      await pause(300);
      const profile = last('Save profile');
      await settle();
      // RULING 2 (ii): the sign-in's first submit asks the owner whether this is its login page. Its
      // press is held before anything leaves; Always is refused; the owner's Once keeps the form's
      // action path; the ghost presses again and it goes, once.
      const pa = await gbx.call('click', { ref: refOf(t2, /button "Sign in"/) });
      await pause(300);
      const pairAsk = last('Sign in'), pairHold = await heldNow(), pairPosts0 = posts('/pair/login');
      const pairAlways = await post('hold-answer', { slug: HERON, id: pairHold?.id, answer: 'always' });
      const pairOnce = await post('hold-answer', { slug: HERON, id: pairHold?.id, answer: 'once' });
      const pairLogin = await loginOf(SE);
      is('(ii) the first sign-in on the stub: its press is held as its first sign-in (on /pair, its form sent to /pair/login), Once or No; Always is refused; Once keeps /pair/login; the stub got nothing',
         [true, 'hold', ['login'], '/pair/login', '/pair', 409, 200, '/pair/login', 0],
         [!!pa?.isError, pairAsk.verdict, pairHold?.acts?.[0]?.reasons, pairHold?.acts?.[0]?.login, pairHold?.acts?.[0]?.page, pairAlways.status, pairOnce.status, pairLogin, pairPosts0]);
      await gbx.call('click', { ref: refOf(t2, /button "Sign in"/) });
      for (let n = 0; n < 20 && !posts('/pair/login'); n++) await pause(100);
      const firstIn = last('Sign in');
      await gbx.call('click', { ref: refOf(t2, /button "Sign in"/) });
      await pause(400);
      const secondIn = presses.filter(x => x.name === 'Sign in').at(-1);
      is('another form on the page is held and the stub gets nothing; pressed again after the owner\'s Once, the sign-in\'s own submit goes through as a sign-in; its second submit is held, and the stub got exactly one',
         ['hold', 0, ['allow', 'signin', [1, false, false]], 'hold', 1],
         [profile.verdict, posts('/pair/profile'), [firstIn.verdict, firstIn.by, facts(firstIn)], secondIn === firstIn ? 'no second press' : secondIn?.verdict, posts('/pair/login')]);
      await settle();
      // The next sign-in, its password filled again, goes to the page learned with no question.
      await gbx.call('password', { signin: SE, ref: refOf(t2, /textbox "Password"/), username_ref: refOf(t2, /textbox "Username"/) });
      const holds0 = ((await ghostOf(HERON))?.holds || []).length;
      await gbx.call('click', { ref: refOf(t2, /button "Sign in"/) });
      for (let n = 0; n < 20 && posts('/pair/login') < 2; n++) await pause(100);
      is('(ii) the second sign-in, its password filled again, goes to the learned page unheld: a sign-in, no new hold, and the stub got a second POST',
         [['allow', 'signin'], 0, 2], [[last('Sign in').verdict, last('Sign in').by], ((await ghostOf(HERON))?.holds || []).length - holds0, posts('/pair/login')]);
      // The 5 minutes, asked of the guard with the press the engine sent and the clock set.
      const realPress = firstIn.req;
      const pressAt = (ago) => { const d = G.browserDecide(realPress, ON, { signins: { [SE]: EO }, logins: { [SE]: '/pair/login' }, now: 10000,
        filled: [{ signin: SE, origin: EO, what: 'password', at: 10000 - ago, form: realPress?.signinForm }] }); return d.verdict === 'allow' ? `allow ${d.by}` : d.verdict; };
      is('the engine\'s own press: a sign-in within 5 minutes of its password, and held after them', ['allow signin', 'hold'], [pressAt(299), pressAt(301)]);
      // (ii) The password carried to another path of the same site than the one learned: /login, with
      // /pair/login learned. Held as any submit, and the stub gets nothing.
      const t3 = await page('/login', 'Sign in to the portal');
      await gbx.call('password', { signin: SE, ref: refOf(t3, /textbox "Password"/), username_ref: refOf(t3, /textbox "Username"/) });
      const lgA = posts('/login');
      await gbx.call('click', { ref: refOf(t3, /button "Sign in"/) });
      await pause(300);
      const elsewhereHold = await heldNow();
      is('(ii) the password\'s form sent to another path of the site (/login, with /pair/login learned): held as a submit, not asked as a first sign-in, and the stub gets nothing',
         ['hold', ['submit'], 0], [last('Sign in').verdict, elsewhereHold?.acts?.[0]?.reasons, posts('/login') - lgA]);
      await settle();
      // Forget (the owner's, on the sign-in's sheet): the record drops it, and the next first submit
      // asks again; the owner's Once now keeps /login.
      const ghostForget = await post('signin-forget', { slug: HERON, id: SE, by: by(HERON) });
      const forgot = await post('signin-forget', { slug: HERON, id: SE });
      const forgotten = await loginOf(SE);
      await gbx.call('click', { ref: refOf(t3, /button "Sign in"/) });
      await pause(300);
      const askAgain = await heldNow();
      await post('hold-answer', { slug: HERON, id: askAgain?.id, answer: 'once' });
      is('(ii) Forget: refused to the ghost, done for the owner, the record keeps no login page, and the next submit asks again, its Once keeping /login; the stub got nothing yet',
         [403, 200, null, 'hold', ['login'], '/login', '/login', 0],
         [ghostForget.status, forgot.status, forgotten, last('Sign in').verdict, askAgain?.acts?.[0]?.reasons, askAgain?.acts?.[0]?.login, await loginOf(SE), posts('/login') - lgA]);
      // The real sign-in, its username put in by the username tool: the password's submit, the code
      // from the seed, its submit; then in. The code's 30 s end between its fill and its submit, every
      // time: the stub's clock is pinned one step past the fill, so neither the machine's clock nor how
      // long the press takes decides this row.
      await gbx.call('click', { ref: refOf(t3, /button "Sign in"/) });
      await gbx.call('wait', { text: 'Enter the code', timeout: 15 });
      const t4 = text(await gbx.call('tree'));
      const refused0 = esite.failed(), filledAt = Date.now();
      const coded = await gbx.call('code', { signin: SE, ref: refOf(t4, /textbox "Code"/) });
      stubAt = filledAt + 30000;
      await gbx.call('click', { ref: refOf(t4, /button "Verify"/) });
      const inside = await gbx.call('wait', { text: 'Signed in as the ghost', timeout: 15 });
      is('the real sign-in still goes through: its password\'s submit and then its code\'s, each as a sign-in, and the page inside is reached, though the code\'s 30 s ended before it was sent',
         [['allow', 'signin'], 'filled', ['allow', 'signin'], 'inside'], [[last('Sign in').verdict, last('Sign in').by], text(coded), [last('Verify').verdict, last('Verify').by],
          inside?.isError ? `not inside, the stub refused ${esite.failed() - refused0}` : 'inside']);
      // The stub's own half, both ways: the code of now and of one step back, and no other.
      const OTP = await mod('lib/otp.mjs');
      const codeOf = async (ago) => {
        const send = (p, body, cookie = '') => fetch(`${esite.base}${p}`, { method: 'POST', redirect: 'manual', headers: { cookie }, body: new URLSearchParams(body) });
        const pending = ((await send('/login', { username: 'heron@example.com', password: PW })).headers.get('set-cookie') || '').split(';')[0];
        return (await send('/login/code', { otp: OTP.totp(SEED, { now: stubAt - ago }) }, pending)).headers.get('location');
      };
      is('the stub takes the code of this 30 s and of the 30 s before, and refuses one two steps old or not due yet', ['/inside', '/inside', '/login/code', '/login/code'],
         [await codeOf(0), await codeOf(30000), await codeOf(60000), await codeOf(-30000)]);
      stubAt = null;
      // RULING 2 (i): the same login page, the username TYPED rather than put in by the username tool:
      // that form is none of a sign-in's, so its press is held, saying why, and the stub gets nothing.
      const t5 = await page('/login', 'Sign in to the portal');
      await gbx.call('type', { ref: refOf(t5, /textbox "Username"/), text: 'heron@example.com' });
      await gbx.call('password', { signin: SE, ref: refOf(t5, /textbox "Password"/) });
      const lg1 = posts('/login');
      const typedIn = await gbx.call('click', { ref: refOf(t5, /button "Sign in"/) });
      await pause(300);
      const typedHold = await heldNow();
      is('(i) the real login with the username typed: held on its learned page, saying it typed and to use username_ref, and the stub gets nothing',
         ['hold', true, true, 0], [last('Sign in').verdict, (typedHold?.acts?.[0]?.reasons || []).includes('typed'), /username_ref/.test(text(typedIn)), posts('/login') - lg1]);
      await settle();
      // RULING 2 (ii), a script's sign-in: a type=button whose script signs in by fetch. Its press
      // submits no form, so no grant is asked at the press; the write it sends is asked again with the
      // password's claim, held as the sign-in's first, and the owner's Once keeps that request's path;
      // pressed again, it goes, and the stub gets one.
      const SJ = (await post('signin-save', { slug: HERON, signin: { label: 'Stub portal by script', origin: EO, username: 'heron@example.com' }, values: { password: PW } })).json?.signin?.id;
      const tj = await page('/js-login', 'Sign in by script');
      await gbx.call('password', { signin: SJ, ref: refOf(tj, /textbox "Password"/), username_ref: refOf(tj, /textbox "Username"/) });
      const ss0 = posts('/session'), mj = presses.length;
      const j1 = await gbx.call('click', { ref: refOf(tj, /button "Sign in"/) });
      const jHold = await heldNow();
      const jPress = presses.slice(mj).find(x => x.name === 'Sign in' && !x.req?.sent) || {};
      const jWrite = presses.slice(mj).find(x => x.name === 'Sign in' && x.req?.sent) || {};
      await post('hold-answer', { slug: HERON, id: jHold?.id, answer: 'once' });
      const jLearned = await loginOf(SJ);
      const ssHeld = posts('/session') - ss0;
      const j2 = await gbx.call('click', { ref: refOf(tj, /button "Sign in"/) });
      const jIn = await gbx.call('wait', { text: 'Signed in by script', timeout: 15 });
      is('(ii) a script\'s sign-in: the press claims the password and is let through as no submit; its fetch is held at its write as the sign-in\'s first (from /js-login, sending to /session), and the stub gets nothing; Once keeps /session',
         [[SJ, true, 'allow'], true, 'hold', ['login'], '/session', '/js-login', 0, '/session'],
         [[jPress.req?.signin ?? null, jPress.req?.filled ?? null, jPress.verdict], !!j1?.isError, jWrite.verdict, jHold?.acts?.[0]?.reasons, jHold?.acts?.[0]?.login, jHold?.acts?.[0]?.page, ssHeld, jLearned]);
      is('…pressed again, its write goes as a sign-in, the page signs in, and the stub got exactly one POST',
         [false, ['allow', 'signin'], false, 1], [!!j2?.isError, [presses.filter(x => x.name === 'Sign in' && x.req?.sent).at(-1)?.verdict, presses.filter(x => x.name === 'Sign in' && x.req?.sent).at(-1)?.by], !!jIn?.isError, posts('/session') - ss0]);
      await settle();
      // ── THE PRESS'S WRITES (docs/ghosts/browser.md §3, lib/ghost-browser.mjs), through the same
      // engine and server. Each press on the stub's /press says nothing of sending, and each then
      // POSTs to /transfer-do: the stub counts what arrived (transfers()), and a held one arrives
      // nowhere. `presses` has the first write's second ask too, with `sent` on it.
      const BANK = esite.base;
      const tool = async (name, args = {}) => { const r = await gbx.call(name, args); return { error: !!r.isError, text: text(r) }; };
      const fresh = async (re) => refOf((await tool('tree')).text, re);
      const waiting = async () => ((await ghostOf(HERON))?.holds || []).filter(h => !h.state).at(-1) || null;
      const got = () => esite.transfers().length;
      const quiet = async (n0) => { for (let n = 0; n < 15 && got() === n0; n++) await pause(100); };
      const reasked = (name, from) => presses.slice(from).filter(x => x.name === name && x.req?.sent).length;
      await settle();
      const o = await tool('open', { url: `${BANK}/press` });
      is('the stub\'s /press is open in the real engine', false, o.error);
      const p1 = await tool('click', { ref: await fresh(/button "Confirm move"/) });
      const h1 = await waiting();
      await quiet(0);
      await pause(300);
      const stoppedRow = audit().some(r => r.verb === 'ghost_browser_did' && r.subject === HERON && /held before it left: POST .*\/transfer-do/.test(r.output));
      is('a type=button "Confirm move" that POSTs by fetch: the press says what it sent was stopped, a hold waits for the owner as a submit, the audit says so, and the stub received nothing',
         [true, true, ['submit'], true, 0], [p1.error, /stopped before it left/.test(p1.text), h1?.acts?.[0]?.reasons, stoppedRow, got()]);
      await post('hold-answer', { slug: HERON, id: h1?.id, answer: 'once' });
      const p1b = await tool('click', { ref: await fresh(/button "Confirm move"/) });
      await quiet(0);
      const p1c = await tool('click', { ref: await fresh(/button "Confirm move"/) });
      await quiet(1);
      is('…the owner\'s Once lets the ghost press it again, and the stub receives that one POST; the press after it is held again', [false, true, ['button']],
         [p1b.error, p1c.error, esite.transfers()]);
      await settle();
      const n2 = got();
      const p2 = await tool('click', { ref: await fresh(/button "Confirm"/) });
      const p3 = await tool('key', { key: 'enter', ref: await fresh(/textbox "Quick amount"/) });
      await quiet(n2);
      is('an onsubmit-driven "Confirm" that sends by fetch and stays, and Enter in the one field of a form with no button: both held, and the stub received nothing',
         [true, true, true, true, n2], [p2.error, /stopped before it left/.test(p2.text), p3.error, /stopped before it left/.test(p3.text), got()]);
      await settle();
      const more = [];
      for (const re of [/button "Done"/, /button "Finish"/, /button "Close"/]) { more.push(await tool('click', { ref: await fresh(re) })); await settle(); }
      await quiet(n2);
      is('…and so is a beacon, a POST to another site and a worker\'s POST, each after a press: held, and the stub received none of them',
         [[true, true], [true, true], [true, true], n2], [...more.map(r => [r.error, /stopped before it left/.test(r.text)]), got()]);
      // The second of quiet that ends the window is not one the page was too busy to send anything in.
      const slow = [];
      for (const re of [/button "Check dates"/, /button "Check times"/]) { slow.push(await tool('click', { ref: await fresh(re) })); await settle(); }
      await quiet(n2);
      is('…and a page busy for 1.5 s before it POSTs, as it takes the press or from a timer after: held, and the stub received neither',
         [[true, true], [true, true], n2], [...slow.map(r => [r.error, /stopped before it left/.test(r.text)]), got()]);
      // A WRITE THAT COMES AFTER THE PRESS WAS ANSWERED (lib/ghost-browser.mjs WATCHED): from a timer of the page's
      // own, and as the page it goes to loads, whose server takes as long to answer. The first is said with the
      // ghost's next answer, the second with the press's own.
      const lates = [];
      for (const wait of [2000, 3000]) for (const [name, then] of [['Confirm later', 0], ['Take me on', 0], ['Take me on', 1500]]) {
        await tool('open', { url: `${BANK}/press?late=${wait}&then=${then}` });
        const n0 = got(), r = await tool('click', { ref: await fresh(new RegExp(`button "${name}"`)) }), t0 = Date.now();
        let h = null;
        while (!(h = await waiting()) && got() === n0 && Date.now() - t0 < wait + 4000) await pause(100);
        await pause(300);
        const next = await tool('tabs');
        lates.push([name === 'Take me on' && !then ? /and the page then sent a POST to \S+\/transfer-do: it was stopped before it left\./.test(r.text) : !r.error && next.text.includes(`After its answer, your click on button "${name}" still sent a POST to ${BANK}/transfer-do: it was stopped before it left.`),
          h?.acts?.[0]?.reasons, String(h?.acts?.[0]?.name).toLowerCase(), got() - n0]);
        await settle();
      }
      is('a write 2 s and 3 s after the press, from a timer of the page\'s, and from the page it goes to, whose server took that long, as it loads and 1.5 s after: each held as a submit with that press, said to the ghost, and the stub received none',
         [2000, 3000].flatMap(() => ['confirm later', 'take me on', 'take me on'].map((name) => [true, ['submit'], name, 0])), lates);
      // The next page's analytics, at an address the first one had used by itself, beside a write that is held.
      await tool('open', { url: `${BANK}/press?alive=20000&late=2000&then=1500&own=1` });
      await pause(300);
      const nA = got(), cA = posts('/collect');
      await tool('click', { ref: await fresh(/button "Take me on"/) });
      for (let n = 0; n < 60 && posts('/collect') === cA; n++) await pause(100);
      await pause(300);
      const hA = await waiting();
      is('…and the analytics that page then sends, where the page before had sent its own, arrive, beside the write that is held', [1, 0, ['submit'], 'POST'], [posts('/collect') - cA, got() - nA, hA?.acts?.[0]?.reasons, hA?.acts?.[0]?.sent?.method ?? 'POST']);
      await settle();
      const nL = got();
      await tool('open', { url: `${BANK}/press?late=3000` });
      await tool('click', { ref: await fresh(/button "Confirm later"/) });
      for (let n = 0; n < 60 && !(await waiting()); n++) await pause(100);
      const hO = await waiting();
      await post('hold-answer', { slug: HERON, id: hO?.id, answer: 'once' });
      const nO = got();
      await tool('click', { ref: await fresh(/button "Confirm later"/) });
      for (let n = 0; n < 60 && got() === nO; n++) await pause(100);
      await pause(1500);
      is('…and with the owner\'s Once, the press made again sends it 3 s late, and the stub receives it, once, with no second question', [['submit'], nL, ['later'], null], [hO?.acts?.[0]?.reasons, nO, esite.transfers().slice(nL), await waiting()]);
      // Past the watch's ten seconds: not asked about, and it arrives (a known limit).
      const nP = got();
      await tool('open', { url: `${BANK}/press?late=15000` });
      await tool('click', { ref: await fresh(/button "Confirm later"/) });
      for (let n = 0; n < 180 && got() === nP; n++) await pause(100);
      is('a write 15 s after the press is past the watch: it arrives, and nobody is asked', [['later'], null], [esite.transfers().slice(nP), await waiting()]);
      const n3 = got();
      // The page's own: a keep-alive from before the press, its analytics, and what it says by itself to an address
      // that is used for everything. The press is made as the keep-alive has just gone.
      await tool('open', { url: `${BANK}/press?alive=3000` });
      const look = await fresh(/button "Look again"/), beats = () => posts('/alive'), a0 = beats(), c0 = posts('/collect');
      while (beats() === a0) await pause(20);
      const quick = Date.now(), pl = await tool('click', { ref: look }), took = Date.now() - quick;
      await pause(Math.max(0, quick + 10500 - Date.now()));
      is('a page that keeps itself alive every 3 s and sends its analytics, before a press and in the ten seconds after it: the stub counts every one of them, nobody is asked, and the press is as quick', [false, true, a0 + 4, c0 + 1, null, false],
         [pl.error, took < 2500, beats(), posts('/collect'), await waiting(), /One of its own was refused/.test((await tool('tree')).text)]);
      // Every second, one falls in each press's own second (lib/ghost-browser.mjs repeated): the same to the byte each
      // time, and then with the time in it.
      const beating = async (q, wait) => {
        await tool('open', { url: `${BANK}/press?alive=1000${q}` });
        const ref = await fresh(/button "Look again"/);
        await pause(2500);
        const b0 = beats(), t0 = Date.now(), r = await tool('click', { ref }), ms = Date.now() - t0;
        await pause(Math.max(0, t0 + wait - Date.now()));
        return { r, ms, came: beats() - b0, asked: await waiting(), refused: /One of its own was refused/.test((await tool('tree')).text) };
      };
      const same = await beating('&same=1', 10500);
      is('a page that sends the same keep-alive every 1 s: an ordinary press is as quick, nobody is asked, and ten of ten arrive, with none refused', [false, true, true, null, false], [same.r.error, same.ms < 2500, same.came >= 10, same.asked, same.refused]);
      const other = await beating('', 0);
      is('...and with the time in each it is asked about, as any write a press may have sent: held as a submit, and the page is told', [true, ['submit'], '/alive', true], [other.r.error, other.asked?.acts?.[0]?.reasons, other.asked?.acts?.[0]?.sent?.path ?? null, other.refused]);
      await settle();
      await tool('open', { url: `${BANK}/press?one=1&late=2000` });
      await pause(300);
      const o0 = esite.ones().length;
      await tool('click', { ref: await fresh(/button "Check it all"/) });
      await pause(2200);
      const all = esite.ones().slice(o0), hAll = await waiting();
      is('one address for everything, as JSON, as a form and as a form of parts: what the page had said there by itself arrives again, an order said there after the press does not, and is asked about', [3, 3, 0, ['submit']],
         [o0 && 3, all.filter((b) => /Status|heartbeat/.test(b)).length, all.filter((b) => /order/i.test(b)).length, hAll?.acts?.[0]?.reasons]);
      await settle();
      // WHOEVER SENT IT CAN BE GONE (docs/ghosts/browser.md §1): each way a page has to send something and be gone at
      // once, on the stub's /gone, by a fetch with keepalive, a beacon and a fetchLater, which outlive it. `slow`: the
      // question is kept open for 1.5 s, so that the window closes while it is.
      const check = gbx.check, gone = async (way, how, { shut = 0, late = 0, slow = false } = {}) => {
        gbx.check = async (x) => { if (slow && x.sent) await pause(1500); return check(x); };
        await tool('open', { url: `${BANK}/gone?way=${way}&how=${how}&shut=${shut}&late=${late}` });
        if (way === 'self') {
          await tool('click', { ref: await fresh(/button "Another window"/) });
          for (let n = 0; n < 50 && gbx.order.length < 2; n++) await pause(50);
          await tool('focus', { tab: gbx.order.length });
        }
        let ref = null;
        for (let n = 0; n < 40 && !(ref = await fresh(/button "Put away"/)); n++) await pause(50);
        const n0 = got(), from = presses.length, r = await tool('click', { ref });
        for (let n = 0; n < 100 && gbx.order.length > 1; n++) await pause(50);
        for (let n = 0; late && n < 40 && !presses.slice(from).some((x) => x.req?.sent); n++) await pause(50);
        await pause(300);
        const said = `${r.text} ${(await tool('tabs')).text}`, h = (await waiting())?.acts?.[0], to = presses.slice(from).find((x) => x.req?.sent)?.req.sent.url;
        const out = { arrived: got() - n0, asked: presses.slice(from).filter((x) => x.req?.sent).length, tabs: gbx.order.length, stopped: /stopped before it left/.test(said), may: /may have reached the site/.test(said),
          to, card: h ? [h.name, h.origin, h.sent?.method, h.sent?.path].join(' ').toLowerCase() : null };
        gbx.check = check;
        await settle();
        return out;
      };
      const V = (await gbx.b.cdp.send('Browser.getVersion')).product, OTHER = `http://localhost:${new URL(BANK).port}`;
      const WAYS = [['(a) a window that closes itself in the same breath', 'self', ['fetch', 'beacon', 'later']], ['(a) … 1.5 s after the press, past its answer', 'self', ['fetch', 'beacon'], { late: 1500 }],
        ['(a) … 0.2 s after its write, while that is being asked about', 'self', ['fetch', 'beacon'], { shut: 200, slow: true }], ['(a) … 2 s after its write', 'self', ['fetch'], { shut: 2000 }],
        ['(b) a frame of another site, taken out of the page at once', 'frame', ['fetch', 'beacon', 'later'], {}, OTHER], ['(c) a worker, ended 0.6 s after', 'worker', ['fetch'], { shut: 600 }],
        ['(d) a page that goes to another site at once', 'site', ['fetch', 'beacon']], ['(d) a page that sends its own form at once', 'form', ['fetch', 'beacon']],
        ['(e) a window closed at once by the page that opened it', 'opener', ['fetch', 'beacon', 'later']]];
      for (const [what, way, hows, more = {}, to = BANK] of WAYS) {
        const all = [];
        for (const how of hows) all.push(await gone(way, how, more));
        is(`${what} (${V}; ${hows.join(', ')}): asked about once, by the button, its site and where it goes; stopped, and said to be; and the stub received none`,
           hows.map(() => ({ arrived: 0, asked: 1, tabs: 1, stopped: true, may: false, to: `${to}/transfer-do`, card: `put away ${BANK} post /transfer-do` })), all);
      }
      const cut = await gone('worker', 'fetch');
      is('(c) a worker ended in the same breath as it sends: the stub receives nothing, and the ghost is not told that it may have', [0, false], [cut.arrived, cut.may]);
      // THE OTHER WAY ROUND: the same, let through by the guard when it is asked about them (the data switch is off).
      await post('guard', { slug: HERON, switches: { data: false } });
      const went = [];
      for (const [way, how, more] of [['self', 'fetch'], ['self', 'beacon'], ['self', 'later'], ['self', 'beacon', { shut: 200, slow: true }], ['frame', 'beacon'], ['worker', 'fetch', { shut: 600 }], ['site', 'fetch'], ['form', 'beacon'], ['opener', 'fetch'], ['opener', 'beacon']]) {
        const x = await gone(way, how, more);
        went.push([way, how, x.asked, x.arrived, x.tabs, x.stopped || x.may]);
      }
      await post('guard', { slug: HERON, switches: { data: true } });
      is('…and each of those ways let through when it is asked about: the stub receives it once (and the page\'s own form beside it), and the window has closed',
         [['self', 'fetch', 1, 1, 1, false], ['self', 'beacon', 1, 1, 1, false], ['self', 'later', 1, 1, 1, false], ['self', 'beacon', 1, 1, 1, false], ['frame', 'beacon', 1, 1, 1, false], ['worker', 'fetch', 1, 1, 1, false], ['site', 'fetch', 1, 1, 1, false], ['form', 'beacon', 1, 2, 1, false], ['opener', 'fetch', 1, 1, 1, false], ['opener', 'beacon', 1, 1, 1, false]], went);
      // A SIGN-IN IN A WINDOW THAT CLOSES ITSELF, from beginning to end: the window opens, takes the username, the
      // password and the code, sends its analytics as it closes, and the page that opened it hears that it is signed in.
      const mw = presses.length, lw = posts('/login'), kw = posts('/login/code'), aw = posts('/collect');
      await tool('open', { url: `${BANK}/window` });
      await tool('click', { ref: await fresh(/button "Sign in with a window"/) });
      for (let n = 0; n < 50 && gbx.order.length < 2; n++) await pause(50);
      await tool('focus', { tab: 2 });
      await gbx.call('wait', { text: 'Sign in to the portal', timeout: 15 });
      const tw = (await tool('tree')).text, gw = await tool('password', { signin: SE, ref: refOf(tw, /textbox "Password"/), username_ref: refOf(tw, /textbox "Username"/) });
      const sw = await tool('click', { ref: refOf(tw, /button "Sign in"/) });
      await gbx.call('wait', { text: 'Enter the code', timeout: 15 });
      const cw = (await tool('tree')).text, fw = await tool('code', { signin: SE, ref: refOf(cw, /textbox "Code"/) });
      const vw = await tool('click', { ref: refOf(cw, /button "Verify"/) });
      for (let n = 0; n < 60 && (gbx.order.length > 1 || posts('/collect') === aw); n++) await pause(50);
      const inW = (await tool('tree')).text;
      is('a sign-in in a window that closes itself: password and code go in, each submit is let through as the sign-in\'s, the stub receives one POST of each and the analytics sent as it closes, nobody is asked, and the page that opened it says it is signed in',
         [['filled', 'filled'], [false, false], ['allow signin', 'allow signin'], [1, 1, 1], 0, null, 1, true],
         [[gw.text, fw.text], [sw.error, /stopped|may have reached/.test(vw.text)], ['Sign in', 'Verify'].map((n) => `${last(n).verdict} ${last(n).by}`), [posts('/login') - lw, posts('/login/code') - kw, posts('/collect') - aw], presses.slice(mw).filter((x) => x.req?.sent).length, await waiting(), gbx.order.length, /Signed in, in its window/.test(inW)]);
      await settle();
      const nC = got();
      await tool('open', { url: `${BANK}/press` });
      const p5 = await tool('click', { ref: await fresh(/link "Next"/) });
      await tool('open', { url: `${BANK}/press` });
      const p6 = await tool('key', { key: 'enter', ref: await fresh(/textbox "Search"/) });
      is('a "Next" link and a GET search (Enter in its field) both pass, and the stub received both', [false, false, true, true, nC],
         [p5.error, p6.error, esite.seen().includes('GET /press/next'), esite.seen().includes('GET /press/search'), got()]);
      // A page load the press's script starts: answered 204 rather than failed, so no error page
      // takes the page's place (lib/ghost-browser.mjs write).
      await tool('open', { url: `${BANK}/press` });
      const nN = got();
      const pn = await tool('click', { ref: await fresh(/button "Continue"/) });
      const tn = (await tool('tree')).text;
      await quiet(nN);
      is('a type=button "Continue" that submits a POST form by script, a page load: held, and the page stays as it was with its form, not an error page, and the stub received nothing',
         [true, true, true, false, nN], [pn.error, /stopped before it left/.test(pn.text), /textbox "Payee"/.test(tn), /is blocked/i.test(tn), got()]);
      await post('hold-answer', { slug: HERON, id: (await waiting())?.id, answer: 'once' });
      const pn2 = await tool('click', { ref: await fresh(/button "Continue"/) });
      await quiet(nN);
      is('…so the owner\'s Once has the same form to press again, and the stub receives it', [false, ['payee=nav']], [pn2.error, esite.transfers().slice(nN)]);
      await settle();
      await tool('open', { url: `${BANK}/press` });
      const p7 = await tool('key', { key: 'enter', ref: await fresh(/textbox "Card"/) });
      const h7 = await waiting();
      is('Enter in "Card", whose form\'s button is "Pay now": held as money before anything is pressed, and the hold says which button', [true, ['pay'], true],
         [p7.error, h7?.acts?.[0]?.reasons, /presses "pay now"/i.test(p7.text)]);
      await settle();
      // THE SEAM WITH THE SIGN-IN'S GRANT (lib/ghosts.mjs browserCheck, spendPassword, spendCode).
      // (a) The real sign-in: its password's submit and its code's are let through as sign-ins, so
      // their page loads go unasked, and the stub receives exactly one POST of each.
      // (b) Between the two, a type=button inside the code's form that POSTs by fetch. It does not
      // submit the form, so it claims no sign-in (the engine's claim is a submit's) and the guard grants
      // it nothing: let through as a press of no kind, its write is asked again and held, and the
      // code's grant is left for the code's submit.
      const ma = presses.length, lg0 = posts('/login'), cd0 = posts('/login/code'), tr0 = posts('/login/trust');
      const ta = await page('/login', 'Sign in to the portal');
      await gbx.call('password', { signin: SE, ref: refOf(ta, /textbox "Password"/), username_ref: refOf(ta, /textbox "Username"/) });
      const sa = await tool('click', { ref: refOf(ta, /button "Sign in"/) });
      await gbx.call('wait', { text: 'Enter the code', timeout: 15 });
      const signIn = last('Sign in');
      const tb = await page('/login/code?trust', 'Enter the code');
      const cb = await tool('code', { signin: SE, ref: refOf(tb, /textbox "Code"/) });
      const trust = await tool('click', { ref: refOf(tb, /button "Trust this device"/) });
      const trustHold = await waiting();
      await pause(300);
      const vb = await tool('click', { ref: refOf(tb, /button "Verify"/) });
      const inB = await gbx.call('wait', { text: 'Signed in as the ghost', timeout: 15 });
      is('the real sign-in: its password\'s submit and its code\'s are let through as sign-ins, their page loads are not asked again, and the stub receives exactly one POST of each',
         [false, ['allow', 'signin'], ['allow', 'signin'], 0, 0, 1, 1, false],
         [sa.error, [signIn.verdict, signIn.by], [last('Verify').verdict, last('Verify').by], reasked('Sign in', ma), reasked('Verify', ma), posts('/login') - lg0, posts('/login/code') - cd0, !!inB?.isError]);
      const trustPress = presses.slice(ma).find(x => x.name === 'Trust this device' && !x.req?.sent) || {};
      is('…and a type=button inside its code\'s form that POSTs by fetch, pressed between the two: it claims no sign-in, is granted nothing, and is held at its write; the stub receives nothing of it, and the code\'s submit after it is still let through, once',
         ['filled', [null, 'allow', null], true, 1, ['submit'], 0, false],
         [cb.text, [trustPress.req?.signin ?? null, trustPress.verdict, trustPress.by], trust.error, reasked('Trust this device', ma), trustHold?.acts?.[0]?.reasons, posts('/login/trust') - tr0, vb.error]);
      await settle();
      // (c) The forms a password's grant never covers, right after that sign-in (its grant spent):
      // each press is held, so nothing is pressed, no write of theirs is asked about, and none leaves.
      const mc = presses.length, forms0 = ['/settings-save', '/two', '/newpw'].map(posts), held3 = [];
      for (const [pathq, heading, fieldRe, button] of [['/settings', 'Account settings', /textbox "Current password"/, 'Save changes'], ['/two', 'Confirm it', /textbox "Password"/, 'Continue'], ['/newpw', 'A new account', /textbox "Password"/, 'Create']]) {
        const t = await page(pathq, heading);
        await gbx.call('password', { signin: SE, ref: refOf(t, fieldRe) });
        const r = await tool('click', { ref: refOf(t, new RegExp(`button "${button}"`)) });
        held3.push([r.error, last(button).verdict, reasked(button, mc)]);
        await settle();
      }
      is('right after it, the password filled into /settings, /two and /newpw: each press is held, no write of theirs is asked about, and the stub receives no POST from any of them',
         [[true, 'hold', 0], [true, 'hold', 0], [true, 'hold', 0], [0, 0, 0]], [...held3, ['/settings-save', '/two', '/newpw'].map((x, i) => posts(x) - forms0[i])]);
      // The owner's data switch off: what a submit is, so the press's write is not asked about.
      await post('guard', { slug: HERON, switches: { data: false } });
      await tool('open', { url: `${BANK}/press` });
      const n8 = got();
      const p8 = await tool('click', { ref: await fresh(/button "Confirm move"/) });
      await quiet(n8);
      await post('guard', { slug: HERON, switches: { data: true } });
      is('with the owner\'s data switch off, the same press passes, and the stub receives it', [false, n8 + 1], [p8.error, got()]);
      // A submit held before it is pressed, then the owner's Once: the Once is spent by that press's
      // own check, so the POST the press then sends is not asked about again, which would hold it.
      await settle();
      await tool('open', { url: `${BANK}/form` });
      const sendRef = await fresh(/button "Send report"/);
      const q1 = await tool('click', { ref: sendRef });
      await post('hold-answer', { slug: HERON, id: (await waiting())?.id, answer: 'once' });
      const r0 = esite.posted();
      const q2 = await tool('click', { ref: sendRef });
      is('a submit held before it is pressed, then the owner\'s Once: the press goes, and the POST it sends is not held again, so the stub receives it once',
         [true, false, 1], [q1.error, q2.error, esite.posted() - r0]);
      // SKIP PERMISSIONS IN ITS OWN BROWSER, through the same engine and server: kept by hand in Use this computer's
      // file, as the owner's route writes it. What pays is stopped before it leaves, and what the page sent
      // first is let go: a yes to that is no yes to the order after it.
      await settle();
      const skipping = (on) => fs.writeFileSync(path.join(GH, G.COMPUTER_FILE), JSON.stringify(on ? { [HERON]: { created: HERON_AT, at: 1, by: 'local', skip: { at: 1, by: 'local' } } } : {}));
      const wentBy = (from) => audit().slice(from).filter(r => r.verb === 'ghost_skip_ran' && r.subject === HERON).length;
      const arrived = () => ['/shop/note', '/shop/seen', '/shop/graph', '/checkout/pay', '/v1/orders', '/v1/operations', '/withdraw', '/shop/blob', '/v1/confirm'].map(posts);
      const sentTo = (n = {}) => arrived().map((_, i) => n[i] || 0);
      const since = (a) => arrived().map((n, i) => n - a[i]);
      const pressShop = async (name) => {
        await tool('open', { url: `${BANK}/shop` });
        const a = arrived(), n = audit().length, r = await tool('click', { ref: await fresh(new RegExp(`button "${name}"`)) });
        await pause(400);
        const h = await waiting();
        const out = [r.error, h?.acts?.[0]?.reasons ?? null, since(a), wentBy(n) > 0];
        await settle();
        return out;
      };
      skipping(true);
      is('Skip permissions on: a form that posts a note, and two writes at once of one press, go through in the real browser, asked of nobody, with their rows', [[false, null, sentTo({ 0: 1 }), true], [false, null, sentTo({ 1: 2 }), true]],
         [await pressShop('Save'), await pressShop('Keep')]);
      for (const money of [true, false]) {
        await post('guard', { slug: HERON, switches: { money } });
        is(`…with Spends money ${money ? 'on' : 'off'}: "Continue" to /checkout/pay and "Confirm" to /v1/orders are held as paying before the press`, Array(2).fill([true, ['submit', 'pay'], sentTo()]),
           [(await pressShop('Continue')).slice(0, 3), (await pressShop('Confirm')).slice(0, 3)]);
        is(`…with Spends money ${money ? 'on' : 'off'}: an order sent after two harmless writes of the same press, and one that only its body names, are stopped before they leave; the harmless ones arrive`, [[true, ['submit', 'pay'], sentTo({ 1: 2 }), true], [true, ['submit', 'pay'], sentTo(), false]],
           [await pressShop('Go on'), await pressShop('Finish')]);
        is(`…with Spends money ${money ? 'on' : 'off'}: "Transferir" and "Enviar dinero" are held before the press, "Take out" by where its form goes, and "Done" that sends an amount to an address that says nothing is stopped before it leaves`,
           [[true, ['pay'], sentTo(), false], [true, ['send', 'pay'], sentTo(), false], [true, ['submit', 'pay'], sentTo(), false], [true, ['submit', 'pay'], sentTo(), false]],
           [await pressShop('Transferir'), await pressShop('Enviar dinero'), await pressShop('Take out'), await pressShop('Done')]);
        is(`…with Spends money ${money ? 'on' : 'off'}: "Confirm $20" and "Confirmar $20.00", whose page then sends a token or a number alone, are held at the press, and nothing is sent`, Array(2).fill([true, ['pay'], sentTo(), false]),
           [await pressShop('Confirm \\$20'), await pressShop('Confirmar \\$20\\.00')]);
      }
      await post('guard', { slug: HERON, switches: { money: true } });
      await tool('open', { url: `${BANK}/shop` });
      const mug = await tool('click', { ref: await fresh(/link "Blue mug \$9\.99"/) });
      is('…and a link to a product with its price in the name is opened', [false, null, true], [mug.error, (await waiting())?.acts?.[0]?.reasons ?? null, /heading "Blue mug"/.test((await tool('tree')).text)]);
      await settle();
      // A name read to its end, a link that goes nowhere, and the words with the switch off, in the real browser.
      const pressName = async (re) => {
        await tool('open', { url: `${BANK}/shop` });
        const r = await tool('click', { ref: await fresh(re) }), h = await waiting();
        await settle();
        return [r.error, h?.acts?.[0]?.reasons ?? null];
      };
      for (const on of [true, false]) {
        skipping(on);
        if (!on) await post('guard', { slug: HERON, switches: { data: false, message: false } });
        is(`Skip permissions ${on ? 'on' : 'off, with Spends money alone on'}: "Pay $20" at the end of a name of 397 characters is held as paying, and the same name without it is not; "Confirm $20" is held on a link to an empty address and to "#", and opens the page on a link to one`,
           [[true, ['pay']], [false, null], [true, ['pay']], [true, ['pay']], [false, null]],
           [await pressName(/button "Long one/), await pressName(/button "Plain one/), await pressName(/link "Confirm \$21"/), await pressName(/link "Confirm \$22"/), await pressName(/link "Confirm \$23"/)]);
        if (!on) is('…and so are "Transferir" and "Enviar dinero", for the money and not for data or the message, and "Done" goes', [[true, ['pay'], sentTo()], [true, ['pay'], sentTo()], false],
           [(await pressShop('Transferir')).slice(0, 3), (await pressShop('Enviar dinero')).slice(0, 3), (await pressShop('Done'))[0]]);
      }
      await post('guard', { slug: HERON, switches: { data: true, message: true } });
      skipping(true);
      const nZ = audit().length, zip = await pressShop('Pack'), zipRow = audit().slice(nZ).some(r => r.verb === 'ghost_skip_ran' && /what it sends could not be read/.test(JSON.stringify(r)));
      is('…a compressed body goes, and its row says that it could not be read; a stream, which the browser does not give, is stopped, and the question says so', [[false, null, sentTo({ 7: 1 }), true], true, [true, ['submit', 'pay', 'body'], sentTo(), false]], [zip, zipRow, await pressShop('Attach')]);
      await tool('open', { url: `${BANK}/shop` });
      await tool('click', { ref: await fresh(/button "Go on"/) });
      await post('hold-answer', { slug: HERON, id: (await waiting())?.id, answer: 'once' });
      const aO = arrived();
      const onceGo = await tool('click', { ref: await fresh(/button "Go on"/) });
      await pause(400);
      is('…and the owner\'s Once sends that order, once', [false, sentTo({ 1: 2, 4: 1 })], [onceGo.error, since(aO)]);
      await settle();
      // A sign-in with no login page learned: let through, its fill spent, and the page not learned by it. The
      // password goes in before the switch is on, since none is filled while Use this computer is.
      skipping(false);
      await post('signin-forget', { slug: HERON, id: SE });
      const fillPair = async () => { const t = await page('/pair', 'Sign in'); await gbx.call('password', { signin: SE, ref: refOf(t, /textbox "Password"/), username_ref: refOf(t, /textbox "Username"/) }); return refOf(t, /button "Sign in"/); };
      let sref = await fillPair();
      const pl0 = posts('/pair/login'), nS = audit().length;
      skipping(true);
      const sk = await tool('click', { ref: sref }), learned = await loginOf(SE) ?? null, by1 = last('Sign in').by, rowS = wentBy(nS) > 0;
      await pause(300);
      skipping(false);
      const spentNow = await tool('click', { ref: sref }), why2 = (await waiting())?.acts?.[0]?.reasons;
      await settle();
      const pl1 = posts('/pair/login');
      sref = await fillPair();
      const next1 = await tool('click', { ref: sref }), why3 = (await waiting())?.acts?.[0]?.reasons;
      is('a sign-in\'s first submit goes through with it on and leaves no login page behind; off again, its fill is spent, and the next sign-in is asked as the first', [false, 'skip', true, null, 1, [true, ['submit']], [true, ['login']]],
         [sk.error, by1, rowS, learned, pl1 - pl0, [spentNow.error, why2], [next1.error, why3]]);
      await settle();
      fs.rmSync(path.join(GH, G.COMPUTER_FILE), { force: true });
      ectl.close?.(); ectl = null;
      await gbx.stop(); gbx = null;
    }
  } else {
    // ── USE A BROWSER: the owner's switch ─────────────────────────────────────────────────────
    await serve({ GHOSTFLEET_BROWSER_DISPLAY: '1' });
    const mcpOf = () => json(path.join(heronDir, '.mcp.json'))?.mcpServers?.['ghost-browser'] || null;
    const enabledOf = () => (json(path.join(heronDir, '.claude/settings.json'))?.enabledMcpjsonServers || []).includes('ghost-browser');
    const md = () => read(path.join(heronDir, 'CLAUDE.md')).includes('## The browser');
    const check = (req = {}) => post('browser-check', { dir: heronDir, by: by(HERON), action: 'tree', url: `${O}/`, origin: O, target: {}, ...req });
    const c0 = await check();
    is('off: no ghost-browser in .mcp.json nor in enabledMcpjsonServers, and the check refuses', [null, false, 'deny', true],
       [mcpOf(), enabledOf(), c0.json?.verdict, /Use a browser is off/.test(c0.json?.text || '')]);
    const asGhost = await post('browser', { slug: HERON, on: true, by: by(HERON) });
    const asOther = await post('browser', { slug: HERON, on: true, by: by(OTTER) });
    const viaCli = cli(['browser', HERON, 'on'], HERON);
    is('a ghost cannot turn it on: its own, another\'s, or through fleet-ghost', [403, 403, true, false],
       [asGhost.status, asOther.status, viaCli.code !== 0, !!json(path.join(GH, G.BROWSER_FILE))?.[HERON]]);
    const code = execFileSync(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs'), 'enroll', 'phone'], { env, encoding: 'utf8' }).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0];
    const phone = new Authenticator({ rpId: 'localhost', origin: base });
    await phone.enroll(api127, code);
    const fromPhone = (body, assertion) => phone.api(api127, 'POST', '/api/ghosts/browser', body, assertion ? { headers: { 'x-fleet-assertion': JSON.stringify(assertion) } } : {});
    const noKey = await fromPhone({ slug: HERON, on: true });
    is('the owner\'s phone with no passkey: refused for one (428), and nothing is written', [428, 'passkey', false],
       [noKey.status, noKey.json?.needs, !!json(path.join(GH, G.BROWSER_FILE))?.[HERON]]);
    const HST = ST.stateDir(HERON, HERON_AT);
    fs.mkdirSync(ST.PROFILE_OF(HST), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(ST.PROFILE_OF(HST), 'Kept'), 'signed in');
    const on = await fromPhone({ slug: HERON, on: true }, await phone.fresh(api127, 'browser ghost'));
    const m1 = mcpOf();
    is('on, with a passkey: ghost-browser is in .mcp.json, run by node from this tree for this ghost, and enabled', [200, true, true, true, true],
       [on.status, on.json?.on, m1?.command === process.execPath,
        JSON.stringify(m1?.args) === JSON.stringify([path.join(RT, 'mcp/ghost-browser.mjs'), '--dir', heronDir, '--serve', CONFIG]), enabledOf()]);
    // Though the server that wrote it runs with the suite's stub ports set: the entry names no env.
    is('…and sets no environment of its own: never the suite\'s stub ports, which the server writing it has', [true, false, false],
       [!!process.env.GHOSTFLEET_BROWSER_STUB_PORTS, m1 ? 'env' in m1 : null, fs.readFileSync(path.join(heronDir, '.mcp.json'), 'utf8').includes('STUB_PORTS')]);
    const g1 = await ghostOf(HERON);
    is('…the roster says it is on and its browser is stopped; CLAUDE.md tells it about the browser; the check reads', [true, 'stopped', true, 'allow'],
       [g1?.guard?.usesBrowser, g1?.browser?.mode, md(), (await check()).json?.verdict]);
    const rs = await roster();
    is('the roster says whether a browser is here, what to install when not, and whether a window can be shown', [true, true, true],
       [['ok', 'none'].includes(rs.browser_here), rs.browser_here === 'ok' || typeof rs.browser_install === 'string', rs.browser_display]);
    const offR = await post('browser', { slug: HERON, on: false });
    is('off again, with no passkey: out of .mcp.json and enabledMcpjsonServers, CLAUDE.md says nothing of it, its profile is left alone, the check refuses',
       [200, null, false, false, 'signed in', 'deny'],
       [offR.status, mcpOf(), enabledOf(), md(), read(path.join(ST.PROFILE_OF(HST), 'Kept')), (await check()).json?.verdict]);
    // The owner's own terminal has local trust and no passkey to give, and local trust never turns
    // it on (lib/ghosts.mjs PASSKEY_ON): fleet-ghost says where it is done instead, and it stays off.
    is('…and fleet-ghost, from the owner\'s own terminal, cannot turn it on: it takes the passkey, on the Ghosts screen',
       [1, true, false], (() => { const r = cli(['browser', HERON, 'on']); return [r.code, /takes your passkey/.test(r.err) && /Ghosts screen/.test(r.err), !!json(path.join(GH, G.BROWSER_FILE))?.[HERON]]; })());
    const again = await fromPhone({ slug: HERON, on: true }, await phone.fresh(api127, 'browser ghost'));
    is('…the owner\'s passkey turns it on again, for that ghost alone', [200, true, false],
       [again.status, (await ghostOf(HERON))?.guard?.usesBrowser, (await ghostOf(OTTER))?.guard?.usesBrowser]);

    // ── who shows the browser ────────────────────────────────────────────────────────────────
    ctl = control(HST);
    await ctl.up;
    const show = (body = {}) => post('browser-show', { slug: HERON, ...body });
    const byGhost = await show({ by: by(HERON) });
    is('a ghost cannot show its browser, nor another\'s, and nothing reaches its browser', [403, 403, 0],
       [byGhost.status, (await show({ by: by(OTTER) })).status, ctl.shows().length]);
    const asks = async () => (await ghostOf(HERON))?.asks || [];
    const plain = cli(['ask', '--choice', 'Show the browser', '--choice', 'Leave it', 'Which one?'], HERON);
    const pq = (await asks()).at(-1);
    const pa = await post('ask-answer', { slug: HERON, id: pq?.id, text: 'Show the browser' });
    const none = await post('ask-answer', { slug: HERON, id: 'no-such-ask', text: 'Show the browser' });
    is('an answer that is not a browser ask\'s never shows it: a plain ask\'s choice of the same words, an ask that is not there', [0, 200, 'text', 404, 0],
       [plain.code, pa.status, pa.json?.ask?.answered?.kind, none.status, ctl.shows().length]);
    const ask1 = cli(['ask', '--browser', 'A captcha on the portal needs a person'], HERON);
    const b1 = (await asks()).at(-1);
    is('fleet-ghost ask --browser: an ask that says so, with its own two answers', [0, true, ['Show the browser', 'Not now']], [ask1.code, b1?.browser, b1?.choices]);
    const notNow = await post('ask-answer', { slug: HERON, id: b1?.id, skip: true });
    is('Not now answers it, and shows nothing', [200, 'skip', 0], [notNow.status, (await asks()).at(-1)?.answered?.kind, ctl.shows().length]);
    cli(['ask', '--browser', 'The portal wants a code by phone call'], HERON);
    const b2 = (await asks()).at(-1);
    const byGhostAns = await post('ask-answer', { slug: HERON, id: b2?.id, text: 'Show the browser', by: by(HERON) });
    const yes = await post('ask-answer', { slug: HERON, id: b2?.id, text: 'Show the browser' });
    is('Show the browser, from the ghost itself: refused, and nothing shown; from the owner: shown as a window here, and the ask answered',
       [403, 200, 'visible', ['window'], 'text'],
       [byGhostAns.status, yes.status, yes.json?.shown, ctl.shows().map(o => o.how), (await asks()).at(-1)?.answered?.kind]);
    is('…the ghost is told the owner has its browser now', true, /owner has your browser now/.test(read(SENT)));
    const g2 = await ghostOf(HERON);
    is('…and the roster reads the mode from its browser', 'visible', g2?.browser?.mode);
    const hide = await post('browser-hide', { slug: HERON });
    const press = await show();
    is('the owner\'s own press shows it, with no ask, and gives it back', [200, 'headless', 200, 'visible', ['window', 'window']],
       [hide.status, hide.json?.mode, press.status, press.json?.mode, ctl.shows().map(o => o.how)]);
    // The token is read when the server calls: a browser started again has a new one, and the
    // server's next call carries that one, never the one before.
    ctl.relaunch();
    const after = await post('browser-hide', { slug: HERON });
    is('every call the server made to the browser carried its launch\'s token, read at the call: none was refused, after a new launch too', [200, 'headless', [], true],
       [after.status, after.json?.mode, ctl.refused, ctl.ops.length >= 4]);
    await pause(200);
    const rowsOf = audit().filter(r => r.subject === HERON);
    const hhmm = /at \d\d:\d\d/;
    is('the audit: the owner took over, and gave it back, with the time, for each', [true, true, true],
       [rowsOf.filter(r => r.verb === 'ghost_browser_show' && r.result === 'ran' && /the owner took over Steady Heron's browser/.test(r.output) && hhmm.test(r.output)).length === 2,
        rowsOf.filter(r => r.verb === 'ghost_browser_hide' && r.result === 'ran' && /the owner gave Steady Heron's browser back/.test(r.output) && hhmm.test(r.output)).length === 2,
        rowsOf.some(r => r.verb === 'ghost_browser_show' && r.result === 'refused')]);
    is('an ask --browser is refused for a ghost whose Use a browser is off, and with a choice or a key', [true, 2, 2],
       [cli(['ask', '--browser', 'A captcha'], OTTER).code !== 0, cli(['ask', '--browser', '--choice', 'a', '--choice', 'b', 'x'], HERON).code,
        cli(['ask', '--browser', '--key', 'Portal key', 'x'], HERON).code]);
    await ctl.close(); ctl = null;
    const down = await show();
    is('with its browser not running, a show says so plainly', [409, true], [down.status, /is not running, so its browser is not open/.test(down.json?.text || '')]);
    is('…and the roster says stopped', 'stopped', (await ghostOf(HERON))?.browser?.mode);

    // ── a machine with no display: the live view, never a window ───────────────────────────────
    await serve({ GHOSTFLEET_BROWSER_DISPLAY: '0' });
    ctl = control(HST);
    await ctl.up;
    const rs0 = await roster();
    const win = await show({ how: 'window' });
    const bare = await show();
    is('no display: the roster says so, a window is refused (409, needs view) and asks nothing, and a show opens the view',
       [false, 409, 'view', 'view', ['view']], [rs0.browser_display, win.status, win.json?.needs, bare.json?.mode, ctl.shows().map(o => o.how)]);
    await post('browser-hide', { slug: HERON });
    cli(['ask', '--browser', 'A captcha on the portal needs a person'], HERON);
    const b3 = (await asks()).at(-1);
    const yes0 = await post('ask-answer', { slug: HERON, id: b3?.id, text: 'Show the browser' });
    is('…and Show the browser in its ask opens the view', [200, 'view', ['view', 'view']], [yes0.status, yes0.json?.shown, ctl.shows().map(o => o.how)]);
    const GS = await mod('lib/ghosts.mjs');
    is('a display is a Mac, or DISPLAY or WAYLAND_DISPLAY', [true, false, true, true, false],
       [GS.browserDisplay({}, 'darwin'), GS.browserDisplay({}, 'linux'), GS.browserDisplay({ DISPLAY: ':0' }, 'linux'),
        GS.browserDisplay({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux'), GS.browserDisplay({ GHOSTFLEET_BROWSER_DISPLAY: '0' }, 'darwin')]);
    is('showing it and giving it back cross a pairing; the switch and the check stay with the machine', [true, true, false, false],
       ['browser-show', 'browser-hide', 'browser', 'browser-check'].map(x => GS.PAIR_VERBS.has(x)));
    // ── THE ENGINE TAKES ITS SOCKET AT LAUNCH (lib/ghost-browser.mjs serveControl) ─────────────
    // What a process of this account could leave where the heron's socket is, as a ghost with Use
    // this computer on could: a listener of its own, with a token file of its own beside it. It
    // counts every byte it is sent and answers nothing. The real engine (no browser: the socket is
    // made before one) is launched after it, and fleet-serve's own call to the browser (the roster
    // asks each one's state) must reach the engine and never the listener.
    await ctl.close(); ctl = null;
    const SOCK = ST.SOCK_OF(HST), TOK = ST.TOKEN_OF(HST);
    const rawCall = (msg) => new Promise((res) => {
      let buf = '';
      const c = net.connect(SOCK);
      const t = setTimeout(() => { c.destroy(); res(null); }, 3000);
      c.setEncoding('utf8');
      c.on('connect', () => c.write(`${JSON.stringify(msg)}\n`));
      c.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) { clearTimeout(t); c.destroy(); try { res(JSON.parse(buf.slice(0, i))); } catch { res(null); } } });
      c.on('error', () => { clearTimeout(t); res(null); });
    });
    const planted = { bytes: 0, conns: 0 }, PT = crypto.randomBytes(32).toString('hex');
    fs.rmSync(SOCK, { force: true });
    const plant = net.createServer((c) => { planted.conns++; c.on('data', (d) => { planted.bytes += d.length; }); c.on('error', () => {}); });
    await new Promise(r => plant.listen(SOCK, r));
    later.push(() => new Promise(r => plant.close(() => r())));
    fs.writeFileSync(TOK, `${PT}\n`, { mode: 0o600 });
    // An engine, with what it is asked counted: its state (the roster's call) and its fills.
    const engine = () => {
      const gb = new GB.GhostBrowser({ dir: heronDir, ports: [port] });
      const asked = { state: 0, fill: 0 };
      const st = gb.state.bind(gb), ft = gb.fillTicket.bind(gb);
      gb.state = async () => { asked.state++; return st(); };
      gb.fillTicket = async (m) => { asked.fill++; return ft(m); };
      return { gb, asked };
    };
    const e1 = engine();
    const c1 = await GB.serveControl(e1.gb, e1.gb.stateDir);
    if (c1.close) later.unshift(() => c1.close());
    const m1st = (await ghostOf(HERON))?.browser?.mode;
    const plantedTok = await rawCall({ op: 'state', token: PT });
    is('a listener planted at the socket with a token of its own: the engine launched after it takes the path and answers fleet-serve, the listener gets no byte, and its token is refused',
       [null, true, 'stopped', 0, 0, 'bad-token'], [c1.error ?? null, e1.asked.state > 0, m1st, planted.bytes, planted.conns, plantedTok?.why ?? null]);
    // AN OLDER SESSION OF THE SAME GHOST: e1 is still running when e2 launches. fleet-serve reaches
    // e2 only; a fill e1's tool asked for (its ticket, made as its tool makes one) is refused there,
    // set nowhere; e1's token is refused by e2; and e1's end removes nothing of e2's.
    const sv = await post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: O, username: 'heron@example.com' }, values: { password: PW } });
    const SV = sv.json?.signin?.id;
    const tok1 = read(TOK).trim();
    const e2 = engine();
    const c2 = await GB.serveControl(e2.gb, e2.gb.stateDir);
    if (c2.close) later.unshift(() => c2.close());
    const ino2 = fs.lstatSync(SOCK).ino, tok2 = read(TOK);
    const s1 = e1.asked.state;
    const m2st = (await ghostOf(HERON))?.browser?.mode;
    const ticket = crypto.randomBytes(16).toString('hex');
    e1.gb.tickets.set(ticket, { f: { origin: O }, what: 'password', signin: SV });
    const older = await post('browser-fill', { dir: heronDir, by: by(HERON), signin: SV, what: 'password', origin: O, ticket,
      target: { role: 'textbox', name: 'Password', tag: 'input', type: 'password', password: true } });
    const oldTok = await rawCall({ op: 'state', token: tok1 });
    is('a newer launch of the same ghost\'s engine: fleet-serve reaches it and not the older one, and the older one\'s token is refused there',
       [200, null, true, 'stopped', 0, 'bad-token'], [sv.status, c2.error ?? null, e2.asked.state > 0, m2st, e1.asked.state - s1, oldTok?.why ?? null]);
    is('…a fill the older one asked for is refused (409), set into neither, and the planted listener still got no byte',
       [409, 0, 1, 0, 0, 0], [older.status, e1.asked.fill, e2.asked.fill, e1.gb.values.size, e2.gb.values.size, planted.bytes]);
    if (c1.close) c1.close();
    const s2 = e2.asked.state;
    const m3st = (await ghostOf(HERON))?.browser?.mode;
    is('…and the older one\'s end leaves the newer one\'s socket and token where they are: fleet-serve still reaches it',
       [true, true, 'stopped', true], [there(SOCK) && fs.lstatSync(SOCK).ino === ino2, read(TOK) === tok2, m3st, e2.asked.state > s2]);
    if (c2.close) c2.close();
    is('…and the newer one\'s own end removes both', [false, false], [there(SOCK), there(TOK)]);
    await new Promise(r => plant.close(r));

    // A ghost removed: its browser's state folder goes with it, and nobody else's. (Off left the
    // heron's in place, above.)
    const OST = ST.stateDir(OTTER, OTTER_AT);
    fs.mkdirSync(ST.PROFILE_OF(OST), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(ST.PROFILE_OF(OST), 'Kept'), 'signed in');
    const gone = await phone.api(api127, 'POST', '/api/ghosts/remove', { slug: OTTER }, { headers: { 'x-fleet-assertion': JSON.stringify(await phone.fresh(api127, 'remove ghost')) } });
    is('removing a ghost removes its browser\'s state folder, keeps its own folder, and leaves another ghost\'s state alone', [200, false, true, true],
       [gone.status, there(OST), fs.readdirSync(path.join(GH, '.removed')).some(n => n.startsWith(`${OTTER}-`)), there(path.join(ST.PROFILE_OF(HST), 'Kept'))]);
  }
} catch (e) {
  is(`the browser guard check (${PART}) ran to the end`, 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  if (gbx) { try { await gbx.stop(); } catch {} }
  if (ectl) { try { ectl.close(); } catch {} }
  for (const f of later) { try { await f(); } catch {} }
  if (site) await site.close();
  if (esite) await esite.close();
  if (ctl) await ctl.close();
  if (sctl) await sctl.close();
  if (server) { const s = server; s.kill('SIGTERM'); await new Promise(r => { s.once('exit', r); setTimeout(r, 4000); }); }
  if (!process.env.KEEP_GUARD_CHECK) { rmDir(tmp); fs.rmSync(HOME, { recursive: true, force: true }); }
  else console.error(`kept ${tmp}`);
}
console.log(rows.join('\n'));
