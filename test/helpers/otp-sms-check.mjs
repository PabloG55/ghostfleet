#!/usr/bin/env node
// otp-sms-check — sign-in codes that come by text (lib/otp-sms.mjs), in memory and on two real
// daemons paired with each other.
//
//     node test/helpers/otp-sms-check.mjs [root]      # "name <US> want <US> got" rows, #NA off a Mac
//
// THE SHAPE OF WHAT IT GUARDS. The owner's iPhone posts every text it gets to one machine (a,
// "laptop"), through a door that a gfsms_ token opens. A ghost on the other machine (b, "vm") is
// signing in and needs the code in one of them. So: the door opens for its own token and is a bare
// 401 for anything else, a revoked token included; a text lives ten minutes at most, in memory;
// b's fill asks a across the pairing with a signed take, gets the code, and the take removes it
// from a so it is used once; nobody but a paired machine may take one (not the desk, not a phone);
// and neither machine writes a text, a sender, a code or a token into a log line or an audit row.
// The Mac's own Messages is read off a chat.db made here with sqlite3 (a code kept only in
// attributedBody, the typedstream macOS archives a message's text in), and a database that cannot
// be opened is reported in words that name Full Disk Access. Those rows are #NA off a Mac.
//
// The daemons are this script's children, killed by the pids it captured, never by pattern.
import './isolated.mjs';
import './reap.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Authenticator, request } from './serve-client.mjs';
import { stubControl } from './stub-control.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const na = (name, why) => rows.push('#NA' + US + name + US + why);
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'otp-sms.')));
// Each machine's home, in the short folder the suite gives as the second argument, spelled as given:
// b's ghost's browser is stood in for by a control socket under that home (stub-control.mjs), and a
// Mac holds a socket path of 103 bytes. Run by hand with one argument, the homes sit under T.
const HOMES = process.argv[3] && fs.existsSync(process.argv[3]) ? process.argv[3] : null;
const kids = [];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const MAC = process.platform === 'darwin';
const SQLITE = '/usr/bin/sqlite3';

// Never the owner's Messages, in this process or in a daemon: every reader is pointed here first.
const DB = path.join(T, 'chat.db');
process.env.GHOSTFLEET_MESSAGES_DB = DB;
process.env.GHOSTFLEET_CONNECT_DIR = path.join(T, 'connect-here');
const S = await import(pathToFileURL(path.join(ROOT, 'lib', 'otp-sms.mjs')).href);
const C = await import(pathToFileURL(path.join(ROOT, 'lib', 'connect-auth.mjs')).href);
const C2 = await import(pathToFileURL(path.join(ROOT, 'lib', 'otp-code.mjs')).href);

const SENDER = '+15550100', OTHER = '+15550199';
// Eight digits: the sweeps at the end look for each in audit rows full of 13-digit timestamps.
const CODES = { posted: '48291307', other: '11141119', plain: '57026144', mac: '24681035', macLong: '97531086', inbox: '62840172', peer: '30917458' };
const TEXT = `Your verification code is ${CODES.posted}. Do not share it.`;

