#!/usr/bin/env node
// ee/ghosts-team/test/one-space.mjs: one real space on this computer, joined to a relay of its
// own, for trying a phone against it. Under the ghostfleet Team License (ee/LICENSE).
//
//   node ee/ghosts-team/test/one-space.mjs up [--name one] [--port 8891] [--client <origin>] [--image <id>]
//   node ee/ghosts-team/test/one-space.mjs link [<person's name>]   a five-minute link for one phone
//   node ee/ghosts-team/test/one-space.mjs gate GET /gate/relay     any call the Team server makes
//   node ee/ghosts-team/test/one-space.mjs gate POST /gate/login/start '{}'
//   node ee/ghosts-team/test/one-space.mjs phone                    pairs a phone made of code, and reads /api/ghosts
//   node ee/ghosts-team/test/one-space.mjs down                     removes all of it, the ghosts in it too
//
// THE FLAGS ARE THE PROVISIONER'S (provisioner/spec.mjs), changed only where this computer is not
// the server, and each change is said when it starts: without gVisor here the plain runtime is
// used, so this shows that a space works, never that it is closed. isolation-rig.sh shows that.
//
// THE RELAY SHARES THE SPACE'S NETWORK, published on 127.0.0.1:<port>. A relay has one address, which
// the machine signs and the phone's link carries, so it has to be the same from inside the space
// and from a phone on this computer; "localhost" is, when the two are one network.
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from '../provisioner/spec.mjs';
import { DEFAULT_CLIENT_ORIGIN } from '../../../lib/relay/join-code.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const LABEL = 'ghostfleet.test=one-space';
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const name = flag('name', 'one'), port = Number(flag('port', 8891)), client = flag('client', DEFAULT_CLIENT_ORIGIN), wantImage = flag('image', '');
const [cmd, ...rest] = argv;
const id = `try-${name}`, uid = S.UID_MIN, n = S.names(id, uid), relay = `gfc-${id}-relay`;
const relayAt = `http://127.0.0.1:${port}/relay`;
const TOKEN = 'a1'.repeat(32);          // only ever published on this computer's own loopback
const docker = (args, o = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...o }).trim();
const quiet = (args) => spawnSync('docker', args, { stdio: 'ignore' }).status === 0;
const die = (s) => { console.error(`one-space: ${s}`); process.exit(1); };
const until = async (what, fn, ms = 60000) => { const end = Date.now() + ms; for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() > end) die(`${what} did not come up; docker logs ${n.container}`); await new Promise((r) => setTimeout(r, 200)); } };
const gate = async (method, p, body) => {
  const at = docker(['port', n.container, '8790/tcp']).split('\n')[0];
  const r = await fetch(`http://${at}${p}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

async function up() {
  if (quiet(['container', 'inspect', n.container])) die(`${n.container} is there already: ${path.basename(process.argv[1])} down`);
  let image = wantImage;
  if (!image) {
    if (!quiet(['image', 'inspect', 'ghostfleet-space:local'])) {
      console.log('building the space image (about a minute and a half)');
      execFileSync(path.join(ROOT, 'ee/ghosts-team/space/build.sh'), { stdio: ['ignore', 'ignore', 'inherit'] });
    }
    image = docker(['image', 'inspect', '--format', '{{.Id}}', 'ghostfleet-space:local']);
  }
  image = docker(['image', 'inspect', '--format', '{{.Id}}', image]);
  const gvisor = Object.keys(JSON.parse(docker(['info', '--format', '{{json .Runtimes}}']))).includes(S.RUNTIME);
  if (!gvisor) console.log(`no gVisor here: ${name} runs on the plain runtime. That shows a space working, not a space closed.`);
  const t0 = Date.now();
  docker(['network', 'create', '--label', LABEL, n.network]);
  docker([...S.volumeCreate(id, uid).slice(0, -1), '--label', LABEL, n.volume]);
  docker(S.volumeInit(id, uid, image));
  const run = S.containerRun(id, uid, image, TOKEN);
  const cut = (a, count) => { const i = run.findIndex((x) => x === a || (a instanceof RegExp && a.test(x))); if (i < 0) die(`spec.mjs no longer has ${a}`); run.splice(i, count); };
  if (!gvisor) { cut('--runtime', 2); run.splice(run.findIndex((x) => x.includes(S.RESOLV)) - 1, 2); }
  run[run.indexOf('--restart') + 1] = 'no';
  run.splice(1, 0, '--label', LABEL, '--publish', '127.0.0.1::8790', '--publish', `127.0.0.1:${port}:${port}`);
  docker(run);
  // The image has node and the runtime's lib/; the relay itself is read from this checkout.
  docker(['run', '--detach', '--name', relay, '--label', LABEL, '--network', `container:${n.container}`, '--user', '65534:65534',
    '--cap-drop', 'ALL', '--read-only', '--tmpfs', '/data:mode=1777', '--mount', `type=bind,src=${ROOT},dst=/repo,readonly`,
    '--entrypoint', 'node', image, '/repo/ee/relay/server.mjs', '--url', relayAt, '--data', '/data', '--port', String(port), '--bind', '0.0.0.0']);
  await until('the gate', async () => (await gate('GET', '/api/health')).status === 200);
  console.log(`the space answers after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const invite = await until('the relay', () => docker(['exec', relay, 'node', '/repo/ee/relay/admin.mjs', '--data', '/data', 'invite', '--label', name,
    '--url', relayAt, '--client', client]).match(/^\s*(eyJ[A-Za-z0-9_-]{100,})\s*$/m)?.[1]);
  const j = await gate('POST', '/gate/relay/join', { code: invite });
  if (j.status !== 200) die(`it did not join the relay: ${JSON.stringify(j.json)}`);
  await until('the link to the relay', async () => (await gate('GET', '/gate/relay')).json.up);
  console.log(`on its relay, ${relayAt}, after ${((Date.now() - t0) / 1000).toFixed(1)} s. Phones open ${client}.`);
}

async function phone() {
  const { TestPhone } = await import('../../../test/helpers/relay-phone.mjs');
  const { json } = await gate('POST', '/gate/relay/pair', { name });
  const L = TestPhone.parseLink(json.link), origin = new URL(json.link).origin;
  const p = await TestPhone.create({ rpId: new URL(origin).hostname, origin });
  const relayUrl = L.relay.includes('://') ? L.relay : `https://${L.relay}`;
  const t = await p.connect({ relayUrl, machine: L.machine, pin: L.pin, code: L.code });
  const done = await t.pair('a phone made of code');
  const g = await t.request('GET', '/api/ghosts');
  console.log(`paired: ${done.t}; /api/ghosts through the relay: ${g.status}, ${g.json?.ghosts?.length ?? '?'} ghosts, browser_here: ${g.json?.browser_here}`);
  console.log(JSON.stringify((await gate('GET', '/gate/relay')).json));
  t.close();
}

function down() {
  for (const c of [relay, n.container]) quiet(['rm', '--force', '--volumes', c]);
  quiet(['network', 'rm', n.network]); quiet(['volume', 'rm', n.volume]);
  console.log(`${name} is gone, with what was in it. The image stays: docker image rm ghostfleet-space:local`);
}

if (cmd === 'up') await up();
else if (cmd === 'link') { const r = await gate('POST', '/gate/relay/pair', { name: rest.join(' ') || name }); if (!r.json?.link) die(JSON.stringify(r.json)); console.log(r.json.link); }
else if (cmd === 'gate' && rest.length >= 2) { const r = await gate(rest[0], rest[1], rest[2] ? JSON.parse(rest[2]) : undefined); console.log(r.status, JSON.stringify(r.json)); }
else if (cmd === 'phone') await phone();
else if (cmd === 'down') down();
else { console.error('usage: one-space.mjs up [--name n] [--port p] [--client origin] [--image id] | link [person] | gate <METHOD> <path> [json] | phone | down'); process.exit(2); }
process.exit(0);
