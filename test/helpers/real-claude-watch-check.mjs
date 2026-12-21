// test/helpers/real-claude-watch-check.mjs — the real-claude watch's verdicts, on process tables
// written out by hand, so the moment that matters can be asked about every time.
//
//     node test/helpers/real-claude-watch-check.mjs      # "name <US> want <US> got" rows
//
// The moment is a sanctioned start seen only as it exits: ps lists it by its kernel name in
// parentheses, its environment is gone, and so is its marked shell's. On a real machine that is a
// sample landing inside a few milliseconds, which is why it showed in 2 of 20 runs and never on
// demand. Here the table says so directly (test/helpers/real-claude-watch.mjs says why each
// verdict is what it is). Every row has its other direction beside it: an exemption proven only
// by a run that started nothing would pass for a watch that exempts everything.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watcher, OK_DIR } from './real-claude-watch.mjs';

const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push([name, want, got].join(US));

const run = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-rcw.')));
const okDir = path.join(run, OK_DIR);
const REAL = '/opt/acme/lib/claude-code/bin/claude.exe';
const SUITE = 100;

// A table: [pid, ppid, comm] rows. Environments: pid -> text; anything not named is unreadable.
const table = (...rs) => new Map(rs.map(([pid, ppid, comm]) => [pid, { pid, ppid, comm }]));
const make = (lists, envs = {}) => {
  const queue = [...lists];
  return watcher({ run, suite: SUITE, real: REAL, okDir,
    list: () => (queue.length > 1 ? queue.shift() : queue[0]),
    envOf: (pid) => envs[pid] || '' });
};
const write = (pid, agoMs) => {
  fs.mkdirSync(okDir, { recursive: true });
  const f = path.join(okDir, String(pid));
  fs.writeFileSync(f, '');
  const t = new Date(Date.now() - agoMs);
  fs.utimesSync(f, t, t);
};
const clear = () => fs.rmSync(okDir, { recursive: true, force: true });
const hits = (w) => w().join(' | ');   // one row per line: a hit per ' | '

// 1. The measured case: `claude plugin --help` through real_claude, caught as it exits. Three of
//    the suite's subshells, the marked shell, the claude; all of them leaving, nothing readable.
const leaving = table([SUITE, 1, 'bash'], [201, SUITE, '(bash)'], [202, 201, '(bash)'], [203, 202, '(bash)'],
                      [204, 203, '(bash)'], [205, 204, '(claude.exe)'], [999, 1, 'claude']);
clear(); write(204, 500);
is('a sanctioned start seen only as it exits, its marked shell gone too, is not this run\'s', '',
   hits(make([leaving])));
clear();
is('...and the same start with no mark written down is, named with its parents',
   '205 (claude.exe) [environment unreadable] < 204 (bash) < 203 (bash) < 202 (bash) < 201 (bash) < the suite',
   hits(make([leaving])));

// 2. What a sanctioned start starts: `claude plugin test`'s workers, whose own environment has no
//    mark. The launcher is listed by the link it was started through, so it is no candidate itself.
const workers = table([SUITE, 1, 'bash'], [303, SUITE, 'bash'], [304, 303, 'bash'],
                      [305, 304, '/usr/local/bin/claude'], [306, 305, REAL], [307, 305, '(claude.exe)']);
const workerEnv = { 306: `${REAL} plugin test --file band.test.ts HOME=${run}/home` };
clear(); write(304, 500);
is('a sanctioned start\'s workers are not this run\'s, whoever\'s environment is unreadable', '',
   hits(make([workers], workerEnv)));
clear();
is('...and the same workers with no mark anywhere are',
   `306 ${REAL} plugin test --file band.test.ts HOME=<run>/home < 305 /usr/local/bin/claude < 304 bash < 303 bash < the suite | `
   + '307 (claude.exe) [environment unreadable] < 305 /usr/local/bin/claude < 304 bash < 303 bash < the suite',
   hits(make([workers], workerEnv)));
is('...and the launcher\'s mark, readable, still covers them', '',
   hits(make([workers], { ...workerEnv, 305: '/usr/local/bin/claude plugin test GF_REAL_CLAUDE_OK=1 HOME=/x' })));

// 3. A written-down mark is honoured only while its shell is alive. Its pid, missing from a
//    listing begun well after it was written, is retired, and the next process to get that pid
//    is not exempt by it; a NEW writing of the same pid (a new marked shell) is honoured again.
clear(); write(504, 10_000);
const before = table([SUITE, 1, 'bash'], [999, 1, 'claude']);
const reused = table([SUITE, 1, 'bash'], [504, SUITE, 'bash'], [505, 504, '(claude.exe)']);
const w3 = make([before, reused, table([SUITE, 1, 'bash'], [504, SUITE, 'bash'], [506, 504, '(claude.exe)'])]);
w3();
is('a pid whose marked shell has gone exempts nobody who gets that pid next',
   '505 (claude.exe) [environment unreadable] < 504 bash < the suite', hits(w3));
write(504, 0);
is('...and a new marked shell with that pid is honoured', '', hits(w3));

// 4. A listing that came back empty (ps could not be started) retires nothing: the shell was
//    there all along, and its claude is exempt in the next sample.
clear(); write(604, 10_000);
const w4 = make([new Map(), table([SUITE, 1, 'bash'], [604, SUITE, 'bash'], [605, 604, '(claude.exe)'])]);
w4();
is('a listing that came back empty retires no written mark', '', hits(w4));

// 5. Nothing about the rest is widened. A real claude under the suite with neither a written
//    mark nor a readable one is this run's, alive or not; one that is not under the suite is
//    this run's only when its environment names the run; and a stub named `claude` is no claude.
clear();
const plain = table([SUITE, 1, 'bash'], [404, SUITE, 'bash'], [405, 404, REAL]);
is('an unmarked real claude under the suite is this run\'s',
   `405 ${REAL} auth status < 404 bash < the suite`, hits(make([plain], { 405: `${REAL} auth status` })));
is('...and one that carries the mark is not', '',
   hits(make([plain], { 405: `${REAL} auth status GF_REAL_CLAUDE_OK=1` })));
const away = table([SUITE, 1, 'bash'], [704, 1, 'tmux'], [705, 704, REAL]);
is('a real claude elsewhere on the machine is not this run\'s', '',
   hits(make([away], { 705: `${REAL} HOME=/home/someone` })));
is('...unless its environment names the run', `705 ${REAL} HOME=<run>/home < 704 tmux`,
   hits(make([away], { 705: `${REAL} HOME=${run}/home` })));
is('a stub named claude is not a claude', '',
   hits(make([table([SUITE, 1, 'bash'], [804, SUITE, '/usr/local/bin/stub/claude'])], { 804: 'bash claude' })));

fs.rmSync(run, { recursive: true, force: true });
console.log(rows.join('\n'));