async function finish() {
  for (const k of kids) { try { process.kill(k.pid, 'SIGKILL'); } catch {} }
  console.log(rows.join('\n'));
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  process.exit(0);
}
process.on('uncaughtException', (e) => { is('the SMS check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); finish(); });
process.on('unhandledRejection', (e) => { is('the SMS check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); finish(); });

// ── the inbox, on its own clock ──────────────────────────────────────────────────────────────
{
  let t = 1_800_000_000_000;
  const clock = () => t;
  const kept = S.makeInbox({ now: clock }), gone = S.makeInbox({ now: clock });
  kept.add({ text: `Your code is ${CODES.inbox}`, from: SENDER });
  gone.add({ text: `Your code is ${CODES.inbox}`, from: SENDER });
  t += 10 * 60 * 1000 - 1000;
  const at959 = kept.take({ since: t - 10 * 60 * 1000, from: SENDER });
  t += 1000;
  is('a text lives ten minutes: its code is there at 9:59 and gone at 10:00 (the clock moved, nobody waited)',
     [CODES.inbox, '', 0], [at959, gone.take({ since: 0, from: SENDER }), gone.size()]);

  const box = S.makeInbox({ now: clock });
  const ask = t;
  t -= 60 * 1000; box.add({ text: `Your code is ${CODES.other}`, from: SENDER });           // before the ask
  t += 61 * 1000; box.add({ text: `Your code is 222222`, from: OTHER });                   // another sender
  t += 1000; box.add({ text: `Your code is ${CODES.plain}` });                             // no sender given
  t += 1000; box.add({ text: `Your verification code is ${CODES.posted}`, from: '+1 (555) 010-0' });
  is('the sender\'s own code, once; never one with no sender, never an older one, never another sender\'s (those three stay)',
     [CODES.posted, '', '', 3], [box.take({ since: ask, from: '+1 555 0100' }), box.take({ since: ask, from: '+1 555 0100' }),
                                 box.take({ since: ask, from: '+1 555 0100' }), box.size()]);
  const long = S.makeInbox({ now: clock });
  long.add({ text: `${'x'.repeat(2100)} Your code is 777777`, from: SENDER });
  long.add({ text: `Your code is 888888 ${'y'.repeat(3000)}`, from: SENDER });
  is('a text is cut at 2 KB: a code past the cut is never seen, one before it is', ['888888', ''],
     [long.take({ since: 0, from: SENDER }), long.take({ since: 0, from: SENDER })]);
}

// ── which sign-in a text is for ──────────────────────────────────────────────────────────────
{
  let t = 1_800_000_000_000;
  const clock = () => t;
  is('textSenderIs: a number by its digits, a name without case, and only ever the whole of either',
     [true, true, true, false, false, false, false],
     [C2.textSenderIs('+1 (555) 010-0100', '+15550100100'), C2.textSenderIs('ACME', 'acme'), C2.textSenderIs('+15550100', '+1 555 0100'),
      C2.textSenderIs('+15550100999', '+15550100'), C2.textSenderIs('+15550100', '+1 555 01'), C2.textSenderIs('ACME Bank', 'ACME'), C2.textSenderIs('', '')]);
  // A number that starts with the sign-in's is another sender's, and so is a part of one: the
  // substring match handed each of them the code.
  const parts = S.makeInbox({ now: clock });
  parts.add({ text: `Your code is ${CODES.plain}`, from: '+15550100999' });
  t += 1000; parts.add({ text: `Your code is ${CODES.posted}`, from: SENDER });
  is('a texted code\'s sender is compared whole: a part of it takes nothing, and a longer number is another sender (it stays)',
     ['', CODES.posted, '', 1], [parts.take({ since: 0, from: '+1 555 01' }), parts.take({ since: 0, from: '+1 (555) 010-0' }),
                                 parts.take({ since: 0, from: '+1 (555) 010-0' }), parts.size()]);
  const box = S.makeInbox({ now: clock });
  box.add({ text: `Your code is ${CODES.plain}` });                                          // no sender given
  is('a text with no sender: never to a sign-in that names one, and to one that names none only while it is the only one waiting',
     ['', '', CODES.plain], [box.take({ since: 0, from: SENDER, alone: true }), box.take({ since: 0, from: '', alone: false }),
                             box.take({ since: 0, from: '', alone: true })]);
  const other = S.makeInbox({ now: clock });
  other.add({ text: 'Your code is 222222', from: OTHER });
  is('a sign-in that names no sender takes another sender\'s text only while it is the only one waiting', ['', '222222'],
     [other.take({ since: 0, from: '', alone: false }), other.take({ since: 0, from: '', alone: true })]);
}

// ── who is waiting: counted from the asks, this machine's and the paired ones' ───────────────
{
  S.configure({});
  S.forgetWaits();
  S.theInbox().clear();
  const t0 = Date.now();
  const a = S.smsCode({ since: t0, timeout: 1, pollMs: 100 }).then(c => c, e => e.status);
  const b = S.smsCode({ since: t0 + 1, timeout: 4, pollMs: 100 }).then(c => c, e => e.status);
  await sleep(250);
  const two = S.waitsNow();
  S.receive({ text: `Your code is ${CODES.plain}` });
  await sleep(500);
  const meanwhile = S.theInbox().size();
  is('two sign-ins waiting: a text with no sender goes to neither while both wait', [2, 1], [two, meanwhile]);
  const [first, second] = await Promise.all([a, b]);
  is('...and once one stops waiting, the other is the only one: the text is its code, and an ended wait is no longer counted',
     [504, CODES.plain, 0, 0], [first, second, S.theInbox().size(), S.waitsNow()]);
  // A paired machine's signed take is an ask like this machine's own: while its lease lives, a
  // sign-in here is not the only one waiting.
  S.receive({ text: `Your code is ${CODES.posted}` });
  const peerAsk = await S.takeHere({ since: t0 - 5, from: OTHER });
  const blocked = await S.smsCode({ since: t0, timeout: 1, pollMs: 100 }).catch(e => e.status);
  const leased = S.waitsNow();
  S.forgetWaits();
  const after = await S.smsCode({ since: t0, timeout: 1, pollMs: 100 }).catch(e => e.status);
  is('a paired machine\'s ask counts as a sign-in waiting until its lease runs out: meanwhile a text with no sender is not taken here',
     ['', 504, 1, CODES.posted], [peerAsk, blocked, leased, after]);
  S.forgetWaits();
}

// ── the wait: this machine, then each paired one ──────────────────────────────────────────────
{
  let asked = 0;
  S.configure({ askPeers: async () => (++asked >= 2 ? CODES.peer : '') });
  const t0 = Date.now();
  const got = await S.smsCode({ from: SENDER, since: t0, timeout: 5, pollMs: 100 }).catch(e => `refused: ${e.message}`);
  is('smsCode asks the paired machines on every round and takes the first code one hands over', [CODES.peer, 2], [got, asked]);
  S.configure({ askPeers: async () => '' });
  const t1 = Date.now();
  const late = await S.smsCode({ from: SENDER, since: t1, timeout: 1, pollMs: 100 }).then(c => ({ code: c }), e => ({ status: e.status, text: e.message }));
  is('a wait that runs out says so plainly', [504, 'no code came by text in 1 second', true], [late.status, late.text, Date.now() - t1 >= 900]);
  S.configure({});
}

// ── the Mac's own Messages ───────────────────────────────────────────────────────────────────
// A typedstream as macOS writes one for a message: the NSAttributedString archive, then the
// NSString with its length (one byte, or 0x81 and two) and its UTF-8.
function typedstream(text) {
  const b = Buffer.from(text, 'utf8');
  const len = b.length < 0x80 ? Buffer.from([b.length]) : Buffer.concat([Buffer.from([0x81]), Buffer.from([b.length & 0xff, b.length >> 8])]);
  return Buffer.concat([Buffer.from('040b', 'hex'), Buffer.from('streamtyped'), Buffer.from('81e803840140848484', 'hex'), Buffer.from([0x12]),
    Buffer.from('NSAttributedString'), Buffer.from('0084840 8'.replace(/ /g, ''), 'hex'), Buffer.from('NSObject'), Buffer.from('0085928484840 8'.replace(/ /g, ''), 'hex'),
    Buffer.from('NSString'), Buffer.from('019484012b', 'hex'), len, b, Buffer.from('8684026949010692', 'hex')]);
}
// The long one is over 255 bytes: under that, the two-byte length's high byte is 0, and a reader
// that took one byte would read the same number and pass.
is('typedstream: the NSString is read with a one-byte length and with a two-byte one (over 255 bytes)',
   ['Your code is 123456', `${'z'.repeat(300)} 654321`], [S.typedstreamText(typedstream('Your code is 123456')), S.typedstreamText(typedstream(`${'z'.repeat(300)} 654321`))]);
// The sqlite3 step's own refusal: the open probe passed, and sqlite3 is what macOS refused. A
// stand-in prints each kind of failure; any platform runs these, since no database is read.
{
  const sh = (name, line) => { const f = path.join(T, name); fs.writeFileSync(f, `#!/bin/sh\necho '${line}' >&2\nexit 1\n`, { mode: 0o755 }); return f; };
  const anyDb = path.join(T, 'probe-passes.db');
  fs.writeFileSync(anyDb, 'not a database');
  const refused = await S.readMac({ since: Date.now(), db: anyDb, sqlite: sh('sqlite3-refused', 'Error: unable to open database: authorization denied') });
  const broken = await S.readMac({ since: Date.now(), db: anyDb, sqlite: sh('sqlite3-broken', 'Error: file is not a database') });
  is('a sqlite3 that macOS refuses says Full Disk Access too; one that fails for another reason does not', [[false, false, true], [false, true, false]],
     [[refused.ok, refused.fda, /Full Disk Access/.test(refused.text || '')], [broken.ok, broken.fda, /Full Disk Access/.test(broken.text || '')]]);
}
const nanos = (ms) => (BigInt(ms) * 1000000n - 978307200000000000n).toString();
if (!MAC) {
  na('Mac Messages: a code kept only in attributedBody is found, newest first, each once', 'not a Mac');
  na('Mac Messages: an older message, another sender\'s and one sent from this Mac are not taken', 'not a Mac');
  na('Mac Messages: off until the owner turns it on', 'not a Mac');
  na('Mac Messages: a database that cannot be opened says Full Disk Access, plainly', 'not a Mac');
} else {
  const now = Date.now();
  const sql = `CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, service TEXT);
CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT, text TEXT, attributedBody BLOB, handle_id INTEGER DEFAULT 0, date INTEGER, is_from_me INTEGER DEFAULT 0);
INSERT INTO handle (ROWID, id, service) VALUES (1, '${SENDER}', 'SMS'), (2, '${OTHER}', 'SMS');
INSERT INTO message (guid, text, attributedBody, handle_id, date, is_from_me) VALUES
 ('a', NULL, X'${typedstream(`Your verification code is ${CODES.mac}`).toString('hex')}', 1, ${nanos(now + 1000)}, 0),
 ('b', NULL, X'${typedstream(`${'Hello. '.repeat(50)}Your one-time code: ${CODES.macLong}`).toString('hex')}', 1, ${nanos(now + 2000)}, 0),
 ('c', 'Your code is ${CODES.other}', NULL, 1, ${nanos(now - 120000)}, 0),
 ('d', 'Your verification code is 222222', NULL, 2, ${nanos(now + 3000)}, 0),
 ('e', 'Your verification code is 333333', NULL, 1, ${nanos(now + 4000)}, 1);
`;
  execFileSync(SQLITE, ['-init', '/dev/null', DB], { input: sql });
  const off = await S.takeHere({ since: now, from: SENDER });
  C.setSmsMac(true);
  const first = await S.takeHere({ since: now, from: SENDER });
  const second = await S.takeHere({ since: now, from: SENDER });
  const third = await S.takeHere({ since: now, from: SENDER });
  is('Mac Messages: off until the owner turns it on', '', off);
  is('Mac Messages: a code kept only in attributedBody is found, newest first, each once', [CODES.macLong, CODES.mac], [first, second]);
  is('Mac Messages: an older message, another sender\'s and one sent from this Mac are not taken', '', third);
  const shut = path.join(T, 'shut.db');
  fs.copyFileSync(DB, shut); fs.chmodSync(shut, 0o000);
  const r = await S.readMac({ since: now, db: shut });
  process.env.GHOSTFLEET_MESSAGES_DB = shut;
  const state = S.macState();
  process.env.GHOSTFLEET_MESSAGES_DB = DB;
  fs.chmodSync(shut, 0o600);
  is('Mac Messages: a database that cannot be opened says Full Disk Access, plainly', [false, false, true, true, true],
     [r.ok, r.fda, /Full Disk Access/.test(r.text || ''), state.on && state.fda === false, /Full Disk Access/.test(state.text || '')]);
  C.setSmsMac(false);
}

// ── two daemons, paired ──────────────────────────────────────────────────────────────────────
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const HERON = 'steady-heron';
async function host(id) {
  const dir = path.join(T, id), home = HOMES ? path.join(HOMES, id) : path.join(dir, 'home'), cfg = path.join(home, '.config', 'ghostfleet'), gh = path.join(dir, 'ghosts');
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude', 'fleet'), { recursive: true });
  fs.mkdirSync(path.join(gh, HERON), { recursive: true });
  fs.writeFileSync(path.join(cfg, 'projects'), `ghosts\t${gh}\twork\n`);
  fs.writeFileSync(path.join(cfg, 'local-trust'), 'on\n');
  fs.writeFileSync(path.join(gh, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
  fs.writeFileSync(path.join(gh, HERON, '.ghost.json'), JSON.stringify({ slug: HERON, name: 'Steady Heron', created: 1, color: 'teal' }));
  fs.writeFileSync(path.join(gh, '.ghostfleet-browser.json'), JSON.stringify({ [HERON]: { created: 1, at: 1, by: 'local' } }));
  const port = await freePort();
  const h = { id, dir, home, gh, port, origin: `http://localhost:${port}`, b127: `http://127.0.0.1:${port}`,
              cfg: path.join(dir, 'serve.json'), audit: path.join(dir, 'audit.jsonl'), log: path.join(dir, 'log'), heronDir: path.join(gh, HERON) };
  h.env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', SHELL: '/bin/sh', ENV: '',
            GHOSTFLEET_SERVE_CONFIG: h.cfg, GHOSTFLEET_SERVE_AUDIT: h.audit };
  for (const k of Object.keys(h.env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete h.env[k];
  for (const k of ['CLAUDE_CONFIG_DIR', 'GHOSTFLEET_SECRET_KEYCHAIN', 'GHOSTFLEET_CONNECT_DIR', 'GHOSTFLEET_IMAP_CA']) delete h.env[k];
  Object.assign(h.env, { CLAUDE_FLEET_GHOSTS_HOME: gh, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
                         GHOSTFLEET_MESSAGES_DB: path.join(dir, 'no-messages.db') });
  h.cli = (...args) => { try { return { code: 0, out: execFileSync(process.execPath, [path.join(ROOT, 'bin', 'fleet-serve.mjs'), ...args], { env: h.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }) }; }
                          catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } };
  h.cli('init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', h.origin);
  const c = JSON.parse(fs.readFileSync(h.cfg, 'utf8'));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(h.cfg, JSON.stringify(c, null, 2));
  h.api = (method, route, body, headers = {}, more = {}) => request(h.b127, method, route, { headers: { host: `localhost:${port}`, origin: h.origin, ...headers }, body, ...more });
  h.post = (verb, body) => h.api('POST', `/api/ghosts/${verb}`, body);
  // The iPhone's request: no Origin (Shortcuts sends none), its own bearer.
  h.door = (token, body, contentType) => request(h.b127, 'POST', '/api/sms', { headers: { host: `localhost:${port}`, ...(token != null ? { authorization: `Bearer ${token}` } : {}) },
                                                                             body, ...(contentType ? { contentType } : {}) });
  h.rows = () => read(h.audit).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
  return h;
}
async function start(h) {
  const k = spawn(process.execPath, [`--title=ghostfleet-test:${process.env.TMUX_TMPDIR || T}/fleet-serve.mjs`, path.join(ROOT, 'bin', 'fleet-serve.mjs')],
                  { env: h.env, stdio: ['ignore', fs.openSync(h.log, 'a'), fs.openSync(h.log, 'a')] });
  kids.push(k);
  if (process.env.TMUX_TMPDIR) try { fs.appendFileSync(path.join(process.env.TMUX_TMPDIR, 'serve.pids'), `${k.pid}\n`); } catch {}
  for (let i = 0; i < 150; i++) {
    const r = await request(h.b127, 'GET', '/healthz').catch(() => null);
    if (r && r.status === 200) return true;
    if (k.exitCode !== null) break;
    await sleep(100);
  }
  return false;
}

const A = await host('a');
const B = await host('b');
const enrollCode = (A.cli('enroll', 'phone').out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
if (!(await start(A)) || !(await start(B))) {
  is('both daemons come up', 'up', `down: ${read(A.log).slice(0, 300)} | ${read(B.log).slice(0, 300)}`);
  await finish();
}
const phone = new Authenticator({ rpId: 'localhost', origin: A.origin });
await phone.enroll(A.b127, enrollCode);
const pcode = (A.cli('pair', '--as', 'laptop').out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
is('the two hosts pair', 0, B.cli('pair', A.origin, pcode, '--as', 'vm').code);
const P = await import(pathToFileURL(path.join(ROOT, 'lib', 'peers.mjs')).href);
const bToA = P.loadPeers(P.peersFile(B.cfg)).peers[0];               // b's record of a: signs as b
const aKey = bToA.key;
const codeOf = (r) => (r.json && 'code' in r.json ? r.json.code : 'missing');
const takeAsB = (body) => P.peerRequest(bToA, { method: 'POST', pathq: '/api/sign-in-codes/take', body, onBehalf: 'sign-in-codes', timeout: 15000 });

// ── the door ─────────────────────────────────────────────────────────────────────────────────
// A passkey is set up here (the phone's, above), so this computer's own app makes a key only with one
// touched for it now (fleet-serve gateWindow, 'sms-token'); passkey-gate-check.mjs has the refusals.
const made = await A.api('POST', '/api/ghosts/sms-token', {}, { 'x-fleet-assertion': JSON.stringify(await phone.fresh(A.b127, 'sms-token')) });
const TOKEN = made.json?.token || '', DOOR = made.json?.id || '';
is('sms-token makes a door: a gfsms_ token shown once, its id, and the origin the phone reaches this machine at',
   [200, true, true, A.origin], [made.status, /^gfsms_[A-Za-z0-9_-]{43}$/.test(TOKEN), /^sm_[0-9a-f]{16}$/.test(DOOR), made.json?.url]);
const wrong = `gfsms_${crypto.randomBytes(32).toString('base64url')}`;
const shut = await Promise.all([A.door(null, { text: TEXT }), A.door(wrong, { text: TEXT }), A.door('gfapp_' + 'x'.repeat(43), { text: TEXT }), A.door(TOKEN.slice(0, -1), { text: TEXT })]);
is('the door: no token, a wrong one, an app\'s and a cut one are each a bare 401 that says nothing more',
   [[401, { ok: false }], [401, { ok: false }], [401, { ok: false }], [401, { ok: false }]], shut.map(r => [r.status, r.json]));
const listed = await A.post('sms', {});
is('sms lists the doors by id, when made and when last used, and never a token',
   [200, [['at', 'id', 'last']], DOOR, false, A.origin, MAC],
   [listed.status, (listed.json?.tokens || []).map(t => Object.keys(t).sort()), listed.json?.tokens?.[0]?.id, JSON.stringify(listed.json || {}).includes('gfsms_'),
    listed.json?.url, listed.json?.mac?.here]);
const byGhost = await Promise.all(['sms', 'sms-token', 'sms-token-revoke', 'sms-mac'].map(v => A.post(v, { by: { sock: 'cf-ghosts', slot: HERON }, id: DOOR, on: true })));
is('a ghost asking for any of the four is refused', [403, 403, 403, 403], byGhost.map(r => r.status));
const across = await B.post('sms-token', { host: aKey });
const signedVerb = await P.peerRequest(bToA, { method: 'POST', pathq: '/api/ghosts/sms-token', body: {}, onBehalf: 'phone', timeout: 15000 });
is('a door is made on its own machine only: asked through the other machine, or signed by it, it is refused', [400, true, 403, false],
   [across.status, /stay with the machine/.test(across.json?.text || ''), signedVerb.status, JSON.stringify(signedVerb.json || {}).includes('gfsms_')]);

// ── the fill on b takes the code a's phone posted ────────────────────────────────────────────
// No keys setting is written first: b's ghosts' profile keeps keys by default, like every profile.
const saved = await B.post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: 'https://portal.example.com', username: 'heron',
  otp: { method: 'sms', from: '+1 555 0100', timeout: 30 } }, values: { password: `pw-sms-${crypto.randomBytes(4).toString('hex')}` } });
is('b: a sign-in whose code comes by text is saved', 200, saved.status);
const signin = saved.json?.signin?.id;
const t0 = Date.now();
// A text posted as plain text has no sender, so it goes only to a sign-in that names none, and only
// while that one is the only sign-in asking (lib/otp-sms.mjs, who is waiting): first, before any
// other ask reaches A.
const plainPost = await A.door(TOKEN, Buffer.from(`Tu código es ${CODES.plain}`), 'text/plain');
const plainTake = await takeAsB({ since: t0 });
is('a text posted as plain text is taken the same way, by the only sign-in asking', [200, CODES.plain], [plainPost.status, codeOf(plainTake)]);
// b's ghost's browser, waiting on the fill it asked for: the server sets the code into it and
// answers "filled", never the code.
const ST = await import(pathToFileURL(path.join(ROOT, 'lib', 'ghost-state.mjs')).href);
const bBrowser = stubControl(ST, ST.stateDir(HERON, 1, { HOME: B.home }));
await bBrowser.up;
const ticket = bBrowser.ticket(signin, 'code', 'https://portal.example.com');
const filling = B.post('browser-fill', { dir: B.heronDir, by: { sock: 'cf-ghosts', slot: HERON }, signin, what: 'code', origin: 'https://portal.example.com', ticket,
  target: { role: 'textbox', name: 'Code', tag: 'input', type: 'text', otp: true } });
await sleep(800);
const posts = [await A.door(TOKEN, { text: `Your verification code is ${CODES.other}.`, from: OTHER }), await A.door(TOKEN, { text: TEXT, from: SENDER })];
const filled = await filling;
is('the door takes a text with its token and answers { ok: true } and nothing more', [[200, { ok: true }], [200, { ok: true }]], posts.map(r => [r.status, r.json]));
is('b\'s fill gets the code a\'s phone posted into its ghost\'s browser, across the pairing, and not the other sender\'s; its answer carries no code', [200, CODES.posted, true, false],
   [filled.status, bBrowser.got(ticket), Date.now() - t0 < 30000, JSON.stringify(filled.json || {}).includes(CODES.posted)]);
await bBrowser.close();
const again = await takeAsB({ since: t0, from: '+1 555 0100' });
const theirs = await takeAsB({ since: t0, from: OTHER });
is('...and it is gone from a once taken; the other sender\'s is still there for whoever it is for', [[200, null], [200, CODES.other]],
   [[again.status, codeOf(again)], [theirs.status, codeOf(theirs)]]);
const desk = await A.api('POST', '/api/sign-in-codes/take', { since: t0 });
const fromPhone = await phone.api(A.b127, 'POST', '/api/sign-in-codes/take', { since: t0 });
is('a take is answered to a paired machine only: the desk and a phone with a passkey are refused', [403, 403], [desk.status, fromPhone.status]);

// ── revoking ─────────────────────────────────────────────────────────────────────────────────
const apps = await A.api('GET', '/api/connect/apps');
const row = (apps.json?.sms || []).find(r => r.id === DOOR);
is('Settings → Connected apps lists the door as a row of kind sms, apart from the apps\' tokens', [200, 'sms', '', false],
   [apps.status, row?.kind, row?.host_key, (apps.json?.tokens || []).some(t => t.id === DOOR)]);
// Two more doors to revoke two other ways, each made the way the first was: a passkey is set up
// here by now, so local trust alone is 428 and makes nothing (fleet-serve gateWindow, 'sms-token').
const madeWithPasskey = async () => A.api('POST', '/api/ghosts/sms-token', {}, { 'x-fleet-assertion': JSON.stringify(await phone.fresh(A.b127, 'sms-token')) });
const second = await madeWithPasskey();
const third = await madeWithPasskey();
const fromB = (await B.api('GET', '/api/connect/apps')).json?.sms || [];
const crossRow = fromB.find(r => r.id === third.json?.id);
const crossRevoke = await B.api('POST', '/api/connect/apps/revoke', { id: third.json?.id, host: aKey });
const revoked = [await A.api('POST', '/api/connect/apps/revoke', { id: DOOR }), await A.post('sms-token-revoke', { id: second.json?.id })];
const after = await Promise.all([A.door(TOKEN, { text: TEXT }), A.door(second.json?.token, { text: TEXT }), A.door(third.json?.token, { text: TEXT })]);
is('a door revoked in Connected apps, with sms-token-revoke, or from the paired machine\'s Connected apps is a bare 401 after',
   [[200, 200, 200], [[401, { ok: false }], [401, { ok: false }], [401, { ok: false }]], [aKey, 'laptop']],
   [[...revoked.map(r => r.status), crossRevoke.status], after.map(r => [r.status, r.json]), [crossRow?.host_key, crossRow?.host]]);
const left = await A.post('sms', {});
is('...and the list is empty after', [], left.json?.tokens);

// ── this Mac's Messages, switched by the owner ───────────────────────────────────────────────
// On takes a passkey touched now, local trust or not (lib/ghosts.mjs PASSKEY_ON): the one enrolled above.
const macOn = async () => A.api('POST', '/api/ghosts/sms-mac', { on: true }, { 'x-fleet-assertion': JSON.stringify(await phone.fresh(A.b127, 'sms-mac ghost')) });
if (MAC) {
  const on = await macOn();
  const offAgain = await A.post('sms-mac', { on: false });
  is('sms-mac turns this Mac\'s Messages on and off, and says when it cannot be opened', [[200, true, true, false, true], [200, false]],
     [[on.status, on.json?.mac?.here, on.json?.mac?.on, on.json?.mac?.fda, /Messages/.test(on.json?.mac?.text || '')], [offAgain.status, offAgain.json?.mac?.on]]);
} else {
  const on = await macOn();
  is('off a Mac, sms-mac is refused and sms says there are no Messages here', [409, { here: false, on: false, fda: false }],
     [on.status, (await A.post('sms', {})).json?.mac]);
}

// ── what either machine wrote down ───────────────────────────────────────────────────────────
const secrets = [TEXT, 'Do not share', 'código', SENDER, OTHER, '555 0100', TOKEN, second.json?.token, third.json?.token, ...Object.values(CODES)].filter(Boolean);
const leaks = (f) => secrets.filter(v => read(f).includes(v)).map(v => `${path.basename(path.dirname(f))}/${path.basename(f)}: ${secrets.indexOf(v)}`);
is('no text, sender, code or token in any log line or audit row of either machine', [], [A.audit, A.log, B.audit, B.log].flatMap(leaks));
const aRows = A.rows(), bRows = B.rows();
is('control: the rows are there, in plain words: texts arriving and codes taken on a, the fill on b',
   [true, true, true, true],
   [aRows.filter(r => r.verb === 'sms_text' && r.output === 'a text arrived for sign-in codes').length >= 3,
    aRows.some(r => r.verb === 'sign_in_code_take' && r.via === 'pair' && r.origin_host === 'vm' && r.output === 'a code that came by text was handed over'),
    aRows.some(r => r.verb === 'sign_in_code_take' && r.result === 'refused'),
    bRows.some(r => r.verb === 'ghost_browser_fill' && r.result === 'ran' && /^code of "Portal"/.test(r.output || ''))]);
is('control: the same sweep finds a code where it is (what b\'s ghost\'s browser got)', true, JSON.stringify(bBrowser.values()).includes(CODES.posted));
is('nothing about texts on disk: no inbox file in either machine\'s home', [], [A.home, B.home].flatMap(h =>
  fs.readdirSync(h, { recursive: true }).map(x => path.join(h, x)).filter(f => { try { return fs.statSync(f).isFile() && secrets.some(v => fs.readFileSync(f, 'utf8').includes(v)); } catch { return false; } })));

await finish();
