#!/usr/bin/env node
// A ghost that dies comes back, on a scratch fleet with real sessions: lib/ghosts.mjs keep, the
// real fleet-companion and agent-here from a copy of this checkout, and fleet-stop for the owner's
// stop. Only the agent is a stub (bin/claude-here): it draws a composer, says two lines, and
// sleeps, so the pane's processes are real and are killed here by the pids tmux reports.
//
// The clock is the keeper's own argument, so a two-minute backoff is a number here, not a wait.
// Memory is read from a fixture tree (GHOSTFLEET_MEMORY_ROOT) that a row swaps to full and back.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows.
// KEEPER_CHECK_SOURCE=<dir> copies the runtime from there instead of this checkout, which is how
// a deliberately broken copy is watched turning these rows red.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = process.env.KEEPER_CHECK_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-keeper-')));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const RT = path.join(tmp, 'rt'), HOME = path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts'), MEM = path.join(tmp, 'mem');
const STARTS = path.join(tmp, 'starts'), PIDS = path.join(tmp, 'pids');
const FIX = path.join(root, 'test/fixtures/memory');

for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux']) fs.cpSync(path.join(src, d), path.join(RT, d), { recursive: true });
// THE AGENT: a composer agent-here's start waits for (fleet-companion reads it as the prompt), two
// lines of its own above it, and its pid written down so the cleanup kills exactly what ran. How it
// was started is written down too: FRESH unset is a session on its own conversation (--resume).
const rule = '─'.repeat(40);
fs.writeFileSync(path.join(RT, 'bin/claude-here'), `#!/bin/sh
printf '%s %s\\n' "$(basename "$PWD")" "\${CLAUDE_FLEET_FRESH:-resume}" >> '${STARTS}'
printf '%s\\n' "$$" >> '${PIDS}'
printf '%s\\n' " Welcome" "" "Reading the weekly numbers for billing-svc" "Error: the connection to acme-api was reset" "" "${rule}" "❯ " "${rule}"
exec sleep 300
`, { mode: 0o755 });
const setMemory = (name) => { fs.rmSync(MEM, { recursive: true, force: true }); fs.cpSync(path.join(FIX, name), MEM, { recursive: true }); };
setMemory('linux-host');

