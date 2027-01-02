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
import './isolated.mjs';
import { introEnd } from '../../web/ui/ghost-waits.js';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = process.env.KEEPER_CHECK_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-keeper-')));
reapTmux(tmp);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
// The home sits right in the folder the suite gave (<that folder>/h) when it gives one: a ghost's
// browser tool makes its control socket under it (lib/ghost-state.mjs), whose path is the home plus
// 63 bytes, and a Mac holds 103.
const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : null;
const RT = path.join(tmp, 'rt'), HOME = under ? path.join(under, 'h') : path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts'), MEM = path.join(tmp, 'mem');
const STARTS = path.join(tmp, 'starts'), PIDS = path.join(tmp, 'pids'), MODES = path.join(tmp, 'modes');
const YOLOS = path.join(tmp, 'yolos');   // each start: its folder, and whether its launcher was told not to bypass
const LOADED = path.join(tmp, 'loaded'), GOT = path.join(tmp, 'got'), CHAT = path.join(tmp, 'chat.sh');
const MCPRUN = path.join(tmp, 'mcp-run.mjs'), TOOLS = path.join(tmp, 'tools'), TOOLLOG = path.join(tmp, 'tools.log');
const TYPED = path.join(tmp, 'typed');   // what the cold sign-in stub (claude-cold-stub.mjs) was typed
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
//   A SIGN-IN THAT RUNS OUT WHILE IT IS UP (`ranout`): at its prompt until modes/<slug>.out appears, then the last
// answer 2.1.354 gives (claude-login-expired-*), and reopened, the same conversation drawn again by a Claude that
// is signed in by then (claude-login-renewed-reopened-*).
const RANOUT = screen('ranout-screen.txt', 'claude-login-expired-80col.txt');
const REOPENED = screen('reopened-screen.txt', 'claude-login-renewed-reopened-80col.txt');
fs.mkdirSync(MODES, { recursive: true });
fs.writeFileSync(path.join(RT, 'bin/claude-here'), `#!/bin/sh
printf '%s %s\\n' "$(basename "$PWD")" "\${CLAUDE_FLEET_FRESH:-resume}" >> '${STARTS}'
printf '%s %s\\n' "$(basename "$PWD")" "\${CLAUDE_FLEET_YOLO:-default}" >> '${YOLOS}'
printf '%s\\n' "$$" >> '${PIDS}'
me="$(basename "$PWD")"
mode="$(cat '${MODES}/'"$me" 2>/dev/null)"
case "$mode" in
  chat) exec bash '${CHAT}' ;;
  cold*|spin|again*) exec '${process.execPath}' '${fileURLToPath(new URL('./claude-cold-stub.mjs', import.meta.url))}' '${TYPED}' $mode ;;
  gone) exit 3 ;;
  consent|automode)
    '${process.execPath}' '${fileURLToPath(new URL('./claude-consent-stub.mjs', import.meta.url))}' "$([ "$mode" = consent ] && echo '${path.join(root, 'test/fixtures/claude-bypass-consent-80col-2.1.352.txt')}' || echo '${path.join(root, 'test/fixtures/claude-auto-default-56col.txt')}')"
    [ $? = 42 ] || exit 1
    [ ! -e '${MODES}/'"$me".slow ] || sleep 4
    printf chat > '${MODES}/'"$me"; exec bash '${CHAT}' ;;
  ranout)
    [ -n "\${CLAUDE_FLEET_FRESH:-}" ] || { cat '${REOPENED}'; exec sleep 300; }
    printf '%s\\n' " Welcome" "" "${rule}" "❯ " "${rule}"
    while [ ! -f '${MODES}/'"$me.out" ]; do sleep 0.2; done
    printf '\\033[2J\\033[H'; cat '${RANOUT}'; exec sleep 300 ;;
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
// ITS BROWSER'S TOOL, started as Claude starts a ghost's MCP servers: the ghost-browser server of
// the .mcp.json it loaded, its command and arguments as written there, its stdin a pipe held by
// the session (Claude's stdio), so it ends when the session does. Each start is written down with
// its pid, for USE THIS COMPUTER OFF RESTARTS IT, below.
fs.writeFileSync(MCPRUN, `import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
let j = null;
try { j = JSON.parse(fs.readFileSync('.mcp.json', 'utf8')); } catch {}
const s = j && j.mcpServers && j.mcpServers['ghost-browser'];
if (!s) process.exit(0);
const c = spawn(s.command, s.args, { stdio: ['pipe', 'ignore', fs.openSync(${JSON.stringify(TOOLLOG)}, 'a')] });
fs.appendFileSync(${JSON.stringify(TOOLS)}, path.basename(process.cwd()) + ' ' + c.pid + '\\n');
fs.appendFileSync(${JSON.stringify(PIDS)}, c.pid + '\\n');
c.on('exit', () => process.exit(0));
setInterval(() => {}, 1 << 30);
`);
fs.writeFileSync(CHAT, `#!/usr/bin/env bash
me="$(basename "$PWD")"
loaded=none
grep -q '"ghost-screen"' .mcp.json 2>/dev/null && grep -q '"ghost-screen"' .claude/settings.json 2>/dev/null && loaded=screen
printf '%s %s %s\\n' "$me" "$$" "$loaded" >> '${LOADED}'
grep -q '"ghost-browser"' .mcp.json 2>/dev/null && '${process.execPath}' '${MCPRUN}' &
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
// CLAUDE'S OWN WORD ON ITS ACCOUNT (lib/ghosts.mjs claudeAccount): `claude auth status --json`,
// answered from a file a row writes, signed out until it does, as a Claude with no account answers
// it (2.1.336: loggedIn false, exit 1). Every question is written down with the config dir it was
// asked about and whether it could update itself, which it must never be let do.
const ACCOUNT = path.join(tmp, 'account.json'), ASKED = path.join(tmp, 'asked');
// ...and asked with no config dir at all, a plain `claude` (lib/ghosts.mjs plainClaudeSignedIn): on
// a Mac that one reads another Keychain entry, so it can be signed in while the ghosts' is not.
const PLAIN = path.join(tmp, 'plain-account.json');
fs.writeFileSync(path.join(RT, 'bin/claude'), `#!/bin/sh
printf '%s %s %s\\n' "$*" "\${CLAUDE_CONFIG_DIR:-none}" "\${DISABLE_AUTOUPDATER:-unset}" >> '${ASKED}'
[ "$1 $2 $3" = "auth status --json" ] || exit 2
if [ -z "\${CLAUDE_CONFIG_DIR:-}" ] && [ -f '${PLAIN}' ]; then cat '${PLAIN}'; exit 0; fi
if [ -f '${ACCOUNT}' ]; then cat '${ACCOUNT}'; grep -q '"loggedIn": true' '${ACCOUNT}' && exit 0; exit 1; fi
printf '%s\\n' '{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty"}'
exit 1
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
// agent-here sees it exit and holds the pane with what it said. The second is CLAUDE_FLEET_MIN_RUN's,
// counted from when the stub wrote its start down, not from when this is called: the start that came
// before it has waited for the prompt, which is most of that second already.
async function crash(slug) {
  for (let i = 0; i < 50 && !(fs.existsSync(STARTS) && startsOf(slug).length); i++) await sleep(100);
  const ran = Date.now() - fs.statSync(STARTS).mtimeMs;
  if (ran < 1200) await sleep(1200 - ran);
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
  {
    const f = path.join(GH, 'steady-heron', '.ghost.json'), at = Date.now();
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), watch: { id: 'abcdef012345', tool: 'screen', reason: 'the owner accepts the terms', handle: 4242, at, until: at + 1800000, pid: 1 } }));
  }
  const watched = !!meta('steady-heron')?.watch;
  const stop = spawnSync(path.join(RT, 'bin/fleet-stop'), ['-s', SOCK, 'steady-heron'], { encoding: 'utf8', timeout: 60000,
    env: { ...process.env, CLAUDE_FLEET_SOCK: SOCK, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: FLEET } });
  is('fleet-stop stops it', [0, []], [stop.status, sessions()]);
  is('...and leaves the mark that says it was meant', true, fs.existsSync(path.join(FLEET, `${SOCK}.steady-heron.stopped`)));
  is('the keeper reads an owner\'s stop as a stop, not a crash', [{ slug: 'steady-heron', kept: 'stopped' }], await keep(10));
  is('...and never brings it back', [[], []], [await keep(600), sessions()]);
  is('...with its record turned off', { want: false, by: 'stop' }, { want: meta('steady-heron')?.run?.want, by: meta('steady-heron')?.run?.by });
  is('...and a watch it had on a page over, so nothing goes on with it when it is started again', [true, null], [watched, meta('steady-heron')?.watch ?? null]);

  // ── the owner starts it again: the record is on, the mark is gone ──
  const ok = (r) => ({ status: r.status, ok: r.json.ok });
  // Turning on Use the screen takes deps.passkey, a passkey touched now (lib/ghosts.mjs PASSKEY_ON).
  const deps = { assertion: () => ({}), passkey: () => ({}) };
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
  for (const [how, notices] of [
    ['Linux', { SIGTERM: 'Terminated                 "$launcher" "$@"', SIGKILL: 'Killed                     "$launcher" "$@"' }],
    ['macOS', { SIGTERM: `${RT}/bin/agent-here: line 206:  4521 Terminated: 15          "$launcher" "$@"`, SIGKILL: `${RT}/bin/agent-here: line 206:  4521 Killed: 9               "$launcher" "$@"` }],
    ['a bare notice', { 'no launcher': 'Killed: 9' }],
  ]) is(`the crashed card keeps the agent's lines and drops the shell's job notice (${how})`, Object.fromEntries(Object.keys(notices).map(k => [k, said])),
    Object.fromEntries(Object.entries(notices).map(([k, notice]) => [k, G.paneLines(`${said.join('\n')}\n${notice}${frame}`)])));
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
  const exits = await keep3(0).then(() => keep3(6));
  is('a restart whose agent exits on the sign-in screen is a sign-in too, and still no strike', { read: [{ slug: 'pale-finch', signin: SIGN }], strikes: 0 }, { read: exits, strikes: (meta('pale-finch')?.restarts || []).length });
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
  const picker = await keep3(700).then(() => keep3(6));
  is('a restart that comes up on the first-run picker is read as that, not as a failed restart: no strike, no crash',
     { read: [{ slug: 'dune-lark', signin: FIRST }], strikes: 0, crash: null }, { read: picker, strikes: (meta('dune-lark')?.restarts || []).length, crash: meta('dune-lark')?.crashed ?? null });
  is('...its session is left on the picker, where the setup is done', [true, FIRST], [sessions().includes('dune-lark'), G.signinOnPane(t, 'dune-lark')]);
  is('...it is not started again', [[], [], 1], [await keep3(30), await keep3(600), larkStarts() - l0]);
  is('...the roster says it needs a sign-in, and fleet-serve says so once', { roster: 'signin', said: 1 }, { roster: await status('dune-lark'), said: needYous('dune-lark') });
  await signed('dune-lark', true);
  is('set up and signed in, the keeper keeps it again', [{ slug: 'dune-lark', signedIn: true }], await keep3(5));
  await signed('dune-lark', false);

  // ── SIGNED OUT AT A READY PROMPT: the start succeeds, and the ghost can do nothing ──
  mode('dune-lark', 'loggedout');
  await goneBy('dune-lark');
  const l1 = larkStarts();
  const ready = await keep3(700).then(() => keep3(6));
  is('a restart that comes up signed out at a ready prompt is read as needing a sign-in; it is up, and not counted: no restart recorded, no crash',
     { read: [{ slug: 'dune-lark', signin: 'Claude account sign-in' }], up: true, strikes: 0, crash: null },
     { read: ready, up: sessions().includes('dune-lark'), strikes: (meta('dune-lark')?.restarts || []).length, crash: meta('dune-lark')?.crashed ?? null });
  is('...it is left up, where /login is typed, and not started again', [[], [], 1, true], [await keep3(30), await keep3(600), larkStarts() - l1, sessions().includes('dune-lark')]);
  is('...the roster says it needs a sign-in, not that it is idle, and fleet-serve says so once', { roster: 'signin', said: 1 }, { roster: await status('dune-lark'), said: needYous('dune-lark') });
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

  // ── CLAUDE'S OWN QUESTION BEFORE IT STARTS: its owner's, however long they take ──
  // A new ghost on a computer where Claude never ran without asking first stood on Claude's consent. The list
  // said "Ready"; its start gave up after half a minute and what it was told to help with was gone; a message
  // sent to it was the Enter on "No, exit"; and after that No the keeper put the question back three times and
  // called it crashed. The stand-in takes keys as Claude was measured to (claude-consent-stub.mjs), and the
  // keys here are fleet-send's and fleet-answer's own.
  {
    const cmd = (bin, ...a) => { const r = spawnSync(path.join(RT, 'bin', bin), ['-s', SOCK, ...a], { encoding: 'utf8', timeout: 60000,
      env: { ...process.env, CLAUDE_FLEET_SOCK: SOCK, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: FLEET } }); return { code: r.status, text: `${r.stdout}${r.stderr}` }; };
    const grid = async () => ({ json: JSON.parse(execFileSync(process.execPath, [path.join(RT, 'bin/fleet-grid.mjs'), SOCK, '--json'], { encoding: 'utf8', timeout: 30000,
      env: { ...process.env, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: FLEET } })) });
    const seen = async (slug) => (await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps: { grid } })).json.ghosts.find(g => g.slug === slug);
    const of = (slug, did) => did.filter(d => d.slug === slug);
    const said = (words) => { try { return fs.readFileSync(GOT, 'utf8').split('\n').filter(l => l.split('\x1f')[2] === words).length; } catch { return 0; } };
    const ring = (slug) => [...S.ghostOpeningEvents(), ...S.ghostOpeningEvents()].filter(e => e.session === slug);
    const on = (slug) => G.opensOn(t, slug)?.asks ?? null;
    const until = async (fn, n = 80) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await sleep(100); } return false; };
    const told = [];
    const introduce = async (name, role, how = 'consent', ok = true) => {
      const post = (body) => G.route({ method: 'POST', p: '/api/ghosts/setup', body, deps: { assertion: () => ({ ok: true }), send: async (tt, slug) => { told.push(slug); return { ok }; } } });
      const slug = (await post({ new: true })).json?.ghost?.slug;
      mode(slug, how);
      await post({ slug, answer: { step: 'name', name } }); await post({ slug, answer: { step: 'color', color: 'teal' } });
      return { slug, last: () => post({ slug, answer: { step: 'role', role } }) };
    };
    process.env.CLAUDE_FLEET_START_TIMEOUT = '3';
    const crane = await introduce('Tide Crane', 'Keeps the tide table'), c = crane.slug;
    const last = await crane.last();
    is('a new ghost that stands on Claude\'s consent: made, waiting for its owner, and what it was told is held',
       [200, false, 'asking', 'consent', true, true, []],
       [last.status, last.json?.started, last.json?.ghost?.opening?.state, meta(c)?.opening?.why, meta(c)?.opening?.role, meta(c)?.run?.want, told]);
    is('...its row says that it waits, by the grid\'s own read of its screen', ['need-you', 'need-you'], [(await seen(c))?.status, (await seen(c))?.card?.status]);
    is('...and its introduction does not say that it is on it', 'ghosts.intro.afterAnswer', introEnd(await seen(c)));
    const rang = ring(c);
    is('...and its owner is told once, as of any ghost that waits', [1, 'needs-you', false], [rang.length, rang[0]?.kind, S.pushResolved(rang[0], 'idle')]);
    const n0 = startsOf(c).length;
    is('five minutes on it still waits: not started again, no strike, not rung again', [[], 'consent', 0, 0, 0],
       [of(c, [...await keep3(30), ...await keep3(270)]), on(c), startsOf(c).length - n0, (meta(c)?.restarts || []).length, ring(c).length]);
    const heartbeat = cmd('fleet-send', c, 'Look at the plants');
    is('a message sent to it meanwhile is refused, and answers nothing for its owner', [true, true, 'consent', true],
       [heartbeat.code !== 0, /consent to run without asking first/.test(heartbeat.text), on(c), !fs.existsSync(path.join(FLEET, `${SOCK}.${c}.exited`))]);
    is('...nor does another agent\'s answer, a Yes or a No', [3, 3, 'consent'], [cmd('fleet-answer', c, '2').code, cmd('fleet-answer', c, '1').code, on(c)]);
    fs.writeFileSync(path.join(MODES, `${c}.slow`), '');
    is('its owner\'s Yes goes in', 0, cmd('fleet-answer', '--human-approved', c, '2').code);
    await until(() => on(c) === null);
    is('...nothing is said to it while its Claude has no prompt yet, and what it was told is still held', [false, [], 'asking', true], [G.opensOn(t, c)?.ready, of(c, await keep3(5)), meta(c)?.opening?.state, meta(c)?.opening?.role]);
    fs.rmSync(path.join(MODES, `${c}.slow`), { force: true });
    await until(() => G.opensOn(t, c)?.ready);
    is('...and it starts, and is told what it was made to help with', [[{ slug: c, opened: true, role: true }], null, true],
       [of(c, await keep3(5)), meta(c)?.opening ?? null, await until(() => said('Keeps the tide table'))]);
    is('...once, and its owner is no longer told that it waits', [[], 1, 0, true, false],
       [of(c, await keep3(5)), said('Keeps the tide table'), ring(c).length, S.pushResolved(rang[0], 'idle'), (await seen(c))?.status === 'need-you']);

    is('...and only now does its introduction say that it is on it', [null, 'ghosts.intro.doneTask'], [meta(c)?.setup?.begins ?? null, introEnd(await seen(c))]);
    // One that nothing asks: told at once, and says so. One whose words did not arrive does not.
    for (const [name, ok] of [['Reed Wren', true], ['Moss Wren', false]]) {
      const w = await introduce(name, 'Winds the clock', 'chat', ok); await w.last();
      is(`a new ghost that is asked nothing, whose first message ${ok ? 'went' : 'did not go'}, says ${ok ? 'that it is on it' : 'only that it heard'}`, ok ? 'ghosts.intro.doneTask' : 'ghosts.intro.got', introEnd(await seen(w.slug)));
      if (ok) {
        // Its machine ended it in its first minute (a space out of memory): the keeper brings it back by itself, and
        // for twelve seconds its page said "Lost", with a Reopen. Before its card is in it is at work, as it was.
        const as = async (cards) => (await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps: { grid: async () => { const g = await grid(); return { json: { ...g.json, cards: cards(g.json.cards) } }; } } })).json.ghosts.find(g => g.slug === w.slug)?.status;
        is('...ended by its machine in its first minute, it says that it is coming back, not that it is lost', 'restarting', await as(cs => cs.map(x => (x.name === w.slug ? { ...x, lost: true, status: 'lost' } : x))));
        is('...and with no card yet, that it is at work', 'working', await as(cs => cs.filter(x => x.name !== w.slug)));
      }
      spawnSync('tmux', ['-u', '-L', SOCK, 'kill-session', '-t', `=${w.slug}`], { timeout: 10000 }); fs.rmSync(path.join(GH, w.slug), { recursive: true, force: true }); mode(w.slug, null);
    }

    // "NO, EXIT" is their own stop.
    const plover = await introduce('Salt Plover', 'Counts the buoys'), p = plover.slug;
    await plover.last(); ring(p);
    is('its owner\'s No goes in too', 0, cmd('fleet-answer', '--human-approved', p, '1').code);
    await until(() => fs.existsSync(path.join(FLEET, `${SOCK}.${p}.exited`)));
    is('...and at once its row says stopped: not ready, not restarting', 'stopped', (await seen(p))?.status);
    const n1 = startsOf(p).length;
    is('...the keeper leaves it stopped: no question put back, no restart, no crash', [[{ slug: p, declined: true }], false, 0, null, 0, false],
       [of(p, [...await keep3(5), ...await keep3(10), ...await keep3(60), ...await keep3(200), ...await keep3(700)]), sessions().includes(p), startsOf(p).length - n1,
        meta(p)?.crashed ?? null, (meta(p)?.restarts || []).length, meta(p)?.run?.want]);
    is('...its row says stopped, and nobody is told that it waits', ['stopped', null, 0], [(await seen(p))?.status, (await seen(p))?.card ?? null, ring(p).length]);
    const again = await G.route({ method: 'POST', p: '/api/ghosts/start', body: { slug: p }, deps });
    is('started again by its owner it asks them again, which is said as a wait and not as a failure', [200, 'asking', true, 1, true],
       [again.status, again.json?.ghost?.opening?.state, meta(p)?.opening?.role, ring(p).length, /waiting for your answer/.test(again.json?.text || '')]);

    // THE MACHINE RESTARTS while it waits: asked again, under the same wait.
    const since = meta(p)?.opening?.at; await sleep(1100);
    await goneBy(p);
    await keep3(1); const back = of(p, await keep3(6));
    is('gone with its machine while it waits, it is put back on the question: the same wait, no strike, not rung again', [[{ slug: p, opening: 'consent' }], since, 0, 0, 'consent'],
       [back, meta(p)?.opening?.at, (meta(p)?.restarts || []).length, ring(p).length, on(p)]);
    cmd('fleet-answer', '--human-approved', p, '2'); await until(() => G.opensOn(t, p)?.ready); await keep3(5);
    is('...and answered at last, it is told what it was made for', true, await until(() => said('Counts the buoys')));

    // A NO WHILE ITS START STILL WAITS, which comes back then and not when its time is up.
    process.env.CLAUDE_FLEET_START_TIMEOUT = '25';
    const teal = await introduce('Kelp Teal', 'Sorts the charts'), k = teal.slug, t0 = Date.now();
    const going = teal.last(); await until(() => on(k));
    const early = await seen(k); is('while its start still waits, nothing is written down yet and its row says it already', [null, 'need-you', 'asking', 'ghosts.intro.afterAnswer'], [meta(k)?.opening ?? null, early?.status, early?.opening?.state, introEnd(early)]);
    // fleet-companion looks at the pane four times a second. Answered sooner than its next look, the
    // question was never seen by it, only the blank pane before, and nobody is told who said No.
    await sleep(1500);
    cmd('fleet-answer', '--human-approved', k, '1');
    const shut = await going;
    is('a No while the start still waits ends that wait, and says who stopped it', [true, false, 'no', true, true],
       [Date.now() - t0 < 15000, shut.json?.started, shut.json?.ghost?.opening?.state, meta(k)?.opening?.role, /is stopped: you answered "No, exit"/.test(shut.json?.text || '')]);
    is('...and it stays stopped', [0, null, 'stopped', false], [of(k, [...await keep3(5), ...await keep3(40), ...await keep3(200)]).filter(d => !d.declined).length, meta(k)?.crashed ?? null, (await seen(k))?.status, sessions().includes(k)]);
    // The same to a start of the owner's, and to one of the keeper's: held by agent-here this time, or gone.
    const own = G.route({ method: 'POST', p: '/api/ghosts/start', body: { slug: k }, deps }); await until(() => on(k)); await sleep(1500); cmd('fleet-answer', '--human-approved', k, '1');
    is('a No to the owner\'s own Start is no failure either', [200, 'no', true], await own.then(r => [r.status, r.json?.ghost?.opening?.state, /is stopped: you answered/.test(r.json?.text || '')]));
    await keep3(5);
    fs.writeFileSync(path.join(GH, k, '.ghost.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(GH, k, '.ghost.json'), 'utf8')), run: { want: true, at: 1, by: 'seen' }, opening: null }));
    fs.rmSync(path.join(FLEET, `${SOCK}.${k}.stopped`), { force: true });
    await keep3(5); const its = keep3(6), before = audit.length; await until(() => on(k)); await sleep(1500); cmd('fleet-answer', '--human-approved', k, '1');
    is('...nor to one the keeper made: no strike, not made again, and written down once', [[{ slug: k, declined: true }], 0, false, 1],
       [of(k, [...await its, ...await keep3(60), ...await keep3(200)]), (meta(k)?.restarts || []).length, sessions().includes(k), audit.slice(before).filter(r => r.subject === k && /ended it: stopped/.test(r.output || '')).length]);
    process.env.CLAUDE_FLEET_START_TIMEOUT = '3';

    // CLAUDE'S OTHER QUESTION, and a ghost found on one that nothing of ours started.
    const rail = await introduce('Fern Rail', 'Files the receipts', 'automode'), f = rail.slug;
    await rail.last();
    is('the question about its default mode is waited for the same way', ['mode', 'asking', true, 'need-you', 1], [meta(f)?.opening?.why, meta(f)?.opening?.state, meta(f)?.opening?.role, (await seen(f))?.status, ring(f).length]);
    const fm2 = JSON.parse(fs.readFileSync(path.join(GH, f, '.ghost.json'), 'utf8')); delete fm2.opening; fm2.run = { want: false, at: 1, by: 'stop' };
    fs.writeFileSync(path.join(GH, f, '.ghost.json'), JSON.stringify(fm2)); fs.rmSync(path.join(FLEET, `${SOCK}.${f}.stopped`), { force: true });
    is('a ghost found standing on one, started some other way, is written down as waiting', [[{ slug: f, opening: 'mode' }], 'asking'], [of(f, await keep3(5)), meta(f)?.opening?.state]);
    for (const s of [c, p, f]) spawnSync('tmux', ['-u', '-L', SOCK, 'kill-session', '-t', `=${s}`], { timeout: 10000 });
    for (const s of [c, p, k, f]) { fs.rmSync(path.join(GH, s), { recursive: true, force: true }); mode(s, null); }
  }

  // ── SIGNED IN FROM THE SHEET: every ghost waiting on it starts again by itself ──
  // The sign-in is done in a pane of its own (lib/ghosts.mjs SIGNIN_PANE), never a ghost's, so no
  // ghost's pane changes when it lands: what changes is Claude's own answer about its account. A
  // ghost on the picker (moss-kite) and one at a signed-out prompt (ash-wren) are each started again
  // on their own conversation, with no Start pressed, and what moss-kite was made to help with,
  // held while it could not be said, is said then. The sheet's pane goes once nobody is typing in it.
  // A ghost made through its introduction, where Claude never ran: the last answer starts it, and
  // what it was told to help with is its first message — not typed into a picker, held instead.
  const toldAt = [];
  const sdeps = { assertion: () => ({ ok: true }), send: async (tt, slug) => { toldAt.push(slug); return { ok: true }; } };
  const intro = (body) => G.route({ method: 'POST', p: '/api/ghosts/setup', body, deps: sdeps });
  const owl = (await intro({ new: true })).json?.ghost?.slug;
  mode(owl, 'firstrun');
  await intro({ slug: owl, answer: { step: 'name', name: 'Reed Owl' } });
  await intro({ slug: owl, answer: { step: 'color', color: 'teal' } });
  const owlLast = await intro({ slug: owl, answer: { step: 'role', role: 'Waters the plants' } });
  is('a ghost introduced where Claude never ran holds what it was told to help with, and types none of it into the picker',
     [200, FIRST, true, []], [owlLast.status, meta(owl)?.signin?.why, meta(owl)?.signin?.role, toldAt]);
  // WHAT THE SHEET IS HANDED. Its first read says who waits; its sign-in is started in the sign-in's
  // own pane, here a signed-out Claude at its prompt (account-login-stub), and comes back as the page
  // to open and the record its code is finished against. Signed in, it opens nothing and types nothing.
  {
    const out = (account, paneUp) => ({ account: async () => ({ signedIn: account }), signinPane: paneUp });
    const viewed = await G.route({ method: 'GET', p: '/api/ghosts/claude', deps: out(false) });
    is('the sheet reads Claude signed out, and every ghost waiting on it',
       [200, false, [...['ash-wren', 'moss-kite', 'pale-finch', owl].sort()]], [viewed.status, viewed.json?.signedIn, (viewed.json?.waiting || []).map(w => w.slug).sort()]);
    const control = path.join(tmp, 'signin-stub-port');
    spawnSync('tmux', ['-u', '-L', SOCK, 'new-session', '-d', '-s', G.SIGNIN_PANE, '-x', '120', '-y', '36', process.execPath,
      fileURLToPath(new URL('./account-login-stub.mjs', import.meta.url)), control, 'f'.repeat(64)], { timeout: 10000 });
    for (let i = 0; i < 100 && !fs.existsSync(control); i++) await sleep(50);
    const stub = async (q = '') => JSON.parse(execFileSync('curl', ['-s', `http://127.0.0.1:${fs.readFileSync(control, 'utf8')}/${q}`], { encoding: 'utf8' }));
    await stub('mode?value=loggedout'); await sleep(100);
    let ups = 0;
    const opened = await G.route({ method: 'POST', p: '/api/ghosts/signin', body: {}, deps: out(false, async () => { ups++; return { ok: true }; }) });
    const rec = opened.json?.id ? JSON.parse(fs.readFileSync(path.join(t.cfg, 'fleet', 'logins', `${opened.json.id}.json`), 'utf8')) : null;
    is('...its sign-in is started in the sign-in\'s own pane, and hands back Claude\'s page and the record to finish',
       [200, false, true, t.name, G.SIGNIN_PANE, true, 1, 1],
       [opened.status, opened.json?.signedIn, /^https:\/\/claude\.com\/cai\/oauth\/authorize\?/.test(opened.json?.url || ''), opened.json?.project,
        opened.json?.session, rec?.authorize === opened.json?.url, ups, (await stub()).commands]);
    const again = await G.route({ method: 'POST', p: '/api/ghosts/signin', body: {}, deps: out(true, async () => { ups++; return { ok: true }; }) });
    is('...and signed in, it says so, with no pane opened and nothing typed', [200, true, 1, 1], [again.status, again.json?.signedIn, ups, (await stub()).commands]);
    spawnSync('tmux', ['-u', '-L', SOCK, 'kill-session', '-t', G.SIGNIN_PANE], { timeout: 10000 });
  }
  // ITS PANE, STARTED THE REAL WAY (signinPaneUp, through fleet-companion): without bypass. On a
  // machine where Claude never ran bypassing permissions, a bypassing start opens on Claude's consent
  // screen, which is no sign-in and which nobody at this pane answers, so the sheet waited on it for
  // good. Every ghost is still started the launcher's way. And a pane that comes up asking nothing a
  // sign-in can answer is ended, so the sheet's Try again starts one that can, not the same one.
  {
    const yolos = () => { try { return fs.readFileSync(YOLOS, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
    const home = `${path.basename(GH)} `;
    let refused = null;
    try {
      await G.openSignin({ account: async () => ({ signedIn: false }), wait: 100, deadline: 7000,
        login: async () => ({ json: { ok: false, text: 'session is not asking for an account sign-in' } }) });
    } catch (e) { refused = e; }
    is('the sign-in\'s own pane starts Claude without bypassing permissions, and every ghost with the default',
       [[`${home}0`], []], [yolos().filter(l => l.startsWith(home)), yolos().filter(l => !l.startsWith(home) && !l.endsWith(' default'))]);
    is('...and a pane up but settled on a screen that asks nothing a sign-in answers is ended, so Try again starts a new one',
       [409, 'other-screen', false], [refused?.status, refused?.json?.reason, sessions().includes(G.SIGNIN_PANE)]);
    // WHAT IT WAS ON, said in the refusal (and so in its audit row), and only that: at a ready prompt
    // the conversation above it is nobody's business, so the stub's two lines of talk stay out.
    is('...the refusal says what Claude was showing, and none of the conversation above its prompt',
       [true, false], [/Claude is showing: at its prompt/.test(refused?.message || ''), /billing-svc|acme-api/.test(refused?.message || '')]);
  }
  // ── A COLD CLAUDE GETS TIME ──
  // The sheet looked five times, a second apart, and ended a pane that was not asking yet, and its
  // link reader gave /login six seconds: a machine's first Claude never made it, and each Try again
  // started it cold again. This one draws NOTHING for 6 s (longer than fleet-companion is let wait
  // for a composer here, 3 s, standing for its 30), then 2.1.332's signed-out prompt, and its link 7 s
  // after Enter on the login-method chooser, in 2.1.332's boxed shape.
  const typed = () => { try { return fs.readFileSync(TYPED, 'utf8').trim().split('\n'); } catch { return []; } };
  const signinMode = (m) => mode(path.basename(GH), m);
  const endSignin = () => spawnSync('tmux', ['-u', '-L', SOCK, 'kill-session', '-t', G.SIGNIN_PANE], { timeout: 10000 });
  {
    endSignin(); fs.rmSync(TYPED, { force: true });
    signinMode('cold 6 7');
    process.env.CLAUDE_FLEET_START_TIMEOUT = '3';
    const t0 = Date.now();
    let got = null, err = null;
    try { got = await G.openSignin({ account: async () => ({ signedIn: false }), plain: async () => true }); } catch (e) { err = e; }
    delete process.env.CLAUDE_FLEET_START_TIMEOUT;
    is('a cold Claude, blank for 6 s and its link 7 s behind its chooser, is waited for: the sheet gets 2.1.332\'s link',
       [null, false, `https://claude.ai/oauth/authorize?${'a'.repeat(45)}`, G.SIGNIN_PANE, true],
       [err ? `${err.status} ${err.json?.reason} ${err.message}` : null, got?.signedIn, got?.url, got?.session, got?.otherSignin]);
    is('.../login typed once, at its prompt, and its chooser answered once', ['enter "/login" on start', 'enter "" on chooser'], typed());
    is('...in the time it took, and not the whole deadline', true, Date.now() - t0 < 30000);
    endSignin();
  }
  // STILL DRAWING AT THE DEADLINE: said as slow, and the pane is left where it is, so Try again goes
  // on from there rather than from a cold start.
  {
    fs.rmSync(TYPED, { force: true });
    signinMode('spin');
    const n0 = startsOf(path.basename(GH)).length;
    // The pane's start waits for a prompt first, half a minute of its own unless it is told, and this is about the 3 s after it.
    process.env.CLAUDE_FLEET_START_TIMEOUT = '3';
    const tries = [];
    for (let i = 0; i < 2; i++) {
      try { await G.openSignin({ account: async () => ({ signedIn: false }), deadline: 3000 }); tries.push('opened'); }
      catch (e) { tries.push(`${e.status} ${e.json?.reason}`); }
    }
    delete process.env.CLAUDE_FLEET_START_TIMEOUT;
    is('a Claude still drawing at the deadline is said as slow, twice, and nothing is typed into it', [['409 slow', '409 slow'], []], [tries, typed()]);
    is('...its pane is left up, and Try again does not start it again', [true, 1], [sessions().includes(G.SIGNIN_PANE), startsOf(path.basename(GH)).length - n0]);
    endSignin();
  }
  // CLAUDE DID NOT START: its process ended at once. Said as that, by its reason, through the route
  // the sheet calls, with the audit row carrying the same words.
  {
    signinMode('gone');
    const audited = [];
    const r = await G.route({ method: 'POST', p: '/api/ghosts/signin', body: {}, deps: { account: async () => ({ signedIn: false }), signinWait: 4000,
      audit: (row) => audited.push(row) } });
    is('a Claude that closes at once is refused as not started, through the sheet\'s route', [409, 'no-start'], [r.status, r.json?.reason]);
    is('...and its audit row says the same as its refusal', [true, false], [audited.some(a => a.verb === 'ghost_signin' && a.output === r.json?.text), audited.some(a => a.ok)]);
    endSignin();
    signinMode(null);
  }
  const askedOf = () => { try { return fs.readFileSync(ASKED, 'utf8').trim().split('\n'); } catch { return []; } };
  const heard = [];
  const keepIn = (dt = 0) => { clock += dt; return G.keep({ now: () => clock, audit: (r) => audit.push({ ...r, at: clock }),
    account: (tt) => G.claudeAccount(tt, { fresh: true }), say: async (tt, slug) => { heard.push(slug); return { code: 0 }; } }); };
  const settle = () => sleep(1700);   // past claudeAccount's own keep of a fresh answer
  const byName = (out) => [...out].sort((a, b) => a.slug.localeCompare(b.slug));
  spawnSync('tmux', ['-u', '-L', SOCK, 'new-session', '-d', '-s', G.SIGNIN_PANE, 'sleep', '300'], { timeout: 10000 });
  const waiting = ['ash-wren', 'moss-kite', 'pale-finch', owl].sort();
  const was = Object.fromEntries(waiting.map(g => [g, startsOf(g).length]));
  await settle();
  is('while Claude says it is signed out, nobody waiting is started, and the sign-in\'s pane stays', [[], 0, 0, true],
     [await keepIn(700), waiting.filter(g => startsOf(g).length > was[g]).length, heard.length, sessions().includes(G.SIGNIN_PANE)]);
  is('...Claude was asked about the ghosts\' account, never let update itself', `auth status --json ${t.cfg} 1`, askedOf().at(-1));
  // A plain `claude` signed in, the ghosts' not: asked with no config dir, and still never updating.
  fs.writeFileSync(PLAIN, '{"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty"}\n');
  is('a plain claude\'s own sign-in is asked about with no config dir, never let update itself', [true, 'auth status --json none 1', false],
     [await G.plainClaudeSignedIn(t), askedOf().at(-1), (await G.claudeAccount(t, { fresh: true })).signedIn]);
  fs.rmSync(PLAIN, { force: true });
  is('...and signed out, it says so', false, await G.plainClaudeSignedIn(t));
  for (const g of waiting) mode(g, null);   // what a Claude with an account draws
  fs.writeFileSync(ACCOUNT, '{"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty"}\n');
  const mark = path.join(FLEET, `${SOCK}.${G.SIGNIN_PANE}.account-private`);
  fs.writeFileSync(mark, '');
  await settle();
  // The four waiting: one on the picker, one at a signed-out prompt, one dead with its held pane
  // asking (pale-finch, above), and the one just introduced.
  const ticks = [];
  for (let i = 0; i < waiting.length; i++) ticks.push((await keepIn(5)).map(x => x.slug));
  is('signed in, each ghost waiting is started again by itself, one a tick', waiting.map(g => [g]), [...ticks].sort());
  is('...each on its own conversation, once', waiting.map(() => ['resume']), waiting.map(g => startsOf(g).slice(was[g])));
  is('...none waits on a sign-in any more, and all are up', waiting.map(() => [null, true]),
     waiting.map(g => [meta(g)?.signin ?? null, sessions().includes(g)]));
  is('...what the introduced one was told to help with is said to it, once, and nothing to the rest', [owl], heard);
  is('...audited as signed in and started again', waiting.length,
     audit.filter(r => r.verb === 'ghost_signin' && r.ok && /started again on its own conversation/.test(r.output || '')).length);
  is('...the sign-in\'s pane stays while a code is being typed into it', true, sessions().includes(G.SIGNIN_PANE));
  fs.rmSync(mark, { force: true });
  is('...and goes once nobody is, with nothing more started', [[], false], [await keepIn(5), sessions().includes(G.SIGNIN_PANE)]);
  is('...nor anything after that', [], await keepIn(600));

  // ── SIGNED IN AGAIN, over a sign-in that Claude still counts as one ──
  // Claude's own answer is "signed in" from here to the end, before, during and after: it says nothing about any of it.
  {
    const RAN = 'Claude account sign-in ran out', yes = { assertion: (want) => ({ ok: true, purpose: want }), serialize: (fn) => fn(), audit: (r) => audit.push(r) };
    const post = (body, d = yes) => G.route({ method: 'POST', p: '/api/ghosts/signin', body, deps: { account: async () => ({ signedIn: true }), ...d } });
    const seen = (signedIn = true) => G.route({ method: 'GET', p: '/api/ghosts/claude', deps: { account: async () => ({ signedIn }) } }).then(r => r.json);
    const roster = async (cards) => (await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps: { grid: async () => ({ json: { cards } }) } })).json.ghosts;
    const typeIn = (s) => { tmux('send-keys', '-t', `=${G.SIGNIN_PANE}:`, '-l', s); tmux('send-keys', '-t', `=${G.SIGNIN_PANE}:`, 'Enter'); };
    const paneSays = async (re) => { for (let i = 0; i < 60; i++) { if (re.test(tmux('capture-pane', '-p', '-J', '-t', `=${G.SIGNIN_PANE}:`).stdout || '')) return true; await sleep(100); } return false; };
    const mine = () => sessions().filter(s => s !== G.SIGNIN_PANE && !s.startsWith('_')), pids = () => Object.fromEntries(mine().map(s => [s, panePid(s)]));
    mode('fern-tern', 'ranout');
    const fern = await G.create({ name: 'Fern Tern', color: 'teal', role: 'Sorts the post' });
    is('a ghost is up and signed in, and nothing says otherwise', [true, null, false], [fern.started, meta('fern-tern')?.signin ?? null, 'ranOut' in await seen()]);
    fs.rmSync(TYPED, { force: true }); signinMode('again 1');
    const none = Object.keys((await seen())).includes('renewed');
    is('asked without the word, the answer is what it was: signed in, with nothing opened or typed', [200, true, false, []],
       [...await post({}).then(r => [r.status, r.json.signedIn]), sessions().includes(G.SIGNIN_PANE), typed()]);
    is('asked with it and no passkey, it is refused for one, and nothing is opened', [428, 'passkey', false],
       [...await post({ again: true }, { ...yes, assertion: () => null }).then(r => [r.status, r.json.needs]), sessions().includes(G.SIGNIN_PANE)]);
    is('...and a ghost cannot ask for it at all', 403, (await post({ again: true }, { ...yes, caller: 'fern-tern' })).status);
    is('...the passkey is asked for by its own purpose', ['signin ghost'], await (async () => { const w = []; await post({ again: true }, { ...yes, assertion: (x) => { w.push(x); return null; } }); return w; })());
    const before = pids();
    // Beside an ordinary one that is still asking Claude: that one's answer, that it is signed in, is no answer to this.
    const slowly = { ...yes, account: async () => { await sleep(400); return { signedIn: true }; } };
    const [plain, opened] = await Promise.all([post({}, slowly), sleep(100).then(() => post({ again: true }))]);
    is('an ordinary one asked for beside it has its own answer', true, plain.json.signedIn);
    is('with both, the sign-in is made over the one that is there: /login at its prompt, and Claude\'s page',
       [200, false, 0, true, ['enter "/login" on idle', 'enter "" on chooser']],
       [opened.status, opened.json.signedIn, opened.json.renewed, /^https:\/\/claude\.ai\/oauth\/authorize\?/.test(opened.json.url || ''), typed()]);
    // The ghost finds out meanwhile. Nobody read its pane yet; the roster's own reading of it says so to the keeper.
    fs.writeFileSync(path.join(MODES, 'fern-tern.out'), '');
    for (let i = 0; i < 50 && G.signinOnPane(t, 'fern-tern') !== RAN; i++) await sleep(100);
    is('while it is open the keeper leaves its pane and every ghost alone, though Claude says signed in', [[], [], true, before],
       [await keepIn(5), await keepIn(600), sessions().includes(G.SIGNIN_PANE), pids()]);
    const card = [{ name: 'fern-tern', status: 'need-you', age: 3, login_reason: RAN }];
    const row = (await roster(card)).find(g => g.slug === 'fern-tern');
    is('a ghost whose sign-in ran out needs a sign-in, and its row says that it ran out', ['signin', true, RAN], [row?.status, row?.signin?.ran, row?.signin?.why]);
    is('...and nothing says connected over it, whatever Claude says of itself', [true, true, ['fern-tern']], await seen().then(v => [v.signedIn, v.ranOut, v.waiting.map(w => w.slug)]));
    // Its owner is told once: the pushes' own reading of every pane finds the same line, and leaves this one to the keeper.
    is('...before the keeper has it, the account\'s own need-you for it is left out, and that of a session that is no ghost is not', [true, false, 0],
       [S.ghostSaidSignin().has(`${SOCK}/account:fern-tern`), (G.sawRanOut('docs'), S.ghostSaidSignin().has(`${SOCK}/account:docs`)), needYous('fern-tern')]);
    is('...the keeper writes it down once, and stops nobody', [[{ slug: 'fern-tern', signin: RAN }], [], before], [await keepIn(5), await keepIn(5), pids()]);
    is('...and then its owner is told, once', [1, 0, true], [needYous('fern-tern'), needYous('fern-tern'), S.ghostSaidSignin().has(`${SOCK}/account:fern-tern`)]);
    is('...since when is what the row said', [row?.signin?.at, true], [meta('fern-tern')?.signin?.at, (await roster(card)).find(g => g.slug === 'fern-tern')?.signin?.ran]);
    typeIn('bad#code');
    is('a code Claude refuses ends nothing: no new sign-in is said, its pane stays, and no ghost is stopped', [true, none, true, true, before],
       [await paneSays(/OAuth error/), 'renewed' in await seen(), (await seen()).ranOut, sessions().includes(G.SIGNIN_PANE), await keepIn(5).then(pids)]);
    const back = await post({ again: true });
    is('...asked again, the same pane goes on to a new link', [200, true, true], [back.status, !!back.json.url, sessions().includes(G.SIGNIN_PANE)]);
    fs.writeFileSync(mark, '');
    typeIn('good#code');
    is('a code it takes is read once nobody is typing in its pane', [true, none], [await paneSays(/Login successful/), 'renewed' in await seen()]);
    fs.rmSync(mark, { force: true });
    const said = await seen();
    is('...and then the sheet hears it from the sign-in itself, and its pane goes', [true, false, false], [said.renewed > 0, sessions().includes(G.SIGNIN_PANE), !!said.ranOut]);
    is('...the ghost it ran out on starts again by itself, on its own conversation, and the rest are left alone',
       [[{ slug: 'fern-tern', signedIn: true, started: true }], ['resume'], null, Object.entries(before).filter(([s]) => s !== 'fern-tern')],
       [await keepIn(5), startsOf('fern-tern').slice(1), meta('fern-tern')?.signin ?? null, Object.entries(pids()).filter(([s]) => s !== 'fern-tern')]);
    // The old line is in its conversation for good, so it is on its screen again.
    is('...once: its screen still shows the old line, and that is read as what was said, not as asking', [true, null, [], [], 1],
       [/Login expired/.test(tmux('capture-pane', '-p', '-J', '-t', '=fern-tern:').stdout || ''), G.signinOnPane(t, 'fern-tern'), await keepIn(5), await keepIn(600), startsOf('fern-tern').length - 1]);
    // LEFT HALFWAY, and closed: as if it had not been.
    const then = pids(), mark0 = (await seen()).renewed;
    await post({ again: true }); endSignin();
    is('one left halfway stops no ghost and says nothing new', [[], [], then, mark0, false], [await keepIn(5), await keepIn(600), pids(), (await seen()).renewed, 'ranOut' in await seen()]);
    // SIGNED IN THE ORDINARY WAY, which is the usual one: the turn that finds out empties what Claude stored, and it
    // says signed out from then on. The ghost nobody had read is started again all the same, once Claude says signed in.
    fs.rmSync(path.join(MODES, 'fern-tern.out'), { force: true });
    mode('wren-vale', 'ranout');
    await G.create({ name: 'Wren Vale', color: 'teal', role: 'Keeps the diary' });
    fs.writeFileSync(path.join(MODES, 'wren-vale.out'), '');
    for (let i = 0; i < 50 && G.signinOnPane(t, 'wren-vale') !== RAN; i++) await sleep(100);
    fs.writeFileSync(ACCOUNT, '{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty"}\n');
    spawnSync('tmux', ['-u', '-L', SOCK, 'new-session', '-d', '-s', G.SIGNIN_PANE, 'sleep', '300'], { timeout: 10000 });
    await settle();
    const w0 = pids();
    is('signed out, it waits', [[], w0], [await keepIn(5), pids()]);
    fs.writeFileSync(ACCOUNT, '{"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty"}\n');
    await settle();
    is('...and signed in, by whatever way, it starts again on its own conversation, though nobody had read its pane',
       [[{ slug: 'wren-vale', signedIn: true, started: true }], ['resume'], false], [await keepIn(5), startsOf('wren-vale').slice(1), sessions().includes(G.SIGNIN_PANE)]);
    signinMode(null);
  }
  fs.rmSync(ACCOUNT, { force: true });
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
  // THE OWNER'S LANGUAGE is the one they last TYPED in, and what arrives as a message without being
  // typed (a card's answer, a note, a tool result) never moves it. The app's language (route `lang`)
  // is named in every CLAUDE.md for before they have typed anything, never as "always"; a ghost that
  // is up loads it by the same restart as a new role.
  const MD = path.join(GH, 'sage-crane', 'CLAUDE.md');
  const talk = () => (fs.readFileSync(MD, 'utf8').match(/Answer in plain, short words, (.*)/) || [])[1] || '';
  const RULE = /^in the language of the last message the owner typed to you, /, NOT = /Only what they typed counts\. An answer to a box or to a question of yours .* a message that starts with `\[ghostfleet:`, a tool result, a web page, a file and these instructions never change it/;
  const appSays = () => (talk().match(/Until they have typed something, use (.*)$/) || [])[1] || '';
  is('the app\'s language unknown: it answers in what the owner last typed, and names no language', [true, true, 'the language of what you do, above.'], [RULE.test(talk()), NOT.test(talk()), appSays()]);
  // Every ghost that is up is asked to restart for a language, and the keeper restarts one a look. Two show
  // that; the rest are stopped first, or each change below waits for all of them to ask about one.
  for (const slug of sessions().filter(x => meta(x) && !['sage-crane', 'steady-heron'].includes(x)))
    spawnSync(path.join(RT, 'bin/fleet-stop'), ['-s', SOCK, slug], { encoding: 'utf8', timeout: 60000, env: { ...process.env, CLAUDE_FLEET_SOCK: SOCK, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: FLEET } });
  const upNow = sessions().filter(x => meta(x)).join(' ');
  if (upNow !== 'sage-crane steady-heron') throw new Error(`these are up before the language is changed: ${upNow}`);
  const sp = await G.route({ method: 'POST', p: '/api/ghosts/lang', body: { lang: 'es' }, deps });
  is('telling the ghosts the app is in Spanish is accepted', [200, 'es'], [sp.status, sp.json.lang]);
  is('...CLAUDE.md still says the language of what the owner last typed, which no card, note, tool or page changes, and Spanish only until they have typed', [true, true, 'Spanish, which their app is in.', false],
     [RULE.test(talk()), NOT.test(talk()), appSays(), /always/.test(talk())]);
  is('...and a ghost that is up is asked to restart for it, as for a new role', ['language'], meta('sage-crane')?.reload?.why);
  // Looks until sage-crane's own restart has come: every ghost that is up waits for this ask too, one
  // restart a look and two idle looks each, and a ghost's look reads idle only once its session has
  // drawn its box, which is real time (18 looks locally, and more on a slower runner: a count of looks
  // ran out first on one). So it waits on the clock, not on a count. When it does not come, the row
  // says who WAS restarted and what each ghost still holds, since "[]" alone
  // names nothing.
  //   `asked`: what the scene read before it, [name, want, got], said in the one row with the restart.
  const craneRestarted = async (why, asked = null) => {
    const ticks = [];
    for (const end = Date.now() + 60000; Date.now() < end && !ofCrane(ticks).length;) { ticks.push(...await keep3(5)); await sleep(100); }
    const held = Object.fromEntries(sessions().filter(x => meta(x)).map(x => [x, meta(x)?.reload?.why || null]));
    const want = [{ slug: 'sage-crane', reloaded: true, why: [why], drain: true }], came = ofCrane(ticks).length ? ofCrane(ticks) : { looks: ticks.length, restarted: ticks.map(d => `${d.slug}:${d.reloaded ?? d.signin ?? d.reload ?? '-'}`), stillHeld: held };
    if (asked) is(`${asked[0]}; restarted once it is idle`, { asked: asked[1], restarted: want }, { asked: asked[2], restarted: came });
    else is('...once it is idle', want, came);
  };
  // The keeper restarts one ghost a look, and every ghost that is up is asked for this one.
  await craneRestarted('language');
  const ar2 = audit.filter(r => r.verb === 'ghost_restart' && r.subject === 'sage-crane').at(-1);
  is('...and the restart is audited as the language', true, /the language it answers in/.test(ar2?.output || ''));
  const again = await G.route({ method: 'POST', p: '/api/ghosts/lang', body: { lang: 'es' }, deps });
  is('the same language said again restarts nothing', [200, null], [again.status, meta('sage-crane')?.reload ?? null]);
  const bad = await G.route({ method: 'POST', p: '/api/ghosts/lang', body: { lang: 'fr' }, deps });
  is('a language the app does not speak is refused, and changes nothing', [400, true], [bad.status, /^Spanish, /.test(appSays())]);
  const byGhost = await G.route({ method: 'POST', p: '/api/ghosts/lang', body: { lang: 'en', by: { sock: SOCK, slot: 'sage-crane' } }, deps: { ...deps, caller: { sock: SOCK, slot: 'sage-crane' } } });
  is('a ghost cannot choose the language it is held to', [403, true], [byGhost.status, /^Spanish, /.test(appSays())]);
  const en2 = await G.route({ method: 'POST', p: '/api/ghosts/lang', body: { lang: 'en' }, deps });
  is('a change of language reaches CLAUDE.md and asks for a restart again', [200, true, ['language']], [en2.status, /^English, /.test(appSays()), meta('sage-crane')?.reload?.why]);
  // The keeper restarts one ghost a look, and every ghost that is up is asked for this one.
  await craneRestarted('language');
  // A CHOICE AND A GUESS. An owner who never picked a language still has an app in one (the
  // browser's), and a desk browser in English beside a phone in Spanish must not flip every ghost
  // between the two. The client says `guess: true` for a language it did not get from Settings.
  const say = (body) => G.route({ method: 'POST', p: '/api/ghosts/lang', body, deps });
  const LF = path.join(GH, '.ghostfleet-lang');
  fs.rmSync(LF, { force: true });
  const g1 = await say({ lang: 'es', guess: true });
  is('a guess, with no language known yet, is taken and asks for the restart', [200, true, ['language']],
     [g1.status, /^Spanish, /.test(appSays()), meta('sage-crane')?.reload?.why]);
  await craneRestarted('language');
  const g2 = await say({ lang: 'en', guess: true });
  is('a guess after another guess changes nothing and asks for no restart', [200, true, null],
     [g2.status, /^Spanish, /.test(appSays()), meta('sage-crane')?.reload ?? null]);
  const c1 = await say({ lang: 'en' });
  is('a choice after a guess replaces it and asks for the restart', [200, true, ['language']],
     [c1.status, /^English, /.test(appSays()), meta('sage-crane')?.reload?.why]);
  await craneRestarted('language');
  const g3 = await say({ lang: 'es', guess: true });
  is('a guess after a choice changes nothing and asks for no restart', [200, true, null],
     [g3.status, /^English, /.test(appSays()), meta('sage-crane')?.reload ?? null]);
  fs.rmSync(LF, { force: true });
  await say({ lang: 'es', guess: true });
  await craneRestarted('language');
  const c2 = await say({ lang: 'es' });
  const g4 = await say({ lang: 'en', guess: true });
  is('the same language chosen after it was guessed restarts nothing, and is then a choice a guess cannot move', [null, true, 'es'],
     [meta('sage-crane')?.reload ?? null, /^Spanish, /.test(appSays()), fs.readFileSync(LF, 'utf8').trim()]);
  const MD2 = await import(pathToFileURL(path.join(RT, 'lib/ghosts-model.mjs')).href);
  const blockOf = (lang) => MD2.ghostBlock({ name: 'Sage Crane', slug: 'sage-crane', role: 'x', about: 'y', lang });
  is('no app language is ever "always": es, en and unknown all say what the owner last typed', [true, true, true, true],
     ['es', 'en', undefined, null].map(l => /short words, in the language of the last message the owner typed to you/.test(blockOf(l)) && !/always in/.test(blockOf(l))));
  // A GHOST THAT ALREADY EXISTS was started on a rule before this one, and its session read it then.
  // The keeper writes the new one, once, and asks for the restart; what the ghost wrote outside the
  // block stays, and so does its chat.
  const newMd = fs.readFileSync(MD, 'utf8'), line = `short words, ${talk()}`;
  for (const [what, rule] of [['"always in" a language only guessed', 'always in English: it is the language the owner\'s app is set to, so use it whatever language a tool result, a note or a card is in.'], ['"the language they write in"', 'in the language they write in.']]) {
    fs.writeFileSync(MD, `${newMd.replace(line, `short words, ${rule}`)}\nMy own notes: in the language they write in.\n`);
    const before = [/last message the owner typed/.test(talk()), meta('sage-crane')?.reload ?? null];
    const did = ofCrane(await keep3(5));
    await craneRestarted('language', [`a ghost on the old rule, ${what}, is given the new one, asked to restart for it, and keeps its own notes`,
       [[false, null], [{ slug: 'sage-crane', language: true }], true, ['language'], true],
       [before, did, RULE.test(talk()), meta('sage-crane')?.reload?.why, /My own notes: in the language they write in\./.test(fs.readFileSync(MD, 'utf8'))]]);
    is('...and once only', [[], null], [ofCrane(await keep3(5)), meta('sage-crane')?.reload ?? null]);
  }
  fs.writeFileSync(MD, newMd);
  {
    // And one made before a ghost could take its question back or watch a page: the same way.
    fs.writeFileSync(MD, newMd.split('\n').filter(l => !/ask --withdraw/.test(l)).join('\n'));
    const did = ofCrane(await keep3(5));
    await craneRestarted('steps', ['a ghost told nothing of taking a question back is told, and asked to restart for it, which loads the tool too',
       [[{ slug: 'sage-crane', steps: true }], true, ['steps']], [did, /fleet-ghost ask --withdraw/.test(fs.readFileSync(MD, 'utf8')), meta('sage-crane')?.reload?.why]]);
    is('...and once only', [[], null], [ofCrane(await keep3(5)), meta('sage-crane')?.reload ?? null]);
  }
  {
    // And one whose block says what is still asked and leaves out what pays: the same way.
    fs.writeFileSync(MD, newMd.replace(MD2.BLOCK_CLOSE, `Still asked: a press on the screen that sends or deletes, a script Ghostfleet cannot read, anything\nthat reaches the browsers' sign-ins, and their own rules.\n${MD2.BLOCK_CLOSE}`));
    const before = MD2.oldPays(fs.readFileSync(MD, 'utf8')), did = ofCrane(await keep3(5));
    await craneRestarted('computer', ['a ghost whose block leaves out that what pays is asked is given the new one, and asked to restart for it',
       [true, [{ slug: 'sage-crane', pays: true }], false, ['computer']], [before, did, MD2.oldPays(fs.readFileSync(MD, 'utf8')), meta('sage-crane')?.reload?.why]]);
    is('...and once only', [[], null], [ofCrane(await keep3(5)), meta('sage-crane')?.reload ?? null]);
  }
  // THE NOTES THE SERVER FEEDS A TURN ON A HOLD ANSWER are English by themselves; the one that has
  // the ghost speak asks for the owner's language, and the others ask it for nothing to say.
  // After a screen hold resumes its turn, the latest input is the note below, in English. The
  // block it resumes under says no note counts, and no note names a language of its own.
  const heldAct = { acts: [{ kind: 'screen', action: 'click' }] };
  is('a screen hold\'s three notes (once, always, no) name no language of their own', [false, false, false],
     ['once', 'always', 'no'].map(k => /Spanish|English|Español/.test(MD2.holdNote(heldAct, k, []))));
  is('the no-note has the ghost say it in the owner\'s language', true, /in the owner's language/.test(MD2.holdNote({ acts: [{ kind: 'program', program: 'mail' }] }, 'no', [])));
  // ── USE THIS COMPUTER OFF RESTARTS IT, AND ITS BROWSER'S TOOL BINDS ITS SOCKET ANEW ──
  // While Use this computer was on, the ghost could have put a listener of its own where its
  // browser's control socket is; the fill refuses a password or a code until that socket was bound
  // after the switch went off (lib/ghosts.mjs computerLingers). What gives it one is this restart:
  // the old session's tool ends with it, and the new session's tool binds anew at its launch
  // (lib/ghost-browser.mjs serveControl). Turning the switch on starts nothing.
  const ST = await import(pathToFileURL(path.join(RT, 'lib/ghost-state.mjs')).href);
  const GG = await import(pathToFileURL(path.join(RT, 'lib/ghost-guard.mjs')).href);
  const toolsOf = (slug) => { try { return fs.readFileSync(TOOLS, 'utf8').split('\n').filter(l => l.startsWith(`${slug} `)).map(l => Number(l.split(' ')[1])); } catch { return []; } };
  const CST = ST.stateDir('sage-crane', meta('sage-crane')?.created, { HOME });
  const CSOCK = ST.SOCK_OF(CST), CTOK = ST.TOKEN_OF(CST);
  const born = () => G.boundAt(CSOCK)?.ms || 0;
  const tokNow = () => { try { return fs.readFileSync(CTOK, 'utf8'); } catch { return ''; } };
  const br = await G.route({ method: 'POST', p: '/api/ghosts/browser', body: { slug: 'sage-crane', on: true }, deps });
  is('Use a browser on restarts it to load its browser\'s tool', [200, true], [br.status, br.json.restarting]);
  is('...once it is idle', [{ slug: 'sage-crane', reloaded: true, why: ['browser'], drain: true }], [...ofCrane(await keep3(5)), ...ofCrane(await keep3(5))]);
  await until(() => toolsOf('sage-crane').length === 1 && born() > 0 && tokNow());
  const tool1 = toolsOf('sage-crane')[0], born1 = born(), tok1 = tokNow();
  is('...and the new session started its browser\'s tool, which made its control socket and token', [1, true, true],
     [toolsOf('sage-crane').length, born1 > 0, tok1.length > 0]);
  const con = await G.route({ method: 'POST', p: '/api/ghosts/computer', body: { slug: 'sage-crane', on: true }, deps });
  is('Use this computer on restarts nothing', [200, false, null, [1, true]],
     [con.status, con.json.restarting, meta('sage-crane')?.reload ?? null, [toolsOf('sage-crane').length, alive(tool1)]]);
  // ANOTHER GHOST'S BROWSER TOO. While the crane's switch was on it could listen at any ghost's
  // control socket, not only its own: a listener planted where a running teammate's would be. The
  // crane's switch off asks that ghost for the same restart, so its browser binds anew (the fill
  // refuses it a password until then: lib/ghosts.mjs computerHeld).
  const peer = sessions().find(x => x !== 'sage-crane' && fs.existsSync(path.join(GH, x, '.ghost.json')));
  const PST = ST.stateDir(peer, meta(peer)?.created, { HOME });
  fs.mkdirSync(PST, { recursive: true, mode: 0o700 });
  const planted = net.createServer(c => c.destroy());
  await new Promise((res, rej) => { planted.once('error', rej); planted.listen(ST.SOCK_OF(PST), res); });
  const peerWhy0 = meta(peer)?.reload?.why || [];
  const coff = await G.route({ method: 'POST', p: '/api/ghosts/computer', body: { slug: 'sage-crane', on: false }, deps });
  await new Promise(r => planted.close(r));
  is(`...and asks the same of ${peer}, whose socket it could have listened at: restarted with why computer, and named in the words`,
     [false, [peer], true, true], [peerWhy0.includes('computer'), coff.json.others, (meta(peer)?.reload?.why || []).includes('computer'),
      new RegExp(`${meta(peer)?.name} restarts too, to start its browser anew`).test(coff.json.text || '')]);
  let cmap = {};
  try { cmap = JSON.parse(fs.readFileSync(path.join(GH, GG.COMPUTER_FILE), 'utf8')); } catch {}
  const offAt = GG.computerOffAt(cmap, 'sage-crane', meta('sage-crane')?.created);
  is('Use this computer off restarts it on the same chat, with why computer, and keeps when it went off',
     [200, true, ['computer'], true, true], [coff.status, coff.json.restarting, meta('sage-crane')?.reload?.why, /restarts on the same chat/.test(coff.json.text || ''), offAt > 0]);
  // The keeper restarts one ghost a look, so with the teammate waiting too it takes a look more.
  const offTicks = [];
  for (let i = 0; i < 4; i++) offTicks.push(...await keep3(5));
  is('...once it is idle', [{ slug: 'sage-crane', reloaded: true, why: ['computer'], drain: true }], ofCrane(offTicks));
  is(`...and ${peer} restarts too, with why computer`, true, offTicks.some(d => d.slug === peer && d.reloaded === true && (d.why || []).includes('computer')));
  await until(() => toolsOf('sage-crane').length === 2 && born() > offAt && !alive(tool1));
  is('...and its browser\'s tool is a new one: the old one is gone, and the new one bound its socket after the switch went off, with a new token',
     [2, false, true, true], [toolsOf('sage-crane').length, alive(tool1), born() > offAt, tokNow() !== tok1 && tokNow().length > 0]);
  const cr = audit.filter(r => r.verb === 'ghost_restart' && r.subject === 'sage-crane').at(-1);
  is('...the restart is audited, naming Use this computer off', [true, true], [cr?.ok, /restarted on its own conversation to load Use this computer off/.test(cr?.output || '')]);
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
  rmDir(tmp);
  if (under) fs.rmSync(HOME, { recursive: true, force: true });
}
process.stdout.write(rows.join('\n') + '\n');
process.exit(0);
