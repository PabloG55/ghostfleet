// A person's share of the disk: what happens near its end, for the rows that need no engine.
// isolation-rig.sh fills a real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { roomTick, logTick, memTick, toEnd, memWait, heldFile, HELD, OUT, MEM_OUT } from '../space/room.mjs';
import { spaceRoom, roomWords, roomNote, lineOf, MB } from '../../../lib/space-room.mjs';
import * as C from '../../../lib/ghost-capacity.mjs';
import { installWords, notStarted, startMs } from '../../../lib/ghost-browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const scratch = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-room-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const disk = (freeMb, totalMb = 4096) => () => ({ bsize: 4096, blocks: totalMb * 256, bavail: freeMb * 256 });
const at = (freeMb, totalMb) => spaceRoom({ space: () => true, statfs: disk(freeMb, totalMb) });

test('a space is almost full under 200 MB, or a tenth of a small share, and no other computer ever is', () => {
  assert.equal(at(199).low, true); assert.equal(at(201).low, false);
  assert.equal(at(51, 512).low, true); assert.equal(at(52, 512).low, false);
  assert.equal(lineOf(4096 * MB), 200 * MB);
  assert.equal(spaceRoom({ space: () => false, statfs: disk(1) }), null);
  assert.equal(spaceRoom({ space: () => true, statfs: () => { throw new Error('no'); } }), null, 'unreadable is not full');
});

test('almost full, a new ghost is refused in words, and one that is there is brought back', () => {
  const mem = { scope: 'space', total: 2048 * MB, available: 1900 * MB };
  const no = C.admit({ mem, disk: at(120) });
  assert.deepEqual([no.ok, no.why, no.left, no.total], [false, 'disk', 120 * MB, 4096 * MB]);
  const w = C.fullWords(no);
  assert.match(w.en, /almost full: 120 MB left of 4 GB\. Ask a ghost to delete/);
  assert.match(w.es, /casi lleno: quedan 120 MB de 4 GB\. Pídele a un ghost/);
  assert.equal(C.admit({ mem, disk: at(900) }).ok, true);
  assert.equal(C.admit({ mem, disk: null }).ok, true);
  // lib/ghosts.mjs asks the disk only where a ghost is made: a start, a restart and a wake pass cap: false.
  assert.match(fs.readFileSync(path.join(ROOT, 'lib/ghosts.mjs'), 'utf8'), /disk: cap \? spaceRoom\(\) : null/);
});

