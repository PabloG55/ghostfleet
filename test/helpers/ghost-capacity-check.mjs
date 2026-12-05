#!/usr/bin/env node
// Room for another ghost (lib/ghost-capacity.mjs), read from real captures: a Mac's vm_stat and
// ps, a Linux host's /proc/meminfo, a 2 GB container's cgroup with its memory full and with most
// of it page cache, and a container's /proc/<pid>/status tree (test/fixtures/memory). Every figure
// below is written out, never taken from the module it checks.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows.
// CAPACITY_CHECK_SOURCE=<dir> imports the module from there instead of this checkout, which is how
// a deliberately broken copy is watched turning these rows red.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const C = await import(pathToFileURL(path.join(process.env.CAPACITY_CHECK_SOURCE || root, 'lib/ghost-capacity.mjs')).href);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const F = path.join(root, 'test/fixtures/memory');
const MB = 1024 * 1024;
const mb = (x) => Math.round(x / MB);
const at = (n) => path.join(F, n);
const shape = (m) => (m ? { scope: m.scope, total: mb(m.total), available: mb(m.available), reserve: mb(C.reserveFor(m)) } : null);

// ── what is left: the reading each kind of machine gets ──
// The Mac: what Activity Monitor calls Memory Used (app memory, wired, compressed) taken from the
// total. Not os.freemem (1.3 GB on this capture: free pages only) and not free + inactive +
// purgeable + speculative (21.6 GB: counts file cache that is not free).
is('a Mac reads what Activity Monitor would leave of its 64 GB', { scope: 'host', total: 65536, available: 14681, reserve: 6554 },
   shape(C.readMemory({ root: at('mac') })));
is('a Linux host reads MemAvailable, and keeps a GB or a tenth free', { scope: 'host', total: 23995, available: 22828, reserve: 2399 },
   shape(C.readMemory({ root: at('linux-host') })));
// A space's limit is its cgroup's, never the host's MemAvailable, which inside a container is the
// whole machine's.
is('a 2 GB space reads its cgroup: limit minus what it holds', { scope: 'space', total: 2048, available: 385, reserve: 256 },
   shape(C.readMemory({ root: at('linux-2g-full') })));
// Page cache the kernel drops on demand is not held: memory.current counts it.
is('...and its page cache counts as room', { scope: 'space', total: 2048, available: 821, reserve: 256 },
   shape(C.readMemory({ root: at('linux-2g-cache') })));
const raw = (f) => Number(fs.readFileSync(path.join(at('linux-2g-cache'), 'sys/fs/cgroup', f), 'utf8').trim());
is('...where memory.max minus memory.current alone would say 221 MB, and refuse', 221, mb(raw('memory.max') - raw('memory.current')));
const blank = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-capacity-'));
is('a machine that says nothing is not measured', null, C.readMemory({ root: blank }));
is('...and not refused for it', { ok: true, known: false }, (({ ok, known }) => ({ ok, known }))(C.admit({ mem: null, trees: [], count: 40 })));
fs.rmSync(blank, { recursive: true, force: true });

// ── what one ghost costs: its pane's whole process tree ──
const macTable = C.processTable({ root: at('mac') });
const macPanes = fs.readFileSync(at('mac/panes'), 'utf8').trim().split(/\s+/).map(Number);
const macTrees = macPanes.map(p => C.treeRss(macTable, p));
is('24 claude sessions on a Mac, each tree summed from ps', [24, 389, 1587], [macTrees.length, mb(Math.min(...macTrees)), mb(Math.max(...macTrees))]);
const lt = C.processTable({ root: at('linux-procs') });
is('a container\'s tree is read from /proc/<pid>/status', 396496, C.treeRss(lt, Number(fs.readFileSync(at('linux-procs/panes'), 'utf8').trim())) / 1024);
is('the estimate is their median', 517, mb(C.admit({ mem: null, trees: macTrees }).estimate));
is('...and 400 MB when no ghost runs to measure', 400, mb(C.admit({ mem: null, trees: [] }).estimate));
is('...and never under 400 MB', 400, mb(C.admit({ mem: null, trees: [100 * MB, 120 * MB] }).estimate));

