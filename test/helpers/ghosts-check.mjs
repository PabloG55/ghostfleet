#!/usr/bin/env node
// Ghosts end to end, on a scratch daemon: the Ghosts screen's routes, fleet-ghost, the automations
// a ghost's schedule becomes, the guards, and the app chosen at sign-in, in a headless browser.
//
// Everything is real except what would start or read a live session: fleet-companion and
// fleet-stop are stubs that write their arguments down, and fleet-grid answers from a file, so a
// ghost's status is whatever this says it is. fleet-project, lib/ghosts.mjs, the automations
// engine, fleet-ghost and the web client are the runtime's own, copied from this checkout.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows.
// GHOSTS_SHOTS=<dir> also keeps screenshots of the chooser and of Ghosts-only at two widths.
// GHOSTS_CHECK_SOURCE=<dir> copies the runtime from there instead of this checkout, which is how
// a deliberately broken copy is watched turning these rows red.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request } from './serve-client.mjs';
import { launch, sleep } from '../../lib/browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-ghosts-')));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const RT = path.join(tmp, 'rt'), HOME = path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts');
const RAN = path.join(tmp, 'ran'), FOUND = path.join(tmp, 'found'), CARDS = path.join(tmp, 'cards.json'), SENT = path.join(tmp, 'sent');
const CFG = path.join(HOME, '.config/ghostfleet');
const FLEET = path.join(HOME, '.claude/fleet');
// Written out here, not imported: a row that took the words from the module it tests would pass
// on any words at all.
const HEARTBEAT_PROMPT = 'Read HEARTBEAT.md. If nothing in it needs doing, answer exactly HEARTBEAT_OK and stop.';
const env = { ...process.env, HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', SHELL: '/bin/sh', ENV: '',
  GHOSTFLEET_SERVE_CONFIG: path.join(tmp, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(tmp, 'audit.jsonl') };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete env[k];
Object.assign(env, { CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work' });
let server, browser;

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    let v; try { v = await fn(); } catch { v = false; }
    if (v || Date.now() > end) return v;
    await sleep(100);
  }
}
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const meta = (slug) => json(path.join(GH, slug, '.ghost.json'));
const automation = (id) => (json(path.join(CFG, 'automations/automations.json'))?.automations || []).find(a => a.id === id) || null;
// What an automation does, without what every save stamps on it (id, times, who saved it). The
// engine stores every trigger with every field (lib/automations.mjs), so only the ones its mode
// reads are compared: an `at` beside an every-N-minutes trigger is a default, not a schedule.
const USED = { every: ['minutes'], days: ['at', 'days'], once: ['date', 'at'] };
const trig = (t) => (t ? Object.fromEntries(['type', 'mode', ...(USED[t.mode] || Object.keys(t))].map(k => [k, t[k]])) : t);
const does = (a) => (a ? { enabled: a.enabled !== false, trigger: trig(a.trigger),
  steps: (a.steps || []).map(s => ({ action: s.action, project: s.project, session: s.session, prompt: s.prompt })) } : null);
// fleet-ghost, as a shell or a ghost runs it: `as` is the fleet session it runs in, if any.
function ghostCli(args, as = null) {
  const e = { ...env, ...(as ? { CLAUDE_FLEET_SOCK: 'cf-ghosts', CLAUDE_FLEET_SLOT: as } : {}) };
  const r = spawnSync(process.execPath, [path.join(RT, 'bin/fleet-ghost.mjs'), ...args], { env: e, encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
// The fleet_ghost MCP tool, as a session's MCP server runs it: the runtime's own
// mcp/fleet-dispatch.mjs, in this process, with this machine's environment for the call.
let dispatch = null;
async function ghostTool(args, as = null) {
  const keep = { ...process.env };
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, env, as ? { CLAUDE_FLEET_SOCK: 'cf-ghosts', CLAUDE_FLEET_SLOT: as } : {});
  try {
    dispatch ||= await import(pathToFileURL(path.join(RT, 'mcp/fleet-dispatch.mjs')).href);
    const r = dispatch.callTool('fleet_ghost', args);
    return String(r?.text ?? r);
  } finally {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, keep);
  }
}

try {
  // ── the scratch machine ──────────────────────────────────────────────────────────────────
  fs.mkdirSync(CFG, { recursive: true }); fs.mkdirSync(FLEET, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'acme-api'));
  fs.writeFileSync(path.join(CFG, 'projects'), `acme-api\t${tmp}/acme-api\twork\n`);
  fs.writeFileSync(path.join(CFG, 'local-trust'), 'on\n');
  fs.writeFileSync(path.join(CFG, 'automations.enabled'), 'on\n');
  const src = process.env.GHOSTS_CHECK_SOURCE || root;
  for (const d of ['bin', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(src, d), path.join(RT, d), { recursive: true });
  fs.copyFileSync(path.join(src, 'install.sh'), path.join(RT, 'install.sh'));
  for (const cmd of ['fleet-companion', 'fleet-stop']) {
    // spare-gull's session fails to start, as one stopped on the trust dialog does.
    // fleet-companion also writes down where `fleet-ghost` resolves on the PATH it was given:
    // the tmux server it starts hands that PATH to the ghost's session.
    fs.writeFileSync(path.join(RT, 'bin', cmd), `#!/bin/sh\nprintf '%s %s\\n' '${cmd}' "$*" >> '${RAN}'\n${cmd === 'fleet-companion' ? `command -v fleet-ghost >> '${FOUND}'\n` : ''}case "$*" in *'--as spare-gull '*) echo "${cmd}: FAILED — 'spare-gull' stopped on the folder-trust dialog" >&2; exit 1 ;; esac\necho 'ok'\n`, { mode: 0o755 });
  }
  // A send that arrives: what a heartbeat and a routine do, recorded on a log of its own.
  fs.writeFileSync(path.join(RT, 'bin', 'fleet-send'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${SENT}'\necho 'fleet-send: delivered'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(RT, 'bin/fleet-grid.mjs'), `// '--json'
import fs from 'node:fs';
let cards = [];
if (process.argv[2] === 'cf-ghosts') { try { cards = JSON.parse(fs.readFileSync(${JSON.stringify(CARDS)}, 'utf8')); } catch {} }
console.log(JSON.stringify({ project: process.argv[2], cards, free_worktrees: [], sessions: [],
  counts: { need_you: 0, working: 0, ready: 0, parked: 0, lost: 0, total: cards.length } }));
`);
  fs.writeFileSync(CARDS, JSON.stringify([
    { name: 'steady-heron', status: 'working', age: 5, msg: '' },
    { name: 'amber-otter', status: 'ready', age: 540, msg: '' },
    { name: 'quiet-tern', status: 'ready', asleep: true, age: 7200, msg: '' },
  ]));

  const free = net.createServer();
  await new Promise(r => free.listen(0, '127.0.0.1', r));
  const port = free.address().port;
  await new Promise(r => free.close(r));
  const base = `http://127.0.0.1:${port}`, origin = `http://localhost:${port}`;
  execFileSync(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs'), 'init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', origin], { env, stdio: 'pipe' });
  const c = JSON.parse(fs.readFileSync(env.GHOSTFLEET_SERVE_CONFIG));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
  const log = fs.openSync(path.join(tmp, 'server.log'), 'w');
  server = spawn(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  if (!await until(() => request(base, 'GET', '/healthz').then(r => r.status === 200, () => false), 15000)) throw new Error('scratch server never answered');
  const H = { host: `localhost:${port}`, origin };
  const api = (method, route, body) => request(base, method, route, { headers: H, body });

  // ── nothing chosen yet ───────────────────────────────────────────────────────────────────
  const m0 = (await api('GET', '/api/ui-mode')).json || {};
  is('ui-mode: before any choice the server asks', [null, true], [m0.mode ?? null, m0.ask]);

  // ── made through the route, with everything at once ──────────────────────────────────────
  // The screen makes a ghost through its introduction (setup, below); /api/ghosts/new is what a
  // client that already knows every answer sends, and is the path fleet-ghost new takes too.
  const made = await api('POST', '/api/ghosts/new', { ghost: { name: 'Steady Heron', color: 'teal', principal: true, heartbeat: 60,
    role: 'Runs my day and makes or changes ghosts when I ask.',
    routines: [{ mode: 'days', days: [1, 2, 3, 4, 5], at: '08:30', prompt: 'Tell me what needs me today.' }] } });
  is('route new: answered 200 and started', [200, true], [made.status, made.json?.started]);
  const sh = path.join(GH, 'steady-heron');
  const md = read(path.join(sh, 'CLAUDE.md')) || '';
  is('route new: the folder holds CLAUDE.md, HEARTBEAT.md and .ghost.json',
     [true, true, true], [!!md, fs.existsSync(path.join(sh, 'HEARTBEAT.md')), !!meta('steady-heron')]);
  is('route new: CLAUDE.md carries the role, the team paragraph and the principal\'s',
     [true, true, true], [md.includes('Runs my day and makes or changes ghosts when I ask.'), md.includes('`fleet-ghost new --name'),
                          md.includes('You are the one the owner talks to')]);
  // ── trusted before it starts (lib/ghosts.mjs trustHome) ──────────────────────────────────
  // A ghost's folder is in no repository, so claude would open it on the trust dialog with
  // "No, exit" selected. The record goes on the ghosts HOME, which every ghost folder inherits,
  // in the .claude.json of the profile the sessions run under (here `work`, ~/.claude).
  const cj = path.join(HOME, '.claude/.claude.json');
  is('route new: the ghosts home is recorded as trusted in the profile\'s .claude.json, mode 600',
     [true, '600'], [json(cj)?.projects?.[GH]?.hasTrustDialogAccepted === true, (() => { try { return (fs.statSync(cj).mode & 0o777).toString(8); } catch { return null; } })()]);
  {
    const G = await import(pathToFileURL(path.join(RT, 'lib/ghosts.mjs')).href);
    const keepHome = process.env.CLAUDE_FLEET_GHOSTS_HOME;
    process.env.CLAUDE_FLEET_GHOSTS_HOME = GH;
    try {
      const pc = path.join(tmp, 'profile-cfg'); fs.mkdirSync(pc);
      const f = path.join(pc, '.claude.json');
      fs.writeFileSync(f, JSON.stringify({ numStartups: 7, projects: { [GH]: { allowedTools: ['Bash'] }, '/srv/acme-web': { hasTrustDialogAccepted: false } } }));
      fs.chmodSync(f, 0o600);
      const r1 = G.trustHome(pc), j1 = json(f) || {};
      is('trust: recorded beside everything the file already held, its mode kept',
         ['recorded', 7, ['Bash'], true, false, '600'],
         [r1, j1.numStartups, j1.projects?.[GH]?.allowedTools, j1.projects?.[GH]?.hasTrustDialogAccepted,
          j1.projects?.['/srv/acme-web']?.hasTrustDialogAccepted, (fs.statSync(f).mode & 0o777).toString(8)]);
      is('trust: a second start writes nothing', 'already', G.trustHome(pc));
      // claude saves this file under proper-lockfile, whose lock is the directory <file>.lock
      fs.writeFileSync(f, '{"projects":{}}');
      fs.mkdirSync(`${f}.lock`);
      is('trust: claude holding its lock is waited for, never written through', ['locked', '{"projects":{}}'], [G.trustHome(pc), read(f)]);
      const old = new Date(Date.now() - 60000); fs.utimesSync(`${f}.lock`, old, old);
      is('trust: a lock its holder left behind is taken over, and released', ['recorded', true, false],
         [G.trustHome(pc), json(f)?.projects?.[GH]?.hasTrustDialogAccepted === true, fs.existsSync(`${f}.lock`)]);
      fs.writeFileSync(f, '{ not json');
      is('trust: a file that is not JSON is left alone', ['unreadable', '{ not json'], [G.trustHome(pc), read(f)]);
    } finally {
      if (keepHome === undefined) delete process.env.CLAUDE_FLEET_GHOSTS_HOME; else process.env.CLAUDE_FLEET_GHOSTS_HOME = keepHome;
    }
  }
  // TEST ONLY (lib/ghosts-model.mjs): the knob a proof uses to watch a heartbeat fire.
  const hbMin = (v) => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { HEARTBEAT_MIN } from ${JSON.stringify(pathToFileURL(path.join(RT, 'lib/ghosts-model.mjs')).href)}; console.log(HEARTBEAT_MIN)`],
    { env: { ...env, ...(v == null ? {} : { CLAUDE_FLEET_GHOSTS_TEST_HEARTBEAT_MIN: v }) }, encoding: 'utf8' }).stdout.trim();
  is('heartbeat floor: 30, lowered only by the test-only knob, never below the automations\' own 15',
     ['30', '15', '30', '30'], [hbMin(null), hbMin('15'), hbMin('14'), hbMin('45')]);
  const m1 = meta('steady-heron') || {};
  is('route new: the metadata says who it is', ['Steady Heron', 'teal', true, 60, 1],
     [m1.name, m1.color, m1.principal, m1.heartbeat, (m1.routines || []).length]);
  is('route new: its session is started by fleet-companion --as, in its own folder',
     true, (read(RAN) || '').split('\n').includes(`fleet-companion -s cf-ghosts --as steady-heron ${sh}`));
  is('route new: the ghosts folder is registered as one project',
     true, (read(path.join(CFG, 'projects')) || '').split('\n').includes(`ghosts\t${GH}\twork`));
  is('route new: the principal is marked to stay up', true, fs.existsSync(path.join(FLEET, 'cf-ghosts.steady-heron.stays-up')));
  is('route new: a heartbeat of 60 is an every-60-minutes send of the heartbeat words to it',
     { enabled: true, trigger: { type: 'schedule', mode: 'every', minutes: 60 }, steps: [{ action: 'send', project: 'ghosts', session: 'steady-heron', prompt: HEARTBEAT_PROMPT }] },
     does(automation(m1.heartbeatId)));
  is('route new: a routine is a schedule trigger and a send step',
     { enabled: true, trigger: { type: 'schedule', mode: 'days', at: '08:30', days: [1, 2, 3, 4, 5] }, steps: [{ action: 'send', project: 'ghosts', session: 'steady-heron', prompt: 'Tell me what needs me today.' }] },
     does(automation((m1.routines || [])[0])));
  const hb20 = await api('POST', '/api/ghosts/heartbeat', { slug: 'steady-heron', minutes: 20 });
  const hb30 = await api('POST', '/api/ghosts/heartbeat', { slug: 'steady-heron', minutes: 30 });
  is('heartbeat: 20 minutes is refused, 30 is the least, and the same automation is changed',
     [400, 200, 30, m1.heartbeatId], [hb20.status, hb30.status, automation(m1.heartbeatId)?.trigger?.minutes, meta('steady-heron')?.heartbeatId]);

  // ── made by the command, and by the MCP tool ─────────────────────────────────────────────
  const amber = ghostCli(['new', '--name', 'Amber Otter', '--role', 'Writes the weekly summary from my notes.', '--color', 'yellow']);
  is('fleet-ghost new: exits 0', 0, amber.code);
  const tern = await ghostTool({ action: 'new', name: 'Quiet Tern', role: 'Reads the support inbox each morning.', color: 'red' });
  is('the fleet_ghost tool makes one through the same path', ['Quiet Tern', 'red', true],
     [meta('quiet-tern')?.name, meta('quiet-tern')?.color, (read(RAN) || '').split('\n').includes(`fleet-companion -s cf-ghosts --as quiet-tern ${path.join(GH, 'quiet-tern')}`)]);
  if (!meta('quiet-tern')) is('the fleet_ghost tool said', '', tern);
  is('fleet-ghost new: its session started the same way', true,
     (read(RAN) || '').split('\n').includes(`fleet-companion -s cf-ghosts --as amber-otter ${path.join(GH, 'amber-otter')}`));
  is('fleet-ghost new: a heartbeat is off unless asked for', [0, null], [meta('amber-otter')?.heartbeat, meta('amber-otter')?.heartbeatId ?? null]);
  const v1 = (await api('GET', '/api/ghosts')).json || {};
  const rowOf = (slug) => (v1.ghosts || []).find(g => g.slug === slug) || {};
  is('the screen\'s list: a ghost the command made has the same fields as one the route made',
     Object.keys(rowOf('steady-heron')).sort(), Object.keys(rowOf('amber-otter')).sort());
  is('the screen\'s list: ...with what the command said', ['Amber Otter', 'yellow', 'Writes the weekly summary from my notes.', false, 'ready'],
     [rowOf('amber-otter').name, rowOf('amber-otter').color, rowOf('amber-otter').role, rowOf('amber-otter').principal, rowOf('amber-otter').status]);
  const listed = ghostCli(['list', '--json']);
  let cliList = null; try { cliList = JSON.parse(listed.out); } catch {}
  is('fleet-ghost list --json is the screen\'s own list', (v1.ghosts || []).map(g => g.slug), (cliList?.ghosts || cliList || []).map?.(g => g.slug) ?? null);

  // ── a routine: the edit screen's request and the command's are one automation ───────────────────
  const viaForm = await api('POST', '/api/ghosts/routine-add', { slug: 'amber-otter', routine: { mode: 'days', days: [1, 3, 5], at: '16:00', prompt: 'Write this week\'s summary.' } });
  const viaCli = ghostCli(['routine', 'add', 'amber-otter', '--days', 'mon,wed,fri', '--at', '16:00', '--prompt', 'Write this week\'s summary.']);
  await ghostTool({ action: 'routine_add', ghost: 'amber-otter', days: ['mon', 'wed', 'fri'], at: '16:00', prompt: 'Write this week\'s summary.' });
  const ids = meta('amber-otter')?.routines || [];
  is('routine: the edit screen\'s request, fleet-ghost routine add and the fleet_ghost tool each saved one', [200, 0, 3], [viaForm.status, viaCli.code, ids.length]);
  is('routine: ...and the command saved the automation the screen\'s did', does(automation(ids[0])), does(automation(ids[1])));
  is('routine: ...and so did the tool', does(automation(ids[0])), does(automation(ids[2])));
  is('routine: ...which is a days schedule and a send to the ghost',
     { enabled: true, trigger: { type: 'schedule', mode: 'days', at: '16:00', days: [1, 3, 5] }, steps: [{ action: 'send', project: 'ghosts', session: 'amber-otter', prompt: 'Write this week\'s summary.' }] },
     does(automation(ids[0])));

  // ── a heartbeat that arrives is silent in the inbox; a routine is not ────────────────────
  // The serve files a `mobile` row for every send it runs (fleet-serve.mjs inboxRow). Measured in
  // a live run, a ghost's heartbeat left one every half hour although its turn was silent.
  const INBOX = path.join(FLEET, 'cf-ghosts.inbox');
  const beat = await api('POST', '/api/automations/run', { id: m1.heartbeatId });
  const job = await api('POST', '/api/automations/run', { id: ids[0] });
  await until(() => (read(SENT) || '').split('\n').filter(Boolean).length >= 2);
  const sent = (read(SENT) || '').split('\n').filter(Boolean);
  const inboxRows = (read(INBOX) || '').split('\n').filter(Boolean);
  const audited = (read(path.join(tmp, 'audit.jsonl')) || '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
  is('a heartbeat run: delivered, with no row in the inbox, and kept in the audit log', [200, true, false, true],
     [beat.status, sent.some(l => l.includes('steady-heron') && l.includes('HEARTBEAT_OK')),
      inboxRows.some(r => r.includes('steady-heron') && r.includes('HEARTBEAT')),
      audited.some(a => a.verb === 'fleet_send' && a.args?.session === 'steady-heron' && a.args?.prompt === HEARTBEAT_PROMPT)]);
  is('...while a routine\'s send still files its row', [200, true, true],
     [job.status, sent.some(l => l.includes('amber-otter')), inboxRows.some(r => r.split('\t')[1] === 'amber-otter' && r.includes('summary'))]);

  // ── a schedule asked for in chat: the ghost makes it itself ──────────────────────────────
  // Nothing about schedules is asked when a ghost is made. Its CLAUDE.md tells it to run these
  // when the owner asks (lib/ghosts-model.mjs ghostBlock), its session runs without permission
  // prompts (bin/claude-here), and the command is the runtime's own, first on its PATH.
  is('a ghost\'s session is started with this runtime\'s fleet-ghost first on its PATH', [path.join(RT, 'bin/fleet-ghost')],
     [...new Set((read(FOUND) || '').split('\n').filter(Boolean))]);
  is('...and its CLAUDE.md tells it to set up its own routines and heartbeat with it', [true, true],
     [(read(path.join(GH, 'amber-otter', 'CLAUDE.md')) || '').includes('fleet-ghost routine add amber-otter --days'),
      (read(path.join(GH, 'amber-otter', 'CLAUDE.md')) || '').includes('fleet-ghost heartbeat amber-otter ')]);
  const own = ghostCli(['routine', 'add', 'amber-otter', '--days', 'mon,tue,wed,thu,fri', '--at', '08:00', '--prompt', 'Check the support inbox.'], 'amber-otter');
  const ownBeat = ghostCli(['heartbeat', 'amber-otter', '120'], 'amber-otter');
  const ownIds = meta('amber-otter')?.routines || [];
  is('...which it may: a ghost sets a routine and a heartbeat on itself',
     [0, 0, { enabled: true, trigger: { type: 'schedule', mode: 'days', at: '08:00', days: [1, 2, 3, 4, 5] }, steps: [{ action: 'send', project: 'ghosts', session: 'amber-otter', prompt: 'Check the support inbox.' }] }, 120],
     [own.code, ownBeat.code, does(automation(ownIds[ownIds.length - 1])), meta('amber-otter')?.heartbeat]);
  ghostCli(['heartbeat', 'amber-otter', 'off']);

  // ── what a ghost may not do, and what the owner may ──────────────────────────────────────
  // Made is not started: the exit status says which, so a ghost that ran it can tell.
  const spare = ghostCli(['new', '--name', 'Spare Gull', '--role', 'Nothing yet.']);
  is('fleet-ghost new: a fourth, made but not started, exits 1 saying so', [1, true, true],
     [spare.code, /was made, but its session did not start: .*folder-trust dialog/.test(spare.out), !!meta('spare-gull')]);
  const self = ghostCli(['remove', 'amber-otter'], 'amber-otter');
  is('a ghost cannot remove itself', [true, true, true], [self.code !== 0, /cannot remove itself/.test(self.err), fs.existsSync(path.join(GH, 'amber-otter'))]);
  const selfTool = await ghostTool({ action: 'remove', ghost: 'amber-otter' }, 'amber-otter');
  is('...nor through the fleet_ghost tool', [true, true], [/cannot remove itself/.test(selfTool), fs.existsSync(path.join(GH, 'amber-otter'))]);
  const boss = ghostCli(['remove', 'steady-heron'], 'amber-otter');
  is('a ghost cannot remove the principal', [true, true, true], [boss.code !== 0, /is the principal/.test(boss.err), fs.existsSync(sh)]);
  const other = ghostCli(['remove', 'spare-gull'], 'amber-otter');
  is('...but it can remove another ghost: the folder is kept aside and the session stopped',
     [0, false, true, true], [other.code, fs.existsSync(path.join(GH, 'spare-gull')),
       (fs.readdirSync(path.join(GH, '.removed')) || []).some(n => n.startsWith('spare-gull-')),
       (read(RAN) || '').split('\n').includes('fleet-stop -s cf-ghosts spare-gull')]);

  // ── the app chosen at sign-in, in a browser ──────────────────────────────────────────────
  // Its own try: a machine with no Chrome skips these rows and still runs the cap's.
  try {
  browser = await launch({ width: 1280, height: 800, scale: 1, mobile: false });
  await browser.call('Network.enable');
  await browser.call('Network.setBypassServiceWorker', { bypass: true });
  const shot = async (name) => {
    if (!process.env.GHOSTS_SHOTS) return;
    fs.mkdirSync(process.env.GHOSTS_SHOTS, { recursive: true });
    await sleep(500);
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(process.env.GHOSTS_SHOTS, name + '.png'), Buffer.from(data, 'base64'));
  };
  const page = () => browser.evaluate(() => ({
    chooser: document.querySelectorAll('.mode-opt').length, app: !!document.querySelector('.app'),
    only: !!document.querySelector('.app.ghosts-only'), hash: location.hash,
    nav: [...document.querySelectorAll('.side .nav')].map(n => n.textContent.replace(/\s+/g, ' ').trim()),
    gear: !!document.querySelector('.side-foot a[href="#/settings"]'),
    roster: !!document.querySelector('.page.ghosts .ghost-roster'),
  }));
  const reload = async () => { await browser.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} location.reload(); }); await sleep(300); };
  await browser.call('Page.navigate', { url: `${origin}/#/p/acme-api` });
  await until(() => browser.evaluate(() => document.querySelectorAll('.mode-opt').length === 2 || !!document.querySelector('.app')));
  const first = await page();
  is('first sign-in: the chooser, and not the app', [2, false], [first.chooser, first.app]);
  await shot('chooser-desk');
  await browser.viewport(393, 852); await shot('chooser-phone'); await browser.viewport(1280, 800);
  await browser.evaluate(() => document.querySelectorAll('.mode-opt')[1].click());
  await until(() => browser.evaluate(() => !!document.querySelector('.app.ghosts-only')));
  const m2 = (await api('GET', '/api/ui-mode')).json || {};
  is('choosing Ghosts is kept by the server', ['ghosts', 'ghosts', false], [(read(path.join(CFG, 'ui-mode')) || '').trim(), m2.mode, m2.ask]);
  await until(() => browser.evaluate(() => document.querySelectorAll('a.ghost-row').length >= 3));
  const after = await page();
  is('Ghosts-only: the sidebar is Ghosts and Settings, nothing else', [['Ghosts'], true], [after.nav, after.gear]);
  is('Ghosts-only: the fleet link it was opened on lands on Ghosts', ['#/ghosts', true], [after.hash, after.roster]);
  const roster = await browser.evaluate(() => [...document.querySelectorAll('a.ghost-row')].map(a => [
    a.querySelector('.ghost-name')?.textContent.trim(), a.style.getPropertyValue('--hull').trim(),
    a.querySelector('.ghost-st')?.textContent.trim(), (a.querySelector('.fship')?.className.match(/\bh-(\w+)/) || [])[1] || 'no ship']).sort());
  is('the roster lists each ghost with its colour, its ship and its status', [
    ['Amber Otter', 'var(--gf-yellow)', 'Ready', 'yellow'],
    ['Quiet Tern', 'var(--gf-red)', 'Asleep', 'red'],
    ['Steady Heron', 'var(--gf-teal)', 'Working', 'teal']], roster);
  await browser.evaluate(() => { const a = [...document.querySelectorAll('a.ghost-row')].find(x => x.textContent.includes('Steady Heron')); a && a.click(); });
  await until(() => browser.evaluate(() => !!document.querySelector('.ghost-chat')));
  await shot('ghosts-only-desk');
  // A desk has no sidebar in Ghosts-only: it would hold one link, to the page already open, and the
  // gear. The gear is in the Ghosts header, and Settings leads back.
  const desk = await browser.evaluate(() => {
    const side = document.querySelector('.app.ghosts-only > .side');
    return [side ? getComputedStyle(side).display : 'no sidebar', Math.round(document.querySelector('.main').getBoundingClientRect().left),
            !!document.querySelector('.ghost-roster-head a.ghosts-gear[href="#/settings"]')];
  });
  is('Ghosts-only on a desk: no sidebar, the page from the left edge, a gear in the Ghosts header', ['none', 0, true], desk);
  await browser.evaluate(() => document.querySelector('.ghost-roster-head a.ghosts-gear')?.click());
  await until(() => browser.evaluate(() => location.hash === '#/settings' && !!document.querySelector('.back-link')));
  const toSettings = await browser.evaluate(() => [location.hash, (document.querySelector('.back-link')?.textContent || '').replace(/\s+/g, ' ').trim()]);
  await browser.evaluate(() => document.querySelector('.back-link')?.click());
  await until(() => browser.evaluate(() => location.hash.startsWith('#/ghosts')));
  is('...the gear opens Settings, which leads back to Ghosts', ['#/settings', '← Ghosts', true],
     [...toSettings, await browser.evaluate(() => location.hash.startsWith('#/ghosts'))]);
  // The composer's placeholder on a phone: "Write to Steady Heron…" was cut at 393, beside three
  // buttons. A PHONE, not a narrow desk: under a coarse pointer every field is at least 16px (ui.css,
  // the iOS zoom rule), and at a mouse's 14px the same words fit, so a row run with a mouse passed
  // over the cut it was written for. Touch is emulated and the row asserts the media query matched.
  // Measured here by the DOM, not by the canvas the code measures with, so a wrong measurement in
  // the code cannot pass its own check.
  const hintFits = () => browser.evaluate(() => {
    const ta = document.querySelector('.ghost-chat .composer textarea');
    const coarse = matchMedia('(pointer: coarse)').matches;
    if (!ta) return { text: '', need: 1, room: 0, coarse };
    // Each longhand, never `font`: with font-feature-settings set (ui.css) the computed shorthand
    // is "", and a span given "" measures in the page's font. That is how this row passed over the
    // cut it exists for: 158px of need, measured in the wrong font, against 169 of room.
    const cs = getComputedStyle(ta), sp = document.createElement('span');
    sp.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontFeatureSettings', 'fontVariationSettings', 'letterSpacing', 'wordSpacing']) sp.style[k] = cs[k];
    sp.textContent = ta.placeholder; document.body.appendChild(sp);
    const need = sp.getBoundingClientRect().width; sp.remove();
    return { text: ta.placeholder, need, room: ta.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), coarse };
  });
  await browser.call('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true });
  await browser.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await browser.evaluate(() => { location.hash = '#/ghosts/steady-heron'; });
  await until(() => browser.evaluate(() => !!document.querySelector('.ghost-chat .composer textarea')));
  await sleep(400);
  const narrow = await hintFits();
  is("a ghost's composer on a 393 phone: its placeholder fits the box on one line", [true, true, true],
     [narrow.coarse, narrow.text.length > 0, narrow.need <= narrow.room]);
  await browser.call('Emulation.setTouchEmulationEnabled', { enabled: false });
  await browser.viewport(1280, 800);
  await sleep(400);
  const roomy = await hintFits();
  is('...and on a desk, with room, it still names the ghost', [true, true], [/Steady Heron/.test(roomy.text), roomy.need <= roomy.room]);
  await browser.viewport(393, 852); await browser.evaluate(() => { location.hash = '#/ghosts'; }); await shot('ghosts-only-phone'); await browser.viewport(1280, 800);
  await browser.evaluate(() => { location.hash = '#/map'; });
  await until(() => browser.evaluate(() => location.hash === '#/ghosts'));
  is('Ghosts-only: a fleet route typed later lands on Ghosts too', '#/ghosts', await browser.evaluate(() => location.hash));
  await reload();
  await until(() => browser.evaluate(() => !!document.querySelector('.app') || document.querySelectorAll('.mode-opt').length > 0));
  await sleep(300);
  const again = await page();
  is('a later sign-in (browser storage cleared): no chooser, still Ghosts-only', [0, true], [again.chooser, again.only]);
  // The server's file is the whole answer: changed there, the next load follows it.
  fs.writeFileSync(path.join(CFG, 'ui-mode'), 'ghostfleet\n');
  await reload();
  await until(() => browser.evaluate(() => !!document.querySelector('.app') && !document.querySelector('.app.ghosts-only')));
  await until(() => browser.evaluate(() => [...document.querySelectorAll('.side .nav')].some(n => n.textContent.includes('acme-api'))));
  const full = await page();
  is('the choice is read from the server: changed there, the reload follows it', [0, false], [full.chooser, full.only]);
  await browser.evaluate(() => { location.hash = '#/p/acme-api'; });
  await sleep(600);
  const proj = await browser.evaluate(() => location.hash);
  await browser.evaluate(() => { location.hash = '#/ghosts'; });
  await until(() => browser.evaluate(() => document.querySelectorAll('a.ghost-row').length >= 3));
  const both = await page();
  is('Ghostfleet: a project, and Ghosts as one more page in the sidebar',
     ['#/p/acme-api', true, true, true], [proj, full.nav.some(n => n.includes('acme-api')), both.nav.includes('Ghosts'), both.roster]);
  await browser.evaluate(() => { location.hash = '#/settings'; });
  await until(() => browser.evaluate(() => [...document.querySelectorAll('[role=radio]')].some(b => b.textContent.trim() === 'Ghosts')));
  await browser.evaluate(() => [...document.querySelectorAll('[role=radio]')].find(b => b.textContent.trim() === 'Ghosts').click());
  await until(() => browser.evaluate(() => !!document.querySelector('.app.ghosts-only')));
  is('Settings changes it, on the server', ['ghosts', true], [(read(path.join(CFG, 'ui-mode')) || '').trim(), (await page()).only]);

  // ── a new ghost is a chat, not a form ─────────────────────────────────────────────────────
  // New ghost makes "Ghost" at once and opens its chat on the ghost's own first question. Its
  // answers are taps in its messages; the session starts with the last one, and only then.
  const ranAs = (slug) => (read(RAN) || '').split('\n').filter(l => l.startsWith(`fleet-companion -s cf-ghosts --as ${slug} `)).length;
  const introAt = () => browser.evaluate(() => ({
    hash: location.hash, asks: [...document.querySelectorAll('.ghost-intro .msg.ai .bubble')].map(b => b.firstChild?.textContent.trim() || ''),
    form: !!document.querySelector('.ghost-form'), empty: !!document.querySelector('.ghost-empty'),
    tops: [...document.querySelectorAll('.ghost-intro .chat > .msg')].map(n => Math.round(n.getBoundingClientRect().top)),
    open: [...document.querySelectorAll('.ghost-intro .ghost-choice')].filter(b => b.getAttribute('aria-disabled') !== 'true').map(b => b.getAttribute('aria-label') || b.textContent.trim()),
    hull: document.querySelector('.ghost-chat')?.style.getPropertyValue('--hull').trim(),
    ship: (document.querySelector('.ghost-chat .fship')?.className.match(/\bh-(\w+)/) || [])[1] || 'no ship',
    tag: !!document.querySelector('.ghost-chat h2 .ghost-tag'),
    head: document.querySelector('.ghost-chat .ghost-head-line .ghost-st')?.textContent.trim(),
    row: [...document.querySelectorAll('a.ghost-row')].find(a => a.getAttribute('href')?.endsWith('/ghost'))?.querySelector('.ghost-st')?.textContent.trim() ?? null,
  }));
  const tapChoice = (label) => browser.evaluate((l) => {
    const b = [...document.querySelectorAll('.ghost-intro .ghost-choice')].find(x => x.getAttribute('aria-disabled') !== 'true' && (x.getAttribute('aria-label') || x.textContent.trim()) === l);
    b?.click(); return !!b;
  }, label);
  const asked = (n) => until(() => browser.evaluate((k) => document.querySelectorAll('.ghost-intro .msg.ai').length === k, n));
  await browser.evaluate(() => { location.hash = '#/ghosts'; });
  await until(() => browser.evaluate(() => document.querySelectorAll('a.ghost-row').length >= 3));
  await browser.evaluate(() => [...document.querySelectorAll('.ghost-roster-head .btn')].find(b => /New ghost/.test(b.textContent))?.click());
  await until(() => browser.evaluate(() => location.hash === '#/ghosts/ghost' && !!document.querySelector('.ghost-intro .ghost-choice')));
  const n0 = await introAt();
  is('New ghost: no form, "Ghost" made and its chat open on its first question, nothing started',
     ['#/ghosts/ghost', ["Hi, I'm Ghost. Want to call me something else?"], false, ['Keep Ghost'], 'Ghost', false, 'name', 0],
     [n0.hash, n0.asks, n0.form, n0.open, meta('ghost')?.name, meta('ghost')?.principal, meta('ghost')?.setup?.step, ranAs('ghost')]);
  await tapChoice('Keep Ghost');
  await asked(2);
  const n1 = await introAt();
  is('stepper: one tap answers the name; the next question lands below and nothing above it moves',
     [n0.tops, 'Pick my color.', 'color'], [n1.tops.slice(0, n0.tops.length), n1.asks[1], meta('ghost')?.setup?.step]);
  // Held at the browser: the ship turns on the tap, not on the server's answer.
  const was = meta('ghost')?.color, pick = was === 'red' ? 'white' : 'red', Pick = pick[0].toUpperCase() + pick.slice(1);
  await browser.call('Fetch.enable', { patterns: [{ urlPattern: '*/api/ghosts/setup*', requestStage: 'Request' }] });
  let held = null;
  const off = browser.onEvent((m, prm) => { if (m === 'Fetch.requestPaused') held = prm.requestId; });
  await tapChoice(Pick);
  await until(() => held, 4000);
  const n2 = await introAt();
  if (held) await browser.call('Fetch.continueRequest', { requestId: held });
  off(); await browser.call('Fetch.disable');
  is('stepper: a colour tap turns the header ship before the server has answered',
     [true, `var(--gf-${pick})`, pick, 2], [!!held, n2.hull, n2.ship, n2.asks.length]);
  await asked(3);
  is('...and is kept', [pick, 'role'], [meta('ghost')?.color, meta('ghost')?.setup?.step]);
  // Resumable: the steps are the ghost's, on the server, not this page's.
  await reload();
  await until(() => browser.evaluate(() => document.querySelectorAll('.ghost-intro .msg.ai').length === 3));
  const n3 = await introAt();
  is('stepper: reopened, it is where it was left: the two answers kept, the third question open',
     ['#/ghosts/ghost', 3, ['Skip'], `var(--gf-${pick})`, 0], [n3.hash, n3.asks.length, n3.open, n3.hull, ranAs('ghost')]);
  // Typed, through the composer, as a person answers a chat.
  await browser.evaluate(() => {
    const ta = document.querySelector('.ghost-intro textarea');
    ta.value = 'Reads the support inbox each morning.'; ta.dispatchEvent(new Event('input', { bubbles: true }));
    setTimeout(() => ta.closest('form').requestSubmit(), 50);
  });
  await asked(4);
  await until(() => ranAs('ghost') > 0);
  const n4 = await introAt();
  is('stepper: the last answer ends it with the closing line, and starts its session, once',
     [true, 'Reads the support inbox each morning.', 'done', 1],
     [/^Done\. Just talk to me\./.test(n4.asks[3] || ''), meta('ghost')?.role, meta('ghost')?.setup?.step, ranAs('ghost')]);
  // The header says so from the answer; the list from its next fetch, which the answer asks for.
  await until(async () => (await introAt()).row === 'Starting', 4000);
  is('...and until its session is in, the header and the list both say it is starting', ['Starting', 'Starting'], [n4.head, (await introAt()).row]);
  is('New ghost: the second is not the principal, and the first keeps it', [false, true], [meta('ghost')?.principal, meta('steady-heron')?.principal]);
  ghostCli(['remove', 'ghost']);

  // ── opened with no ghosts: straight into Ghost's chat ─────────────────────────────────────
  // The folder is moved aside, so this machine has none, and put back after.
  fs.renameSync(GH, `${GH}-aside`);
  try {
    await browser.evaluate(() => { location.hash = '#/settings'; });
    await reload();
    await browser.evaluate(() => { location.hash = '#/ghosts'; });
    await until(() => browser.evaluate(() => location.hash === '#/ghosts/ghost' && !!document.querySelector('.ghost-intro .ghost-choice')));
    const z = await introAt();
    is('opened with no ghosts: no empty page and no button, Ghost\'s chat with its first question',
       ['#/ghosts/ghost', false, ["Hi, I'm Ghost. Want to call me something else?"]], [z.hash, z.empty, z.asks]);
    is('...the first is the principal, though its tag waits for the introduction to end', [true, false, 'New'], [meta('ghost')?.principal, z.tag, z.head]);
    is('...and looking started nothing: no session, no turn', 1, ranAs('ghost'));
    await shot('stepper-first-open-desk');
  } finally {
    fs.rmSync(GH, { recursive: true, force: true });
    fs.renameSync(`${GH}-aside`, GH);
  }
  } catch (e) {
    if (!/no chrome:/.test(String(e))) throw e;
    rows.push('#SKIP\x1fGhosts browser rows\x1fno chrome installed');
  }

  // ── the cap ──────────────────────────────────────────────────────────────────────────────
  // Three now; nine more is twelve, the default most.
  const fill = ['Brisk Finch', 'Calm Plover', 'Dusky Wren', 'Early Lark', 'Fair Robin', 'Gentle Swift', 'Hazy Crane', 'Ivory Stork', 'Jolly Petrel'];
  const filled = fill.map(n => ghostCli(['new', '--name', n, '--role', 'Fills a seat.']).code);
  is('cap: twelve are made', [12, true], [(((await api('GET', '/api/ghosts')).json || {}).ghosts || []).length, filled.every(x => x === 0)]);
  const thirteenth = ghostCli(['new', '--name', 'Last Tern', '--role', 'One too many.']);
  is('cap: the thirteenth is refused, saying why, and nothing is made',
     [true, true, false], [thirteenth.code !== 0, /already 12 ghosts/.test(thirteenth.err), fs.existsSync(path.join(GH, 'last-tern'))]);
} catch (e) {
  is('ghosts helper ran to completion', '', String(e.stack || e).split('\n').slice(0, 3).join(' '));
} finally {
  try { await browser?.close(); } catch {}
  if (server && server.exitCode === null) { server.kill('SIGTERM'); await new Promise(r => server.once('exit', r)); }
}

// ── in-process: a folder Ghosts did not make, and the cap from the environment ───────────────
// The runtime's own lib/ghosts.mjs, with its HOME and folders set here. Nothing is started.
try {
  const home2 = path.join(tmp, 'home2');
  fs.mkdirSync(path.join(home2, '.config/ghostfleet'), { recursive: true });
  Object.assign(process.env, { HOME: home2, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_GHOSTS_PROFILE: 'work' });
  for (const k of Object.keys(process.env)) if (/^CLAUDE_FLEET_(SOCK|SLOT|DIR|SCOPE|ROOT|PROFILE)$/.test(k)) delete process.env[k];
  const G = await import(pathToFileURL(path.join(RT, 'lib/ghosts.mjs')).href);
  const full = path.join(tmp, 'full');
  fs.mkdirSync(full); fs.writeFileSync(path.join(full, 'notes.txt'), 'mine\n');
  process.env.CLAUDE_FLEET_GHOSTS_HOME = full;
  const refused = await G.create({ name: 'Test Wren', role: 'x' }, { start: null }).then(() => 0, e => e.status);
  is('a non-empty folder Ghosts did not make is refused, and left as it was',
     [409, ['notes.txt'], false], [refused, fs.readdirSync(full), fs.existsSync(path.join(home2, '.config/ghostfleet/projects'))]);
  process.env.CLAUDE_FLEET_GHOSTS_HOME = path.join(tmp, 'fresh');
  process.env.CLAUDE_FLEET_GHOSTS_MAX = '1';
  const one = await G.create({ name: 'Test Wren', role: 'x' }, { start: null }).then(r => r.ghost.slug, e => `${e.status} ${e.message}`);
  const two = await G.create({ name: 'Test Finch', role: 'x' }, { start: null }).then(() => 0, e => e.status);
  is('an empty folder is taken, and CLAUDE_FLEET_GHOSTS_MAX=1 refuses the second', ['test-wren', 409], [one, two]);

  // ── the introduction's steps, on the server: lib/ghosts.mjs route(), as fleet-serve calls it ──
  // A fresh machine (its own HOME, so the ghosts project is registered there and nowhere else),
  // a start that writes down what it was asked, and a passkey this row hands out or withholds.
  const home3 = path.join(tmp, 'home3');
  fs.mkdirSync(path.join(home3, '.config/ghostfleet'), { recursive: true });
  Object.assign(process.env, { HOME: home3, CLAUDE_FLEET_GHOSTS_HOME: path.join(tmp, 'stepper') });
  delete process.env.CLAUDE_FLEET_GHOSTS_MAX;
  const starts = [];
  let passkey = null;
  const deps = { start: async (t, slug) => { starts.push(slug); return { ok: true, text: 'ok' }; }, assertion: () => passkey };
  const say = (body) => G.route({ method: 'POST', p: '/api/ghosts/setup', body, deps });
  const st = (slug) => G.list().find(a => a.slug === slug) || {};
  const o1 = await say({}), o2 = await say({});
  is('setup, opened with none: "Ghost", the principal, the first colour, at its name; nothing started',
     [200, true, 'Ghost', true, 'teal', 'name', []], [o1.status, o1.json.made, o1.json.ghost?.name, st('ghost').principal, st('ghost').color, st('ghost').setup?.step, starts]);
  is('setup, opened again (a second tab): the same ghost, not a second', [false, 'ghost', 1], [o2.json.made, o2.json.ghost?.slug, G.list().length]);
  is('setup: an answer to another step than the one it waits for is 409, and changes nothing',
     [409, 'teal', 'name'], [(await say({ slug: 'ghost', answer: { step: 'color', color: 'red' } })).status, st('ghost').color, st('ghost').setup?.step]);
  const named = await say({ slug: 'ghost', answer: { step: 'name', name: 'Test Wren' } });
  is('setup: a typed name renames it through edit, as fleet-ghost does; the folder keeps its slug',
     [200, 'Test Wren', 'color', true], [named.status, st('ghost').name, st('ghost').setup?.step,
       (read(path.join(tmp, 'stepper/ghost/CLAUDE.md')) || '').includes('Test Wren')]);
  await say({ slug: 'ghost', answer: { step: 'color', color: 'red' } });
  is('setup: the colour', ['red', 'role'], [st('ghost').color, st('ghost').setup?.step]);
  const bare = await say({ slug: 'ghost', answer: { step: 'role', skip: true } });
  is('setup: the last answer starts a session, so without a passkey it is 428 and nothing moves',
     [428, 'passkey', 'role', []], [bare.status, bare.json.needs, st('ghost').setup?.step, starts]);
  passkey = { ok: true };
  is('setup: a blank role is neither an answer nor a skip', [400, 'role'],
     [(await say({ slug: 'ghost', answer: { step: 'role', role: '   ' } })).status, st('ghost').setup?.step]);
  const last = await say({ slug: 'ghost', answer: { step: 'role', role: 'Reads the support inbox each morning.' } });
  is('setup: the role ends it, and its session is started, once',
     [200, true, 'done', 'Reads the support inbox each morning.', ['ghost']], [last.status, last.json.started, st('ghost').setup?.step, st('ghost').role, starts]);
  is('setup: a repeated last answer (a double tap) is 409, and starts nothing again',
     [409, ['ghost']], [(await say({ slug: 'ghost', answer: { step: 'role', skip: true } })).status, starts]);
  const v3 = await G.route({ method: 'GET', p: '/api/ghosts', body: {}, deps });
  is('setup: just ended and no card yet, the list says starting, not stopped', 'starting', (v3.json.ghosts || []).find(g => g.slug === 'ghost')?.status);
  const n2 = await say({ new: true });
  await say({ slug: 'ghost-2', answer: { step: 'name', keep: true } });
  await say({ slug: 'ghost-2', answer: { step: 'color', color: 'green' } });
  await say({ slug: 'ghost-2', answer: { step: 'role', skip: true } });
  const md2 = read(path.join(tmp, 'stepper/ghost-2/CLAUDE.md')) || '';
  is('setup, New ghost: "Ghost 2", not the principal; kept its name, skipped its role',
     ['Ghost 2', false, 'Ghost 2', '', 'done', ['ghost', 'ghost-2']], [n2.json.ghost?.name, st('ghost-2').principal, st('ghost-2').name, st('ghost-2').role, st('ghost-2').setup?.step, starts]);
  is('a ghost with no role is told to help with whatever is asked, and how to set up its own schedules',
     [true, true, true], [md2.includes('Nothing in particular yet'), md2.includes('fleet-ghost routine add ghost-2 --days'), md2.includes('fleet-ghost heartbeat ghost-2 ')]);
} catch (e) {
  is('ghosts in-process rows ran to completion', '', String(e.stack || e).split('\n').slice(0, 3).join(' '));
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(rows.join('\n'));
