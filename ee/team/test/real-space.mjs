#!/usr/bin/env node
// ee/team/test/real-space.mjs — the hosted server on this computer, with REAL spaces: the Team server,
// the provisioner, the relay and its door, and Docker making one container for each person who
// comes in. For trying the phone app's "I have no computer" against, and for seeing with one's
// own eyes what the fakes of the rows only say. Under the ghostfleet Team License (ee/LICENSE).
//
//   node ee/team/test/real-space.mjs up   [--port 8871] [--image <tag or id>]   until Ctrl-C, which removes it all
//   node ee/team/test/real-space.mjs code <label> [--people N]                  a code, while it is up
//   node ee/team/test/real-space.mjs walk                                       a phone made of code signs up,
//                                      reaches Claude's sign-in in its own space, and deletes itself
//
// WHAT IS NOT AS ON THE SERVER, and nothing else: no gVisor and no firewall table where this computer
// has neither, so it shows that a space works and never that it is closed (isolation-rig.sh shows
// that); gates are published on loopback, since a Mac cannot reach a container's own address;
// and the relay is plain http under a name both sides can use, relay.localhost: this computer
// reads that as itself, and a space is told that it is the host.
import { spawn, execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from '../../ghosts-team/provisioner/spec.mjs';
import { createProvisioner } from '../../ghosts-team/provisioner/provisioner.mjs';
import { DEFAULT_CLIENT_ORIGIN } from '../../../lib/relay/join-code.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const port = Number(flag('port', 8871)), image = flag('image', 'ghostfleet-space:local');
const BASE = `/tmp/gf-real-space-${port}`;          // short: a unix socket's path may have 104 bytes
const at = (f) => path.join(BASE, f);
const relayPort = port + 1, relayUrl = `http://relay.localhost:${relayPort}/relay`, origin = `http://localhost:${port}`;
const docker = (args) => new Promise((ok, no) => execFile('docker', args, { maxBuffer: 1 << 22, timeout: 180000 }, (e, out, err) => (e ? no(Object.assign(new Error(String(err || e.message).trim().slice(0, 300)), { runtime: true })) : ok(String(out).trim()))));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, GFW_SPACES: '1', GFW_DATA: at('team'), GFW_PORT: String(port), GFW_BIND: '127.0.0.1', GFW_HOSTS: '10.0.2.2', GFW_PUBLIC_ORIGIN: origin, GFW_MODE: '',
  GFW_HOSTED: '1', GFW_TRIAL: '1', GFW_CONTACT: 'mailto:hello@acme.example',
  HOME: at('home'), GHOSTFLEET_HOME: ROOT, GFW_PROVISIONER_SOCKET: at('prov.sock'), GFW_PROVISIONER_TOKEN_FILE: at('prov.token'),
  GFW_RELAY_SOCKET: at('door.sock'), GFW_RELAY_TOKEN_FILE: at('door.token'),
  GFR_URL: relayUrl, GFR_DATA: at('relay'), GFR_PORT: String(relayPort), GFR_DOOR_SOCKET: at('door.sock'), GFR_DOOR_TOKEN_FILE: at('door.token'), GFR_CLIENT: DEFAULT_CLIENT_ORIGIN };
for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'TMUX', 'TMUX_PANE']) delete env[k];

