#!/usr/bin/env node
// THE LEAK TEST (docs/ghosts/browser.md §4): no byte of a sign-in's password, its authenticator seed
// or a one-time code leaves the fill. End to end, on a throwaway machine: a real fleet-serve on a
// HOME of its own, run from a copy of this tree whose session commands are stand-ins; the ghost's
// browser tool (mcp/ghost-browser.mjs) spawned and driven over stdio as a Claude session drives it,
// with ONE real headless browser; three copies of the stub portal (test/helpers/stub-portal.mjs) to
// sign in to, one for each way a code comes (an authenticator, an email, a text); the IMAP stub
// (test/helpers/imap-stub.mjs) for the email, the fleet's own SMS door for the text, and a push
// service stand-in (test/helpers/push-probe.mjs) that decrypts what it is sent.
//
// THE VALUES are made here, at run time, and are never in the source: a password, a TOTP seed, an
// emailed code, a texted code and the mailbox's password, each 24 or more random characters. They
// go in where the owner puts them (signin-save, the IMAP stub's mailbox, the SMS door), and from
// there only the fill may carry them, into the page and nowhere else.
//
// THE SEARCH, once the browser is closed and the server has stopped, looks for each value as its
// bytes, its first 16 characters, UTF-16, base64 and base64url (at each of the three alignments a
// value can sit at inside a longer base64 run), URL- and form-encoded, and hex; the seed as its key
// bytes too. It looks in every MCP result the client received (the transcript), the tool's stderr,
// the serve log, the audit file, the push and Telegram outboxes, the ghost's .ghost.json and its
// whole folder, the browser's profile (wherever PROFILE_DIR puts it), this run's own outputs
// (run.txt and the pictures), and the whole run folder besides. The rule is not one byte.
//
// A row says how many hits, and on a hit which value, which form and which file: NEVER a byte of
// the value, so a failing row is still safe to print, log and paste. The rows themselves are
// searched before they are printed, and a row that would carry a value is withheld.
//
// Every store is under the run folder, in this process too: a lib imported here reads this
// process's environment, not the server's. The run refuses to start if any store resolves outside.
//
//   node ghost-browser-leak.mjs <short dir> [--shots DIR]
//
// The short dir is the suite's own: a unix socket's path has a length limit (104 bytes on a Mac).
// The run's HOME is right in it (<short dir>/h), spelled as given: the ghost's browser listens on a
// control socket under that home, the home plus 63 bytes, and the server fills through it. The rest
// of the run is in a folder beside it, and the run's own folder is the short dir, both together.
// --shots keeps run.txt (every MCP call and its answer, in order) and the `look` pictures in DIR;
// without it they go in the run folder and leave with it. GB_LEAK_SOURCE runs another tree's code
// against these rows (how each was watched go red). Prints one row per line, name \x1f want \x1f got.
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import { start as portal, reserveStubPorts } from './stub-portal.mjs';
import { makeCa, startImap, message } from './imap-stub.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(HERE, '../..');
const SRC = path.resolve(process.env.GB_LEAK_SOURCE || root);
const argOf = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const under = process.argv[2] && !process.argv[2].startsWith('--') && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(under, 'gl-')));
const SHOTS = path.resolve(argOf('--shots') || path.join(tmp, 'shots'));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const skip = (n, why) => rows.push(['#SKIP', n, why].join('\x1f'));
const pause = (ms) => new Promise(r => setTimeout(r, ms));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// ── THE VALUES ──────────────────────────────────────────────────────────────────────────────────
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const alnum = (n) => { let s = ''; while (s.length < n) for (const b of crypto.randomBytes(n)) if (b < 248 && s.length < n) s += B62[b % 62]; return s; };
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const base32 = (buf) => {
  let bits = 0, v = 0, out = '';
  for (const b of buf) { v = ((v << 8) | b) & 0xfff; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } }
  return bits ? out + B32[(v << (5 - bits)) & 31] : out;
};
const SEED_KEY = crypto.randomBytes(20);
// The password has a space and the characters a form or a URL encodes, so those forms differ from
// its bytes and are each looked for.
const PW = `${alnum(20)}+&= /${alnum(6)}`, SEED = base32(SEED_KEY), EMAIL_CODE = alnum(28), SMS_CODE = alnum(26), IMAP_PW = alnum(28);
const VALUES = [{ label: 'the password', v: PW }, { label: 'the seed', v: SEED, key: SEED_KEY }, { label: 'the emailed code', v: EMAIL_CODE },
  { label: 'the texted code', v: SMS_CODE }, { label: 'the mailbox password', v: IMAP_PW }];
