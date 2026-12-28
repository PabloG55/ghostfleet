// host/box.sh check, run whole: the shell of the machine that carries the box, and the part that runs in
// it, by its node. Docker is pretended, by a program that answers from a file and can hang as a real one
// does of a space whose sandbox is dead: for ever, with its pipe open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BOX_SH = fileURLToPath(new URL('../host/box.sh', import.meta.url));
const H = '/opt/ghostfleet/current/ee/ghosts-team', MIN = 60e3;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const DOCKER = `#!${process.execPath}
const fs = require('fs'), cp = require('child_process'), a = process.argv.slice(2), w = JSON.parse(fs.readFileSync(process.env.WORLD, 'utf8'));
const hang = () => { fs.appendFileSync(process.env.WORLD + '.pids', process.pid + '\\n'); setInterval(() => {}, 1000); };
const answer = (v) => (v === 'hang' ? hang() : v == null ? process.exit(1) : console.log(v));
if (a[0] === 'exec') { const r = cp.spawnSync(process.execPath, a.slice(4), { stdio: 'inherit' }); process.exit(r.status); }
else if (a[0] === 'info') answer(a.includes('--format') ? '/' : w.info);
else if (a[0] === 'ps') answer(a.includes('-aq') ? Object.keys(w.beside).join('\\n') : Object.keys(w.spaces).join('\\n'));
else if (a[0] === 'inspect') answer(a.join(' ').includes('{{.State.Running}}') ? w.box : a.map((x) => w.spaces[x] ?? w.beside[x]).find((x) => x !== undefined));
else process.exit(1);
`;
const CURL = `#!${process.execPath}
const w = JSON.parse(require('fs').readFileSync(process.env.WORLD, 'utf8')), ip = /\\/\\/([^:/]*)/.exec(process.argv.at(-1))[1];
process.stdout.write(w.silent.includes(ip) ? '000' : '401');
`;

function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gft-box-')), bin = path.join(dir, 'bin'), root = path.join(dir, 'root'), world = path.join(dir, 'world.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(bin);
  for (const [n, s] of [['docker', DOCKER], ['curl', CURL]]) fs.writeFileSync(path.join(bin, n), s, { mode: 0o755 });
  const put = (f, s) => { fs.mkdirSync(path.dirname(root + f), { recursive: true }); fs.writeFileSync(root + f, s); };
  const wall = (f, s = 'exit 0') => put(`${H}/${f}`, s);
  for (const f of ['host/gvisor.sh', 'host/disk.sh', 'net/firewall.sh']) wall(f);
  const w = { box: 'true', info: 'ok', spaces: {}, beside: { neighbour: '/neighbour abc 2026-01-01T00:00:00Z 0 running healthy' }, silent: [] };
  const list = {};
  // A space as Docker shows it, and as the provisioner has it written down.
  let ip = 1;
  const space = (id, o = {}) => {
    const { state = 'running', runtime = 'ghostfleet-space', up = 60 * MIN, again = 0, hang = false, silent = false, rec = { state: 'running' }, absent = false } = o, at = `172.30.0.${++ip}`;
    if (!absent) w.spaces[`gfc-${id}`] = hang ? 'hang' : `${state} ${runtime} ${ago(up)} ${state === 'exited' ? ago(30 * MIN) : '0001-01-01T00:00:00Z'} ${again} ${state === 'running' ? at : ''}`;
    if (silent) w.silent.push(at);
    list[id] = rec;
  };
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, WORLD: world, GHOSTFLEET_BOX_ROOT: root, GHOSTFLEET_BOX_NOTE: path.join(dir, 'beside'), GHOSTFLEET_BOX_AGAIN: '0.2', GHOSTFLEET_LEAVE_DISK_GB: '0', GHOSTFLEET_LEAVE_MEM_MB: '0' };
  const save = () => { fs.writeFileSync(world, JSON.stringify(w)); put('/var/lib/ghostfleet-prov/spaces.json', JSON.stringify({ spaces: list })); };
  const sh = (args, over = {}) => new Promise((r) => {
    save(); const t0 = Date.now(), c = spawn('sh', [BOX_SH, ...args], { env: { ...env, ...over } }); let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => r({ code, out: out.replace(/\n$/, ''), err, ms: Date.now() - t0 }));
  });
  const check = async (over) => { const r = await sh(['check', 'box'], over); assert.equal(r.out.split('\n').length, 1, `one line: ${r.out}`); return r; };
  return { w, list, space, wall, put, sh, check, world, note: () => sh(['note', 'box']) };
}
const log = (r, ...rows) => r.put('/var/lib/ghostfleet-end/log', rows.map(([ms, c, word]) => `${Math.floor((Date.now() - ms) / 1000)} ${c} ${word}\n`).join(''));
const audit = (r, ...rows) => r.put('/var/lib/ghostfleet-prov/audit.jsonl', rows.map(([ms, o]) => JSON.stringify({ ts: ago(ms), verb: 'revive', id: 'ana', status: 200, ...o }) + '\n').join(''));
const DOWN = (c) => `docker exec box sh ${H}/host/gvisor.sh end ${c}`;

