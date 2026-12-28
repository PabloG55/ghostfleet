// A Team server in spaces mode, as a real process: REAL mode (the license counts), GFW_SPACES=1,
// the provisioner faked by spaces-fake.mjs (calls in TEST_SPACES_LOG), HOME a scratch folder and
// GHOSTFLEET_HOME this checkout, like license-http.test.mjs. Every answer the rows read is kept in
// `answers`, and everything the process printed in `log()`, so a row can scan both.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { authenticator } from './webauthn-soft.mjs';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));

// `preload: false` runs the REAL spaces.mjs, which then talks to whatever provisioner socket `env`
// names (GFW_PROVISIONER_SOCKET, GFW_PROVISIONER_TOKEN_FILE): the relay's own end-to-end rows.
// What a row leaves is taken away backwards: what was opened last goes first, and one step that fails does
// not keep the others from running. node runs `t.after` in the order it was written, and stops at the first
// that throws. A folder was removed while a server that came later still wrote into it, so that server's
// door stayed open, and a file with one red row in it never ended.
const ends = new WeakMap();
export function atEnd(t, step) {
  if (!ends.has(t)) {
    const steps = []; ends.set(t, steps);
    t.after(async () => {
      let bad = null;
      while (steps.length) { try { await steps.pop()(); } catch (e) { bad ||= e; } }
      if (bad) throw bad;
    });
  }
  ends.get(t).push(step);
}

export async function spacesServer(t, { origin = 'https://ghosts.acme.example', env = {}, root: given = null, preload = true } = {}) {
  const root = given || fs.mkdtempSync(path.join(os.tmpdir(), 'gfw-spaces-'));
  const data = path.join(root, 'data'), home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const spacesLog = path.join(root, 'spaces.log'), clock = path.join(root, 'clock');
  fs.writeFileSync(spacesLog, ''); fs.writeFileSync(clock, '0');
  // Gone first: a server started again over the same root must not be read at the old one's port.
  const portFile = path.join(root, 'port'); fs.rmSync(portFile, { force: true });
  const baseEnv = { ...process.env, HOME: home, GHOSTFLEET_HOME: here('../../../..'), GFW_DATA: data, GFW_MODE: '', GFW_BIND: '', GFW_HOSTS: '',
    GFW_SPACES: '1', GFW_PUBLIC_ORIGIN: origin, GFW_TRUST_PROXY: '', GFW_TRUSTED_PROXIES: '', GFW_SECRET_KEY_FILE: '', GFW_RETENTION_DAYS: '',
    TEST_SPACES_LOG: spacesLog, TEST_CLOCK: clock, TEST_PORT: portFile, ...env };
  const child = spawn(process.execPath, ['--import', here('./port-preload.mjs'), ...(preload ? ['--import', here('./spaces-preload.mjs')] : []), here('../../server/index.mjs'), '--port', '0'],
    { env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  atEnd(t, async () => {
    if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill('SIGTERM'); await ended; }
    if (!given) fs.rmSync(root, { recursive: true, force: true });
  });
  for (let i = 0; !fs.existsSync(portFile) && i < 200; i++) {
    assert.equal(child.exitCode, null, log);
    await new Promise(r => setTimeout(r, 50));
  }
  assert.ok(fs.existsSync(portFile), `the server never listened: ${log}`);
  const port = Number(fs.readFileSync(portFile, 'utf8'));
  const answers = [];
  async function call(method, route, body, cookie = '', headers = {}) {
    const r = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'X-GFW': '1', Cookie: cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    answers.push(text);
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, cookie: r.headers.get('set-cookie'), body: json, text };
  }
  for (let i = 0; i < 200; i++) {
    try { if ((await call('GET', '/api/health')).status === 200) break; } catch {}
    assert.equal(child.exitCode, null, log);
    await new Promise(r => setTimeout(r, 50));
  }
  // admin-cli.mjs against the same data, with the same environment.
  // A last argument that is an object is environment to change for this run.
  const cli = (...args) => new Promise((resolve) => {
    const over = typeof args.at(-1) === 'object' ? args.pop() : {};
    execFile(process.execPath, [here('../../server/admin-cli.mjs'), ...args], { env: { ...baseEnv, ...over } }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, stdout: String(stdout), stderr: String(stderr) }));
  });
  const tokenOf = (link) => String(link).split('#')[1];
  // The sign-up screen's three requests, answered by a software authenticator.
  async function join(token, name, auth = authenticator(), { origin: as = origin, rpId } = {}) {
    const look = await call('POST', '/api/join/look', { token });
    if (look.status !== 200) return { ...look, auth };
    const opts = await call('POST', '/api/join/options', { token, name });
    if (opts.status !== 200) return { ...opts, auth };
    const credential = auth.create(opts.body.options, { origin: as, ...(rpId ? { rpId } : {}) });
    const done = await call('POST', '/api/join/finish', { token, name, credential });
    return { ...done, auth, login: done.cookie?.split(';')[0] || null };
  }
  async function signIn(auth, over = {}) {
    const opts = await call('POST', '/api/passkey/options', {});
    const credential = auth.get(opts.body.options, { origin, ...over });
    const r = await call('POST', '/api/passkey/signin', { credential }, '', over.headers || {});
    return { ...r, login: r.cookie?.split(';')[0] || null, options: opts.body.options, credential };
  }
  // The first admin: the console's invite, used.
  async function firstAdmin(name = 'admin') {
    const r = await cli('invite-admin', name);
    assert.equal(r.code, 0, r.stderr);
    const link = r.stdout.split('\n').find(l => l.startsWith(origin));
    const j = await join(tokenOf(link), name);
    assert.equal(j.status, 200, j.text);
    return j;
  }
  async function invite(adminLogin, name, role = 'member') {
    const r = await call('POST', '/api/admin/invites', { name, role }, adminLogin);
    return { ...r, token: r.body?.link ? tokenOf(r.body.link) : null };
  }
  const spaces = () => fs.readFileSync(spacesLog, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const activity = () => { try { return fs.readFileSync(path.join(data, 'real', 'activity.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
  return { root, data, dir: path.join(data, 'real'), home, port, call, cli, join, signIn, firstAdmin, invite, tokenOf, spaces, activity, answers,
    advance: (ms) => fs.writeFileSync(clock, String(ms)), log: () => log, clearSpaces: () => fs.writeFileSync(spacesLog, ''), child };
}

// A server with seats to spare: a key signed by a pair made here, with the public half swapped into
// the server and the console (license-preload.mjs). Without it the free 2 would end every row.
export async function seated(t, { env = {}, seats = 50, ...rest } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const bytes = Buffer.from(JSON.stringify({ v: 1, id: 'acme-hosted', org: 'acme', seats, issued: '2026-01-01', expires: '2999-01-01' }));
  const preload = fileURLToPath(new URL('./license-preload.mjs', import.meta.url));
  const s = await spacesServer(t, { env: { TEST_LICENSE_PUBLIC_KEY: publicKey, NODE_OPTIONS: `--import ${preload}`, ...env }, ...rest });
  fs.writeFileSync(path.join(s.dir, 'license.json'), JSON.stringify({ key: `gft1.${bytes.toString('base64url')}.${crypto.sign(null, bytes, privateKey).toString('base64url')}` }), { mode: 0o600 });
  return s;
}

// Every file under `dir`, as bytes: for scans that must find nothing.
export function filesUnder(dir) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f); else if (e.isFile()) out.push([f, fs.readFileSync(f)]);
  } };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
