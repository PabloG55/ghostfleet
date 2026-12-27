// test/helpers/paired-serves.mjs — two real fleet-serves on throwaway HOMEs that can be paired, a stand-in
// for Apple, and one clock for all of it (NET_SKEW, net-record.cjs). For the checks of what a phone
// subscribed on one of them is told: ghost-alerts-live-check.mjs and paired-push-live-check.mjs.
//   The ghosts are folders written by the check, so nothing starts a session.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import { startApns, makeKey } from './apns-stand-in.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
export const is = (name, want, got) => console.log([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));
export const until = async (fn, ms = 6000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch {} if (v) return v; if (Date.now() > end) return false; await sleep(50); } };
export const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
export const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.t`, text); fs.renameSync(`${f}.t`, f); };

export const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-galerts-')));
reapTmux(T);
export const apple = await startApns({ dir: path.join(T, 'tls') });
export const keyFile = path.join(T, 'AuthKey_ABC123DEFG.p8'); makeKey(keyFile);
export const FROM = path.join(T, 'from');
const SKEW = path.join(T, 'skew'), DESK = path.join(T, 'desk.json');
export const desk = (here) => put(DESK, JSON.stringify({ idle: here ? 1 : 600, locked: false }));
let skew = 0;
export const now = () => Math.floor(Date.now() / 1000) + skew;
export const later = async (s) => { skew += s; put(SKEW, String(skew)); await sleep(300); };
// A summary told just now, as the learner leaves it in the ghost's own file (lib/ghost-learn.mjs `days`).
let mornings = 0;
export const learned = (h, slug, note) => put(path.join(h.gh, slug, '.claude', 'ghost-learned.json'), JSON.stringify({ v: 1, on: true, since: 1, ran: 1, days: [{ id: `d${++mornings}`, ran: 1, told: now() * 1000, log: [] }], log: [], note }));
const SERVE = path.join(ROOT, 'bin', 'fleet-serve.mjs');
export const kids = [];
const port = async () => { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };

//   `projects` are the ones it has beside its ghosts, each a folder that stays empty.
export async function host(id, projects = []) {
  const dir = path.join(T, id), HOME = path.join(dir, 'home'), gh = path.join(dir, 'ghosts'), fleet = path.join(HOME, '.claude', 'fleet');
  const h = { id, gh, fleet, config: path.join(dir, 'serve.json'), log: path.join(dir, 'serve.log'), port: await port() };
  h.base = `http://localhost:${h.port}`;
  for (const d of [fleet, gh, ...projects.map(n => path.join(dir, n))]) fs.mkdirSync(d, { recursive: true });
  put(path.join(gh, '.ghostfleet-ghosts'), 'ghosts\n');
  put(path.join(HOME, '.config', 'ghostfleet', 'projects'), [['ghosts', gh], ...projects.map(n => [n, path.join(dir, n)])].map(([n, d]) => `${n}\t${d}\twork\n`).join(''));
  put(path.join(HOME, '.config', 'ghostfleet', 'local-trust'), 'off\n');
  put(h.config, JSON.stringify({ bind: '127.0.0.1', port: h.port, rp_id: 'localhost', origins: [h.base], clients: [],
    rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 }, push: { scan: 1, debounce: 0, quiet_after_poll: 0, at_mac_idle: 120 } }));
  h.env = { ...process.env };
  for (const k of Object.keys(h.env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete h.env[k];
  delete h.env.CLAUDE_CONFIG_DIR;
  Object.assign(h.env, { HOME, TMUX: '', TMUX_TMPDIR: T, CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_GHOSTS_HOME: gh, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off',
    GHOSTFLEET_SERVE_CONFIG: h.config, GHOSTFLEET_SERVE_AUDIT: path.join(dir, 'audit.jsonl'), GHOSTFLEET_PUSH_ALLOW_HTTP: '1', GF_TEST_RUN: process.env.GF_TEST_RUN || T,
    GHOSTFLEET_APNS_ADDR: apple.url, NODE_EXTRA_CA_CERTS: apple.ca, NODE_OPTIONS: `--require=${path.join(HERE, 'net-record.cjs')}`, NET_RECORD: path.join(T, 'net.log'), NET_SKEW: SKEW, NET_FROM: FROM, GHOSTFLEET_AT_MAC_FILE: DESK });
  h.cli = (...args) => new Promise((resolve) => {
    const p = spawn(process.execPath, [SERVE, ...args], { env: h.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = ''; for (const o of [p.stdout, p.stderr]) o.setEncoding('utf8').on('data', d => { text += d; });
    p.on('close', (code) => resolve({ code, text }));
  });
  h.start = async () => {
    const f = fs.openSync(h.log, 'a');
    h.kid = spawn(process.execPath, [SERVE], { env: h.env, stdio: ['ignore', f, f], cwd: T }); fs.closeSync(f); kids.push(h.kid);
    if (!await until(async () => (await request(h.base, 'GET', '/healthz')).status === 200, 20000)) throw new Error(`${id} never answered: ${read(h.log).slice(-400)}`);
  };
  h.stop = () => new Promise((r) => { h.kid.once('exit', r); h.kid.kill(); });
  // A ghost is its folder. `f(meta)` changes what it waits on its owner for.
  h.ghost = (slug, f = () => {}) => {
    const file = path.join(gh, slug, '.ghost.json');
    const m = JSON.parse(read(file) || JSON.stringify({ name: slug, slug, created: now(), run: { want: false, at: now(), by: 'owner' }, holds: [], asks: [] }));
    f(m); put(file, JSON.stringify(m));
  };
  return h;
}
const code = (s) => (s.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
// A phone or a tablet signed in on one of them, with a passkey of its own.
export async function client(h, name) {
  const a = new Authenticator({ rpId: 'localhost', origin: h.base });
  await a.enroll(h.base, code((await h.cli('enroll', name)).text));
  return a;
}
// A opens, B joins. Returns what a request signed as A gets from B, `onBehalf` the reader it names.
export async function pair(A, B) {
  const paired = await B.cli('pair', A.base, code((await A.cli('pair', '--as', A.id)).text), '--as', B.id);
  is('control: the two machines pair', [0, ''], [paired.code, paired.code ? paired.text.slice(-300) : '']);
  const P = await import(pathToFileURL(path.join(ROOT, 'lib', 'peers.mjs')).href), toB = P.loadPeers(P.peersFile(A.config)).peers[0];
  return async (onBehalf = 'push') => (await P.peerRequest(toB, { method: 'GET', pathq: '/api/logins', onBehalf, timeout: 15000 })).json;
}
// The push service of a browser: what it subscribes with, and what it was sent.
export async function browser(name, status = 201) {
  const sub = path.join(T, `${name}-sub.json`), out = path.join(T, `${name}.jsonl`);
  kids.push(spawn(process.execPath, [path.join(HERE, 'push-probe.mjs'), '--port', '0', '--status', String(status), '--sub', sub, '--out', out], { stdio: 'ignore' }));
  await until(() => fs.existsSync(sub));
  return { sub: () => JSON.parse(read(sub)), got: () => read(out).split('\n').filter(Boolean).map(l => JSON.parse(l).payload) };
}
export const setApple = (h, bundle = 'com.example.app') => h.cli('push', 'apns', '--key', keyFile, '--key-id', 'ABC123DEFG', '--team-id', 'DEF123GHIJ', '--bundle-id', bundle);
export async function finish() {
  for (const k of kids) if (k.exitCode === null) k.kill();
  await sleep(300); apple.close();
  if (process.env.APNS_KEEP) console.error(`kept: ${T}`); else rmDir(T);
}
