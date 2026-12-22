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
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watcher, listPs, readEnv, OK_DIR } from './real-claude-watch.mjs';

const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push([name, want, got].join(US));

const run = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-rcw.')));
const okDir = path.join(run, OK_DIR);
const REAL = '/opt/acme/lib/claude-code/bin/claude.exe';
const SUITE = 100;

// A table: [pid, ppid, comm, kname] rows, kname only where the kernel's name is asked (macOS).
// Environments and arguments: pid -> text; anything not named is unreadable.
const table = (...rs) => new Map(rs.map(([pid, ppid, comm, kname = '']) => [pid, { pid, ppid, comm, kname }]));
const make = (lists, envs = {}, args = {}, real = REAL) => {
  const queue = [...lists];
  return watcher({ run, suite: SUITE, real, okDir,
    list: () => (queue.length > 1 ? queue.shift() : queue[0]),
    envOf: (pid) => envs[pid] || '', argsOf: (pid) => args[pid] || '' });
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
const workerArgs = { 306: `${REAL} plugin test --file band.test.ts` };
clear(); write(304, 500);
is('a sanctioned start\'s workers are not this run\'s, whoever\'s environment is unreadable', '',
   hits(make([workers], workerEnv, workerArgs)));
clear();
is('...and the same workers with no mark anywhere are',
   `306 ${REAL} plugin test --file band.test.ts < 305 /usr/local/bin/claude < 304 bash < 303 bash < the suite | `
   + '307 (claude.exe) [environment unreadable] < 305 /usr/local/bin/claude < 304 bash < 303 bash < the suite',
   hits(make([workers], workerEnv, workerArgs)));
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
   `405 ${REAL} auth status < 404 bash < the suite`,
   hits(make([plain], { 405: `${REAL} auth status` }, { 405: `${REAL} auth status` })));
is('...and one that carries the mark is not', '',
   hits(make([plain], { 405: `${REAL} auth status GF_REAL_CLAUDE_OK=1` })));
const away = table([SUITE, 1, 'bash'], [704, 1, 'tmux'], [705, 704, REAL]);
is('a real claude elsewhere on the machine is not this run\'s', '',
   hits(make([away], { 705: `${REAL} HOME=/home/someone` })));
is('...unless its environment names the run', `705 ${REAL} --add-dir <run>/work < 704 tmux`,
   hits(make([away], { 705: `${REAL} HOME=${run}/home` }, { 705: `${REAL} --add-dir ${run}/work` })));
is('a stub named claude is not a claude', '',
   hits(make([table([SUITE, 1, 'bash'], [804, SUITE, '/usr/local/bin/stub/claude'])], { 804: 'bash claude' })));

// 6. A claude that is RUNNING, started through a link: its `comm` is the link's path, so only
//    the kernel's name says what it is. Named when unmarked, under the suite or with an
//    environment that names the run; not when either mark is there, and not elsewhere.
const LINK = '/opt/acme/bin/claude';
const running = table([SUITE, 1, 'bash'], [904, SUITE, 'bash'], [905, 904, LINK, 'claude.exe']);
const outside = table([SUITE, 1, 'bash'], [914, 1, 'tmux'], [915, 914, 'claude', 'claude.exe']);
is('an unmarked claude that is running under a link is named',
   `905 ${LINK} plugin --help < 904 bash < the suite`,
   hits(make([running], { 905: `${LINK} plugin --help` }, { 905: `${LINK} plugin --help` })));
is('...and one that carries the mark is not', '',
   hits(make([running], { 905: `${LINK} plugin --help GF_REAL_CLAUDE_OK=1` })));
write(904, 500);
is('...nor one under a marked shell that wrote itself down', '',
   hits(make([running], { 905: `${LINK} plugin --help` })));
clear();
is('a running claude outside the suite run is not named', '',
   hits(make([outside], { 915: 'claude HOME=/home/someone' })));
is('...and is when its environment names the run', '915 claude < 914 tmux',
   hits(make([outside], { 915: `claude HOME=${run}/home` }, { 915: 'claude' })));

// 7. The kernel's name comes from the real binary, whatever it is called. macOS keeps 16
//    characters of it and Linux 15, and BOTH cuts are asked here on every platform: a row that
//    knew only the Mac's passed on a Mac and failed on both Linux legs. The names are written out,
//    so a wrong length in the watch cannot agree with itself. A script named `claude` has its
//    interpreter's name (macOS) or executable (Linux), so it is no claude.
const LONG = '/opt/acme/lib/acme-toolbox-long-binary';
const VERSIONED = '/opt/acme/versions/2.1.0';
const named = '1005 claude auth status < the suite';
const seen = (t, bin, asLinux, exes = {}) => hits(watcher({ run, suite: SUITE, real: bin, okDir, asLinux,
  list: () => t, envOf: () => 'HOME=/x', argsOf: () => 'claude auth status', exeOf: (pid) => exes[pid] || '' }));
