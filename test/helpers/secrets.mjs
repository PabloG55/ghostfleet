// Fake values only. The daemon, CLI, logs and all profile state live under one temp HOME.
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { request } from './serve-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const labels = ['request is pending then saved without a plaintext trace', 'decline and timeout have distinct exits',
  'store is encrypted and private', 'run injects and masks both streams across chunks',
  'no command or API returns values', 'invalid names are refused', 'forget deletes by name',
  'an answered request cannot overwrite a saved value', 'another fleet directory cannot use the secret, and ~/.claude keeps a store of its own: a request there is asked, not refused',
  'a secret ask bypasses the keyboard hold without a value in its push'];
const results = new Map(labels.map(x => [x, false]));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-secrets-'));
const fleet = path.join(dir, '.claude-personal/fleet');
fs.mkdirSync(fleet, { recursive: true });
const env = { ...process.env, HOME: dir, CLAUDE_CONFIG_DIR: path.dirname(fleet), CLAUDE_FLEET_DIR: fleet,
  GHOSTFLEET_SECRET_FILE_KEY: '1', CLAUDE_FLEET_AWAKE: 'off',
  GHOSTFLEET_SERVE_CONFIG: path.join(dir, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(fleet, 'audit.jsonl'),
  CLAUDE_FLEET_SESSION: 'billing-svc', CLAUDE_FLEET_SOCK: 'acme-api' };
const cli = (...args) => spawnSync(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), ...args], { env, encoding: 'utf8', timeout: 10000 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pending = new Set();
function ask(name, timeout = '10', ttl = '3600') {
  const p = spawn(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), 'request', name, 'Access acme-api', '--timeout', timeout, '--ttl', ttl], { env });
  pending.add(p); let out = '', err = '';
  p.stdout.on('data', b => { out += b; }); p.stderr.on('data', b => { err += b; });
  const done = new Promise(r => p.on('close', code => { pending.delete(p); r({ code, out, err }); }));
  return { p, done };
}
let server;
try {
  const reservation = net.createServer();
  await new Promise(r => reservation.listen(0, '127.0.0.1', r));
  const port = reservation.address().port;
  await new Promise(r => reservation.close(r));
  const base = `http://127.0.0.1:${port}`, origin = `http://localhost:${port}`;
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [origin] }));
  const log = fs.openSync(path.join(fleet, 'server.log'), 'w');
  server = spawn(process.execPath, [path.join(root, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log] }); fs.closeSync(log);
  const api = (method, route, body, headers = {}) => request(base, method, route, { body, headers: { host: `localhost:${port}`, origin, ...headers } });
  for (let i = 0; i < 100; i++) { try { if ((await api('GET', '/healthz')).status === 200) break; } catch {} await sleep(50); }
  async function waitAsk(name) {
    for (let i = 0; i < 70; i++) {
      const r = await api('GET', '/api/secrets');
      const found = r.json?.pending?.find(x => x.name === name);
      if (found) return found;
      await sleep(50);
    }
    return null;
  }
  const value = 'sk-test-acme-0000';
  const a = ask('ACME_API_KEY'); const row = await waitAsk('ACME_API_KEY');
  if (row) {
    const push = spawnSync(process.execPath, ['--input-type=module', '-e', `import {secretPushEvents,pushPayload} from ${JSON.stringify(new URL('../../bin/fleet-serve.mjs', import.meta.url).href)}; console.log(JSON.stringify(pushPayload(secretPushEvents(), 'named')))`], { env, encoding: 'utf8' });
    const held = spawnSync(process.execPath, ['--input-type=module', '-e', `import {secretPushEvents,holdStep,pushPayload} from ${JSON.stringify(new URL('../../bin/fleet-serve.mjs', import.meta.url).href)}; const events=secretPushEvents(); const step=holdStep([], {events,here:true,now:Math.floor(Date.now()/1000),hold:600,readAt:0,status:()=>undefined}); console.log(JSON.stringify(pushPayload(step.send,'named')))`], { env, encoding: 'utf8' });
    results.set(labels[9], held.status === 0 && JSON.parse(held.stdout).n === 1 && JSON.parse(held.stdout).kind === 'needs-you' && !held.stdout.includes(value) && !held.stdout.includes(row.why));
    const save = await api('POST', '/api/secrets/answer', { id: row.id, value });
    const replay = await api('POST', '/api/secrets/answer', { id: row.id, value: 'sk-test-acme-replay' });
    const done = await a.done;
    const files = fs.readdirSync(fleet, { recursive: true }).map(x => path.join(fleet, x)).filter(x => fs.statSync(x).isFile());
    const traces = files.filter(x => fs.readFileSync(x).includes(value));
    results.set(labels[0], save.status === 200 && row.session === 'billing-svc' && done.code === 0 && done.out.trim() === 'saved ACME_API_KEY' && traces.length === 0 && push.status === 0 && JSON.parse(push.stdout).kind === 'needs-you' && !push.stdout.includes(value) && !push.stdout.includes(row.why));
    const store = path.join(fleet, 'secrets.enc');
    results.set(labels[2], fs.existsSync(store) && !fs.readFileSync(store).includes(value) && (fs.statSync(store).mode & 0o777) === 0o600 && (fs.statSync(path.join(fleet, 'secrets.key')).mode & 0o777) === 0o600);
    const run = cli('run', 'ACME_API_KEY', '--', process.execPath, '-e', "process.stdout.write(process.env.ACME_API_KEY.slice(0,7)); setTimeout(()=>{process.stdout.write(process.env.ACME_API_KEY.slice(7));process.stderr.write(process.env.ACME_API_KEY)},30)");
    results.set(labels[3], run.status === 0 && run.stdout === '[secret:ACME_API_KEY]' && run.stderr === '[secret:ACME_API_KEY]');
    const list = cli('list'); const get = cli('get', 'ACME_API_KEY');
    const responses = await Promise.all(['/api/secrets/ACME_API_KEY', '/api/secrets/get', '/api/secrets/value', '/api/secrets'].map(p => api('GET', p)));
    results.set(labels[4], get.status !== 0 && list.stdout.includes('billing-svc') && !list.stdout.includes(value) && responses.slice(0,3).every(r => r.status === 404) && responses.every(r => !JSON.stringify(r).includes(value)) && (await api('GET', '/api/secrets', undefined, { 'x-forwarded-for': '127.0.0.1' })).status === 401);
    results.set(labels[7], replay.status === 400 && run.stdout === '[secret:ACME_API_KEY]');
    const other = path.join(dir, 'other-fleet'), work = path.join(dir, '.claude/fleet');
    const attempt = target => spawnSync(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), 'run', 'ACME_API_KEY', '--', 'true'], { env: { ...env, CLAUDE_FLEET_DIR: target }, encoding: 'utf8' });
    const workRequest = spawnSync(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), 'request', 'ACME_API_KEY', 'Access acme-api', '--timeout', '0.1'], { env: { ...env, CLAUDE_FLEET_DIR: work }, encoding: 'utf8' });
    // ~/.claude keeps keys by default (lib/secrets.mjs, KEYS, PER PROFILE): the value saved under
    // ~/.claude-personal is not in its store, and a request there is left pending for the owner (5),
    // where it was refused (2) while ~/.claude was refused by default.
    results.set(labels[8], attempt(other).status === 2 && attempt(work).status === 2 && workRequest.status === 5 && /^pending ACME_API_KEY:/.test(workRequest.stdout)
      && fs.existsSync(path.join(work, 'secret-requests')) && !/turned off/.test(workRequest.stderr));
    const d = ask('DECLINE_KEY'); const dr = await waitAsk('DECLINE_KEY');
    await api('POST', '/api/secrets/answer', { id: dr.id, decline: true });
    const declined = await d.done; const t = await ask('TIMEOUT_KEY', '2', '0.2').done;
    results.set(labels[1], declined.code === 3 && declined.out.trim() === 'declined' && t.code === 4 && t.out.trim() === 'timeout');
    results.set(labels[6], cli('forget', 'ACME_API_KEY').status === 0 && !cli('list').stdout.includes('ACME_API_KEY') && cli('run', 'ACME_API_KEY', '--', 'true').status !== 0);
  }
  results.set(labels[5], ['bad', 'A', '_BAD', 'A-B', 'AA\n', 'A'.repeat(65)].every(n => cli('request', n, 'Access acme-api', '--timeout', '0.1').status === 2));
} catch (e) { console.error(e.message); }
finally {
  for (const p of pending) p.kill('SIGKILL');
  if (server) { const closed = new Promise(r => server.once('close', r)); server.kill('SIGTERM'); await closed; }
  fs.rmSync(dir, { recursive: true, force: true });
}
for (const [name, got] of results) console.log(`${name}\x1ftrue\x1f${got}`);