// Base64 of a value that sits inside a longer run starts at one of three offsets of a 3-byte group:
// for each, the base64 characters that come from the value's bytes alone.
function b64Runs(buf, url = false) {
  const out = [];
  for (let s = 0; s < 3; s++) {
    let t = Buffer.concat([Buffer.alloc(s), buf]).toString('base64').slice(4 * Math.ceil(s / 3), 4 * Math.floor((s + buf.length) / 3));
    if (url) t = t.replace(/\+/g, '-').replace(/\//g, '_');
    if (t.length >= 16) out.push(t);
  }
  return out;
}
function formsOf({ v, key }) {
  const raw = Buffer.from(v, 'utf8'), hex = raw.toString('hex');
  const f = [['raw', raw], ['first 16 characters', Buffer.from(v.slice(0, 16))], ['utf-16', Buffer.from(v, 'utf16le')],
    ...b64Runs(raw).map(t => ['base64', Buffer.from(t)]), ...b64Runs(raw, true).map(t => ['base64url', Buffer.from(t)]),
    ['url', Buffer.from(encodeURIComponent(v))], ['form-encoded', Buffer.from(new URLSearchParams({ x: v }).toString().slice(2))],
    ['hex', Buffer.from(hex)], ['HEX', Buffer.from(hex.toUpperCase())]];
  if (key) f.push(['key bytes', key], ['key hex', Buffer.from(key.toString('hex'))], ...b64Runs(key).map(t => ['key base64', Buffer.from(t)]));
  // A form that comes out the same as another (a value with nothing to encode) is looked for once.
  const seen = new Set();
  return f.filter(([, b]) => { const k = b.toString('latin1'); return seen.has(k) ? false : (seen.add(k), true); });
}
const NEEDLES = VALUES.flatMap(x => formsOf(x).map(([form, b]) => ({ label: x.label, form, b })));
const hitsIn = (buf) => NEEDLES.filter(n => buf.includes(n.b));
// Every regular file under a folder, without following a link.
function walk(dir) {
  const out = [];
  const go = (d) => {
    let es = [];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) go(p); else if (e.isFile()) out.push(p); }
  };
  go(dir);
  return out;
}
// What a sink holds, searched: how many files (or results) and bytes, and every hit as value/form
// and where, in words. Never the bytes.
function search(parts) {
  let bytes = 0;
  const hits = [];
  for (const { where, buf } of parts) {
    bytes += buf.length;
    for (const n of hitsIn(buf)) hits.push(`${n.label} (${n.form}) in ${where}`);
  }
  return { n: parts.length, bytes, hits };
}
const filesOf = (list, base) => list.filter(f => { try { return fs.statSync(f).isFile(); } catch { return false; } })
  .map(f => ({ where: path.relative(base, f) || path.basename(f), buf: fs.readFileSync(f) }));

// ── THE THROWAWAY MACHINE, in this process too ──────────────────────────────────────────────────
const OWN = under === os.tmpdir() ? tmp : fs.realpathSync(under);
const HOME = path.join(under === os.tmpdir() ? tmp : under, 'h'), CFG = path.join(HOME, '.config/ghostfleet'), GH = path.join(tmp, 'g'), RT = path.join(tmp, 'rt');
const FLEET = path.join(HOME, '.claude/fleet'), TG = path.join(CFG, 'telegram');
const AUDIT = path.join(tmp, 'audit.jsonl'), SLOG = path.join(tmp, 'server.log'), CONFIG = path.join(tmp, 'serve.json'), SENT = path.join(tmp, 'sent');
const PUSHED = path.join(tmp, 'push.jsonl'), PUSHSUB = path.join(tmp, 'push-sub.json');
const HERON = 'steady-heron', HERON_AT = 1797000000, heronDir = path.join(GH, HERON);
const USER = 'heron@example.com', SENDER = 'no-reply@portal.example.com', PHONE = '+1 555 0100';
const CODE_RE = 'code: ([A-Za-z0-9]{24,64})';
const ORIG_ENV = { ...process.env }, ORIG_HOME = os.homedir();
// Nothing of the person's: every ghostfleet and fleet setting is dropped, and set again to the run's.
for (const k of Object.keys(process.env)) if (/^(CLAUDE|GHOSTFLEET_)/.test(k) || k === 'TMUX_PANE') delete process.env[k];
Object.assign(process.env, { HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: AUDIT,
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
  GHOSTFLEET_TELEGRAM_DIR: TG, GHOSTFLEET_CONNECT_DIR: path.join(CFG, 'connect'), GHOSTFLEET_PUSH_ALLOW_HTTP: '1',
  GHOSTFLEET_AT_MAC_FILE: path.join(tmp, 'absent'),
  // Never the owner's Messages: a Mac's take reads this file, which is not there.
  GHOSTFLEET_MESSAGES_DB: path.join(tmp, 'no-messages.db') });
await reserveStubPorts();
const mod = (f) => import(pathToFileURL(path.join(SRC, f)).href);
const GB = await mod('lib/ghost-browser.mjs');
const GST = await mod('lib/ghost-state.mjs');
const G = await mod('lib/ghost-guard.mjs');
const SEC = await mod('lib/secrets.mjs');
const SMSL = await mod('lib/otp-sms.mjs');
const CONN = await mod('lib/connect-auth.mjs');
// The browser is found with the person's own HOME (a Playwright cache is under it), and handed to
// the tool by its path: the tool's HOME is the run's.
const found = GB.findBrowser({ env: ORIG_ENV, home: ORIG_HOME });

