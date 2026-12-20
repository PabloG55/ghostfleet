// THE GATE ON EVERY WINDOW THAT MAKES A LASTING DEVICE (bin/fleet-serve.mjs windowGate, enrolNotice,
// assertionPurpose; lib/ghost-guard.mjs ENROL_ROUTE and the `fleet-serve` verbs; docs/ghosts/browser.md
// §5 and §8). Local trust is any process of the owner's account that reaches the loopback. With it
// alone, once a passkey existed, such a process could open a window, register a passkey of its own,
// touch it for anything, and turn on every switch that only a passkey turns on. So:
//   - local trust alone opens a window only while no passkey is set up here, and a first window is
//     refused at register once a passkey has appeared;
//   - after that each of the four windows takes a passkey touched for its own purpose, and so does a
//     connected app's code on local trust (POST /api/connect/authorize, 'connect-app'): the caller
//     keeps the code, and its bearer works off this machine until revoked; and a key for the door
//     texts come in by ('sms-token'), which is one too and posts a text into a sign-in. A session's
//     consent and key are left as they were: its sign-in was a passkey;
//   - a desk window never takes a phone's place (409), and the phone's window is left as it was;
//   - every route that takes a passkey names its purpose, and another purpose is a 400;
//   - a new passkey is told to every other device, which answers it with a passkey of its own;
//   - a ghost's session is refused the terminal's verbs, and the guard refuses them by name and holds
//     the routes once.
// A real fleet-serve on a throwaway HOME, its configured listener on ::1 under a name a phone can
// open (so Connect a phone answers a code) and the localhost listener as a second socket, as on an
// owner's computer. PGC_SOURCE runs the server, the guard and the card from another tree (a
// revision exported to a folder), which is how each row is watched red at the revision before.
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import { reapTmux } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = process.env.PGC_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-passkey-gate-')));
// tmux's own directory sits under the run's (short) one: a socket path is held to 104 bytes, and one
// under the helper's temp folder is longer than that.
const TT = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'pgc.')));
reapTmux(tmp); reapTmux(TT);
const US = '\x1f';
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join(US));
const pause = (ms) => new Promise(r => setTimeout(r, ms));
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch {} if (v) return v; if (Date.now() > end) return false; await pause(100); } };
const G = await import(pathToFileURL(path.join(SRC, 'lib/ghost-guard.mjs')).href);
const { joinCode } = await import(pathToFileURL(path.join(SRC, 'lib/relay/join-code.mjs')).href);

const HOME = path.join(tmp, 'home'), CFG = path.join(HOME, '.config/ghostfleet'), GH = path.join(tmp, 'ghosts');
const AUDIT = path.join(tmp, 'audit.jsonl'), SLOG = path.join(tmp, 'server.log'), CONFIG = path.join(tmp, 'serve.json');
const HERON = 'steady-heron', OTTER = 'amber-otter';
const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete env[k];
for (const k of ['CLAUDE_CONFIG_DIR', 'GHOSTFLEET_SECRET_KEYCHAIN', 'GHOSTFLEET_CONNECT_DIR', 'PGC_SOURCE']) delete env[k];
Object.assign(env, { HOME, TMUX_TMPDIR: TT, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: AUDIT,
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
  GHOSTFLEET_MESSAGES_DB: path.join(tmp, 'no-messages.db'), DISABLE_AUTOUPDATER: '1' });
// The runtime is a copy with nothing that starts a claude (test/helpers/desk-enrol-check.mjs says why).
const RT = path.join(tmp, 'rt'), RAN = path.join(tmp, 'ran.log');
for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
for (const cmd of ['fleet-companion', 'fleet-stop'])
  fs.writeFileSync(path.join(RT, 'bin', cmd), `#!/bin/sh\nprintf '%s %s\\n' '${cmd}' "$*" >> '${RAN}'\necho 'ok'\n`, { mode: 0o755 });