for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE_FLEET_') || k.startsWith('GHOSTFLEET_')) delete process.env[k];
delete process.env.CLAUDE_CONFIG_DIR; delete process.env.TMUX; delete process.env.TMUX_PANE;
Object.assign(process.env, {
  HOME, TMUX_TMPDIR: tmp, SHELL: '/bin/sh', ENV: '', CLAUDE_FLEET_AWAKE: 'off',
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', GHOSTFLEET_SECRET_FILE_KEY: '1',
  GHOSTFLEET_SERVE_CONFIG: path.join(tmp, 'serve.json'), GHOSTFLEET_MEMORY_ROOT: MEM,
  // agent-here holds a pane whose agent ran at least this long; the stub is killed a second in.
  CLAUDE_FLEET_MIN_RUN: '1', CLAUDE_FLEET_START_TIMEOUT: '20',
});

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const G = await import(pathToFileURL(path.join(RT, 'lib/ghosts.mjs')).href);
const meta = (slug) => { try { return JSON.parse(fs.readFileSync(path.join(GH, slug, '.ghost.json'), 'utf8')); } catch { return null; } };
let SOCK = null, FLEET = null;
const tmux = (...a) => spawnSync('tmux', ['-u', '-L', SOCK, ...a], { encoding: 'utf8', timeout: 10000 });
const sessions = () => (tmux('list-sessions', '-F', '#{session_name}').stdout || '').split('\n').filter(Boolean).sort();
const panePid = (slug) => Number((tmux('list-panes', '-t', slug, '-F', '#{pane_pid}').stdout || '').trim().split('\n')[0]) || 0;
const childOf = (pid) => {
  const ps = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' });
  return ps.split('\n').map(l => l.trim().split(/\s+/).map(Number)).filter(r => r[1] === pid).map(r => r[0])[0] || 0;
};
const startsOf = (slug) => { try { return fs.readFileSync(STARTS, 'utf8').split('\n').filter(l => l.startsWith(`${slug} `)).map(l => l.split(' ')[1]); } catch { return []; } };
const audit = [];
// The wall clock to begin with, so what the keeper stamps and what fleet-stop's file says agree.
let clock = Math.floor(Date.now() / 1000);
const keep = (dt = 0) => { clock += dt; return G.keep({ now: () => clock, audit: (r) => audit.push({ ...r, at: clock }) }); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// The agent is killed the way a crash ends it: its own process, a second after it started, so
// agent-here sees it exit and holds the pane with what it said.
async function crash(slug) {
  await sleep(1200);
  const agent = childOf(panePid(slug));
  if (agent) process.kill(agent, 'SIGTERM');
  const f = path.join(FLEET, `${SOCK}.${slug}.exited`);
  for (let i = 0; i < 50 && !fs.existsSync(f); i++) await sleep(100);
  return fs.existsSync(f);
}

try {
  // ── a ghost is made and started through Ghosts ──
  const made = await G.create({ name: 'Steady Heron', color: 'teal', role: 'Runs my day', principal: true });
  const t = G.ghostsProject();
  SOCK = t.sock; FLEET = t.fleetDir;
  is('a ghost made through Ghosts starts', true, made.started);
  is('...and is written down as meant to be running', { want: true, by: 'create' }, { want: meta('steady-heron')?.run?.want, by: meta('steady-heron')?.run?.by });
  is('...on a fresh conversation the first time', ['1'], startsOf('steady-heron'));

  // ── KILLED: its pane's process, by the pid tmux reports ──
  const pid = panePid('steady-heron');
  process.kill(pid, 'SIGKILL');
  for (let i = 0; i < 50 && sessions().includes('steady-heron'); i++) await sleep(100);
  is('killing the pane\'s process ends its session', [], sessions());
  is('the keeper waits out the first backoff before it restarts', [], await keep(0));
  is('...and restarts it after 5 s', [{ slug: 'steady-heron', restarted: true, why: 'gone', n: 1 }], await keep(6));
  is('...so its session is back', ['steady-heron'], sessions());
  is('...on its own conversation (--resume)', ['1', 'resume'], startsOf('steady-heron'));
  const a1 = audit.find(r => r.verb === 'ghost_restart');
  is('...and the restart is audited: who, what, why and how it went', { verb: 'ghost_restart', subject: 'steady-heron', ok: true, says: true },
     a1 ? { verb: a1.verb, subject: a1.subject, ok: a1.ok, says: /session was gone; restart 1 of 3: back on its own conversation/.test(a1.output) } : null);
  is('a ghost that is up is left alone', [], await keep(60));

  // ── STOPPED BY THE OWNER: never undone ──
  const stop = spawnSync(path.join(RT, 'bin/fleet-stop'), ['-s', SOCK, 'steady-heron'], { encoding: 'utf8', timeout: 60000,
    env: { ...process.env, CLAUDE_FLEET_SOCK: SOCK, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: FLEET } });
  is('fleet-stop stops it', [0, []], [stop.status, sessions()]);
  is('...and leaves the mark that says it was meant', true, fs.existsSync(path.join(FLEET, `${SOCK}.steady-heron.stopped`)));
  is('the keeper reads an owner\'s stop as a stop, not a crash', [{ slug: 'steady-heron', kept: 'stopped' }], await keep(10));
  is('...and never brings it back', [[], []], [await keep(600), sessions()]);
  is('...with its record turned off', { want: false, by: 'stop' }, { want: meta('steady-heron')?.run?.want, by: meta('steady-heron')?.run?.by });

  // ── the owner starts it again: the record is on, the mark is gone ──
  const ok = (r) => ({ status: r.status, ok: r.json.ok });
  const deps = { assertion: () => ({}) };
  is('the owner\'s Start starts it', { status: 200, ok: true }, ok(await G.route({ method: 'POST', p: '/api/ghosts/start', body: { slug: 'steady-heron' }, deps })));
  is('...which clears the stop', [false, true, 'owner'], [fs.existsSync(path.join(FLEET, `${SOCK}.steady-heron.stopped`)), meta('steady-heron')?.run?.want, meta('steady-heron')?.run?.by]);

  // ── A CRASH LOOP: three restarts in ten minutes, then it stays stopped ──
  is('an agent that exits holds its pane (agent-here)', true, await crash('steady-heron'));
  is('...and is restarted after 5 s, the held pane ended first', [{ slug: 'steady-heron', restarted: true, why: 'exited', n: 1 }], await keep(0).then(() => keep(6)));
  is('...on its own conversation', 'resume', startsOf('steady-heron').at(-1));
  await crash('steady-heron');
  is('the second restart waits 30 s', [], await keep(0).then(() => keep(20)));
  is('...and then comes', [{ slug: 'steady-heron', restarted: true, why: 'exited', n: 2 }], await keep(11));
  await crash('steady-heron');
  is('the third waits 2 minutes', [], await keep(0).then(() => keep(100)));
  is('...and then comes', [{ slug: 'steady-heron', restarted: true, why: 'exited', n: 3 }], await keep(21));
  await crash('steady-heron');
  is('a fourth death in ten minutes is the end: no restart, it crashed', [{ slug: 'steady-heron', crashed: 3 }], await keep(0));
  is('...its held pane is ended', [], sessions());
  const c = meta('steady-heron')?.crashed;
  is('...its card says it crashed 3 times', 3, c?.n);
  is('...with the last lines the agent said, not the composer\'s frame or the exit notice',
     ['Welcome', 'Reading the weekly numbers for billing-svc', 'Error: the connection to acme-api was reset'], (c?.tail || []).map(l => l.trim()));
  is('...and not the shell\'s notice of the signal that ended it', false, (c?.tail || []).some(l => /Terminated|Killed|\$launcher|agent-here/.test(l)));
  // THE SHELL'S JOB NOTICE, AS EACH PLATFORM PRINTS IT, under what the agent said. Captured: bash
  // on macOS (above, from this check's own pane there) and on the Linux CI runner, where it has no
  // path and no signal number, and a row that only knew the first put launcher syntax on the card.
  const said = ['Reading the weekly numbers for billing-svc', 'Error: the connection to acme-api was reset', 'Killed the stale worker on acme-api'];
  const frame = `\n${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}\n`;
  for (const [how, notice] of [
    ['Linux, SIGTERM', 'Terminated                 "$launcher" "$@"'],
    ['Linux, SIGKILL', 'Killed                     "$launcher" "$@"'],
    ['macOS, SIGTERM', `${RT}/bin/agent-here: line 206:  4521 Terminated: 15          "$launcher" "$@"`],
    ['macOS, SIGKILL', `${RT}/bin/agent-here: line 206:  4521 Killed: 9               "$launcher" "$@"`],
    ['a bare notice', 'Killed: 9'],
  ]) is(`the crashed card keeps the agent's lines and drops the shell's job notice (${how})`, said, G.paneLines(`${said.join('\n')}\n${notice}${frame}`));
  is('...and it stays stopped', [[], []], [await keep(600), sessions()]);
  is('the give-up is audited once', 1, audit.filter(r => r.verb === 'ghost_crashed').length);
  const S = await import(pathToFileURL(path.join(RT, 'bin/fleet-serve.mjs')).href);
  const ev1 = S.ghostCrashEvents(), ev2 = S.ghostCrashEvents();
  is('...and raises ONE need-you on its session', [1, 'needs-you', 'steady-heron', 0], [ev1.length, ev1[0]?.kind, ev1[0]?.session, ev2.length]);
  const view = await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps: {} });
  is('the screen reads it as crashed', 'crashed', view.json.ghosts.find(g => g.slug === 'steady-heron')?.status);
  is('the owner\'s Start brings it back and clears the crash', [200, ['steady-heron'], null, 0],
     [(await G.route({ method: 'POST', p: '/api/ghosts/start', body: { slug: 'steady-heron' }, deps })).status, sessions(), meta('steady-heron')?.crashed ?? null, (meta('steady-heron')?.restarts || []).length]);
  is('...which also settles the need-you', 0, (S.ghostCrashEvents(), S.ghostCrashEvents()).length);

  // ── MEMORY FULL: it waits, says so once, and comes back when there is room ──
  await G.create({ name: 'Amber Otter', color: 'amber', role: 'Keeps the books' });
  setMemory('linux-2g-full');
  process.kill(panePid('amber-otter'), 'SIGKILL');
  for (let i = 0; i < 50 && sessions().includes('amber-otter'); i++) await sleep(100);
  const before = audit.length;
  const w = await keep(0).then(() => keep(6));
  is('with memory full a dead ghost is not restarted', [[{ slug: 'amber-otter', waiting: 'memory' }], ['steady-heron']], [w, sessions()]);
  is('...it says so, in English and Spanish', [true, true], [/^Memory is full/.test(meta('amber-otter')?.waiting?.en || ''), /^La memoria está llena/.test(meta('amber-otter')?.waiting?.es || '')]);
  is('...and keeps saying nothing more while it waits', [[], [], 1], [await keep(30), await keep(300), audit.length - before]);
  const v2 = await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps: {} });
  is('the screen reads it as waiting for memory', 'memory', v2.json.ghosts.find(g => g.slug === 'amber-otter')?.status);
  is('...and a start by hand is refused with the same words', [409, true], await G.route({ method: 'POST', p: '/api/ghosts/start', body: { slug: 'amber-otter' }, deps })
    .then(r => [r.status, /^Memory is full/.test(r.json.text) && /^La memoria está llena/.test(r.json.text_es)]));
  setMemory('linux-host');
  is('with room again it comes back', [{ slug: 'amber-otter', restarted: true, why: 'gone', n: 1 }], await keep(5));
  is('...and is no longer waiting', null, meta('amber-otter')?.waiting ?? null);

  // ── RUNNING IS THE SESSIONS, NOT WHAT COULD BE MEASURED ──
  // Two ghosts up, and a process table that sizes neither of them: this memory fixture has no ps
  // and no /proc/<pid>, which is a ps that failed or a /proc a container will not show. Counted
  // from the trees they were none, and the refusal said something else was using the memory.
  setMemory('linux-2g-full');
  const two = G.capacity(t, { fresh: true });
  is('two live ghosts that cannot be measured are two running, none measured', ['amber-otter', 'steady-heron', 2, 0], [...sessions(), two.running, two.measured]);
  const said2 = await G.route({ method: 'POST', p: '/api/ghosts/setup', body: { new: true }, deps });
  is('...so full, the refusal says two are running and never that none is',
     [409, true, false, true, false],
     [said2.status, /^Memory is full: 2 ghosts are running, and a new one needs about 400 MB, more than the 130 MB this space has left\./.test(said2.json.text),
      /No ghost is running/.test(said2.json.text), /^La memoria está llena: 2 ghosts están en marcha, /.test(said2.json.text_es), /ningún ghost/i.test(said2.json.text_es)]);
  is('...and the screen is told how many ran and how many were sized', [2, 0], [said2.json.memory?.running, said2.json.memory?.measured]);

  // ── A WAKE IS A START: a sleeping ghost wakes only while there is memory for it ──
  // Asleep as bin/fleet-hibernate leaves one: no session, and its marker (a never-prompted one's
  // `fresh` shape, so the wake needs no transcript). The wake is the real one.
  tmux('kill-session', '-t', '=amber-otter');
  for (let i = 0; i < 50 && sessions().includes('amber-otter'); i++) await sleep(100);
  const asleep = path.join(FLEET, `${SOCK}.amber-otter.asleep`);
  fs.writeFileSync(asleep, [clock, 'fresh', path.join(GH, 'amber-otter'), 0, 'claude', t.cfg].join('\t') + '\n');
  // PATH leads with this copy's bin, as lib/ghosts.mjs fleetEnv does for every start it makes: the
  // wake's pane runs `agent-here` off PATH, and with this machine's PATH that was the INSTALLED
  // runtime, whose claude-here started the real claude under the scratch HOME (it stopped at
  // first-run setup, and the wake said so). The autoupdater is off in case anything ever does.
  const wakeEnv = { ...process.env, PATH: `${path.join(RT, 'bin')}${path.delimiter}${process.env.PATH || ''}`, DISABLE_AUTOUPDATER: '1',
                    CLAUDE_FLEET_SOCK: SOCK, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: FLEET,
                    CLAUDE_FLEET_WAKE_LOGIN_CHECK: '0', CLAUDE_FLEET_WAKE_SETTLE: '1' };
  const wake = () => spawnSync(path.join(RT, 'bin/fleet-hibernate'), ['-s', SOCK, '--wake', 'amber-otter', '--timeout', '20'], { encoding: 'utf8', timeout: 60000, env: wakeEnv });
  const startsBefore = startsOf('amber-otter').length;
  const full = wake();
  is('with memory full a sleeping ghost is not woken, and the wake says why',
     [true, true, ['steady-heron'], true, 0],
     [full.status !== 0, /'amber-otter' was not woken: Memory is full: 1 ghost is running, and a new one needs about 400 MB, more than the 130 MB this space has left\./.test(full.stderr),
      sessions(), fs.existsSync(asleep), startsOf('amber-otter').length - startsBefore]);
  setMemory('linux-host');
  const room = wake();
  is('...and with room it wakes', [0, ['amber-otter', 'steady-heron'], false, 1],
     [room.status, sessions(), fs.existsSync(asleep), startsOf('amber-otter').length - startsBefore]);

  // ── THE MACHINE RESTARTS: every ghost that was running comes back, a stopped one does not ──
  await G.create({ name: 'Quiet Tern', color: 'violet', role: 'Watches the inbox' });
  spawnSync(path.join(RT, 'bin/fleet-stop'), ['-s', SOCK, 'quiet-tern'], { encoding: 'utf8', timeout: 60000,
    env: { ...process.env, CLAUDE_FLEET_SOCK: SOCK, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: FLEET } });
  is('before the restart: two running, one stopped by its owner', ['amber-otter', 'steady-heron'], sessions());
  tmux('kill-server');
  for (const f of fs.readdirSync(FLEET)) if (/\.(exited|asleep)$/.test(f)) fs.rmSync(path.join(FLEET, f));
  // A new daemon is a new module: nothing of what the last one knew, only the files.
  const G2 = await import(pathToFileURL(path.join(RT, 'lib/ghosts.mjs')).href + '?after-restart');
  const keep2 = (dt) => { clock += dt; return G2.keep({ now: () => clock, audit: (r) => audit.push(r) }); };
  // Ten minutes on: a restart is not a crash, and amber-otter's earlier one is out of the window.
  const back = [...await keep2(700), ...await keep2(6), ...await keep2(1), ...await keep2(1)];
  is('after it, each ghost that was running is started again, one at a time',
     ['amber-otter', 'steady-heron'], back.filter(d => d.restarted).map(d => d.slug).sort());
  is('...and the stopped one is not', ['amber-otter', 'steady-heron'], sessions());
  is('...each on its own conversation', ['resume', 'resume'], [startsOf('amber-otter').at(-1), startsOf('steady-heron').at(-1)]);
} catch (e) {
  is('the check ran to the end', 'no error', String(e && e.stack || e));
} finally {
  if (SOCK) tmux('kill-server');
  let pids = [];
  try { pids = fs.readFileSync(PIDS, 'utf8').split('\n').map(Number).filter(Boolean); } catch {}
  for (const p of pids) if (alive(p)) { try { process.kill(p, 'SIGKILL'); } catch {} }
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.stdout.write(rows.join('\n') + '\n');
process.exit(0);