// Where every store this run touches resolves to, as the libs themselves say: inside the run
// folder, or nothing starts.
const canon = (p) => { let a = path.resolve(p); while (!fs.existsSync(a)) a = path.dirname(a); return path.resolve(fs.realpathSync(a), path.relative(a, path.resolve(p))); };
const inside = (p) => { const c = canon(p); return c === OWN || c.startsWith(OWN + path.sep); };
const STORES = [['the home folder', os.homedir()], ['the ghosts\' profile, ~/.claude (lib/secrets.mjs)', SEC.profileKey(path.join(os.homedir(), '.claude'))],
  ['the keys setting', path.join(os.homedir(), '.config/ghostfleet', SEC.PROFILES_FILE)], ['the secret store', FLEET],
  ['the SMS doors and connected apps (lib/connect-auth.mjs)', CONN.connectDir()], ['Messages (lib/otp-sms.mjs)', SMSL.messagesDb()],
  ['the Telegram outbox', process.env.GHOSTFLEET_TELEGRAM_DIR], ['the serve config', CONFIG], ['the audit', AUDIT], ['the ghosts', GH],
  // Before the ghost is made its profile has no folder yet (it is keyed by the date it was made):
  // what this run will write to is the browsers' state root.
  ['the browsers\' state root (lib/ghost-state.mjs)', GST.stateRoot()], ['tmux', process.env.TMUX_TMPDIR]];
const outside = STORES.filter(([, p]) => !p || !inside(p)).map(([l]) => l);
is(`every store this run touches is inside its own folder, as the libs in this process resolve them (${STORES.length})`, [], outside);
if (outside.length) { console.log(rows.join('\n')); fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(HOME, { recursive: true, force: true }); process.exit(0); }
const env = { ...process.env };

fs.mkdirSync(SHOTS, { recursive: true });
for (const d of [CFG, FLEET, GH, TG]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(CFG, 'projects'), `ghosts\t${GH}\twork\n`);
fs.writeFileSync(path.join(CFG, 'local-trust'), 'on\n');
// A linked Telegram: anything that would tell the owner there writes its outbox here.
fs.writeFileSync(path.join(TG, 'config.json'), JSON.stringify({ link: { project: 'ghosts', session: 'master' } }));
fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
fs.mkdirSync(heronDir, { recursive: true });
fs.writeFileSync(path.join(heronDir, '.ghost.json'), JSON.stringify({ slug: HERON, name: 'Steady Heron', created: HERON_AT, color: 'teal' }));
// Use a browser, on, as the owner's route writes it.
fs.writeFileSync(path.join(GH, G.BROWSER_FILE), JSON.stringify({ [HERON]: { created: HERON_AT, at: 1, by: 'local' } }));
// The tree the server runs from, with the commands that would start, stop or type into a session
// standing in: a send is a line in SENT, and nothing else happens.
for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
for (const cmd of ['fleet-companion', 'fleet-stop']) fs.writeFileSync(path.join(RT, 'bin', cmd), '#!/bin/sh\necho ok\n', { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin', 'fleet-send'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${SENT}'\necho 'fleet-send: delivered'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin/fleet-grid.mjs'), `console.log(JSON.stringify({ project: process.argv[2], cards: [], free_worktrees: [], sessions: [],
  counts: { need_you: 0, working: 0, ready: 0, parked: 0, lost: 0, total: 0 } }));\n`);

const free = async () => { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
const port = await free(), pushPort = await free();
const base = `http://localhost:${port}`, api127 = `http://127.0.0.1:${port}`;
fs.writeFileSync(CONFIG, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base], rate: { window: 60, read: 4000, write: 4000, auth: 400, challenge: 400 },
  push: { scan: 1, debounce: 0, quiet_after_poll: 0, at_mac_idle: 0 } }));
const api = (method, route, body, headers = {}) => request(api127, method, route, { body, headers: { host: `localhost:${port}`, origin: base, ...headers } });
const post = (verb, body) => api('POST', `/api/ghosts/${verb}`, body);
const ghostOf = async (slug) => (((await api('GET', '/api/ghosts')).json || {}).ghosts || []).find(g => g.slug === slug) || null;
const openHold = async () => ((await ghostOf(HERON))?.holds || []).filter(h => !h.state).at(-1) || null;

// ── THE RUN, WRITTEN DOWN: run.txt is every MCP call and its answer, in order, as the client got it.
const run = [`ghost-browser leak test: a live run against the stub portal (${new Date().toISOString()})`,
  '→ is a call the client made, ← its answer as the tool gave it; (owner) and (harness) lines are what happened beside it.', ''];
const note = (s) => run.push(s);
const writeRun = () => fs.writeFileSync(path.join(SHOTS, 'run.txt'), `${run.join('\n')}\n`);

