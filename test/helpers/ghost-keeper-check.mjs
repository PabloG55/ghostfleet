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
import { reapTmux } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = process.env.KEEPER_CHECK_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-keeper-')));
reapTmux(tmp);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const RT = path.join(tmp, 'rt'), HOME = path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts'), MEM = path.join(tmp, 'mem');
const STARTS = path.join(tmp, 'starts'), PIDS = path.join(tmp, 'pids'), MODES = path.join(tmp, 'modes');
const LOADED = path.join(tmp, 'loaded'), GOT = path.join(tmp, 'got'), CHAT = path.join(tmp, 'chat.sh');
const FIX = path.join(root, 'test/fixtures/memory');

for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux']) fs.cpSync(path.join(src, d), path.join(RT, d), { recursive: true });
// THE AGENT: a composer agent-here's start waits for (fleet-companion reads it as the prompt), two
// lines of its own above it, and its pid written down so the cleanup kills exactly what ran. How it
// was started is written down too: FRESH unset is a session on its own conversation (--resume).
//   A CLAUDE WITH NO ACCOUNT HERE, when a row asks for one (modes/<slug>): the real first-run
// sign-in screen, captured from claude (test/fixtures/claude-account-login-80col.txt, less its
// trailing blank lines, which would scroll the prompt line off a 24-row pane), and no prompt —
// until modes/<slug>.signed appears, when the screen clears and the composer is drawn, which is
// what a sign-in finishing looks like from outside. `signin-exit` is one whose agent then exits,
// so agent-here holds the pane with that screen still on it. Two more, captured from claude 2.1.336
// under a new, empty config dir: `firstrun`, the theme picker a machine where Claude never ran
// opens on, with no prompt (claude-first-run-theme-80col.txt), and `loggedout`, one that finished
// its first run and has no account, at a READY prompt whose footer alone says so
// (claude-logged-out-start-80col.txt): its start succeeds.
const rule = '─'.repeat(40);
const screen = (name, fixture) => {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, `${fs.readFileSync(path.join(root, 'test/fixtures', fixture), 'utf8').trimEnd()}\n`);
  return f;
};
const SIGNIN = screen('signin-screen.txt', 'claude-account-login-80col.txt');
const FIRSTRUN = screen('firstrun-screen.txt', 'claude-first-run-theme-80col.txt');
const LOGGEDOUT = screen('loggedout-screen.txt', 'claude-logged-out-start-80col.txt');
fs.mkdirSync(MODES, { recursive: true });
fs.writeFileSync(path.join(RT, 'bin/claude-here'), `#!/bin/sh
printf '%s %s\\n' "$(basename "$PWD")" "\${CLAUDE_FLEET_FRESH:-resume}" >> '${STARTS}'
printf '%s\\n' "$$" >> '${PIDS}'
me="$(basename "$PWD")"
mode="$(cat '${MODES}/'"$me" 2>/dev/null)"
case "$mode" in
  chat) exec bash '${CHAT}' ;;
  signin|signin-exit|firstrun|loggedout)
    case "$mode" in firstrun) cat '${FIRSTRUN}' ;; loggedout) cat '${LOGGEDOUT}' ;; *) cat '${SIGNIN}' ;; esac
    [ "$mode" = signin-exit ] && { sleep 2; exit 1; }
    while [ ! -f '${MODES}/'"$me.signed" ]; do sleep 0.2; done
    printf '\\033[2J\\033[H' ;;
esac
printf '%s\\n' " Welcome" "" "Reading the weekly numbers for billing-svc" "Error: the connection to acme-api was reset" "" "${rule}" "❯ " "${rule}"
exec sleep 300
`, { mode: 0o755 });
// A CLAUDE THAT TAKES MESSAGES (modes/<slug> chat), for USE THE SCREEN RESTARTS IT, below. As it
// starts it writes down whether the screen's server is in the config it loaded (.mcp.json and
// enabledMcpjsonServers, the two halves guardSettings writes), and each line it is sent, with its
// pid and that config: so "the next message is answered by a session with the screen loaded" is
// a row. modes/<slug>.busy draws Claude's spinner while it exists. The cursor waits inside the box,
// as Claude's does, so a paste shows there until Enter. `read -t` takes whole seconds: macOS's bash
// is 3.2, which refuses a fraction and fails every read at once.
fs.writeFileSync(CHAT, `#!/usr/bin/env bash
me="$(basename "$PWD")"
loaded=none
grep -q '"ghost-screen"' .mcp.json 2>/dev/null && grep -q '"ghost-screen"' .claude/settings.json 2>/dev/null && loaded=screen
printf '%s %s %s\\n' "$me" "$$" "$loaded" >> '${LOADED}'
said=()
draw() {
  printf '\\033[2J\\033[H%s\\n\\n' " Welcome back"
  for l in "\${said[@]}"; do printf '%s\\n' "> $l" "⏺ Noted." ""; done
  [ -f '${MODES}/'"$me.busy" ] && printf '%s\\n\\n' "✻ Working… (3s · esc to interrupt)"
  printf '%s\\n' "${rule}" "❯ " "${rule}"
  printf '\\033[2A\\033[3G'
}
was=""
while :; do
  now=idle; [ -f '${MODES}/'"$me.busy" ] && now=busy
  [ "$now" != "$was" ] && { draw; was="$now"; }
  if IFS= read -r -t 1 line; then
    [ -n "$line" ] || continue
    printf '%s\\037%s\\037%s\\n' "$$" "$loaded" "$line" >> '${GOT}'
    said+=("$line"); draw
  fi
done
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

  // ── NOT SIGNED IN: not a crash, never restarted, ONE need-you ──
  // A restart that comes up on the sign-in screen waited for a prompt that never comes, and was
  // counted as a failed restart: three of them made a "crashed" card about a missing account. The
  // wait is cut to 3 s here; what is asserted is what the keeper makes of it, not how long it took.
  const mode = (slug, m) => (m ? fs.writeFileSync(path.join(MODES, slug), m) : fs.rmSync(path.join(MODES, slug), { force: true }));
  const keep3 = (dt = 0) => { clock += dt; return G.keep({ now: () => clock, audit: (r) => audit.push({ ...r, at: clock }) }); };
  const goneBy = async (slug) => { process.kill(panePid(slug), 'SIGKILL'); for (let i = 0; i < 50 && sessions().includes(slug); i++) await sleep(100); };
  const SIGN = 'Claude account sign-in';
  await G.create({ name: 'Pale Finch', color: 'teal', role: 'Sorts the mail' });
  await goneBy('pale-finch');
  mode('pale-finch', 'signin');
  process.env.CLAUDE_FLEET_START_TIMEOUT = '3';
  const finchStarts = () => startsOf('pale-finch').length;
  const s0 = finchStarts();
  is('a restart that comes up asking for a sign-in is read as that, not as a failed restart',
     [{ slug: 'pale-finch', signin: SIGN }], await keep3(700).then(() => keep3(6)));
  is('...it is not a strike: no restart counted, no crash', [0, null], [(meta('pale-finch')?.restarts || []).length, meta('pale-finch')?.crashed ?? null]);
  is('...it is written down as needing a sign-in', SIGN, meta('pale-finch')?.signin?.why);
  is('...and its session is left on the sign-in screen, where the sign-in is done', [true, SIGN], [sessions().includes('pale-finch'), G.signinOnPane(t, 'pale-finch')]);
  is('...audited as a sign-in, and never as a restart', ['ghost_signin', 0],
     [audit.at(-1)?.verb, audit.filter(r => r.verb === 'ghost_restart' && r.subject === 'pale-finch').length]);
  is('while it waits on the sign-in screen it is not started again', [[], [], 1],
     [await keep3(30), await keep3(600), finchStarts() - s0]);
  const v3 = await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps: {} });
  is('the roster says it needs a sign-in', 'signin', v3.json.ghosts.find(g => g.slug === 'pale-finch')?.status);
  const sev1 = S.ghostSigninEvents(), sev2 = S.ghostSigninEvents();
  is('...and fleet-serve raises ONE need-you on its session', [1, 'needs-you', 'pale-finch', 0], [sev1.length, sev1[0]?.kind, sev1[0]?.session, sev2.length]);
  is('...the account sign-in\'s own need-you for that session is left out, so it is said once', true, S.ghostSaidSignin().has(`${SOCK}/account:pale-finch`));
  // Signed in: the screen clears and the composer is drawn. The keeper reads that, and keeps it again.
  fs.writeFileSync(path.join(MODES, 'pale-finch.signed'), '');
  for (let i = 0; i < 50 && G.signinOnPane(t, 'pale-finch'); i++) await sleep(100);
  is('signed in, its pane stops asking, and the keeper keeps it again', [{ slug: 'pale-finch', signedIn: true }], await keep3(5));
  is('...its record is cleared', null, meta('pale-finch')?.signin ?? null);
  is('...and so is the need-you', 0, (S.ghostSigninEvents(), S.ghostSigninEvents()).length);
  fs.rmSync(path.join(MODES, 'pale-finch.signed'), { force: true });
  // A HELD PANE ASKING FOR A SIGN-IN: an agent that exited on the sign-in screen is not restarted.
  mode('pale-finch', 'signin-exit');
  await goneBy('pale-finch');
  const s1 = finchStarts();
  is('a restart whose agent exits on the sign-in screen is a sign-in too', [{ slug: 'pale-finch', signin: SIGN }], await keep3(0).then(() => keep3(6)));
  is('...still no strike', 0, (meta('pale-finch')?.restarts || []).length);
  const s2 = finchStarts();
  // Nobody wrote it down yet (an older daemon, a record removed): the held pane alone says it.
  const fm = JSON.parse(fs.readFileSync(path.join(GH, 'pale-finch', '.ghost.json'), 'utf8'));
  delete fm.signin;
  fs.writeFileSync(path.join(GH, 'pale-finch', '.ghost.json'), JSON.stringify(fm));
  // Twice, the second past the first backoff: a keeper that missed it restarts it there.
  is('a dead ghost whose held pane asks for a sign-in is not restarted, and is written down', [{ slug: 'pale-finch', signin: SIGN }],
     [...await keep3(600), ...await keep3(6)]);
  is('...its held pane is kept, and nothing was started', [true, 1, 0], [sessions().includes('pale-finch'), s2 - s1, finchStarts() - s2]);
  is('...and the owner\'s Start says it is a sign-in, not a start that failed',
     [409, true], await G.route({ method: 'POST', p: '/api/ghosts/start', body: { slug: 'pale-finch' }, deps })
       .then(r => [r.status, /not signed in on this machine/.test(r.json.text || '')]));
  mode('pale-finch', null);

  // ── A MACHINE WHERE CLAUDE NEVER RAN: its theme picker, before any sign-in ──
  // What a fresh box shows first, and what a restart there came up on: no prompt, the whole wait,
  // a strike, three strikes and a "crashed" card.
  const FIRST = 'Claude first-run setup';
  const needYous = (slug) => [...S.ghostSigninEvents(), ...S.ghostSigninEvents()].filter(e => e.session === slug).length;
  const status = async (slug) => (await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps: {} })).json.ghosts.find(g => g.slug === slug)?.status;
  const signed = async (slug, ok) => {
    if (ok) fs.writeFileSync(path.join(MODES, `${slug}.signed`), ''); else fs.rmSync(path.join(MODES, `${slug}.signed`), { force: true });
    for (let i = 0; i < 50 && ok && G.signinOnPane(t, slug); i++) await sleep(100);
  };
  await G.create({ name: 'Dune Lark', color: 'teal', role: 'Files the receipts' });
  const larkStarts = () => startsOf('dune-lark').length;
  mode('dune-lark', 'firstrun');
  await goneBy('dune-lark');
  const l0 = larkStarts();
  is('a restart that comes up on the first-run picker is read as that, not as a failed restart',
     [{ slug: 'dune-lark', signin: FIRST }], await keep3(700).then(() => keep3(6)));
  is('...no strike, no crash', [0, null], [(meta('dune-lark')?.restarts || []).length, meta('dune-lark')?.crashed ?? null]);
  is('...its session is left on the picker, where the setup is done', [true, FIRST], [sessions().includes('dune-lark'), G.signinOnPane(t, 'dune-lark')]);
  is('...it is not started again', [[], [], 1], [await keep3(30), await keep3(600), larkStarts() - l0]);
  is('...the roster says it needs a sign-in', 'signin', await status('dune-lark'));
  is('...and fleet-serve says so once', 1, needYous('dune-lark'));
  await signed('dune-lark', true);
  is('set up and signed in, the keeper keeps it again', [{ slug: 'dune-lark', signedIn: true }], await keep3(5));
  await signed('dune-lark', false);

  // ── SIGNED OUT AT A READY PROMPT: the start succeeds, and the ghost can do nothing ──
  mode('dune-lark', 'loggedout');
  await goneBy('dune-lark');
  const l1 = larkStarts();
  is('a restart that comes up signed out at a ready prompt is read as needing a sign-in',
     [{ slug: 'dune-lark', signin: 'Claude account sign-in' }], await keep3(700).then(() => keep3(6)));
  is('...it is up, and not counted: no restart recorded, no crash', [true, 0, null],
     [sessions().includes('dune-lark'), (meta('dune-lark')?.restarts || []).length, meta('dune-lark')?.crashed ?? null]);
  is('...it is left up, where /login is typed, and not started again', [[], [], 1, true], [await keep3(30), await keep3(600), larkStarts() - l1, sessions().includes('dune-lark')]);
  is('...the roster says it needs a sign-in, not that it is idle', 'signin', await status('dune-lark'));
  is('...and fleet-serve says so once', 1, needYous('dune-lark'));
  await signed('dune-lark', true);
  is('signed in, its footer goes, and the keeper keeps it again', [{ slug: 'dune-lark', signedIn: true }], await keep3(5));
  await signed('dune-lark', false);

  // ── EVERY OTHER WAY IN: made, started by the owner, found running ──
  mode('ash-wren', 'loggedout');
  const wren = await G.create({ name: 'Ash Wren', color: 'teal', role: 'Reads the invoices' });
  is('a ghost made where Claude is signed out starts, and is written down as needing a sign-in', [true, 'Claude account sign-in', 'signin'],
     [wren.started, meta('ash-wren')?.signin?.why, await status('ash-wren')]);
  mode('moss-kite', 'firstrun');
  const kite = await G.create({ name: 'Moss Kite', color: 'teal', role: 'Waters the plants' });
  is('a ghost made where Claude never ran does not start, and is written down as needing a sign-in, its picker kept',
     [false, FIRST, 'signin', true], [kite.started, meta('moss-kite')?.signin?.why, await status('moss-kite'), sessions().includes('moss-kite')]);
  is('...and the keeper does not restart it', [[], [], 1], [await keep3(700), await keep3(600), startsOf('moss-kite').length]);
  await goneBy('ash-wren');
  const own = await G.route({ method: 'POST', p: '/api/ghosts/start', body: { slug: 'ash-wren' }, deps });
  is('the owner\'s Start on a signed-out Claude starts it, and says it is not signed in', [200, true, 'Claude account sign-in'],
     [own.status, /is up, but Claude is not signed in on this machine/.test(own.json.text || ''), meta('ash-wren')?.signin?.why]);
  // Running, with nothing of ours that started it: a record saying it is stopped, no stop mark.
  const wm = JSON.parse(fs.readFileSync(path.join(GH, 'ash-wren', '.ghost.json'), 'utf8'));
  delete wm.signin; wm.run = { want: false, at: 1, by: 'stop' };
  fs.writeFileSync(path.join(GH, 'ash-wren', '.ghost.json'), JSON.stringify(wm));
  fs.rmSync(path.join(FLEET, `${SOCK}.ash-wren.stopped`), { force: true });
  is('a ghost found running signed out, started some other way, is read once and written down', [{ slug: 'ash-wren', signin: 'Claude account sign-in' }], await keep3(5));
  is('...and not read as one more time after that', [], await keep3(5));
  for (const g of ['ash-wren', 'moss-kite']) mode(g, null);
  process.env.CLAUDE_FLEET_START_TIMEOUT = '20';

  // ── ONE SLOW START HOLDS UP NOBODY ──
  // fleet-serve's own tick and its own queue. The first ghost's start does not answer until this
  // row lets it; the second ghost's restart, and a write in the queue, must not wait for it.
  for (const slug of ['steady-heron', 'amber-otter']) await goneBy(slug);
  let release = null, heronCalls = 0;
  const slowStart = (tt, slug, o) => {
    if (slug !== 'steady-heron') return G.startSession(tt, slug, o);
    heronCalls++;
    return new Promise((res) => { release = () => G.startSession(tt, slug, o).then(res); });
  };
  const tick = (dt, room = null) => { clock += dt; return S.ghostKeepTick({ now: () => clock, start: slowStart, audit: (r) => audit.push(r), ...(room ? { room } : {}) }); };
  // Memory for n ghosts and a half, by an estimate of one: the read a loading Claude has not touched yet.
  const roomFor = (n) => () => ({ ok: true, known: true, why: null, left: n * 1e9 + 5e8, estimate: 1e9 });
  is('two ghosts are gone at once', [false, false], [sessions().includes('steady-heron'), sessions().includes('amber-otter')]);
  await tick(700);
  const heron = tick(6);                                   // its start is out, and is not answered
  for (let i = 0; i < 50 && !release; i++) await sleep(100);
  is('...but not into the memory the first is still loading into: room for one is that one\'s', [[], false, undefined],
     [await Promise.race([tick(1, roomFor(1)), sleep(15000).then(() => 'held up behind the first start')]), sessions().includes('amber-otter'),
      meta('amber-otter')?.waiting?.why]);
  const second = await Promise.race([tick(1, roomFor(2)), sleep(15000).then(() => 'held up behind the first start')]);
  is('while one ghost\'s start waits, the next ghost\'s restart goes on', [{ slug: 'amber-otter', restarted: true, why: 'gone', n: 1 }], second);
  is('...and a write in the queue every change takes is not held behind it', 'free',
     await Promise.race([S.ghostQueue(() => 'free'), sleep(3000).then(() => 'held')]));
  is('...and the ghost whose start is out is not started a second time', [[], 1],
     [await Promise.race([tick(60), sleep(5000).then(() => 'held up behind the first start')]), heronCalls]);
  if (release) release();
  is('when its start answers, it is recorded as its own', [{ slug: 'steady-heron', restarted: true, why: 'gone', n: 1 }],
     await Promise.race([heron, sleep(30000).then(() => 'never answered')]));

  // ── USE THE SCREEN RESTARTS IT, ON THE SAME CHAT ──
  // Turning Use the screen on wrote the ghost's .mcp.json and said it had its tools "from its next
  // start", and nothing ever started it again: the session that went on answering had no screen
  // tools. Now the keeper restarts it with --resume once its turn is over, holds what is sent
  // meanwhile, and hands that to the new session. Measured here end to end: the real route, the
  // real keeper and its looks (fleet-agent busy against a pane drawing Claude's spinner), the real
  // fleet-send queue and drain, and the stand-in above saying what config it loaded.
  const SCR = path.join(tmp, 'screen-machine');
  fs.cpSync(path.join(root, 'test/fixtures/screen/wsl'), SCR, { recursive: true });
  process.env.GHOSTFLEET_SCREEN_ROOT = SCR;
  const loadedOf = (slug) => { try { return fs.readFileSync(LOADED, 'utf8').split('\n').filter(l => l.startsWith(`${slug} `)).map(l => ({ pid: Number(l.split(' ')[1]), what: l.split(' ')[2] })); } catch { return []; } };
  const got = (re) => { try { return fs.readFileSync(GOT, 'utf8').split('\n').filter(Boolean).map(l => l.split('\x1f')).map(([pid, what, line]) => ({ pid: Number(pid), what, line })).filter(x => re.test(x.line)); } catch { return []; } };
  const ofCrane = (out) => out.filter(d => d.slug === 'sage-crane');
  const sendTo = (slug, words) => spawnSync(path.join(RT, 'bin/fleet-send'), ['-s', SOCK, slug, words], { encoding: 'utf8', timeout: 60000,
    env: { ...process.env, PATH: `${path.join(RT, 'bin')}${path.delimiter}${process.env.PATH || ''}`, CLAUDE_FLEET_SOCK: SOCK, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: FLEET } });
  const pane = (slug) => tmux('capture-pane', '-p', '-t', `=${slug}:`).stdout || '';
  const until = async (fn) => { for (let i = 0; i < 50 && !fn(); i++) await sleep(100); return fn(); };
  const busyFlag = path.join(MODES, 'sage-crane.busy');
  const reloadMark = path.join(FLEET, `${SOCK}.sage-crane.reload`);
  mode('sage-crane', 'chat');
  const crane = await G.create({ name: 'Sage Crane', color: 'teal', role: 'Fills in the forms' });
  is('a ghost that takes messages is up, with no screen server in the config it loaded', [true, ['none']], [crane.started, loadedOf('sage-crane').map(x => x.what)]);
  fs.writeFileSync(busyFlag, '');
  is('...and is mid-turn: its pane draws the spinner', true, await until(() => /esc to interrupt/.test(pane('sage-crane'))));
  const on = await G.route({ method: 'POST', p: '/api/ghosts/screen', body: { slug: 'sage-crane', on: true }, deps });
  is('turning Use the screen on says it restarts on the same chat, and never "from its next start"', [200, true, true, false],
     [on.status, on.json.restarting, /restarts on the same chat/.test(on.json.text || ''), /next start/.test(on.json.text || '')]);
  const craneView = () => G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps: {} }).then(v => v.json.ghosts.find(x => x.slug === 'sage-crane'));
  const asked = (await craneView())?.reload?.at;
  is('...and is waiting, not under way', [['screen'], false, true], await craneView().then(g => [g?.reload?.why, g?.reload?.now, asked > 0]));
  is('mid-turn it is not restarted', [[], 1], [[...ofCrane(await keep3(5)), ...ofCrane(await keep3(5)), ...ofCrane(await keep3(5))], loadedOf('sage-crane').length]);
  const held = sendTo('sage-crane', 'Remember the word lantern');
  is('a message sent while the restart waits is queued, and not typed into the session that is going', [0, true, []],
     [held.status, /queued #1 — it is restarting on the same conversation/.test(held.stdout), got(/lantern/)]);
  fs.rmSync(busyFlag);
  await until(() => !/esc to interrupt/.test(pane('sage-crane')));
  is('its turn over, one idle look is not enough to restart it', [], ofCrane(await keep3(5)));
  is('...the next one restarts it', [{ slug: 'sage-crane', reloaded: true, why: ['screen'], drain: true }], ofCrane(await keep3(5)));
  const both = loadedOf('sage-crane');
  is('...on the same conversation (--resume), as a new session', ['resume', 2, true], [startsOf('sage-crane').at(-1), both.length, both[1]?.pid !== both[0]?.pid]);
  is('...which has the screen\'s server in the config it loaded', 'screen', both.at(-1)?.what);
  await until(() => got(/lantern/).length);
  is('the message sent meanwhile is answered by the new session, the one with the screen loaded', [true, ['screen']],
     [got(/lantern/).length > 0 && got(/lantern/).every(x => x.pid === both.at(-1)?.pid), [...new Set(got(/lantern/).map(x => x.what))]]);
  is('...and nothing is held for it any more', [false, null], [fs.existsSync(reloadMark), meta('sage-crane')?.reload ?? null]);
  // The chat's line that said it restarts says it restarted, in the same place: when it was asked for.
  is('...and the chat keeps a line for it, where it said it was coming', [{ at: asked, why: ['screen'] }], await craneView().then(g => g?.reloaded));
  const ar = audit.filter(r => r.verb === 'ghost_restart' && r.subject === 'sage-crane').at(-1);
  is('...the restart is audited, naming what it loaded', [true, true], [ar?.ok, /restarted on its own conversation to load Use the screen on/.test(ar?.output || '')]);
  // OFF RESTARTS IT TOO: calls are refused the moment it is off; the restart takes the tools off its list.
  const off = await G.route({ method: 'POST', p: '/api/ghosts/screen', body: { slug: 'sage-crane', on: false }, deps });
  is('turning it off restarts it as well, to drop the tools', [200, true], [off.status, off.json.restarting]);
  is('...once it is idle', [{ slug: 'sage-crane', reloaded: true, why: ['screen'], drain: true }], [...ofCrane(await keep3(5)), ...ofCrane(await keep3(5))]);
  is('...and the new session loaded no screen server', ['resume', 'none'], [startsOf('sage-crane').at(-1), loadedOf('sage-crane').at(-1)?.what]);
  // ITS ROLE is in its CLAUDE.md, which a running session does not read again.
  const ed = await G.route({ method: 'POST', p: '/api/ghosts/edit', body: { slug: 'sage-crane', patch: { role: 'Fills in the forms and files them' } }, deps });
  is('a new role restarts it too', [200, ['role'], true], [ed.status, meta('sage-crane')?.reload?.why, /restarts on the same chat/.test(ed.json.text || '')]);
  is('...once it is idle', [{ slug: 'sage-crane', reloaded: true, why: ['role'], drain: true }], [...ofCrane(await keep3(5)), ...ofCrane(await keep3(5))]);
  // A colour is on the screen only: nothing to restart for.
  await G.route({ method: 'POST', p: '/api/ghosts/edit', body: { slug: 'sage-crane', patch: { color: 'amber' } }, deps });
  is('a new colour restarts nothing', null, meta('sage-crane')?.reload ?? null);
  // THE GAP: from the kill until the new session exists there is no session at all, and a send then
  // is queued for the one coming back rather than refused as "no session".
  tmux('kill-session', '-t', '=sage-crane');
  fs.writeFileSync(reloadMark, 'screen\n');
  const gap = sendTo('sage-crane', 'Are you back?');
  is('a message sent in the moment it has no session is queued for the one coming back', [0, true], [gap.status, /queued #\d+ — it is restarting/.test(gap.stdout)]);
  fs.rmSync(reloadMark, { force: true });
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
