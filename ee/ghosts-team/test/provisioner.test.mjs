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
import { createProvisioner, listen, loadConfig, loadToken } from '../provisioner/provisioner.mjs';
import { createClient } from '../provisioner/client.mjs';
import * as S from '../provisioner/spec.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMAGE = `ghostfleet-space@sha256:${'ab'.repeat(32)}`;
const TOKEN = 'c0ffee'.repeat(10) + 'beef';
let dir, cfg, server, client, prov;

const dockerLog = () => { try { return fs.readFileSync(path.join(dir, 'bin', 'docker.log'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const clearDocker = () => fs.rmSync(path.join(dir, 'bin', 'docker.log'), { force: true });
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
    ['--security-opt', `seccomp=${path.join(HERE, '../space/seccomp.json')}`], ['--log-opt', 'max-size=5m'], ['--log-opt', 'max-file=2'],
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
  const p = createProvisioner({ ...cfg, stateDir: d }, { token: loadToken(cfg.tokenFile), clock: () => now, sleep: async (ms) => { waited.push(ms); } });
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

test('a space that was paused is let be, though Docker calls it unhealthy until its next check', async (t) => {
  const put = (f, x) => fs.writeFileSync(path.join(dir, 'bin', f), x);
  t.after(() => { for (const f of ['unhealthy', 'streak']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const p = createProvisioner({ ...cfg, stateDir: fs.mkdtempSync(path.join(dir, 'paused-')) }, { token: loadToken(cfg.tokenFile), sleep: async () => {}, most: 400 });
  await p.verbs.create('ned'); put('unhealthy', 'gfc-ned\n');
  const did = async (streak) => { put('streak', streak); clearDocker(); await p.pulse(); return dockerLog().map((a) => a[0]).filter((v) => ['kill', 'start'].includes(v)); };
  assert.deepEqual(await did('0'), [], 'no check of it failed');
  assert.deepEqual(await did('3'), ['kill', 'start'], 'three did');
});

test('a space that is only busy is let be, for half an hour', async (t) => {
  const put = (f, x) => fs.writeFileSync(path.join(dir, 'bin', f), x); let now = 1e12;
  t.after(() => { for (const f of ['unhealthy', 'cpu', 'fail-on']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const make = (limits) => createProvisioner({ ...cfg, limits, stateDir: fs.mkdtempSync(path.join(dir, 'work-')) }, { token: loadToken(cfg.tokenFile), sleep: async () => {}, most: 400, clock: () => now });
  const p = make(cfg.limits); await p.verbs.create('oda'); put('unhealthy', 'gfc-oda\n');
  const did = async (min, q = p) => { now += min * 60e3; clearDocker(); await q.pulse(); return dockerLog().map((a) => a[0]).filter((v) => ['kill', 'start'].includes(v)).join(' '); };
  put('cpu', '98.43'); assert.deepEqual([await did(0), await did(1), await did(28)], ['', '', ''], 'it uses its core');
  assert.equal(await did(1), 'kill start', 'half an hour, and no check answered');
  // Answered once in between: the half hour begins again.
  put('unhealthy', ''); await did(1); put('unhealthy', 'gfc-oda\n'); assert.equal(await did(1), ''); assert.equal(await did(29), '');
  put('unhealthy', ''); await did(0); put('unhealthy', 'gfc-oda\n'); assert.equal(await did(29), '');
  put('cpu', '49.90'); assert.equal(await did(1), 'kill start', 'less than half of it is not work that keeps the gate waiting');
  put('cpu', '98.43'); put('fail-on', 'stats '); assert.equal(await did(1), 'kill start', 'nor is no answer'); fs.rmSync(path.join(dir, 'bin', 'fail-on'));
  const two = make({ ...cfg.limits, cpus: '2' }); await two.verbs.create('oda'); assert.equal(await did(1, two), 'kill start', 'and of two cores it is half of two');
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
  const d = fs.mkdtempSync(path.join(dir, 'dead-')), sock = path.join(d, 's');
  const p = createProvisioner({ ...cfg, stateDir: d }, { token: loadToken(cfg.tokenFile), sleep: async () => {}, most: 2000 });
  const srv = await listen({ ...cfg, socket: sock }, p), c = createClient({ socket: sock, tokenFile: cfg.tokenFile }); t.after(() => srv.close());
  for (const id of ['jon', 'kim']) await c.call('create', id);
  put('dead', 'gfc-jon'); put('unhealthy', 'gfc-jon\n');
  clearDocker(); let over = false; const pulse = p.pulse().then(() => { over = true; });
  // Asked once the kill hangs, which is what waits in a queue. The question before it waits in none.
  for (let i = 0; i < 300 && !dockerLog().some((a) => a[0] === 'kill'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await c.call('status', 'kim')).json.address, '172.30.0.2:8790'); assert.equal((await c.call('create', 'lea')).status, 201);
  assert.equal(over, false, 'both while the dead one was still being tried');
  await pulse;
  assert.ok(!dockerLog().some((a) => a[0] === 'stats'), 'one that gives no answer is not asked for more');
  const rows = () => fs.readFileSync(path.join(d, 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.verb === 'revive'), [row] = rows();
  assert.equal(fs.readFileSync(path.join(d, 'stuck'), 'utf8'), 'gfc-jon\n', 'and its name is left for root');
  assert.equal(row.status, 500); assert.match(row.why, /gfc-jon cannot be ended by Docker/);
  assert.equal((await c.call('status', 'jon')).json.address, null, 'and of itself it says it has no address');
  for (const verb of ['stop', 'archive', 'delete', 'start']) assert.equal((await c.call(verb, 'jon')).status, 503, `${verb}: nothing is called done that is not`);
  assert.ok((await c.call('list')).json.spaces.find((s) => s.id === 'jon').stuck > 0, 'and the list says it, for whoever tells its owner');
  // Not tried again, and not by the next start of the provisioner either.
  put('running', 'gfc-jon\ngfc-kim\n');
  const again = createProvisioner({ ...cfg, stateDir: d }, { token: loadToken(cfg.tokenFile), sleep: async () => {}, most: 2000 });
  clearDocker(); await p.pulse(); await again.pulse();
  assert.deepEqual(dockerLog().filter((a) => a[0] !== 'ps'), [], 'Docker is asked nothing more about it');
  assert.equal((await again.verbs.status('jon')).json.stuck > 0, true);
  // Root ended it: it is started, and it is a space like any other again.
  put('running', 'gfc-kim\n'); fs.rmSync(path.join(dir, 'bin', 'dead')); put('unhealthy', ''); clearDocker(); await again.pulse();
  assert.deepEqual(dockerLog().filter((a) => a[0] === 'start'), [['start', 'gfc-jon']]); assert.equal((await again.verbs.status('jon')).json.stuck, undefined);
  assert.deepEqual([rows().at(-1).status, rows().at(-1).how, fs.readFileSync(path.join(d, 'stuck'), 'utf8')], [200, 'root', '']);
});

test('a delete or a start that finds its space dead says 503, and once root ended it the space comes back with its files', async (t) => {
  const put = (f, s) => fs.writeFileSync(path.join(dir, 'bin', f), s), ran = () => dockerLog().map((a) => a.slice(0, 2).join(' ')).filter((l) => /^(rm|start|run|volume|network) /.test(l));
  t.after(() => { for (const f of ['dead', 'running', 'gone', 'there', 'fail-on']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const d = fs.mkdtempSync(path.join(dir, 'midway-')), p = createProvisioner({ ...cfg, stateDir: d }, { token: loadToken(cfg.tokenFile), sleep: async () => {}, most: 400 });
  for (const id of ['pia', 'raf']) await p.verbs.create(id);
  for (const [id, verb] of [['pia', 'delete'], ['raf', 'start']]) {
    put('dead', `gfc-${id}`); clearDocker();
    await assert.rejects(p.verbs[verb](id), (e) => e.status === 503 && /root has to end it/.test(e.message), verb);
    assert.deepEqual(ran(), [verb === 'delete' ? 'rm --force' : `start gfc-${id}`], 'its files and its network were not touched');
    assert.ok(p.state().spaces[id].stuck > 0);
  }
  // Root ends pia's. Docker then finishes the rm nobody waited for, so there is nothing left to start.
  fs.rmSync(path.join(dir, 'bin', 'dead')); put('running', 'gfc-raf\n'); put('gone', 'gfc-pia'); put('there', 'gft-pia'); clearDocker(); await p.pulse();
  assert.deepEqual(ran(), ['start gfc-pia', 'network create', 'run --detach']); const run = dockerLog().find((a) => a[0] === 'run').join(' ');
  assert.match(run, /gfv-pia/); assert.equal(p.state().spaces.pia.stuck, undefined);
  // Its network went too: that is made. And one that cannot be made is said, with no container on a network that is not there.
  put('there', ''); clearDocker(); assert.equal((await p.verbs.start('pia')).status, 200); assert.deepEqual(ran(), ['start gfc-pia', 'network create', 'run --detach']);
  put('fail-on', 'network create'); clearDocker(); await assert.rejects(p.verbs.start('pia')); assert.deepEqual(ran(), ['start gfc-pia', 'network create']);
});

test('a space that was called dead on a machine that was only busy is given back, and a dead one is not', async (t) => {
  const put = (f, s) => fs.writeFileSync(path.join(dir, 'bin', f), s); let now = 1e12;
  t.after(() => { for (const f of ['dead', 'running', 'unhealthy']) fs.rmSync(path.join(dir, 'bin', f), { force: true }); });
  const d = fs.mkdtempSync(path.join(dir, 'busy-')), p = createProvisioner({ ...cfg, stateDir: d }, { token: loadToken(cfg.tokenFile), sleep: async () => {}, most: 400, clock: () => now });
  await p.verbs.create('sol'); put('dead', 'gfc-sol'); put('running', 'gfc-sol\n'); await assert.rejects(p.verbs.stop('sol'));
  const stuck = () => p.state().spaces.sol.stuck > 0, asks = async (min) => { now += min * 60e3; clearDocker(); await p.pulse(); return dockerLog().filter((a) => a[0] !== 'ps').length; };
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
