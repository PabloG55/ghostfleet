#!/usr/bin/env node
// Direct localhost trust, with a scratch HOME, runtime, tmux namespace and headless browser.
// Every refusal includes the same request accepted directly, so blanket denial fails too.
// LOCAL_TRUST_SHOTS saves fixture-only proof outside this helper's disposable runtime.
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import { launch, sleep } from '../../lib/browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-local-trust-'));
reapTmux(tmp);
const rows = [];
const address = process.env.LOCAL_TRUST_V6 ? '::1' : '127.0.0.1';
const dual = !!process.env.LOCAL_TRUST_DUAL;
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
let server, peerServer, macServer, browser, elsewhere;
const stubPids = [];                        // every stub lsof's pid, so a sleeping one never outlives the helper
const listeners = [];
// Alive by every measure a stop has: there, and not a zombie waiting to be reaped.
const alive = (pid) => { try { const st = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }).trim(); return !!st && !st.startsWith('Z'); } catch { return false; } };
const env = { ...process.env, HOME: path.join(tmp, 'home'), TMUX_TMPDIR: tmp, TMUX: '',
  CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_EDITOR: '/bin/sh', SHELL: '/bin/sh', ENV: '',
  GHOSTFLEET_SERVE_CONFIG: path.join(tmp, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(tmp, 'audit.jsonl') };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') && !['CLAUDE_FLEET_AWAKE', 'CLAUDE_FLEET_EDITOR'].includes(k)) delete env[k];
const cfg = path.join(env.HOME, '.config/ghostfleet');
const setting = path.join(cfg, 'local-trust');
const cli = (...args) => execFileSync(process.execPath, [path.join(tmp, 'rt/bin/fleet-serve.mjs'), ...args], { env, encoding: 'utf8', timeout: 30000 });
async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  do { const v = await fn(); if (v) return v; await sleep(80); } while (Date.now() < end);
  return false;
}
// EVERY STEP HAS A DEADLINE, AND A HANG IS A ROW THAT NAMES IT. A macOS CI job sat 17 minutes in
// this helper, silent, until the job's timeout cancelled it: the rows print only at the end, so a
// wait that never ended was a shard that said nothing at all. A stuck await cannot be made to
// return, so when a step outlives its deadline the helper stops what it started itself (what the
// finally stops, without waiting on any of it), prints its rows and one more naming the step, and
// exits. The finally is a step too. And the end is explicit: a handle still open after the finally
// (a browser a failed launch left running, a socket) no longer keeps the process from exiting.
// A timer cannot end a synchronous call, so every execFileSync here carries its own timeout.
let at = 'setting up', deadline = null, finished = false;
const finish = (code) => {
  if (finished) return; finished = true; clearTimeout(deadline);
  fs.writeSync(1, rows.join('\n') + '\n');
  process.exit(code);                       // and launch() ends its browser on the way out
};
// EVERY tmux server under this helper's own TMUX_TMPDIR, not the two it names: the scratch server
// starts others itself (the app's first open starts the Claude sign-in pane on the ghosts' socket),
// and a kill by name left that one running for good, its socket already removed with the rest.
const killTmux = () => {
  for (const d of (() => { try { return fs.readdirSync(tmp).filter(n => n.startsWith('tmux-')); } catch { return []; } })())
    for (const sock of (() => { try { return fs.readdirSync(path.join(tmp, d)); } catch { return []; } })())
      try { execFileSync('tmux', ['-L', sock, 'kill-server'], { env, stdio: 'pipe', timeout: 10000 }); } catch {}
};
const stopNow = () => {
  for (const ch of [...listeners.map(l => l.ch), peerServer, macServer, server]) try { ch?.kill('SIGKILL'); } catch {}
  for (const pid of stubPids) try { process.kill(pid, 'SIGKILL'); } catch {}
  try { elsewhere?.close(); elsewhere?.closeAllConnections?.(); } catch {}
  killTmux();
  try { rmDir(tmp); } catch {}
};
// Longer than any one wait inside the step that is bounded already (a browser call's minute), so a
// failure that names its own call still does.
const step = (name, s = 120) => {
  at = name; clearTimeout(deadline);
  deadline = setTimeout(() => { is('local-trust helper ran to completion', '', `stuck in "${name}" for ${s}s`); stopNow(); finish(1); }, s * 1000);
};
try {
  step('setting up the scratch runtime and its listeners');
  fs.mkdirSync(cfg, { recursive: true });
  const shell = path.join(tmp, 'fixture-shell');
  fs.writeFileSync(shell, "#!/bin/sh\nexport PS1='$ '\nexec /bin/sh -i\n", { mode: 0o755 });
  env.SHELL = shell;
  fs.mkdirSync(path.join(env.HOME, '.claude/fleet'), { recursive: true });
  // The last ports scan (lib/ports.mjs), as the governor would have left it: one session's
  // listener and a second session's, so a read for one cannot be passing on the other's.
  fs.mkdirSync(path.join(env.HOME, '.claude/fleet/ports'), { recursive: true });
  const scanAt = Math.floor(Date.now() / 1000);
  const tie = (session) => ({ level: 'session', sock: 'cf-acme-api', session, project: 'acme-api', how: 'parent', chain: [4242, 4200] });
  fs.writeFileSync(path.join(env.HOME, '.claude/fleet/ports/scan.json'), JSON.stringify({ v: 1, at: scanAt, sources: { listen: 'lsof', docker: 'missing', simctl: 'not macOS' },
    sessions: [{ sock: 'cf-acme-api', project: 'acme-api', session: 'api-1', state: 'done', status: 'ready' }, { sock: 'cf-acme-api', project: 'acme-api', session: 'api-2', state: 'live' }],
    items: [{ kind: 'listen', port: 5173, pid: 4242, cmd: 'node vite', tie: tie('api-1') }, { kind: 'listen', port: 8080, pid: 4243, cmd: 'node api', tie: tie('api-2') }], other: 0, agents: 0 }));
  fs.writeFileSync(path.join(env.HOME, '.claude/fleet/ports/at'), `${scanAt}\n`);
  fs.mkdirSync(path.join(tmp, 'acme-api'));
  fs.mkdirSync(path.join(tmp, 'rt'));
  for (const d of ['bin', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(root, d), path.join(tmp, 'rt', d), { recursive: true });
  fs.copyFileSync(path.join(root, 'install.sh'), path.join(tmp, 'rt/install.sh'));
  if (process.env.LOCAL_TRUST_BASELINE) {
    for (const file of ['bin/fleet-serve.mjs', 'web/api.js', 'web/phone.js', 'install.sh'])
      fs.writeFileSync(path.join(tmp, 'rt', file), process.env.LOCAL_TRUST_BASELINE === '1' ? execFileSync('git', ['show', 'HEAD:' + file], { cwd: root, timeout: 30000 }) : fs.readFileSync(path.join(process.env.LOCAL_TRUST_BASELINE, file)));
  }
  if (process.env.LOCAL_TRUST_SERVE_SOURCE) fs.copyFileSync(process.env.LOCAL_TRUST_SERVE_SOURCE, path.join(tmp, 'rt/bin/fleet-serve.mjs'));
  fs.writeFileSync(path.join(cfg, 'projects'), `acme-api\t${tmp}/acme-api\twork\n`);
  // This owner already chose the whole app, so the first sign-in opens on it and not on the chooser (web/ui/mode.jsx).
  fs.writeFileSync(path.join(cfg, 'ui-mode'), 'ghostfleet\n');
  // A personal-profile project, one asleep session in it, and two throwaway listeners in that
  // session's folder, started here: the only things a stop in this helper can reach. Twins, so
  // "exactly that pid" has a sibling to spare. The work project above never offers a stop.
  const playground = path.join(tmp, 'scratch', 'playground');
  fs.mkdirSync(playground, { recursive: true });
  fs.writeFileSync(path.join(cfg, 'projects.personal'), `scratch\t${tmp}/scratch\tpersonal\n`);
  fs.mkdirSync(path.join(env.HOME, '.claude-personal/fleet'), { recursive: true });
  fs.writeFileSync(path.join(env.HOME, '.claude-personal/fleet/cf-personal-scratch.playground.asleep'), `${scanAt}\teeeeeeee-0000-0000-0000-00000000aa01\t${playground}\t3\n`);
  const LISTEN = "require('net').createServer(c => c.end()).listen(+process.argv[1], '127.0.0.1'); setTimeout(() => process.exit(0), 120000).unref();";
  for (let i = 0; i < 2; i++) {
    const f = net.createServer(); await new Promise(r => f.listen(0, '127.0.0.1', r));
    const lp = f.address().port; await new Promise(r => f.close(r));
    const ch = spawn(process.execPath, ['-e', LISTEN, String(lp)], { cwd: playground, stdio: 'ignore' });
    listeners.push({ port: lp, pid: ch.pid, ch });
  }
  for (const l of listeners) await until(() => new Promise(r => { const c = net.connect(l.port, '127.0.0.1', () => { c.destroy(); r(true); }); c.on('error', () => r(false)); }));
  // A fixture grid keeps screenshots independent of any real session or account.
  fs.writeFileSync(path.join(tmp, 'rt/bin/fleet-grid.mjs'), `// '--json'\nconsole.log(JSON.stringify(${JSON.stringify({ project: 'acme-api', cards: [], free_worktrees: [], sessions: [], counts: { need_you: 0, working: 0, ready: 0, parked: 0, lost: 0, total: 0 } })}));\n`);
  const free = net.createServer();
  await new Promise(r => free.listen(0, address, r));
  const port = free.address().port;
  await new Promise(r => free.close(r));
  const base = `http://${address.includes(':') ? '[' + address + ']' : address}:${port}`, origin = `http://localhost:${port}`;
  cli('init', '--bind', dual ? '::1' : address, '--port', String(port), '--rp-id', dual ? 'box.example.ts.net' : 'localhost', '--origin', dual ? 'https://box.example.ts.net' : origin);
  const c = JSON.parse(fs.readFileSync(env.GHOSTFLEET_SERVE_CONFIG));
  // Tailnet Host is allowed by this fixture listener, so its refusal measures trust/auth,
  // rather than the earlier Host gate (the real second listener also rejects it there).
  c.origins.push('https://box.example.ts.net', origin);
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
  fs.writeFileSync(setting, 'on\n');
  step('starting the scratch server');
  const log = fs.openSync(path.join(tmp, 'server.log'), 'w');
  server = spawn(process.execPath, [path.join(tmp, 'rt/bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  if (!await until(() => request(base, 'GET', '/healthz').then(r => r.status === 200, () => false))) throw new Error('scratch server never answered');
  const headers = { host: `localhost:${port}`, origin };
  const call = (method, route, extra = {}, body) => request(base, method, route, { headers: Object.fromEntries(Object.entries({ ...headers, ...extra }).filter(([, v]) => v !== undefined)), body });
  const open = (extra = {}, kind = 'term') => call('POST', '/api/term/open', extra, { project: 'acme-api', kind, cols: 100, rows: 30 });
  step('local trust: tickets, Details and a stop');
  const good = await open();
  const accepted = good.status === 200 && !!good.json?.ticket;
  is('local: terminal ticket without an assertion', true, accepted);
  if (dual) {
    const other = await request(`http://[::1]:${port}`, 'POST', '/api/term/open', { headers, body: { project: 'acme-api' } });
    is('localhost headers on the other listener cannot grant local trust', [true, 401, 'passkey'], [accepted, other.status, other.json?.needs]);
  }
  is('local: editor ticket without an assertion', true, (await open({}, 'edit')).status === 200);
  const health = await call('GET', '/api/health');
  is('local: server announces this connection', true, health.json?.local_trust === true);
  is('local: usage needs no passkey', 200, (await call('GET', '/api/usage')).status);
  // A session's Details: the last scan, narrowed to that session, and a Refresh only here.
  const portsRead = (extra = {}) => call('GET', '/api/ports?project=acme-api&session=api-1', extra);
  const portsOf = (r) => [r.status, r.json?.state ?? null, (r.json?.items || []).map(i => i.port), r.json?.can_refresh ?? null];
  is('local: Details reads one session\'s ports, and may refresh', [200, 'done', [5173], true], portsOf(await portsRead()));
  const localScan = await call('POST', '/api/ports/refresh?project=acme-api', {}, {});
  is('local: a refresh is accepted directly', [200, scanAt], [localScan.status, localScan.json?.at]);
  // A stop, from the owner's own browser on this machine: never in a work project, always the
  // identity the sheet showed, and exactly that pid.
  is('local: a work project\'s Details offers no stop', false, (await portsRead()).json?.can_stop ?? null);
  const workStop = await call('POST', '/api/ports/stop?project=acme-api&session=api-1', {}, { want: { kind: 'listen', port: 5173, pid: 4242, cmd: 'node vite' } });
  is('local: a stop in a work project is refused as the work profile\'s, and not as a dead session', [409, 'work'], [workStop.status, workStop.json?.code ?? null]);
  await call('POST', '/api/ports/refresh?project=scratch', {}, {});
  const pgRead = await call('GET', '/api/ports?project=scratch&session=playground');
  const pgItem = (n) => (pgRead.json?.items || []).find(i => i.kind === 'listen' && i.port === listeners[n].port);
  is('local: a personal project\'s Details lists its session\'s listeners and offers a stop', [200, [listeners[0].pid, listeners[1].pid], true],
     [pgRead.status, [pgItem(0)?.pid ?? null, pgItem(1)?.pid ?? null], pgRead.json?.can_stop ?? null]);
  const wantOf = (i) => ({ kind: 'listen', port: i?.port, pid: i?.pid, start: i?.start, cmd: i?.cmd });
  const stopAt = (q, extra, want) => call('POST', `/api/ports/stop?${q}`, extra, { want });
  const stale = await stopAt('project=scratch&session=playground', {}, { ...wantOf(pgItem(0)), start: 'Mon Jan 1 00:00:00 2001' });
  is('local: a stop naming a start time the pid no longer has is refused, and nothing is sent', [409, 'changed', true], [stale.status, stale.json?.code ?? null, alive(listeners[0].pid)]);
  const localStop = await stopAt('project=scratch&session=playground', {}, wantOf(pgItem(0)));
  is('local: the localhost desktop stop is accepted', [200, 'stopped'], [localStop.status, localStop.json?.result ?? null]);
  is('...and ended exactly that pid, not its twin in the same folder', [false, true], [alive(listeners[0].pid), alive(listeners[1].pid)]);
  const audit = fs.readFileSync(env.GHOSTFLEET_SERVE_AUDIT, 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(a => a.verb === 'ports_stop');
  is('local: every stop is an audit row, the refused ones too', ['refused:work local', 'refused:changed local', 'stopped local'], audit.map(a => `${a.result} ${a.confirmed}`));
  step('proxy headers, the Host gate and the browser\'s word for where a request came from');
  for (const h of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'tailscale-user-login', 'tailscale-headers-info', 'via', 'x-real-ip', 'x-fleet-on-behalf', 'x-proxy-scratch']) {
    const r = await open({ [h]: '' });
    is(`local + ${h}: only direct gets a ticket`, [true, h === 'x-fleet-on-behalf' ? 403 : 401, h === 'x-fleet-on-behalf' ? null : 'passkey'], [accepted, r.status, r.json?.needs ?? null]);
  }
  const tail = await open({ host: 'box.example.ts.net', origin: 'https://box.example.ts.net' });
  is('tailnet Host: only localhost gets a ticket', [true, dual ? 403 : 401, dual ? null : 'passkey'], [accepted, tail.status, tail.json?.needs ?? null]);
  is('foreign Host is refused before auth', [true, 403], [accepted, (await open({ host: 'evil.example' })).status]);
  // THE HOST GATE (DNS rebinding: a page's own name, pointed at this address). Refused before
  // anything, over HTTP and on a WebSocket's upgrade, and so is a request that names no Host at all;
  // the answer says only that, and the names this server does answer to are in its log alone.
  const raw = (lines) => new Promise((resolve) => {
    const sk = net.connect(port, address); let out = '';
    sk.setTimeout(5000, () => { sk.destroy(); resolve(out); });
    sk.on('error', () => resolve(out)); sk.on('data', d => { out += d; }); sk.on('end', () => resolve(out));
    sk.on('connect', () => sk.write(lines.join('\r\n') + '\r\n\r\n'));
  });
  const head = (out) => Number(String(out).split(' ')[1]) || null, bodyOf = (out) => String(out).split('\r\n\r\n').slice(1).join('');
  const upgradeTo = (hostLine) => raw(['GET /api/term/ws?ticket=x HTTP/1.1', ...(hostLine ? [hostLine] : []), 'upgrade: websocket', 'connection: Upgrade',
    'sec-websocket-version: 13', 'sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==', `origin: ${origin}`]);
  const rebound = await call('GET', '/api/usage', { host: `rebind.example:${port}` });
  const reboundWs = await upgradeTo(`host: rebind.example:${port}`);
  is('a name of another site\'s that resolves here (DNS rebinding) is refused over HTTP and on a WebSocket upgrade, and neither answer names what this server does answer to',
     [403, { ok: false, error: 'unexpected Host' }, 403, 'unexpected Host\n'], [rebound.status, rebound.json, head(reboundWs), bodyOf(reboundWs)]);
  const noHost = await raw(['GET /api/usage HTTP/1.0']);
  const noHostWs = await upgradeTo('');
  is('…and a request with no Host at all is refused, not let past the gate: HTTP/1.0 to the API, and an upgrade that names none',
     [403, true], [head(noHost), head(noHostWs) !== null && head(noHostWs) !== 101]);
  // Every name this listener is configured with is still served: a 401 is the auth gate, past the Host one.
  const bindLit = address.includes(':') ? `[${address}]` : address;
  const NAMES = [`localhost:${port}`, new URL(c.origins.find(o => o.startsWith('https:'))).host, `${bindLit}:${port}`, bindLit, 'localhost'];
  is(`every name this listener is configured with is still served: ${dual ? 'the localhost listener answers to localhost:<port> alone' : 'its origins, its bind address with and without the port, its rp_id with and without'}`,
     dual ? [200, 403, 403, 403, 403] : [200, 401, 401, 401, 401], await Promise.all(NAMES.map(h => call('GET', '/api/usage', { host: h, origin: undefined }).then(r => r.status))));
  // A PAGE OF ANOTHER SITE gets nothing in the owner's name, though it sends no Origin (an image, a
  // no-cors fetch): the browser says where it came from. What each of our own clients sends, measured:
  // same-origin (the desk page's fetches and its WebSocket in WebKit), none (an address typed in), and
  // nothing at all (curl, the hooks, the MCP tools, a WebSocket from Chrome). All three still read.
  const SITES = [undefined, 'same-origin', 'none', 'same-site', 'cross-site', 'some-other-word'];
  is('the browser\'s own word for where a GET came from: same-origin, none and no word at all read in the owner\'s name; same-site, cross-site and a word it does not know do not',
     [200, 200, 200, 401, 401, 401], await Promise.all(SITES.map(st => call('GET', '/api/usage', { origin: undefined, 'sec-fetch-site': st }).then(r => r.status))));
  for (const route of ['/api/term/open', '/api/term/enable', '/api/auth/end', '/api/verb']) {
    is(`${route}: foreign Origin refused, direct accepted`, [true, 403], [accepted, (await call('POST', route, { origin: 'https://evil.example' }, {})).status]);
  }
  step('WebSockets and the local-trust setting');
  const absent = await open({ origin: undefined });
  is('missing Origin cannot use local trust', [true, 401], [accepted, absent.status]);
  const ws = (ticket, extra = {}, run = false) => new Promise((resolve, reject) => {
    const s = net.connect(port, address);
    s.setTimeout(5000, () => { s.destroy(); reject(new Error('upgrade timed out')); });
    s.on('error', reject);
    s.on('connect', () => {
      const h = { ...headers, upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...extra };
      s.write(`GET /api/term/ws?ticket=${ticket || 'missing'} HTTP/1.1\r\n` + Object.entries(h).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n');
    });
    let status = null, output = '';
    s.on('data', d => {
      if (status === null) {
        status = Number(d.toString().split(' ')[1]);
        if (!run || status !== 101) { s.destroy(); resolve(run ? { status, output: false } : status); return; }
        const command = Buffer.from("printf '\\162\\145\\154\\141\\171\\055\\157\\153\\n'\r");
        const mask = Buffer.from([1, 2, 3, 4]);
        const payload = Buffer.from(command); for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        setTimeout(() => s.write(Buffer.concat([Buffer.from([0x82, 0x80 | payload.length]), mask, payload])), 400);
      }
      output += d.toString();
      if (output.includes('relay-ok')) { s.destroy(); resolve({ status, output: true }); }
    });
  });
  const upgrade = await ws(good.json?.ticket);
  is('local WebSocket accepts its ticket', 101, upgrade);
  is('a WebSocket upgrade by the browser\'s word too: same-origin opens, cross-site does not', [101, 403], [await ws((await open()).json?.ticket, { 'sec-fetch-site': 'same-origin' }), await ws((await open()).json?.ticket, { 'sec-fetch-site': 'cross-site' })]);
  const fresh = await open();
  for (const extra of [{ origin: 'https://evil.example' }, { origin: undefined }, { 'x-forwarded-for': '' }])
    is(`WebSocket ${JSON.stringify(extra)} refused beside direct acceptance`, [101, 403], [upgrade, await ws(fresh.json?.ticket, extra)]);
  const cors = await call('OPTIONS', '/api/term/open', { origin: 'https://evil.example', 'access-control-request-method': 'POST' });
  is('no CORS permission on health, refusal or preflight', [true, false], [accepted,
    [health, cors, await call('POST', '/api/term/open', { origin: 'https://evil.example' }, {})].some(r => 'access-control-allow-origin' in r.headers)]);
  fs.writeFileSync(setting, 'off\n');
  const off = await open();
  is('setting off restores passkey auth', [true, 401, 'passkey'], [accepted, off.status, off.json?.needs]);
  is('setting off invalidates local tickets', [101, 403], [upgrade, await ws(fresh.json?.ticket)]);
  fs.unlinkSync(setting);
  is('missing setting defaults to local trust', true, (await open()).status === 200);
  fs.writeFileSync(setting, 'on\n');
  is('terminal device switch is gone', 410, (await call('POST', '/api/term/enable', {}, { on: true })).status);

  step('a signed-in phone');
  const auth = new Authenticator({ rpId: 'localhost', origin, host: headers.host });
  const code = cli('enroll', 'phone').match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0];
  const enrolled = await auth.enroll(base, code);
  if (enrolled.status !== 200) throw new Error('fixture passkey did not enroll');
  const remoteHeaders = { 'x-forwarded-for': '100.64.0.9', authorization: `Bearer ${auth.token}` };
  const remoteOpen = (kind = 'term') => open(remoteHeaders, kind);
  const remoteTerm = await remoteOpen();
  is('signed-in remote opens terminal without assertion', true, remoteTerm.status === 200 && !!remoteTerm.json?.ticket);
  is('signed-in remote opens editor without assertion', 200, (await remoteOpen('edit')).status);
  is('remote without token remains locked', [true, 401, 'passkey'], [remoteTerm.status === 200, (await open({ 'x-forwarded-for': '100.64.0.9' })).status, (await open({ 'x-forwarded-for': '100.64.0.9' })).json?.needs]);
  is('remote token upgrades without assertion', 101, await ws(remoteTerm.json?.ticket, { 'x-forwarded-for': '100.64.0.9' }));
  // The phone reads Details and is never offered, nor allowed, a scan.
  is('remote: Details reads, with no refresh offered', [200, 'done', [5173], false], portsOf(await portsRead(remoteHeaders)));
  const remoteScan = await call('POST', '/api/ports/refresh?project=acme-api', remoteHeaders, {});
  is('remote: a refresh is refused beside direct acceptance, and not as a dead session', [200, 400], [localScan.status, remoteScan.status]);
  is('remote: the phone is never offered a stop', false, (await call('GET', '/api/ports?project=scratch&session=playground', remoteHeaders)).json?.can_stop ?? null);
  const remoteStop = await stopAt('project=scratch&session=playground', remoteHeaders, wantOf(pgItem(1)));
  is('remote: a stop from the phone is refused with a 400 beside direct acceptance, and nothing is sent', [200, 400, true], [localStop.status, remoteStop.status, alive(listeners[1].pid)]);
  const ending = await remoteOpen();
  await call('POST', '/api/auth/end', remoteHeaders, {});
  is('ticket dies with the exact session that minted it', [200, 401], [remoteTerm.status, await ws(ending.json?.ticket, { 'x-forwarded-for': '100.64.0.9' })]);

  // Two disposable daemons paired with fixture secrets, in this helper's own namespace.
  step('the paired host');
  const peerDir = path.join(tmp, 'peer');
  fs.mkdirSync(path.join(peerDir, 'home/.config/ghostfleet'), { recursive: true });
  fs.mkdirSync(path.join(peerDir, 'home/.claude/fleet'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'toolbox'));
  fs.writeFileSync(path.join(peerDir, 'home/.config/ghostfleet/projects'), `toolbox\t${tmp}/toolbox\twork\n`);
  const peerEnv = { ...env, HOME: path.join(peerDir, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(peerDir, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(peerDir, 'audit.jsonl') };
  const pf = net.createServer(); await new Promise(r => pf.listen(0, '127.0.0.1', r));
  const peerPort = pf.address().port; await new Promise(r => pf.close(r));
  execFileSync(process.execPath, [path.join(tmp, 'rt/bin/fleet-serve.mjs'), 'init', '--bind', '127.0.0.1', '--port', String(peerPort), '--rp-id', 'localhost', '--origin', `http://localhost:${peerPort}`], { env: peerEnv, stdio: 'pipe', timeout: 30000 });
  const pair = { id: 'fixture-pair', key: 'vm', label: 'toolbox', in: 'fixture-secret', out: 'fixture-secret', url: `http://localhost:${peerPort}`, created: 1 };
  fs.writeFileSync(path.join(tmp, 'serve-peers.json'), JSON.stringify({ self: 'acme-api', peers: [pair] }));
  fs.writeFileSync(path.join(peerDir, 'serve-peers.json'), JSON.stringify({ self: 'toolbox', peers: [{ ...pair, label: 'acme-api', key: 'desk', url: origin }] }));
  const peerLog = fs.openSync(path.join(tmp, 'peer.log'), 'w');
  peerServer = spawn(process.execPath, [path.join(tmp, 'rt/bin/fleet-serve.mjs')], { env: peerEnv, stdio: ['ignore', peerLog, peerLog] }); fs.closeSync(peerLog);
  if (!await until(() => request(`http://127.0.0.1:${peerPort}`, 'GET', '/healthz').then(r => r.status === 200, () => false))) throw new Error('paired scratch server never answered');
  await auth.assert(base); remoteHeaders.authorization = `Bearer ${auth.token}`;
  const pairOpen = kind => call('POST', '/api/term/open', remoteHeaders, { project: 'toolbox@vm', kind, cols: 80, rows: 24 });
  const pairTerm = await pairOpen('term');
  is('paired chat caller opens terminal without assertion', true, pairTerm.status === 200 && !!pairTerm.json?.ticket);
  is('paired chat caller opens editor without assertion', 200, (await pairOpen('edit')).status);
  // A paired host's Details read crosses (PAIR_READS) and answers from THAT host's scan; a scan does not cross.
  const pairPorts = await call('GET', '/api/ports?project=toolbox%40vm&session=master', remoteHeaders);
  is('paired: Details reads the other host\'s scan, with no refresh', [200, [], false], [pairPorts.status, pairPorts.json?.items ?? null, pairPorts.json?.can_refresh ?? null]);
  is('paired: a refresh does not cross', [200, 400], [localScan.status, (await call('POST', '/api/ports/refresh?project=toolbox%40vm', remoteHeaders, {})).status]);
  // A stop does not cross either way: asked of a paired host's project, from the phone or from
  // this machine's own browser, it is refused HERE with a 400 and never forwarded. Here, and not
  // by the other host's own localhost gate, which would answer the same 400 to a forward and so
  // hide a pairing that had started forwarding stops: hence the `remote` refusal's own words.
  const crossed = async (extra) => { const r = await stopAt('project=toolbox%40vm&session=master', extra, wantOf(pgItem(1))); return [r.status, /does not cross/.test(r.json?.text || '')]; };
  is('paired: a stop does not cross, from the phone or from localhost', [200, [400, true], [400, true], true],
     [localStop.status, await crossed(remoteHeaders), await crossed({}), alive(listeners[1].pid)]);
  is('paired terminal carries shell output through the home host', { status: 101, output: true }, await ws(pairTerm.json?.ticket, {}, true));
  const pairEnding = await pairOpen('term');
  await call('POST', '/api/auth/end', remoteHeaders, {});
  is('paired ticket dies with its home session', [200, 401], [pairTerm.status, await ws(pairEnding.json?.ticket)]);

  step('a different uid on Linux');
  if (process.platform === 'linux' && process.getuid() === 0) {
    // Child owns its socket AFTER setuid, while the daemon stays uid 0. The proc
    // table must select the client tuple rather than the accepted server socket.
    const script = `process.setuid(Number(process.argv[1])); const h=require('http'); h.get({hostname:process.argv[3],port:Number(process.argv[2]),path:'/api/health',headers:{host:'localhost:'+process.argv[2]}},r=>{let b='';r.on('data',d=>b+=d).on('end',()=>console.log(JSON.stringify({status:r.statusCode,local:JSON.parse(b).local_trust===true})))})`;
    const childGet = uid => new Promise((resolve, reject) => {
      const ch = spawn(process.execPath, ['-e', script, String(uid), String(port), address], { env });
      let out = ''; ch.stdout.on('data', d => out += d); ch.on('error', reject);
      ch.on('exit', n => n ? reject(new Error('uid probe failed')) : resolve(JSON.parse(out)));
    });
    is('Linux same uid trusts loopback', { status: 200, local: true }, await childGet(0));
    is('Linux different uid keeps the app lock', [{ status: 200, local: true }, { status: 401, local: false }], [await childGet(0), await childGet(65534)]);
  } else if (process.platform === 'linux') {
    rows.push('#SKIP\x1fLinux different uid\x1fuid 0 not available; different-uid sockets also measured in Docker');
  }

  // ON A MAC the same question is asked of lsof (lib/local-trust.mjs peerUids), and an ordinary
  // user's lsof sees this account's processes and no one else's. So a second account's connection
  // reads as NO MATCH: lsof lists the server's own end of it (this process, this uid) and nothing
  // else. A real second account needs an admin to create, so a stub lsof stands in for it, and the
  // same account is proven by the real one. The library rows run everywhere, against stubs; the
  // server rows on macOS, against a second scratch server whose lsof the stub replaces.
  // WATCHED GOING RED on a Mac, one break at a time, and all 17 rows red before the check existed.
  //   - the darwin check removed from localRequest: the four server rows for another account, a
  //     WebSocket from one and an unknown uid;
  //   - an unknown read as this uid: three of them, all but the root's-eye row, whose 4242 is known;
  //   - the tuple matched in the other direction: eight. The three parse rows; the two library rows
  //     whose stub lists client ends only; and both other-account rows and the WebSocket, since the
  //     server's own end is this uid in either lsof;
  //   - no timeout: the four that wait on a sleeping lsof, which never answer (the helper kills the
  //     sleeper by its pid on the way out).
  step('a different account on a Mac', 90);
  if (!dual) {
    const LT = await import(pathToFileURL(path.join(tmp, 'rt/lib/local-trust.mjs')).href);
    const me = process.getuid();
    const parse = typeof LT.clientEndUid === 'function' ? LT.clientEndUid : () => 'no Mac lookup';
    // lsof -Fpun's records: `p<pid>`, `u<uid>`, then `f<fd>` and `n<local>-><foreign>` per socket.
    const rec = (pid, uid, name) => `p${pid}\nu${uid}\nf9\nn${name}\n`;
    const t4 = { client: '127.0.0.1', clientPort: 50001, server: '127.0.0.1', serverPort: 8787 };
    const serverEnd = rec(10, me, '127.0.0.1:8787->127.0.0.1:50001');
    const clientEnd = (uid, name = '127.0.0.1:50001->127.0.0.1:8787') => rec(20, uid, name);
    is('a Mac: the client end of the tuple is the caller, and the server\'s own end of it, though it is this uid, never is',
       [me, 4242, null], [parse(serverEnd + clientEnd(me), t4), parse(serverEnd + clientEnd(4242), t4), parse(serverEnd, t4)]);
    is('a Mac: only the whole tuple is the caller: another client port and another server port are not, and [::1] is',
       [null, null, me], [parse(serverEnd + clientEnd(me, '127.0.0.1:50002->127.0.0.1:8787'), t4),
                         parse(serverEnd + clientEnd(me, '127.0.0.1:50001->127.0.0.1:9999'), t4),
                         parse(rec(20, me, '[::1]:50001->[::1]:8787'), { ...t4, client: '::1', server: '::1' })]);
    is('a Mac: a holder whose uid cannot be read, and two holders that disagree, are unknown',
       [null, null], [parse('p20\nuroot\nf9\nn127.0.0.1:50001->127.0.0.1:8787\n', t4), parse(serverEnd + clientEnd(me) + rec(30, 4242, '127.0.0.1:50001->127.0.0.1:8787'), t4)]);
    is('a Mac: a lookup is bounded at 2s or less', true, LT.PEER_UID_TIMEOUT_MS > 0 && LT.PEER_UID_TIMEOUT_MS <= 2000);

    // The lookup service, against a stub that prints what the row says and records its own pid.
    const stub = path.join(tmp, 'lab-lsof'), stubOut = path.join(tmp, 'lab-lsof.out'), stubMode = path.join(tmp, 'lab-lsof.mode'), stubCalls = path.join(tmp, 'lab-lsof.calls');
    fs.writeFileSync(stub, `#!/bin/sh\necho $$ >> '${stubCalls}'\ncase "$(cat '${stubMode}')" in\n  sleep) exec sleep 30 ;;\n  silent) exit 1 ;;\n  *) cat '${stubOut}' ;;\nesac\n`, { mode: 0o755 });
    const callsOf = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(Number); } catch { return []; } };
    const services = [];
    const service = (opts) => { if (typeof LT.peerUids !== 'function') return null; const x = LT.peerUids(opts); services.push(x); return x; };
    const lab = net.createServer(), labIn = [], labOut = [];
    lab.on('connection', (sk) => { labIn.push(sk); for (const x of services) x.accepted(sk); });
    await new Promise(r => lab.listen(0, '127.0.0.1', r));
    const labPort = lab.address().port;
    const labSocket = async () => {
      const c = net.connect(labPort, '127.0.0.1'); labOut.push(c);
      await new Promise(r => c.on('connect', r));
      return until(() => labIn.find(sk => sk.remotePort === c.localPort), 3000);
    };
    const lists = (socks, uid) => `p1\nu${uid}\n` + socks.map(sk => `f9\nn127.0.0.1:${sk.remotePort}->127.0.0.1:${labPort}\n`).join('');
    const settled = (p, ms) => p ? Promise.race([p.then(() => true), sleep(ms).then(() => false)]) : Promise.resolve(true);
    try {
      const x = service({ lsof: stub, timeout: 400 });
      const six = []; for (let i = 0; i < 6; i++) six.push(await labSocket());
      fs.writeFileSync(stubMode, 'list\n'); fs.writeFileSync(stubOut, lists(six, me));
      const c0 = callsOf(stubCalls).length;
      await Promise.all(six.map(sk => x?.lookup(sk)));
      const burst = callsOf(stubCalls).length - c0;
      is('a Mac lookup: six sockets asked at once share one lsof, each reads as this uid, and asking again asks nothing',
         [1, six.map(() => me), six.map(() => null), 1],
         [burst, six.map(sk => x?.known(sk) ?? null), six.map(sk => x ? x.lookup(sk) : 'no Mac lookup'), callsOf(stubCalls).length - c0]);
      // Unknown, each of the four ways: no lsof at all, output it cannot read, none, and past the bound.
      const unknown = async (mode) => {
        const y = service({ lsof: mode === 'missing' ? path.join(tmp, 'no-such-lsof') : stub, timeout: 400 });
        const sk = await labSocket();
        fs.writeFileSync(stubMode, `${mode}\n`);
        fs.writeFileSync(stubOut, `p1\nuroot\nf9\nn127.0.0.1:${sk.remotePort}->127.0.0.1:${labPort}\nnot lsof at all\n`);
        const t0 = Date.now(), done = await settled(y?.lookup(sk), 5000), ms = Date.now() - t0;
        return { known: y ? y.known(sk) : 'no Mac lookup', answered: done, ms };
      };
      const got = {};
      for (const mode of ['missing', 'garbage', 'silent', 'sleep']) got[mode] = await unknown(mode);
      const sleeper = callsOf(stubCalls).at(-1);
      if (sleeper) stubPids.push(sleeper);
      const gone = await until(() => !alive(sleeper), 2000);
      is('a Mac lookup: no lsof, output it cannot read, no output and an lsof past its bound are each unknown, and each is answered',
         { missing: [null, true], garbage: [null, true], silent: [null, true], sleep: [null, true] },
         Object.fromEntries(Object.entries(got).map(([k, v]) => [k, [v.known, v.answered]])));
      is('a Mac lookup past its bound is answered at the bound, not after the lsof, and that lsof is killed by its pid',
         [true, true], [got.sleep.answered && got.sleep.ms >= 350 && got.sleep.ms < 2000, !!gone]);
      // An answer is kept for the socket; an unknown is asked again on its next request.
      const z = service({ lsof: stub, timeout: 400 });
      const again = await labSocket();
      fs.writeFileSync(stubMode, 'silent\n');
      await settled(z?.lookup(again), 3000);
      fs.writeFileSync(stubMode, 'list\n'); fs.writeFileSync(stubOut, lists([again], me));
      const retry = z ? z.lookup(again) : null;
      await settled(retry, 3000);
      is('a Mac lookup: an unknown is asked again on the socket\'s next request, and the answer then is kept',
         [true, me, null], [!!retry, z?.known(again) ?? null, z ? z.lookup(again) : 'no Mac lookup']);
    } finally {
      for (const c of labOut) c.destroy();
      lab.close();
    }
  }
  if (process.platform === 'darwin' && !dual) {
    // A second scratch server, with a tailnet listener on ::1 and its localhost listener beside it,
    // as a machine on the tailnet has, and its lsof replaced by a stub whose mode each row sets:
    // the real lsof; the server's own end only, which is what an ordinary user's lsof sees of
    // another account's connection; every other process's uid read as 4242, as root's would; and
    // the three unknowns.
    const libFile = path.join(tmp, 'rt/lib/local-trust.mjs'), libText = fs.readFileSync(libFile, 'utf8');
    const macLsof = path.join(tmp, 'mac-lsof'), macMode = path.join(tmp, 'mac-lsof.mode'), macCalls = path.join(tmp, 'mac-lsof.calls');
    fs.writeFileSync(macLsof, `#!/bin/sh\necho $$ >> '${macCalls}'\ncase "$(cat '${macMode}' 2>/dev/null)" in\n` +
      `  own-end) exec /usr/sbin/lsof "$@" -a -p "$PPID" ;;\n` +
      `  other-uid) /usr/sbin/lsof "$@" | awk -v me="$PPID" '/^p/ { p = substr($0, 2) } /^u/ && p != me { print "u4242"; next } { print }' ;;\n` +
      `  garbage) printf 'p1\\nuroot\\nnnot a socket\\n' ;;\n  silent) exit 1 ;;\n  sleep) exec sleep 30 ;;\n  *) exec /usr/sbin/lsof "$@" ;;\nesac\n`, { mode: 0o755 });
    const mode = (m) => fs.writeFileSync(macMode, `${m}\n`);
    const calls = () => callsOfMac().length;
    const callsOfMac = () => { try { return fs.readFileSync(macCalls, 'utf8').trim().split('\n').filter(Boolean).map(Number); } catch { return []; } };
    const mf = net.createServer(); await new Promise(r => mf.listen(0, '127.0.0.1', r));
    const macPort = mf.address().port; await new Promise(r => mf.close(r));
    const macEnv = { ...env, GHOSTFLEET_SERVE_CONFIG: path.join(tmp, 'mac.json'), GHOSTFLEET_SERVE_AUDIT: path.join(tmp, 'mac-audit.jsonl') };
    execFileSync(process.execPath, [path.join(tmp, 'rt/bin/fleet-serve.mjs'), 'init', '--bind', '::1', '--port', String(macPort), '--rp-id', 'box.example.ts.net', '--origin', 'https://box.example.ts.net'], { env: macEnv, stdio: 'pipe', timeout: 30000 });
    const mc = JSON.parse(fs.readFileSync(macEnv.GHOSTFLEET_SERVE_CONFIG));
    mc.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
    fs.writeFileSync(macEnv.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(mc));
    // The scratch runtime's library points at the stub only while this server loads it.
    fs.writeFileSync(libFile, libText.replace("const LSOF = '/usr/sbin/lsof';", `const LSOF = ${JSON.stringify(macLsof)};`));
    mode('real');
    const macLog = fs.openSync(path.join(tmp, 'mac.log'), 'w');
    macServer = spawn(process.execPath, [path.join(tmp, 'rt/bin/fleet-serve.mjs')], { env: macEnv, stdio: ['ignore', macLog, macLog] }); fs.closeSync(macLog);
    const up = await until(() => request(`http://127.0.0.1:${macPort}`, 'GET', '/healthz').then(r => r.status === 200, () => false), 15000);
    fs.writeFileSync(libFile, libText);
    if (!up) throw new Error('the Mac scratch server never answered');
    const macOrigin = `http://localhost:${macPort}`;
    // A NEW connection for every call, unless an agent is passed: a kept socket keeps its answer.
    const fresh = (route = '/api/health', { method = 'GET', host = `localhost:${macPort}`, address: at = '127.0.0.1', extra = {}, body, agent = false, ms = 6000 } = {}) => new Promise((resolve) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const q = http.request({ host: at, port: macPort, path: route, method, agent, timeout: ms,
        headers: { host, ...(method === 'GET' ? {} : { origin: macOrigin }), ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...extra } }, (res) => {
        let b = ''; res.on('data', d => b += d); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch {} resolve({ status: res.statusCode, json: j }); });
      });
      q.on('timeout', () => { q.destroy(); resolve({ status: `no answer in ${ms / 1000}s`, json: null }); });
      q.on('error', (e) => resolve({ status: e.code || 'error', json: null }));
      if (data) q.write(data);
      q.end();
    });
    const local = async (opts) => { const r = await fresh('/api/health', opts); return [r.status, r.json?.local_trust ?? null]; };
    const termOpen = async () => { const r = await fresh('/api/term/open', { method: 'POST', body: { project: 'acme-api' } }); return [r.status, r.json?.needs ?? null, !!r.json?.ticket]; };
    const upgrade = (ticket) => new Promise((resolve) => {
      const sk = net.connect(macPort, '127.0.0.1');
      sk.setTimeout(6000, () => { sk.destroy(); resolve('no answer'); });
      sk.on('error', () => resolve('error'));
      sk.on('connect', () => sk.write(`GET /api/term/ws?ticket=${ticket || 'missing'} HTTP/1.1\r\nhost: localhost:${macPort}\r\norigin: ${macOrigin}\r\n` +
        'upgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-version: 13\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'));
      sk.once('data', (d) => { sk.destroy(); resolve(Number(String(d).split(' ')[1]) || String(d).slice(0, 40)); });
    });

    const c0 = calls();
    const mine = [await local(), await local()];
    const asked = calls() - c0;
    is('a Mac, the real lsof: this account\'s own new connections have local trust, each asked once', [[200, true], [200, true], 2], [...mine, asked]);
    const keep = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const k0 = calls();
    const kept = [await local({ agent: keep }), await local({ agent: keep }), await local({ agent: keep })];
    keep.destroy();
    is('a Mac: three requests on one kept-alive socket are asked about once', [[[200, true], [200, true], [200, true]], 1], [kept, calls() - k0]);
    const b0 = calls();
    const burst = await Promise.all(Array.from({ length: 6 }, () => local()));
    const burstCalls = calls() - b0;
    // One, and two only when a connection was accepted after the first lsof had started, which
    // that lsof could not have seen (measured: 30 bursts of 30 took one on an idle Mac).
    is('a Mac: a burst of six new connections all have local trust, and share one lsof (two at most)', [6, true], [burst.filter(r => r[1] === true).length, burstCalls >= 1 && burstCalls <= 2]);
    const n0 = calls();
    const notLocal = [await local({ address: '::1', host: 'box.example.ts.net' }), await local({ extra: { 'x-forwarded-for': '100.64.0.9' } }), await local({ extra: { 'sec-fetch-site': 'cross-site' } })];
    is('a Mac: the tailnet listener, a proxied request and another site\'s get no local trust and never start an lsof, beside a direct one that did',
       [[false, false, false], true, 0], [notLocal.map(r => r[1] === true), asked > 0, calls() - n0]);
    const ticket = (await fresh('/api/term/open', { method: 'POST', body: { project: 'acme-api' } })).json?.ticket;
    const ticket2 = (await fresh('/api/term/open', { method: 'POST', body: { project: 'acme-api' } })).json?.ticket;

    mode('own-end');
    const ordinary = [await local(), await termOpen()];
    const wsOrdinary = await upgrade(ticket);
    mode('other-uid');
    const asRoot = [await local(), await termOpen()];
    mode('real');
    const wsMine = await upgrade(ticket2);
    is('a Mac: another account\'s connection, as an ordinary user\'s lsof sees it (only the server\'s own end, this uid), gets the passkey lock, beside this account\'s',
       [[200, true], [401, null], [401, 'passkey', false]], [mine[0], ...ordinary]);
    is('a Mac: another account\'s connection, as root\'s lsof would see it (its client end uid 4242), gets the passkey lock',
       [[401, null], [401, 'passkey', false]], asRoot);
    is('a Mac: a local terminal ticket upgrades on this account\'s connection and not on another account\'s', [101, 403], [wsMine, wsOrdinary]);

    const unknowns = {};
    fs.renameSync(macLsof, macLsof + '.away');
    unknowns.missing = await local();
    fs.renameSync(macLsof + '.away', macLsof);
    for (const m of ['garbage', 'silent']) { mode(m); unknowns[m] = await local(); }
    mode('sleep');
    const t0 = Date.now();
    unknowns.sleep = await local();
    const waited = Date.now() - t0;
    const sleeper = callsOfMac().at(-1);
    if (sleeper) stubPids.push(sleeper);
    const gone = !!sleeper && await until(() => !alive(sleeper), 3000);
    mode('real');
    unknowns.then = await local();
    is('a Mac: an unknown uid is the passkey lock: no lsof, output it cannot read, no output, and an lsof past its bound; and then the real one trusts this account again',
       { missing: [401, null], garbage: [401, null], silent: [401, null], sleep: [401, null], then: [200, true] }, unknowns);
    is('a Mac: a request whose lsof is past its bound is answered within 2s, and that lsof was asked and is killed by its pid', [true, true], [waited < 2900, gone]);
  } else if (!dual) {
    // Not applicable, never a skip: a skip names something the MACHINE is missing (run.sh's
    // SKIP_ENV), and a Linux box is missing nothing. Whether this is a Mac is process.platform,
    // which nothing in the code under test can change, and the library rows above ran regardless.
    const p = process.platform;
    rows.push(`#NA\x1fa different account on a Mac, through fleet-serve\x1fthe lsof lookup is the darwin branch of localRequest; this platform is ${p}${p === 'linux' ? ', whose branch the Linux uid rows test' : ''}`);
  }


  // Exercise only the installer's setting function, never the installer itself.
  step('the installer\'s default');
  const installFn = fs.readFileSync(path.join(tmp, 'rt/install.sh'), 'utf8').match(/^local_trust_default\(\) \{[\s\S]*?^\}/m)?.[0] || '';
  const installHome = path.join(tmp, 'install-home'); fs.mkdirSync(installHome);
  const installSetting = path.join(installHome, '.config/ghostfleet/local-trust');
  const runDefault = () => { try { execFileSync('bash', ['-c', installFn + '\nlocal_trust_default'], { env: { ...env, HOME: installHome }, stdio: 'pipe', timeout: 10000 }); return true; } catch { return false; } };
  const installed = runDefault();
  is('installer enables local trust on a new machine', true, installed && fs.readFileSync(installSetting, 'utf8').trim() === 'on');
  fs.mkdirSync(path.dirname(installSetting), { recursive: true }); fs.writeFileSync(installSetting, 'off\n');
  is('installer preserves an existing off choice', [true, 'off'], [runDefault(), fs.readFileSync(installSetting, 'utf8').trim()]);

  if (!process.env.LOCAL_TRUST_NO_BROWSER) {
  step('launching the browser');
  browser = await launch({ width: 1280, height: 800, scale: 1, mobile: false });
  await browser.call('Network.enable');
  await browser.call('Network.setBypassServiceWorker', { bypass: true });
  // A PAGE OF ANOTHER SITE, in a real browser, before the app has run: its image and its no-cors
  // fetch of a GET that makes something (the push key, made on the first ask) are sent with no
  // Origin, and made nothing.
  step('a page of another site, in the browser', 90);
  const pushKey = () => !!JSON.parse(fs.readFileSync(env.GHOSTFLEET_SERVE_CONFIG, 'utf8')).push?.vapid;
  const keyBefore = pushKey();
  elsewhere = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' });
    r.end(`<img src="${origin}/api/push/key?img"><script>fetch('${origin}/api/push/key?fetch', { mode: 'no-cors' }).then(() => { document.title = 'sent'; }, () => { document.title = 'sent'; })</script>`); });
  await new Promise(r => elsewhere.listen(0, '127.0.0.1', r));
  await browser.call('Page.navigate', { url: `http://127.0.0.1:${elsewhere.address().port}/` });
  const sent = await until(() => browser.evaluate(() => document.title === 'sent'));
  await sleep(500);
  elsewhere.close(); elsewhere.closeAllConnections?.();
  is('a page of another site that asks this server for something by an image and a no-cors fetch, with no Origin: neither is done in the owner\'s name',
     [false, true, false], [keyBefore, !!sent, pushKey()]);
  step('the app at 1280 on localhost', 90);
  await browser.call('Page.navigate', { url: origin });
  const app = await until(() => browser.evaluate(() => !!document.querySelector('.app')));
  is('1280 localhost opens straight into the app', true, !!app);
  is('1280 localhost has no lock', true, await browser.evaluate(() => !document.querySelector('.auth-card')));
  const shot = async name => {
    if (!process.env.LOCAL_TRUST_SHOTS) return;
    fs.mkdirSync(process.env.LOCAL_TRUST_SHOTS, { recursive: true });
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(process.env.LOCAL_TRUST_SHOTS, name + '.png'), Buffer.from(data, 'base64'));
  };
  await until(() => browser.evaluate(() => [...document.querySelectorAll('.side .nav')].some(n => n.textContent.includes('acme-api'))));
  await sleep(400);
  await shot('local-app');
  step('Settings and the Terminal tab', 90);
  await browser.evaluate(() => { location.hash = '#/settings'; });
  await sleep(500);
  is('settings has no terminal switch', [true, false], [!!app, await browser.evaluate(() => [...document.querySelectorAll('.main h2')].some(n => n.textContent.trim() === 'Terminal'))]);
  await browser.evaluate(() => { location.hash = '#/p/acme-api/term'; });
  const terminal = await until(() => browser.evaluate(() => !!document.querySelector('.xterm-screen')));
  is('1280 localhost Terminal tab opens without passkey', true, !!terminal);
  await sleep(400);
  await until(() => browser.evaluate(() => !document.querySelector('.main > p.muted')?.textContent.includes('Loading')));
  await shot('local-terminal');
  }
} catch (e) {
  if (process.env.LOCAL_TRUST_SHOTS) {
    fs.mkdirSync(process.env.LOCAL_TRUST_SHOTS, { recursive: true });
    for (const f of ['server.log', 'peer.log']) if (fs.existsSync(path.join(tmp, f))) fs.copyFileSync(path.join(tmp, f), path.join(process.env.LOCAL_TRUST_SHOTS, f));
  }
  if (/no chrome:/.test(String(e))) rows.push('#SKIP\x1fLocal trust browser proof\x1fno chrome installed');
  else is('local-trust helper ran to completion', '', `${at}: ${String(e.stack || e).split('\n').slice(0, 2).join(' ')}`);
} finally {
  step('stopping what the helper started', 60);
  for (const l of listeners) try { l.ch.kill('SIGTERM'); } catch {}
  try { elsewhere?.close(); elsewhere?.closeAllConnections?.(); } catch {}
  try { await browser?.close(); } catch {}
  if (peerServer && peerServer.exitCode === null) { peerServer.kill('SIGTERM'); await new Promise(r => peerServer.once('exit', r)); }
  if (macServer && macServer.exitCode === null) { macServer.kill('SIGTERM'); await new Promise(r => macServer.once('exit', r)); }
  for (const pid of stubPids) try { process.kill(pid, 'SIGKILL'); } catch {}
  if (server && server.exitCode === null) { server.kill('SIGTERM'); await new Promise(r => server.once('exit', r)); }
  killTmux();
  rmDir(tmp);
}
finish(0);