let server = null, mcpP = null, pushP = null, imap = null, noBrowser = false;
const sites = [];
const outBufs = [], errBufs = [];
const results = [];
const answered = new Set();
const kids = [];
try {
  // ── the servers ─────────────────────────────────────────────────────────────────────────────────
  const ca = makeCa(path.join(tmp, 'ca'));
  env.GHOSTFLEET_IMAP_CA = ca.ca;
  imap = await startImap({ key: ca.key, cert: ca.cert, user: USER, password: IMAP_PW, messages: [] });
  const log = fs.openSync(SLOG, 'a');
  server = spawn(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log], cwd: tmp });
  fs.closeSync(log);
  let up = false;
  for (let n = 0; n < 150 && !up; n++) { try { up = (await api('GET', '/healthz')).status === 200; } catch {} if (!up) await pause(100); }
  if (!up) throw new Error('the throwaway fleet-serve never answered');

  // A phone, enrolled, subscribed to push at the stand-in service, which writes down every push it
  // decrypts: the push outbox.
  const plog = fs.openSync(path.join(tmp, 'push-probe.log'), 'a');
  pushP = spawn(process.execPath, [path.join(HERE, 'push-probe.mjs'), '--port', String(pushPort), '--sub', PUSHSUB, '--out', PUSHED], { stdio: ['ignore', plog, plog] });
  fs.closeSync(plog);
  kids.push(pushP);
  for (let n = 0; n < 80 && !fs.existsSync(PUSHSUB); n++) await pause(100);
  const enroll = execFileSync(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs'), 'enroll', 'phone'], { env, encoding: 'utf8' }).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0];
  const phone = new Authenticator({ rpId: 'localhost', origin: base });
  await phone.enroll(api127, enroll);
  await phone.api(api127, 'GET', '/api/push/key');
  const subscribed = await phone.api(api127, 'POST', '/api/push/subscribe', json(PUSHSUB));

  // ── the sign-ins, saved as the owner saves them ──────────────────────────────────────────────────
  const totpSite = await portal({ username: USER, password: PW, seed: SEED });
  const mailSite = await portal({ username: USER, password: PW, code: EMAIL_CODE });
  const textSite = await portal({ username: USER, password: PW, code: SMS_CODE });
  sites.push(totpSite, mailSite, textSite);
  const originOf = (s) => new URL(s.base).origin;
  const save = (label, site, otp, values) => post('signin-save', { slug: HERON, signin: { label, origin: originOf(site), username: USER, otp }, values: { password: PW, ...values } });
  const s1 = await save('Portal', totpSite, { method: 'totp' }, { seed: SEED });
  const s2 = await save('Portal by email', mailSite, { method: 'email', imap: { host: '127.0.0.1', port: imap.port, user: USER }, from: SENDER, pattern: CODE_RE, timeout: 15 }, { imap_password: IMAP_PW });
  const s3 = await save('Portal by text', textSite, { method: 'sms', from: PHONE, pattern: CODE_RE, timeout: 15 }, {});
  const [A, B, C] = [s1, s2, s3].map(r => r.json?.signin?.id);
  // No keys setting is written first: ~/.claude keeps keys by default, like every profile.
  is('the values are planted where a fill reads them: three sign-ins saved, a push subscription, and a store in the run folder', [200, 200, 200, 201, true],
     [s1.status, s2.status, s3.status, subscribed.status, fs.existsSync(path.join(FLEET, 'secrets.enc'))]);

  // ── the tool, as a Claude session runs it ────────────────────────────────────────────────────────
  if (!found.ok) {
    skip('Ghosts: the leak test, with a real browser', 'no chrome or chromium on this machine');
    noBrowser = true;
    throw null;
  }
  mcpP = spawn(process.execPath, [path.join(RT, 'mcp/ghost-browser.mjs'), '--dir', heronDir, '--serve', CONFIG],
    { env: { ...env, CLAUDE_FLEET_SOCK: 'cf-ghosts', CLAUDE_FLEET_SLOT: HERON, GHOSTFLEET_BROWSER: found.path }, cwd: heronDir, stdio: ['pipe', 'pipe', 'pipe'] });
  kids.push(mcpP);
  let buf = '', id = 0;
  const waits = new Map();
  mcpP.stdout.on('data', (d) => {
    outBufs.push(d);
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); }
    }
  });
  mcpP.stderr.on('data', (d) => errBufs.push(d));
  const exited = new Promise(r => mcpP.on('exit', (c, s) => r(c ?? s)));
  const rpc = (method, params, ms = 90000) => new Promise((res) => {
    const i = ++id;
    const t = setTimeout(() => { waits.delete(i); res({ timeout: true }); }, ms);
    waits.set(i, (m) => { clearTimeout(t); res(m); });
    mcpP.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method, params })}\n`);
  });
  let shots = 0;
  const call = async (name, args = {}) => {
    const m = await rpc('tools/call', { name, arguments: args });
    if (!m.timeout) { results.push(m); answered.add(name); }
    const c = m.result?.content || [];
    const text = c.filter(x => x.type === 'text').map(x => x.text).join('\n');
    const img = c.find(x => x.type === 'image');
    let shot = '';
    if (img && typeof img.data === 'string') { shot = `look-${++shots}.png`; fs.writeFileSync(path.join(SHOTS, shot), Buffer.from(img.data, 'base64')); }
    note(`→ ${name} ${JSON.stringify(args)}`);
    note(`← ${m.timeout ? '(no answer)' : m.result?.isError ? 'refused: ' : ''}${text.split('\n').join('\n  ')}${shot ? `\n  [picture: ${shot}]` : ''}`);
    return { text, error: !!m.timeout || !!m.result?.isError, image: !!img };
  };
  // A call the server held: the owner answers it (once, or always for that site), and the call is
  // made again. Anything else is the call's own answer.
  const owner = async (answer) => {
    const h = await openHold();
    if (!h) return null;
    const r = await post('hold-answer', { slug: HERON, id: h.id, answer });
    note(`  (owner) the hold ${h.id} (${h.tool}) is answered ${answer} (HTTP ${r.status})`);
    return h;
  };
  const asked = async (name, args, answer) => {
    const r = await call(name, args);
    if (r.error && await owner(answer)) return call(name, args);
    return r;
  };
  const refOf = (t, re) => { const l = String(t).split('\n').find(x => re.test(x)); const m = l && /\[(e\d+)/.exec(l); return m ? m[1] : null; };
  const SIGNED = 'Signed in as the ghost';

  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'leak-test', version: '1' } });
  mcpP.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const listed = await rpc('tools/list', {});
  const TOOLS = ['open', 'tree', 'look', 'click', 'type', 'key', 'wait', 'tabs', 'focus', 'signins', 'password', 'code', 'done'];
  is('the tool answers over stdio as a session\'s MCP server does, and lists every tool this run drives', ['ghost-browser', []],
     [init.result?.serverInfo?.name, TOOLS.filter(t => !(listed.result?.tools || []).some(x => x.name === t))]);
  note('(harness) initialize and tools/list answered; the calls below are the ghost\'s.');

  // A sign-in with its password, then its code: the code by whatever way the sign-in gets one.
  // `before` runs once the code page is up (an email sent, a text posted), before the code fill.
  // codeFirst: for each sign-in, whether its first code press was refused (the grant should let it
  // through, and spend itself doing so; a second try, after a code that crossed its 30 s, may be held).
  // `between` runs once the code is filled, before its first press.
  const codeFirst = [];
  // firstAsk: for each sign-in, the login page its first submit asked the owner about (ruling 2 (ii)),
  // which the owner answers Once, and the ghost presses again.
  const firstAsk = [];
  const posts = (site, p) => site.seen().filter(x => x === `POST ${p}`).length;
  const noAll = async () => { for (const h of ((await ghostOf(HERON))?.holds || []).filter(x => !x.state)) { await post('hold-answer', { slug: HERON, id: h.id, answer: 'no' }); note(`  (owner) the hold ${h.id} is answered no`); } };
  const fresh = async (re) => refOf((await call('tree')).text, re);
  async function signIn(site, signin, { newTab = false, press = 'click', before = null, between = null, shoot = false } = {}) {
    note('');
    note(`(harness) sign in to ${site.base}, sign-in ${signin}`);
    await asked('open', { url: `${site.base}/login`, ...(newTab ? { tab: 'new' } : {}) }, 'always');
    if (newTab) await call('tabs');
    const t0 = await call('tree');
    const pw = await call('password', { signin, ref: refOf(t0.text, /textbox "Password"/), username_ref: refOf(t0.text, /textbox "Username"/) });
    if (shoot) await call('look');
    let sent = await call('click', { ref: refOf(t0.text, /button "Sign in"/) });
    const ask = sent.error ? await openHold() : null;
    firstAsk.push((ask?.acts?.[0]?.reasons || []).includes('login') ? ask.acts[0].login : null);
    if (firstAsk.at(-1)) {
      const r = await post('hold-answer', { slug: HERON, id: ask.id, answer: 'once' });
      note(`  (owner) the first sign-in's hold ${ask.id} is answered once: ${firstAsk.at(-1)} is its login page (HTTP ${r.status})`);
      sent = await call('click', { ref: refOf(t0.text, /button "Sign in"/) });
    }
    await call('wait', { text: 'Enter the code', timeout: 15 });
    if (before) await before();
    let code = null, inside = false;
    for (let n = 0; n < 2 && !inside; n++) {
      const t1 = await call('tree');
      const ref = refOf(t1.text, /textbox "Code"/);
      code = await call('code', { signin, ref });
      if (between && !n) await between();
      if (shoot && !n) await call('look');
      const go = press === 'key' ? ['key', { key: 'enter', ref }] : ['click', { ref: refOf(t1.text, /button "Verify"/) }];
      const pressed = await call(...go);
      if (!n) codeFirst.push(pressed.error);
      if (pressed.error && await owner('once')) await call(...go);
      inside = !(await call('wait', { text: SIGNED, timeout: 15 })).error;
    }
    const t2 = await call('tree');
    return { password: pw.text === 'filled' ? 'filled' : 'not filled', signin: sent.error ? 'refused' : 'went through', code: code?.text === 'filled' ? 'filled' : 'not filled',
             inside, reads: t2.text.includes(SIGNED) };
  }

  await call('signins');
  // 1. A password and an authenticator's code, with Enter for the code: what the ghost reads after.
  // Its code page has a type=button inside the code's form that POSTs by fetch, pressed once the code
  // is in: that press does not submit the form, so no grant covers it and what it sends is held, and
  // the code's grant is still there for Enter.
  const trust = [];
  const a = await signIn(totpSite, A, { press: 'key', shoot: true,
    // The stub takes only the code of the 30 s the POST lands in, and the Trust press takes its quiet
    // second and more before Enter: the code is filled in a window with room left, so it is sent once.
    before: async () => { await asked('open', { url: `${totpSite.base}/login/code?trust` }, 'always'); await call('wait', { text: 'Enter the code', timeout: 15 });
      if (30000 - (Date.now() % 30000) < 12000) await pause(30200 - (Date.now() % 30000)); },
    between: async () => { const r = await call('click', { ref: await fresh(/button "Trust this device"/) }); trust.push(r.error, /stopped before it left/.test(r.text), (await openHold())?.acts?.[0]?.reasons ?? null); await noAll(); } });
  await call('look');
  is('a sign-in with a password and an authenticator code: both filled, its submit (after the owner named its login page) not held, and the stub\'s signed-in page reached and read',
     { password: 'filled', signin: 'went through', code: 'filled', inside: true, reads: true }, a);
  is('…and a type=button inside its code\'s form that POSTs by fetch, pressed once the code is in: held at its write as a submit, and the stub received nothing of it',
     [true, true, ['submit'], 0], [...trust, posts(totpSite, '/login/trust')]);
  // 2. The same, with the code from the IMAP stub's mailbox, in a new tab.
  const b = await signIn(mailSite, B, { newTab: true, before: async () => {
    imap.add({ at: Date.now(), raw: message({ from: `"Portal" <${SENDER}>`, subject: 'Your sign-in', parts: [{ type: 'text/plain', encoding: 'quoted-printable', body: `Your sign-in code: ${EMAIL_CODE}\nIt expires in 10 minutes.` }] }) });
    note('  (harness) the code is mailed to the IMAP stub\'s mailbox');
  } });
  is('…with a code by email from the IMAP stub, read with EXAMINE and never SELECT: filled, and signed in', ['filled', true, true, false],
     [b.code, b.inside, imap.commands.some(c => c.verb === 'EXAMINE'), imap.commands.some(c => c.verb === 'SELECT')]);
  // 3. The same, with the code texted to the fleet's SMS door, in the tab it is in.
  // A passkey is set up here (the phone's), so this computer's own app makes the door's key only with
  // one touched for it now (fleet-serve gateWindow, 'sms-token').
  const tok = await api('POST', '/api/ghosts/sms-token', {}, { 'x-fleet-assertion': JSON.stringify(await phone.fresh(api127, 'sms-token')) });
  const c = await signIn(textSite, C, { before: async () => {
    const r = await request(api127, 'POST', '/api/sms', { body: { text: `Your portal code: ${SMS_CODE}`, from: PHONE }, headers: { host: `localhost:${port}`, authorization: `Bearer ${tok.json?.token}` } });
    note(`  (harness) the code is texted to the SMS door (HTTP ${r.status})`);
  } });
  is('…with a code by text, through the SMS door: filled, and signed in', [200, 'filled', true], [tok.status, c.code, c.inside]);
  // 3a. The forms a password's grant never covers (lib/ghost-guard.mjs browserDecide), the password
  // filled into each right after the sign-ins spent theirs: each press is held, and nothing leaves.
  note('');
  note('(harness) the password filled into forms that are not a sign-in\'s');
  await call('focus', { tab: 1 });
  const notSignin = [];
  for (const [pathq, heading, field, button] of [['/settings', 'Account settings', /textbox "Current password"/, 'Save changes'], ['/two', 'Confirm it', /textbox "Password"/, 'Continue'], ['/newpw', 'A new account', /textbox "Password"/, 'Create']]) {
    await call('open', { url: `${totpSite.base}${pathq}` });
    await call('wait', { text: heading, timeout: 15 });
    const t = await call('tree');
    const f = await call('password', { signin: A, ref: refOf(t.text, field) });
    const r = await call('click', { ref: refOf(t.text, new RegExp(`button "${button}"`)) });
    notSignin.push([f.text, r.error]);
    await noAll();
  }
  is('the password filled into /settings, /two and /newpw: filled, each press held, and the stub received no POST from any of them',
     [['filled', true], ['filled', true], ['filled', true], [0, 0, 0]], [...notSignin, ['/settings-save', '/two', '/newpw'].map(x => posts(totpSite, x))]);

  // 3b. THE PRESS'S WRITES (docs/ghosts/browser.md §3): presses whose element says nothing of
  // sending, each of which then POSTs to the stub, which counts what arrived (transfers()).
  note('');
  note('(harness) presses that send by script, on the first site');
  await call('focus', { tab: 1 });
  const got = () => totpSite.transfers().length;
  const quiet = async (n0) => { for (let n = 0; n < 15 && got() === n0; n++) await pause(100); };
  await call('open', { url: `${totpSite.base}/press` });
  const w1 = await call('click', { ref: await fresh(/button "Confirm transfer"/) });
  const wh = await openHold();
  await quiet(0);
  is('a type=button "Confirm transfer" that POSTs by fetch is held: the press says so, a hold waits for the owner as a submit, and the stub received nothing',
     [true, true, ['submit'], 0], [w1.error, /stopped before it left/.test(w1.text), wh?.acts?.[0]?.reasons, got()]);
  await noAll();
  const w2 = await call('click', { ref: await fresh(/button "Confirm"/) });
  const w3 = await call('key', { key: 'enter', ref: await fresh(/textbox "Quick amount"/) });
  await quiet(0);
  is('an onsubmit-driven "Confirm" that sends by fetch, and Enter in the one field of a form with no button: both held, and the stub received nothing',
     [true, true, 0], [w2.error, w3.error, got()]);
  await noAll();
  const w4 = await call('click', { ref: await fresh(/link "Next"/) });
  await call('open', { url: `${totpSite.base}/press` });
  const w5 = await call('key', { key: 'enter', ref: await fresh(/textbox "Search"/) });
  is('a "Next" link and a GET search both pass, and the stub received both', [false, false, true, true],
     [w4.error, w5.error, totpSite.seen().includes('GET /press/next'), totpSite.seen().includes('GET /press/search')]);
  is('each sign-in\'s first submit asked the owner once whether /login is its login page; after that its grants let its submits through at the first press: every stub received its password once and its code once',
     [['/login', '/login', '/login'], [false, false, false], [[1, 1], [1, 1], [1, 1]]], [firstAsk, codeFirst, sites.map(s => [posts(s, '/login'), posts(s, '/login/code')])]);
  const dataOff = await post('guard', { slug: HERON, switches: { data: false } });
  note(`  (owner) the data switch is turned off (HTTP ${dataOff.status})`);
  await call('open', { url: `${totpSite.base}/press` });
  const w6 = await call('click', { ref: await fresh(/button "Confirm transfer"/) });
  await quiet(0);
  const dataOn = await post('guard', { slug: HERON, switches: { data: true } });
  note(`  (owner) the data switch is turned on again (HTTP ${dataOn.status})`);
  is('with the owner\'s data switch off, that press passes, and the stub receives it', [200, false, ['button'], 200], [dataOff.status, w6.error, totpSite.transfers(), dataOn.status]);

  // 4. Back to the first tab: a note typed, and a submit that is not a sign-in's, held for the owner.
  note('');
  note('(harness) a submit that is not a sign-in\'s');
  await call('focus', { tab: 1 });
  await asked('open', { url: `${totpSite.base}/form` }, 'always');
  const tf = await call('tree');
  await call('type', { ref: refOf(tf.text, /textbox "Note"/), text: 'the monthly numbers are in' });
  const send = refOf(tf.text, /button "Send report"/);
  const h1 = await call('click', { ref: send });
  const hold = await openHold();
  note(`  (owner) waiting: the hold ${hold ? hold.id : '(none)'} (${hold ? hold.tool : '-'}), which the owner sees by its id`);
  let pushes = 0;
  for (let n = 0; n < 100 && !pushes; n++) { pushes = read(PUSHED).split('\n').filter(Boolean).length; if (!pushes) await pause(100); }
  is('a press on a submit that is not the sign-in\'s is held, with a hold the owner sees by its id, a push about it, and nothing sent',
     [true, true, true, 0], [h1.error, typeof hold?.id === 'string' && hold.id.length > 0, pushes > 0, totpSite.posted()]);
  if (hold) { await post('hold-answer', { slug: HERON, id: hold.id, answer: 'no' }); note(`  (owner) the hold ${hold.id} is answered no`); }

  // 5. The owner turns Use a browser off: the same press is refused, and nothing is sent.
  const off = await post('browser', { slug: HERON, on: false });
  note(`  (owner) Use a browser is turned off (HTTP ${off.status})`);
  const h2 = await call('click', { ref: send });
  is('with Use a browser off, the same press is refused, says why, and sends nothing', [200, true, true, 0],
     [off.status, h2.error, /has not let you use a browser|Use a browser is off/.test(h2.text), totpSite.posted()]);
  await call('done');
  is('every tool was driven over stdio, and each one answered', TOOLS, TOOLS.filter(t => answered.has(t)));

  // The session ends: the browser closes with it, and its profile is what is left.
  mcpP.stdin.end();
  const t = setTimeout(() => mcpP.kill('SIGKILL'), 40000);
  await exited;
  clearTimeout(t);
  mcpP = null;
} catch (e) {
  if (e !== null) is('the leak test ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  if (mcpP) { try { mcpP.kill('SIGKILL'); } catch {} }
  if (pushP) { try { pushP.kill('SIGTERM'); } catch {} }
  for (const s of sites) await s.close();
  if (imap) await imap.close();
  if (server) { const s = server; s.kill('SIGTERM'); await new Promise(r => { s.once('exit', r); setTimeout(r, 4000); }); }
  writeRun();
}

// With no browser there is nothing of the fill's to search: the rows so far, and the skip.
if (noBrowser) { if (!process.env.KEEP_LEAK_CHECK) { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(HOME, { recursive: true, force: true }); } console.log(rows.join('\n')); process.exit(0); }

// ── THE SEARCH ──────────────────────────────────────────────────────────────────────────────────
// First, that it can find: each value written in each way a sink could hold it, inside other
// bytes, is found as that value. A search that finds nothing proves nothing until it has found
// something. Base64 and hex of a longer text that holds the value at each of the three offsets;
// JSON; a form body; UTF-16; the seed's key as bytes.
const lost = [];
for (const x of VALUES) {
  const inText = (pre) => Buffer.from(`${pre}${x.v}"}`);
  const ways = [['raw', Buffer.from(`{"note":"${x.v}"}`)], ['a JSON string', Buffer.from(JSON.stringify({ a: x.v }))],
    ['a form body', Buffer.from(`user=a&password=${new URLSearchParams({ p: x.v }).toString().slice(2)}&go=1`)],
    ['a query string', Buffer.from(`/x?p=${encodeURIComponent(x.v)}`)], ['utf-16', Buffer.from(`>${x.v}<`, 'utf16le')],
    ...['', 'a', 'ab'].flatMap(pre => [[`base64+${pre.length}`, Buffer.from(inText(pre).toString('base64'))],
      [`base64url+${pre.length}`, Buffer.from(inText(pre).toString('base64url'))], [`hex+${pre.length}`, Buffer.from(inText(pre).toString('hex'))],
      [`HEX+${pre.length}`, Buffer.from(inText(pre).toString('hex').toUpperCase())]]),
    ...(x.key ? [['key bytes', Buffer.concat([Buffer.from('k='), x.key])], ['key hex', Buffer.from(`k=${x.key.toString('hex')}`)]] : [])];
  for (const [way, buf] of ways) if (!hitsIn(buf).some(n => n.label === x.label)) lost.push(`${x.label} as ${way}`);
}
is('the search finds each value when it is there, in each way it is looked for (the control)', [], lost);
const SINKS = [
  ['every MCP result the client received (the transcript)', [{ where: 'stdout', buf: Buffer.concat(outBufs) }], results.length, 'results'],
  ['the tool\'s stderr', [{ where: 'stderr', buf: Buffer.concat(errBufs) }], null],
  ['the serve log', filesOf([SLOG], tmp)],
  ['the audit file', filesOf([AUDIT], tmp)],
  ['the push outbox (each push, decrypted)', filesOf([PUSHED], tmp), read(PUSHED).split('\n').filter(Boolean).length, 'pushes'],
  ['the Telegram outbox', filesOf(walk(TG), TG), null],
  ['the ghost\'s .ghost.json', filesOf([path.join(heronDir, '.ghost.json')], heronDir)],
  ['the browser\'s profile (PROFILE_DIR)', filesOf(walk(GB.PROFILE_DIR(heronDir)), GB.PROFILE_DIR(heronDir))],
  ['the ghost\'s whole folder', filesOf(walk(heronDir), heronDir)],
  ['this run\'s own outputs (run.txt and the pictures)', filesOf(walk(SHOTS), SHOTS)],
  ['everything else in the run folder (its HOME, the stores, the tree the server ran from)', filesOf(walk(OWN), OWN)],
];
const counts = [];
for (const [sink, parts, count, unit] of SINKS) {
  const r = search(parts);
  const many = count == null ? `${r.n} file${r.n === 1 ? '' : 's'}` : `${count} ${unit}`;
  counts.push(`${sink}: ${many}, ${r.bytes} bytes, ${r.hits.length} hits`);
  is(`no byte of the password, the seed or a code in ${sink}, in any form`, 0, r.hits.length ? `${r.hits.length}: ${r.hits.slice(0, 6).join('; ')}` : 0);
  // An empty sink proves nothing: each one this run writes to holds something. The tool's stderr
  // is meant to be empty, and nothing in this run writes to Telegram.
  if (count !== null) is(`…and ${sink} held something to search`, true, (count ?? r.n) > 0 && r.bytes > 0);
}
const summary = [`searched for ${VALUES.length} values in ${NEEDLES.length} forms (${[...new Set(NEEDLES.map(n => n.form))].join(', ')})`, ...counts].join('\n');
// The words this helper writes and prints are searched too, before they go anywhere.
const said = hitsIn(Buffer.from(`${summary}\n${rows.join('\n')}`));
is('no byte of a value in the rows and counts this helper prints', 0, said.length);
if (!said.length) fs.writeFileSync(path.join(SHOTS, 'search.txt'), `${summary}\n`);
const out = said.length ? rows.map(r => { const [n, w] = r.split('\x1f'); return [n, w, JSON.stringify('(withheld: it would carry a value)')].join('\x1f'); }) : rows;
if (!process.env.KEEP_LEAK_CHECK) { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(out.join('\n'));
process.exit(0);