test('all is well: 0, and the numbers; a space put away and one just started are no fault', async (t) => {
  const r = rig(t);
  r.space('ana'); r.space('bob'); r.space('cat', { state: 'exited', rec: { state: 'archived' } }); r.space('dan', { up: 5000, silent: true });
  r.w.spaces.brave_turing = `running runc ${ago(500)} 0001-01-01T00:00:00Z 0 `;   // the helper that makes somebody's volume
  await r.note();
  const a = await r.check();
  assert.equal(a.code, 0, a.out + a.err);
  assert.match(a.out, /^OK: spaces 3 up, 1 stopped; 1 beside as noted; \d+ GB of disk and \d+ MB of memory free$/);
  assert.equal(a.err, '');
});

test('dead spaces: how many, since when, what to type, and an end to it although Docker never answers', async (t) => {
  const r = rig(t), since = Date.UTC(2026, 11, 27, 14, 5);
  for (let i = 0; i < 12; i++) r.space(`s${i}`, { hang: true });
  r.space('ana'); r.space('known', { hang: true, rec: { state: 'running', stuck: since } });
  await r.note();
  const a = await r.check();
  assert.equal(a.code, 1);
  assert.ok(a.ms < 20000, `it took ${a.ms} ms`);
  assert.match(a.out, /^NOT OK: 13 spaces are down since 27 Dec 14:05 UTC\. The box tries by itself\. If this stays for 15 minutes, type: /);
  assert.ok(a.out.includes(DOWN('gfc-s0 gfc-s1')) && a.out.includes('gfc-known'), a.out);
  assert.match(a.err, /gfc-known is dead since 27 Dec 14:05 UTC/);
  assert.match(a.err, /spaces 1 up, 0 stopped/);
  const left = fs.readFileSync(`${r.world}.pids`, 'utf8').trim().split('\n').filter((p) => { try { process.kill(Number(p), 0); return true; } catch { return false; } });
  assert.deepEqual(left, [], 'no docker is left hanging behind it');
});

test('the line stays the same while the fault does, and says so when the box gave up', async (t) => {
  const r = rig(t);
  r.space('ana', { hang: true, rec: { state: 'running', stuck: Date.now() - 20 * MIN } });
  await r.note();
  const a = await r.check(), b = await r.check();
  assert.equal(a.out, b.out);
  log(r, [40 * MIN, 'gfc-ana', 'ended'], [30 * MIN, 'gfc-ana', 'failed'], [5 * MIN, 'gfc-ana', 'gave-up'], [2 * MIN, '-', 'refused']);
  const c = await r.check();
  assert.match(c.out, /The box gave up on it\. Type: docker exec box sh /);
  assert.match(c.out, /held something that is no space of ours/);
  // Ended again after that: it is trying once more.
  log(r, [30 * MIN, 'gfc-ana', 'gave-up'], [5 * MIN, 'gfc-ana', 'ended']);
  assert.doesNotMatch((await r.check()).out, /gave up/);
  // A program that hung a fourth time: Docker answers for that one, so root's log says nothing about it.
  log(r); r.list.ana.gaveUp = true;
  assert.match((await r.check()).out, /The box gave up on it\. Type: docker exec box sh /);
});

test('each other way to be down, with what to type for it', async (t) => {
  for (const [o, says] of [
    [{ silent: true }, /^NOT OK: 1 space is down\. The box tries by itself\. .*gvisor\.sh end gfc-ana$/],
    [{ silent: true, up: 5000, again: 9 }, /^NOT OK: 1 space is down\. /],             // falls over at every start
    [{ state: 'paused' }, /^NOT OK: 1 space is down\. Type: docker exec box docker unpause gfc-ana$/],
    [{ state: 'exited' }, /^NOT OK: 1 space is down since .* UTC\. Type: docker exec box docker start gfc-ana$/],
    [{ absent: true }, /^NOT OK: 1 space is down\. .*journalctl -u ghostfleet-provisioner/],
    [{ runtime: 'runc' }, /^NOT OK: 1 space is running outside the sandbox\.$/],
  ]) {
    const r = rig(t); r.space('bob'); r.space('ana', o); await r.note();
    const a = await r.check();
    assert.equal(a.code, 1, JSON.stringify(o)); assert.match(a.out, says);
  }
});

test('a space that is down for a moment only, while it is started, is not reported', async (t) => {
  const r = rig(t); r.space('ana', { state: 'exited' }); await r.note();
  const looking = r.check({ GHOSTFLEET_BOX_AGAIN: '3' });
  await new Promise((x) => setTimeout(x, 1500));
  r.space('ana'); fs.writeFileSync(r.world, JSON.stringify(r.w));
  assert.equal((await looking).code, 0);
});

test('one answer that Docker was too busy for is not a dead space: nobody is called for it', async (t) => {
  const r = rig(t); r.space('ana', { hang: true }); r.space('bob'); await r.note();
  const looking = r.check();
  await new Promise((x) => setTimeout(x, 1500));       // the first question hangs already; the second is answered
  r.space('ana'); fs.writeFileSync(r.world, JSON.stringify(r.w));
  const a = await looking; assert.equal(a.code, 0, a.out);
});