async function up() {
  if (fs.existsSync(BASE)) throw new Error(`${BASE} is there: another one is up, or one ended badly. Stop it first, or remove that folder.`);
  for (const d of ['team', 'home', 'relay', 'prov']) fs.mkdirSync(at(d), { recursive: true, mode: 0o700 });
  for (const f of ['prov.token', 'door.token']) fs.writeFileSync(at(f), crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const id = execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', image], { encoding: 'utf8' }).trim();
  const gvisor = Object.keys(JSON.parse(await docker(['info', '--format', '{{json .Runtimes}}']))).includes(S.RUNTIME);
  // The provisioner's own argv, with what this computer lacks taken out and what it needs put in.
  const here = (args) => {
    if (args[0] !== 'run' || !args.includes('--detach')) return args;
    const a = [...args], cut = (x) => { const i = a.findIndex((y) => y === x || (x instanceof RegExp && x.test(y))); if (i >= 0) a.splice(x instanceof RegExp ? i - 1 : i, 2); };
    if (!gvisor) { cut('--runtime'); cut(/dst=\/etc\/resolv\.conf/); }
    a[a.indexOf('--restart') + 1] = 'no';
    a.splice(1, 0, '--publish', `127.0.0.1::${S.GATE_PORT}`, '--add-host', 'relay.localhost:host-gateway');
    return a;
  };
  // Uids of its own, high in the range: a bridge is named by the uid, and somebody else on this
  // computer may be trying a space too.
  fs.writeFileSync(at('prov/spaces.json'), JSON.stringify({ nextUid: S.UID_MIN + 500 + (port % 400), spaces: {} }));
  const prov = createProvisioner({ socket: at('prov.sock'), tokenFile: at('prov.token'), stateDir: at('prov'), docker: 'docker', image: id, limits: S.checkLimits(), disk: null, subnets: `10.${200 + (port % 50)}.0.0/16` },
    { token: Buffer.from(fs.readFileSync(at('prov.token'))), runtime: (args) => docker(here(args)) });
  let line = Promise.resolve();
  const door = http.createServer((req, res) => {
    const m = /^\/v1\/spaces(?:\/([^/]+)(?:\/([a-z]+))?)?$/.exec(req.url), verb = m?.[2] || (m?.[1] ? 'status' : 'list');
    line = line.then(async () => {
      let r;
      try {
        r = await prov.verbs[verb](m[1]);
        if (r.json.address !== undefined && r.json.state === 'running') r = { ...r, json: { ...r.json, address: (await docker(['port', S.names(m[1], S.UID_MIN).container, `${S.GATE_PORT}/tcp`])).split('\n')[0] } };
      } catch (e) { if (!e.status) console.error(`provisioner: ${verb}: ${e.message}`); r = { status: e.status || 500, json: { ok: false, text: e.message } }; }
      res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r.json));
    });
  });
  await new Promise((r) => door.listen(at('prov.sock'), r));
  const kids = [];
  const run = (file, ...args) => { const c = spawn(process.execPath, [path.join(ROOT, file), ...args], { env, stdio: ['ignore', fs.openSync(at('log'), 'a'), fs.openSync(at('log'), 'a')] }); kids.push(c); c.once('exit', (code) => { if (!ending) { console.error(`${file} ended (${code}); see ${at('log')}`); end(1); } }); return c; };
  let ending = false;
  async function end(code = 0) {
    if (ending) return; ending = true;
    for (const c of kids) if (c.exitCode === null) { const gone = once(c, 'exit'); c.kill('SIGTERM'); await gone; }
    for (const sid of Object.keys(prov.state().spaces)) await prov.verbs.delete(sid).catch((e) => console.error(`${sid}: ${e.message}`));
    door.close(); fs.rmSync(BASE, { recursive: true, force: true });
    console.log('gone, with every space it made'); process.exit(code);
  }
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => end());
  run('ee/relay/server.mjs'); run('ee/relay/door.mjs'); run('ee/team/server/index.mjs');
  for (let i = 0; ; i++) { try { if ((await fetch(`${origin}/api/health`)).ok) break; } catch {} if (i > 100) { console.error(fs.readFileSync(at('log'), 'utf8')); await end(1); } await wait(100); }
  if (!gvisor) console.log(`no ${S.RUNTIME} here: spaces run on the plain runtime. That shows them working, not closed.`);
  console.log(`up. The app's server is ${origin} (from an Android emulator, http://10.0.2.2:${port}); the relay is ${relayUrl}; the log is ${at('log')}.`);
}

const admin = (...args) => new Promise((ok, no) => execFile(process.execPath, [path.join(ROOT, 'ee/team/server/admin-cli.mjs'), ...args], { env }, (e, out, err) => (e ? no(new Error(String(err || e.message))) : ok(String(out)))));
const code = async (...args) => { const out = await admin('make-code', ...args); return out.trim().split('\n')[1]; };

