// The provisioner's rows: what it refuses, what it writes down, and the one `docker run` it
// will ever build. Runs against a recording fake docker (fake-docker.mjs), through the real
// socket, the real token check and the real execFile path.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createProvisioner, knock, listen, loadConfig, loadToken } from '../provisioner/provisioner.mjs';
import { createClient } from '../provisioner/client.mjs';
import * as S from '../provisioner/spec.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMAGE = `ghostfleet-space@sha256:${'ab'.repeat(32)}`;
const TOKEN = 'c0ffee'.repeat(10) + 'beef';
let dir, cfg, server, client, prov;

const dockerLog = () => { try { return fs.readFileSync(path.join(dir, 'bin', 'docker.log'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const clearDocker = () => fs.rmSync(path.join(dir, 'bin', 'docker.log'), { force: true });
// THE LIMIT IS SHORT FOR THE CALLS THE FAKE HOLDS FOR EVER, AND FOR NO OTHER. Short for all of them, it also ended calls
// that were only slow to start: on a busy machine a `network create` took longer than 400 ms, "gave no answer", and a
// row about something else was red. The rule is the fake's own (`dead`, fake-docker.mjs).
//   `asked` is what the provisioner asked for, noted as it asks. A held call can be ended before the fake has written
// it down, so what was asked of a dead space is read here and not in the fake's log.
function onlyHeld(ms) {
  const asked = [], dead = () => { try { return fs.readFileSync(path.join(dir, 'bin', 'dead'), 'utf8'); } catch { return ''; } };
  return { asked, most: (args) => { asked.push(args); return args[0] !== 'ps' && dead() && args.includes(dead()) ? ms : Infinity; } };
}
const audit = () => fs.readFileSync(path.join(dir, 'state', 'audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
// A raw request, for the shapes the client refuses to send.
function raw(method, p, { token = TOKEN, body, authorization } = {}) {
  return new Promise((resolve, reject) => {
    const headers = authorization ? { Authorization: authorization } : token === null ? {} : { Authorization: `Bearer ${token}` };
    const req = http.request({ socketPath: cfg.socket, path: p, method, headers }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || 'null') }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

before(async () => {
  // Short: a unix socket path has a ~104-byte limit on macOS.
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gfp-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  // The provisioner runs docker with PATH=/usr/bin:/bin and nothing else, so the fake is a
  // sh shim that names node by its absolute path.
  fs.copyFileSync(path.join(HERE, 'fake-docker.mjs'), path.join(dir, 'bin', 'fake-docker.mjs'));
  fs.writeFileSync(path.join(dir, 'bin', 'docker'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(dir, 'bin', 'fake-docker.mjs')}' "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'token'), TOKEN + '\n', { mode: 0o440 });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    socket: path.join(dir, 'p.sock'), tokenFile: path.join(dir, 'token'), stateDir: path.join(dir, 'state'),
    docker: path.join(dir, 'bin', 'docker'), image: IMAGE,
  }));
  cfg = loadConfig(path.join(dir, 'config.json'));
  prov = createProvisioner(cfg, { token: loadToken(cfg.tokenFile) });
  server = await listen(cfg, prov);
  client = createClient({ socket: cfg.socket, tokenFile: cfg.tokenFile });
});
after(() => { server?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the fake docker runs under the scrubbed PATH (or every row below proves nothing)', async () => {
  clearDocker();
  const r = await client.call('create', 'probe');
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.ok(dockerLog().length >= 4, 'the fake recorded the create');
  await client.call('delete', 'probe');
});

test('it listens on its socket alone, mode 0660, and on no TCP port', () => {
  assert.equal(typeof server.address(), 'string');
  assert.equal(fs.statSync(cfg.socket).mode & 0o777, 0o660);
});

test('an unknown id is refused for every verb but create, and docker is never called', async () => {
  clearDocker();
  for (const verb of ['start', 'stop', 'archive', 'delete', 'status']) {
    const r = await client.call(verb, 'nobody');
    assert.equal(r.status, 404, `${verb}: ${JSON.stringify(r.json)}`);
  }
  assert.deepEqual(dockerLog(), []);
});

test('an id with path characters, capitals, spaces or too many characters is refused before docker', async () => {
  clearDocker();
  const n0 = audit().length;
  const bad = ['..', '..%2F..%2Fetc', 'a%2Fb', 'Ana', 'a.b', 'a_b', '-a', 'a-', '%20a', 'a'.repeat(33), 'a%00b', '%2e%2e'];
  for (const id of bad) {
    const r = await raw('POST', `/v1/spaces/${id}/create`);
    assert.ok(r.status === 400 || r.status === 404, `${id} answered ${r.status}`);
    assert.equal(r.json.ok, false);
  }
  for (const p of ['/v1/spaces/a/b/create', '/v1/spaces/../../x/create', '/v1/spaces/a/create?image=evil']) {
    const r = await raw('POST', p);
    assert.ok(r.status >= 400 && r.status < 500, `${p} answered ${r.status}`);
  }
  // The client refuses them on its own side too.
  await assert.rejects(client.call('create', '../x'), /not a space id/);
  assert.deepEqual(dockerLog(), [], 'docker was never reached');
  assert.equal(audit().length - n0, bad.length + 3, 'one audit line per refused call');
});

test('a second create for the same id is refused with 409, without touching docker', async () => {
  assert.equal((await client.call('create', 'ana')).status, 201);
  clearDocker();
  const r = await client.call('create', 'ana');
  assert.equal(r.status, 409);
  assert.deepEqual(dockerLog(), []);
});

test('two creates for one id at the same moment make one space, and two for two ids take two uids', async () => {
  const p = createProvisioner({ ...cfg, stateDir: fs.mkdtempSync(path.join(dir, 'race-')) }, { token: loadToken(cfg.tokenFile) });
  const sock = path.join(dir, 'race.s'), srv = await listen({ ...cfg, socket: sock }, p), c = createClient({ socket: sock, tokenFile: cfg.tokenFile });
  try {
    clearDocker(); assert.deepEqual((await Promise.all([c.call('create', 'max'), c.call('create', 'max')])).map((r) => r.status).sort(), [201, 409]);
    assert.equal(dockerLog().filter((a) => a[0] === 'run' && a.includes('--detach')).length, 1);
    const two = await Promise.all([c.call('create', 'nia'), c.call('create', 'oto')]); assert.equal(new Set(two.map((r) => r.json.uid)).size, 2);
  } finally { srv.close(); }
});

test('no token, a wrong token or a token of the wrong length is refused with 401', async () => {
  clearDocker();
  for (const token of [null, '', 'x', TOKEN.slice(0, -1) + '0', TOKEN + '0']) {
    const r = await raw('POST', '/v1/spaces/ben/create', { token });
    assert.equal(r.status, 401, `token ${token === null ? 'absent' : token.length}`);
  }
  // The right token without the scheme, or under another one, is not a token.
  for (const authorization of [TOKEN, `Basic ${TOKEN}`, `bearer ${TOKEN}`, `Bearer  ${TOKEN}`])
    assert.equal((await raw('POST', '/v1/spaces/ben/create', { authorization })).status, 401, authorization.slice(0, 8));
  const r = await raw('GET', '/v1/spaces/ana', { token: null });
  assert.equal(r.status, 401);
  assert.equal(r.json.gateToken, undefined, 'a refused status leaks nothing');
  assert.deepEqual(dockerLog(), []);
});

test('a body of any kind is refused: a request names an id and a verb, nothing else', async () => {
  clearDocker();
  for (const body of ['{"image":"evil:latest"}', '{"args":["--privileged"]}', 'x', '{"mount":"/:/host"}']) {
    const r = await raw('POST', '/v1/spaces/ben/create', { body });
    assert.equal(r.status, 400, body);
  }
  assert.deepEqual(dockerLog(), []);
  assert.equal((await raw('POST', '/v1/spaces/ben/create', { body: '{}' })).status, 201);
});

test('the wrong method for a verb is refused', async () => {
  assert.equal((await raw('GET', '/v1/spaces/ana/delete')).status, 405);
  assert.equal((await raw('POST', '/v1/spaces/ana')).status, 405);
  assert.equal((await raw('DELETE', '/v1/spaces/ana')).status, 405);
});

test('every call leaves exactly one audit line, and no line carries a token', async () => {
  const n0 = audit().length;
  const calls = [['status', 'ana'], ['stop', 'ana'], ['start', 'ana'], ['list'], ['status', 'zed']];
  for (const [v, id] of calls) await client.call(v, id);
  await raw('POST', '/v1/spaces/ana/create', { token: 'nope' });
  const rows = audit();
  assert.equal(rows.length - n0, calls.length + 1);
  const text = fs.readFileSync(path.join(dir, 'state', 'audit.jsonl'), 'utf8');
  assert.ok(!text.includes(TOKEN), 'the provisioner token is in no audit line');
  for (const rec of Object.values(prov.state().spaces)) assert.ok(!text.includes(rec.token), 'no gate token in the audit log');
  for (const row of rows) assert.deepEqual(Object.keys(row).filter(k => !['ts', 'verb', 'id', 'status', 'ms', 'why'].includes(k)), []);
});

test('an audit line lives 30 days, at a start and every hour after, and nothing else in the file is touched', async (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gfp-a-')); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const day = 86400e3, t0 = Date.parse('2026-12-01T00:00:00Z'), f = path.join(d, 'audit.jsonl');
  const row = (ago, id) => JSON.stringify({ ts: new Date(t0 - ago).toISOString(), verb: 'delete', id, status: 200 });
  const ids = () => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id);
  fs.writeFileSync(f, [row(31 * day, 'gone'), 'half a li', row(30 * day + 1, 'just-gone'), row(30 * day, 'last-day'), row(0, 'new')].join('\n') + '\n', { mode: 0o600 });
  let now = t0;
  const p = createProvisioner({ ...cfg, stateDir: d }, { token: loadToken(cfg.tokenFile), clock: () => now, runtime: async () => '' });
  assert.deepEqual(ids(), ['last-day', 'new']);
  assert.equal(p.trimAudit(), 0);
  now += day; assert.equal(p.trimAudit(), 1); assert.deepEqual(ids(), ['new']);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(d), ['audit.jsonl'], 'no copy of it is left');
  assert.match(fs.readFileSync(path.join(HERE, '../provisioner/provisioner.mjs'), 'utf8'), /setInterval\(\(\) => \{ try \{ prov\.trimAudit\(\)[^\n]*3600e3/);
});

test('a refused id cannot write a second line into the audit log', async () => {
  const n0 = audit().length;
  await raw('POST', '/v1/spaces/a%0A%7B%22verb%22%3A%22create%22%7D/create');
  assert.equal(audit().length - n0, 1);
});

test('the docker run it builds carries every hardening flag, the pinned image, and nothing forbidden', async () => {
  clearDocker();
  assert.equal((await client.call('create', 'cara')).status, 201);
  const run = dockerLog().find(a => a[0] === 'run' && a.includes('--detach'));
  assert.ok(run, 'a detached run was issued');
  const has = (...seq) => run.some((_, i) => seq.every((s, j) => run[i + j] === s));
  const uid = prov.state().spaces.cara.uid;
  assert.ok(uid >= S.UID_MIN && uid <= S.UID_MAX);
  for (const seq of [['--user', `${uid}:${uid}`], ['--cap-drop', 'ALL'], ['--security-opt', 'no-new-privileges:true'],
    ['--read-only'], ['--ulimit', 'nproc=512:512'], ['--pids-limit', '1280'], ['--memory', '2g'], ['--memory-swap', '2g'], ['--cpus', '1'],
    ['--network', 'gft-cara'], ['--mount', 'type=volume,src=gfv-cara,dst=/home/ghost,volume-nocopy'], ['--init'], ['--ipc', 'private'],
    ['--restart', 'unless-stopped'], ['--label', 'ghostfleet.team=1'], ['--runtime', 'ghostfleet-space'], ['--shm-size', '256m'],
    ['--security-opt', `seccomp=${path.join(HERE, '../space/seccomp.json')}`], ['--log-driver', 'none'],
    ['--health-cmd', 'curl -s -m 10 -o /dev/null http://127.0.0.1:8790/'], ['--health-interval', '60s'], ['--health-timeout', '20s'], ['--health-retries', '3']])
    assert.ok(has(...seq), `missing ${seq.join(' ')}`);
  assert.equal(run.at(-1), IMAGE, 'the last argument is the pinned image');
  for (const a of run) for (const f of S.FORBIDDEN) assert.ok(!f.test(a), `forbidden ${a}`);
  assert.deepEqual(run.filter((a, i) => run[i - 1] === '--mount'), ['type=volume,src=gfv-cara,dst=/home/ghost,volume-nocopy',
    'type=bind,src=/etc/ghostfleet/space-resolv.conf,dst=/etc/resolv.conf,readonly'], 'the volume and that one file, read-only, are its only mounts');
  assert.equal(run.filter(a => a === '--runtime').length, 1, 'one runtime, and never a second that would win');
  assert.equal(run.filter(a => a === '--tmpfs').length, 2);
  // The bridge is named for the firewall's match.
  const net = dockerLog().find(a => a[0] === 'network' && a[1] === 'create');
  assert.ok(net.includes(`com.docker.network.bridge.name=gft${uid}`));
  assert.equal(net[net.indexOf('--subnet') + 1], S.subnetOf(uid), 'and its addresses are its own, not one of the thirty Docker has');
  // Each person their own uid.
  assert.notEqual(prov.state().spaces.ana.uid, uid);
});

test('a space is held to the speed disk.sh wrote down, from its next container on; and never made beside a line nobody can read', async () => {
  const conf = path.join(dir, 'disk.conf'), calls = [], held = () => { const r = calls.filter((a) => a[0] === 'run' && a.includes('--detach')).at(-1); return r.flatMap((a, i) => (/^--(cgroup-parent|device-)/.test(a) ? [`${a} ${r[i + 1]}`] : [])); };
  const p = createProvisioner({ ...cfg, stateDir: fs.mkdtempSync(path.join(dir, 'speed-')) }, { token: loadToken(cfg.tokenFile), diskConf: conf, runtime: async (a) => { calls.push(a); if (gone && a[0] === 'start') throw new Error('No such container: gfc-una'); return ''; } }); let gone = false;
  await p.verbs.create('una'); assert.deepEqual(held(), [], 'no disk of their own');
  fs.writeFileSync(conf, 'image=/x.xfs\nat=/v\n'); await p.verbs.create('dos'); assert.deepEqual(held(), [], 'a disk, and no speed');
  const is = (group) => [`--cgroup-parent ${group}`, ...['read-bps:12000000', 'read-iops:1000', 'write-bps:6000000', 'write-iops:500'].map((x) => `--device-${x.split(':')[0]} /dev/ghostfleet-disk:${x.split(':')[1]}`)];
  for (const group of ['/ghostfleetspaces', 'ghostfleetspaces.slice']) {
    fs.writeFileSync(conf, `image=/x.xfs\nat=/v\nall=16/2000 8/1000\neach=12/1000 6/500\ngroup=${group}\n`);
    await p.verbs.archive('una'); await p.verbs.start('una'); assert.deepEqual(held(), is(group), 'made anew');
  }
  calls.length = 0; gone = true; await p.verbs.start('una'); assert.deepEqual(held(), is('ghostfleetspaces.slice'), 'made anew because root ended it'); gone = false;
  const n = calls.filter((a) => a[0] === 'run' && a.includes('--detach')).length;
  for (const bad of ['each=12 6\ngroup=/ghostfleetspaces', 'each=12/1000 6/500', 'group=/ghostfleetspaces', 'each=12/1000 6/500\ngroup=/', 'each=12/1000 6/500 --privileged\ngroup=/ghostfleetspaces']) {
    fs.writeFileSync(conf, `image=/x.xfs\nat=/v\n${bad}\n`); await assert.rejects(p.verbs.create('tres'), /disk\.sh did not write/, bad);
  }
  assert.equal(calls.filter((a) => a[0] === 'run' && a.includes('--detach')).length, n); assert.equal(p.state().spaces.tres, undefined);
});

test('the image is read ahead once, inside the limit on all spaces and with none on its memory; and not at all where no speed is set', async () => {
  const conf = path.join(dir, 'warm.conf'), calls = []; let no = null;
  const p = createProvisioner({ ...cfg, stateDir: fs.mkdtempSync(path.join(dir, 'warm-')) }, { token: loadToken(cfg.tokenFile), diskConf: conf, runtime: async (a, ms) => { calls.push([a, ms]); if (no) throw new Error(no); return ''; } });
  assert.equal(await p.warm(), null); fs.writeFileSync(conf, 'image=/x.xfs\nat=/v\n'); assert.equal(await p.warm(), null); assert.equal(calls.length, 0, 'no speed, nothing read');
  fs.writeFileSync(conf, 'image=/x.xfs\nat=/v\nall=16/2000 8/1000\neach=12/1000 6/500\ngroup=ghostfleetspaces.slice\n');
  assert.ok(await p.warm() >= 0); const [a, ms] = calls[0], has = (k, v) => a[a.indexOf(k) + 1] === v;
  assert.ok(has('--cgroup-parent', 'ghostfleetspaces.slice') && has('--network', 'none') && has('--cap-drop', 'ALL') && has('--log-driver', 'none') && a.includes('--rm') && a.includes(cfg.image), a.join(' '));
  assert.ok(!a.some((x) => /^--(memory|mount|volume|privileged|device)/.test(x)), 'a limit on its memory would throw out what it read'); assert.ok(ms >= 300000, 'at 16 MB/s it is a minute, and more beside others');
  assert.ok(!Object.keys(p.state().spaces).length); no = 'the disk is gone'; await assert.rejects(p.warm(), /gone/);
  no = 'Conflict. The container name "/gfw-warm" is already in use by container'; assert.equal(await p.warm(), null, 'the last run\'s goes on');
});

test('the config refuses an image that is not pinned by digest, and limits that mean none', () => {
  const f = path.join(dir, 'bad.json');
  const base = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  for (const image of ['ghostfleet-space:latest', 'ghostfleet-space', `ghostfleet-space@sha256:${'a'.repeat(63)}`, 'x@sha256:' + 'G'.repeat(64),
    'sha256:' + 'a'.repeat(63), 'sha256:' + 'a'.repeat(64) + ' --privileged', '--privileged sha256:' + 'a'.repeat(64), 'sha512:' + 'a'.repeat(64)]) {
    fs.writeFileSync(f, JSON.stringify({ ...base, image }));
    assert.throws(() => loadConfig(f), /digest/, image);
  }
  // The bare image id is what build.sh prints and the installer writes.
  fs.writeFileSync(f, JSON.stringify({ ...base, image: 'sha256:' + 'a'.repeat(64) }));
  assert.equal(loadConfig(f).image, 'sha256:' + 'a'.repeat(64));
  for (const limits of [{ pids: 0 }, { pids: -1 }, { memory: '0' }, { memory: '200g' }, { cpus: 0 }, { shm: '0m' }, { shm: '4g' }]) {
    fs.writeFileSync(f, JSON.stringify({ ...base, limits }));
    assert.throws(() => loadConfig(f), /refusing/, JSON.stringify(limits));
  }
  for (const k of ['socket', 'tokenFile', 'stateDir']) {
    fs.writeFileSync(f, JSON.stringify({ ...base, [k]: 'relative/path' }));
    assert.throws(() => loadConfig(f), /absolute/);
  }
});

test("every person's network is their own /28 of a private /16, for every uid there is", () => {
  const seen = new Set();
  for (let u = S.UID_MIN; u <= S.UID_MAX; u++) { const n = S.subnetOf(u); assert.match(n, /^10\.213\.\d{1,3}\.\d{1,3}\/28$/); assert.equal(Number(n.split(/[./]/)[3]) % 16, 0, n); seen.add(n); }
  assert.equal(seen.size, S.UID_MAX - S.UID_MIN + 1);
  assert.equal(S.subnetOf(S.UID_MIN + 17, '172.30.0.0/16'), '172.30.1.16/28');
  // One the firewall does not close would let a neighbour in; one with an option in it would reach docker.
  for (const bad of ['8.8.0.0/16', '172.32.0.0/16', '10.0.0.0/8', '10.300.0.0/16', '10.1.2.0/16', '--opt', '', 10]) assert.throws(() => S.checkSubnets(bad), /private \/16/, String(bad));
});

test('how long a silent space is let be comes from the config: 600 s and 60 s, and shorter ones only for a test rig', async (t) => {
  const f = path.join(dir, 'patience.json'), base = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  const load = (x, rig) => { fs.writeFileSync(f, JSON.stringify({ ...base, ...x })); return loadConfig(f, rig === undefined ? undefined : { rig }).patience; };
  assert.deepEqual(load({}), { quiet: 600, ask: 60 }); assert.deepEqual(load({ quietSeconds: 300, askSeconds: 30 }), { quiet: 300, ask: 30 });
  for (const x of [{ quietSeconds: 299 }, { quietSeconds: 0 }, { quietSeconds: '600' }, { quietSeconds: null }, { quietSeconds: 1e9 }, { askSeconds: 29 }, { askSeconds: 600 }]) assert.throws(() => load(x), /refusing a config whose '(quiet|ask)Seconds'/, JSON.stringify(x));
  const short = { quietSeconds: 60, askSeconds: 5 }; assert.deepEqual(load(short, true), { quiet: 60, ask: 5 }); assert.throws(() => load({ quietSeconds: 0 }, true));
  process.env.GHOSTFLEET_RIG = '1'; t.after(() => { delete process.env.GHOSTFLEET_RIG; }); assert.deepEqual(load(short), { quiet: 60, ask: 5 }); delete process.env.GHOSTFLEET_RIG; assert.throws(() => load(short));
  // What the installer writes has neither, and its unit does not say that it is a rig.
  const { provisionerJson, units } = await import('../../install/lib/layout.mjs'), unit = units({})['ghostfleet-provisioner'];
  assert.match(unit, /ExecStart=.*provisioner\.mjs/); assert.doesNotMatch(unit, /GHOSTFLEET_RIG/); assert.doesNotMatch(provisionerJson({ image: base.image, docker: '/usr/bin/docker' }), /Seconds/);
  // And they are what it goes by.
  const says = []; let now = 1e12; fs.writeFileSync(path.join(dir, 'bin', 'unhealthy'), 'gfc-kai running\n'); fs.writeFileSync(path.join(dir, 'bin', 'ip'), '10.213.0.2'); t.after(() => { for (const x of ['unhealthy', 'ip']) fs.rmSync(path.join(dir, 'bin', x), { force: true }); });
  for (const [x, want] of [[{ quiet: 60, ask: 5 }, 60], [undefined, 600]]) {
    const p = createProvisioner({ ...cfg, patience: x, stateDir: fs.mkdtempSync(path.join(dir, 'patience-')) }, { token: loadToken(cfg.tokenFile), clock: () => now, sleep: async () => {}, knock: async (ip, { ms }) => { says.push(ms); return null; } });
    await p.verbs.create('kai'); const did = async (s) => { now += s * 1e3; clearDocker(); await p.pulse(); return dockerLog().some((a) => a[0] === 'kill'); };
    assert.deepEqual([await did(0), await did(want - 1), await did(1)], [false, false, true]);
  }
  assert.deepEqual([...new Set(says)], [5000, 60000]);
});

test("a person's volume has the size the config gives, and a size that means none is refused", async () => {
  const f = path.join(dir, 'disk.json'), base = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  const load = (x) => { fs.writeFileSync(f, JSON.stringify({ ...base, ...x })); return loadConfig(f); };
  assert.equal(load({}).disk, null);
  for (const [v, want] of [['4g', '4096m'], ['1500m', '1500m']]) assert.equal(load({ disk: v }).disk, want);
  for (const disk of ['0g', '100m', '4', '4gb', '-1g', '2t', 4, '9999g', '']) assert.throws(() => load({ disk }), /'disk'/, String(disk));
  assert.throws(() => load({ subnets: '1.2.0.0/16' }), /'subnets'/);
  const calls = [], p = createProvisioner({ ...load({ disk: '4g', subnets: '10.77.0.0/16' }), stateDir: path.join(dir, 'state-disk') },
    { token: Buffer.from(TOKEN), runtime: async (a) => { calls.push(a); return ''; } });
  await p.verbs.create('dora').catch(() => {});
  const vol = calls.find((a) => a[0] === 'volume' && a[1] === 'create'), net = calls.find((a) => a[1] === 'create' && a[0] === 'network');
  assert.equal(vol[vol.indexOf('--opt') + 1], 'size=4096m');
  assert.equal(net[net.indexOf('--subnet') + 1], '10.77.0.0/28');
});

test('a short token file stops it rather than letting a guess match', () => {
  const f = path.join(dir, 'short');
  fs.writeFileSync(f, 'abc');
  assert.throws(() => loadToken(f), /64-hex/);
});

test('a create that fails halfway undoes what it made, records nothing, and never reuses the uid', async () => {
  const next = prov.state().nextUid;
  fs.writeFileSync(path.join(dir, 'bin', 'fail-on'), 'run --detach');
  clearDocker();
  const r = await client.call('create', 'dora');
  fs.rmSync(path.join(dir, 'bin', 'fail-on'));
  assert.equal(r.status, 500);
  assert.equal(r.json.text, 'the container runtime refused', 'the runtime\'s own words stay out of the answer');
  const log = dockerLog().map(a => a.join(' '));
  // A failed run can still leave its container created, holding the volume: it goes first.
  const rm = log.indexOf('rm --force gfc-dora');
  assert.ok(rm >= 0, 'the container a failed run may have created is removed');
  assert.ok(rm < log.indexOf('volume rm --force gfv-dora'), 'before the volume it holds');
  assert.ok(log.includes('volume rm --force gfv-dora'), 'the volume it made is removed');
  assert.ok(log.includes('network rm gft-dora'), 'the network it made is removed');
  assert.equal(prov.state().spaces.dora, undefined);
  assert.equal((await client.call('create', 'dora')).status, 201);
  assert.equal(prov.state().spaces.dora.uid, next + 1, 'the failed create\'s uid was spent');
});

test('stop, archive, start and delete do what they say, in docker and in the state', async () => {
  clearDocker();
  assert.equal((await client.call('stop', 'dora')).json.state, 'stopped');
  const a = await client.call('archive', 'dora');
  assert.equal(a.json.state, 'archived');
  assert.ok(a.json.archivedAt > 0);
  const st = await client.call('status', 'dora');
  assert.equal(st.json.address, null, 'an archived space has no address');
  assert.equal((await client.call('start', 'dora')).json.state, 'running');
  const log = dockerLog().map(a => a.join(' '));
  assert.ok(log.some(l => l.startsWith('stop --time 10 gfc-dora')));
  assert.ok(log.some(l => l.startsWith('rm --force gfc-dora')));
  assert.ok(log.filter(l => l.startsWith('run --detach --name gfc-dora')).length === 1, 'start recreated the archived container');
  assert.ok(!log.some(l => l.startsWith('volume rm')), 'the volume was kept through archive and start');
  clearDocker();
  assert.equal((await client.call('delete', 'dora')).json.state, 'absent');
  assert.ok(dockerLog().map(a => a.join(' ')).includes('volume rm --force gfv-dora'));
  assert.equal((await client.call('status', 'dora')).status, 404);
});

test('a space that hangs is started again: noticed by Docker, killed whatever Docker says, at most three times an hour', async (t) => {
  const put = (f, s) => fs.writeFileSync(path.join(dir, 'bin', f), s), ran = () => dockerLog().map((a) => a.slice(0, 3).join(' ')).filter((l) => /^(kill|start|stop) /.test(l));
  t.after(() => { for (const f of ['unhealthy', 'zombie', 'fail-on']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const d = fs.mkdtempSync(path.join(dir, 'pulse-')); let now = Date.now(); const waited = [];
  const p = createProvisioner({ ...cfg, stateDir: d }, { quietMax: 0, token: loadToken(cfg.tokenFile), clock: () => now, sleep: async (ms) => { waited.push(ms); } });
  const rows = () => fs.readFileSync(path.join(d, 'audit.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.verb === 'revive');
  for (const id of ['fay', 'gus', 'hal']) await p.verbs.create(id);
  await p.verbs.stop('hal');
  clearDocker(); await p.pulse();
  assert.deepEqual(ran(), [], 'all well, nothing is touched');
  // fay hangs, and so does one that was stopped on purpose; Docker says no to the kill and is wrong.
  put('unhealthy', 'gfc-fay\ngfc-hal\ngfc-somebody-else\n'); put('zombie', '2');
  clearDocker(); await Promise.all([p.pulse(), p.pulse()]);
  assert.deepEqual(ran(), ['kill gfc-fay', 'start gfc-fay'], 'that one alone, once, and it is waited for');
  assert.equal(waited.length, 2); assert.equal(p.state().spaces.hal.state, 'stopped');
  assert.deepEqual(rows().map((r) => [r.id, r.status]), [['fay', 200]]);
  // A start that fails leaves nothing for Docker to call unhealthy; it is tried again all the same.
  put('unhealthy', ''); put('fail-on', 'start gfc-gus'); put('unhealthy', 'gfc-gus\n'); await p.pulse(); put('unhealthy', ''); fs.rmSync(path.join(dir, 'bin', 'fail-on'));
  clearDocker(); await p.pulse(); assert.deepEqual(ran(), ['kill gfc-gus', 'start gfc-gus']);
  assert.deepEqual(rows().filter((r) => r.id === 'gus').map((r) => r.status), [500, 200]);
  // It hangs again and again: three in an hour, then it is left for somebody to look at.
  t.after(() => fs.rmSync(path.join(dir, 'bin', 'running'), { force: true }));
  put('running', 'gfc-fay\ngfc-gus\n'); put('unhealthy', 'gfc-fay\n'); for (let i = 0; i < 5; i++) { now += 60e3; await p.pulse(); }
  const fay = () => rows().filter((r) => r.id === 'fay'), said = fay();
  assert.deepEqual(said.map((r) => r.status), [200, 200, 200, 500]); assert.match(said[2].why, /the last time this hour/); assert.match(said[3].why, /root has to look/);
  assert.ok(p.state().spaces.fay.stuck > 0, 'its owner is told, and does not wait for a start that nobody makes'); assert.equal(p.state().spaces.fay.gaveUp, true);
  // Root ends it, still in that hour: it comes back at once, though its three were used.
  put('running', 'gfc-gus\n'); put('unhealthy', ''); await p.pulse(); assert.deepEqual([fay().length, fay().at(-1).status, fay().at(-1).how, p.state().spaces.fay.stuck, p.state().spaces.fay.gaveUp], [5, 200, 'root', undefined, undefined]);
  // And one that hangs yet again stays down until somebody ended it, after the hour too.
  put('running', 'gfc-fay\ngfc-gus\n'); put('unhealthy', 'gfc-fay\n'); await p.pulse(); assert.equal(fay().length, 6); now += 3600e3; await p.pulse(); assert.equal(fay().length, 6);
});

test('a space that somebody paused is let be, though Docker calls it unhealthy', async (t) => {
  const put = (f, x) => fs.writeFileSync(path.join(dir, 'bin', f), x);
  t.after(() => fs.rmSync(path.join(dir, 'bin', 'unhealthy'), { force: true }));
  const p = createProvisioner({ ...cfg, stateDir: fs.mkdtempSync(path.join(dir, 'paused-')) }, { token: loadToken(cfg.tokenFile), sleep: async () => {}, quietMax: 0 });
  await p.verbs.create('ned');
  const did = async (is) => { put('unhealthy', `gfc-ned ${is}\n`); clearDocker(); await p.pulse(); return dockerLog().map((a) => a[0]).filter((v) => ['kill', 'start'].includes(v)); };
  assert.deepEqual(await did('paused'), []);
  assert.deepEqual(await did('running'), ['kill', 'start']);
});

// A space Docker calls unhealthy, a clock that is set by hand, and a gate that answers what `says` or `next` say.
function quietRig(t, id) {
  const put = (f, x) => fs.writeFileSync(path.join(dir, 'bin', f), x), d = fs.mkdtempSync(path.join(dir, 'quiet-')), w = { now: 1e12, says: null, next: [], asked: [], put, d };
  t.after(() => { for (const f of ['unhealthy', 'ip', 'cid', 'running']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const cg = path.join(d, 'cg', 'system.slice', `docker-${'ab'.repeat(32)}.scope`); fs.mkdirSync(cg, { recursive: true }); put('cid', 'ab'.repeat(32));
  w.use = (cpu, pids, mb) => { fs.writeFileSync(path.join(cg, 'cpu.stat'), `usage_usec ${cpu}\nuser_usec 1\n`); fs.writeFileSync(path.join(cg, 'pids.current'), `${pids}\n`); fs.writeFileSync(path.join(cg, 'memory.current'), `${mb * 1048576}\n`); };
  w.p = createProvisioner({ ...cfg, stateDir: d }, { token: loadToken(cfg.tokenFile), sleep: async () => {}, clock: () => w.now, cgroups: path.join(d, 'cg'), knock: async (ip, { keep, late }) => { w.asked.push(ip); w.late = late; w.keep = keep; const a = w.next.length ? w.next.shift() : w.says; return typeof a === 'function' ? a() : a; } });
  // → what was done to a container in one round, `min` minutes later
  w.did = async (min) => { w.now += min * 60e3; clearDocker(); await w.p.pulse(); return dockerLog().filter((a) => ['kill', 'start'].includes(a[0])).map((a) => a.join(' ')).join(', '); };
  w.rows = () => fs.readFileSync(path.join(d, 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.verb === 'revive');
  w.watch = () => JSON.parse(fs.readFileSync(path.join(d, 'watch'), 'utf8'));
  put('unhealthy', `gfc-${id} running\n`); put('ip', '10.213.0.2');
  return w;
}

test('a space is ended only when its gate gave no answer at all for ten minutes, and none once more', async (t) => {
  const w = quietRig(t, 'oda'), ENDED = 'kill gfc-oda, start gfc-oda'; await w.p.verbs.create('oda');
  assert.equal(await w.did(0), ''); assert.equal(await w.did(9), '', 'nine minutes');
  w.next = [59000]; assert.equal(await w.did(0.9), '', 'one answer, however slow'); assert.equal(await w.did(1), ''); assert.equal(await w.did(9.9), '', 'the ten minutes began again');
  w.next = [null, 20]; assert.equal(await w.did(1), '', 'asked once more, it answers'); assert.equal(w.next.length, 0);
  assert.equal(await w.did(1), ''); w.asked.length = 0; assert.equal(await w.did(10), ENDED); assert.deepEqual(w.asked, ['10.213.0.2', '10.213.0.2']);
  // Docker's own check got an answer in between: that is one too.
  assert.equal(await w.did(1), ''); w.put('unhealthy', ''); await w.did(5); w.put('unhealthy', 'gfc-oda running\n'); assert.equal(await w.did(5), ''); assert.equal(await w.did(9), '');
  // Somebody started it again meanwhile, or does while the last question is asked: that is not the same silence.
  await w.p.verbs.start('oda'); assert.equal(await w.did(1), ''); assert.equal(await w.did(9), '');
  w.next = [null, async () => { await w.p.verbs.stop('oda'); await w.p.verbs.start('oda'); clearDocker(); return null; }]; assert.equal(await w.did(1), '');
  assert.equal(await w.did(1), ''); w.next = [null, async () => { await w.p.verbs.stop('oda'); clearDocker(); return null; }]; assert.equal(await w.did(10), '', 'stopped by somebody, it stays stopped');
  w.asked.length = 0; assert.equal(await w.did(30), ''); assert.deepEqual(w.asked, [], 'and one that is stopped is not asked');
});

test('an answer that comes after its minute counts all the same: the question stays open for the ten', async (t) => {
  const w = quietRig(t, 'sue'); await w.p.verbs.create('sue');
  assert.equal(await w.did(0), ''); assert.equal(w.keep, 600e3); const first = w.late; assert.equal(await w.did(8), '');
  w.now += 60e3; first(540e3); assert.deepEqual(w.watch().quiet, {}, 'answered after nine minutes'); assert.equal(await w.did(1), ''); assert.equal(await w.did(9), '');
  // Heard while another question waits: the ten minutes begin where it was heard, not where that one was asked.
  const old = w.late; w.next = [() => { w.now += 30e3; old(70e3); w.now += 30e3; return null; }]; await w.did(0); assert.deepEqual(w.watch().quiet, { sue: w.now - 30e3 }); w.next = [5]; await w.did(0); assert.equal(await w.did(1), ''); assert.equal(await w.did(9), '');
  // The last question gets no answer in its minute, but one from before does.
  const before = w.late; w.next = [null, () => { before(61e3); return null; }]; assert.equal(await w.did(1), '');
  assert.equal(await w.did(1), ''); assert.equal(await w.did(10), 'kill gfc-sue, start gfc-sue'); assert.ok(w.rows()[0].saw.includes('(01:55:40 an answer after 540.0 s)'), w.rows()[0].saw.join('; '));
});

test('what was seen of a silent space is written down, for whoever asks why it was ended', async (t) => {
  const w = quietRig(t, 'pam'); await w.p.verbs.create('pam');
  w.use(1e6, 712, 640); w.next = [4321]; await w.did(0); w.use(1e6 + 57e6, 713, 641); await w.did(1);
  assert.deepEqual(w.watch(), { at: w.now, quiet: { pam: w.now } }, 'and since when, for box.sh check');
  w.use(1e6 + 57e6 + 6e6, 65, 70); await w.did(10); const [row] = w.rows();
  assert.deepEqual([row.status, row.how], [200, 'watcher']);
  assert.deepEqual(row.saw, ['01:46:40 4.3 s, 712 processes, 640 MB', '01:47:40 no answer, 95 % cpu, 713 processes, 641 MB', '01:57:40 no answer, 1 % cpu, 65 processes, 70 MB', '01:57:40 no answer, 65 processes, 70 MB']);
  assert.deepEqual(w.watch().quiet, {}, 'started again, it is silent no more');
  for (let i = 0; i < 40; i++) { w.next = [100]; await w.did(1); } for (let i = 0; i < 2; i++) await w.did(10); assert.equal(w.rows()[1].saw.length, 15, 'the last of it, not all');
});

test('a question that takes its minute keeps nobody else waiting, and is not asked twice at once', async (t) => {
  const w = quietRig(t, 'quy'); await w.p.verbs.create('quy'); await w.p.verbs.create('rob');
  let answer; w.next = [() => new Promise((r) => { answer = r; })]; w.put('running', ''); w.p.state().spaces.rob.stuck = w.now;
  const first = w.p.pulse(); while (!answer) await new Promise((r) => setTimeout(r, 5));
  w.p.state().spaces.rob.stuck = w.now; clearDocker(); await w.p.pulse();
  assert.ok(dockerLog().some((a) => a.join(' ') === 'start gfc-rob'), 'the one root ended is started meanwhile'); assert.equal(w.asked.length, 1);
  answer(50); await first; await w.p.pulse(); assert.equal(w.asked.length, 2);
});

test('a gate is asked over the network: a refusal is an answer, silence and a closed door are none', async (t) => {
  const open = [], serve = async (f) => { const s = http.createServer(f); await new Promise((r) => s.listen(0, '127.0.0.1', r)); open.push(s); return s.address().port; };
  t.after(() => { for (const s of open) { s.closeAllConnections(); s.close(); } });
  const no = await serve((q, r) => { setTimeout(() => { r.writeHead(401); r.end('no'); }, 150); }), mute = await serve(() => {}), gone = await serve(() => {}); await new Promise((r) => { open.pop().close(r); });
  const early = [], at = Date.now(), [a, b, c] = await Promise.all([knock('127.0.0.1', { port: no, late: (v) => early.push(v) }), knock('127.0.0.1', { port: mute, ms: 300 }), knock('127.0.0.1', { port: gone })]);
  assert.ok(a >= 140 && a < 5000, `it took ${a} ms`); assert.deepEqual([b, c], [null, null]); assert.ok(Date.now() - at < 5000); assert.deepEqual(early, [], 'one in time is not called late');
  // Later than its time: none, and then it is said all the same. One that never comes is hung up on in the end.
  const t0 = Date.now(), late = []; assert.equal(await knock('127.0.0.1', { port: no, ms: 40, keep: 5000, late: (v) => late.push(v) }), null); assert.ok(Date.now() - t0 < 140);
  while (!late.length && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 10)); assert.ok(late.length === 1 && late[0] >= 140, String(late));
  let closed = 0; open[1].on('connection', (s) => s.on('close', () => { closed = Date.now(); })); const t1 = Date.now(); await knock('127.0.0.1', { port: mute, ms: 30, keep: 200, late: (v) => late.push(v) });
  while (!closed && Date.now() - t1 < 5000) await new Promise((r) => setTimeout(r, 10)); assert.ok(closed - t1 >= 190 && closed - t1 < 4000, `closed after ${closed - t1} ms`); assert.equal(late.length, 1);
});

test('a hung space can be stopped and deleted, though Docker says at first that it cannot be killed', async () => {
  const f = path.join(dir, 'bin', 'zombie'), w = [];
  const p = createProvisioner({ ...cfg, stateDir: fs.mkdtempSync(path.join(dir, 'hung-')) }, { token: loadToken(cfg.tokenFile), sleep: async (ms) => { w.push(ms); } });
  await p.verbs.create('ida');
  try {
    fs.writeFileSync(f, '2'); assert.equal((await p.verbs.stop('ida')).json.state, 'stopped');
    fs.writeFileSync(f, '99'); await assert.rejects(p.verbs.stop('ida'), /zombie/, 'one that really goes on is not called stopped');
    fs.writeFileSync(f, '2'); clearDocker(); assert.equal((await p.verbs.delete('ida')).json.state, 'absent');
    assert.equal(dockerLog().filter((a) => a[0] === 'rm').length, 2, 'removed once it had ended');
  } finally { fs.rmSync(f, { force: true }); }
});

test('a space whose gVisor is dead blocks nobody else: every other request is answered while it is tried, and it is said', async (t) => {
  const put = (f, s) => fs.writeFileSync(path.join(dir, 'bin', f), s);
  t.after(() => { for (const f of ['unhealthy', 'dead', 'running']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const d = fs.mkdtempSync(path.join(dir, 'dead-')), sock = path.join(d, 's'), { asked, most } = onlyHeld(2000);
  const p = createProvisioner({ ...cfg, stateDir: d }, { quietMax: 0, token: loadToken(cfg.tokenFile), sleep: async () => {}, most });
  const srv = await listen({ ...cfg, socket: sock }, p), c = createClient({ socket: sock, tokenFile: cfg.tokenFile }); t.after(() => srv.close());
  for (const id of ['jon', 'kim']) await c.call('create', id);
  put('dead', 'gfc-jon'); put('unhealthy', 'gfc-jon\n');
  asked.length = 0; let over = false; const pulse = p.pulse().then(() => { over = true; });
  // Asked once the kill hangs, which is what waits in a queue. The question before it waits in none.
  for (let i = 0; i < 300 && !asked.some((a) => a[0] === 'kill'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await c.call('status', 'kim')).json.address, '172.30.0.2:8790'); assert.equal((await c.call('create', 'lea')).status, 201);
  assert.equal(over, false, 'both while the dead one was still being tried');
  await pulse;
  const rows = () => fs.readFileSync(path.join(d, 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.verb === 'revive'), [row] = rows();
  assert.equal(fs.readFileSync(path.join(d, 'stuck'), 'utf8'), 'gfc-jon\n', 'and its name is left for root');
  assert.equal(row.status, 500); assert.match(row.why, /gfc-jon cannot be ended by Docker/);
  assert.equal((await c.call('status', 'jon')).json.address, null, 'and of itself it says it has no address');
  for (const verb of ['stop', 'archive', 'delete', 'start']) assert.equal((await c.call(verb, 'jon')).status, 503, `${verb}: nothing is called done that is not`);
  assert.ok((await c.call('list')).json.spaces.find((s) => s.id === 'jon').stuck > 0, 'and the list says it, for whoever tells its owner');
  // Not tried again, and not by the next start of the provisioner either.
  put('running', 'gfc-jon\ngfc-kim\n');
  const again = createProvisioner({ ...cfg, stateDir: d }, { quietMax: 0, token: loadToken(cfg.tokenFile), sleep: async () => {}, most });
  asked.length = 0; await p.pulse(); await again.pulse();
  assert.deepEqual(asked.filter((a) => a[0] !== 'ps'), [], 'Docker is asked nothing more about it');
  assert.equal((await again.verbs.status('jon')).json.stuck > 0, true);
  // Root ended it: it is started, and it is a space like any other again.
  put('running', 'gfc-kim\n'); fs.rmSync(path.join(dir, 'bin', 'dead')); put('unhealthy', ''); clearDocker(); await again.pulse();
  assert.deepEqual(dockerLog().filter((a) => a[0] === 'start'), [['start', 'gfc-jon']]); assert.equal((await again.verbs.status('jon')).json.stuck, undefined);
  assert.deepEqual([rows().at(-1).status, rows().at(-1).how, fs.readFileSync(path.join(d, 'stuck'), 'utf8')], [200, 'root', '']);
});

// Once root has ended it `docker ps` can leave a space out while Docker still holds its lock, and then the kill or the start
// hangs all the same and it is written down as dead once more. Not seen on a real one; reasoned. So Docker is a stand-in here
// with a clock of its own, on which no minute is waited. What is asked is that this costs seconds and never one of the
// three times an hour, after which a space stays down.
test('a space that root ended is back within seconds of Docker letting go of it, however long that takes', async () => {
  for (const [held, first] of [[0, 30], [45, 1], [45, 30], [90, 45], [300, 15]]) {
    let now = 1e12, dead = false, root = Infinity, free = Infinity, started = 0, again = 0, hung = false;
    const d = fs.mkdtempSync(path.join(dir, 'lock-')), p = createProvisioner({ ...cfg, stateDir: d }, { quietMax: 0, knock: async () => null, token: loadToken(cfg.tokenFile), clock: () => now, sleep: async (ms) => { now += ms; },
      runtime: async (args, ms = 120000) => {
        if (args[0] === 'ps') return args.includes('health=unhealthy') ? (hung ? 'gfc-ada running' : '') : now >= root ? '' : 'gfc-ada\n';
        if (dead && args.includes('gfc-ada') && now < free) {
          if (free - now > ms) { now += ms; throw Object.assign(new Error(`docker ${args[0]} gave no answer`), { runtime: true, late: true }); }
          now = free;
        }
        if (args[0] === 'kill' && !hung) throw Object.assign(new Error('is not running'), { runtime: true });
        if (args[0] === 'start') started ||= now;
        return args[2] === '{{.State.Running}}' ? String(started > 0) : '';
      } });
    await p.verbs.create('ada'); dead = true; await assert.rejects(p.verbs.stop('ada'), (e) => e.status === 503);
    root = now; free = now + held * 1e3;
    for (let tick = root + first * 1e3; !started && now < root + 1800e3;) { now = tick; await p.pulse(); if (p.state().spaces.ada.stuck) again++; while (tick <= now) tick += 60e3; }
    const late = (started - Math.max(free, root + first * 1e3)) / 1e3, row = () => fs.readFileSync(path.join(d, 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.verb === 'revive').at(-1);
    assert.ok(started && late <= 20, `held for ${held} s, first looked at after ${first}: ${started ? `started ${late} s late` : 'never started'}`);
    assert.equal(again > 0, held - first > 40, 'and it was written down again exactly where Docker was silent for longer than it is asked');
    assert.deepEqual([row().status, row().how, p.state().spaces.ada.stuck, p.state().spaces.ada.gaveUp, fs.readFileSync(path.join(d, 'stuck'), 'utf8')], [200, 'root', undefined, undefined, '']);
    hung = true; started = 0; await p.pulse(); assert.deepEqual([row().status, row().how], [200, 'watcher'], 'and one that hangs after that, in the same hour, still has its three times');
  }
});

test('a delete or a start that finds its space dead says 503, and once root ended it the space comes back with its files', async (t) => {
  const put = (f, s) => fs.writeFileSync(path.join(dir, 'bin', f), s), { asked, most } = onlyHeld(400), ran = () => asked.map((a) => a.slice(0, 2).join(' ')).filter((l) => /^(rm|start|run|volume|network) /.test(l));
  t.after(() => { for (const f of ['dead', 'running', 'gone', 'there', 'fail-on', 'slow']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const d = fs.mkdtempSync(path.join(dir, 'midway-')), p = createProvisioner({ ...cfg, stateDir: d }, { quietMax: 0, token: loadToken(cfg.tokenFile), sleep: async () => {}, most });
  put('slow', 'network create');      // one that is only slow is waited for
  for (const id of ['pia', 'raf']) await p.verbs.create(id);
  for (const [id, verb] of [['pia', 'delete'], ['raf', 'start']]) {
    put('dead', `gfc-${id}`); asked.length = 0;
    await assert.rejects(p.verbs[verb](id), (e) => e.status === 503 && /root has to end it/.test(e.message), verb);
    assert.deepEqual(ran(), [verb === 'delete' ? 'rm --force' : `start gfc-${id}`], 'its files and its network were not touched');
    assert.ok(p.state().spaces[id].stuck > 0);
  }
  // Root ends pia's. Docker then finishes the rm nobody waited for, so there is nothing left to start.
  fs.rmSync(path.join(dir, 'bin', 'dead')); put('running', 'gfc-raf\n'); put('gone', 'gfc-pia'); put('there', 'gft-pia'); asked.length = 0; await p.pulse();
  assert.deepEqual(ran(), ['start gfc-pia', 'network create', 'run --detach']); const run = asked.find((a) => a[0] === 'run').join(' ');
  assert.match(run, /gfv-pia/); assert.equal(p.state().spaces.pia.stuck, undefined);
  // Its network went too: that is made. And one that cannot be made is said, with no container on a network that is not there.
  put('there', ''); asked.length = 0; assert.equal((await p.verbs.start('pia')).status, 200); assert.deepEqual(ran(), ['start gfc-pia', 'network create', 'run --detach']);
  put('fail-on', 'network create'); asked.length = 0; await assert.rejects(p.verbs.start('pia')); assert.deepEqual(ran(), ['start gfc-pia', 'network create']);
});

test('a space that was called dead on a machine that was only busy is given back, and a dead one is not', async (t) => {
  const put = (f, s) => fs.writeFileSync(path.join(dir, 'bin', f), s); let now = 1e12; const { asked, most } = onlyHeld(400);
  t.after(() => { for (const f of ['dead', 'running', 'unhealthy', 'slow']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const d = fs.mkdtempSync(path.join(dir, 'busy-')), p = createProvisioner({ ...cfg, stateDir: d }, { quietMax: 0, token: loadToken(cfg.tokenFile), sleep: async () => {}, most, clock: () => now });
  put('slow', 'network create');
  await p.verbs.create('sol'); put('dead', 'gfc-sol'); put('running', 'gfc-sol\n'); await assert.rejects(p.verbs.stop('sol'));
  const stuck = () => p.state().spaces.sol.stuck > 0, asks = async (min) => { now += min * 60e3; asked.length = 0; await p.pulse(); return asked.filter((a) => a[0] !== 'ps').length; };
  assert.deepEqual([await asks(9), stuck()], [0, true], 'not before ten minutes');
  assert.deepEqual([await asks(1), stuck()], [1, true], 'one question, not answered: it is dead');
  assert.deepEqual([await asks(9), stuck()], [0, true], 'and no second one for ten minutes');
  fs.rmSync(path.join(dir, 'bin', 'dead')); put('unhealthy', 'gfc-sol\n'); assert.deepEqual([await asks(9), stuck()], [0, true], 'nor while it is unhealthy');
  put('unhealthy', ''); assert.deepEqual([await asks(1), stuck()], [1, false], 'answered, and well: it goes on as it was, and is not started again');
});

test('list carries no token', async () => {
  const r = await client.call('list');
  assert.equal(r.status, 200);
  assert.ok(r.json.spaces.length >= 2);
  assert.ok(!JSON.stringify(r.json).includes('Token') && !JSON.stringify(r.json).includes('token'));
});

test('a file where the socket should be is refused, not deleted', async () => {
  const f = path.join(dir, 'not-a-socket');
  fs.writeFileSync(f, 'keep me');
  await assert.rejects(listen({ ...cfg, socket: f }, prov), /not a socket/);
  assert.equal(fs.readFileSync(f, 'utf8'), 'keep me');
});