test("the ghost is told with every prompt while its space is almost full, and never otherwise", (t) => {
  // The hook as Claude runs it. statfs cannot be handed to it, so a stand-in is loaded before it.
  const d = scratch(t), pre = path.join(d, 'pre.mjs');
  const run = (freeMb, space = '1') => {
    fs.writeFileSync(pre, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; fs.statfsSync = () => ({ bsize: 4096, blocks: ${4096 * 256}, bavail: ${freeMb * 256} }); syncBuiltinESMExports();`);
    const r = spawnSync(process.execPath, ['--import', pre, path.join(ROOT, 'hooks/fleet-ghost-owner.mjs'), '--dir', d], { input: JSON.stringify({ prompt: 'hello' }), encoding: 'utf8', env: { ...process.env, GHOSTFLEET_SPACE: space } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.equal(run(120), `${roomNote(at(120))}\n`);
  assert.equal(run(2000), '');
  assert.equal(run(120, ''), '', 'an ordinary computer');
});

test('the room held back is given when the rest is gone, once, and made again only when it is not what would fill the disk', (t) => {
  const home = scratch(t), f = heldFile(home), held = 2 * MB;
  const tick = (freeMb) => roomTick({ home, statfs: disk(freeMb), held });
  assert.equal(tick(4000), 'held');
  assert.equal(fs.statSync(f).size, held);
  assert.ok(fs.statSync(f).blocks * 512 >= held, 'it holds real blocks and not a hole');
  assert.equal(tick(4000), null, 'held already');
  assert.equal(tick(100), null, 'low is not gone');
  assert.equal(tick(7), 'given');
  assert.equal(fs.existsSync(f), false);
  assert.equal(tick(7), null);
  assert.equal(tick(OUT / MB + 5), null, 'not taken back from what was just freed');
  assert.equal(tick(OUT / MB + 7), 'held');
  assert.equal(HELD, 64 * MB);
});

test("fleet-serve's log is cut to its last megabyte at whole lines, and what has it open goes on writing at its end", (t) => {
  const f = path.join(scratch(t), 'serve.log'), out = fs.openSync(f, 'a');
  for (let i = 0; i < 400; i++) fs.writeSync(out, `${String(i).padStart(7, '0')} ${'x'.repeat(90)}\n`);
  assert.equal(logTick(f, { most: 30000, keep: 5000 }), true);
  assert.equal(logTick(f, { most: 30000, keep: 5000 }), false);
  fs.writeSync(out, 'after\n'); fs.closeSync(out);
  const l = fs.readFileSync(f, 'utf8').split('\n');
  assert.match(l[0], /^00003\d\d x+$/); assert.equal(l.at(-3).slice(0, 7), '0000399'); assert.equal(l.at(-2), 'after');
  assert.ok(fs.statSync(f).size < 5100);
});

test('a browser that is missing or does not start in a space is not something the person is told to install', () => {
  assert.doesNotMatch(installWords('linux', true), /apt|npx|sudo|Install /);
  assert.match(installWords('linux', true), /whoever runs the server/);
  assert.match(installWords('linux', false), /sudo apt install chromium/);
  const e = new Error('no chrome: spawn ENOMEM');
  assert.match(notStarted(e, true), /^the browser did not start: no chrome: spawn ENOMEM\. This space may be out of memory/);
  assert.equal(notStarted(e, false), 'the browser did not start: no chrome: spawn ENOMEM');
  // Memory is named where it is short, and nowhere else: a slow start is not a reason to end one's work.
  const slow = new Error('it took too long, no answer in 75s');
  assert.match(notStarted(slow, true), /^the browser did not start: it took too long, no answer in 75s\. Try once more\. If it still does not start, tell the person/);
  assert.match(notStarted(slow, true, true), /This space may be out of memory/); assert.doesNotMatch(notStarted(slow, false, true), /memory|space/);
  assert.deepEqual([startMs(true), startMs(false)], [75000, 30000]);
});

test('a space reads its memory as its own where the cgroups say nothing, and four ghosts fit where one did', (t) => {
  // What gVisor shows inside a 2 GB space: the older cgroup layout, and a meminfo that is the space's.
  const root = scratch(t);
  fs.mkdirSync(path.join(root, 'proc/self'), { recursive: true });
  fs.writeFileSync(path.join(root, 'proc/self/cgroup'), '7:pids:/b4\n6:memory:/b4\n1:cpu:/b4\n');
  fs.writeFileSync(path.join(root, 'proc/meminfo'), 'MemTotal:        2097152 kB\nMemFree:         1951824 kB\nMemAvailable:    1951824 kB\n');
  const read = (space) => C.admit({ mem: C.readMemory({ root, platform: 'linux', space: () => space }) });
  assert.deepEqual([read(true).scope, read(true).reserve, read(true).fits], ['space', 256 * MB, 4]);
  assert.deepEqual([read(false).scope, read(false).fits], ['host', 2]);
});

test('when memory is nearly gone the biggest program is ended, never what the space itself is, and a ghost only when nothing else is big', (t) => {
  const proc = scratch(t), ended = [];
  const put = (availMb, list) => {
    fs.rmSync(proc, { recursive: true, force: true }); fs.mkdirSync(proc);
    fs.writeFileSync(path.join(proc, 'meminfo'), `MemTotal:        2097152 kB\nMemAvailable:    ${availMb * 1024} kB\n`);
    for (const [pid, args, mb] of list) { fs.mkdirSync(path.join(proc, String(pid))); fs.writeFileSync(path.join(proc, String(pid), 'cmdline'), args.split(' ').join('\0') + '\0'); fs.writeFileSync(path.join(proc, String(pid), 'status'), `Name:\tx\nVmRSS:\t  ${mb * 1024} kB\n`); }
  };
  const tick = () => memTick({ proc, self: 7, mark: () => ended.push('mark'), kill: (pid, sig) => ended.push([pid, sig]) }).ended?.pid ?? null;
  const space = [[1, 'docker-init -- entry.sh', 900], [7, 'node /opt/ghostfleet/ee/ghosts-team/space/gate.mjs', 900], [8, 'node /home/ghost/.local/share/ghostfleet/bin/fleet-serve.mjs', 900], [9, 'tmux -L cf-ghosts new', 900]];
  const claude = [20, '/home/ghost/.local/bin/claude --resume', 700], page = [30, '/opt/chromium/headless_shell --type=renderer', 300];
  put(MEM_OUT / MB + 1, [...space, claude, page]); assert.equal(tick(), null, 'there is room');
  put(MEM_OUT / MB - 1, [...space, claude, page]); assert.equal(tick(), 30, 'the page before the ghost, though the ghost is bigger');
  put(10, [...space, claude, [31, 'sleep 5', 1]]); assert.equal(tick(), 20, 'nothing else would help');
  put(10, space); assert.equal(tick(), null, 'nothing that is not the space');
  assert.deepEqual(ended, ['mark', [30, 'SIGKILL'], 'mark', [20, 'SIGKILL']], 'the time is left before each, for a browser to say why');
  assert.equal(toEnd([]), null);
  // Whatever is left, a gigabyte a second is met with half of the last room still there.
  for (let free = 1900 * MB; ; ) { const next = free - memWait(free) * 1.024 * MB; if (free < MEM_OUT) { assert.ok(free >= MEM_OUT / 2 - 64 * MB, `${free / MB}`); break; } assert.ok(next > 0, 'gone before the next look'); free = next; }
  assert.ok(memWait(1900 * MB) >= 800, 'at rest it hardly looks');
});