async function walk() {
  const { TestPhone } = await import('../../../test/helpers/relay-phone.mjs');
  const claim = crypto.randomBytes(32).toString('base64url'), t0 = Date.now(), sec = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
  const ask = async (verb, b) => { const r = await fetch(`${origin}/api/app/${verb}`, { method: 'POST', headers: { 'X-GFW': '1' }, body: JSON.stringify({ v: 1, claim, ...b }) }); return { status: r.status, ...(await r.json()) }; };
  const c = await code('a walk');
  let r;
  for (;;) { r = await ask('start', { code: c, name: 'José Walk', lang: 'es' }); if (r.status !== 202) break; if (Date.now() - t0 > 60000) throw new Error('no space after a minute; the log and the window of `up` say why'); await wait(r.again * 1000); }
  if (r.state !== 'ready') throw new Error(`start: ${JSON.stringify(r)}`);
  console.log(`${sec()}  ready: a link for ${r.name}, good for ${r.until - Math.floor(Date.now() / 1000)} s`);
  const L = TestPhone.parseLink(r.link), page = new URL(r.link).origin;
  const p = await TestPhone.create({ rpId: new URL(page).hostname, origin: page });
  const tun = await p.connect({ relayUrl: L.relay.includes('://') ? L.relay : `http://${L.relay}`, machine: L.machine, pin: L.pin, code: L.code });
  console.log(`${sec()}  paired: ${(await tun.pair('a phone made of code')).t}`);
  const g = await tun.request('GET', '/api/ghosts');
  console.log(`${sec()}  /api/ghosts: ${g.status}, ${g.json?.ghosts?.length} ghosts; /api/space: ${(await tun.request('GET', '/api/space')).status}`);
  const was = await tun.request('GET', '/api/ghosts/claude');
  console.log(`${sec()}  Claude in the space, before: ${was.status} ${was.text.slice(0, 200)}`);
  // As the app does it (claude-sign-in): the sign-in is started, Anthropic's page opens in the phone's
  // browser, and the code it shows goes to the program behind a fresh touch of the passkey.
  const open = await tun.request('POST', '/api/ghosts/signin', { body: {}, ms: 60000 });
  const page2 = open.json?.url ? new URL(open.json.url) : null;
  console.log(`${sec()}  its sign-in opened: ${open.status}, ${page2 ? `${page2.origin}${page2.pathname}, ${open.json.url.length} characters` : open.text.slice(0, 300)}`);
  if (open.json?.id) {
    const ch = (await tun.request('GET', '/api/auth/challenge')).json.challenge, k = p.passkey.getResult(ch), b64 = (x) => Buffer.from(x).toString('base64url');
    const touch = JSON.stringify({ purpose: 'finish login', id: b64(k.rawId), client_data: b64(k.clientDataJSON), authenticator_data: b64(k.authenticatorData), signature: b64(k.signature) });
    const bad = await tun.request('POST', '/api/verb', { ms: 60000, headers: { 'x-fleet-assertion': touch }, body: { tool: 'fleet_account_login_finish', args: { id: open.json.id, project: open.json.project, code: 'made-up-code#made-up-state' } } });
    console.log(`${sec()}  a made-up code, given to the program itself: ${bad.status} ${bad.text.slice(0, 300)}`);
    console.log(`${sec()}  Claude in the space, after: ${(await tun.request('GET', '/api/ghosts/claude')).text.slice(0, 200)}`);
  }
  console.log(`${sec()}  state: ${JSON.stringify(await ask('state', {}))}`);
  const link = await ask('browser', {}), look = await fetch(`${origin}/api/code/look`, { method: 'POST', headers: { 'X-GFW': '1' }, body: JSON.stringify({ code: String(link.url).split('#')[1] }) });
  console.log(`${sec()}  a link for a browser: ${link.status}, ${link.left} s; the page that opens it says: ${(await look.text()).replace(/"ticket":"[^"]*"/, '"ticket":"…"')}`);
  tun.close();
  await wait(4000);
  // Whose it is, read now: after the delete nothing here can say.
  const id = JSON.parse(fs.readFileSync(at('team/real/users.json'), 'utf8')).users.findLast((u) => u.name === 'José Walk').id;
  const mine = async () => (await Promise.all([['ps', '-a'], ['volume', 'ls'], ['network', 'ls']].map((a) => docker([...a, '--filter', `label=ghostfleet.space=${id}`, '--format', '{{.}}'])))).filter(Boolean).length;
  const kept = () => execFileSync('grep', ['-rlE', `${id}|José`, at('team'), at('relay/relay.json')], { encoding: 'utf8' }).trim();
  console.log(`${sec()}  before it goes, ${id}: ${await mine()} of container, volume and network`);
  console.log(`${sec()}  delete: ${JSON.stringify(await ask('delete', { confirm: true }))}`);
  await wait(500);
  let files = ''; try { files = kept(); } catch { }        // grep found nothing
  console.log(`${sec()}  left behind: ${await mine()} of container, volume and network; files that still name them: ${files || 'none'}; machines on the relay: ${Object.keys(JSON.parse(fs.readFileSync(at('relay/relay.json'), 'utf8')).machines).length}`);
}

const [cmd, ...rest] = argv;
try {
  if (cmd === 'up') await up();
  else if (cmd === 'code' && rest.length) console.log(await code(...rest));
  else if (cmd === 'walk') { await walk(); process.exit(0); }
  else { console.error('usage: real-space.mjs up [--port n] [--image tag] | code <label> | walk'); process.exit(2); }
} catch (e) { console.error(`real-space: ${e.message}`); process.exit(1); }