test('a space whose gate is silent is busy, as long as the provisioner looks at it and has not ended it', async (t) => {
  for (const [watch, says, why] of [
    [{ at: 1, quiet: { ana: 4 } }, /^OK: spaces 2 up, 1 of them busy, 0 stopped; /, /gfc-ana is busy: its gate gives no answer since .* UTC, and after ten minutes of that it is ended and started again/],
    [{ at: 1, quiet: {} }, /^OK: spaces 2 up, 1 of them busy, 0 stopped; /, /gfc-ana is busy: its gate gives no answer, and/],     // Docker did not call it unhealthy yet
    [{ at: 1, quiet: { ana: 16 } }, /^NOT OK: 1 space is down since .* UTC\. The box tries by itself\. .*gvisor\.sh end gfc-ana$/, /gfc-ana is silent since/],
    [{ at: 6, quiet: { ana: 7 } }, /^NOT OK: 1 space is down since /, /gfc-ana is silent/],                                        // nobody looks
    [null, /^NOT OK: 1 space is down\. /, /gfc-ana is silent/],
  ]) {
    const r = rig(t); r.space('bob'); r.space('ana', { silent: true }); await r.note(); const ms = (m) => Date.now() - m * MIN;
    if (watch) r.put('/var/lib/ghostfleet-prov/watch', JSON.stringify({ at: ms(watch.at), quiet: Object.fromEntries(Object.entries(watch.quiet).map(([k, m]) => [k, ms(m)])) }));
    const a = await r.check(); assert.match(a.out, says); assert.match(a.err, why); assert.equal(a.code, a.out.startsWith('OK') ? 0 : 1);
  }
});

test('how often spaces were ended and started again in a day is in the line, also when all is well', async (t) => {
  const r = rig(t); r.space('ana'); await r.note();
  log(r, [2 * MIN, 'gfc-ana', 'ended'], [25 * 60 * MIN, 'gfc-ana', 'ended']); audit(r, [90 * MIN, { how: 'watcher' }], [80 * MIN, { how: 'root' }]);
  const a = await r.check(); assert.equal(a.code, 0); assert.match(a.out, /^OK: spaces 1 up, 0 stopped, 2 ended and started again in 24 hours; /);
});

test('a box that heals itself more than three times a day is not well', async (t) => {
  const r = rig(t); r.space('ana'); await r.note();
  log(r, [2 * MIN, 'gfc-ana', 'ended'], [90 * MIN, 'gfc-ana', 'ended'], [25 * 60 * MIN, 'gfc-ana', 'ended'], [3 * 60 * MIN, 'gfc-ana', 'failed']);
  // Of the audit only what the watcher did alone: the same healing by root is in the log already.
  audit(r, [60 * MIN, { how: 'watcher' }], [2 * MIN, { how: 'root' }], [3 * MIN, { how: 'alive' }], [4 * MIN, { status: 500 }], [30 * 60 * MIN, { how: 'watcher' }]);
  assert.equal((await r.check()).code, 0, 'three is still well');
  audit(r, [60 * MIN, { how: 'watcher' }], [50 * MIN, { how: 'watcher' }]);
  const a = await r.check();
  assert.equal(a.code, 1);
  assert.match(a.out, /^NOT OK: The box had to bring spaces back more than 3 times in 24 hours\. Look: /);
  assert.equal((await r.check({ GHOSTFLEET_HEALED_A_DAY: '9' })).code, 0);
});

test('a wall that is down or does not answer, what stands beside, and a box that is not there', async (t) => {
  const r = rig(t); r.space('ana'); await r.note();
  r.wall('net/firewall.sh', 'echo "firewall.sh: the table is not loaded" >&2; exit 3');
  let a = await r.check();
  assert.deepEqual([a.code, a.out], [1, 'NOT OK: Not in order: the firewall.']);
  assert.match(a.err, /net\/firewall\.sh status: firewall\.sh: the table is not loaded/);
  r.wall('net/firewall.sh');
  // Whose it is stays off the phone: it is somebody else's work.
  r.w.beside.neighbour = r.w.beside.neighbour.replace('healthy', 'unhealthy');
  a = await r.check();
  assert.match(a.out, /^NOT OK: 1 of what stands beside the box changed\./); assert.doesNotMatch(a.out, /neighbour/); assert.match(a.err, /neighbour was: running healthy/);
  await r.note();
  r.w.info = null;
  assert.match((await r.check()).out, /^NOT OK: The Docker in the box does not answer\. Type: /);
  r.w.box = 'false';
  assert.equal((await r.check()).out, 'NOT OK: The box is not running. Type: docker start box');
});

test('no name of a person is on the line', async (t) => {
  // On a server for people an id is made up (docs/ghosts-team.md, "A server for people"); it is all there is.
  const r = rig(t); r.space('p-6f7edf55c1b0', { silent: true, rec: { state: 'running', name: 'Ana Maria', email: 'ana@acme.example' } }); await r.note();
  const a = await r.check();
  assert.doesNotMatch(a.out + a.err, /Ana|acme|172\.30/);
});