for (const [bin, kname] of [[VERSIONED, '2.1.0'], [LONG, 'acme-toolbox-lon']]) {
  const t = table([SUITE, 1, 'bash'], [1005, SUITE, 'claude', kname], [1006, SUITE, '/usr/local/bin/claude', 'bash']);
  is(`macOS: a binary the kernel calls ${kname} is a claude, and a script named claude beside it is not`,
     named, seen(t, bin, false));
}
// Linux has no second name: `comm` is the kernel's, and /proc/<pid>/exe confirms it.
for (const [bin, comm] of [[VERSIONED, '2.1.0'], [LONG, 'acme-toolbox-lo']]) {
  const t = table([SUITE, 1, 'bash'], [1005, SUITE, comm], [1006, SUITE, 'claude']);
  is(`Linux: a binary the kernel calls ${comm} is a claude, and a script named claude beside it is not`,
     named, seen(t, bin, true, { 1005: bin, 1006: '/usr/bin/bash' }));
  is(`Linux: ...and another executable of the name ${comm} is not`, '',
     seen(t, bin, true, { 1005: '/usr/bin/bash', 1006: '/usr/bin/bash' }));
}

// 8. A dev machine has dozens of claudes that are not this run's, and each is a candidate now:
//    its environment is asked for once, however many samples see it.
const reads = [];
const many = watcher({ run, suite: SUITE, real: REAL, okDir,
  list: () => running, envOf: (pid) => { reads.push(pid); return ''; } });
many(); many(); many();
is('one environment read per pid, over three samples', '904 905', reads.sort((a, b) => a - b).join(' '));

// 9. A red line shows arguments and never environment text, which can hold tokens. The planted
//    variable is where each platform's read has it: after the arguments on macOS, alone on Linux.
const secret = 'ACME_TOKEN=planted-value';
for (const [how, env] of [['after the arguments', `claude auth status ${secret}`], ['alone', secret]]) {
  const line = hits(make([plain], { 405: env }, { 405: 'claude auth status' }));
  is(`a named claude shows its arguments, its environment read ${how}`, '405 claude auth status < 404 bash < the suite', line);
  is(`...and nothing planted in that environment`, 'no', line.includes('planted') ? 'yes' : 'no');
}
is('...and its bare name when the arguments cannot be read, still with no environment',
   `405 ${REAL} < 404 bash < the suite`, hits(make([plain], { 405: secret })));
// Arguments are asked only of a process about to be named, so a sample costs what it did.
const asked = [];
const counted = (lists, envs) => watcher({ run, suite: SUITE, real: REAL, okDir,
  list: () => lists, envOf: (pid) => envs[pid] || '', argsOf: (pid) => { asked.push(pid); return 'claude'; } });
const w9 = [counted(plain, { 405: 'GF_REAL_CLAUDE_OK=1' }), counted(away, { 705: 'HOME=/home/someone' })];
for (const w of w9) { w(); w(); }
is('no arguments are read for a claude that is not named', '', asked.join(' '));
const w10 = counted(plain, {});
w10(); w10(); w10();
is('...and they are read once for one that is', '405', asked.join(' '));

// 10. The real `ps`, on a real process, with no claude installed: a copy of a small shell stands
//    in for the binary, under a name with a space in it and longer than the kernel keeps. It is
//    started through a link named `claude` and by its own path. Only this process's children are
//    listed, so nobody else's environment is read.
const bin = path.join(run, 'acme toolbox long binary.exe');
fs.copyFileSync('/bin/dash', bin);
fs.chmodSync(bin, 0o755);
// A copied system binary is killed at start on macOS until it is signed again.
if (process.platform === 'darwin') execFileSync('codesign', ['-f', '-s', '-', bin], { stdio: 'ignore' });
fs.symlinkSync(bin, path.join(run, 'claude'));
const real1 = (cmd, env, see = (got, pid) => (got.length === 1 && got[0].startsWith(`${pid} `) ? 'named' : got.join(' | ') || 'not named')) => {
  const child = spawn(cmd, ['-c', 'echo up; read x'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  return new Promise((resolve) => {
    const done = () => {
      const mine = () => new Map([...listPs()].filter(([pid]) => pid === child.pid || pid === process.pid));
      const got = watcher({ run, suite: process.pid, real: bin, okDir, list: mine })();
      const seen = see(got, child.pid);
      child.kill('SIGKILL');
      resolve(seen);
    };
    child.stdout.once('data', done);
    child.once('error', (e) => resolve(e.message));
    child.once('exit', (code, sig) => resolve(`exited ${sig || code}`));
  });
};
is('ps: a running, unmarked stand-in started through a link is named', 'named',
   await real1(path.join(run, 'claude'), { PATH: '/usr/bin:/bin' }));
is('ps: ...and started by its own path', 'named', await real1(bin, { PATH: '/usr/bin:/bin' }));
is('ps: ...and not when it carries the mark', 'not named',
   await real1(path.join(run, 'claude'), { PATH: '/usr/bin:/bin', GF_REAL_CLAUDE_OK: '1' }));

// The planted variable must be readable where the verdict reads it, or its absence from the line
// says nothing.
let inEnv = 'no';
const shown = await real1(bin, { PATH: '/usr/bin:/bin', ACME_TOKEN: 'planted-value' }, (got, pid) => {
  inEnv = readEnv(pid).includes('planted-value') ? 'yes' : 'no';
  return got.join(' | ').replace(`${pid} `, '').replace(/ < .*/, '').replace(run, '<run>');
});
is('ps: the planted variable is in the environment the verdict reads', 'yes', inEnv);
is('ps: ...the line shows the stand-in\'s arguments', '<run>/acme toolbox long binary.exe -c echo up; read x', shown);
is('ps: ...and not the variable', 'no', /planted|ACME_TOKEN/.test(shown) ? 'yes' : 'no');

fs.rmSync(run, { recursive: true, force: true });
console.log(rows.join('\n'));
