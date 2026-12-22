// A GHOST'S SIGN-INS, end to end on a throwaway machine (lib/ghost-signins.mjs, lib/secret-sources/,
// docs/ghosts/browser.md §4 and §6): a real fleet-serve on a HOME of its own, two ghosts written as
// files, and stand-ins for `op` and `bw` that check their own argv and environment and say what
// they saw. Nothing here reaches a real store, Keychain, password manager or mailbox.
//
// What each row proves, both ways where it can be: a value reaches the ghost's own browser and
// nobody else (the server sets it through a stand-in for the browser's control socket, which keeps
// what it was sent: test/helpers/stub-control.mjs), and no answer of any endpoint carries one; a
// command runs only if the owner configured it, and a stand-in that writes a marker file is the
// proof that one never ran (and a row where it DID run proves the marker is read); and no value is
// in the audit, the server's log, or any file but the encrypted store.
//
//   node ghost-signins-check.mjs <short dir>   the suite's own: the control socket's path is the
//                                              home plus 63 bytes, and a Mac holds 103
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import { serveUp } from './serve-up.mjs';
import * as P from '../../lib/peers.mjs';
import * as G from '../../lib/ghost-guard.mjs';
import * as OTP from '../../lib/otp.mjs';
import * as ST from '../../lib/ghost-state.mjs';
import { VERBS as GHOST_VERBS, boundAt } from '../../lib/ghosts.mjs';
import { makeCa, startImap, message } from './imap-stub.mjs';
import { stubControl } from './stub-control.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-signins-')));
reapTmux(tmp);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const skip = (n, why) => rows.push(['#SKIP', n, why].join('\x1f'));
const pause = (ms) => new Promise(r => setTimeout(r, ms));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// The home sits right in the folder the suite gave (<that folder>/h), spelled as given: the browser's
// control socket is under it (lib/ghost-state.mjs), and a socket's path has a length limit.
const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : null;
const HOME = under ? path.join(under, 'h') : path.join(tmp, 'home'), CFG = path.join(HOME, '.config/ghostfleet'), GH = path.join(tmp, 'ghosts');
// The ghosts run as ~/.claude here (the `work` profile's folder), so their store is ~/.claude/fleet:
// it keeps keys by default like every profile's, and the owner turns them off and on again from a
// terminal, which the first rows check.
const FLEET = path.join(HOME, '.claude/fleet');
const BIN = path.join(tmp, 'bin'), EVIL = path.join(tmp, 'evil'), LOOSE = path.join(tmp, 'loose');
const LOG = path.join(tmp, 'standin.log'), MARK = path.join(tmp, 'evil-ran'), MARK2 = path.join(tmp, 'run-ran');
const AUDIT = path.join(tmp, 'audit.jsonl'), SLOG = path.join(tmp, 'server.log'), CONFIG = path.join(tmp, 'serve.json');
const HERON = 'steady-heron', OTTER = 'amber-otter', HERON_AT = 1797000000, OTTER_AT = 1797000100;
const heronDir = path.join(GH, HERON), otterDir = path.join(GH, OTTER);

// Every value the owner types or a source hands out, each one unique to this run.
const R = crypto.randomBytes(6).toString('hex');
const SEED_KEY = crypto.randomBytes(20);
const V = {
  pw: `pw-ghostfleet-${R}`, otterPw: `pw-otter-${R}`, imap: `imap-pass-${R}`,
  seed: `otpauth://totp/Portal:heron%40example.com?secret=${OTP.base32Encode(SEED_KEY).replace(/=+$/, '')}&issuer=Portal&algorithm=SHA256&digits=8&period=60`,
  opToken: `ops_${R}token`, opPw: `pw-onepassword-${R}`,
  bwClientid: `user.${R}`, bwClientsecret: `bwsecret-${R}`, bwPassword: `bwmaster-${R}`, bwSession: `c2Vzc2lvbi${R}AAAA`,
  bwPw: `pw-bitwarden-${R}`, bwUser: `bwuser-${R}@example.com`, bwCode: '93027481',
  stderr: `STDERR-${R}`, canary: `canary-${R}`,
};
// The one-time codes a mailbox and a phone hand over, different from each other. Eight digits, not
// six: the sweep below looks for each one in files full of 13-digit timestamps, where a six-digit
// run turns up by chance often enough to fail a run now and then.
const eights = new Set();
while (eights.size < 6) eights.add(String(10000000 + crypto.randomInt(90000000)));
[V.emailCode, V.oldEmail, V.otherEmail, V.smsCode, V.smsCode2, V.smsCode3] = [...eights];
V.smsText = `Your verification code is ${V.smsCode}. Ref ${R}`;
V.smsText2 = `Your verification code is ${V.smsCode2}. Ref ${R}`;
V.smsText3 = `Your verification code is ${V.smsCode3}. Ref ${R}`;
const OP_REF = 'op://Private/billing-svc/password';
const BW_ITEM = '5f2c8d1e-0b7a-4c3e-9a61-2d4f8e7b1c09';

const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete env[k];
delete env.CLAUDE_CONFIG_DIR; delete env.GHOSTFLEET_SECRET_KEYCHAIN;
Object.assign(env, { HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: AUDIT,
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
  // In the server's environment and in no command's: a stand-in that sees it was handed the
  // server's whole environment, not the few names its step needs.
  GF_CANARY_SECRET: V.canary });

// THE STAND-INS. A node script with node's absolute path as its shebang, so the environment it sees
// is exactly the one it was given (a shell in between would add its own). It refuses anything but
// the argv and environment the real tool's step would get, notes what it saw (names, never values)
// and prints what the real tool would. Its stderr always carries a marker and, when it refuses,
// its whole environment: the server must never echo either.
const STANDIN = `#!${process.execPath}
const fs = require('fs'), path = require('path');
const W = ${JSON.stringify({ LOG, opToken: V.opToken, op: { [OP_REF]: V.opPw }, bw: { clientid: V.bwClientid, clientsecret: V.bwClientsecret, password: V.bwPassword, session: V.bwSession,
  items: { [BW_ITEM]: { password: V.bwPw, username: V.bwUser, totp: V.bwCode } } }, bwDir: path.join(FLEET, 'bitwarden'), stderr: V.stderr })};
// macOS adds __CF_USER_TEXT_ENCODING to every process it starts, whatever environment it was
// given (measured: a child given exactly { A } sees A and it), so it is the OS's and not counted.
const tool = path.basename(process.argv[1]), argv = process.argv.slice(2), env = process.env;
const keys = Object.keys(env).filter(k => k !== '__CF_USER_TEXT_ENCODING').sort();
process.stderr.write('stand-in ' + W.stderr + '\\n');
const note = (more) => fs.appendFileSync(W.LOG, JSON.stringify({ tool, argv, keys, ...more }) + '\\n');
const bad = (why) => { note({ bad: why }); process.stderr.write(JSON.stringify(env) + '\\n'); process.exit(3); };
if (env.GF_CANARY_SECRET) bad('the server environment leaked in');
if (tool === 'op') {
  if (argv.length !== 2 || argv[0] !== 'read') bad('argv');
  if (env.OP_SERVICE_ACCOUNT_TOKEN !== W.opToken) bad('token');
  if (!W.op[argv[1]]) bad('no such item');
  note({}); process.stdout.write(W.op[argv[1]] + '\\n'); process.exit(0);
}
if (tool === 'bw') {
  // The folder by its real path: the home here may be spelled through a link (/tmp on a Mac), and
  // the server names it as it resolved it.
  const realp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(String(p)); } };
  if (!env.BITWARDENCLI_APPDATA_DIR || realp(env.BITWARDENCLI_APPDATA_DIR) !== realp(W.bwDir) || env.BW_NOINTERACTION !== 'true') bad('app data');
  const sf = path.join(env.BITWARDENCLI_APPDATA_DIR, 'standin-state.json');
  let st = { status: 'unauthenticated' }; try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch {}
  const save = () => fs.writeFileSync(sf, JSON.stringify(st));
  const [verb, ...rest] = argv;
  if (verb === 'status') { note({}); process.stdout.write(JSON.stringify({ status: st.status, serverUrl: st.server || null })); process.exit(0); }
  if (verb === 'config') { if (rest[0] !== 'server' || rest.length !== 2 || st.status !== 'unauthenticated') bad('config'); st.server = rest[1]; save(); note({}); process.exit(0); }
  if (verb === 'login') {
    if (rest.join(' ') !== '--apikey' || env.BW_CLIENTID !== W.bw.clientid || env.BW_CLIENTSECRET !== W.bw.clientsecret || env.BW_PASSWORD || env.BW_SESSION) bad('login');
    st.status = 'locked'; save(); note({}); process.exit(0);
  }
  if (verb === 'unlock') {
    if (rest.join(' ') !== '--passwordenv BW_PASSWORD --raw' || env.BW_PASSWORD !== W.bw.password || env.BW_CLIENTSECRET || st.status === 'unauthenticated') bad('unlock');
    st.status = 'unlocked'; save(); note({}); process.stdout.write(W.bw.session); process.exit(0);
  }
  if (verb === 'get') {
    if (env.BW_SESSION !== W.bw.session || env.BW_PASSWORD || env.BW_CLIENTSECRET || rest.length !== 2) bad('get');
    const v = (W.bw.items[rest[1]] || {})[rest[0]]; if (!v) { note({ missing: true }); process.exit(1); }
    note({}); process.stdout.write(v); process.exit(0);
  }
  if (verb === 'sync' || verb === 'lock') { if (env.BW_SESSION !== W.bw.session) bad(verb); if (verb === 'lock') { st.status = 'locked'; save(); } note({}); process.exit(0); }
  bad('verb');
}
bad('tool');
`;
const standinLog = () => read(LOG).split('\n').filter(Boolean).map(l => JSON.parse(l));