env.PATH = `${path.join(RT, 'bin')}:${env.PATH}`;
// The terminal's command, as a person runs it (cwd outside the ghosts) or as a ghost's session would.
const run = (args, { cwd = tmp, slot = '' } = {}) => {
  const r = spawnSync(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs'), ...args], { env: { ...env, ...(slot ? { CLAUDE_FLEET_SLOT: slot } : {}) }, cwd, encoding: 'utf8' });
  return { status: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
};
const cli = (...args) => { const r = run(args); if (r.status) throw new Error(`fleet-serve ${args.join(' ')}: ${r.err}`); return r.out; };
const codeIn = (s) => (String(s).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
const conf = () => json(CONFIG) || {};
const patch = (over) => fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), ...over }, null, 2));
const live = () => (conf().clients || []).filter(x => !x.revoked).map(x => x.id).sort();
const audit = () => (fs.existsSync(AUDIT) ? fs.readFileSync(AUDIT, 'utf8') : '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
const lastAudit = (verb) => audit().filter(r => r.verb === verb).pop() || {};
const windowOf = () => { const w = conf().enroll; return w ? { id: w.id, kind: w.kind || null, first: !!w.first, code: w.code_sha256, wid: w.wid, exp: w.exp } : null; };
// A connected app's consent: the request the page sends, and the codes in flight, byte for byte.
const REDIRECT = 'toolbox://connect/done', CODES = path.join(CFG, 'connect', 'codes.json');
const AGENT = { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' };
const consentBody = () => {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { client_id: 'toolbox', redirect_uri: REDIRECT, response_type: 'code', code_challenge_method: 'S256', state: crypto.randomBytes(16).toString('base64url'),
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), agent: AGENT };
};
const codes = () => (fs.existsSync(CODES) ? fs.readFileSync(CODES, 'utf8') : '');
const pickQuery = () => '/api/connect/authorize?' + new URLSearchParams({ client_id: 'toolbox', redirect_uri: REDIRECT, response_type: 'code',
  code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', state: 'y'.repeat(22) });
const issued = (r) => [r.status, r.json?.why ?? null, /[?&]code=/.test(r.json?.redirect || '')];
// A key for texts: whether the answer carried one, and how many doors this machine has.
const minted = (r) => [r.status, r.json?.why ?? null, /^gfsms_/.test(r.json?.token || '')];

let server = null;
try {
  for (const d of [CFG, path.join(HOME, '.claude/fleet'), GH]) fs.mkdirSync(d, { recursive: true });
  const WEBDIR = path.join(tmp, 'acme-web');
  fs.mkdirSync(WEBDIR, { recursive: true });
  fs.writeFileSync(path.join(CFG, 'projects'), `ghosts\t${GH}\twork\nacme-web\t${WEBDIR}\tpersonal\n`);
  // A session an app can be connected to (a personal profile's; work is never offered), and the app.
  execFileSync('tmux', ['-L', AGENT.sock, 'new-session', '-d', '-x', '120', '-y', '30', '-s', AGENT.session, 'sleep 900'], { env, stdio: 'ignore' });
  execFileSync(path.join(RT, 'bin/fleet-connect'), ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT], { env, stdio: 'ignore' });
  fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
  for (const [slug, name, created] of [[HERON, 'Steady Heron', 1797000000], [OTTER, 'Amber Otter', 1797000100]]) {
    fs.mkdirSync(path.join(GH, slug), { recursive: true });
    fs.writeFileSync(path.join(GH, slug, '.ghost.json'), JSON.stringify({ slug, name, created, color: 'teal' }));
  }
  const free = net.createServer();
  await new Promise(r => free.listen(0, '127.0.0.1', r));
  const port = free.address().port;
  await new Promise(r => free.close(r));
  const base = `http://localhost:${port}`, at = `http://127.0.0.1:${port}`, host = `localhost:${port}`;
  const NAME = 'box.example.test', TAIL = `http://[::1]:${port}`, TORIGIN = `https://${NAME}`;
  fs.writeFileSync(CONFIG, JSON.stringify({ bind: '::1', port, rp_id: NAME, origins: [TORIGIN], clients: [],
    rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 } }));
  const log = fs.openSync(SLOG, 'w');
  server = spawn(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log], cwd: tmp });
  fs.closeSync(log);
  // This computer's own app: Host and Origin localhost, on the localhost listener.
  const local = (method, route, body, headers = {}) => request(at, method, route, { body, headers: { host, origin: base, ...headers } });
  // A device on the configured listener, which is never local trust.
  const tail = (dev, method, route, body, headers = {}) => request(TAIL, method, route, { body, headers: { host: NAME, origin: TORIGIN, authorization: `Bearer ${dev.token}`, ...headers } });
  const asserted = async (dev, b, purpose) => ({ 'x-fleet-assertion': JSON.stringify(await dev.fresh(b, purpose)) });
  if (!await until(async () => (await local('GET', '/healthz')).status === 200, 15000)) throw new Error('the throwaway fleet-serve never answered');
  if (!await until(async () => (await request(TAIL, 'GET', '/healthz', { headers: { host: NAME } })).status === 200, 15000)) throw new Error('the configured listener never answered');
  const join = joinCode({ url: 'https://relay.example.net', invite: 'a'.repeat(32), client: 'https://app.example.net' });

  const h = await local('GET', '/api/health');
  is('control: a plain local request is local trust, and nobody is enrolled', [200, true, []], [h.status, h.json?.local_trust, live()]);

  // ── A CONNECTED APP, ON AN EMPTY INSTALL: local trust alone, as for the four windows ─────────
  const ca0 = await local('POST', '/api/connect/authorize', consentBody());
  const ca0Row = lastAudit('connect_authorize');
  const pick0 = await local('GET', pickQuery());
  is('empty install: this computer\'s app allows a connected app on local trust alone, gets a code, audited local; the picker asks for no passkey',
     [200, null, true, 'local', 'ran', 200, false], [...issued(ca0), ca0Row.confirmed ?? null, ca0Row.result ?? null, pick0.status, 'passkey' in (pick0.json || {})]);
  const sk0 = await local('POST', '/api/ghosts/sms-token', {});
  const sk0Row = lastAudit('ghost_sms_token');
  is('empty install: this computer\'s app makes a key for texts on local trust alone, audited local', [200, null, true, 'local', 'ran'],
     [...minted(sk0), sk0Row.confirmed ?? null, sk0Row.result ?? null]);

  // ── AN EMPTY INSTALL: the first passkey is made here ───────────────────────────────────────
  const d1 = await local('POST', '/api/desk-enrol', {});
  is('empty install: this computer\'s app on local trust opens a desk window alone, marked first, audited as local',
     [200, true, 'desk', true, 'local'], [d1.status, !!codeIn(d1.json?.code), windowOf()?.id ?? null, windowOf()?.first ?? null, lastAudit('enroll_open').confirmed ?? null]);
  const p1 = await local('POST', '/api/phone-pair', {});
  const phoneWin = windowOf();
  is('empty install: Connect a phone opens alone too, in the desk window\'s place (a phone may take a desk\'s place), marked first',
     [200, true, 'phone', 'phone', true], [p1.status, !!codeIn(p1.json?.code), phoneWin?.id ?? null, phoneWin?.kind ?? null, phoneWin?.first ?? null]);
  const d2 = await local('POST', '/api/desk-enrol', {});
  is('a desk window never takes a phone\'s place: 409 phone-open, in words, and the phone\'s window, code and time are as they were',
     [409, 'phone-open', true, phoneWin], [d2.status, d2.json?.why ?? null, /a phone is being connected right now/.test(d2.json?.text || ''), windowOf()]);
  cli('enroll', 'tty-1');
  const ttyWin = windowOf();
  const d3 = await local('POST', '/api/desk-enrol', {});
  is('...nor a code the terminal opened', [409, 'phone-open', ttyWin], [d3.status, d3.json?.why ?? null, windowOf()]);
  patch({ enroll: null });

  // A first window, and a passkey that appears before it is used (a relay phone registers through
  // the relay's own window, which is not this one): register refuses the first window and closes it.
  const d4 = await local('POST', '/api/desk-enrol', {});
  patch({ clients: [...(conf().clients || []), { id: 'relay-x', created: 1, creds: [{ id: 'cred-from-elsewhere', rp_id: 'relay.example.net' }] }] });
  const pickElsewhere = await local('GET', pickQuery());
  is('a passkey set up for another address only: the picker says Allow takes a passkey, and how this computer makes its own',
     [200, 'connect-app', 'fleet-serve enroll desk'], [pickElsewhere.status, pickElsewhere.json?.passkey ?? null, pickElsewhere.json?.enrol ?? null]);
  const late = new Authenticator({ rpId: 'localhost', origin: base, host });
  const lr = await late.enroll(at, d4.json?.code);
  is('a first window is refused at register once a passkey has appeared since it opened: nothing enrolled, the window closed',
     [403, ['relay-x'], null], [lr.status, live(), windowOf()]);
  patch({ clients: (conf().clients || []).filter(x => x.id !== 'relay-x'), enroll: null });

  // ── THE OWNER'S FIRST PASSKEY, from the terminal ─────────────────────────────────────────
  const owner = new Authenticator({ rpId: 'localhost', origin: base, host });
  const or = await owner.enroll(at, codeIn(cli('enroll', 'owner-desk')));
  is('the first passkey on an empty install makes no notice', [200, ['owner-desk'], 0], [or.status, live(), (conf().notices || []).length]);

  // ── AFTER IT: local trust alone opens nothing ──────────────────────────────────────────────
  const four = [['/api/desk-enrol', {}], ['/api/phone-pair', {}], ['/api/relay/pair', {}], ['/api/relay/join', { code: join }]];
  const bare = [];
  for (const [route, body] of four) bare.push(await local('POST', route, body));
  is('a passkey exists: each of the four windows refuses local trust alone with 428 enrolled, opens nothing, and says the terminal\'s way',
     [[428, 'enrolled'], [428, 'enrolled'], [428, 'enrolled'], [428, 'enrolled'], null, true],
     [...bare.map(r => [r.status, r.json?.why ?? null]), windowOf(), /fleet-serve enroll phone/.test(bare[1].json?.cmd || '') && /fleet-serve relay join/.test(bare[3].json?.cmd || '')]);
  is('...and each refusal is audited', ['refused', 'refused', 'refused', 'refused'],
     ['enroll_open', 'relay_pair_open', 'relay_join'].flatMap(v => audit().filter(r => r.verb === v).slice(v === 'enroll_open' ? -2 : -1).map(r => r.result)));

  // ...and a connected app's code is the fifth: no code, nothing written, until a passkey is touched for it.
  const codesBefore = codes();
  const caBare = await local('POST', '/api/connect/authorize', consentBody());
  const caBareRow = lastAudit('connect_authorize');
  is('a passkey exists: a connected app\'s consent on local trust alone is 428 enrolled, issues no code, codes.json is unchanged, audited refused',
     [428, 'enrolled', false, true, 'refused'], [...issued(caBare), codes() === codesBefore, caBareRow.result ?? null]);
  is('...and its words name no terminal command (there is none that connects an app)', false, /terminal/.test(caBare.json?.text || 'terminal'));
  const caWrong = await local('POST', '/api/connect/authorize', consentBody(), await asserted(owner, at, 'phone-pair'));
  is('...touched for another purpose: 400 purpose, no code, codes.json unchanged', [400, 'purpose', false, true], [...issued(caWrong), codes() === codesBefore]);
  owner._base = at;
  const noUv = { 'x-fleet-assertion': JSON.stringify(await owner.signChallenge({ purpose: 'connect-app', tamper: { flags: 0x01 } })) };
  const caNoUv = await local('POST', '/api/connect/authorize', consentBody(), noUv);
  is('...touched for it without user verification: 428 uv, no code', [428, 'uv', false, true], [...issued(caNoUv), codes() === codesBefore]);
  const pickOwned = await local('GET', pickQuery());
  is('...and the picker, which only reads, stays open and says Allow takes a passkey this computer has', [200, 'connect-app', null],
     [pickOwned.status, pickOwned.json?.passkey ?? null, pickOwned.json?.enrol ?? null]);
  const caOk = await local('POST', '/api/connect/authorize', consentBody(), await asserted(owner, at, 'connect-app'));
  const caOkRow = lastAudit('connect_authorize');
  is('...touched for connect-app with user verification: 200 with a code, audited passkey:connect-app', [200, null, true, 'passkey:connect-app', 'ran'],
     [...issued(caOk), caOkRow.confirmed ?? null, caOkRow.result ?? null]);

  // ...and a key for texts is the sixth, the same way.
  const doors = async () => ((await local('POST', '/api/ghosts/sms', {})).json?.tokens || []).length;
  const doorsBefore = await doors();
  const skBare = await local('POST', '/api/ghosts/sms-token', {});
  const skBareRow = lastAudit('ghost_sms_token');
  is('a passkey exists: a key for texts on local trust alone is 428 enrolled, makes no key, audited refused', [428, 'enrolled', false, doorsBefore, 'refused'],
     [...minted(skBare), await doors(), skBareRow.result ?? null]);
  const skWrong = await local('POST', '/api/ghosts/sms-token', {}, await asserted(owner, at, 'connect-app'));
  const skNoUv = await local('POST', '/api/ghosts/sms-token', {}, { 'x-fleet-assertion': JSON.stringify(await owner.signChallenge({ purpose: 'sms-token', tamper: { flags: 0x01 } })) });
  is('...touched for another purpose: 400 purpose; touched for it without user verification: 428 uv; no key either way',
     [[400, 'purpose', false], [428, 'uv', false], doorsBefore], [minted(skWrong), minted(skNoUv), await doors()]);
  const skGhost = await local('POST', '/api/ghosts/sms-token', { by: { sock: 'cf-ghosts', slot: HERON } });
  is('...a ghost that names itself is refused for being a ghost (403), not asked for a passkey', [403, false], [skGhost.status, skGhost.json?.needs === 'passkey']);
  const skOk = await local('POST', '/api/ghosts/sms-token', {}, await asserted(owner, at, 'sms-token'));
  const skOkRow = lastAudit('ghost_sms_token');
  is('...touched for sms-token with user verification: a key, audited passkey:sms-token', [200, null, true, doorsBefore + 1, 'passkey:sms-token', 'ran'],
     [...minted(skOk), await doors(), skOkRow.confirmed ?? null, skOkRow.result ?? null]);

  // ...a passkey touched for another purpose is a 400 that says so, on each window.
  const wrongFor = { '/api/desk-enrol': 'phone-pair', '/api/phone-pair': 'desk-enrol', '/api/relay/pair': 'relay-join', '/api/relay/join': 'relay-pair' };
  const wrong = [];
  for (const [route, body] of four) wrong.push(await local('POST', route, body, await asserted(owner, at, wrongFor[route])));
  is('a passkey touched for another window is 400 purpose on each, and opens nothing', [...four.map(() => [400, 'purpose']), null],
     [...wrong.map(r => [r.status, r.json?.why ?? null]), windowOf()]);

  // ...and touched for this one, it opens, recorded with the route's own purpose.
  const okDesk = await local('POST', '/api/desk-enrol', {}, await asserted(owner, at, 'desk-enrol'));
  const deskRow = lastAudit('enroll_open');
  const okPhone = await local('POST', '/api/phone-pair', {}, await asserted(owner, at, 'phone-pair'));
  const phoneRow = lastAudit('enroll_open');
  const phoneCode = okPhone.json?.code;
  const okPair = await local('POST', '/api/relay/pair', {}, await asserted(owner, at, 'relay-pair'));
  const okJoin = await local('POST', '/api/relay/join', { code: 'not-a-join-code' }, await asserted(owner, at, 'relay-join'));
  is('touched for this window, each passes the gate: a desk and a phone window open (not first), audited passkey:<route\'s purpose>; the relay ones go on to their own checks',
     [200, 'passkey:desk-enrol', 200, 'passkey:phone-pair', false, 409, 'bad'],
     [okDesk.status, deskRow.confirmed ?? null, okPhone.status, phoneRow.confirmed ?? null, windowOf()?.first ?? null, okPair.status, okJoin.json?.why ?? null]);

  // ── NOTICES ───────────────────────────────────────────────────────────────────────────────
  const phone = new Authenticator({ rpId: NAME, origin: TORIGIN, host: NAME });
  const pr = await phone.enroll(TAIL, phoneCode);
  // A phone's consent, through its passkey sign-in (a session, never local trust): as it was.
  const caPhone = await tail(phone, 'POST', '/api/connect/authorize', consentBody());
  const caPhoneRow = lastAudit('connect_authorize');
  is('a phone\'s consent with its session, and no X-Fleet-Assertion: still 200 with a code, audited passkey, as before', [200, null, true, 'passkey'],
     [...issued(caPhone), caPhoneRow.confirmed ?? null]);
  const skPhone = await tail(phone, 'POST', '/api/ghosts/sms-token', {});
  is('...and a phone\'s key for texts with its session, and no X-Fleet-Assertion: still made, as before', [200, null, true], minted(skPhone));
  const n1 = (conf().notices || []).map(n => [n.client, n.kind, n.how]);
  is('a phone added from Connect a phone, with a passkey already here: one notice, about the phone, how it was added',
     [200, [['phone', 'phone', 'pair']]], [pr.status, n1]);
  const mineSeen = await tail(phone, 'GET', '/api/notices');
  const deskSeen = await local('GET', '/api/notices');
  is('the new device is never shown its own notice; this computer\'s app is', [200, [], 200, ['phone']],
     [mineSeen.status, (mineSeen.json?.notices || []).map(n => n.name), deskSeen.status, (deskSeen.json?.notices || []).map(n => n.name)]);
  const nid = (conf().notices || [])[0]?.id;
  // A device answers with its own session, which only its passkey minted; this computer's app, with
  // no session of its own, answers with a passkey touched for it.
  const self = await tail(phone, 'POST', '/api/notices/answer', { id: nid, answer: 'mine' });
  const bareAns = await local('POST', '/api/notices/answer', { id: nid, answer: 'mine' });
  const wrongAns = await local('POST', '/api/notices/answer', { id: nid, answer: 'mine' }, await asserted(owner, at, 'phone-pair'));
  const badAns = await local('POST', '/api/notices/answer', { id: nid, answer: 'maybe' }, await asserted(owner, at, 'enrolment notice'));
  is('the new device cannot answer its own (403 self); local trust alone cannot answer (428); another purpose is 400; a bad answer is 400; the notice stays',
     [403, 'self', 428, 'notice', 400, 'purpose', 400, 1], [self.status, self.json?.why ?? null, bareAns.status, bareAns.json?.why ?? null,
      wrongAns.status, wrongAns.json?.why ?? null, badAns.status, (conf().notices || []).length]);
  const mine = await local('POST', '/api/notices/answer', { id: nid, answer: 'mine' }, await asserted(owner, at, 'enrolment notice'));
  const mineRow = lastAudit('enroll_notice');
  const again = await local('POST', '/api/notices/answer', { id: nid, answer: 'mine' }, await asserted(owner, at, 'enrolment notice'));
  is('"That was me" from this computer, with its passkey touched for it: the notice goes for every device, the phone stays, audited with the route\'s purpose; asked again it is gone (404)',
     [200, 0, ['owner-desk', 'phone'], 'passkey:enrolment notice', 404, 'gone'],
     [mine.status, (conf().notices || []).length, live(), mineRow.confirmed ?? null, again.status, again.json?.why ?? null]);

  const laptop = new Authenticator({ rpId: NAME, origin: TORIGIN, host: NAME });
  const lp = await laptop.enroll(TAIL, codeIn(cli('enroll', 'laptop')));
  const n2 = (conf().notices || []).map(n => [n.client, n.kind, n.how]);
  const phoneSees = await tail(phone, 'GET', '/api/notices');
  const laptopSees = await tail(laptop, 'GET', '/api/notices');
  is('one added at the terminal is told too: the phone is shown it, the laptop is not shown its own', [200, [['laptop', 'device', 'terminal']], ['laptop'], []],
     [lp.status, n2, (phoneSees.json?.notices || []).map(n => n.name), (laptopSees.json?.notices || []).map(n => n.name)]);
  const removed = await tail(phone, 'POST', '/api/notices/answer', { id: (conf().notices || [])[0]?.id, answer: 'remove' });
  const dead = await tail(laptop, 'GET', '/api/notices');
  is('"Remove it" from the phone revokes the laptop the way the terminal does: its notice gone, its session dead',
     [200, ['owner-desk', 'phone'], 0, 401], [removed.status, live(), (conf().notices || []).length, dead.status]);

  // ── EVERY ROUTE THAT TAKES A PASSKEY NAMES ITS PURPOSE ─────────────────────────────────────
  const ghostWrong = await local('POST', '/api/ghosts/browser', { slug: HERON, on: true }, await asserted(owner, at, 'anything'));
  const verbWrong = await tail(phone, 'POST', '/api/verb', { tool: 'fleet_stop', args: { project: 'ghosts', session: 'nobody' } }, await asserted(phone, TAIL, 'anything'));
  const signinWrong = await tail(phone, 'POST', '/api/connect/apps/approve-signin', { id: 'app-1', on: true }, await asserted(phone, TAIL, 'anything'));
  is('an assertion touched for something else is 400 purpose on an owner\'s switch, a destructive verb and a connected app\'s sign-in, and the switch stays off',
     [[400, 'purpose'], [400, 'purpose'], [400, 'purpose'], null],
     [[ghostWrong.status, ghostWrong.json?.why ?? null], [verbWrong.status, verbWrong.json?.why ?? null], [signinWrong.status, signinWrong.json?.why ?? null],
      json(path.join(GH, '.ghostfleet-browser.json'))?.[HERON] ?? null]);
  const ghostRight = await local('POST', '/api/ghosts/browser', { slug: HERON, on: true }, await asserted(owner, at, 'browser ghost'));
  is('...touched for it, the switch turns on, recorded with the route\'s purpose', [200, true, 'passkey:browser ghost'],
     [ghostRight.status, !!json(path.join(GH, '.ghostfleet-browser.json'))?.[HERON], lastAudit('ghost_browser').confirmed ?? null]);

  // ── THE TERMINAL'S VERBS, FROM A GHOST'S SESSION ─────────────────────────────────────────────
  patch({ enroll: null });
  const VERBS = [['enroll', 'phone-9'], ['pair', '--agents', 'on', 'vm'], ['relay', 'join', join], ['relay', 'pair']];
  const ghostly = [];
  for (const v of VERBS) for (const how of [{ cwd: path.join(GH, OTTER) }, { slot: HERON }]) ghostly.push(run(v, how));
  is('a ghost\'s session (its folder, or its slot) is refused enroll, pair, relay join and relay pair, and nothing opens',
     [VERBS.flatMap(() => [[1, true], [1, true]]), null], [ghostly.map(r => [r.status, /a ghost does not/.test(r.err)]), windowOf()]);
  const person = run(['enroll', 'phone-9']);
  is('the same command at a person\'s own terminal (a throwaway HOME, no ghost) still opens a window', [0, true, 'phone-9'],
     [person.status, !!codeIn(person.out), windowOf()?.id ?? null]);
  patch({ enroll: null });
} catch (e) {
  is('the passkey gate check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  if (server) { server.kill('SIGTERM'); await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); }); }
  try { execFileSync('tmux', ['-L', AGENT.sock, 'kill-server'], { env, stdio: 'ignore' }); } catch {}
}

// ── THE GUARD ─────────────────────────────────────────────────────────────────────────────────
{
  const gh = path.join(tmp, 'g'), dir = path.join(gh, HERON);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.ghost.json'), JSON.stringify({ slug: HERON, name: 'Steady Heron', created: 1797000000 }));
  const OFF = G.guardOf({});
  const ctx = G.contextOf({ dir, home: gh, cwd: dir, ports: ['8787'] });
  const asTool = (c) => (typeof c === 'string' ? ['Bash', { command: c }] : [c[0], c[1]]);
  const why = (d) => (d.verdict === 'hold' ? `hold ${[...new Set((d.acts || []).flatMap(a => a.reasons || []))].sort().join(',')}` : d.verdict);
  const judge = (c, computer, g = OFF, cx = ctx) => why(G.decide(...asTool(c), g, cx, { computer }));
  const NAMED = ['fleet-serve enroll phone', '~/.local/bin/fleet-serve enroll phone', 'fleet-serve ENROLL phone',
    'env -u CLAUDE_FLEET_SLOT fleet-serve enroll x', 'sh -c "fleet-serve pair --agents on vm"', 'echo enroll | xargs fleet-serve', 'fleet-serve enroll --add phone',
    'V=enroll; fleet-serve $V phone', 'fleet-serve enr* phone', 'fleet-serve relay join abc', 'fleet-serve RELAY Pair', 'fleet-serve relay $W'];
  is('the guard refuses fleet-serve enroll, pair, relay join and relay pair by name: a path, env, sh -c, xargs, an option after the verb, a verb in any case, built or globbed; Use this computer off and on',
     [NAMED.map(() => 'deny'), NAMED.map(() => 'deny')], [NAMED.map(c => judge(c, false)), NAMED.map(c => judge(c, true))]);
  // THE COMMAND'S NAME in another case follows the volume, as every name the guard compares does
  // (lib/ghost-guard.mjs, CASE: measured, never assumed from the platform). Where the volume folds,
  // `FLEET-SERVE` runs fleet-serve and is refused like it. Where it does not (ext4, a Linux runner),
  // `FLEET-SERVE` is another program, not this one, so it is judged as any call the guard cannot
  // read: held while Use this computer is off, run while it is on. Both are asked of the guard here
  // with the volume's answer set each way, so either platform proves both; then once more as this
  // run's own volume measures, which is the row that differed between a Mac and Linux.
  const CASED = ['FLEET-SERVE Enroll phone', 'Fleet-Serve ENROLL phone'];
  const asVolume = (folds) => CASED.map(c => [judge(c, false, OFF, { ...ctx, fold: folds }), judge(c, true, OFF, { ...ctx, fold: folds })]);
  const FOLDED = CASED.map(() => ['deny', 'deny']), UNFOLDED = CASED.map(() => ['hold unknown', 'allow']);
  is('...its name in another case is fleet-serve where the volume folds it, refused off and on; where the volume does not fold it, another program, held off and run on',
     [FOLDED, UNFOLDED], [asVolume(true), asVolume(false)]);
  is('...and on the volume this run is on, as the guard measures it', ctx.fold ? FOLDED : UNFOLDED,
     CASED.map(c => [judge(c, false), judge(c, true)]));
  const OTHER = ['fleet-serve status', 'fleet-serve relay status', 'fleet-serve clients'];
  is('...and no other fleet-serve verb: those are judged as a call it cannot read (held off, run on)', [OTHER.map(() => 'hold unknown'), OTHER.map(() => 'allow')],
     [OTHER.map(c => judge(c, false)), OTHER.map(c => judge(c, true))]);
  const PASS = ['node ~/.local/libexec/ghostfleet/bin/fleet-serve.mjs enroll x', 'fleet-serve --port 1 enroll x', 'X=fleet-serve; $X enroll x'];
  is('the residual, as docs/ghosts/browser.md says it: the runtime\'s own file, an option before the verb and a variable naming the command are not the name (held off, run on)',
     [PASS.map(() => 'hold unknown'), PASS.map(() => 'allow')], [PASS.map(c => judge(c, false)), PASS.map(c => judge(c, true))]);
  const ROUTES = ['curl -s -X POST http://127.0.0.1:8790/api/desk-enrol', 'curl http://localhost:8790/API/Phone-Pair', 'wget -qO- http://[::1]:8790/api/relay/pair',
    "node -e \"fetch('http://127.0.0.1:8790/api/relay/join')\"", 'curl -X POST http://localhost:8790/api/auth/register -d @r.json', ['WebFetch', { url: 'http://localhost:8790/api/desk-enrol', prompt: 'x' }]];
  const onceHeld = (c) => {
    const d = G.decide(...asTool(c), OFF, ctx, { computer: false });
    const a = (d.acts || []).find(x => (x.reasons || []).includes('enrol'));
    return d.verdict === 'hold' && !!a && G.onceOnly(G.actOf(a)) && G.allowsFor(a, d.fp).length === 0 ? 'once' : why(d);
  };
  is('a command or fetch that names a route that makes a device is held once-only (no Always) while Use this computer is off', ROUTES.map(() => 'once'), ROUTES.map(onceHeld));
  const kept = (c) => ({ ...OFF, allows: [{ id: 'a0a0a0a0', at: 1, kind: 'call', fp: G.fingerprint(...asTool(c)), label: 'kept by hand' }] });
  is('...an Always written by hand for its exact call does not let it through', ROUTES.map(() => true), ROUTES.map(c => /^hold .*enrol/.test(judge(c, false, kept(c)))));
  is('...with Use this computer on it runs (the account; the server\'s gate is what stands)', ROUTES.map(() => 'allow'), ROUTES.map(c => judge(c, true)));
  is('...and a route that makes nothing is not held for it', false, (G.decide('Bash', { command: 'curl -s http://127.0.0.1:8790/api/health' }, OFF, ctx, { computer: false }).acts || [])
    .some(a => (a.reasons || []).includes('enrol')));
  is('enrol is a once-only reason, as the server and the card read it', true, (G.ONCE_ONLY || []).includes('enrol'));
  // The card's own list (web/ui/ghosts.jsx), which offers Allow once and Don't for these; the card
  // in a browser and the server's 409 for an Always are rows of test/helpers/ghosts-check.mjs.
  const card = fs.readFileSync(path.join(SRC, 'web/ui/ghosts.jsx'), 'utf8');
  is('the card\'s once-only reasons include enrol, and it has words for the act', [true, true],
     [/const ONCE_ONLY = new Set\(\[[^\]]*'enrol'/.test(card), /a\.enrol\) return t\('ghosts\.hold\.enrol'\)/.test(card)]);
}

if (!process.env.KEEP_PASSKEY_GATE_CHECK) { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(TT, { recursive: true, force: true }); }
else console.error(`kept ${tmp}`);
console.log(rows.join('\n'));