// ── the rule: available − reserve ≥ estimate ──
const full = C.admit({ mem: C.readMemory({ root: at('linux-2g-full') }), trees: macTrees });
is('a full 2 GB space refuses the next ghost', { ok: false, why: 'memory', left: 129, fits: 0 }, { ok: full.ok, why: full.why, left: mb(full.left), fits: full.fits });
const cache = C.admit({ mem: C.readMemory({ root: at('linux-2g-cache') }), trees: macTrees });
is('the same space, its memory mostly cache, takes one more', { ok: true, left: 565, fits: 1 }, { ok: cache.ok, left: mb(cache.left), fits: cache.fits });
const mac = C.admit({ mem: C.readMemory({ root: at('mac') }), trees: macTrees, count: 24 });
is('the Mac with its 24 sessions has room for 15 more', { ok: true, fits: 15 }, { ok: mac.ok, fits: mac.fits });
const two = { scope: 'space', total: 2048 * MB, available: 2048 * MB };
is('an empty 2 GB space holds 3 ghosts the size of these, 4 at the floor', [3, 4],
   [C.admit({ mem: two, trees: macTrees }).fits, C.admit({ mem: two, trees: [] }).fits]);
// NO COUNT. The thirteenth ghost was refused for being the thirteenth; now only memory decides.
const roomy = C.readMemory({ root: at('linux-host') });
is('with room, a thirteenth ghost is allowed', true, C.admit({ mem: roomy, trees: macTrees.slice(0, 12), count: 12 }).ok);
is('...and a fortieth', true, C.admit({ mem: roomy, trees: macTrees, count: 39 }).ok);
is('the owner\'s own cap still refuses, with room to spare', { ok: false, why: 'cap', cap: 3 },
   (({ ok, why, cap }) => ({ ok, why, cap }))(C.admit({ mem: roomy, trees: [], count: 3, cap: 3 })));
is('...and below it, memory decides', true, C.admit({ mem: roomy, trees: [], count: 2, cap: 3 }).ok);

// ── what the owner is told, in both languages ──
const w = C.fullWords(C.admit({ mem: C.readMemory({ root: at('linux-2g-full') }), trees: [500 * MB, 600 * MB] }));
is('refused, it says what is full, what the ghosts use and what to do',
   'Memory is full: 2 ghosts use about 1.1 GB, and a new one needs about 0.5 GB, more than the 0.1 GB this space has left. Stop or remove a ghost, or give this space more memory.', w.en);
is('...and says it in Spanish',
   'La memoria está llena: 2 ghosts usan unos 1,1 GB, y uno nuevo necesita unos 0,5 GB, más de los 0,1 GB que le quedan a este espacio. Detén o quita un ghost, o dale más memoria a este espacio.', w.es);
const hw = C.fullWords(C.admit({ mem: { scope: 'host', total: 16384 * MB, available: 1200 * MB }, trees: [700 * MB] }));
is('...and names this machine when it is not a space', true, /1 ghost uses about 0\.7 GB.*this machine has left.*give this machine more memory/.test(hw.en));
const none = C.fullWords(C.admit({ mem: C.readMemory({ root: at('linux-2g-full') }), trees: [] }));
is('...and with no ghost running, says something else holds the memory rather than to stop a ghost',
   ['Memory is full: a new ghost needs about 0.4 GB, more than the 0.1 GB this space has left. No ghost is running, so something else is using the memory: close it, or give this space more memory.',
    'La memoria está llena: un ghost nuevo necesita unos 0,4 GB, más de los 0,1 GB que le quedan a este espacio. No hay ningún ghost en marcha, así que otra cosa está usando la memoria: ciérrala, o dale más memoria a este espacio.'],
   [none.en, none.es]);
const cw = C.fullWords(C.admit({ mem: roomy, trees: [], count: 3, cap: 3 }));
is('the cap says it is the cap', true, /CLAUDE_FLEET_GHOSTS_MAX/.test(cw.en) && /CLAUDE_FLEET_GHOSTS_MAX/.test(cw.es));

// ── this machine, live: measured, and its own process found ──
const live = C.readMemory();
is('this machine is measured', true, !!live && live.available > 0 && live.available <= live.total);
const self = C.processTable().find(r => r.pid === process.pid);
is('...and this process is found in its process table, with a size', true, !!self && self.rss > 0);

process.stdout.write(rows.join('\n') + '\n');