let server = null, imapStub = null, smsToken = '', ctl = null;
try {
  // ── the throwaway machine ────────────────────────────────────────────────────────────────
  for (const d of [CFG, FLEET, BIN, EVIL, LOOSE, path.join(tmp, 'elsewhere')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(CFG, 'projects'), `ghosts\t${GH}\twork\n`);
  fs.writeFileSync(path.join(CFG, 'local-trust'), 'on\n');
  fs.mkdirSync(GH, { recursive: true });
  fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
  for (const [slug, name, created] of [[HERON, 'Steady Heron', HERON_AT], [OTTER, 'Amber Otter', OTTER_AT]]) {
    fs.mkdirSync(path.join(GH, slug), { recursive: true });
    fs.writeFileSync(path.join(GH, slug, '.ghost.json'), JSON.stringify({ slug, name, created, color: 'teal' }));
  }
  // Use a browser: on for the heron, off (absent) for the otter, as the owner's route writes it.
  fs.writeFileSync(path.join(GH, '.ghostfleet-browser.json'), JSON.stringify({ [HERON]: { created: HERON_AT, at: 1, by: 'local' } }));
  for (const t of ['op', 'bw']) fs.writeFileSync(path.join(BIN, t), STANDIN, { mode: 0o755 });
  // The program a ghost would like to have run: it leaves a marker, and prints a "value".
  const evil = `#!/bin/sh\necho ran >> '${MARK}'\necho evil-value\n`;
  fs.writeFileSync(path.join(EVIL, 'op'), evil, { mode: 0o755 });
  fs.writeFileSync(path.join(heronDir, 'op'), evil, { mode: 0o755 });
  fs.writeFileSync(path.join(LOOSE, 'op'), evil, { mode: 0o755 });
  fs.chmodSync(path.join(LOOSE, 'op'), 0o777);

  // THE MAILBOX: an IMAP stub on this machine with a certificate from a CA made here, which the
  // server is told to trust (GHOSTFLEET_IMAP_CA adds a root; nothing turns checking off). Messages
  // never point at the owner's Messages either.
  const imapCa = makeCa(path.join(tmp, 'imap-ca'));
  imapStub = await startImap({ key: imapCa.key, cert: imapCa.cert, user: 'heron@example.com', password: V.imap });
  Object.assign(env, { GHOSTFLEET_IMAP_CA: imapCa.ca, GHOSTFLEET_MESSAGES_DB: path.join(tmp, 'no-messages.db') });
  // The port is the server's own once it answers (test/helpers/serve-up.mjs says why it is not
  // simply picked and handed over).
  const callAt = (p, method, route, body) => request(`http://127.0.0.1:${p}`, method, route, { body, headers: { host: `localhost:${p}`, origin: `http://localhost:${p}` } });
  const started = await serveUp({
    log: SLOG,
    configure: (p) => fs.writeFileSync(CONFIG, JSON.stringify({ bind: '127.0.0.1', port: p, rp_id: 'localhost', origins: [`http://localhost:${p}`], rate: { window: 60, read: 4000, write: 4000, auth: 100 } })),
    start: (p, out) => (server = spawn(process.execPath, [path.join(root, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', out, out], cwd: tmp })),
    up: async (p) => (await callAt(p, 'GET', '/healthz')).status === 200,
  });
  const port = started.port, base = `http://localhost:${port}`;
  const api = (method, route, body) => callAt(port, method, route, body);
  const post = (verb, body) => api('POST', `/api/ghosts/${verb}`, body);
  const by = (slot) => ({ sock: 'cf-ghosts', slot });
  const cli = (args, more = {}, cwd = tmp) => spawnSync(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), ...args],
    { env: { ...env, ...more }, cwd, encoding: 'utf8', timeout: 15000 });
  const usable = () => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import(${JSON.stringify(pathToFileURL(path.join(root, 'lib/secrets.mjs')).href)}).then(S => { try { S.usableDir(process.env.CHECK_DIR); console.log('allowed'); } catch (e) { console.log('refused: ' + e.message); } })`],
    { env: { ...env, CHECK_DIR: FLEET }, encoding: 'utf8' }).stdout.trim();
  const PROFILES = path.join(CFG, 'secret-profiles.json');

  // ── keys, per profile: on by default, off and on again from the owner's terminal ──────────
  // The words are written out, not imported: a row that took them from lib/secrets.mjs would pass on
  // any words at all.
  const KEYS_OFF = 'keys are turned off for this profile on this computer; the owner can turn them on from their own terminal: fleet-secret keys on';
  const KEYS_OFF_ES = 'las claves están desactivadas para este perfil en esta computadora; el dueño de esta computadora puede activarlas desde su propia terminal: fleet-secret keys on';
  const CLAUDE = fs.realpathSync(path.join(HOME, '.claude'));
  const said = [];
  const keys = (args, more, cwd) => { const r = cli(['keys', ...args], more, cwd); said.push(r.stdout, r.stderr); return r; };
  is('keys: on by default for ~/.claude, with no keys setting (usableDir on HOME/.claude/fleet)', ['allowed', false], [usable(), fs.existsSync(PROFILES)]);
  const turnedOff = keys(['off']);
  is('keys off (the ghosts\' profile, ~/.claude here): { on: false } for its canonical path, and the answer names it',
     [0, `keys are off for ${CLAUDE} since`, { on: false, by: 'terminal' }],
     [turnedOff.status, turnedOff.stdout.split('\n')[0].replace(/ since .*/, ' since'), (({ on, by }) => ({ on, by }))(JSON.parse(read(PROFILES) || '{}')[CLAUDE] || {})]);
  const early = await post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: 'https://portal.example.com', password: { source: 'ghostfleet', item: 'PORTAL_PW' } }, values: { password: V.pw } });
  said.push(early.text);
  is('keys off: a sign-in\'s value is refused (409) in exactly the new words, English and Spanish, and no store is made',
     [409, KEYS_OFF, KEYS_OFF_ES, false], [early.status, early.json?.text, early.json?.text_es, fs.existsSync(path.join(FLEET, 'secrets.enc'))]);
  const keysFromGhost = [keys(['on'], { CLAUDE_FLEET_SLOT: HERON }), keys(['on'], {}, heronDir),
    cli(['work-profile', 'on'], { CLAUDE_FLEET_SLOT: HERON }), cli(['work-profile', 'on'], {}, heronDir)];
  is('keys on from a ghost\'s session is refused (its slot, its folder, by either name), and keys stay off',
     [[2, 2, 2, 2], false, `refused: ${KEYS_OFF}`], [keysFromGhost.map(r => r.status), JSON.parse(read(PROFILES) || '{}')[CLAUDE]?.on, usable()]);
  // The guard refuses the verb itself, however it is spelled, with Use this computer off AND on:
  // the command's own check can be cleared by the ghost (cd, unset, env -u), the guard's cannot.
  // Each spelling is asked by both names of the verb.
  const gctx = G.contextOf({ dir: heronDir, home: GH });
  const off = { switches: { message: false, data: false, money: false, host: false } };
  const SPELLINGS = ['fleet-secret keys on', 'cd / && fleet-secret keys on', 'unset CLAUDE_FLEET_SLOT; fleet-secret keys on',
    'env -u CLAUDE_FLEET_SLOT fleet-secret keys on', 'env -i fleet-secret keys on', 'env -C / fleet-secret keys on',
    'env -S "fleet-secret keys" on', 'sh -c "fleet-secret keys on"', 'V=keys; fleet-secret $V on',
    'echo keys on | xargs fleet-secret', `${path.join(root, 'bin/fleet-secret')} keys on`,
    '~/.local/bin/fleet-secret keys on', 'env -u CLAUDE_FLEET_SLOT ./fleet-secret keys on'].flatMap(c => [c, c.replace(/keys/, 'work-profile')]);
  const verdicts = SPELLINGS.flatMap(c => [G.decide('Bash', { command: c }, off, gctx).verdict, G.decide('Bash', { command: c }, off, gctx, { computer: true }).verdict]);
  is('guard: `fleet-secret keys` and `work-profile` are refused in every spelling, with Use this computer off and on',
     SPELLINGS.flatMap(() => ['deny', 'deny']), verdicts);
  // A refusal is the only thing a fleet command's NAME earns outside the trusted folders: the same
  // name elsewhere asking for anything else is a program this cannot vouch for, as before.
  is('guard: by another path, fleet-ghost screen is refused too, and any other verb is still unknown',
     [['deny', 'deny'], ['hold', 'allow'], ['hold', 'allow']],
     ['~/.local/bin/fleet-ghost screen steady-heron on', `${path.join(tmp, 'elsewhere')}/fleet-secret list`, './fleet-ghost list']
       .map(c => [G.decide('Bash', { command: c }, off, gctx).verdict, G.decide('Bash', { command: c }, off, gctx, { computer: true }).verdict]));
  is('guard: the rest of fleet-secret still runs (list, request, run)', ['allow', 'allow', 'allow'],
     ['fleet-secret list', 'fleet-secret request PORTAL_KEY "for the portal"', 'fleet-secret run PORTAL_KEY -- ls'].map(c => G.decide('Bash', { command: c }, off, gctx).verdict));
  is('guard: the sign-ins file is protected like the screen\'s', ['deny', 'deny'],
     [G.decide('Write', { file_path: path.join(GH, G.SIGNINS_FILE), content: '{}' }, {}, gctx).verdict,
      G.decide('Bash', { command: `echo '{}' > ${path.join(GH, G.SIGNINS_FILE)}` }, off, gctx, { computer: true }).verdict]);
  const turnedOn = keys(['on']);
  is('keys on: the owner turns them on again, is told the threat model, and the store opens',
     [0, true, true, true, 'allowed'], [turnedOn.status, /0600 file beside the store/.test(turnedOn.stdout), /any program this user runs can read/.test(turnedOn.stdout),
       turnedOn.stdout.includes('fleet-secret keys off'), usable()]);
  is('keys status reads it back, naming ~/.claude by its path', true, keys(['status']).stdout.startsWith(`keys are on for ${CLAUDE} since `));

  // ── sources: the owner's commands, and only theirs ───────────────────────────────────────
  const CONF = path.join(FLEET, 'secret-sources.json');
  const ghostSave = await post('source-save', { id: '1password', command: path.join(BIN, 'op'), values: { token: V.opToken }, by: by(HERON) });
  is('source-save from a ghost is refused, and no source is configured', [403, false], [ghostSave.status, fs.existsSync(CONF)]);
  const named = await Promise.all([path.join(heronDir, 'op'), path.join(LOOSE, 'op'), 'op', `${BIN}/../evil/op`].map(c => post('source-save', { id: '1password', command: c })));
  is('source-save refuses a command in the ghosts\' folder, one others can change, a bare name, a path with ..',
     [400, 400, 400, 400], named.map(r => r.status));
  const opSaved = await post('source-save', { id: '1password', command: path.join(BIN, 'op'), values: { token: V.opToken } });
  const bwSaved = await post('source-save', { id: 'bitwarden', command: path.join(BIN, 'bw'), server: 'https://vault.example.com',
    values: { clientid: V.bwClientid, clientsecret: V.bwClientsecret, password: V.bwPassword } });
  is('source-save: 1Password and Bitwarden are ready once the owner names the command and saves its secrets',
     [200, true, 200, true], [opSaved.status, opSaved.json?.source?.ready, bwSaved.status, bwSaved.json?.source?.ready]);
  const srcView = await post('sources', {});
  const byId = Object.fromEntries((srcView.json?.sources || []).map(s => [s.id, s]));
  is('sources: names and yes-or-no, the command the owner set, never a value',
     [true, path.join(BIN, 'op'), { name: 'SOURCE_1PASSWORD_TOKEN', set: true }, 'https://vault.example.com', false],
     [byId.ghostfleet?.ready, byId['1password']?.command, byId['1password']?.secrets?.token, byId.bitwarden?.server,
      [V.opToken, V.bwClientsecret, V.bwPassword, V.bwClientid].some(v => srcView.text.includes(v))]);

  // ── sign-ins: a record names a source and an item, never a command ────────────────────────
  const carry = await Promise.all([
    post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: 'https://portal.example.com', password: { source: '1password', item: OP_REF, command: path.join(EVIL, 'op') } } }),
    post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: 'https://portal.example.com', command: path.join(EVIL, 'op'), password: { source: '1password', item: OP_REF } } }),
    post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: 'https://portal.example.com', password: { source: path.join(EVIL, 'op'), item: OP_REF } } }),
    post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: 'https://portal.example.com', password: { source: '1password', item: `--account=${path.join(EVIL, 'op')}` } } }),
  ]);
  is('signin-save refuses a record that carries a command (in a ref, beside it, as the source, as an item)',
     [400, 400, 400, 400, false], [...carry.map(r => r.status), fs.existsSync(MARK)]);
  is('signin-save refuses an origin with a path, a query, or a user in it', [400, 400, 400],
     (await Promise.all(['https://portal.example.com/login', 'https://portal.example.com/?next=1', 'https://heron@portal.example.com']
       .map(o => post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: o, password: { source: '1password', item: OP_REF } } })))).map(r => r.status));
  // The store exists by now (the sources' own tokens), so what is asked is that no sign-in name
  // was added to it: the password typed beside the bad seed is not saved either.
  const namesBefore = cli(['list'], { CLAUDE_FLEET_DIR: FLEET }).stdout;
  is('signin-save refuses a seed that is not one, and saves nothing (not even the password beside it)', [400, false, true],
     [(await post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: 'https://portal.example.com', otp: { method: 'totp' } }, values: { password: V.pw, seed: 'not-a-seed' } })).status,
      cli(['list'], { CLAUDE_FLEET_DIR: FLEET }).stdout.includes('SIGNIN_'), namesBefore === cli(['list'], { CLAUDE_FLEET_DIR: FLEET }).stdout]);
  // A code's sender is compared whole (lib/otp-code.mjs), so one that could only have matched as a
  // part is refused where the owner can fix it, not met later as a wait that ran out.
  const mailFrom = (from) => post('signin-save', { slug: HERON, signin: { label: 'Mail portal', origin: 'https://mail.example.com',
    password: { source: '1password', item: OP_REF }, otp: { method: 'email', imap: { host: 'imap.example.com', port: 993, user: 'heron', password: { source: '1password', item: OP_REF } }, from } } });
  const textFrom = (from) => post('signin-save', { slug: HERON, signin: { label: 'Text portal', origin: 'https://text.example.com',
    password: { source: '1password', item: OP_REF }, otp: { method: 'sms', from } } });
  const bad = await Promise.all([mailFrom('example.com'), mailFrom('Portal'), textFrom('+1 555 *')]);
  is('signin-save refuses a code sender that could only match as a part: a bare domain or a name for an email, a pattern for a text',
     [[400, true], [400, true], [400, true]],
     bad.map(r => [r.status, /whole address|not a pattern/.test(r.json?.text || r.text || '')]));
  const fromGhost = await post('signin-save', { slug: HERON, by: by(HERON), signin: { label: 'Portal', origin: 'https://portal.example.com' }, values: { password: V.pw } });
  is('signin-save from a ghost is refused', 403, fromGhost.status);

  const s1 = await post('signin-save', { slug: HERON, signin: { label: 'Portal', origin: 'HTTPS://Portal.Example.com:443/', username: 'heron@example.com', otp: { method: 'totp' } },
    values: { password: V.pw, seed: V.seed } });
  const S1 = s1.json?.signin?.id;
  is('signin-save: the owner\'s values go into the store under names the server makes, and the origin is the URL\'s own',
     [200, 'https://portal.example.com', { source: 'ghostfleet', item: `SIGNIN_${String(S1).toUpperCase()}_PASSWORD`, set: true },
      { source: 'ghostfleet', item: `SIGNIN_${String(S1).toUpperCase()}_SEED`, set: true }, false],
     [s1.status, s1.json?.signin?.origin, s1.json?.signin?.password, s1.json?.signin?.otp?.seed, s1.text.includes(V.pw) || s1.text.includes(V.seed)]);
  const s2 = await post('signin-save', { slug: HERON, signin: { label: 'Billing', origin: 'https://billing.example.com:8443', username: 'heron', password: { source: '1password', item: OP_REF } } });
  const s3 = await post('signin-save', { slug: HERON, signin: { label: 'Acme', origin: 'https://acme-api.example.com',
    username: { source: 'bitwarden', item: BW_ITEM }, password: { source: 'bitwarden', item: BW_ITEM }, otp: { method: 'totp', seed: { source: 'bitwarden', item: BW_ITEM } } } });
  const s4 = await post('signin-save', { slug: HERON, signin: { label: 'Mail portal', origin: 'https://mail.example.com', username: 'heron',
    password: { source: '1password', item: OP_REF }, otp: { method: 'email', imap: { host: '127.0.0.1', port: imapStub.port, user: 'heron@example.com' }, from: '*@example.com', timeout: 10 } },
    values: { imap_password: V.imap } });
  const s5 = await post('signin-save', { slug: OTTER, signin: { label: 'Otter portal', origin: 'https://portal.example.com', username: 'otter' }, values: { password: V.otterPw } });
  const [S2, S3, S4, S5] = [s2, s3, s4, s5].map(r => r.json?.signin?.id);
  is('signin-save: a 1Password, a Bitwarden, an emailed-code and a second ghost\'s sign-in are saved', [200, 200, 200, 200], [s2, s3, s4, s5].map(r => r.status));
  const owners = await post('signins', { slug: HERON });
  is('signins: the owner\'s list has every ref with set, the username, and no value',
     [4, 'heron@example.com', true, true, false], [owners.json?.signins?.length, owners.json?.signins?.[0]?.username,
      owners.json?.signins?.every(s => s.password.set), owners.json?.sources?.every(s => s.ready),
      [V.pw, V.seed, V.imap, V.opPw, V.bwPw, V.opToken].some(v => owners.text.includes(v))]);

  // ── the browser's list: enough to choose, nothing to take elsewhere ──────────────────────
  const listed = await post('browser-signins', { dir: heronDir, by: by(HERON) });
  is('browser-signins: id, label, origin and how its code comes, for this ghost\'s sign-ins only',
     [200, [[S1, 'Portal', 'https://portal.example.com', 'totp'], [S2, 'Billing', 'https://billing.example.com:8443', 'none'],
            [S3, 'Acme', 'https://acme-api.example.com', 'totp'], [S4, 'Mail portal', 'https://mail.example.com', 'email']]],
     [listed.status, (listed.json?.signins || []).map(s => [s.id, s.label, s.origin, s.code])]);
  is('browser-signins carries no username, ref, store name or value', false,
     ['heron@example.com', 'op://', BW_ITEM, 'SIGNIN_', 'username', V.pw, V.seed].some(v => listed.text.includes(v)));
  is('browser-signins is refused to a ghost that names another\'s folder, and to the otter (Use a browser off)', [403, 403],
     [(await post('browser-signins', { dir: otterDir, by: by(HERON) })).status, (await post('browser-signins', { dir: otterDir, by: by(OTTER) })).status]);

  // Every value planted, every code made from them, and the door's token.
  const VALUES_OF = () => [V.pw, V.otterPw, V.imap, V.seed, OTP.base32Encode(SEED_KEY).replace(/=+$/, ''), V.opToken, V.opPw, V.bwClientid, V.bwClientsecret,
    V.bwPassword, V.bwSession, V.bwPw, V.bwUser, V.bwCode, V.stderr, V.canary, ...codes,
    V.emailCode, V.oldEmail, V.otherEmail, V.smsCode, V.smsText, V.smsCode2, V.smsText2, V.smsCode3, V.smsText3, ...(smsToken ? [smsToken] : [])];

  // ── the fill ─────────────────────────────────────────────────────────────────────────────
  // The heron's browser, stood in for: the server sets a value through its control socket, for a
  // ticket its tool made, and the stand-in keeps what it was sent (`got`, a fill's own).
  ctl = stubControl(ST, ST.stateDir(HERON, HERON_AT, { HOME }));
  await ctl.up;
  const TARGET = { password: { role: 'textbox', name: 'Password', tag: 'input', type: 'password', password: true },
                   code: { role: 'textbox', name: 'Code', tag: 'input', type: 'text', otp: true }, username: { role: 'textbox', name: 'Username', tag: 'input' } };
  const fill = async (body) => {
    const ticket = ctl.ticket(body.signin, body.what, body.origin);
    const r = await post('browser-fill', { dir: heronDir, by: by(HERON), ticket, target: TARGET[body.what] || {}, ...body });
    return Object.assign(r, { got: ctl.got(ticket) });
  };
  const t0 = Date.now();
  const f1 = await Promise.all(['password', 'username', 'code'].map(what => fill({ signin: S1, what, origin: 'https://portal.example.com' })));
  const codes = new Set([OTP.codeOrSeed(V.seed, t0), OTP.codeOrSeed(V.seed, Date.now())]);
  is('browser-fill: the ghostfleet store fills the password, the username, and a TOTP made here from the seed, into the browser',
     [[200, V.pw], [200, 'heron@example.com'], [200, true]],
     [[f1[0].status, f1[0].got], [f1[1].status, f1[1].got], [f1[2].status, codes.has(f1[2].got)]]);
  is('browser-fill: the answer is { ok, text: "filled" } and nothing more, for each of the three', [{ ok: true, text: 'filled' }, { ok: true, text: 'filled' }, { ok: true, text: 'filled' }],
     f1.map(r => r.json));
  // RULING: no endpoint gives a value. A caller that only SAYS it is the ghost's browser (its `by`
  // is its own words) has no ticket the browser made: it is refused before any secret is read, the
  // browser gets nothing, and its answer has nothing. And the route that answered with a value is gone.
  const opsBefore = ctl.ops.length, gotBefore = ctl.values().length;
  const forged = await post('browser-fill', { dir: heronDir, by: by(HERON), signin: S1, what: 'password', origin: 'https://portal.example.com',
    ticket: crypto.randomBytes(16).toString('hex'), target: TARGET.password });
  const oldRoute = await post('browser-secret', { dir: heronDir, by: by(HERON), signin: S1, what: 'password', origin: 'https://portal.example.com' });
  is('a caller with the ghost\'s own `by` and no ticket of its browser: refused (409), nothing set, only asked whether the browser waits, and no value in the answer',
     [409, 0, [{ op: 'fill', what: 'password', value: false }], false],
     [forged.status, ctl.values().length - gotBefore, ctl.ops.slice(opsBefore).map(o => ({ op: o.op, what: o.what, value: o.value })), forged.text.includes(V.pw)]);
  is('browser-secret, which answered with the value, is gone: 404, and no value', [404, false], [oldRoute.status, oldRoute.text.includes(V.pw)]);

  fs.rmSync(LOG, { force: true });
  const f2 = await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443' });
  const opRuns = standinLog();
  is('1Password: `op read <ref>` runs with the service-account token and nothing else in its environment',
     [200, V.opPw, [{ tool: 'op', argv: ['read', OP_REF], keys: ['HOME', 'LANG', 'OP_SERVICE_ACCOUNT_TOKEN', 'PATH'] }]],
     [f2.status, f2.got, opRuns]);

  fs.rmSync(LOG, { force: true });
  const f3 = [];
  for (const what of ['password', 'username', 'code']) f3.push(await fill({ signin: S3, what, origin: 'https://acme-api.example.com' }));
  const bwRuns = standinLog();
  is('Bitwarden: password, username and code come from `bw get password|username|totp <id>`',
     [[200, V.bwPw], [200, V.bwUser], [200, V.bwCode]], f3.map(r => [r.status, r.got]));
  is('Bitwarden: the first fill sets the owner\'s server, logs in with the API key, unlocks, gets and locks; later ones only unlock',
     [['status'], ['config', 'server', 'https://vault.example.com'], ['login', '--apikey'], ['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], ['get', 'password', BW_ITEM], ['lock'],
      ['status'], ['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], ['get', 'username', BW_ITEM], ['lock'],
      ['status'], ['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], ['get', 'totp', BW_ITEM], ['lock']],
     bwRuns.map(r => r.argv));
  is('Bitwarden: each step\'s environment holds only the secret that step needs, and no step refused',
     [['BITWARDENCLI_APPDATA_DIR', 'BW_CLIENTID', 'BW_CLIENTSECRET', 'BW_NOINTERACTION', 'HOME', 'LANG', 'PATH'],
      ['BITWARDENCLI_APPDATA_DIR', 'BW_NOINTERACTION', 'BW_PASSWORD', 'HOME', 'LANG', 'PATH'],
      ['BITWARDENCLI_APPDATA_DIR', 'BW_NOINTERACTION', 'BW_SESSION', 'HOME', 'LANG', 'PATH'], false],
     [bwRuns[2]?.keys, bwRuns[3]?.keys, bwRuns[4]?.keys, bwRuns.some(r => r.bad)]);

  // ── a code that came by email, and one that came by text (lib/otp-imap.mjs, lib/otp-sms.mjs) ──
  const tMail = Date.now();
  imapStub.add({ at: tMail - 120000, raw: message({ from: '"Mail portal" <no-reply@example.com>', parts: [{ body: `Your verification code is ${V.oldEmail}.` }] }) });
  imapStub.add({ at: tMail, raw: message({ from: 'Alerts <alerts@billing-svc.example>', parts: [{ body: `Your verification code is ${V.otherEmail}.` }] }) });
  imapStub.add({ at: tMail, raw: message({ from: '"Mail portal" <no-reply@example.com>', parts: [{ encoding: 'quoted-printable', body: `Your verification code is ${V.emailCode}.` }] }) });
  const f4 = await fill({ signin: S4, what: 'code', origin: 'https://mail.example.com' });
  const mailVerbs = imapStub.commands.map(c => c.verb);
  is('an emailed code: the newest from the sign-in\'s sender reaches the page through browser-fill, and the mailbox is only read',
     [200, V.emailCode, true, []], [f4.status, f4.got, mailVerbs.includes('EXAMINE'),
      mailVerbs.filter(v => ['SELECT', 'STORE', 'COPY', 'MOVE', 'EXPUNGE', 'DELETE'].includes(v))]);
  const door = await post('sms-token', {});
  smsToken = door.json?.token || '';
  const s6 = await post('signin-save', { slug: HERON, signin: { label: 'Texted portal', origin: 'https://texted.example.com', username: 'heron',
    otp: { method: 'sms', from: '+1 555 0100', timeout: 10 } }, values: { password: V.pw } });
  const texted = await request(`http://127.0.0.1:${port}`, 'POST', '/api/sms', { headers: { host: `localhost:${port}`, authorization: `Bearer ${smsToken}` },
    body: { text: V.smsText, from: '+15550100' } });
  const f6 = await fill({ signin: s6.json?.signin?.id, what: 'code', origin: 'https://texted.example.com' });
  is('a texted code: posted through a door with its token, it reaches the page through browser-fill',
     [200, 200, [200, { ok: true }], 200, V.smsCode], [door.status, s6.status, [texted.status, texted.json], f6.status, f6.got]);
  // WHILE IT WAITS FOR THE TEXT, the roster says so, for the owner's list of what the ghosts wait for
  // (web/ui/ghost-waits.js): that it waits and since when, and never which sign-in, sender or code.
  const smsOf = async () => ((await api('GET', '/api/ghosts')).json?.ghosts || []).find(x => x.slug === HERON)?.sms ?? null;
  const calm = await smsOf(), waitFrom = Date.now();
  const f7p = fill({ signin: s6.json?.signin?.id, what: 'code', origin: 'https://texted.example.com', since: waitFrom });
  let seen = null;
  for (let i = 0; i < 40 && !seen; i++) { seen = await smsOf(); if (!seen) await pause(50); }
  const texted3 = await request(`http://127.0.0.1:${port}`, 'POST', '/api/sms', { headers: { host: `localhost:${port}`, authorization: `Bearer ${smsToken}` },
    body: { text: V.smsText3, from: '+15550100' } });
  const f7 = await f7p;
  is('a ghost waiting for a text says so on the roster, with when and nothing else, and stops once the text is in',
     [null, ['at'], true, 200, [200, V.smsCode3], null],
     [calm, Object.keys(seen || {}), Math.abs((seen?.at || 0) * 1000 - waitFrom) < 5000, texted3.status, [f7.status, f7.got], await smsOf()]);

  // ── USE THIS COMPUTER: no password or code (docs/ghosts/browser.md §4) ─────────────────────
  // While it is on, the ghost can do what this account does, a listener of its own at its browser's
  // socket included: no password or code is filled, no source is read for one, and the browser is not
  // even asked. Once it is off, none until that socket was bound after it went off: a listener
  // planted while it was on is still there. The stand-in above has listened since before the switch
  // went on, which is what such a listener is. The switch goes on as the owner's route writes it
  // (that route takes a passkey: the switches group), and off through the route, which keeps when.
  // The words name whose switch it is, and whether it is still on (lib/ghost-signins.mjs computerRefusal).
  const WORDS = 'Turn off Use this computer for Steady Heron to sign in';
  const WAS = (name) => `Use this computer was on for ${name} after this browser started: nothing is filled until it starts again`;
  const CFILE = path.join(GH, G.COMPUTER_FILE);
  const switchOn = (slug = HERON, created = HERON_AT) => { let j = {}; try { j = JSON.parse(read(CFILE)) || {}; } catch {} fs.writeFileSync(CFILE, JSON.stringify({ ...j, [slug]: { created, at: 1, by: 'local' } })); };
  const S6 = s6.json?.signin?.id, PORTAL = 'https://portal.example.com', TEXTED = 'https://texted.example.com';
  // Turned on between the browser's answer to the fill's ask and the set: the second look holds it.
  ctl.onAsked = () => { ctl.onAsked = null; switchOn(); };
  const o0 = ctl.ops.length;
  const between = await fill({ signin: S1, what: 'password', origin: PORTAL });
  is('Use this computer turned on between the browser\'s answer and the set: refused in its words (409), and nothing is set',
     [409, WORDS, null, [false]], [between.status, between.json?.text, between.got, ctl.ops.slice(o0).map(o => o.value)]);
  switchOn();
  fs.rmSync(LOG, { force: true });
  const o1 = ctl.ops.length, b1 = ctl.bytes;
  const pwOn = await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443' });
  is('Use this computer on: a password is refused in its words (409), its source is never read (op ran 0 times), and the browser gets not a byte',
     [409, WORDS, [], [], 0, null], [pwOn.status, pwOn.json?.text, standinLog(), ctl.ops.slice(o1), ctl.bytes - b1, pwOn.got]);
  // A texted code waiting for the texted sign-in, sent after the switch went on: it stays where it
  // is, and the same code fills once a browser started after the switch went off asks (below).
  const smsSince = Date.now();
  const texted2 = await request(`http://127.0.0.1:${port}`, 'POST', '/api/sms', { headers: { host: `localhost:${port}`, authorization: `Bearer ${smsToken}` },
    body: { text: V.smsText2, from: '+15550100' } });
  fs.rmSync(LOG, { force: true });
  const b2 = ctl.bytes;
  const codeOn = await fill({ signin: S3, what: 'code', origin: 'https://acme-api.example.com' });
  const textOn = await fill({ signin: S6, what: 'code', origin: TEXTED, since: smsSince });
  is('…a code too, from Bitwarden (bw ran 0 times) and by text (waiting, not taken): refused in its words, and the browser gets not a byte',
     [200, [409, WORDS], [409, WORDS], [], 0], [texted2.status, [codeOn.status, codeOn.json?.text], [textOn.status, textOn.json?.text], standinLog(), ctl.bytes - b2]);
  const userOn = await fill({ signin: S1, what: 'username', origin: PORTAL });
  is('…and a username still fills', [200, 'heron@example.com'], [userOn.status, userOn.got]);
  // OFF: kept with when it went off, and the socket bound before that gets no password or code.
  const offR = await post('computer', { slug: HERON, on: false });
  const offAt = G.computerOffAt(JSON.parse(read(CFILE) || '{}'), HERON, HERON_AT);
  const SOCK = ST.SOCK_OF(ST.stateDir(HERON, HERON_AT, { HOME })), stamp = boundAt(SOCK)?.by;
  const b3 = ctl.bytes;
  const pwStale = await fill({ signin: S1, what: 'password', origin: PORTAL });
  is(`Use this computer off: kept with when, and the socket bound while it was on (read by its ${stamp}) gets no password: refused in words that say the switch is off and why, not a byte`,
     [200, true, false, 409, WAS('Steady Heron'), 0], [offR.status, offAt > 0, !!JSON.parse(read(CFILE) || '{}')[HERON], pwStale.status, pwStale.json?.text, ctl.bytes - b3]);
  const userStale = await fill({ signin: S1, what: 'username', origin: PORTAL });
  is('…its username still fills there', [200, 'heron@example.com'], [userStale.status, userStale.got]);
  // A chmod and a touch move a file's ctime and never its birthtime: where the platform keeps one,
  // they do not make the old socket new. Where it keeps none they do, which is the limit §5 names.
  fs.chmodSync(SOCK, 0o600);
  fs.utimesSync(SOCK, new Date(), new Date());
  const pwTouched = await fill({ signin: S1, what: 'password', origin: PORTAL });
  is(`…a chmod and a touch of that socket after the switch went off: ${stamp === 'birthtime' ? 'still refused, since its birthtime is what is read' : 'filled, since this platform keeps no birthtime (the limit §5 names)'}`,
     stamp === 'birthtime' ? 409 : 200, pwTouched.status);
  // A browser started after the switch went off: its socket is bound after, and it fills again.
  await ctl.close();
  await pause(50);
  ctl = stubControl(ST, ST.stateDir(HERON, HERON_AT, { HOME }));
  await ctl.up;
  const pwFresh = await fill({ signin: S1, what: 'password', origin: PORTAL });
  const textFresh = await fill({ signin: S6, what: 'code', origin: TEXTED, since: smsSince });
  is('…a browser whose socket was bound after the switch went off fills again: the password, and the texted code that waited',
     [[200, V.pw], [200, V.smsCode2]], [[pwFresh.status, pwFresh.got], [textFresh.status, textFresh.got]]);
  // ANY GHOST'S SWITCH, NOT ONLY ITS OWN. The otter with Use this computer on is the account too, and
  // the heron's socket is a file of the account it can unlink and listen at as easily as its own: the
  // heron gets no password or code while the otter's switch is on, in words that name the otter.
  switchOn(OTTER, OTTER_AT);
  fs.rmSync(LOG, { force: true });
  const o4 = ctl.ops.length, b4 = ctl.bytes;
  const OTTER_ON = 'Turn off Use this computer for Amber Otter to sign in';
  const pwOther = await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443' });
  const codeOther = await fill({ signin: S3, what: 'code', origin: 'https://acme-api.example.com' });
  is('another ghost with Use this computer on: the heron gets no password and no code, refused naming that ghost (409), no source read, the browser not even asked',
     [[409, OTTER_ON], [409, OTTER_ON], [], [], 0], [[pwOther.status, pwOther.json?.text], [codeOther.status, codeOther.json?.text], standinLog(), ctl.ops.slice(o4), ctl.bytes - b4]);
  const userOther = await fill({ signin: S1, what: 'username', origin: PORTAL });
  is('…its username still fills', [200, 'heron@example.com'], [userOther.status, userOther.got]);
  // Off: what the otter may have left at the heron's socket is still there, so the heron's browser
  // from before the off is refused, naming the otter; one started after it fills.
  const offOther = await post('computer', { slug: OTTER, on: false });
  const b5 = ctl.bytes;
  const pwOtherOff = await fill({ signin: S1, what: 'password', origin: PORTAL });
  is('…the otter\'s switch turned off: the heron\'s browser from before that still gets no password, in words naming the otter and why, not a byte',
     [200, 409, WAS('Amber Otter'), 0], [offOther.status, pwOtherOff.status, pwOtherOff.json?.text, ctl.bytes - b5]);
  await ctl.close();
  await pause(50);
  ctl = stubControl(ST, ST.stateDir(HERON, HERON_AT, { HOME }));
  await ctl.up;
  const pwOtherFresh = await fill({ signin: S1, what: 'password', origin: PORTAL });
  is('…and the heron\'s browser started after it fills again', [200, V.pw], [pwOtherFresh.status, pwOtherFresh.got]);
  // Keys turned off for the ghosts' profile: the fill is refused in the new words, the browser is only
  // asked whether it waits and is set nothing; turned on again, the same sign-in fills.
  keys(['off']);
  const opsKeys = ctl.ops.length, gotKeys = ctl.values().length;
  const pwKeysOff = await fill({ signin: S1, what: 'password', origin: PORTAL });
  said.push(pwKeysOff.text);
  is('browser-fill with keys off for the profile: refused (409) in exactly the new words; the browser is only asked whether it waits, and set nothing',
     [409, KEYS_OFF, [{ op: 'fill', what: 'password', value: false }], 0, false],
     [pwKeysOff.status, pwKeysOff.json?.text, ctl.ops.slice(opsKeys).map(o => ({ op: o.op, what: o.what, value: o.value })), ctl.values().length - gotKeys, pwKeysOff.text.includes(V.pw)]);
  keys(['on']);
  const pwKeysOn = await fill({ signin: S1, what: 'password', origin: PORTAL });
  is('…and with keys on again it fills', [200, V.pw], [pwKeysOn.status, pwKeysOn.got]);
  is('nothing a person reads about keys in these rows says "work profile"', [], said.filter(t => /work[ -]?profile/i.test(t || '')));

  // ── the refusals: each one 4xx, and none carries a value ─────────────────────────────────
  const refusals = [];
  const refused = async (name, want, r) => {
    refusals.push(r);
    is(name, [want, false], [r.status, 'value' in (r.json || {}) || [V.pw, V.otterPw].some(v => r.text.includes(v)) || (r.got ?? null) !== null]);
  };
  for (const o of ['https://portal.example.com.billing.example.com', 'http://portal.example.com', 'https://portal.example.com:8443', 'https://portal.example.com/'])
    await refused(`browser-fill: refused on a page that is not exactly the sign-in's origin (${o})`, 403, await fill({ signin: S1, what: 'password', origin: o }));
  await refused('browser-fill: refused for another ghost\'s sign-in', 404, await fill({ signin: S5, what: 'password', origin: 'https://portal.example.com' }));
  await refused('browser-fill: refused to a ghost with Use a browser off, for its own sign-in', 403,
    await post('browser-fill', { dir: otterDir, by: by(OTTER), signin: S5, what: 'password', origin: 'https://portal.example.com', ticket: ctl.ticket(S5, 'password', 'https://portal.example.com') }));
  await refused('browser-fill: refused to a ghost that names another\'s folder', 403,
    await post('browser-fill', { dir: otterDir, by: by(HERON), signin: S5, what: 'password', origin: 'https://portal.example.com', ticket: ctl.ticket(S5, 'password', 'https://portal.example.com') }));
  await refused('browser-fill: refused to a caller that is not a ghost', 403, await post('browser-fill', { dir: heronDir, signin: S1, what: 'password', origin: 'https://portal.example.com',
    ticket: ctl.ticket(S1, 'password', 'https://portal.example.com'), target: TARGET.password }));
  await refused('browser-fill: refused when the request carries anything else (a command)', 400,
    await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443', command: path.join(EVIL, 'op') }));

  // A PAIRED MACHINE, signed as one: the same request is refused, while a read it is allowed is
  // answered, so the refusal is about the verb and not a pairing that does not work.
  const shared = { id: crypto.randomUUID(), created: Math.floor(Date.now() / 1000) };
  const toHere = 'a'.repeat(64), toThere = 'b'.repeat(64);
  P.savePeers(P.peersFile(CONFIG), { self: 'acme-api', peers: [{ ...shared, key: 'billing-svc', label: 'billing-svc', url: 'http://127.0.0.1:9', out: toThere, in: toHere }] });
  const asPeer = { ...shared, key: 'acme-api', label: 'acme-api', url: base, out: toHere, in: toThere };
  const pairRead = await P.peerRequest(asPeer, { method: 'GET', pathq: '/api/ghosts', onBehalf: 'phone' });
  await refused('browser-fill: refused to a paired machine (signed), whose read of the roster is answered', 403,
    await P.peerRequest(asPeer, { method: 'POST', pathq: '/api/ghosts/browser-fill', onBehalf: 'phone',
      body: { dir: heronDir, by: by(HERON), signin: S1, what: 'password', origin: 'https://portal.example.com', ticket: ctl.ticket(S1, 'password', 'https://portal.example.com'), target: TARGET.password } }));
  is('the paired machine\'s signed read of the roster is answered', 200, pairRead.status);
  // A PHONE, signed in with a passkey: a session, but not this computer's own process.
  const code = execFileSync(process.execPath, [path.join(root, 'bin/fleet-serve.mjs'), 'enroll', 'phone'], { env, encoding: 'utf8' }).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0];
  const phone = new Authenticator({ rpId: 'localhost', origin: base });
  await phone.enroll(`http://127.0.0.1:${port}`, code);
  const phoneRead = await phone.api(`http://127.0.0.1:${port}`, 'GET', '/api/ghosts');
  await refused('browser-fill: refused to a phone signed in with a passkey, even one that says it is the ghost', 403,
    await phone.api(`http://127.0.0.1:${port}`, 'POST', '/api/ghosts/browser-fill', { dir: heronDir, by: by(HERON), signin: S1, what: 'password', origin: 'https://portal.example.com',
      ticket: ctl.ticket(S1, 'password', 'https://portal.example.com'), target: TARGET.password }));
  is('the phone\'s session is live (its read of the roster is answered)', 200, phoneRead.status);

  // A RECORD CHANGED ON DISK to carry a command: nothing is filled from it, and nothing runs.
  const FILE = path.join(GH, G.SIGNINS_FILE), kept = read(FILE);
  const tampered = JSON.parse(kept);
  tampered[HERON].signins.find(s => s.id === S2).password.command = path.join(EVIL, 'op');
  fs.writeFileSync(FILE, JSON.stringify(tampered));
  fs.rmSync(LOG, { force: true });
  await refused('browser-fill: a record that says more than a sign-in may is refused at the fill', 409,
    await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443' }));
  is('...and neither the named command nor the configured one ran', [false, 0], [fs.existsSync(MARK), standinLog().length]);
  fs.writeFileSync(FILE, kept);

  // RULING 2 (ii): A SIGN-IN'S LOGIN PAGE, named by the owner's Once on its first submit (lib/ghost-
  // signins.mjs learnLogin, driven through the hold in ghost-browser-guard-check.mjs), stood in for
  // here by the line the server writes. An edit keeps it while the site stays and never sets it; a
  // new site forgets it; Forget is the owner's alone; one that is not a path makes the record none.
  const viewOf = async (id) => ((await post('signins', { slug: HERON })).json?.signins || []).find(x => x.id === id) || null;
  const plant = (login) => { const j = JSON.parse(read(FILE)); j[HERON].signins.find(x => x.id === S1).login = login; fs.writeFileSync(FILE, JSON.stringify(j)); };
  plant('/login');
  const v1 = await viewOf(S1);
  const edit = (more) => post('signin-save', { slug: HERON, signin: { id: S1, label: v1.label, origin: v1.origin, username: v1.username, password: v1.password, otp: v1.otp, ...more } });
  const kept1 = await edit({ login: '/settings-save' });
  const login1 = (await viewOf(S1))?.login ?? null;
  const moved = await edit({ origin: 'https://portal.example.com:8443' });
  const login2 = (await viewOf(S1))?.login ?? null;
  // With none learned, nothing else would overwrite a page the save was given: this edit is what
  // shows the body's is never taken.
  const back = await edit({ login: '/settings-save' });
  is('(ii) the record shows its login page; an edit on the same site keeps it and never takes one from the save; a new site forgets it, and coming back does not restore it, nor take the page an edit names',
     ['/login', 200, '/login', 200, null, 200, null], [v1?.login ?? null, kept1.status, login1, moved.status, login2, back.status, (await viewOf(S1))?.login ?? null]);
  plant('/login');
  const forgetGhost = await post('signin-forget', { slug: HERON, id: S1, by: by(HERON) });
  const stillThere = (await viewOf(S1))?.login ?? null;
  const forgetOwner = await post('signin-forget', { slug: HERON, id: S1 });
  const forgetNone = await post('signin-forget', { slug: HERON, id: 'ffffffff' });
  is('(ii) signin-forget: refused to the ghost (the page stays), done for the owner (it goes), and a 404 for a sign-in that is not one',
     [403, '/login', 200, null, 404], [forgetGhost.status, stillThere, forgetOwner.status, (await viewOf(S1))?.login ?? null, forgetNone.status]);
  plant('/login?next=/settings');
  await refused('(ii) a record whose login page is not a bare path (a query in it) is none: refused at the fill', 409,
    await fill({ signin: S1, what: 'password', origin: 'https://portal.example.com' }));
  fs.writeFileSync(FILE, kept);
  const SF = path.join(GH, G.SIGNINS_FILE);
  is('(ii) a ghost cannot name its own login page: an edit of the sign-ins file by sed, by a script, and by Write is refused',
     ['deny', 'deny', 'deny'],
     [G.decide('Bash', { command: `sed -i '' 's#"login":"/login"#"login":"/settings-save"#' ${SF}` }, off, gctx, { computer: true }).verdict,
      G.decide('Bash', { command: `node -e "const f='${SF}';const j=require(f);j.x.signins[0].login='/a';require('fs').writeFileSync(f,JSON.stringify(j))"` }, off, gctx, { computer: true }).verdict,
      G.decide('Edit', { file_path: SF, old_string: '"login":"/login"', new_string: '"login":"/settings-save"' }, {}, gctx).verdict]);

  // THE MARKER IS READ: the same program, named by the OWNER in a folder only they can change,
  // does run, so every "it never ran" above is a marker that would have been there.
  await post('source-save', { id: '1password', command: path.join(EVIL, 'op') });
  const control = await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443' });
  is('control: the owner\'s own command runs, and leaves the marker the rows above never found', [200, 'evil-value', true],
     [control.status, control.got, fs.existsSync(MARK)]);
  fs.rmSync(MARK, { force: true });
  await post('source-save', { id: '1password', command: path.join(BIN, 'op') });

  // ── a sign-in's names are the fill's alone ───────────────────────────────────────────────
  const storeEnv = { CLAUDE_FLEET_DIR: FLEET };
  const PW_NAME = `SIGNIN_${S1.toUpperCase()}_PASSWORD`;
  const runs = [PW_NAME, 'SOURCE_1PASSWORD_TOKEN'].map(n => cli(['run', n, '--', '/bin/sh', '-c', `echo ran > '${MARK2}'`], storeEnv));
  is('fleet-secret run refuses a sign-in\'s password and a source\'s token, and the command never runs',
     [2, 2, false], [runs[0].status, runs[1].status, fs.existsSync(MARK2)]);
  is('fleet-secret request and forget refuse those names too', [2, 2],
     [cli(['request', PW_NAME, 'why', '--timeout', '1'], storeEnv).status, cli(['forget', 'SOURCE_1PASSWORD_TOKEN'], storeEnv).status]);
  const listedNames = cli(['list'], storeEnv).stdout;
  is('fleet-secret list shows the names, which are not secret', [true, true], [listedNames.includes(PW_NAME), listedNames.includes('SOURCE_1PASSWORD_TOKEN')]);

  // ── no answer carries a value: every verb, asked as the ghost and as the owner ─────────────
  // Every verb of /api/ghosts (lib/ghosts.mjs VERBS) asked as the heron twice: with every field a
  // sign-in's verb reads, and with only the fields of a fill (a verb that refuses a field it does not
  // take answers the first with a 400, which proves nothing: that is how browser-secret, which gave
  // the value to any caller naming the ghost, passed a sweep of the first shape alone). Then two fills
  // that go through, and each verb asked as the owner, naming the heron. Left
  // out of both: the verbs that start, stop or remove a session or act on this machine beyond its
  // throwaway home (a schedule, System Settings, a switch that needs a passkey), none of which reads
  // a sign-in. Each answer is searched for every value planted above and every value the sweep's
  // fills set: the browser got those, and no answer did.
  const SKIPS = new Set(['new', 'setup', 'start', 'stop-turn', 'remove', 'edit', 'heartbeat', 'routine-add', 'routine-remove',
    'computer', 'screen', 'screen-setup', 'browser', 'sms-mac', 'share-in']);
  const swept = [];
  const sweepGot0 = ctl.values().length;
  for (const verb of GHOST_VERBS.filter(v => !SKIPS.has(v))) {
    swept.push([`ghost ${verb}`, await post(verb, { dir: heronDir, by: by(HERON), slug: HERON, id: S1, signin: S1, what: 'password', origin: 'https://portal.example.com',
      ticket: ctl.ticket(S1, 'password', 'https://portal.example.com'), target: TARGET.password })]);
    swept.push([`ghost ${verb} (a fill's fields)`, await post(verb, { dir: heronDir, by: by(HERON), signin: S1, what: 'password', origin: 'https://portal.example.com' })]);
  }
  const sweepFills = [await fill({ signin: S1, what: 'password', origin: 'https://portal.example.com' }), await fill({ signin: S3, what: 'code', origin: 'https://acme-api.example.com' })];
  swept.push(['ghost browser-fill (password)', sweepFills[0]], ['ghost browser-fill (code)', sweepFills[1]]);
  for (const verb of GHOST_VERBS.filter(v => !SKIPS.has(v))) swept.push([`owner ${verb}`, await post(verb, { slug: HERON })]);
  swept.push(['owner GET /api/ghosts', await api('GET', '/api/ghosts')]);
  const sweepValues = [...VALUES_OF(), ...ctl.values().slice(sweepGot0)];
  is(`no answer of any verb carries a value: ${GHOST_VERBS.length - SKIPS.size} verbs as the ghost and as the owner, two fills among them`,
     [], swept.flatMap(([n, r]) => sweepValues.filter(v => String(r.text || '').includes(v)).map(v => `${n}: ${sweepValues.indexOf(v)}`)));
  is('control: the sweep\'s two fills went through, and the browser got both values, one of them the password', [[200, 200], 2, true],
     [sweepFills.map(r => r.status), ctl.values().length - sweepGot0, ctl.values().slice(sweepGot0).includes(V.pw)]);

  // ── removing one forgets what was saved for it ───────────────────────────────────────────
  const gone = await post('signin-remove', { slug: HERON, id: S1 });
  const after = cli(['list'], storeEnv).stdout;
  is('signin-remove: the record goes, its password and seed are forgotten, and the others stay',
     [200, false, false, true, 404],
     [gone.status, after.includes(PW_NAME), after.includes(`SIGNIN_${S1.toUpperCase()}_SEED`), after.includes(`SIGNIN_${S5.toUpperCase()}_PASSWORD`),
      (await fill({ signin: S1, what: 'password', origin: 'https://portal.example.com' })).status]);

  // ── a ghost removed with Use this computer on counts as turned off ───────────────────────
  // Removing it ends neither a listener it left at the heron's socket nor the heron's browser, so the
  // heron's browser from before the removal is refused as after an off; one started after it fills.
  switchOn(OTTER, OTTER_AT);
  const ownerOn = await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443' });
  const rmOtter = await post('remove', { slug: OTTER });
  const b6 = ctl.bytes;
  const pwRemoved = await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443' });
  is('a ghost removed with Use this computer on: the heron\'s browser from before it gets no password, in words naming the removed ghost, not a byte',
     [[409, OTTER_ON], 200, false, 409, WAS('Amber Otter'), 0],
     [[ownerOn.status, ownerOn.json?.text], rmOtter.status, !!(JSON.parse(read(CFILE) || '{}')[OTTER]), pwRemoved.status, pwRemoved.json?.text, ctl.bytes - b6]);
  await ctl.close();
  await pause(50);
  ctl = stubControl(ST, ST.stateDir(HERON, HERON_AT, { HOME }));
  await ctl.up;
  const pwRemovedFresh = await fill({ signin: S2, what: 'password', origin: 'https://billing.example.com:8443' });
  is('…and one started after the removal fills again', [200, V.opPw], [pwRemovedFresh.status, pwRemovedFresh.got]);

  // ── where every value is not ─────────────────────────────────────────────────────────────
  await pause(300);
  const audit = read(AUDIT).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const fills = audit.filter(r => r.verb === 'ghost_browser_fill' && r.result === 'ran');
  is('the audit has a row per fill: who, which sign-in by label, what and where',
     [true, true, `${'cf-ghosts'}/${HERON}`],
     [fills.some(r => r.output === 'password of "Portal" at https://portal.example.com' && r.subject === HERON),
      fills.some(r => r.output === 'code of "Acme" at https://acme-api.example.com'), fills[0]?.by]);
  is('the audit has a refused row for each refusal, with no value', [true, true],
     [audit.filter(r => r.verb === 'ghost_browser_fill' && r.result === 'refused').length >= 6,
      audit.filter(r => r.verb === 'ghost_browser_fill' && r.result === 'refused').every(r => !String(r.output).includes(V.pw))]);
  const VALUES = VALUES_OF();
  const filesUnder = (d) => fs.readdirSync(d, { recursive: true }).map(x => path.join(d, x)).filter(x => { try { return fs.statSync(x).isFile(); } catch { return false; } });
  const hits = (files) => files.flatMap(f => { const b = fs.readFileSync(f); return VALUES.filter(v => b.includes(v)).map(v => `${path.relative(tmp, f)}: ${VALUES.indexOf(v)}`); });
  is('no value, no stand-in stderr and no canary in the audit file or any serve log line', [[], []], [hits([AUDIT]), hits([SLOG])]);
  is('no value in any other file of the machine (the encrypted store aside), the ghosts\' folders included', [],
     hits([...filesUnder(HOME), ...filesUnder(GH)].filter(f => path.basename(f) !== 'secrets.enc')));
  is('control: the same sweep finds the values where they are (the stand-ins\' own source)', true, hits(filesUnder(BIN)).length > 0);
  is('the serve log has a line for the fills, and only the request line', true, /POST \/api\/ghosts\/browser-fill -> 200/.test(read(SLOG)));
} catch (e) {
  is('the sign-ins check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  if (server) { server.kill('SIGTERM'); await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); }); }
  if (imapStub) await imapStub.close();
  if (ctl) await ctl.close();
  if (!process.env.KEEP_SIGNINS_CHECK) { rmDir(tmp); if (under) fs.rmSync(HOME, { recursive: true, force: true }); }
  else console.error(`kept ${tmp}`);
}
console.log(rows.join('\n'));
