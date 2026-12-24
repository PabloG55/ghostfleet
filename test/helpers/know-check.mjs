// The fleet's memory (docs/MEMORY.md), checked end to end: every path that writes an event,
// the graph derived from them, the reader, the privacy switch, the MCP tool and what the Stop
// hook pays. Prints one row per check — `name \x1f want \x1f got` — which test/run.sh's
// group replays as `is` rows, the way pair-check.mjs does.
//
//   node test/helpers/know-check.mjs <scratch dir>
//
// Everything lives under the scratch dir: a fixture HOME for the reader (know-fixture.mjs),
// and a second one with a real git repo for the writers, under the suite's own TMUX_TMPDIR.
// Every check stands beside its opposite (an owner's prompt that lands beside a notice that
// does not, an edit that succeeded beside one that failed, include beside exclude), because a
// row that can only pass proves nothing.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.statSync(DIR).isDirectory()) { console.error('usage: know-check.mjs <scratch dir>'); process.exit(2); }
const KNOW = path.join(ROOT, 'bin', 'fleet-know.mjs');
const WRITER = path.join(ROOT, 'bin', 'fleet-know-event');

const rows = [];
const row = (name, want, got) => rows.push([name, String(want), String(got).replace(/[\n\r\x1f]+/g, ' ')]);
const yes = (b) => (b ? 'yes' : 'no');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const waitFor = (pred, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; sleep(40); } return pred(); };

// The suite's environment minus every fleet variable, so nothing here can reach a real fleet
// dir, profile or socket; the run's own TMUX_TMPDIR is kept, which is the namespace it owns.
function base() {
  const e = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CLAUDE_FLEET_|GHOSTFLEET_)/.test(k) && k !== 'CLAUDE_FLEET_EXPERIMENTAL_DIR') continue;
    if (['CLAUDE_CONFIG_DIR', 'CLAUDE_JOB_DIR', 'TMUX', 'TMUX_PANE', 'CLAUDECODE'].includes(k)) continue;
    e[k] = v;
  }
  e.CLAUDE_FLEET_KNOW_MACHINE = 'laptop';
  return e;
}
const run = (cmd, args, { home, env = {}, cwd, input, timeout = 30000 } = {}) =>
  spawnSync(cmd, args, { cwd, input, encoding: 'utf8', timeout, env: { ...base(), HOME: home, ...env } });
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
// KNOW_CHECK_ONLY=<regex> runs only the sections whose names match: for watching one row go red
// without the whole file. The suite never sets it, and a row outside any section still runs.
const ONLY = process.env.KNOW_CHECK_ONLY ? new RegExp(process.env.KNOW_CHECK_ONLY) : null;
const section = async (name, fn) => { if (ONLY && !ONLY.test(name)) return; try { await fn(); } catch (e) { row(`${name}: ran to the end`, 'yes', `threw: ${e && e.message}`); } };

// ══ the reader, on the fixture fleet ══════════════════════════════════════════
const FX = path.join(DIR, 'fx');
const WORK = path.join(FX, '.claude', 'fleet');
const PERSONAL = path.join(FX, '.claude-personal', 'fleet');
const fx = run('node', [path.join(ROOT, 'test', 'helpers', 'know-fixture.mjs'), FX], { home: FX });
const T0 = Number(String(fx.stdout).trim());
row('the fixture fleet builds', 'yes', yes(fx.status === 0 && T0 > 0));
const m = (n) => T0 + n * 60_000;
const iso = (t) => new Date(t).toISOString();
const know = (args, { now = m(120), env = {} } = {}) => run('node', [KNOW, ...args], { home: FX, env: { CLAUDE_FLEET_NOW_MS: String(now), ...env } });
const knowJ = (args, o) => { const r = know([...args, '--json'], o); try { return JSON.parse(r.stdout); } catch { return {}; } };
// WHO READS decides what an answer holds (lib/know.mjs reach): acme-api's own lead, a session of
// the personal profile, or, with neither, a shell of the work profile that is no project's.
const API_LEAD = { CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'master' };
const ON_PERSONAL = { CLAUDE_CONFIG_DIR: path.join(FX, '.claude-personal') };
process.env.HOME = FX;                         // for the in-process reads of lib/know.mjs below
delete process.env.GHOSTFLEET_SENSITIVE_FILE;  // the shipped words only: this machine's own stay out
process.env.CLAUDE_FLEET_KNOW_MACHINE = 'laptop';
const K = await import(path.join(ROOT, 'lib', 'know.mjs'));
const KR = await import(path.join(ROOT, 'lib', 'know-recall.mjs'));

await section('brief', () => {
  const r = know(['acme-api'], { env: API_LEAD });
  const b = r.stdout;
  row('brief: answers', '0', r.status);
  row('brief: says what the project is', 'yes', yes(/what it is +The public REST API behind acme-web/.test(b)));
  row('...what it depends on and what uses it', 'yes', yes(/depends on +billing-svc · used by acme-web/.test(b)));
  row('...the live sessions, the one that needs you first', 'yes', yes(/WHERE IT STANDS\n {2}master +need-you/.test(b)));
  row('...the open branch with its PR', 'yes', yes(/branch docs\/setup-pass \(docs-pass\) → PR #1184 open/.test(b)));
  row('...the PR that merged', 'yes', yes(/PR #1170 merged \(fix\/csv-export\)/.test(b)));
  row('...the last deploy, at its commit', 'yes', yes(/last deploy .*vercel deploy at a1b2c3d4 \(master\)/.test(b)));
  row('...three things waiting on the owner', '3', (b.match(/^ {2}waits on you:/gm) || []).length);
  // ...the question master asked them among those three, and the lead's brief it holds is not:
  // that one is master's open request, owed to the lead (a delivery is the sender's, not theirs)
  row('...a question asked of the owner is theirs; a brief from the lead is the session\'s own', 'yes no yes',
    `${yes(/^ {2}waits on you: question for you: "Which plan tier/m.test(b))} ${yes(/^ {2}waits on you:.*Move acme-web to the v2 export/m.test(b))} ${yes(/^ {4}"Move acme-web to the v2 export once billing-svc ships" \(master/m.test(b))}`);
  row('...a decision, with where it came from', 'yes', yes(/Keep the v1 export endpoint until acme-web moves to v2 — acme-web still calls \/v1\/export +\[stated, 2026-03-05\]/.test(b)));
  row('...and the worker\'s, from its ack', 'yes', yes(/RFC 4180 quoting; no new dependency .*\[ack, 2026-03-05\]/.test(know(['acme-api', '--all']).stdout)));
  // DECAY: closed eleven days before the instant asked about — counted, never listed
  row('...an old closed request is counted, not listed', 'counted, listed 0',
    `${/^EARLIER +1 closed request since/m.test(b) ? 'counted' : 'not counted'}, listed ${(b.match(/Rotate the staging/g) || []).length}`);
  // That request is about a password, so it is acme-api's to read: from a shell that is no
  // project's it is neither counted nor listed, and only the project that holds it is named.
  const bo = know(['acme-api']).stdout;
  row('...and read from outside acme-api it is neither counted nor listed: only who holds it', 'no 0 yes',
    `${yes(/^EARLIER/m.test(bo))} ${(bo.match(/Rotate the staging/g) || []).length} ${yes(/^1 private row in acme-api — ask its lead$/m.test(bo))}`);
  // THE SAME BYTES where nothing is sensitive: the briefing of every project of the fixture, as
  // 240fc713 printed it before what a row says was read at all. Less what the look-first added on
  // purpose (the head's line on memory and current state, and the map as the last section), which
  // is taken out here by its exact text: anything else that moved is still a change of bytes.
  const BRIEF_PINNED = { 'cf-acme-api': '8a3d33136e85 804', 'cf-acme-web': 'e6bf25aa1d98 286', 'cf-billing-svc': 'aff161373217 289', '': 'd46e433ef411 294' };
  const bcode = `import crypto from 'node:crypto'; const B = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know-brief.mjs'))});
    const out = {}; for (const sock of ${JSON.stringify(Object.keys(BRIEF_PINNED))}) { const r = B.compose({ fleetDir: ${JSON.stringify(WORK)}, sock, source: 'startup', now: ${m(120)}, env: { ...process.env, CLAUDE_FLEET_SOCK: sock, CLAUDE_FLEET_SLOT: 'master' }, agent: 'claude' });
      const t = r.text.replace('\\n' + B.LOOK_FIRST, '').replace(/\\nWHO KNOWS WHAT \\(ask its lead[^\\n]*(?:\\n- [^\\n]*)*$/, '');
      out[sock] = crypto.createHash('sha256').update(t + '\\x1f' + (r.ids || []).join(',')).digest('hex').slice(0, 12) + ' ' + t.length; }
    process.stdout.write(JSON.stringify(out));`;
  const bgot = (() => { try { return JSON.parse(run('node', ['--input-type=module', '-e', bcode], { home: FX }).stdout); } catch { return {}; } })();
  for (const [sock, want] of Object.entries(BRIEF_PINNED)) row(`...the briefing unchanged to the byte where nothing is sensitive: ${sock || 'no project'}`, want, bgot[sock] || 'none');
  row('...on one page', 'yes', yes(b.split('\n').length <= 40));
  const j = knowJ(['acme-api']);
  row('...and as JSON, the same project', 'acme-api laptop work', `${j.project} ${j.machine} ${j.profile}`);
  row('...whose branch carries its PR, not the graph node behind it', '1184 no-history',
    `${j.branches && j.branches[0] && j.branches[0].pr && j.branches[0].pr.number} ${JSON.stringify(j.branches || []).includes('"h":') ? 'history' : 'no-history'}`);
  row('an excluded project has no brief', '1', know(['toolbox']).status);
  // scratch is private, on the personal profile: its plain rows reach every project of THAT
  // profile, unmarked, and nothing of it reaches the work profile, which is another account.
  const s = know(['scratch']), sp = know(['scratch'], { env: ON_PERSONAL });
  row('a private project of another profile has no brief here; from its own profile it has one', '1 0', `${s.status} ${sp.status}`);
  row('...and its plain rows carry no mark, nor its JSON a warning', 'no no',
    `${yes(/private/.test(sp.stdout))} ${yes(!!knowJ(['scratch'], { env: ON_PERSONAL }).note)}`);
  const w = know(['waiting']).stdout;
  row('waiting: the need-you, the PR on review and the waiting request', 'yes yes yes',
    `${yes(/master needs you/.test(w))} ${yes(/PR #1184/.test(w))} ${yes(/Which plan tier/.test(w))}`);
  row('...and nothing that is not waiting', 'no', yes(/#1170/.test(w)));
  row('...nor what master owes the lead', 'no', yes(/Move acme-web to the v2 export/.test(w)));
  const o = know([]).stdout, op = know([], { env: ON_PERSONAL }).stdout;
  row('the overview lists this profile\'s projects; excluded absent, another profile\'s absent', 'yes no no',
    `${yes(/acme-api/.test(o) && /acme-web/.test(o))} ${yes(/toolbox/.test(o))} ${yes(/scratch/.test(o))}`);
  row('...and from that profile its private project is listed, unmarked, and nothing of this one', 'yes no no',
    `${yes(/^scratch /m.test(op))} ${yes(/private/.test(op))} ${yes(/acme-api/.test(op))}`);
});

await section('--at', () => {
  const j30 = knowJ(['acme-api', '--at', iso(m(30))]);
  const fix = (j30.sessions || []).find(x => x.slot === 'api-fix');
  row('--at before the merge: the worker is live and working', 'working', fix ? fix.status : 'absent');
  const br = (j30.branches || []).find(x => x.name === 'fix/csv-export');
  row('...on its branch, with no PR yet', 'none', br ? (br.pr ? `#${br.pr.number}` : 'none') : 'no branch');
  row('...its request open', 'yes', yes((j30.openRequests || []).some(x => /Fix the CSV export/.test(x.text))));
  row('...and the decision it acked', 'yes', yes((j30.decisions || []).some(d => /RFC 4180/.test(d.text))));
  row('...and nothing from after it', 'no', yes(JSON.stringify(j30).includes('1184')));
  const j45 = knowJ(['acme-api', '--at', iso(m(45))]);
  row('--at between the open and the merge: PR #1170 is open', 'yes', yes((j45.openPrs || []).some(p => p.number === 1170)));
  const jn = knowJ(['acme-api']);
  row('...and now it is merged, and the worker retired', 'merged absent',
    `${((jn.recentPrs || []).find(p => p.number === 1170) || {}).state} ${(jn.sessions || []).some(x => x.slot === 'api-fix') ? 'live' : 'absent'}`);
  // the edge itself: closed by the merge, never deleted
  const g = K.snapshot(WORK).graph;
  const e = Object.values(g.edges).find(x => x.type === 'has-pr' && x.to === K.prId('acme/acme-api', 1170));
  row('the branch→PR edge is closed by the merge, not deleted', 'open,close', e ? e.m.map(x => x[1]).join(',') : 'no edge');
  row('...it holds before the merge', 'true', e && K.holds(e, m(45)));
  row('...not after', 'false', e && K.holds(e, m(61)));
  row('...and as KNOWN before the merge was recorded, it still holds', 'true', e && K.holds(e, m(120), m(50)));
  const jk = knowJ(['acme-api', '--known-at', iso(m(50))]);
  row('--known-at before the merge: the brief still has it open', 'yes', yes((jk.openPrs || []).some(p => p.number === 1170)));
  const t45 = know(['touched', 'src/export/csv.js', '--at', iso(m(45))]).stdout;
  const tn = know(['touched', 'src/export/csv.js']).stdout;
  row('touched: both projects\' sessions that edited the file', 'yes yes', `${yes(/api-fix/.test(tn))} ${yes(/acme-web/.test(tn))}`);
  row('...the PR the work went into, open then and merged now', 'open merged',
    `${/PR #1170 open/.test(t45) ? 'open' : '?'} ${/PR #1170 merged/.test(tn) ? 'merged' : '?'}`);
  row('...and a file nobody touched names nobody', 'no', yes(/api-fix|acme-web/.test(know(['touched', 'src/nothing.js']).stdout)));
});

await section('find', () => {
  const f = know(['find', 'invoice', 'replay']).stdout;
  row('find reaches what only the raw log holds', 'yes', yes(/nightly invoice replay/.test(f)));
  row('...which the graph does not hold', 'no', yes(fs.readFileSync(path.join(WORK, K.SNAP), 'utf8').includes('invoice replay')));
  row('...a word nobody wrote finds nothing', '0', (knowJ(['find', 'zebra-quartz']).rows || ['?']).length);
  // find's no-match line repeats the query, so these match words the query does not hold.
  const fsp = know(['find', 'streaming', 'parser'], { env: ON_PERSONAL }).stdout, fsw = know(['find', 'streaming', 'parser']).stdout;
  row('...a private project\'s plain text is found from its own profile, unmarked, and from no other', 'yes no no',
    `${yes(/sample file/.test(fsp))} ${yes(/private/.test(fsp))} ${yes(/sample file/.test(fsw))}`);
  row('...while an excluded project\'s text is not found at all', '0', (knowJ(['find', 'toolbox', 'prompt']).rows || ['?']).length);
});

await section('rebuild', () => {
  row('rebuild --check: the snapshot matches the log', '0', know(['rebuild', '--check']).status);
  // folded in three reads, as a live fleet folds it, against one fold of the whole log
  const inc = path.join(DIR, 'inc');
  fs.mkdirSync(inc, { recursive: true });
  const all = fs.readFileSync(path.join(WORK, K.LOG), 'utf8').split('\n').filter(Boolean);
  // One line held back and appended LAST, after everything newer than it has been folded: a
  // request's OPEN, landing behind its own close — the mod fires its ledger writes together,
  // and a carried item keeps the time it was asked. Folded on top, the close had found no edge
  // to close and the open then opens one for good; folded in its place, it is open between
  // the two and closed now.
  const late = all.findIndex(l => /"request\.open"/.test(l) && /s-apifix\/1/.test(l));
  const rest = all.filter((_, i) => i !== late);
  const third = Math.ceil(rest.length / 3);
  for (let i = 0; i < rest.length; i += third) {
    fs.appendFileSync(path.join(inc, K.LOG), rest.slice(i, i + third).join('\n') + '\n');
    K.snapshot(inc);
  }
  const edge = (g) => g.edges[`request-in|request:s-apifix/1|${K.projectId({ machine: 'laptop', profile: 'work', project: 'acme-api' })}`];
  row('a request whose close landed before its open has no edge yet', 'absent', edge(K.snapshot(inc).graph) ? 'present' : 'absent');
  fs.appendFileSync(path.join(inc, K.LOG), all[late] + '\n');
  const ig = K.snapshot(inc).graph;
  row('...and when the open lands, behind newer lines, it folds into its place: open then, closed now', 'true false',
    `${K.holds(edge(ig), m(10))} ${K.holds(edge(ig))}`);
  const a = JSON.stringify(ig);
  const b = JSON.stringify(K.rebuild(inc, { save: false }).graph);
  row('a snapshot folded in three reads and a late line is the same as one rebuild', 'same', a === b ? 'same' : `differs (${a.length} vs ${b.length} bytes)`);
  // and out of order — a paired peer's events arrive whenever they are fetched
  const shuf = path.join(DIR, 'shuf');
  fs.mkdirSync(shuf, { recursive: true });
  fs.writeFileSync(path.join(shuf, K.LOG), [...all].reverse().join('\n') + '\n');
  row('...and the same when the log is in another order', 'same', JSON.stringify(K.rebuild(shuf, { save: false }).graph) === b ? 'same' : 'differs');
  const sf = path.join(WORK, K.SNAP);
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  delete s.graph.nodes[K.prId('acme/acme-api', 1170)];
  fs.writeFileSync(sf, JSON.stringify(s));
  row('a damaged snapshot is caught by --check', '1', know(['rebuild', '--check']).status);
  know(['rebuild']);
  row('...and rebuild repairs it', '0', know(['rebuild', '--check']).status);
  row('...so the brief has the merge again', 'yes', yes(/PR #1170 merged/.test(know(['acme-api']).stdout)));
});

await section('privacy', async () => {
  const w = lines(path.join(WORK, K.LOG)), p = lines(path.join(PERSONAL, K.LOG));
  row('exclude: toolbox wrote nothing', '0', w.filter(e => e.project === 'toolbox').length);
  row('...while acme-api beside it did', 'yes', yes(w.filter(e => e.project === 'acme-api').length > 10));
  // Its own events: what a read of the profile logs (know.read) is no project's.
  const ps = p.filter(e => e.project === 'scratch');
  row('private: scratch is recorded, every event marked', '2 private', `${ps.length} ${[...new Set(ps.map(e => e.priv))].join(',')}`);
  const n0 = lines(path.join(WORK, K.LOG)).length;
  const spawnTb = () => run(WRITER, ['spawn', `fleet=${WORK}`, 'sock=cf-toolbox', 'worker=tb-1', 'branch=feat/tb'], { home: FX });
  spawnTb();
  row('the writer refuses an excluded project at the command line too', '0', lines(path.join(WORK, K.LOG)).length - n0);
  // Opening it lets more out, which a worker may not do; closing it again anyone may.
  const tbMode = () => { try { return fs.readFileSync(path.join(WORK, 'cf-toolbox.know'), 'utf8').trim(); } catch { return 'none'; } };
  row('a worker cannot open an excluded project', '1 exclude', `${know(['privacy', 'toolbox', 'include'], { env: { CLAUDE_FLEET_SLOT: 'api-fix' } }).status} ${tbMode()}`);
  row('...a lead can', '0 include', `${know(['privacy', 'toolbox', 'include'], { env: { CLAUDE_FLEET_SLOT: 'master' } }).status} ${tbMode()}`);
  spawnTb();
  row('...and records it once it is include', '1', lines(path.join(WORK, K.LOG)).length - n0);
  row('...and a worker may close it again', '0 private', `${know(['privacy', 'toolbox', 'private'], { env: { CLAUDE_FLEET_SLOT: 'api-fix' } }).status} ${tbMode()}`);
  know(['privacy', 'toolbox', 'exclude']);
  row('...and back to exclude, its events leave every answer', '1', know(['toolbox']).status);
  // the gate the mod asks before it calls a model, answered by the writer's own code
  fs.writeFileSync(path.join(PERSONAL, 's-scr.json'), JSON.stringify({ session_id: 's-scr', sock: 'cf-personal-scratch', slot: 'master', ts: 1 }));
  fs.writeFileSync(path.join(WORK, 's-master.json'), JSON.stringify({ session_id: 's-master', sock: 'cf-acme-api', slot: 'master', ts: 1 }));
  fs.writeFileSync(path.join(WORK, 's-tool.json'), JSON.stringify({ session_id: 's-tool', sock: 'cf-toolbox', slot: 'master', ts: 1 }));
  const asks = (sid, dir) => String(run(WRITER, ['privacy', `session=${sid}`, `fleet=${dir}`], { home: FX }).stdout).trim();
  row('the privacy the mod asks: scratch, acme-api, toolbox', 'private include exclude',
    `${asks('s-scr', PERSONAL)} ${asks('s-master', WORK)} ${asks('s-tool', WORK)}`);
  // the inferred pass, on a stub that counts: only `include` with the switch on reaches it
  const { inferFacts } = await import(path.join(ROOT, 'mods', 'ghostfleet', 'hooks', 'know-shape.js'));
  let calls = 0;
  const call = async () => { calls++; return { isAnswered: true, text: '[{"text":"Quote every field that holds a comma"}]' }; };
  const cases = [[true, 'include', 1], [true, 'private', 0], [true, 'sealed', 0], [true, 'exclude', 0], [true, '', 0], [false, 'include', 0]];
  const got = [];
  for (const [enabled, mode] of cases) { calls = 0; await inferFacts({ enabled, mode, turn: 'We settled on quoting.', call }); got.push(calls); }
  row('the inferred pass calls the model for include+on only (include, private, sealed, exclude, unknown, off)', cases.map(c => c[2]).join(' '), got.join(' '));
  // ...and a turn that says something sensitive is private for that pass, in an include project too:
  // the gate reads the turn the mod hands it on stdin, and a plain turn keeps the project's own mode.
  const asksTurn = (said) => String(run(WRITER, ['privacy', 'session=s-master', `fleet=${WORK}`, 'turn=stdin'], { home: FX, input: said }).stdout).trim();
  row('the gate reads the turn: a plain one is include, one about a visa or a salary is private', 'include private private',
    `${asksTurn('We settled on quoting every field.')} ${asksTurn('The visa renewal is due before the trip.')} ${asksTurn('Mi sueldo de este mes llega tarde.')}`);
  // and a fact handed to the writer for a project that is not include is refused there too
  const facts = JSON.stringify([{ text: 'Use a ring buffer for the chunks', why: 'bounded memory' }]);
  const p0 = lines(path.join(PERSONAL, K.LOG)).length, w0 = lines(path.join(WORK, K.LOG)).length;
  run(WRITER, ['infer', 'session=s-scr', `fleet=${PERSONAL}`, 'turn=t-scr'], { home: FX, input: facts });
  run(WRITER, ['infer', 'session=s-master', `fleet=${WORK}`, 'turn=t-api'], { home: FX, input: facts });
  const last = lines(path.join(WORK, K.LOG)).pop() || {};
  row('the writer refuses an inferred fact for a private project, records one for include', '0 1',
    `${lines(path.join(PERSONAL, K.LOG)).length - p0} ${lines(path.join(WORK, K.LOG)).length - w0}`);
  row('...marked inferred and linked to its turn', 'decision true t-api', `${last.kind} ${last.f && last.f.inferred} ${last.f && last.f.turn}`);
  // A fact a model inferred that says something sensitive is not written, in an include project too.
  const w1 = lines(path.join(WORK, K.LOG)).length;
  run(WRITER, ['infer', 'session=s-master', `fleet=${WORK}`, 'turn=t-sens'], { home: FX, input: JSON.stringify([{ text: 'Keep the salary statements in the shared folder', why: 'for the accountant' }]) });
  run(WRITER, ['infer', 'session=s-master', `fleet=${WORK}`, 'turn=t-sens2'], { home: FX, input: JSON.stringify([{ text: 'Parse the export in chunks', why: 'the green card file is large' }]) });
  row('...and refuses an inferred fact whose text or why is sensitive, for include too', '0', lines(path.join(WORK, K.LOG)).length - w1);
});

// ══ the writers, each from its own path, in a second HOME with a real repo ═══════════
const SRC = path.join(DIR, 'src');
const H = path.join(SRC, 'home');
const REPO = path.join(SRC, 'repo');
const LINK = path.join(SRC, 'link');               // -> REPO, made below
// The work profile's own fleet dir, not a free-standing one: the repo is registered as acme-api
// on that profile, and fleet-spawn and fleet-stop write where the project's profile lives.
const FL = path.join(H, '.claude', 'fleet');
const SB = path.join(SRC, 'bin');
for (const d of [path.join(H, '.config', 'ghostfleet'), path.join(H, '.claude'), FL, SB, path.join(REPO, 'src', 'export')]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => run('git', ['-C', REPO, ...a], { home: H });
git('init', '-q', '-b', 'main');
git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
fs.writeFileSync(path.join(REPO, 'src', 'export', 'csv.js'), 'export const csv = 1;\n');
git('add', '-A'); git('commit', '-qm', 'init');
git('remote', 'add', 'origin', 'git@github.com:acme/acme-api.git');
fs.symlinkSync(REPO, LINK);
fs.writeFileSync(path.join(H, '.config', 'ghostfleet', 'projects'), `acme-api\t${REPO}\twork\n`);
const LOGF = path.join(FL, K.LOG);
const evs = (kind, via) => lines(LOGF).filter(e => e.kind === kind && (!via || (e.src && e.src.via === via)));

await section('hook', () => {
  const env = { CLAUDE_FLEET_DIR: FL, CLAUDE_CONFIG_DIR: path.join(H, '.claude'), CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'api-fix', CLAUDE_FLEET_NOTIFIER: 'off' };
  const hook = (p) => run('bash', [path.join(ROOT, 'hooks', 'fleet-event.sh')], { home: H, env, input: JSON.stringify({ session_id: 's-1', cwd: REPO, ...p }) });
  hook({ hook_event_name: 'SessionStart', source: 'startup' });
  waitFor(() => evs('session.start').length >= 1);
  const ss = evs('session.start');
  row('hook: SessionStart lands once', '1', ss.length);
  row('...with its provenance: who wrote it, the session, its slot, the repo', 'hook s-1 api-fix acme/acme-api',
    ss[0] ? `${ss[0].src.via} ${ss[0].src.session} ${ss[0].src.slot} ${ss[0].f.repo}` : 'none');
  hook({ hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>a background job finished</task-notification>' });
  hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Fix the CSV export: a quoted comma splits one row' });
  waitFor(() => evs('prompt').length >= 1); sleep(600);
  const pr = evs('prompt');
  row('hook: the owner\'s prompt lands, the fleet\'s own notice does not', '1 Fix the CSV export', `${pr.length} ${pr[0] ? pr[0].f.text.slice(0, 18) : ''}`);
  const TR = path.join(SRC, 't.jsonl');
  const use = (id, name, input) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const res = (id, content, err) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(err ? { is_error: true } : {}) }] } });
  fs.writeFileSync(TR, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'Fix the CSV export' } }),
    use('u1', 'Edit', { file_path: path.join(REPO, 'src', 'export', 'csv.js'), old_string: '1', new_string: '2' }), res('u1', 'ok'),
    use('u2', 'Edit', { file_path: path.join(REPO, 'src', 'never.js'), old_string: 'a', new_string: 'b' }), res('u2', 'File does not exist', true),
    use('u3', 'Bash', { command: 'git push -u origin fix/csv && gh pr create --fill' }), res('u3', 'https://github.com/acme/acme-api/pull/1170'),
    // the checkout named through a symlink, the way a session that cd'd into /tmp names it on
    // a Mac — and a file deleted since, so nothing of the path resolves but a prefix of it
    use('u4', 'Write', { file_path: path.join(LINK, 'src', 'gone.js'), content: 'x' }), res('u4', 'ok'),
  ].join('\n') + '\n');
  const stop = () => hook({ hook_event_name: 'Stop', transcript_path: TR, last_assistant_message: 'Opened PR #1170.' });
  stop();
  waitFor(() => evs('turn.end').length >= 1);
  const t1 = evs('turn.end')[0] || { f: {} };
  row('hook: a Stop lands its turn — the edits that worked, not the one that failed, and the PR', 'src/export/csv.js,src/gone.js #1170',
    `${(t1.f.files || []).join(',')} #${(t1.f.prs || []).map(p => p.number).join(',')}`);
  stop();
  waitFor(() => evs('turn.end').length >= 2);
  const ts = evs('turn.end');
  row('...and a second Stop over the same transcript counts them once', '2 turns, 2 files, 1 PR',
    `${ts.length} turns, ${ts.flatMap(t => t.f.files || []).length} files, ${ts.flatMap(t => t.f.prs || []).length} PR`);
  hook({ hook_event_name: 'SessionEnd', reason: 'exit' });
  waitFor(() => evs('session.end').length >= 1, 5000);
  // The writer is detached and removes the cursor after the line lands, so ask for each in turn.
  waitFor(() => !fs.existsSync(path.join(FL, 's-1.knowline')), 3000);
  row('hook: SessionEnd lands once, and the cursor goes with it', '1 gone',
    `${evs('session.end').length} ${fs.existsSync(path.join(FL, 's-1.knowline')) ? 'kept' : 'gone'}`);
  const off = run('bash', [path.join(ROOT, 'hooks', 'fleet-event.sh')], { home: H, env: { ...env, CLAUDE_FLEET_KNOW: 'off' }, input: JSON.stringify({ session_id: 's-2', cwd: REPO, hook_event_name: 'SessionStart' }) });
  sleep(1200);
  row('CLAUDE_FLEET_KNOW=off: the hook records nothing', '0', `${lines(LOGF).filter(e => e.src && e.src.session === 's-2').length}${off.status ? ` (hook exit ${off.status})` : ''}`);
});

let WT = '';
await section('spawn, ack, stop', () => {
  const AG = path.join(SRC, 'agent');
  fs.mkdirSync(AG, { recursive: true });
  fs.writeFileSync(path.join(AG, 'agent-here'), '#!/usr/bin/env bash\nsleep 60\n', { mode: 0o755 });
  // The repo is registered as acme-api, so fleet-spawn routes the worker to that project's
  // socket whatever the ambient one says — the path a real spawn takes. A server of the run's
  // own TMUX_TMPDIR, killed at the end of the section.
  const env = { CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_DIR: FL, CLAUDE_FLEET_SLOTS: path.join(SRC, 'slots'), PATH: `${AG}:${ROOT}/bin:${process.env.PATH}` };
  try {
    const sp = run(path.join(ROOT, 'bin', 'fleet-spawn'), ['w1', '--new'], { cwd: REPO, home: H, env });
    const s = evs('spawn');
    row('spawn: lands once', '1', `${s.length}${sp.status ? ` (spawn exit ${sp.status}: ${String(sp.stderr).split('\n').slice(-2).join(' ')})` : ''}`);
    const f = (s[0] || {}).f || {};
    WT = f.worktree || '';
    row('...with its provenance: the writer, the worker, its branch, the worktree it made', 'spawn w1 w1 worktree',
      `${(s[0] || { src: {} }).src.via} ${f.worker} ${f.branch} ${WT && fs.existsSync(WT) ? 'worktree' : 'no-worktree'}`);
    const ack = run(path.join(ROOT, 'bin', 'fleet-ack'), ['a quote-aware CSV writer', '--from', 'RFC 4180 quoting'], { cwd: WT || REPO, home: H, env });
    const a = evs('ack');
    row('ack: lands once, with what the worker builds from', '1 w1 RFC 4180 quoting', `${a.length} ${(a[0] || { f: {} }).f.worker} ${(a[0] || { f: {} }).f.decisions}${ack.status ? ` (ack exit ${ack.status})` : ''}`);
    run(path.join(ROOT, 'bin', 'fleet-stop'), ['-s', 'cf-acme-api', 'w1'], { home: H, env });
    const r = evs('retire');
    // literals, not the spawn event's fields: with spawn's writer broken this row still asks
    // only what fleet-stop wrote
    row('stop: lands a retire once, for the worker and its branch', '1 w1 w1 stop',
      `${r.length} ${(r[0] || { f: {} }).f.worker} ${(r[0] || { f: {} }).f.branch} ${(r[0] || { f: {} }).f.reason}`);
  } finally {
    run('tmux', ['-L', 'cf-acme-api', 'kill-server'], { home: H });
  }
});

await section('fleet-merged', () => {
  const cache = path.join(FL, 'prs.acme_acme-api');
  fs.writeFileSync(cache, 'fix/csv-export\x1f1170\x1fOPEN\n');
  fs.writeFileSync(path.join(SB, 'gh'), '#!/bin/sh\ncase "$*" in *"--state merged"*) printf \'fix/csv-export\\0371170\\037MERGED\\ndocs/typo\\0371171\\037MERGED\\n\' ;; esac\nexit 0\n', { mode: 0o755 });
  const fm = () => run(path.join(ROOT, 'bin', 'fleet-merged'), [REPO], { home: H, env: { CLAUDE_FLEET_DIR: FL, CLAUDE_FLEET_MERGED_TTL: '0', PATH: `${SB}:${process.env.PATH}` } });
  fm();
  const mg = evs('pr.merge', 'fleet-merged').filter(e => e.f.number === 1170);
  row('fleet-merged: a merge between two refreshes lands once', '1 1170 acme/acme-api', `${mg.length} ${(mg[0] || { f: {} }).f.number} ${(mg[0] || { f: {} }).f.repo}`);
  const n0 = lines(LOGF).length;
  fm();
  row('...and a refresh that changed nothing adds nothing', '0', lines(LOGF).length - n0);
  // #1171 was opened and merged between two refreshes, so its first sighting is the merge —
  // one event that opens the PR node and merges it, which once left it reading open
  const n71 = K.rebuild(FL, { save: false }).graph.nodes[K.prId('acme/acme-api', 1171)];
  row('...a PR first seen already merged reads merged, now and --at', 'merged merged', `${K.attr(n71, 'state')} ${K.val(n71, 'state', Date.now() + 60_000)}`);
});

await section('ledger', async () => {
  const L = await import(path.join(ROOT, 'mods', 'ghostfleet', 'hooks', 'ledger.js'));
  const rec = (sid, slot) => fs.writeFileSync(path.join(FL, `${sid}.json`), JSON.stringify({ session_id: sid, sock: 'cf-acme-api', slot, ts: 10 }));
  rec('s-led', 'docs-pass');                     // the hook section's sessions are api-fix
  fs.writeFileSync(L.ledgerFile(FL, 's-led'), JSON.stringify(L.addItem(L.emptyLedger(), { text: 'Fix the CSV export', at: Date.now(), source: 'user' })));
  const fl = (...a) => run(path.join(ROOT, 'bin', 'fleet-ledger'), ['-s', 'cf-acme-api', 'docs-pass', ...a], { home: H, env: { CLAUDE_FLEET_DIR: FL } });
  fl('close', '1', 'https://github.com/acme/acme-api/pull/1170');
  const c = evs('request.state', 'fleet-ledger');
  row('fleet-ledger: a close lands once, with its proof and session', '1 done s-led https://github.com/acme/acme-api/pull/1170',
    `${c.length} ${(c[0] || { f: {} }).f.state} ${(c[0] || { src: {} }).src.session} ${(c[0] || { f: {} }).f.proof}`);
  const n = lines(LOGF).length;
  fl();
  row('...and a read writes nothing', '0', lines(LOGF).length - n);
  // ONLY THE OWNER'S WORDS ARE THE OWNER'S ANSWER. A lead closing a question with its proof
  // ("PR #1190 merged") was recorded as the owner having said so, a decision that never decays
  // and rides every briefing. `answer` is the person's words; `close` is the agent's proof.
  rec('s-qs', 'rate-limit');
  let ql = L.emptyLedger();
  for (const t of ['Merge PR #1190 once CI is green?', 'Which plan tier gets the rate limit?']) ql = L.addItem(ql, { text: t, at: Date.now(), source: 'question' });
  fs.writeFileSync(L.ledgerFile(FL, 's-qs'), JSON.stringify(ql));
  const flq = (...a) => run(path.join(ROOT, 'bin', 'fleet-ledger'), ['-s', 'cf-acme-api', 'rate-limit', ...a], { home: H, env: { CLAUDE_FLEET_DIR: FL } });
  const said = () => evs('decision').filter(e => /^s-qs\//.test(e.f.req || ''));
  flq('close', '1', 'PR #1190 merged');
  row('fleet-ledger close on a question records no decision of the owner\'s', '0 done', `${said().length} ${(evs('request.state', 'fleet-ledger').find(e => e.f.req === 's-qs/1') || { f: {} }).f.state}`);
  flq('answer', '2', '--no-send', 'the pro tier');   // the decision it records, not the telling (decision cards)
  row('...while fleet-ledger answer records the owner\'s, with their words', '1 s-qs/2 the pro tier', `${said().length} ${(said()[0] || { f: {} }).f.req} ${(said()[0] || { f: {} }).f.answer}`);
  // the mod's path: what applyLedger hands the writer after each write
  run(WRITER, ['ledger', 'session=s-led', `fleet=${FL}`, 'via=mod'], { home: H, input: JSON.stringify([{ op: 'open', id: '2', text: 'Add a rate limit', source: 'user', state: 'open', t: Date.now() }]) });
  row('the mod\'s ledger call lands once', '1 s-led/2', `${evs('request.open', 'mod').length} ${(evs('request.open', 'mod')[0] || { f: {} }).f.req}`);
  const reg = fs.readFileSync(path.join(ROOT, 'mods', 'ghostfleet', 'hooks', 'register.js'), 'utf8');
  row('...and applyLedger makes it after the rename', 'yes', yes(/moved\.exitCode !== 0\) return null\n\s*knowLedger\(\$, dir, file, ledgerChanges\(cur, next\)\)/.test(reg)));
  // the carry at a worker's stop, and the close when the carried work merges
  rec('s-w2', 'w2'); rec('s-m', 'master');
  fs.writeFileSync(L.ledgerFile(FL, 's-w2'), JSON.stringify(L.addItem(L.emptyLedger(), { text: 'Write the migration note', at: Date.now(), source: 'user' })));
  fs.writeFileSync(L.ledgerFile(FL, 's-m'), JSON.stringify(L.emptyLedger()));
  run('node', [path.join(ROOT, 'lib', 'ledger-carry.mjs'), FL, 'cf-acme-api', 'w2', 'master', 'feat/notes', 'OPEN 1190'], { home: H });
  const cr = evs('request.open', 'ledger-carry');
  row('ledger-carry: the carried item lands once, in the lead\'s ledger', '1 s-m', `${cr.length} ${(cr[0] || { src: {} }).src.session}`);
  fs.writeFileSync(path.join(SB, 'merged-stub'), '#!/bin/sh\nprintf \'feat/notes\\0371190\\037MERGED\\n\'\n', { mode: 0o755 });
  run('node', [path.join(ROOT, 'lib', 'ledger-landed.mjs'), FL, 'cf-acme-api', 'master', path.join(SB, 'merged-stub'), 'acme/acme-api'], { home: H });
  const ld = evs('request.state', 'ledger-landed');
  row('ledger-landed: its close lands once when the PR merges', '1 done', `${ld.length} ${(ld[0] || { f: {} }).f.state}`);
});

// ══ what the Stop hook pays: the writer runs, and the hook does not wait for it ═══════════
// The property, not a number: a copy of the hook beside a writer that sleeps three seconds.
// If the hook waited (no `&`, or the writer holding the hook's stdout open), the Stop would
// take the three seconds; detached, it takes what the hook always took.
await section('budget', () => {
  const T = path.join(DIR, 'hb');
  fs.mkdirSync(path.join(T, 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(T, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'hooks', 'fleet-event.sh'), path.join(T, 'hooks', 'fleet-event.sh'));
  fs.symlinkSync(path.join(ROOT, 'lib'), path.join(T, 'lib'));
  for (const b of fs.readdirSync(path.join(ROOT, 'bin'))) if (b !== 'fleet-know-event') fs.symlinkSync(path.join(ROOT, 'bin', b), path.join(T, 'bin', b));
  const mark = path.join(T, 'WRITER_STARTED');
  fs.writeFileSync(path.join(T, 'bin', 'fleet-know-event'), `#!/bin/sh\n: > '${mark}'\nsleep 3\n`, { mode: 0o755 });
  const env = { CLAUDE_FLEET_DIR: FL, CLAUDE_CONFIG_DIR: path.join(H, '.claude'), CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'api-fix', CLAUDE_FLEET_NOTIFIER: 'off' };
  const stop = (extra = {}) => {
    const a = Date.now();
    run('bash', [path.join(T, 'hooks', 'fleet-event.sh')], { home: H, env: { ...env, ...extra }, input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's-hb', cwd: REPO, last_assistant_message: 'done' }) });
    return Date.now() - a;
  };
  const ms = stop();
  row('a Stop whose writer takes 3s still returns well inside it', 'yes', ms < 2000 ? 'yes' : `no: ${ms}ms`);
  row('...because the writer was started, detached', 'yes', yes(waitFor(() => fs.existsSync(mark), 3000)));
  fs.rmSync(mark, { force: true });
  stop({ CLAUDE_FLEET_KNOW: 'off' });
  sleep(800);
  row('...and with CLAUDE_FLEET_KNOW=off it is not started at all', 'no', yes(fs.existsSync(mark)));
});

// ══ the MCP tool, through the real server ════════════════════════════════════════
await section('mcp', async () => {
  const calls = [
    { method: 'tools/list', params: {} },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { about: 'acme-api' } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { waiting: true } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { find: 'invoice replay' } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { touched: 'src/export/csv.js', at: iso(m(45)) } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { about: 'acme-api', json: true } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { about: '-rf' } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { about: 'acme-api', trusted: true } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { history: 'acme-api' } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { history: 'acme-api', since: iso(m(45)), until: iso(m(50)) } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { history: '-rf' } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { about: 'acme-api', all: true } } },
    { method: 'tools/call', params: { name: 'fleet_know', arguments: { about: 'acme-api', json: true, all: false } } },
  ];
  const ch = spawn('node', [path.join(ROOT, 'mcp', 'fleet-mcp.mjs')], {
    env: { ...base(), HOME: FX, CLAUDE_FLEET_SOCK: 'cfmcpknow', CLAUDE_FLEET_NOW_MS: String(m(120)) }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const got = new Map();
  let buf = '';
  ch.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const o = JSON.parse(l); if (o.id != null) got.set(o.id, o); } catch {} }
  });
  ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }) + '\n');
  calls.forEach((c, i) => ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...c }) + '\n'));
  const end = Date.now() + 25000;
  while (got.size < calls.length + 1 && Date.now() < end) await new Promise(r => setTimeout(r, 50));
  ch.kill();
  const text = (i) => { const r = (got.get(i) || {}).result || {}; return ((r.content || [])[0] || {}).text || ''; };
  const err = (i) => !!((got.get(i) || {}).result || {}).isError;
  const tools = (((got.get(1) || {}).result || {}).tools || []);
  const t = tools.find(x => x.name === 'fleet_know');
  row('MCP: fleet_know is listed, needing no argument', 'yes', yes(t && !(t.inputSchema.required || []).length));
  row('...about: answers with the brief', 'yes yes no', `${yes(/WHERE IT STANDS/.test(text(2)))} ${yes(/PR #1184 open/.test(text(2)))} ${yes(err(2))}`);
  row('...waiting: what waits on the owner', 'yes', yes(/master needs you/.test(text(3))));
  row('...find: the raw log', 'yes', yes(/nightly invoice replay/.test(text(4))));
  row('...touched, at a past time', 'yes', yes(/PR #1170 open/.test(text(5))));
  row('...json: data', 'acme-api', (() => { try { return JSON.parse(text(6)).project; } catch (e) { return `not json: ${text(6).slice(0, 60)}`; } })());
  row('...and a flag where a name goes is refused, not run', 'yes', yes(err(7)));
  row('...the page says who said it', 'yes yes', `${yes(/• \[lead\] Keep the v1 export/.test(text(2)))} ${yes(/• \[worker\] RFC 4180 quoting/.test(text(12)))}`);
  row('...the page leaves a worker\'s out and counts it, as the CLI does', 'no yes no', `${yes(/RFC 4180/.test(text(2)))} ${yes(/^ {2}\+\d+ from workers: --all$/m.test(text(2)))} ${yes(/from workers/.test(text(12)))}`);
  row('...and its json keeps the worker\'s decision, with its authority', 'worker', ((() => { try { return JSON.parse(text(13)).decisions.find(d => /RFC 4180/.test(d.text)).authority; } catch { return 'absent'; } })()));
  row('...history: what happened, in order', 'yes yes', `${yes(!!(t && t.inputSchema.properties.history && t.inputSchema.properties.since && t.inputSchema.properties.until))} ${yes(/history, newest last[\s\S]*PR #1170 merged/.test(text(9)))}`);
  row('...since and until narrow it', 'no', yes(text(10).split('\n').length >= text(9).split('\n').length));
  row('...a flag where its name goes is refused', 'yes', yes(err(11)));
  row('...and the phone\'s tool policy lets it through', 'yes', yes(/fleet_know:[^\n]*'history', 'since', 'until'/.test(fs.readFileSync(path.join(ROOT, 'bin', 'fleet-serve.mjs'), 'utf8'))));
  row('...trusted: owner and lead only', 'yes yes no', `${yes(/only what owner or lead said/.test(text(8)))} ${yes(/• \[lead\] Keep the v1 export/.test(text(8)))} ${yes(/RFC 4180/.test(text(8)))}`);
});

// ══ four gaps the project page showed on a real fleet ═══════════════════════════════════
// Its own home and fleet, so the counts here are about these events and nothing else. Each
// row has its opposite beside it: the deploy that moved HEAD beside the one that did not, the
// worker that acked beside the one that did not, the contributor's PR beside the fleet's own.
await section('gaps', () => {
  const GP = path.join(DIR, 'gaps');
  const GPF = path.join(GP, '.claude', 'fleet');
  for (const d of [path.join(GP, '.config', 'ghostfleet'), GPF]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(GP, '.config', 'ghostfleet', 'projects'), `acme-api\t${GP}/acme-api\twork\n`);
  const B = Date.now() - 3600_000;
  const t = (min) => B + min * 60_000;
  const rp = 'acme/acme-api';
  const c = { fleetDir: GPF, sock: 'cf-acme-api', project: 'acme-api' };
  const put = (kind, f, min, src = {}) => K.record(kind, f, { ...c, t: t(min), rec: t(min), src }, process.env);
  const boiler = 'You are a worker in the acme-api repo (public, github.com/acme/acme-api). One task, one PR against `staging`.';
  const sess = (slot, branch) => put('session.start', { branch, repo: rp, cwd: `${GP}/${slot}` }, 1, { via: 'hook', session: `s-${slot}`, slot });
  const ask = (slot, n, text) => put('request.open', { req: `s-${slot}/${n}`, text, source: 'fleet' }, 2, { via: 'mod', session: `s-${slot}`, slot });
  // four workers: a Task heading; an ack; neither (an opener, then the task); only the opener
  put('spawn', { worker: 'w-task', branch: 'fix/csv', repo: rp, task: `${boiler} ## Task Fix the CSV export so a quoted comma stays in one cell. ## Rules Branch off staging.` }, 1, { via: 'spawn' });
  sess('w-task', 'fix/csv'); ask('w-task', 1, `${boiler} ## Context The exporter splits rows. ## Task Fix the CSV export so a quoted comma stays in one cell. ## Rules Branch off staging.`);
  put('spawn', { worker: 'w-ack', branch: 'docs/setup', repo: rp, task: `${boiler} ## Context Read the README. ## Rules Be brief.` }, 1, { via: 'spawn' });
  sess('w-ack', 'docs/setup'); ask('w-ack', 1, `${boiler} ## Context Read the README. ## Rules Be brief.`);
  put('ack', { worker: 'w-ack', branch: 'docs/setup', repo: rp, understood: 'tighten the README setup section', decisions: 'docs only' }, 3, { via: 'ack' });
  put('spawn', { worker: 'w-line', branch: 'chore/flag', repo: rp, task: `${boiler} Rename the toolbox flag to --quiet. Run only the touched groups.` }, 1, { via: 'spawn' });
  sess('w-line', 'chore/flag'); ask('w-line', 1, `${boiler} Rename the toolbox flag to --quiet. Run only the touched groups.`);
  put('spawn', { worker: 'w-bare', branch: 'spike/bare', repo: rp, task: boiler }, 1, { via: 'spawn' });
  sess('w-bare', 'spike/bare'); ask('w-bare', 1, boiler);
  put('request.open', { req: 's-w-task/2', text: 'Check the CSV header row too', source: 'user' }, 4, { via: 'mod', session: 's-w-task', slot: 'w-task' });
  const nowMs = () => Date.now() + 120_000;
  const kj = (args, home = GP) => { const r = run('node', [KNOW, ...args, '--no-sync'], { home, env: { CLAUDE_FLEET_NOW_MS: String(nowMs()) } }); return r.stdout; };
  const page = kj(['acme-api']);
  const reqs = page.split('\n').filter(l => /^ {4}"/.test(l)).join('\n');
  const branchLines = page.split('\n').filter(l => /^ {2}branch /.test(l)).join('\n');
  // 2: open requests
  row('request: the line under a Task heading, not the opener', 'yes yes', `${yes(/"Fix the CSV export so a quoted comma stays in one cell\." \(w-task/.test(reqs))} ${yes(!/You are a worker/.test(reqs))}`);
  row('...the worker\'s own ack understood line wins', 'yes', yes(/"tighten the README setup section" \(w-ack/.test(reqs)));
  row('...no ack and no heading: the first line that is not an opener', 'yes', yes(/"Rename the toolbox flag to --quiet\." \(w-line/.test(reqs)));
  row('...nothing but the opener: the branch name', 'yes', yes(/"spike\/bare" \(w-bare/.test(reqs)));
  row('...a request that is not a brief is shown as written', 'yes', yes(/"Check the CSV header row too" \(w-task/.test(reqs)));
  row('...the branch lines use the same rule', 'yes yes yes', `${yes(/branch fix\/csv \(w-task\) — no PR yet: Fix the CSV export so a quoted comma/.test(branchLines))} ${yes(/branch docs\/setup \(w-ack\) — no PR yet: tighten the README setup section/.test(branchLines))} ${yes(!/You are a worker/.test(branchLines))}`);
  // 3: a merge met first without its branch, then seen by the refresh that has it
  put('turn.end', { branch: 'main', repo: rp, status: 'done', said: 'merged', prs: [{ op: 'merge', repo: rp, number: 2201 }, { op: 'merge', repo: rp, number: 2202 }] }, 10, { via: 'hook', session: 's-lead', slot: 'master' });
  put('pr.merge', { repo: rp, number: 2201, branch: 'feat/tabs' }, 11, { via: 'fleet-merged' });
  const page2 = kj(['acme-api']);
  row('merged PR: the branch the later refresh knew is filled in', 'yes', yes(/PR #2201 merged \(feat\/tabs\)/.test(page2)));
  row('...one nobody ever knew the branch of shows none, not a ?', 'yes yes', `${yes(/PR #2202 merged,/.test(page2))} ${yes(!/\(\?\)/.test(page2))}`);
  // 4: PRs waiting
  put('pr.open', { repo: rp, number: 2301, branch: 'feature/outside', author: 'outside-dev' }, 20, { via: 'fleet-merged' });
  put('pr.open', { repo: rp, number: 2302, branch: 'fix/csv', author: 'acme' }, 21, { via: 'fleet-merged' });
  put('pr.open', { repo: rp, number: 2303, branch: 'docs/setup', author: 'acme' }, 22, { via: 'fleet-merged' });
  put('turn.end', { branch: 'docs/setup', repo: rp, status: 'done', said: 'opened' }, 23, { via: 'hook', session: 's-w-ack', slot: 'w-ack' });
  put('pr.open', { repo: rp, number: 2304, branch: 'chore/other', author: 'acme' }, 24, { via: 'fleet-merged' });
  const wj = JSON.parse(kj(['waiting', '--json']) || '{}');
  const ww = (wj.rows || []).map(r => r.what).join('\n');
  row('waiting: an outside contributor\'s open PR', 'yes', yes(/PR #2301 from outside-dev waits for review/.test(ww)));
  row('...also on the project page, under what waits on you', 'yes', yes(/waits on you: PR #2301 from outside-dev waits for review/.test(kj(['acme-api']))));
  row('...a PR whose worker is still working waits on nobody', 'no', yes(/#2302/.test(ww)));
  row('...the fleet\'s own finished PR keeps its wording', 'yes', yes(/PR #2303 \(docs\/setup\) — its worker reported done; waits for review\/merge/.test(ww)));
  row('...an owner\'s PR on a branch no session owns still waits, with its author', 'yes', yes(/PR #2304 from acme waits for review/.test(ww)));
  // the writer end: fleet-merged records who opened a PR, and the cache keeps its columns
  const FLM = path.join(DIR, 'gaps-merged'); fs.mkdirSync(FLM, { recursive: true });
  const stub = path.join(FLM, 'bin'); fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, 'gh'), '#!/bin/sh\ncase "$*" in *"--state merged"*) printf \'old/done\\0372000\\037MERGED\\037acme\\n\' ;; *"--state open"*) printf \'feature/outside\\0372301\\037OPEN\\037outside-dev\\nfix/own\\0372302\\037OPEN\\037acme\\n\' ;; esac\nexit 0\n', { mode: 0o755 });
  const fl2 = path.join(FLM, 'fleet'); fs.mkdirSync(fl2, { recursive: true });
  const fmEnv = { CLAUDE_FLEET_DIR: fl2, CLAUDE_FLEET_MERGED_TTL: '0', CLAUDE_FLEET_SOCK: 'cf-acme-api', PATH: `${stub}:${process.env.PATH}` };
  const fm2 = () => run(path.join(ROOT, 'bin', 'fleet-merged'), [REPO], { home: GP, env: fmEnv });
  fm2();
  const opens = lines(path.join(fl2, K.LOG)).filter(e => e.kind === 'pr.open');
  row('fleet-merged: an open PR is recorded with its author', 'outside-dev acme', opens.map(e => e.f.author).sort().reverse().join(' '));
  row('...the cache itself keeps three columns', '3', fs.readFileSync(path.join(fl2, 'prs.acme_acme-api'), 'utf8').split('\n').filter(Boolean).map(l => l.split('\x1f').length).filter((v, i, a) => a.indexOf(v) === i).join(','));
  const n0 = lines(path.join(fl2, K.LOG)).length; fm2();
  row('...and a refresh that changed nothing adds nothing', '0', lines(path.join(fl2, K.LOG)).length - n0);

  // 1: the deploy is recorded by the script, with the commit it copied
  const RT = path.join(DIR, 'gaps-rt');
  for (const d of ['bin', 'lib']) fs.mkdirSync(path.join(RT, d), { recursive: true });
  for (const f of ['fleet-know-event', 'fleet-know-event.mjs']) fs.copyFileSync(path.join(ROOT, 'bin', f), path.join(RT, 'bin', f));
  // The whole of lib/, folders included, as cf-sync copies it: a file-by-file copy threw on the
  // first folder in lib/ (EISDIR on Linux, ENOTSUP on macOS) and every row after it went unrun.
  fs.cpSync(path.join(ROOT, 'lib'), path.join(RT, 'lib'), { recursive: true });
  fs.chmodSync(path.join(RT, 'bin', 'fleet-know-event'), 0o755);
  const sha = String(git('rev-parse', 'HEAD').stdout).trim();
  const sync = (env = {}) => run(path.join(ROOT, 'bin', 'cf-sync'), [REPO], { home: GP, env: { CLAUDE_FLEET_HOME: RT, CLAUDE_FLEET_DIR: GPF, CLAUDE_FLEET_SOCK: 'cf-acme-api', ...env } });
  const deploys = () => lines(path.join(GPF, K.LOG)).filter(e => e.kind === 'deploy');
  const sy = sync();
  const d1 = deploys();
  row('cf-sync: a successful sync records its deploy once, at the commit it copied', `0 1 ghostfleet runtime ${sha}`, `${sy.status} ${d1.length} ${(d1[0] || { f: {} }).f.target} ${(d1[0] || { f: {} }).f.commit}`);
  sync({ CLAUDE_FLEET_DEPLOY_TARGET: 'ghostfleet install' });
  row('...install.sh names its own (it passes the target through)', 'ghostfleet install', (deploys()[1] || { f: {} }).f.target);
  row('...install.sh does pass it, on both of its cf-sync calls', '2', (fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8').match(/CLAUDE_FLEET_DEPLOY_TARGET="ghostfleet install"/g) || []).length);
  const before = deploys().length;
  sync({ CLAUDE_FLEET_KNOW: 'off' });
  row('...CLAUDE_FLEET_KNOW=off writes nothing', '0', deploys().length - before);
  fs.rmSync(path.join(RT, 'bin', 'fleet-know-event'));
  const sy2 = sync();
  row('...no fleet-know-event in the runtime: nothing written, and the sync still succeeds', '0 0', `${deploys().length - before} ${sy2.status}`);
  // the turn that ran it: checked a commit out, synced, re-parked on a tag, so HEAD at the
  // Stop is the tag. The detected deploy must add no second record and name no wrong commit.
  const tagSha = 'ee11ee11ee11ee11ee11ee11ee11ee11ee11ee11';
  const cmdLine = `cd /w && git checkout -q --detach origin/staging && cf-sync && ./install.sh; git checkout -q v0.6.1`;
  const stopAt = Date.now() + 5000;
  K.record('turn.end', { branch: 'HEAD', repo: rp, status: 'done', said: 'deployed', deploys: [{ target: 'cf-sync', cmd: cmdLine, ok: true, commit: tagSha }] }, { ...c, t: stopAt, rec: stopAt, src: { via: 'hook', session: 's-lead', slot: 'master' } }, process.env);
  const g = K.rebuild(GPF, { save: false }).graph;
  const dn = Object.values(g.nodes).filter(n => n.type === 'deploy');
  row('a deploy the script recorded is not recorded again from the command', '2', dn.length);
  const lj = JSON.parse(kj(['acme-api', '--json']));
  row('...the page names the short target and the commit that shipped', 'yes no', `${yes(lj.lastDeploy && /^ghostfleet (runtime|install)$/.test(lj.lastDeploy.label) && lj.lastDeploy.commit === sha)} ${yes(JSON.stringify(lj.lastDeploy || {}).includes(tagSha))}`);
  row('...as one short line, never the command', 'yes', yes(/last deploy +.*— ghostfleet install at [0-9a-f]{8}$/m.test(kj(['acme-api']))));
  // a deploy nothing recorded for itself is still detected, named by its verb, and its commit
  // is left out when the same command moved HEAD
  const tf = (command) => K.turnFacts([JSON.stringify({ message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command } }] } }), JSON.stringify({ message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } })]).deploys[0] || {};
  row('detected: the verb, not the head of the line', 'npm publish|supabase db push|cf-sync', [tf('cd /w && S=/tmp/x; cp a b && npm publish --access public').target, tf('supabase db push').target, tf(cmdLine).target].join('|'));
  row('...and only a command that moved HEAD is flagged', 'yes no', `${yes(tf(cmdLine).moves)} ${yes(tf('npm publish').moves)}`);
  // ...through the real Stop hook: the commit HEAD is at is named for a deploy that left it
  // alone, and for none that moved it
  const TRD = path.join(SRC, 'dep.jsonl');
  const tuse = (id, command) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const tres = (id) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  fs.writeFileSync(TRD, [tuse('d1', 'npm publish --access public'), tres('d1'), tuse('d2', cmdLine), tres('d2')].join('\n') + '\n');
  run('bash', [path.join(ROOT, 'hooks', 'fleet-event.sh')], { home: H, env: { CLAUDE_FLEET_DIR: FL, CLAUDE_CONFIG_DIR: path.join(H, '.claude'), CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'api-dep', CLAUDE_FLEET_NOTIFIER: 'off' },
    input: JSON.stringify({ session_id: 's-dep', cwd: REPO, hook_event_name: 'Stop', transcript_path: TRD, last_assistant_message: 'deployed' }) });
  waitFor(() => lines(LOGF).some(e => e.kind === 'turn.end' && e.src && e.src.session === 's-dep'));
  const dd = ((lines(LOGF).find(e => e.kind === 'turn.end' && e.src && e.src.session === 's-dep') || { f: {} }).f.deploys) || [];
  row('hook: a deploy that left HEAD alone names it, one that moved HEAD names no commit', `${sha} none`, `${(dd[0] || {}).commit} ${(dd[1] || {}).commit || 'none'}`);
  const lbl = (target, cmd) => K.deployLabel(target, cmd);
  row('...an older event (first word + the whole command) reads as its verb', 'npm publish|cf-sync', `${lbl('cd', 'cd /w && S=1; cp a b && npm publish')}|${lbl('cf-sync', 'cd /w && S=/tmp/x; cp a b …')}`);
});

// ══ the groundwork under the memory: a log that grows, a secret in a prompt, who said it ═══
// Each section has its own home, so its counts are about its own events. In every one the
// thing that must happen stands beside the thing that must not.
const newHome = (name) => {
  const h = path.join(DIR, name), fl = path.join(h, '.claude', 'fleet');
  fs.mkdirSync(path.join(h, '.config', 'ghostfleet'), { recursive: true });
  fs.mkdirSync(fl, { recursive: true });
  fs.writeFileSync(path.join(h, '.config', 'ghostfleet', 'projects'), `acme-api\t${h}/gf-demo/acme-api\twork\nacme-web\t${h}/gf-demo/acme-web\twork\n`);
  return { h, fl, log: path.join(fl, K.LOG), snap: path.join(fl, K.SNAP) };
};
const onApi = (X, t, src = { via: 'hook', session: 's-api', slot: 'master' }) => ({ fleetDir: X.fl, project: 'acme-api', sock: 'cf-acme-api', t, rec: t, src });
const kh = (X, args, env = {}) => run('node', [KNOW, ...args], { home: X.h, env });
const kjson = (X, args) => { try { return JSON.parse(kh(X, [...args, '--json']).stdout); } catch { return {}; } };
const text = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
// A read run in a child, under that home: what the library resolves from HOME stays that home.
const probe = (X, body, env = {}) => {
  const code = `import * as K from ${JSON.stringify(path.join(ROOT, 'lib', 'know.mjs'))}; const out = await (async () => { ${body} })(); process.stdout.write(JSON.stringify(out));`;
  const r = run('node', ['--input-type=module', '-e', code], { home: X.h, env });
  try { return JSON.parse(r.stdout); } catch { return { failed: String(r.stderr).split('\n').find(l => /Error/.test(l)) || `status ${r.status}` }; }
};

// A regression back to quadratic has to go red without a loaded machine doing the same. So the
// bound is on CPU, which a load of 25 stretches far less than the wall clock, and on how a read
// GROWS, which no machine's speed changes: three times the events cost a linear read about three
// times the CPU and a quadratic one about nine. Measured from 10k to 30k events: before the index
// 9.3 for a page, 11.3 for waiting, 12.8 for touched and 4.9 for a rebuild; after it about 2.
// A limit on the wall clock at 10k could not do this job: the quadratic code read 10k in well
// under two seconds. Eight projects, because many small ones hide what one big one shows.
await section('scale', () => {
  const bench = path.join(ROOT, 'test', 'helpers', 'know-bench.mjs');
  const WAITING_PROCS = 3;
  const cpu = (n) => {
    const h = path.join(DIR, `bench-${n}`);
    run('node', [bench, 'gen', h, String(n), '--projects', '8'], { home: h });
    // Longer than a child's usual 30 s: it times several reads over, so a slow one is that many times
    // slower here, and a bench killed part way prints no figure for the red to show.
    const r = run('node', [bench, 'cpu', h], { home: h, timeout: 180000 });
    let out = {};
    try { out = JSON.parse(r.stdout); } catch { /* the first row says the reads did not run */ }
    // `waiting` is the least of 7 calls in one process, and that cannot see a process that is slow
    // for every call: one macOS run printed 94 ms at 30k, where the 15 runs before it on that runner
    // printed 38 to 77, beside an ordinary 18 ms at 10k. All seven of its calls were slow together,
    // and the code had not changed. So it is the least across WAITING_PROCS processes, at both
    // sizes alike. A read that regressed is slower in every process, so the least of them still
    // shows it; only a process that was slow on its own is dropped. A sample that printed nothing
    // is NaN, and NaN goes red with its numbers, not green.
    for (let i = 1; i < WAITING_PROCS && out.waiting !== undefined; i++) {
      const o = run('node', [bench, 'cpu', h, '--only', 'waiting'], { home: h, timeout: 180000 });
      let w = NaN;
      try { w = JSON.parse(o.stdout).waiting; } catch { /* stays NaN */ }
      out.waiting = Math.min(out.waiting, w);
    }
    fs.rmSync(h, { recursive: true, force: true });
    return out;
  };
  const a = cpu(10000), b = cpu(30000);
  // Below 20 ms a ratio of single samples is noise, not the read's shape. `waiting` is the least of
  // several, in each of several processes (above), so its floor is lower: at 20 its 10k figure,
  // 8 ms, never counted, and a regression had to pass 100 ms at 30k to show. The limit stays 5: linear reads measured 2.1 to
  // 4.1. That passes a read only partly quadratic (the edge lookups alone put back to a scan of every
  // edge measure 4.5 to 4.9), and a limit tight enough to stop that would sit too close to linear.
  const grows = (k, floor = 20) => (b[k] === undefined ? Infinity : b[k] / Math.max(a[k] || 0, floor));
  const under = (x, limit) => yes(x !== undefined && x < limit);
  row('scale: the generator built both logs and the reads ran', 'yes', yes(a.brief !== undefined && b.brief !== undefined));
  row('...at 30k events a project page costs under 200 ms of CPU', 'yes', under(b.brief, 200));
  row('...waiting, a page per project, under 1 s', 'yes', under(b.waiting, 1000));
  row('...touched, under 1 s', 'yes', under(b.touched, 1000));
  row('...three times the events: a page grows about three times, not nine', 'yes', yes(grows('brief') <= 5));
  // Its numbers are in the name, so a green run says how close it came, and in the red.
  const w = `10k=${a.waiting}ms 30k=${b.waiting}ms`;
  row(`...waiting, the same (${w})`, 'yes', grows('waiting', 5) <= 5 ? 'yes' : `no: ${w}`);
  row('...touched, the same', 'yes', yes(grows('touched') <= 5));
  row('...and the rebuild', 'yes', yes(grows('rebuild') <= 4));
  // The recall every owner prompt to a lead waits on, held to a 1 s budget by the hook: its worst
  // prompt is the one made of words every line has, which the prefilter cannot thin. Its numbers are
  // in the name and in the red, as `waiting`'s are: a bare `no` said neither by how much nor at which size.
  // The recall barely grows from 10k to 30k (the scan stops parsing a word most lines hold, once the log
  // is long), so the limit of 5 is slack here: a quadratic term only just under 1 s at 30k grows about
  // 4x and passes the ratio, and it is the 1 s that stops it.
  const rc = `10k=${a.recall}ms 30k=${b.recall}ms`;
  const got = `${under(b.recall, 1000)} ${yes(grows('recall') <= 5)}`;
  row(`...the recall on a lead's prompt, at 30k events, under 1 s of CPU, and growing with the log, not its square (${rc})`, 'yes yes', got === 'yes yes' ? got : `${got}: ${rc}`);
  // The generator never reaches a real fleet: it refuses a directory it did not make. Refusing
  // the real home is not a row, on purpose: if that guard ever broke, the row would write there.
  const other = path.join(DIR, 'bench-not-empty');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'keep'), 'x');
  const r = run('node', [bench, 'gen', other, '10'], { home: other });
  row('...the generator refuses a directory it did not make, and writes nothing', '2 keep', `${r.status} ${fs.readdirSync(other).join(' ')}`);
});

// A sparse hole past the 512 MB a string can hold, between real lines. Holding the file as one
// string threw ERR_STRING_TOO_LONG out of every read of it. As far as newlines can tell, the hole
// is one enormous line, so it also proves a line that long is not buffered.
await section('big log', () => {
  const X = newHome('big');
  const t = Date.now() - 86400e3;
  K.record('prompt', { branch: 'main', text: 'before the hole: nightly invoice replay' }, onApi(X, t));
  fs.appendFileSync(X.log, '{"id":"ktorn","kind":"pro\nnot json at all\n{"no":"id"}\n');
  fs.truncateSync(X.log, fs.statSync(X.log).size + 600 * 1024 * 1024);
  fs.appendFileSync(X.log, '\n');
  K.record('prompt', { branch: 'main', text: 'after the hole: webhook backoff' }, onApi(X, t + 1000));
  const f1 = kh(X, ['find', 'webhook', 'backoff']), f2 = kh(X, ['find', 'invoice', 'replay']);
  row('big log: find reaches a line past the hole', '0 yes', `${f1.status} ${yes(/after the hole/.test(f1.stdout))}`);
  row('...and one before it', '0 yes', `${f2.status} ${yes(/before the hole/.test(f2.stdout))}`);
  const rb = kh(X, ['rebuild']);
  row('...rebuild folds the two events, torn and foreign lines skipped', '0 yes', `${rb.status} ${yes(/rebuilt from 2 events/.test(rb.stdout))}`);
  row('...and a project page still answers', '0', kh(X, ['acme-api']).status);
  const p = probe(X, `const d = process.env.HOME + '/.claude/fleet'; const s = K.rebuild(d, { save: false }); let n = 0; K.scanLog(d + '/' + K.LOG, 0, (e) => { if (!K.TELEMETRY.has(e.kind)) n++; }); return { events: s.events, n, rss: process.resourceUsage().maxRSS };`);
  // macOS and Linux both report kilobytes through node. A real read of a file this size is 600 MB.
  row('...in memory that is not the size of the file (under 250 MB)', 'yes', yes(p.rss > 0 && p.rss < 250 * 1024));
  row('...the scan sees the same two', '2 2', `${p.events} ${p.n}`);
  fs.rmSync(X.h, { recursive: true, force: true });
  // an unfinished last line waits for its newline, and a read does not move past it
  const Y = newHome('torn-tail');
  K.record('prompt', { branch: 'main', text: 'a whole line' }, onApi(Y, t));
  const whole = fs.statSync(Y.log).size;
  fs.appendFileSync(Y.log, '{"id":"khalf","v":1,"t":1,"kind":"prompt"');
  const q = probe(Y, `const r = K.readLog(process.env.HOME + '/.claude/fleet/' + K.LOG); return { n: r.events.length, end: r.end };`);
  row('...an unfinished last line waits: read up to it, not past it', `1 ${whole}`, `${q.n} ${q.end}`);
});

// The two bounded readers keep their best few as they go, so they can only be wrong in the order
// they drop things. The lines here are written out of time order to give them the chance.
await section('bounded readers', () => {
  const X = newHome('bounded');
  const t = Date.now() - 86400e3;
  const order = Array.from({ length: 200 }, (_, i) => (i * 73) % 200);
  for (const i of order) K.record('prompt', { branch: 'main', text: `the replay line ${i}` }, onApi(X, t + i * 1000));
  const r = probe(X, `
    const seen = []; let after = 0, pages = 0, more = true;
    while (more && pages < 50) { const p = K.eventsForPeer({ after, limit: 30 }); seen.push(...p.events.map(e => e.t)); more = p.more; after = p.next; pages++; }
    const v = await K.view({ sync: false });
    const f = K.find(v, 'replay');
    return { seen, pages, first: K.eventsForPeer({ after: 0, limit: 30 }).events.length, total: f.total, rows: f.rows.map(x => x.t) };`);
  const sorted = (xs) => xs.every((x, i) => !i || xs[i - 1] <= x);
  row('paging a long log: every event once, in time order', '200 yes', `${new Set(r.seen || []).size} ${yes(sorted(r.seen || []) && (r.seen || []).length === 200)}`);
  row('...a page at a time', '30 7', `${r.first} ${r.pages}`);
  row('find: counts all it matched and keeps the newest', '200 20 yes', `${r.total} ${(r.rows || []).length} ${yes((r.rows || [])[0] === t + 199000 && (r.rows || [])[19] === t + 180000)}`);
});

const R = (s, n) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
// Built at runtime, so nothing here is a string a scanner would stop on, or a key anyone could use.
const SECRET_SAMPLES = {
  'private-key': [`-----BEGIN ${'RSA '}PRIVATE KEY-----\n${R('MIIE', 64)}\n${R('abcd', 64)}\n-----END RSA PRIVATE KEY-----`, `-----BEGIN ${'OPENSSH '}PRIVATE KEY-----\n${R('b3Bl', 70)}`],
  jwt: [`ey${'J'}${R('hbGci', 24)}.ey${'J'}${R('zdWIi', 40)}.${R('s1g_', 43)}`],
  'telegram-bot-token': [`${'1234'}${'56789'}:${R('Aa1_-', 35)}`],
  'github-token': [`gh${'p'}_${R('a1B2', 36)}`, `gh${'s'}_${R('c3D4', 36)}`, `github${'_pat_'}${R('e5F6_', 60)}`],
  'api-key': [`s${'k'}-${R('g7H8', 40)}`, `s${'k'}-ant-${R('i9J0-', 60)}`],
  'aws-key': [`AK${'IA'}${R('K1L2M3N4', 16)}`, `AS${'IA'}${R('O5P6Q7R8', 16)}`],
  'slack-token': [`xo${'x'}b-${R('1234-', 30)}abc`, `xo${'x'}p-${R('5678-', 30)}def`],
};
const KEPT_SAMPLES = {
  bearer: [`Authorization: Bea${'rer'} ${R('t0k3n.', 40)}`],
  credential: [`pass${'word'}=${R('hunter2', 14)}`, `to${'ken'}=${R('abc123', 18)}`, `client_sec${'ret'}=${R('def456', 18)}`, `GITHUB_TO${'KEN'}="${R('ghi789', 18)}"`, `{"api_${'key'}":"${R('jkl012', 18)}"}`, `https://example.test/cb?to${'ken'}=${R('mno345', 18)}&page=2`],
};

// THE ONE SHAPE THAT KEEPS MORE THAN A NAME (lib/secret-shape.mjs, scrubCallback): an OAuth
// callback keeps its scheme, host and path, so the record still says a sign-in ran and where, and
// every value of its query and fragment is replaced by `<redacted>`. Loopback with a `code`, loopback
// with only a `state` (an error callback), and another host carrying BOTH. Each sample's values are
// the bytes asserted absent; the host and path are asserted present.
const CALLBACK_SAMPLES = {
  'oauth-callback': [
    { url: `http://localhost:53596/callback?co${'de'}=${R('c0d3', 48)}&st${'ate'}=${R('St4t', 43)}`, keep: 'http://localhost:53596/callback?', values: [R('c0d3', 48), R('St4t', 43)] },
    { url: `http://127.0.0.1:8123/oauth/cb?st${'ate'}=${R('xY9', 32)}&co${'de'}=${R('q1w2', 40)}&iss=${R('i5s', 12)}`, keep: 'http://127.0.0.1:8123/oauth/cb?', values: [R('xY9', 32), R('q1w2', 40), R('i5s', 12)] },
    { url: `http://localhost:9/cb?error=access_denied&error_description=${R('nope', 12)}&st${'ate'}=${R('k3j4', 30)}`, keep: 'http://localhost:9/cb?', values: ['access_denied', R('nope', 12), R('k3j4', 30)] },
    { url: `https://app.example.test/auth/done?co${'de'}=${R('z8x7', 30)}&st${'ate'}=${R('m5n6', 30)}`, keep: 'https://app.example.test/auth/done?', values: [R('z8x7', 30), R('m5n6', 30)] },
    { url: `http://localhost:4000/cb#access_to${'ken'}=${R('f9g8', 32)}&st${'ate'}=${R('h7j6', 20)}`, keep: 'http://localhost:4000/cb#', values: [R('f9g8', 32), R('h7j6', 20)] },
    // Pasted from a browser's address bar, which hides the scheme: four records of one sign-in
    // went past a rule that wanted `http://`.
    { url: `localhost:62819/callback?co${'de'}=${R('t3l3', 43)}&st${'ate'}=${R('p4st', 24)}`, keep: 'localhost:62819/callback?', values: [R('t3l3', 43), R('p4st', 24)] },
    { url: `127.0.0.1:8080/cb?co${'de'}=${R('n0sc', 30)}&st${'ate'}=${R('h3m3', 30)}.`, keep: '127.0.0.1:8080/cb?', values: [R('n0sc', 30), R('h3m3', 30)] },
    // JSON-escaped text: the newline before the URL is the two characters `\n`, no word boundary.
    { url: `\\nhttp://localhost:50968/callback?co${'de'}=${R('e5c4', 30)}&st${'ate'}=${R('p3d1', 30)}`, keep: 'http://localhost:50968/callback?', values: [R('e5c4', 30), R('p3d1', 30)] },
  ],
};

await section('secrets', () => {
  const X = newHome('secrets');
  const t = Date.now() - 86400e3;
  let i = 0;
  const logged = (f, kind = 'prompt') => { const ev = K.record(kind, f, onApi(X, t + (i++) * 1000)); const line = text(X.log).split('\n').filter(Boolean).find(l => l.includes(`"${ev.id}"`)); return line || ''; };
  const body = (s) => s.replace(/^.*?(?:Bearer |=["']?|":")/s, '').slice(0, 24);
  const all = { ...SECRET_SAMPLES, ...KEPT_SAMPLES, ...CALLBACK_SAMPLES };
  // A kind added to the table without a sample here goes red, so the table cannot outgrow this.
  row('secrets: every kind in the table has a sample here', 'yes', yes(K.SECRET_SHAPES.every(([k]) => all[k]) && Object.keys(all).every(k => K.SECRET_SHAPES.some(([n]) => n === k))));
  for (const [kind, samples] of Object.entries(SECRET_SAMPLES)) {
    samples.forEach((s, n) => {
      const line = logged({ branch: 'main', text: `before ${s} after` });
      row(`...${kind} (${n + 1}): replaced, the words around it kept`, 'yes yes no yes', `${yes(line.includes(`[redacted:${kind}]`))} ${yes(line.includes('before '))} ${yes(line.includes(s.slice(0, 24).replace(/\n/g, '\\n')))} ${yes(line.includes(' after') || kind === 'private-key')}`);
    });
  }
  for (const [kind, samples] of Object.entries(KEPT_SAMPLES)) {
    samples.forEach((s, n) => {
      const line = logged({ branch: 'main', text: `before ${s} after` });
      row(`...${kind} (${n + 1}): the value goes, the name of it stays`, 'yes no yes', `${yes(line.includes(`[redacted:${kind}]`))} ${yes(line.includes(body(s)))} ${yes(/Bearer|password|token|secret|TOKEN|api_key/.test(line))}`);
    });
  }
  for (const [kind, samples] of Object.entries(CALLBACK_SAMPLES)) {
    samples.forEach((c, n) => {
      const line = logged({ branch: 'main', text: `before ${c.url} after` });
      row(`...${kind} (${n + 1}): every value goes, the host and path stay, the words around it kept`, 'yes no yes yes',
        `${yes(line.includes('<redacted>'))} ${yes(c.values.some(v => line.includes(v)))} ${yes(line.includes(c.keep))} ${yes(line.includes('before ') && line.includes(' after'))}`);
    });
  }
  // Redacting what is already redacted changes nothing: the readers scrub again what the writer did.
  const once = K.redact(`x ${CALLBACK_SAMPLES['oauth-callback'][0].url} y`);
  row('...oauth-callback: a second pass leaves the first one as it was', 'yes', yes(K.redact(once) === once && once.includes('code=<redacted>&state=<redacted>')));
  // Text a token shape must not eat. Each of these has a near miss of a shape in it.
  const keep = {
    'code= in prose': 'set code=42 in the fixture, then the state= flag',
    'a URL whose VALUE is code': 'https://github.com/search?q=acme-api&type=code',
    'another host with a code and no state': 'https://mail.example.test/verify?code=884213',
    'a loopback URL with no code or state': 'http://localhost:5173/?fixture=1&page=2',
    'a host that only ends in localhost': `mylocalhost:3000/x?co${'de'}=${R('m1l', 20)}&st${'ate'}=${R('m2l', 20)}`,
    'a scheme-less URL on another host': `app.example.test/x?co${'de'}=${R('o1h', 20)}&st${'ate'}=${R('o2h', 20)}`,
    'a scheme-less loopback URL with no code or state': 'localhost:3000/api/items?page=2',
    'a code_challenge is not a code': `https://auth.example.test/authorize?response_type=code&code_challenge=${R('Pk1', 43)}&client_id=acme-web`,
    'a short value': 'token=abc123',
    'a reference, not a value': `pass${'word'}=$DB_PASSWORD`,
    'a placeholder': `sec${'ret'}=<your-secret-here>`,
    'prose about a secret': 'the secret: understanding the cache keys',
    'a short bearer': 'Bearer abc123',
    'a branch that ends in a shape': 'task-force-a-very-long-branch-name-goes-here',
    'a word ending in sk-': 'risk-assessment-for-the-export-endpoint-today',
    'a commit': 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    'a PR link': 'https://github.com/acme/acme-api/pull/1170',
    'a short id and a colon': '123456:short',
    'a time with a long tail': `12:${R('ab', 35)}`,
  };
  for (const [what, s] of Object.entries(keep)) {
    const line = logged({ branch: 'main', text: `left ${s} right` });
    row(`...${what} stays as written`, 'yes no', `${yes(line.includes(s))} ${yes(line.includes('[redacted:'))}`);
  }
  // Every text a writer hands over, at any depth: the same path for each.
  const tok = SECRET_SAMPLES['github-token'][0];
  const deep = logged({ branch: 'main', status: 'done', said: `said ${tok}`, files: [`src/${tok}.js`], deploys: [{ target: 'vercel', cmd: `to${'ken'}=${R('abc123', 18)} vercel deploy --prod`, ok: true }], prs: [{ op: 'open', repo: 'acme/acme-api', number: 1170, title: `fix ${tok}` }] }, 'turn.end');
  row('...in a turn: its words, its files, a deploy\'s command and a PR', 'no yes', `${yes(deep.includes(tok) || deep.includes(R('abc123', 18)))} ${yes((deep.match(/\[redacted:/g) || []).length >= 4)}`);
  // Redacted before the cap: half a token cut by it would no longer match its shape and is still a leak.
  const wide = logged({ branch: 'main', text: `${R('x ', K.TEXT_CAP - 10)}${tok}` });
  row('...a token the cap would cut in half leaves nothing of itself', 'no', yes(wide.includes(`gh${'p'}_`)));
  // A line from before the table is scrubbed on its way to a paired machine, with its id.
  const Y = newHome('secrets-old');
  const old = K.makeEvent({ t, rec: t, kind: 'prompt', machine: 'laptop', profile: 'work', project: 'acme-api', src: { sock: 'cf-acme-api' }, f: { text: `old ${tok}` } });
  fs.writeFileSync(Y.log, JSON.stringify(old) + '\n');
  const out = probe(Y, 'return K.eventsForPeer({});');
  row('...a line written before the table crosses a pairing scrubbed, under its own id', 'yes no yes', `${yes(((out.events || [])[0] || {}).id === old.id)} ${yes(JSON.stringify(out).includes(tok))} ${yes(JSON.stringify(out).includes('[redacted:github-token]'))}`);
  // And it never reached the writer's other copy.
  K.snapshot(X.fl);
  row('...nor is any of it in the graph', 'no', yes(text(X.snap).includes(tok)));
});

await section('forget', async () => {
  const X = newHome('forget');
  const t = Date.now() - 86400e3;
  const ctx = (n, src) => onApi(X, t + n * 1000, src);
  K.record('prompt', { branch: 'main', text: 'an ordinary request about the export writer' }, ctx(0));
  const leak = K.record('decision', { text: 'the leaked staging detail', source: 'stated' }, ctx(1, { via: 'fleet-know', slot: 'master' }));
  K.record('turn.end', { branch: 'main', status: 'done', said: 'a turn after it about the export writer' }, ctx(2));
  fs.appendFileSync(X.log, 'a torn line a purge must leave alone\n');
  const fileMode = 0o640;
  fs.chmodSync(X.log, fileMode);
  const page0 = kh(X, ['acme-api']).stdout;
  const f0 = kh(X, ['find', 'leaked']).stdout;
  row('forget: find prints the id forget takes', 'yes', yes(f0.includes(leak.id)));
  row('...the event is on the page before it is forgotten', 'yes', yes(page0.includes('leaked staging')));
  row('...and in the snapshot that read saved', 'yes', yes(text(X.snap).includes('leaked staging')));
  const r = kh(X, ['forget', leak.id]);
  // Before anything reads it: a read would rebuild it anyway, and hide a forget that left it.
  row('...forget takes it from the snapshot at once', 'no', yes(text(X.snap).includes('leaked staging')));
  row('...forget answers, and never repeats the text', '0 yes no', `${r.status} ${yes(/forgotten: k/.test(r.stdout))} ${yes(r.stdout.includes('leaked'))}`);
  row('...and says a paired machine keeps its copy until it fetches the tombstone', 'yes', yes(/paired machine that already fetched it keeps its copy until/.test(r.stdout)));
  row('...the page has dropped it', 'no', yes(kh(X, ['acme-api']).stdout.includes('leaked staging')));
  row('...find has too', 'no', yes(kh(X, ['find', 'leaked']).stdout.includes('leaked staging')));
  // find's no-match line repeats the query, so these match words the query does not hold.
  row('...while what is around it stands', 'yes yes', `${yes(/an ordinary request/.test(kh(X, ['find', 'export', 'writer']).stdout))} ${yes(/a turn after it/.test(kh(X, ['find', 'export', 'writer']).stdout))}`);
  const rc = kh(X, ['rebuild', '--check']);
  row('...the graph is the same folded on or rebuilt', '0 yes', `${rc.status} ${yes(/matches a rebuild/.test(rc.stdout))}`);
  row('...the line itself stays, without --purge', 'yes', yes(text(X.log).includes('leaked staging')));
  let ex = probe(X, 'return K.eventsForPeer({ tombstones: true });');
  row('...not served to a paired machine, and the tombstone is', 'no yes', `${yes(JSON.stringify(ex).includes('leaked staging'))} ${yes((ex.events || []).some(e => e.kind === K.FORGET && e.f.target === leak.id))}`);
  ex = probe(X, 'return K.eventsForPeer({});');
  row('...a client that did not ask for tombstones is not sent one, nor the event', 'no no', `${yes((ex.events || []).some(e => e.kind === K.FORGET))} ${yes(JSON.stringify(ex).includes('leaked staging'))}`);
  // Written while it was being forgotten, or re-recorded after: a late line under that id stays out.
  const raw = text(X.log).split('\n').find(l => l.includes(`"id":"${leak.id}"`));
  fs.appendFileSync(X.log, raw + '\n');
  row('...the same event landing again stays forgotten', 'no', yes(kh(X, ['acme-api']).stdout.includes('leaked staging')));
  // The refusals, and what they leave behind.
  const before = text(X.log);
  const un = kh(X, ['forget', 'k0000000000000000']);
  row('forget: an id nothing holds is refused and writes nothing', '1 yes', `${un.status} ${yes(text(X.log) === before)}`);
  const off = kh(X, ['forget', leak.id, '--purge'], { CLAUDE_FLEET_KNOW: 'off' });
  row('...with the memory switched off it refuses aloud, and writes nothing', '1 yes yes', `${off.status} ${yes(/switched off/.test(off.stderr))} ${yes(text(X.log) === before)}`);
  // --purge: that one line, atomically, no backup.
  const ino0 = fs.statSync(X.log).ino;
  const ls0 = fs.readdirSync(X.fl).sort().join(' ');
  const was = text(X.log).split('\n');
  const pg = kh(X, ['forget', leak.id, '--purge']);
  const now = text(X.log).split('\n');
  row('--purge: answers, says it rewrote the lines', '0 yes', `${pg.status} ${yes(/purged: 2 lines rewritten/.test(pg.stdout))}`);
  row('...the text is gone from the log and the snapshot', 'no no', `${yes(text(X.log).includes('leaked staging'))} ${yes(text(X.snap).includes('leaked staging'))}`);
  row('...and only those lines changed: every other byte is what it was', 'yes', yes(was.length === now.length && was.every((l, n) => l === now[n] || l.includes(`"id":"${leak.id}"`))));
  row('...the torn line included', 'yes', yes(text(X.log).includes('a torn line a purge must leave alone')));
  row('...a new file renamed into place, with the mode it had', `yes ${fileMode.toString(8)}`, `${yes(fs.statSync(X.log).ino !== ino0)} ${(fs.statSync(X.log).mode & 0o777).toString(8)}`);
  row('...no temp file and no backup beside it', ls0, fs.readdirSync(X.fl).sort().join(' '));
  row('...a second purge has nothing to do', '0 yes', (() => { const a = kh(X, ['forget', leak.id, '--purge']); return `${a.status} ${yes(/already rewritten/.test(a.stdout))}`; })());
  const pc = kh(X, ['rebuild', '--check']);
  row('...and the graph still matches a rebuild', '0', pc.status);
  // Force the post-rename catch-up past its 1 MiB read boundary, and place a live append
  // between its writes. Use an alias on every platform: the purge resolves fleet dirs,
  // and matching its canonical path against /tmp (macOS: /private/tmp) never armed the hook.
  const tailHome = newHome('forget-tail');
  const tailAlias = path.join(tailHome.h, 'fleet-alias');
  fs.symlinkSync(tailHome.fl, tailAlias, 'dir');
  const tailRig = { ...tailHome, fl: tailAlias, log: path.join(tailAlias, K.LOG) };
  const zVictim = K.record('prompt', { text: 'the line to purge from the tail fixture' }, onApi(tailRig, t));
  const tailLog = fs.realpathSync(tailRig.log);
  const oldLog = fs.openSync(tailLog, 'a');
  const lateEvents = Array.from({ length: 5000 }, (_, n) => ({ ...fillerEvent(n), id: `klate${n}` }));
  function fillerEvent(n) {
    return K.makeEvent({ t: t + n + 1, kind: 'prompt', machine: 'laptop', profile: 'work', project: 'acme-api', src: {}, f: { text: 'written across the rename ' + n + ' ' + 'x'.repeat(300) } });
  }
  const during = fillerEvent(6000);
  const rename = fs.renameSync, write = fs.writeSync;
  let catchingUp = false, inserted = false;
  fs.renameSync = (from, to) => {
    const result = rename(from, to);
    if (to === tailLog) {
      // Hold the purge after rename, before its old-descriptor size check. These bytes
      // must go through catch-up; they cannot have been included in the pre-rename copy.
      fs.appendFileSync(oldLog, lateEvents.map(e => JSON.stringify(e) + '\n').join(''));
      catchingUp = true;
    }
    return result;
  };
  fs.writeSync = (...args) => {
    const n = write(...args);
    // Hold it again between catch-up writes. The live append finishes before the purge
    // can resume, so neither barrier depends on a second process getting scheduled.
    if (catchingUp && !inserted) { inserted = true; K.append(tailRig.fl, during); }
    return n;
  };
  let purged;
  try { purged = K.forget(zVictim.id, { purge: true, env: { ...base(), CLAUDE_FLEET_DIR: tailRig.fl } }); }
  finally { fs.renameSync = rename; fs.writeSync = write; fs.closeSync(oldLog); }
  const tailIds = new Set(); K.scanLog(tailRig.log, 0, e => tailIds.add(e.id));
  row('...a live append between catch-up writes leaves every event whole', 'yes yes 5000 yes',
    `${yes(purged.ok)} ${yes(inserted)} ${lateEvents.filter(e => tailIds.has(e.id)).length} ${yes(tailIds.has(during.id))}`);
  // A LINE HALF WRITTEN WHEN THE PURGE LOOKS. Linux shows a write that crosses a page one page at a
  // time, so a look at the log's size can end inside a line. Each rig below plants half a line on
  // the old descriptor at one moment and finishes it at another, as that writer would, with no
  // second process to schedule. 'before': the purge's last look sees half of it, the writer finishes
  // before the rename (its own look saw the old file, so it writes nothing again), and another
  // writer appends to the new file before the catch-up. 'during': the half appears past the rename
  // and is finished at the purge's next look. 'after': it is finished only once the purge has let
  // go, and the writer, looking, writes the whole line again. Taking the half line across the
  // rename glued the next line onto it in the first and the third, and lost both in the first.
  const halfRig = (name, when) => {
    const home = newHome(name);
    const alias = path.join(home.h, 'fleet-alias');
    fs.symlinkSync(home.fl, alias, 'dir');
    const rig = { ...home, fl: alias, log: path.join(alias, K.LOG) };
    const victim = K.record('prompt', { text: `the line to purge from ${name}` }, onApi(rig, t));
    const real = fs.realpathSync(rig.log);
    const old = fs.openSync(real, 'a');
    const ev = (n, text) => K.makeEvent({ t: t + n, kind: 'prompt', machine: 'laptop', profile: 'work', project: 'acme-api', src: {}, f: { text } });
    const half = ev(1, 'a line half written when the purge looked ' + 'x'.repeat(200));
    const after = ev(2, 'a line appended to the new file after the rename');
    const line = JSON.stringify(half), first = line.slice(0, line.length >> 1), rest = line.slice(line.length >> 1) + '\n';
    const finish = () => { fs.writeSync(old, rest); if (when !== 'before') fs.appendFileSync(real, line + '\n'); };
    const rename = fs.renameSync, open = fs.openSync, fstat = fs.fstatSync;
    let src = -1, tombed = false, renamed = false, finished = false, looks = 0;
    // forget appends its tombstone first, so the half line goes in at the purge's own open of the
    // log, after it: planted any earlier, the tombstone would be glued onto it
    fs.openSync = (p, flags, ...a) => {
      const fd = open(p, flags, ...a);
      if (p === real && !renamed) {
        if (flags === 'a') tombed = true;
        else if (flags === 'r' && tombed && src < 0) { src = fd; if (when === 'before') fs.writeSync(old, first); }
      }
      return fd;
    };
    fs.renameSync = (from, to) => {
      if (to === real && when === 'before') { fs.writeSync(old, rest); finished = true; }
      const r = rename(from, to);
      if (to === real) { renamed = true; if (when === 'before') K.append(rig.fl, after); else fs.writeSync(old, first); }
      return r;
    };
    fs.fstatSync = (fd, ...a) => {
      if (when === 'during' && renamed && fd === src && !finished && ++looks === 2) { finish(); finished = true; }
      return fstat(fd, ...a);
    };
    let ok;
    try { ok = K.forget(victim.id, { purge: true, env: { ...base(), CLAUDE_FLEET_DIR: rig.fl } }).ok; }
    finally { fs.openSync = open; fs.renameSync = rename; fs.fstatSync = fstat; }
    if (!finished) finish();
    fs.closeSync(old);
    const all = text(real).split('\n').filter(Boolean);
    const whole = (e) => all.some(l => { try { return JSON.parse(l).id === e.id; } catch { return false; } });
    const torn = all.filter(l => { try { JSON.parse(l); return false; } catch { return true; } });
    return { ok, whole: whole(half), after: whole(after), torn, first };
  };
  const hb = halfRig('forget-half-before', 'before');
  row('...a line half written at the purge\'s last look, and one appended after the rename: both whole, none torn', 'yes yes yes 0', `${yes(hb.ok)} ${yes(hb.whole)} ${yes(hb.after)} ${hb.torn.length}`);
  const hd = halfRig('forget-half-during', 'during');
  row('...half written past the rename and finished while the purge waits: carried whole, none torn', 'yes yes 0', `${yes(hd.ok)} ${yes(hd.whole)} ${hd.torn.length}`);
  const ha = halfRig('forget-half-after', 'after');
  row('...finished only after the purge let go: the half is a line of its own, and the whole line lands after it', 'yes yes yes', `${yes(ha.ok)} ${yes(ha.whole)} ${yes(ha.torn.length === 1 && ha.torn[0] === ha.first)}`);
  // A writer that keeps writing all through a purge loses nothing: the catch-up before the rename,
  // the old descriptor after it, and the writer's own look at whether it wrote to the log. The
  // last of those is a window of microseconds that lost a line in one purge of three, so a row
  // that purged once would pass on broken code most of the time. Eight rounds, the real append().
  //
  // EVERY ROUND STARTS FROM THE SAME LOG. Every purge ends in a rebuild that folds the whole log,
  // and an unthrottled writer outruns it where appends are cheap, so rounds sharing a log compound:
  // measured on Linux at about 3.7 times a round, 75k lines, 352k, 1.3M, 4.7M, and the Set below
  // threw "Set maximum size exceeded" at 2^24 in the fifth. Nothing in the product was failing. On
  // the Mac the same writer is twenty times slower, which is why this was only ever red on Linux.
  const Y = newHome('forget-race');
  const stopFile = path.join(DIR, 'forget-race.stop');
  const writerCode = (round) => `import fs from 'node:fs'; import * as K from ${JSON.stringify(path.join(ROOT, 'lib', 'know.mjs'))};
    let n = 0;
    while (!fs.existsSync(${JSON.stringify(stopFile)})) { K.append(${JSON.stringify(Y.fl)}, { id: 'kw${round}-' + n, v: 1, t: ${t + 100000} + n, kind: 'prompt', machine: 'laptop', profile: 'work', project: 'acme-api', src: {}, f: { text: 'written during the purge ' + n } }); n++; }
    process.stdout.write(String(n));`;
  const filler = K.makeEvent({ t: t + 1, rec: t + 1, kind: 'prompt', machine: 'laptop', profile: 'work', project: 'acme-api', src: { sock: 'cf-acme-api' }, f: { text: R('filler words about the webhook backoff ', 600) } });
  fs.mkdirSync(Y.fl, { recursive: true });
  fs.appendFileSync(Y.log, Array.from({ length: 3000 }, (_, n) => JSON.stringify({ ...filler, id: `kfill${n}` })).join('\n') + '\n');
  const fillerBytes = fs.statSync(Y.log).size;
  let wrote = 0, stayed = 0, failed = 0, left = 0, inherited = 0;
  for (let round = 0; round < 8; round++) {
    fs.rmSync(stopFile, { force: true });
    fs.truncateSync(Y.log, fillerBytes);
    fs.rmSync(Y.snap, { force: true });
    if (lines(Y.log).some(e => String(e.id).startsWith('kw'))) inherited++;
    const victim = K.record('prompt', { branch: 'main', text: `the line to purge ${round}` }, onApi(Y, t + round));
    const size = fs.statSync(Y.log).size;
    let said = '';
    const writer = spawn('node', ['--input-type=module', '-e', writerCode(round)], { env: { ...base(), HOME: Y.h }, stdio: ['ignore', 'pipe', 'ignore'] });
    writer.stdout.on('data', d => { said += d; });
    // 'close', not 'exit': a child's exit can be seen before the last of its stdout is read, and
    // the count it prints last is the book this row balances
    const exited = new Promise(res => writer.on('close', res));
    for (let i = 0; i < 400 && fs.statSync(Y.log).size === size; i++) await sleep(5);   // it is writing
    const purge = spawn('node', [KNOW, 'forget', victim.id, '--purge'], { env: { ...base(), HOME: Y.h }, stdio: 'ignore' });
    if (await new Promise(res => purge.on('exit', res))) failed++;
    fs.writeFileSync(stopFile, '');
    await exited;
    wrote += Number(said) || 0;
    const landed = new Set();
    K.scanLog(Y.log, 0, (e) => { if (String(e.id).startsWith(`kw${round}-`)) landed.add(e.id); });
    stayed += landed.size;
    if (text(Y.log).includes(`the line to purge ${round}`)) left++;
  }
  row('...a writer running all through eight purges loses no line', 'yes 0 yes 0', `${yes(wrote > 0)} ${failed} ${yes(stayed === wrote)} ${left}`);
  row('...and no round inherits the last one\'s log, so the rounds cannot compound', '0', inherited);
  fs.rmSync(Y.h, { recursive: true, force: true });
  // The catch-up's only exit used to be the file holding still. Here it never does: every look at
  // the file's size writes a line first. By the count of looks, not a clock, so it needs no race.
  const W = newHome('forget-never-still');
  const never = K.record('prompt', { branch: 'main', text: 'the line a busy fleet still purges' }, onApi(W, t));
  const still = probe(W, `const fs = (await import('node:fs')).default;
    const log = process.env.HOME + '/.claude/fleet/' + K.LOG, real = fs.fstatSync;
    let looks = 0;
    fs.fstatSync = (...a) => {
      if (++looks > 300) throw new Error('the catch-up never ended');
      fs.appendFileSync(log, JSON.stringify({ id: 'ktick' + looks, v: 1, t: ${t} + looks, kind: 'prompt', machine: 'laptop', profile: 'work', project: 'acme-api', src: {}, f: { text: 'tick' } }) + '\\n');
      return real(...a);
    };
    const r = K.forget(${JSON.stringify(never.id)}, { purge: true });
    const wrote = looks;
    fs.fstatSync = real;
    let landed = 0;
    K.scanLog(log, 0, (e) => { if (String(e.id).startsWith('ktick')) landed++; });
    return { ok: r.ok, wrote, landed, gone: !fs.readFileSync(log, 'utf8').includes('the line a busy fleet still purges') };`);
  row('...a purge finishes when the file never holds still, the text gone and every line kept', 'yes yes yes', still.failed || `${yes(still.ok)} ${yes(still.gone)} ${yes(still.wrote > 0 && still.wrote === still.landed)}`);
  fs.rmSync(W.h, { recursive: true, force: true });
  // The cache of a paired machine, as a fetch fills it. Its tombstones reach that file and no other.
  const Z = newHome('forget-peer');
  const pf = K.peerFiles(Z.fl, 'vm');
  const ev = (text, n) => K.makeEvent({ t: t + n, rec: t + n, kind: 'prompt', machine: 'vm', profile: 'work', project: 'acme-api', src: { sock: 'cf-acme-api', session: 's-vm' }, f: { branch: 'main', text } });
  const tomb = (target, n) => K.makeEvent({ t: t + n, rec: t + n, kind: K.FORGET, machine: 'vm', profile: 'work', project: '', src: { via: 'fleet-know' }, f: { target } });
  const kept = ev('a request that stays', 1000), gone = ev('a request the vm forgot', 2000), both = ev('never written here', 3000);
  K.ingestPeerEvents(pf, 'vm', [kept, gone], 0, t);
  row('a fetch caches the events', 'yes yes', `${yes(text(pf.log).includes('a request that stays'))} ${yes(text(pf.log).includes('a request the vm forgot'))}`);
  K.ingestPeerEvents(pf, 'vm', [tomb(gone.id, 4000)], 0, t);
  row('...its tombstone, later: the cached copy is gone from the disk', 'no yes', `${yes(text(pf.log).includes('a request the vm forgot'))} ${yes(text(pf.log).includes('a request that stays'))}`);
  K.ingestPeerEvents(pf, 'vm', [gone], 0, t);
  row('...and the overlap of the next fetch does not bring it back', 'no', yes(text(pf.log).includes('a request the vm forgot')));
  K.ingestPeerEvents(pf, 'vm', [both, tomb(both.id, 5000)], 0, t);
  // By its line, not its text: written and then purged leaves no text either, and a stub.
  const hasLine = () => lines(pf.log).some(e => e.id === both.id);
  row('...a tombstone on the same page as its target: the target is never written', 'no', yes(hasLine()));
  K.ingestPeerEvents(pf, 'vm', [both], 0, t);
  row('...nor by the overlap of the fetch after that', 'no', yes(hasLine()));
  const added = K.ingestPeerEvents(pf, 'vm', [ev(`scrub ${SECRET_SAMPLES['github-token'][0]}`, 6000)], 0, t);
  row('...a line from a machine without the table is scrubbed on arrival', '1 no yes', `${added.added} ${yes(text(pf.log).includes(SECRET_SAMPLES['github-token'][0]))} ${yes(text(pf.log).includes('[redacted:github-token]'))}`);
  // A forget of a cached copy says the machine it came from still has it.
  const lc = K.record('prompt', { text: 'local one' }, onApi(Z, t));
  const fp = kh(Z, ['forget', kept.id]);
  row('...forgetting a cached copy here says the machine it came from still holds it', '0 yes no', `${fp.status} ${yes(/vm's event: the machine it came from still holds it/.test(fp.stdout))} ${yes(/paired machine that already fetched/.test(fp.stdout))}`);
  row('...while the local log is untouched', 'yes', yes(text(Z.log).includes(lc.id)));
});

// ══ the page's DECISIONS: the owner's and the lead's, with the workers' counted ═══════════════
// Every worker's fleet-ack is stored as a worker decision, so on a busy project they outnumbered
// what the owner decided and pushed it below the cap. The page filters at read time; the events are
// untouched, which is the last row: the same log, read both ways.
await section('page-decisions', () => {
  const X = newHome('page-decisions');
  const t = Date.now() - 86400e3;
  let n = 0;
  const put = (kind, f, src) => K.record(kind, f, { fleetDir: X.fl, project: 'acme-api', sock: 'cf-acme-api', t: t + (n++) * 1000, src });
  put('decision', { text: 'o-owner-decided', source: 'stated' }, { via: 'fleet-know', by: 'terminal' });
  put('decision', { text: 'l-lead-decided', source: 'stated' }, { via: 'fleet-know', slot: 'master' });
  put('ack', { worker: 'w1', branch: 'fix/a', repo: 'acme/acme-api', understood: 'first ack', decisions: 'a1-first-ack' }, { via: 'ack', slot: 'w1' });
  put('ack', { worker: 'w2', branch: 'fix/b', repo: 'acme/acme-api', understood: 'second ack', decisions: 'a2-second-ack' }, { via: 'ack', slot: 'w2' });
  put('decision', { text: 'w-worker-decided', source: 'stated' }, { via: 'fleet-know', slot: 'api-fix' });
  const seen = (out) => ['o-owner', 'l-lead', 'a1-first', 'a2-second', 'w-worker'].map(k => (out.includes(k) ? '1' : '0')).join('');
  const before = fs.readFileSync(X.log, 'utf8');
  const page = kh(X, ['acme-api']).stdout, all = kh(X, ['acme-api', '--all']).stdout, tr = kh(X, ['acme-api', '--trusted']).stdout;
  row('page decisions: by default the owner\'s and the lead\'s, not the workers\'', '11000', seen(page));
  row('...and the one line counts what was left out', '1 yes', `${(page.match(/^ {2}\+\d+ from workers: --all$/gm) || []).length} ${yes(/^ {2}\+3 from workers: --all$/m.test(page))}`);
  row('...it is the last line of the section', 'yes', yes((() => { const L = page.split('\n'), i = L.findIndex(l => /^ {2}\+3 from workers/.test(l)); return i > 0 && L[i - 1].startsWith('  • ') && !(L[i + 1] || '').startsWith('  '); })()));
  row('--all: every decision, and no count line', '11111 0', `${seen(all)} ${(all.match(/from workers/g) || []).length}`);
  row('--trusted: still only the owner\'s and the lead\'s, with no count line of its own', '11000 0', `${seen(tr)} ${(tr.match(/from workers/g) || []).length}`);
  const j = kjson(X, ['acme-api']);
  row('--json keeps every decision, each with its authority', 'owner lead worker worker worker', ['o-owner', 'l-lead', 'a1-first', 'a2-second', 'w-worker'].map(k => (j.decisions || []).find(d => d.text.startsWith(k))?.authority).join(' '));
  row('...and the log was not rewritten by reading it', 'yes', yes(fs.readFileSync(X.log, 'utf8').startsWith(before)));
  // Nothing to hide: no line.
  const Z = newHome('page-decisions-none');
  K.record('decision', { text: 'only-the-owner', source: 'stated' }, { fleetDir: Z.fl, project: 'acme-api', sock: 'cf-acme-api', t, src: { via: 'fleet-know', by: 'terminal' } });
  const zp = kh(Z, ['acme-api']).stdout;
  row('...with nothing left out there is no count line', 'yes 0', `${yes(zp.includes('only-the-owner'))} ${(zp.match(/from workers/g) || []).length}`);
  // A worker's decision older than a week was counted under EARLIER; it is not counted twice.
  const O = newHome('page-decisions-old');
  K.record('decision', { text: 'old-worker-guess', source: 'stated' }, { fleetDir: O.fl, project: 'acme-api', sock: 'cf-acme-api', t: Date.now() - 40 * 86400e3, src: { via: 'fleet-know', slot: 'api-fix' } });
  K.record('session.start', { branch: 'main' }, { fleetDir: O.fl, project: 'acme-api', sock: 'cf-acme-api', t: Date.now(), src: { via: 'hook', session: 's-api', slot: 'master' } });
  const op = kh(O, ['acme-api']).stdout;
  row('...a worker\'s old decision is counted once: as left out, not also as earlier', '1 0', `${(op.match(/^ {2}\+1 from workers: --all$/gm) || []).length} ${(op.match(/EARLIER.*decision/g) || []).length}`);
});

await section('authority', () => {
  // On the fixture fleet, which holds a lead's decision and a worker's ack.
  const b = know(['acme-api', '--all']).stdout;
  row('authority: a lead\'s decision says so', 'yes', yes(/• \[lead\] Keep the v1 export endpoint/.test(b)));
  row('...a worker\'s fleet-ack says so', 'yes', yes(/• \[worker\] RFC 4180 quoting/.test(b)));
  row('...what the project is says who wrote it', 'yes', yes(/what it is +The public REST API.*\[lead\]$/m.test(b)));
  const j = knowJ(['acme-api']);
  row('...and the JSON carries it', 'lead worker lead', `${(j.decisions || []).find(d => /v1 export/.test(d.text))?.authority} ${(j.decisions || []).find(d => /RFC 4180/.test(d.text))?.authority} ${j.aboutAuthority}`);
  const tr = know(['acme-api', '--trusted']).stdout;
  row('--trusted: keeps the lead\'s, drops the worker\'s', 'yes no', `${yes(tr.includes('Keep the v1 export'))} ${yes(tr.includes('RFC 4180'))}`);
  row('...says it is narrowed', 'yes', yes(/only what owner or lead said/.test(tr)));
  row('...what happened is not narrowed: the PRs and what waits stay', 'yes yes', `${yes(tr.includes('PR #1184'))} ${yes(/waits on you/.test(tr))}`);
  const X = newHome('authority');
  const t = Date.now() - 86400e3;
  let n = 0;
  const put = (kind, f, src) => K.record(kind, f, { fleetDir: X.fl, project: 'acme-api', sock: 'cf-acme-api', t: t + (n++) * 1000, src });
  const lead = { via: 'fleet-know', slot: 'master' }, worker = { via: 'fleet-know', slot: 'api-fix' };
  put('decision', { text: 'a-lead-said', source: 'stated' }, lead);
  put('decision', { text: 'b-worker-said', source: 'stated' }, worker);
  put('decision', { text: 'c-nobody-said', source: 'stated' }, {});
  put('decision', { text: 'd-owner-terminal', source: 'stated' }, { via: 'fleet-know', by: 'terminal' });
  put('decision', { text: 'e-owner-reply', source: 'reply' }, { via: 'mod', session: 's-api', slot: 'master' });
  put('decision', { text: 'f-owner-prompt', source: 'prompt' }, { via: 'mod', session: 's-api', slot: 'api-fix' });
  put('decision', { text: 'g-the-model', source: 'inferred', inferred: true }, { via: 'infer', session: 's-api', slot: 'master' });
  put('decision', { text: 'h-model-unmarked', source: 'stated' }, { via: 'infer', session: 's-api', slot: 'master' });
  put('decision', { text: 'i-forged', source: 'stated', authority: 'owner' }, worker);
  put('ack', { worker: 'master', branch: 'fix/x', repo: 'acme/acme-api', decisions: 'j-ack-from-the-lead-slot' }, { via: 'ack', slot: 'master' });
  const by = (d) => (kjson(X, ['acme-api']).decisions || []).find(x => x.text.startsWith(d))?.authority;
  // The page lists five, and these are all recent, so read them all from the graph.
  const g = K.rebuild(X.fl, { save: false }).graph;
  const auth = (s) => Object.values(g.nodes).find(x => x.type === 'decision' && String(K.attr(x, 'text')).startsWith(s))?.a.authority?.[0];
  row('derived from the source: a lead, a worker', 'lead worker', `${auth('a-')} ${auth('b-')}`);
  row('...a write that says nothing fails closed, to worker', 'worker', auth('c-'));
  row('...the owner: their own terminal, a ledger reply, their prompt', 'owner owner owner', `${auth('d-')} ${auth('e-')} ${auth('f-')}`);
  row('...the model, marked or only by its path', 'model model', `${auth('g-')} ${auth('h-')}`);
  row('...a field claiming authority is not believed', 'worker', auth('i-'));
  row('...fleet-ack is a worker\'s whatever slot ran it', 'worker', auth('j-'));
  row('...and it is not stored in the log: the fold derives it', 'no', yes(lines(X.log).some(e => e.f.authority && e.f.text !== 'i-forged')));
  const trusted = probe(X, 'const v = await K.view({ sync: false }); const b = K.brief(v, "acme-api", { authority: K.TRUSTED }); const a = K.brief(v, "acme-api"); return { t: b.decisions.map(d => d.authority), all: a.decisions.length };');
  row('the reader option: owner and lead only', 'yes', yes((trusted.t || []).length > 0 && trusted.t.every(a => a === 'owner' || a === 'lead')));
  row('...its list of two is the one the next phase imports', 'owner lead', K.TRUSTED.join(' '));
  // What the project is: the newest for a plain read, the last trusted one for a narrowed read.
  const Y = newHome('authority-about');
  let m2 = 0;
  const putY = (kind, f, src) => K.record(kind, f, { fleetDir: Y.fl, project: 'acme-api', sock: 'cf-acme-api', t: t + (m2++) * 1000, src });
  putY('project.about', { text: 'the lead wrote this line' }, lead);
  putY('project.about', { text: 'a worker wrote this one since' }, worker);
  putY('relate', { rel: 'depends-on', to: 'billing-svc' }, lead);
  putY('relate', { rel: 'depends-on', to: 'toolbox' }, worker);
  const plain = kh(Y, ['acme-api']).stdout, narrow = kh(Y, ['acme-api', '--trusted']).stdout;
  row('what it is: a plain read takes the newest and says whose', 'yes', yes(/what it is +a worker wrote this one since +\[worker\]/.test(plain)));
  row('...a narrowed read keeps the last line a lead wrote', 'yes', yes(/what it is +the lead wrote this line +\[lead\]/.test(narrow)));
  row('depends on: a worker\'s is tagged, a lead\'s reads plain', 'yes', yes(/depends on +billing-svc, toolbox \[worker\]/.test(plain)));
  row('...and a narrowed read drops the worker\'s', 'yes', yes(/depends on +billing-svc$/m.test(narrow)));
  const Z = newHome('authority-none');
  K.record('project.about', { text: 'only a worker has said' }, { fleetDir: Z.fl, project: 'acme-api', sock: 'cf-acme-api', t, src: worker });
  row('...and with no trusted line it says so, rather than the worker\'s', 'yes no', (() => { const o = kh(Z, ['acme-api', '--trusted']).stdout; return `${yes(/what it is +\(nothing from owner or lead\)/.test(o))} ${yes(o.includes('only a worker'))}`; })());
  // A request already says whose ask it is. Closed after a week it is counted, and the count
  // follows the filter too.
  const W = newHome('authority-req');
  const mk = (kind, f, tt, src = { via: 'mod', session: 's-api', slot: 'master' }) => K.record(kind, f, { fleetDir: W.fl, project: 'acme-api', sock: 'cf-acme-api', t: tt, src });
  mk('request.open', { req: 's-api/1', text: 'from the owner', source: 'user', state: 'open' }, t);
  mk('request.open', { req: 's-api/2', text: 'from a lead', source: 'fleet', state: 'open' }, t + 1);
  mk('request.open', { req: 's-api/3', text: 'a promise', source: 'promise', state: 'open' }, t + 2);
  const reqs = kjson(W, ['acme-api']).openRequests || [];
  const rq = (s) => (reqs.find(r => r.text === s) || {}).authority;
  row('a request\'s authority is the ledger\'s word for whose ask it is', 'owner lead worker', `${rq('from the owner')} ${rq('from a lead')} ${rq('a promise')}`);
  const longAgo = t - 30 * 86400e3;
  mk('decision', { text: 'old from a lead', source: 'stated' }, longAgo, lead);
  mk('decision', { text: 'old from a worker', source: 'stated' }, longAgo + 1, worker);
  // The old lead decision is listed now, since it has not closed, and only the worker's is counted.
  row('...and the count of old decisions follows the filter', '1 0', `${kjson(W, ['acme-api']).earlier?.decisions} ${kjson(W, ['acme-api', '--trusted']).earlier?.decisions}`);
  // The owner's own terminal, for real: a pty. Beside it the same command in the three cases
  // that look like one and are not.
  const V = newHome('authority-tty');
  const q = (s) => `'${s}'`;
  // ONE SERVER FOR ALL FOUR PANES, held open by a session of its own. Each pane is a session whose
  // command ends when its decide does, and a tmux server with no session left exits. A new-session
  // that reaches it while it is on its way out is closed unanswered: tmux 3.4 says "server exited
  // unexpectedly" and runs nothing, so the decide this row reads was never made and the row read
  // `undefined` (3 of 15 runs against a 3.4 build, every one with that line from new-session; 0 of
  // 15 on 3.7b, whose exit is too quick to be caught in). The keeper's `cat` reads its own pane and
  // so never ends; kill-server below takes it.
  const tmuxA = (...a) => spawnSync('tmux', ['-L', 'know-authority', ...a], { env: base(), encoding: 'utf8' });
  const kept = tmuxA('new-session', '-d', '-s', 'keep', 'cat');
  const notRun = kept.status === 0 ? [] : [`keeper: ${(kept.stderr || '').trim()}`];
  const inPane = (label, prefix) => {
    const cmd = `${prefix} HOME=${q(V.h)} CLAUDE_FLEET_KNOW_MACHINE=laptop node ${q(KNOW)} decide acme-api ${q(label)}`;
    const r = tmuxA('new-session', '-d', '-x', '120', '-y', '30', 'sh', '-c', cmd);
    if (r.status !== 0) { notRun.push(`${label}: ${(r.stderr || '').trim()}`); return; }
    if (!waitFor(() => text(V.log).includes(label))) notRun.push(`${label}: no decision in 8s`);
  };
  const clean = 'env -u CLAUDECODE -u CLAUDE_FLEET_SLOT';
  inPane('tty-plain', clean);
  inPane('tty-agent', `${clean} CLAUDECODE=1`);
  inPane('tty-slot', `${clean} CLAUDE_FLEET_SLOT=master`);
  inPane('tty-worker', `${clean} CLAUDE_FLEET_SLOT=api-fix`);
  tmuxA('kill-server');
  row('the four panes all ran', '', notRun.join('; '));
  run('node', [KNOW, 'decide', 'acme-api', 'no-tty'], { home: V.h, env: { CLAUDECODE: '' } });
  const vg = K.rebuild(V.fl, { save: false }).graph;
  const vauth = (s) => Object.values(vg.nodes).find(x => x.type === 'decision' && K.attr(x, 'text') === s)?.a.authority?.[0];
  row('decide at a person\'s terminal, in a real pty: owner', 'owner', vauth('tty-plain'));
  row('...an agent\'s shell with a pty is not', 'worker', vauth('tty-agent'));
  row('...a fleet pane is its slot: the lead, a worker', 'lead worker', `${vauth('tty-slot')} ${vauth('tty-worker')}`);
  row('...and with no terminal at all, nothing to claim', 'worker', vauth('no-tty'));
});

await section('said', () => {
  const X = newHome('said');
  const t = Date.now() - 86400e3;
  const question = 'Which plan tier should the rate limit apply to?';
  const long = `Opened PR #1170 for the export. ${R('The writer quotes every field. ', 3000)}${question}`;
  const put = (f, n) => { K.record('turn.end', { branch: 'main', status: 'done', ...f }, onApi(X, t + n * 1000)); return lines(X.log).pop().f; };
  const a = put({ said: long }, 1);
  row('said: a long turn keeps the question at its end', 'yes', yes(a.said.endsWith(question)));
  row('...and how it opened', 'yes', yes(a.said.startsWith('Opened PR #1170')));
  row('...with a mark where it was cut', 'yes', yes(a.said.includes(' […] ')));
  row('...within the cap, head and tail about two to one', 'yes yes', `${yes(a.said.length <= K.TEXT_CAP)} ${yes(a.said.indexOf(' […] ') >= K.TEXT_CAP * 0.6)}`);
  const exact = R('abcd ', K.TEXT_CAP).slice(0, K.TEXT_CAP - 1) + 'z';
  row('...one that fits is left exactly as it was', 'yes', yes(put({ said: exact }, 2).said === exact));
  row('...one past the cap is cut, and stays within it', 'yes', yes((() => { const x = put({ said: `${exact}y` }, 3).said; return x.includes(' […] ') && x.length <= K.TEXT_CAP && x.endsWith('zy'); })()));
  row('...every other text still keeps its head', 'yes no', (() => { const x = put({ said: 'short', note: long }, 4).note; return `${yes(x.endsWith('…'))} ${yes(x.includes(question))}`; })());
  // An oversized line sheds its longest texts until it fits: the question survives that too.
  const fields = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`x${i}`, R('filler ', 1400)]));
  const shed = put({ ...fields, said: long }, 5);
  row('...a line over its cap sheds down to the two ends as well', 'yes yes', `${yes(shed.said.length <= 200)} ${yes(shed.said.endsWith('apply to?'))}`);
  // Through the real Stop hook, with a secret in it.
  const tok = SECRET_SAMPLES['github-token'][0];
  run('bash', [path.join(ROOT, 'hooks', 'fleet-event.sh')], {
    home: H,
    env: { CLAUDE_FLEET_DIR: FL, CLAUDE_CONFIG_DIR: path.join(H, '.claude'), CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'api-long', CLAUDE_FLEET_NOTIFIER: 'off' },
    input: JSON.stringify({ session_id: 's-long', cwd: REPO, hook_event_name: 'Stop', last_assistant_message: `${tok} ${long}` }),
  });
  waitFor(() => lines(LOGF).some(e => e.kind === 'turn.end' && e.src && e.src.session === 's-long'));
  const s = (lines(LOGF).find(e => e.kind === 'turn.end' && e.src && e.src.session === 's-long') || { f: {} }).f.said || '';
  row('...through the real Stop hook: the question kept, the token not', 'yes no yes', `${yes(s.endsWith(question))} ${yes(s.includes(tok))} ${yes(s.includes('[redacted:github-token]'))}`);
});

// ══ phase B: rules, facts that close, the lead's briefing, compaction, reads ══════════════
// What a lead is told at the start of a session has to be right on the day something changes, so
// the two checks that matter most here are knowledge update (what closed is never read as
// current, wherever it is read) and abstention (what was never recorded says so). Each writes
// through the real command or the real hook, and reads back through the real command or hook.
const LEAD = { CLAUDE_FLEET_SLOT: 'master' }, WORKER = { CLAUDE_FLEET_SLOT: 'api-fix' };
const OWNER_SRC = { via: 'fleet-know', by: 'terminal' }, LEAD_SRC = { via: 'fleet-know', slot: 'master' }, WORKER_SRC = { via: 'fleet-know', slot: 'api-fix' };
const twoProfiles = (name) => {
  const X = newHome(name);
  const pl = path.join(X.h, '.claude-personal', 'fleet');
  fs.mkdirSync(pl, { recursive: true });
  fs.writeFileSync(path.join(X.h, '.config', 'ghostfleet', 'projects'),
    `acme-api\t${X.h}/gf-demo/acme-api\twork\nacme-web\t${X.h}/gf-demo/acme-web\twork\nbilling-svc\t${X.h}/gf-demo/billing-svc\tpersonal\n`);
  return { ...X, pl, plog: path.join(pl, K.LOG) };
};
const asJson = (r) => { try { return JSON.parse(r.stdout); } catch { return {}; } };
const idOf = (r) => asJson(r).id || '';
const ruleAdd = (X, words, opts = [], env = LEAD) => kh(X, ['rule', 'add', words, ...opts, '--json'], env);
const ruleList = (X, ...a) => kh(X, ['rule', 'list', ...a]).stdout;
const ofKind = (X, kind) => lines(X.log).filter(e => e.kind === kind);
const seed = (X, project = 'acme-api', sock = 'cf-acme-api') => K.record('session.start', { branch: 'main' }, { fleetDir: X.fl, project, sock, t: Date.now(), src: { via: 'hook', session: `s-${project}`, slot: 'master' } });

await section('rules', () => {
  const X = twoProfiles('rules');
  seed(X); seed(X, 'acme-web', 'cf-acme-web');
  const pro = ruleAdd(X, 'Keep the v1 export until acme-web moves', ['--scope', 'project:acme-api', '--why', 'acme-web still calls it', '--quote', 'not before the move']);
  const prf = ruleAdd(X, 'Every project ships through a PR', ['--scope', 'profile']);
  const all = ruleAdd(X, 'Never paste a live log into a PR', ['--scope', 'all']);
  row('rule add: a lead\'s is live at once, and says its scope', 'live project:acme-api', `${asJson(pro).state} ${asJson(pro).scope}`);
  const j = asJson(kh(X, ['rule', 'list', 'acme-api', '--json']));
  row('rule list: the most specific first', 'project:acme-api profile all', (j.live || []).map(r => r.scope).join(' '));
  const out = ruleList(X, 'acme-api');
  row('...and it says which wins, in words', 'yes', yes(/most specific wins: project: beats profile beats all/.test(out)));
  row('...with the why and the words they came from', 'yes yes', `${yes(/acme-web still calls it/.test(out))} ${yes(/not before the move/.test(out))}`);
  row('...a rule of another project does not apply here', 'no yes', `${yes(/Keep the v1 export/.test(ruleList(X, 'acme-web')))} ${yes(/ships through a PR/.test(ruleList(X, 'acme-web')))}`);
  const page = kh(X, ['acme-api']).stdout;
  row('the project page carries them, under the same order', 'yes yes', `${yes(/RULES  most specific wins/.test(page))} ${yes(/Never paste a live log/.test(page))}`);
  row('the scope is checked, and nothing is written when it is wrong', '2 1 3', `${kh(X, ['rule', 'add', 'x', '--scope', 'everywhere'], LEAD).status} ${kh(X, ['rule', 'add', 'x', '--scope', 'project:no-such-project'], LEAD).status} ${ofKind(X, 'rule').length}`);
  K.record('rule', { text: 'scope the fold will not read', scope: 'everywhere' }, { fleetDir: X.fl, project: K.NO_PROJECT, t: Date.now(), src: LEAD_SRC });
  row('...and a line written by hand with a bad scope is no rule', 'no', yes(/fold will not read/.test(ruleList(X, 'acme-api'))));
  row('with no --scope: the project the session is in', 'project:acme-api', asJson(ruleAdd(X, 'default scope here', [], { ...LEAD, CLAUDE_FLEET_SOCK: 'cf-acme-api' })).scope);
  row('...and with no project to name, the profile, which it says', 'profile', asJson(ruleAdd(X, 'default scope nowhere')).scope);

  // A worker's rule is a proposal until somebody trusted says yes.
  const prop = ruleAdd(X, 'Run the export job twice', ['--scope', 'project:acme-api'], WORKER);
  row('a worker\'s rule is proposed', 'proposed worker', `${asJson(prop).state} ${asJson(prop).authority}`);
  const pj = asJson(kh(X, ['rule', 'list', 'acme-api', '--json']));
  const inLive = (o, re) => (o.live || []).some(r => re.test(r.text));
  row('...is listed apart, not as a rule', 'no yes', `${yes(inLive(pj, /export job twice/))} ${yes((pj.proposed || []).some(r => /export job twice/.test(r.text)))}`);
  row('...and says so', 'yes', yes(/PROPOSED — not rules until/.test(ruleList(X, 'acme-api'))));
  row('...and the page does not show its text', 'no yes', (() => { const t = kh(X, ['acme-api']).stdout; return `${yes(/export job twice/.test(t))} ${yes(/1 proposed, not in force/.test(t))}`; })());
  const w0 = ofKind(X, 'rule.accept').length;
  row('a worker cannot accept it', '1 0', `${kh(X, ['rule', 'accept', idOf(prop)], WORKER).status} ${ofKind(X, 'rule.accept').length - w0}`);
  K.record('rule.accept', { target: idOf(prop) }, { fleetDir: X.fl, project: K.NO_PROJECT, t: Date.now(), src: WORKER_SRC });
  row('...and a line that claims it changes nothing', 'no', yes(inLive(asJson(kh(X, ['rule', 'list', 'acme-api', '--json'])), /export job twice/)));
  K.record('rule', { text: 'promoted by a field', scope: 'all', authority: 'owner', source: 'prompt', by: 'terminal' }, { fleetDir: X.fl, project: K.NO_PROJECT, t: Date.now(), src: WORKER_SRC });
  row('...and neither does a field claiming the owner', 'no', yes(inLive(asJson(kh(X, ['rule', 'list', 'acme-api', '--json'])), /promoted by a field/)));
  row('a lead can', '0', kh(X, ['rule', 'accept', idOf(prop)], LEAD).status);
  const pa = asJson(kh(X, ['rule', 'list', 'acme-api', '--json']));
  const acc = (pa.live || []).find(r => /export job twice/.test(r.text)) || {};
  row('...and it stands on the lead\'s word from then', 'lead no', `${acc.authority} ${yes((pa.proposed || []).some(r => /export job twice/.test(r.text)))}`);
  row('...so the worker who proposed it can no longer close it', '1', kh(X, ['rule', 'close', idOf(prop)], WORKER).status);

  // Never decays, whatever its age.
  const old = Date.now() - 400 * 86400e3;
  K.record('rule', { text: 'Said four hundred days ago', scope: 'profile' }, { fleetDir: X.fl, project: K.NO_PROJECT, t: old, rec: old, src: OWNER_SRC });
  row('a rule never decays', 'yes yes', `${yes(/four hundred days ago/.test(ruleList(X, 'acme-api')))} ${yes(/four hundred days ago/.test(kh(X, ['acme-api']).stdout))}`);
  row('...and the owner\'s comes first within its scope', 'owner', ((asJson(kh(X, ['rule', 'list', 'acme-api', '--json'])).live || []).find(r => r.scope === 'profile') || {}).authority);

  // Closing, in both directions of who may.
  const closeMe = idOf(ruleAdd(X, 'Close this one later', ['--scope', 'profile']));
  const before = Date.now(); sleep(3);
  row('a worker cannot close a lead\'s rule', '1', kh(X, ['rule', 'close', closeMe], WORKER).status);
  K.record('rule.close', { target: closeMe }, { fleetDir: X.fl, project: K.NO_PROJECT, t: Date.now(), src: WORKER_SRC });
  row('...and a line that claims it changes nothing', 'yes', yes(/Close this one later/.test(ruleList(X, 'acme-api'))));
  const ownerRule = K.record('rule', { text: 'The owner said this', scope: 'all' }, { fleetDir: X.fl, project: K.NO_PROJECT, t: Date.now(), src: OWNER_SRC });
  row('a lead cannot close the owner\'s', '1 yes', `${kh(X, ['rule', 'close', ownerRule.id], LEAD).status} ${yes(/The owner said this/.test(ruleList(X, 'acme-api')))}`);
  row('close: a reason is taken', '0', kh(X, ['rule', 'close', closeMe, '--reason', 'done with it'], LEAD).status);
  const afterClose = Date.now() + 1;
  row('...it is no longer current, on the list or the page', 'no no', `${yes(/Close this one later/.test(ruleList(X, 'acme-api')))} ${yes(/Close this one later/.test(kh(X, ['acme-api']).stdout))}`);
  row('...and --at before the close still reads it, and after does not', 'yes no', `${yes(/Close this one later/.test(ruleList(X, 'acme-api', '--at', String(before))))} ${yes(/Close this one later/.test(ruleList(X, 'acme-api', '--at', String(afterClose))))}`);
  row('...and the line is still in the log, for find', 'yes', yes(/Close this one later/.test(kh(X, ['find', 'close', 'this', 'one']).stdout)));
  row('closing what is already closed says so', '1', kh(X, ['rule', 'close', closeMe], LEAD).status);

  // Supersede, at every scope. A proposal to replace waits for its yes.
  for (const scope of ['project:acme-api', 'profile', 'all']) {
    const a = idOf(ruleAdd(X, `Old wording at ${scope}`, ['--scope', scope]));
    const before2 = Date.now(); sleep(3);
    const b = idOf(ruleAdd(X, `New wording at ${scope}`, ['--scope', scope, '--supersedes', a]));
    const now2 = ruleList(X, 'acme-api'), then = ruleList(X, 'acme-api', '--at', String(before2));
    const page2 = kh(X, ['acme-api']).stdout;
    row(`knowledge update, a rule (${scope}): the old is gone from the list and the page`, 'no no', `${yes(now2.includes(`Old wording at ${scope}`))} ${yes(page2.includes(`Old wording at ${scope}`))}`);
    row('...the new one reads in its place', 'yes', yes(now2.includes(`New wording at ${scope}`) && !!b));
    row('...and --at reads what it was', 'yes no', `${yes(then.includes(`Old wording at ${scope}`))} ${yes(then.includes(`New wording at ${scope}`))}`);
  }
  const keep = idOf(ruleAdd(X, 'Stands until somebody says yes', ['--scope', 'profile']));
  const repl = ruleAdd(X, 'A worker would replace it', ['--scope', 'profile', '--supersedes', keep], WORKER);
  row('a worker\'s proposal to replace: nothing moves yet', 'yes no', (() => { const o = ruleList(X, 'acme-web'); return `${yes(/Stands until somebody/.test(o.split('PROPOSED')[0]))} ${yes(/A worker would replace it/.test(o.split('PROPOSED')[0]))}`; })());
  kh(X, ['rule', 'accept', idOf(repl)], LEAD);
  row('...and on the yes, the replaced one closes', 'no yes', (() => { const o = ruleList(X, 'acme-web'); return `${yes(/Stands until somebody/.test(o))} ${yes(/A worker would replace it/.test(o))}`; })());
  const ownerKeep = K.record('rule', { text: 'Owner rule a lead cannot replace', scope: 'all' }, { fleetDir: X.fl, project: K.NO_PROJECT, t: Date.now(), src: OWNER_SRC });
  const replO = ruleAdd(X, 'A worker would replace the owner', ['--scope', 'all', '--supersedes', ownerKeep.id], WORKER);
  row('...but a lead cannot say yes to replacing the owner\'s', '1 yes', `${kh(X, ['rule', 'accept', idOf(replO)], LEAD).status} ${yes(/Owner rule a lead cannot/.test(ruleList(X, 'acme-web')))}`);
  const rulesBefore = ofKind(X, 'rule').length;
  const outright = ruleAdd(X, 'A lead would replace the owner outright', ['--scope', 'all', '--supersedes', ownerKeep.id]);
  // Refused rather than left to the fold: the new rule would go live beside the one it claims to replace.
  row('...nor replace it outright, and nothing is recorded', '1 0 yes', `${outright.status} ${ofKind(X, 'rule').length - rulesBefore} ${yes(/Owner rule a lead cannot/.test(ruleList(X, 'acme-web')))}`);
  row('--supersedes of a rule that does not exist is refused', '1', kh(X, ['rule', 'add', 'x', '--scope', 'profile', '--supersedes', 'knope'], LEAD).status);

  // The derived graph stays derived: rebuilt from the log it is the same, a doubled log folds to
  // one fact each, and the nameless rows make no project of their own.
  row('the graph with rules in it rebuilds to the same thing', '0', kh(X, ['rebuild', '--check']).status);
  const doubled = path.join(X.h, 'doubled.jsonl');
  fs.writeFileSync(doubled, text(X.log) + text(X.log));
  const same = probe(X, `const a = K.rebuild(${JSON.stringify(X.fl)}, { save: false }); const d = ${JSON.stringify(path.join(X.h, 'dbl'))}; (await import('node:fs')).mkdirSync(d, { recursive: true }); (await import('node:fs')).copyFileSync(${JSON.stringify(doubled)}, d + '/' + K.LOG); const b = K.rebuild(d, { save: false }); return { same: K.sameGraph(K.canonical(a.graph), K.canonical(b.graph)) };`);
  row('...every line twice folds to the same graph', 'true', String(same.same));
  row('...and no project called - appears', 'no', yes(/^-\s/m.test(kh(X, []).stdout)));
  // Complete, and caught up with the log, except that it knows nothing of rules: all it has against
  // it is its version, which is what has to refuse it. The hot list goes as well, because a recent
  // event is folded from there on top of the graph, and an emptied graph alone still answers.
  kh(X, ['rebuild']);
  const was = JSON.parse(text(X.snap));
  fs.writeFileSync(X.snap, JSON.stringify({ ...was, v: was.v - 1, graph: { nodes: {}, edges: {} }, hot: [], bytes: fs.statSync(X.log).size }));
  row('a snapshot from before rules is not trusted', 'yes', yes(/Never paste a live log/.test(ruleList(X, 'acme-api'))));
  row('forget reaches a rule', '0 no', `${kh(X, ['forget', idOf(all)]).status} ${yes(/Never paste a live log/.test(ruleList(X, 'acme-api')))}`);
});

await section('rules across profiles', () => {
  const X = twoProfiles('rules-share');
  const onPersonal = { ...LEAD, CLAUDE_CONFIG_DIR: path.join(X.h, '.claude-personal') };
  seed(X);
  ruleAdd(X, 'A rule of the work profile', ['--scope', 'all']);
  ruleAdd(X, 'Personal says this everywhere', ['--scope', 'all'], onPersonal);
  ruleAdd(X, 'Personal says this for itself', ['--scope', 'profile'], onPersonal);
  ruleAdd(X, 'Personal says this about billing', ['--scope', 'project:billing-svc'], onPersonal);
  const onlyAll = /Personal says this everywhere/, onlyProfile = /Personal says this for itself/, onlyProject = /Personal says this about billing/;
  const worksees = () => ruleList(X, 'acme-api');
  row('no rule crosses profiles by default', 'no no no', `${yes(onlyAll.test(worksees()))} ${yes(onlyProfile.test(worksees()))} ${yes(onlyProject.test(worksees()))}`);
  // billing-svc is the personal profile's, and the account is a boundary: it is read from there.
  const personalsees = () => kh(X, ['rule', 'list', 'billing-svc'], onPersonal).stdout;
  row('...and each still has its own', 'yes yes', `${yes(/A rule of the work profile/.test(worksees()))} ${yes(onlyAll.test(personalsees()))}`);
  row('a worker cannot opt a profile in', '1 no', `${kh(X, ['rule', 'share-from', 'personal'], WORKER).status} ${yes(onlyAll.test(worksees()))}`);
  K.record('rule.share', { from: 'personal' }, { fleetDir: X.fl, project: K.NO_PROJECT, t: Date.now(), src: WORKER_SRC });
  row('...and a line that claims it changes nothing', 'no', yes(onlyAll.test(worksees())));
  row('a profile that does not exist, or itself, is refused', '1 2', `${kh(X, ['rule', 'share-from', 'no-such'], LEAD).status} ${kh(X, ['rule', 'share-from', 'work'], LEAD).status}`);
  const pl0 = lines(X.plog).length;
  const sh = kh(X, ['rule', 'share-from', 'personal'], LEAD);
  row('share-from: the owner of the log says what crosses', '0 yes', `${sh.status} ${yes(/reads the `all` rules of personal/.test(sh.stdout))}`);
  row('...recorded in the receiving profile\'s log, not the giver\'s', '1 0', `${ofKind(X, 'rule.share').filter(e => e.src.slot === 'master').length} ${lines(X.plog).length - pl0}`);
  row('...an `all` rule crosses, and says where from', 'yes yes', `${yes(onlyAll.test(worksees()))} ${yes(/from personal/.test(worksees()))}`);
  row('...`profile` and `project:` do not', 'no no', `${yes(onlyProfile.test(worksees()))} ${yes(onlyProject.test(worksees()))}`);
  row('...and it goes one way', 'yes no', `${yes(onlyAll.test(personalsees()))} ${yes(/A rule of the work profile/.test(personalsees()))}`);
  const overThere = idOf(ruleAdd(X, 'A proposal over in personal', ['--scope', 'all'], { ...WORKER, CLAUDE_CONFIG_DIR: path.join(X.h, '.claude-personal') }));
  const theirs = idOf(ruleAdd(X, 'Read here, closed only there', ['--scope', 'all'], onPersonal));
  row('...and a lead here can neither accept nor close what it reads from there', '1 1 yes', `${kh(X, ['rule', 'accept', overThere], LEAD).status} ${kh(X, ['rule', 'close', theirs], LEAD).status} ${yes(/Read here, closed only there/.test(worksees()))}`);
  row('...while a lead there can', '0', kh(X, ['rule', 'close', theirs], onPersonal).status);
  row('...and another profile\'s proposal is that profile\'s to accept', 'no yes', `${yes(/A proposal over in personal/.test(worksees()))} ${yes(/A proposal over in personal/.test(personalsees()))}`);
  const b4 = Date.now(); sleep(3);
  kh(X, ['rule', 'share-from', 'personal', '--off'], LEAD);
  row('revoked: it stops crossing', 'no', yes(onlyAll.test(worksees())));
  row('...and --at before the revoke still reads it', 'yes', yes(onlyAll.test(ruleList(X, 'acme-api', '--at', String(b4)))));
  // A paired machine is not a profile that opted in, and neither direction carries a rule.
  const ev = lines(X.log).find(e => e.kind === 'rule');
  const pc = probe(X, `const rows = K.eventsForPeer({ after: 0 }); return { kinds: [...new Set((rows.events || rows).map(e => e.kind))] };`);
  row('a rule is never served to a paired machine', 'no', yes((pc.kinds || []).some(k => k.startsWith('rule'))));
  row('...while what happened still is', 'yes', yes((pc.kinds || []).includes('session.start')));
  const ing = probe(X, `const files = K.peerFiles(process.env.HOME + '/.claude/fleet', 'vm'); return K.ingestPeerEvents(files, 'vm', [${JSON.stringify({ ...ev, id: 'kfromapeer', machine: 'vm' })}], 0);`);
  row('...and one that arrives anyway is not kept', '0', String(ing.added));
});

await section('decisions and facts that close', () => {
  const X = twoProfiles('closing');
  seed(X); seed(X, 'acme-web', 'cf-acme-web');
  const page = (...a) => kh(X, ['acme-api', ...a]).stdout;
  const oldD = idOf(kh(X, ['decide', 'acme-api', 'Keep the v1 export endpoint', '--json'], LEAD));
  const b4 = Date.now(); sleep(3);
  row('the page prints a decision\'s id', 'yes', yes(page().includes(oldD) && !!oldD));
  const n0 = ofKind(X, 'decision').length;
  row('decide --supersedes: an id nobody has is refused, and nothing is recorded', '1 0', `${kh(X, ['decide', 'acme-api', 'x', '--supersedes', 'knope'], LEAD).status} ${ofKind(X, 'decision').length - n0}`);
  const webD = idOf(kh(X, ['decide', 'acme-web', 'A decision about the web app', '--json'], LEAD));
  const across = kh(X, ['decide', 'acme-api', 'x', '--supersedes', webD], LEAD);
  row('...and so is one about another project, in those words', '1 yes', `${across.status} ${yes(/acme-api has no decision/.test(across.stderr))}`);
  const webNode = () => JSON.stringify(K.derive(lines(X.log)).nodes[`decision:${webD}`]);
  const webBefore = webNode();
  K.record('decision', { text: 'hand-written close across projects', source: 'stated', supersedes: webD }, onApi(X, Date.now(), LEAD_SRC));
  row('...and a line that tries it changes nothing over there', 'yes yes', `${yes(kh(X, ['acme-web']).stdout.includes('A decision about the web app'))} ${yes(webNode() === webBefore)}`);
  row('...and a worker closing a lead\'s word', '1 yes', `${kh(X, ['decide', 'acme-api', 'x', '--supersedes', oldD], WORKER).status} ${yes(page().includes('Keep the v1 export endpoint'))}`);
  K.record('decision', { text: 'hand-written close', source: 'stated', supersedes: oldD }, onApi(X, Date.now(), WORKER_SRC));
  row('...and a line that claims it changes nothing', 'yes', yes(page().includes('Keep the v1 export endpoint')));
  const newD = kh(X, ['decide', 'acme-api', 'Drop the v1 export endpoint', '--supersedes', oldD, '--json'], LEAD);
  row('a lead closes it', '0', newD.status);
  row('knowledge update, a decision: the old is gone from the page', 'no yes', `${yes(page().includes('Keep the v1 export endpoint'))} ${yes(page().includes('Drop the v1 export endpoint'))}`);
  row('...and from a narrowed page', 'no yes', `${yes(page('--trusted').includes('Keep the v1 export endpoint'))} ${yes(page('--trusted').includes('Drop the v1 export endpoint'))}`);
  row('...and --at reads what held then', 'yes no', `${yes(page('--at', String(b4)).includes('Keep the v1 export endpoint'))} ${yes(page('--at', String(b4)).includes('Drop the v1 export endpoint'))}`);
  row('closing it twice says so', '1', kh(X, ['decide', 'acme-api', 'x', '--supersedes', oldD], LEAD).status);

  // A keyed fact.
  const fact = (...a) => kh(X, ['fact', 'acme-api', ...a]);
  row('fact: a value', '0 yes', (() => { const r = fact('deploy.target', 'blue', '--json'); return `${r.status} ${yes(!!asJson(r).id)}`; })());
  row('...reads back', 'yes', yes(/deploy\.target = blue/.test(fact('deploy.target').stdout)));
  const b5 = Date.now(); sleep(3);
  kh(X, ['fact', 'acme-api', 'deploy.target', 'green'], LEAD);
  row('knowledge update, a fact: a new value closes the old', 'yes no', (() => { const o = fact('deploy.target').stdout; return `${yes(/= green/.test(o))} ${yes(/blue/.test(o))}`; })());
  row('...on the page as well', 'yes no', (() => { const o = page(); return `${yes(/deploy\.target = green/.test(o))} ${yes(/deploy\.target = blue/.test(o))}`; })());
  row('...and --at reads what it was', 'yes', yes(/= blue/.test(kh(X, ['fact', 'acme-api', 'deploy.target', '--at', String(b5)]).stdout)));
  const leadFact = kh(X, ['fact', 'acme-api', 'owner.key', 'set-by-a-lead', '--json'], LEAD);
  row('a worker cannot overwrite a lead\'s fact', '1 yes', `${kh(X, ['fact', 'acme-api', 'owner.key', 'overwritten'], WORKER).status} ${yes(/set-by-a-lead/.test(fact('owner.key').stdout) && !!idOf(leadFact))}`);
  K.record('fact', { key: 'owner.key', value: 'hand-written' }, onApi(X, Date.now(), WORKER_SRC));
  row('...and a line that claims it changes nothing', 'yes', yes(/set-by-a-lead/.test(fact('owner.key').stdout)));
  kh(X, ['fact', 'acme-api', 'worker.key', 'from-a-worker'], WORKER);
  row('a worker\'s own fact reads, and says whose', 'yes', yes(/\[worker, api-fix/.test(fact('worker.key').stdout)));
  row('...and a narrowed page drops it', 'yes no', `${yes(/from-a-worker/.test(page()))} ${yes(/from-a-worker/.test(page('--trusted')))}`);
  const wasOn = Date.now(); sleep(3);
  row('--off retires a key', '0', kh(X, ['fact', 'acme-api', 'deploy.target', '--off'], LEAD).status);
  const off = fact('deploy.target'), offJ = asJson(kh(X, ['fact', 'acme-api', 'deploy.target', '--json']));
  row('abstention: a retired key says not recorded, and not its value', 'yes no false', `${yes(/^not recorded: acme-api has no current fact 'deploy.target'/.test(off.stdout))} ${yes(/green|blue/.test(off.stdout))} ${offJ.recorded}`);
  row('...and is gone from the page', 'no', yes(/deploy\.target/.test(page())));
  row('...and --at before it still reads it', 'yes', yes(/= green/.test(kh(X, ['fact', 'acme-api', 'deploy.target', '--at', String(wasOn)]).stdout)));
  row('a key is checked', '2', kh(X, ['fact', 'acme-api', 'has space', 'x'], LEAD).status);

  // The page's bound and its order.
  const Y = twoProfiles('page-bound');
  const t = Date.now();
  seed(Y);
  const dec = (s, src, age) => K.record('decision', { text: s, source: 'stated' }, onApi(Y, t - age * 86400e3, src));
  for (let i = 1; i <= 10; i++) dec(`lead decision ${String(i).padStart(2, '0')}, ${i * 20} days old`, LEAD_SRC, i * 20);
  dec('owner decision, a year old', OWNER_SRC, 365);
  dec('worker decision from yesterday', WORKER_SRC, 1);
  dec('worker decision from a month ago', WORKER_SRC, 30);
  const bp = asJson(kh(Y, ['acme-api', '--json']));
  const ds = (bp.decisions || []).map(d => d.text);
  row('the page: what the owner or a lead said does not age out', 'yes', yes(ds.some(s => /lead decision 01/.test(s))));
  row('...owner and lead first, newest first, a worker\'s after them', 'lead decision 01 yes', `${String(ds[0]).slice(0, 16)} ${yes(ds.every((s, i) => i === 0 || !/worker/.test(ds[i - 1]) || /worker/.test(s)))}`);
  row('...bounded, with a count of the rest', '8 4', `${ds.length} ${bp.decisionsMore}`);
  row('...and the count is on the page, with --all', 'yes', yes(/\+ 4 more still hold/.test(kh(Y, ['acme-api', '--all']).stdout)));
  row('...by default it counts what is left of the owner\'s and the lead\'s, and what it left out', 'yes yes', `${yes(/\+ 3 more still hold/.test(kh(Y, ['acme-api']).stdout))} ${yes(/^ {2}\+2 from workers: --all$/m.test(kh(Y, ['acme-api']).stdout))}`);
  const shown = asJson(kh(Y, ['acme-api', '--trusted', '--json']));
  row('a worker\'s keeps the seven days', 'no 1', `${yes(ds.some(s => /a month ago/.test(s)))} ${bp.earlier && bp.earlier.decisions}`);
  row('...and a narrowed page counts none, since it shows none', '0', String(shown.earlier && shown.earlier.decisions));
});

await section('abstention', () => {
  const X = twoProfiles('abstain');
  seed(X);
  kh(X, ['fact', 'acme-api', 'known.key', 'known-value'], LEAD);
  const says = (r) => r.stdout + r.stderr;
  row('abstention: a word nothing mentions', 'yes', yes(/^not recorded: no event mentions "zebra-crossing"/.test(says(kh(X, ['find', 'zebra-crossing'])))));
  row('...a path nothing touched', 'yes', yes(/^not recorded: nothing touching src\/no-such\.js/.test(says(kh(X, ['touched', 'src/no-such.js'])))));
  row('...a project nothing knows', '1 yes', (() => { const r = kh(X, ['no-such-project']); return `${r.status} ${yes(/^fleet-know: not recorded: nothing for 'no-such-project'/.test(r.stderr))}`; })());
  row('...a key that was never set', '0 yes false', (() => { const r = kh(X, ['fact', 'acme-api', 'never.set']); return `${r.status} ${yes(/^not recorded/.test(r.stdout))} ${asJson(kh(X, ['fact', 'acme-api', 'never.set', '--json'])).recorded}`; })());
  row('...a key on a project nothing knows', 'yes', yes(/^not recorded/.test(kh(X, ['fact', 'no-such-project', 'known.key']).stdout)));
  row('...and another project\'s value is not offered in its place', 'no', yes(/known-value/.test(kh(X, ['fact', 'acme-web', 'known.key']).stdout)));
  row('...no rule at all', 'yes', yes(/not recorded: no rule applies/.test(ruleList(X, 'acme-api'))));
  row('...a project nobody has heard of gets the rules any project has, and is told', 'yes', yes(/no project 'no-such-project' on record/.test(ruleList(X, 'no-such-project'))));
  row('...while what IS recorded still answers', 'yes', yes(/known-value/.test(kh(X, ['fact', 'acme-api', 'known.key']).stdout)));
});

// A real pairing's refusal is hard to stage from a real host (an unpair reaches both sides), and
// what this needs to see is the difference between refused, no answer and fine. So: a stub host.
await section('pairing', async () => {
  const X = twoProfiles('pairing');
  seed(X);
  const stateF = path.join(X.h, 'status'), portF = path.join(X.h, 'port');
  fs.writeFileSync(stateF, '200');
  // What the host has of its own, so a project of the host's exists to read here.
  const remote = { ...lines(X.log)[0], id: 'kremote0001', project: 'acme-remote', machine: 'vm', t: Date.now() };
  const stub = spawn('node', ['-e', `
    const http = require('http'), fs = require('fs');
    const s = http.createServer((q, r) => {
      const c = Number(fs.readFileSync(${JSON.stringify(stateF)}, 'utf8'));
      r.writeHead(c, { 'content-type': 'application/json' });
      r.end(JSON.stringify(c === 200 ? { events: [${JSON.stringify(remote)}] } : { text: 'no' }));
    });
    s.listen(0, '127.0.0.1', () => fs.writeFileSync(${JSON.stringify(portF)}, String(s.address().port)));`], { stdio: 'ignore' });
  try {
    await new Promise(res => { const i = setInterval(() => { if (fs.existsSync(portF)) { clearInterval(i); res(); } }, 20); });
    const port = fs.readFileSync(portF, 'utf8').trim();
    fs.writeFileSync(path.join(X.h, '.config', 'ghostfleet', 'serve-peers.json'), JSON.stringify({ self: 'laptop', peers: [{ id: 'p1', key: 'vm', label: 'vm', out: 'o'.repeat(64), in: 'i'.repeat(64), url: `http://127.0.0.1:${port}` }] }));
    const sync = async () => new Promise(res => { const c = spawn('node', [KNOW, 'sync', '--json'], { env: { ...base(), HOME: X.h }, stdio: 'ignore' }); c.on('close', res); });
    const fired = () => ofKind(X, 'fact').filter(e => e.f.key === 'peer.vm.pairing').map(e => e.f.value).join(' ');
    const reads = () => kh(X, ['fact', 'acme-api', 'peer.vm.pairing', '--no-sync']).stdout;
    await sync();
    row('pairing: a peer first seen fine records that once', 'paired', fired());
    await sync(); await sync();
    row('...and never again on a poll', 'paired', fired());
    row('...and reads back', 'yes', yes(/peer\.vm\.pairing = paired/.test(reads())));
    row('...and shows on the page, as what the fleet saw', 'yes', yes(/peer\.vm\.pairing = paired  \[observed/.test(kh(X, ['acme-api', '--no-sync']).stdout)));
    ruleAdd(X, 'A rule for this machine alone', ['--scope', 'all']);
    row('the host\'s project is listed here, and is not told this machine\'s rules', 'yes no yes', (() => { const r = kh(X, ['acme-remote', '--no-sync']); return `${yes(r.status === 0 && /acme-remote/.test(r.stdout))} ${yes(/A rule for this machine alone/.test(r.stdout))} ${yes(/A rule for this machine alone/.test(kh(X, ['acme-api', '--no-sync']).stdout))}`; })());
    fs.writeFileSync(stateF, '403');
    await sync();
    row('a 403 closes it: the fact moves, once', 'paired refused', fired());
    row('...knowledge update: "paired" is no longer read', 'yes no', (() => { const o = reads(); return `${yes(/= refused/.test(o))} ${yes(/= paired/.test(o))}`; })());
    row('...and says why', 'yes', yes(/answered 403/.test(reads())));
    await sync();
    row('...and a second refusal is not a change', 'paired refused', fired());
    fs.writeFileSync(stateF, '500');
    await sync();
    row('a server error says nothing about the pairing', 'paired refused', fired());
    fs.writeFileSync(stateF, '200');
    await sync();
    row('and back: it closes itself the other way', 'paired refused paired', fired());
    row('...with no stale reason beside it', 'yes no', (() => { const o = reads(); return `${yes(/= paired/.test(o))} ${yes(/answered 403/.test(o))}`; })());
    // While paired, which is when reading it as a refusal would move the fact. The row above ran
    // with the fact already at refused, where it can say nothing.
    fs.writeFileSync(stateF, '500');
    await sync();
    row('...nor does a server error while paired', 'paired refused paired', fired());
    fs.writeFileSync(stateF, '401');
    await sync();
    row('a 401 is a refusal as well', 'paired refused paired refused', fired());
    fs.writeFileSync(stateF, '200');
    await sync();
    // No answer at all: a machine asleep is still paired.
    stub.kill();
    await new Promise(r => stub.once('close', r));
    await sync();
    row('no answer is not a change either', 'paired refused paired refused paired', fired());
    const ov = kh(X, ['--no-sync']).stdout;
    row('...and none of it is activity on a project', 'no', yes(/peer\.vm/.test(ov)));
    const onward = probe(X, `const rows = K.eventsForPeer({ after: 0 }); return { facts: (rows.events || rows).filter(e => e.kind === 'fact').length };`);
    row('...and it does not cross to a paired machine', '0', String(onward.facts));
    // Somebody's hand-written fact of the same name does not outlive what was then seen.
    const Y = twoProfiles('pairing-hand');
    seed(Y);
    const t0 = Date.now();
    K.record('fact', { key: 'peer.vm.pairing', value: 'paired' }, onApi(Y, t0 - 5000, LEAD_SRC));
    K.record('fact', { key: 'peer.vm.pairing', value: 'refused', note: 'answered 403', scope: 'machine' }, { fleetDir: Y.fl, project: K.NO_PROJECT, t: t0, src: { via: 'pairing' } });
    K.record('fact', { key: 'peer.other.pairing', value: 'paired', scope: 'machine' }, { fleetDir: Y.fl, project: K.NO_PROJECT, t: t0, src: WORKER_SRC });
    row('a worker\'s line claiming to be what the machine saw is not recorded as such', 'yes', yes(/^not recorded/.test(kh(Y, ['fact', 'acme-api', 'peer.other.pairing', '--no-sync']).stdout)));
    row('a project\'s own fact of that key gives way to a later sighting', 'yes no', (() => { const o = kh(Y, ['acme-api', '--no-sync']).stdout; return `${yes(/peer\.vm\.pairing = refused/.test(o))} ${yes(/peer\.vm\.pairing = paired/.test(o))}`; })());
  } finally { try { stub.kill(); } catch {} }
});

// The hook, for real, on a real repo with a real linked worktree. The budget is opened right up
// except where the budget is the point: this runs on loaded machines, and a phantom miss here would
// read as a briefing that did not print.
const briefRig = (name) => {
  const X = twoProfiles(name);
  const repo = path.join(X.h, 'gf-demo', 'acme-api'), wt = path.join(X.h, 'gf-demo', 'acme-api-w1');
  const xdir = path.join(X.h, 'switches');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(xdir);
  const g = (...a) => run('git', ['-C', repo, ...a], { home: X.h });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a'), 'a\n');
  g('add', '-A'); g('commit', '-qm', 'init'); g('worktree', 'add', '-q', '-b', 'fix/w1', wt);
  const env = { CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'master', CLAUDE_FLEET_NOTIFIER: 'off', CLAUDE_FLEET_EXPERIMENTAL_DIR: xdir, CLAUDE_FLEET_KNOW_BRIEF_BUDGET_MS: '30000' };
  const hookPath = path.join(ROOT, 'hooks', 'fleet-event.sh');
  const fire = (event, extra = {}, more = {}, script = hookPath) => run('bash', [script], { home: X.h, env: { ...env, ...more }, input: JSON.stringify({ hook_event_name: event, session_id: 's-lead', cwd: repo, ...extra }) });
  const start = (source = 'startup', extra = {}, more = {}) => fire('SessionStart', { source, ...extra }, more);
  const ctxOf = (r) => { try { return JSON.parse(r.stdout).hookSpecificOutput.additionalContext || ''; } catch { return ''; } };
  const on = () => run(path.join(ROOT, 'bin', 'fleet-experimental'), ['enable', 'know-brief'], { home: X.h, env: { CLAUDE_FLEET_EXPERIMENTAL_DIR: xdir } });
  return { ...X, repo, wt, xdir, fire, start, ctxOf, on, env, hookPath, briefs: () => lines(X.log).filter(e => e.kind === 'know.brief') };
};

await section('the briefing', () => {
  const B = briefRig('brief');
  const rec = (kind, f, src, t = Date.now()) => K.record(kind, f, onApi(B, t, src));
  seed(B);
  rec('project.about', { text: 'A paragraph about what acme-api is' }, LEAD_SRC);
  const ownerR = K.record('rule', { text: 'The owner\'s rule about shipping', scope: 'profile' }, { fleetDir: B.fl, project: K.NO_PROJECT, t: Date.now(), src: OWNER_SRC });
  const leadR = K.record('rule', { text: 'A lead\'s rule for this project', scope: 'project:acme-api' }, { fleetDir: B.fl, project: 'acme-api', t: Date.now(), src: LEAD_SRC });
  K.record('rule', { text: 'A worker proposes this rule', scope: 'profile' }, { fleetDir: B.fl, project: K.NO_PROJECT, t: Date.now(), src: WORKER_SRC });
  const leadD = rec('decision', { text: 'The lead decided on the v2 export', source: 'stated' }, LEAD_SRC);
  const ownerD = rec('decision', { text: 'The owner decided on quarterly billing', source: 'stated' }, OWNER_SRC);
  rec('decision', { text: 'A worker decided something on its own', source: 'stated' }, WORKER_SRC);
  rec('decision', { text: 'A model inferred something', inferred: true, source: 'inferred' }, { via: 'infer', slot: 'master', session: 's-lead' });
  rec('fact', { key: 'export.version', value: 'v2-from-a-lead' }, LEAD_SRC);
  rec('fact', { key: 'worker.note', value: 'a-worker-fact' }, WORKER_SRC);
  // A millisecond apart: two events at the same instant fold in id order, which is random.
  const tw = Date.now();
  rec('request.open', { req: 'r-wait', text: 'Which plan tier should the rate limit apply to?', source: 'question', for: 'you' }, { via: 'ledger', session: 's-lead', slot: 'master' }, tw);
  // What the lead OWES, held waiting on the owner, in the shape the ledger once told it: `for: you`.
  rec('request.open', { req: 'r-owed', text: 'Ship the acme-api rate-limit fix behind a flag', source: 'prompt' }, { via: 'ledger', session: 's-lead', slot: 'master' }, tw);
  rec('request.state', { req: 'r-owed', state: 'waiting', for: 'you', text: 'Ship the acme-api rate-limit fix behind a flag' }, { via: 'ledger', session: 's-lead', slot: 'master' }, tw + 1);
  rec('pr.open', { repo: 'acme/acme-api', number: 77, branch: 'fix/rate-limit', author: 'outside-dev' }, { via: 'gh', slot: 'master' });
  rec('need-you', { need: 'a live question on a pane' }, { via: 'hook', session: 's-worker', slot: 'api-fix' });

  // Off first, and for real: off means nothing runs.
  const off = B.start();
  row('the briefing: off by default, and prints nothing', '0 empty', `${off.status} ${off.stdout === '' ? 'empty' : off.stdout.slice(0, 80)}`);
  row('...and is not recorded', '0', B.briefs().length);
  const xl = run(path.join(ROOT, 'bin', 'fleet-experimental'), ['list'], { home: B.h, env: { CLAUDE_FLEET_EXPERIMENTAL_DIR: B.xdir } });
  row('...and is listed as an experimental switch, off', 'yes', yes(/know-brief\s+off/.test(xl.stdout) || /off\s+know-brief/.test(xl.stdout)));
  row('fleet-experimental turns it on', '0 on', `${B.on().status} ${text(path.join(B.xdir, 'know-brief.enabled')).trim()}`);

  const first = B.start();
  const c = B.ctxOf(first);
  row('on, a lead: it reaches the session as additionalContext', 'SessionStart', (() => { try { return JSON.parse(first.stdout).hookSpecificOutput.hookEventName; } catch { return first.stdout.slice(0, 80) || 'nothing'; } })());
  row('...and the hook said nothing else on stdout', 'yes', yes(first.stdout.trim().startsWith('{') && first.stdout.trim().endsWith('}')));
  row('...says it replaces any earlier briefing', 'yes', yes(/REPLACES any earlier briefing/.test(c)));
  row('...with the as-of time, and where live state comes from', 'yes yes', `${yes(/as of \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/.test(c))} ${yes(/Live state comes from fleet_know/.test(c))}`);
  const at = (re) => c.search(re);
  row('...in the order asked: rules, decisions, what waits', 'yes', yes(at(/^RULES/m) > 0 && at(/^RULES/m) < at(/^DECISIONS/m) && at(/^DECISIONS/m) < at(/^WAITING ON THE OWNER/m)));
  row('...the owner\'s rule first', 'yes', yes(at(/The owner's rule about shipping/) > 0 && at(/The owner's rule about shipping/) < at(/A lead's rule for this project/)));
  row('...and says which scope wins, rather than picking', 'yes', yes(/most specific wins: project: beats profile beats all/.test(c)));
  row('...ids, one line each', 'yes yes', `${yes(c.includes(ownerR.id) && c.includes(leadR.id) && c.includes(ownerD.id) && c.includes(leadD.id))} ${yes(c.split('\n').every(l => l.length <= 220))}`);
  row('...what waits on the owner, a question and a PR', 'yes yes', `${yes(/Which plan tier should the rate limit apply to/.test(c))} ${yes(/PR #77 from outside-dev waits for review/.test(c))}`);
  row('...and not what the lead owes, though it was held waiting on the owner', 'no', yes(/Ship the acme-api rate-limit fix/.test(c)));
  row('names only owner and lead items', 'no no no no', `${yes(/A worker proposes/.test(c))} ${yes(/A worker decided/.test(c))} ${yes(/A model inferred/.test(c))} ${yes(/a-worker-fact/.test(c))}`);
  row('...and carries their keyed facts', 'yes', yes(/export\.version = v2-from-a-lead/.test(c)));
  row('no live session status, and no paragraph on what it is', 'no no', `${yes(/live question|needs you/.test(c))} ${yes(/A paragraph about what acme-api is/.test(c))}`);

  // Every briefing is an event.
  waitFor(() => B.briefs().length >= 1);
  const ev = B.briefs()[0] || { f: {}, src: {} };
  row('every briefing is recorded: session, source, characters, ids', `s-lead startup ${c.length} yes`, `${ev.src.session} ${ev.f.source} ${ev.f.chars} ${yes((ev.f.ids || []).includes(ownerR.id) && (ev.f.ids || []).includes(ownerD.id))}`);
  row('...and only what it named', 'yes', yes((ev.f.ids || []).every(id => c.includes(id.replace(/^pr#/, 'PR #')))));
  row('...never as a read', '0', lines(B.log).filter(e => e.kind === 'know.read').length);
  for (const source of ['resume', 'compact']) {
    const n = B.briefs().length;
    const r = B.start(source);
    row(`source ${source}: it briefs again`, 'yes', yes(/REPLACES any earlier/.test(B.ctxOf(r))));
    waitFor(() => B.briefs().length > n);
    row('...and is recorded as that source', source, (B.briefs().pop() || { f: {} }).f.source);
  }
  row('source clear: a person asked for an empty context', 'empty', B.start('clear').stdout === '' ? 'empty' : 'printed');

  // Who gets one.
  row('never to a worker: a linked worktree, even one calling itself master', 'empty', B.start('startup', { cwd: B.wt }).stdout === '' ? 'empty' : 'printed');
  row('...nor another slot in the main checkout', 'empty', B.start('startup', {}, { CLAUDE_FLEET_SLOT: 'api-fix' }).stdout === '' ? 'empty' : 'printed');
  row('...nor a session of another agent, whose hook discards it', 'empty', B.start('startup', {}, { CLAUDE_FLEET_EVENT_AGENT: 'cursor' }).stdout === '' ? 'empty' : 'printed');
  row('...and the kill switch silences it', 'empty', B.start('startup', {}, { CLAUDE_FLEET_KNOW: 'off' }).stdout === '' ? 'empty' : 'printed');
  row('...while the lead in its own checkout still has one', 'yes', yes(/REPLACES/.test(B.ctxOf(B.start('resume')))));
  const nobody = B.ctxOf(B.start('startup', {}, { CLAUDE_FLEET_SOCK: 'cf-nobody-registered' }));
  row('a fleet with no project: the profile\'s rules, and no project\'s', 'yes no', `${yes(/The owner's rule about shipping/.test(nobody))} ${yes(/A lead's rule for this project/.test(nobody))}`);

  // Knowledge update: read through the session start, the place it does the most harm.
  const oldR = K.record('rule', { text: 'The old briefing rule', scope: 'all' }, { fleetDir: B.fl, project: K.NO_PROJECT, t: Date.now(), src: LEAD_SRC });
  const cutR = K.record('rule', { text: 'A rule about to be closed', scope: 'project:acme-api' }, { fleetDir: B.fl, project: 'acme-api', t: Date.now(), src: LEAD_SRC });
  const oldD = rec('decision', { text: 'The old briefing decision', source: 'stated' }, LEAD_SRC);
  rec('fact', { key: 'brief.key', value: 'old-fact-value' }, LEAD_SRC);
  rec('fact', { key: 'gone.key', value: 'retired-fact-value' }, LEAD_SRC);
  const had = B.ctxOf(B.start('resume'));
  row('knowledge update, the briefing: all of it is there first', 'yes yes yes yes yes', ['The old briefing rule', 'A rule about to be closed', 'The old briefing decision', 'old-fact-value', 'retired-fact-value'].map(s => yes(had.includes(s))).join(' '));
  kh(B, ['rule', 'add', 'The new briefing rule', '--scope', 'all', '--supersedes', oldR.id], LEAD);
  kh(B, ['rule', 'close', cutR.id], LEAD);
  kh(B, ['decide', 'acme-api', 'The new briefing decision', '--supersedes', oldD.id], LEAD);
  kh(B, ['fact', 'acme-api', 'brief.key', 'new-fact-value'], LEAD);
  kh(B, ['fact', 'acme-api', 'gone.key', '--off'], LEAD);
  const now2 = B.ctxOf(B.start('compact'));
  row('...and after the closes, none of it reads as current', 'no no no no no', ['The old briefing rule', 'A rule about to be closed', 'The old briefing decision', 'old-fact-value', 'retired-fact-value'].map(s => yes(now2.includes(s))).join(' '));
  row('...and what replaced it does', 'yes yes yes', ['The new briefing rule', 'The new briefing decision', 'new-fact-value'].map(s => yes(now2.includes(s))).join(' '));

  // Excluded and private.
  fs.writeFileSync(path.join(B.fl, 'cf-acme-api.know'), 'exclude\n');
  row('an excluded project is not briefed', 'empty', B.start('resume').stdout === '' ? 'empty' : 'printed');
  fs.writeFileSync(path.join(B.fl, 'cf-acme-api.know'), 'private\n');
  const pv = B.ctxOf(B.start('resume'));
  row('a private one is briefed, and a plain row of it carries no mark', 'yes no', `${yes(/The lead decided on the v2 export/.test(pv))} ${yes(/\[private\]/.test(pv))}`);
  fs.rmSync(path.join(B.fl, 'cf-acme-api.know'));

  // A project with nothing, and a project nobody registered.
  const E = briefRig('brief-empty');
  E.on(); seed(E);
  row('nothing on record, ever: nothing printed, on any source', 'empty empty empty', ['startup', 'resume', 'compact'].map(s => (E.start(s).stdout === '' ? 'empty' : 'printed')).join(' '));
  const lone = K.record('rule', { text: 'The only rule there is', scope: 'profile' }, { fleetDir: E.fl, project: K.NO_PROJECT, t: Date.now(), src: LEAD_SRC });
  row('...while it is there, it is what is said', 'yes', yes(/The only rule there is/.test(E.ctxOf(E.start('resume')))));
  kh(E, ['rule', 'close', lone.id], LEAD);
  row('closed, and nothing left: a fresh session hears nothing', 'empty', E.start('startup').stdout === '' ? 'empty' : 'printed');
  row('...but a resume is told, so the earlier briefing does not stand', 'yes yes no', (() => { const t = E.ctxOf(E.start('resume')); return `${yes(/REPLACES/.test(t))} ${yes(/No rules, decisions or waits on record/.test(t))} ${yes(/The only rule there is/.test(t))}`; })());
  K.record('rule', { text: 'Profile rule, any project', scope: 'profile' }, { fleetDir: E.fl, project: K.NO_PROJECT, t: Date.now(), src: LEAD_SRC });
  const un = E.ctxOf(E.start('startup', {}, { CLAUDE_FLEET_SOCK: 'cf-no-such-project' }));
  row('an unregistered project gets the profile\'s rules and no more', 'yes yes', `${yes(/Profile rule, any project/.test(un))} ${yes(/the work profile/.test(un))}`);

  // Cross-profile, through the session start.
  const S = briefRig('brief-share');
  S.on(); seed(S);
  const P = { ...LEAD, CLAUDE_CONFIG_DIR: path.join(S.h, '.claude-personal') };
  ruleAdd(S, 'Personal rule for everyone', ['--scope', 'all'], P);
  ruleAdd(S, 'A work rule so there is a briefing', ['--scope', 'profile']);
  row('the briefing: no other profile\'s rule without share-from', 'no', yes(/Personal rule for everyone/.test(S.ctxOf(S.start()))));
  kh(S, ['rule', 'share-from', 'personal'], LEAD);
  row('...with it, yes', 'yes', yes(/Personal rule for everyone/.test(S.ctxOf(S.start()))));
  kh(S, ['rule', 'share-from', 'personal', '--off'], LEAD);
  row('...and revoked, no', 'no', yes(/Personal rule for everyone/.test(S.ctxOf(S.start()))));
});

// The example in the docs, against what the fixture fleet prints: an example nobody re-reads drifts.
await section('the briefing in the docs', () => {
  const F2 = path.join(DIR, 'fx-docs');
  const built = run('node', [path.join(ROOT, 'test', 'helpers', 'know-fixture.mjs'), F2], { home: F2 });
  const at = Number(built.stdout.trim()) + 111 * 60000;
  const r = run('node', [path.join(ROOT, 'bin', 'fleet-know-event.mjs'), 'brief', `fleet=${path.join(F2, '.claude', 'fleet')}`, 'sock=cf-acme-api', 'source=startup'], { home: F2, env: { CLAUDE_FLEET_NOW_MS: String(at) } });
  const body = r.stdout.split('\n').slice(1).join('\n').trimEnd();
  const doc = text(path.join(ROOT, 'docs', 'MEMORY.md'));
  row('the fixture\'s briefing is the one docs/MEMORY.md prints, and its length', 'yes yes', `${yes(body.length > 200 && doc.includes(body))} ${yes(doc.includes(`prints, ${body.length} characters`))}`);
  row('...and the first line says what to record: its length and its ids', 'yes', (() => { try { const m = JSON.parse(r.stdout.split('\n')[0]); return yes(m.chars === body.length && m.ids.length > 3); } catch { return 'no'; } })());
});

await section('the briefing has a cap', () => {
  const B = briefRig('brief-cap');
  B.on(); seed(B);
  const t = Date.now();
  for (let i = 0; i < 500; i++) K.record('rule', { text: `Standing rule number ${i}: ${'long words about shipping '.repeat(i % 7 === 0 ? 30 : 2)}`, scope: i % 3 === 0 ? 'all' : i % 3 === 1 ? 'profile' : 'project:acme-api' }, { fleetDir: B.fl, project: K.NO_PROJECT, t: t - i * 1000, rec: t, src: i % 2 ? LEAD_SRC : OWNER_SRC });
  for (let i = 0; i < 500; i++) K.record('decision', { text: `Decision number ${i}: ${'because of the rate limits '.repeat(i % 5 === 0 ? 30 : 2)}`, source: 'stated' }, onApi(B, t - i * 1000, LEAD_SRC));
  for (let i = 0; i < 3; i++) {
    K.record('request.open', { req: `r-wait-${i}`, text: `Waiting question ${i}`, source: 'question', for: 'you' }, onApi(B, t, { via: 'ledger', session: 's-lead', slot: 'master' }));
  }
  const c = B.ctxOf(B.start());
  row('500 rules and 500 decisions: at or under 2,000 characters', 'yes', c.length > 200 && c.length <= 2000 ? 'yes' : `no: ${c.length}`);
  row('...cut with the tail that was asked for', 'yes', yes(/^\+\d+ more: fleet_know$/m.test(c)));
  row('...one line each, however long the text was', 'yes', yes(c.split('\n').every(l => l.length <= 220)));
  // The head's second line, the look-first one, is whole too: it names the tool it ends on.
  row('...by whole lines: every line is complete', 'yes', yes(c.split('\n').every(l => /^(\[fleet\]|RULES|DECISIONS|WAITING|WHO KNOWS WHAT|- |\+\d+ more: fleet_know$|Memory is a record, not proof of current state: .* ask the project that knows\.$)/.test(l))));
  row('...and the counts add up to the whole', '500', (() => {
    const sec = c.split(/^(?=DECISIONS)/m)[0];
    const shown = sec.split('\n').filter(l => l.startsWith('- ')).length;
    const more = Number((/^\+(\d+) more/m.exec(sec) || [])[1] || 0);
    return String(shown + more);
  })());
  row('...and 500 rules do not starve what waits on the owner', 'yes yes', `${yes(/Waiting question 0/.test(c))} ${yes(/^DECISIONS/m.test(c))}`);
  row('...and the owner\'s rules still lead', 'owner', (/\[(owner|lead) /.exec(c) || [])[1]);
  const small = B.ctxOf(B.start('resume'));
  row('...and it holds a second time, on the same log', 'yes', small.length <= 2000 ? 'yes' : `no: ${small.length}`);
  const fit = probe(B, `const B = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know-brief.mjs'))}); const r = B.fit('head', [{ title: 'T', rows: Array.from({ length: 300 }, (_, i) => ({ id: 'k' + i, text: 'x'.repeat(50) })) }, { title: 'W', rows: [{ id: 'w1', text: 'y'.repeat(50) }] }], 500); return { len: r.text.length, ids: r.ids.length, w: r.ids.includes('w1') };`);
  row('fit: the cap holds, and each section keeps a share', 'yes yes', `${yes(fit.len <= 500 && fit.ids > 1)} ${yes(fit.w)}`);
});

// The shape it was seen in: 13 rules and 8 waiting items, and the 3 rules cut were the oldest, while
// every waiting item showed. The text lengths are measured from that set.
await section('the briefing keeps every rule', () => {
  const LENS = [39, 51, 58, 66, 67, 73, 75, 78, 84, 90, 99, 114, 133];
  const words = (n, i) => `Rule ${i} ${'keeps the release branch green '.repeat(9)}`.slice(0, n);
  const B = briefRig('brief-rules');
  B.on(); seed(B);
  const t = Date.now() - 100 * 3600e3;
  // Oldest first, and the oldest are the owner's, for everything: the case an even share got wrong.
  const says = LENS.map((n, i) => {
    const src = i < 7 ? OWNER_SRC : LEAD_SRC, scope = ['all', 'project:acme-api', 'profile'][i % 3];
    const ev = K.record('rule', { text: words(n, i), scope }, onApi(B, t + i * 3600e3, src));
    return { id: ev.id, by: i < 7 ? 0 : 1, wide: scope.startsWith('project') ? 1 : 0, t: ev.t, n };
  });
  for (let i = 0; i < 8; i++) {
    const src = { via: 'ledger', session: 's-lead', slot: 'master' }, text = `Waiting question ${i}: ${'should the export keep its old columns or move on '.repeat(3)}`.slice(0, 150);
    K.record('request.open', { req: `r-wait-${i}`, text, source: 'question', for: 'you' }, onApi(B, t + i, src));
  }
  const c = B.ctxOf(B.start()), L = c.split('\n');
  row('13 rules and 8 waiting items: at or under 2,000 characters', 'yes', yes(c.length > 500 && c.length <= 2000));
  row('...every rule is there', '13', says.filter(r => L.some(l => l.startsWith(`- ${r.id} `))).length);
  row('...none of them cut, so nothing says any was', 'no', yes(/DO NOT ALL FIT/.test(c)));
  const wait = c.slice(c.indexOf('WAITING ON THE OWNER'));
  const shown = wait.split('\n').filter(l => l.startsWith('- ')).length, more = Number((/^\+(\d+) more: fleet_know$/m.exec(wait) || [])[1] || 0);
  row('...the waiting list gives way, with its count', 'yes 8', `${yes(shown >= 1 && more >= 1)} ${shown + more}`);
  const order = says.slice().sort((a, b) => a.by - b.by || a.wide - b.wide || b.t - a.t).map(r => r.id).join(' ');
  row('...owner first, then profile and all before project, then newest', order, L.filter(l => /^- k\w+ \[(owner|lead) /.test(l)).map(l => l.split(' ')[1]).join(' '));
  row('...a short rule keeps every word', 'yes', yes(L.some(l => l.endsWith(words(39, 0)))));
  // RULES ALONE PAST THE BUDGET: 60 of them, half the owner's.
  const M = briefRig('brief-rules-over');
  M.on(); seed(M);
  const lots = Array.from({ length: 60 }, (_, i) => {
    const owner = i % 2 === 0, ev = K.record('rule', { text: `Standing rule ${i}: ${'never ship on a red build '.repeat(6)}`, scope: i % 4 < 2 ? 'all' : 'project:acme-api' }, onApi(M, t + i * 1000, owner ? OWNER_SRC : LEAD_SRC));
    return { id: ev.id, owner, project: i % 4 >= 2, t: ev.t };
  });
  for (let i = 0; i < 8; i++) {
    const src = { via: 'ledger', session: 's-lead', slot: 'master' };
    K.record('request.open', { req: `r-over-${i}`, text: `Waiting over ${i}`, source: 'question', for: 'you' }, onApi(M, t + i, src));
  }
  const o = M.ctxOf(M.start()), OL = o.split('\n');
  row('rules alone past the budget: still under the cap', 'yes', yes(o.length <= 2000 && o.length > 500));
  row('...it says so, in one line', '1', OL.filter(l => /DO NOT ALL FIT/.test(l)).length);
  const sec = o.split(/^(?=DECISIONS|WAITING)/m)[0];
  const got = sec.split('\n').filter(l => l.startsWith('- ')).map(l => l.split(' ')[1]);
  row('...and counts the rest', '60', got.length + Number((/^\+(\d+) more/m.exec(sec) || [])[1] || 0));
  const want = lots.slice().sort((a, b) => (b.owner - a.owner) || (a.project - b.project) || b.t - a.t).map(r => r.id);
  row('...what stays is the front of that order', 'yes', yes(got.length > 5 && got.join() === want.slice(0, got.length).join()));
  row('...and what waits on the owner is not starved', 'yes', yes(/Waiting over/.test(o)));
  row('...and no rule line runs past where it says something', 'yes', yes(got.length > 10));
});

await section('the briefing survives a broken log', () => {
  const B = briefRig('brief-broken');
  B.on();
  const quiet = (r) => (r.status === 0 && r.stdout === '' && r.stderr === '' ? 'quiet' : `status ${r.status} out ${r.stdout.slice(0, 60)} err ${r.stderr.slice(0, 120)}`);
  row('a missing log: nothing printed, no error', 'quiet', quiet(B.start()));
  row('...and on a resume', 'quiet', quiet(B.start('resume')));
  const gone = () => { sleep(150); fs.rmSync(B.snap, { force: true }); };
  gone(); fs.writeFileSync(B.log, '');
  row('an empty log', 'quiet', quiet(B.start('resume')));
  gone(); fs.writeFileSync(B.log, '{"id":"ktorn","kind":"rule","t":17');
  row('a log that is one torn line', 'quiet', quiet(B.start('resume')));
  gone(); fs.writeFileSync(B.log, 'not json at all\n\x00\x01\x02\n');
  row('a log of garbage', 'quiet', quiet(B.start('resume')));
  sleep(150);
  // On a log of its own: this one has been cut back underneath its snapshot, which no log ever is.
  const T = briefRig('brief-torn');
  T.on();
  const tornRule = K.record('rule', { text: 'Healthy line before the tear', scope: 'profile' }, { fleetDir: T.fl, project: K.NO_PROJECT, t: Date.now(), src: LEAD_SRC });
  fs.appendFileSync(T.log, '{"id":"ktorn2","kind":"rule","t":17');
  const torn = T.ctxOf(T.start());
  row('a torn tail on a good log still briefs what is whole', 'yes', yes(torn.includes('Healthy line before the tear') && !!tornRule));
  fs.mkdirSync(path.dirname(T.snap), { recursive: true }); fs.writeFileSync(T.snap, '{ this is not json');
  row('...and a broken snapshot is rebuilt from it', 'yes', yes(/Healthy line/.test(T.ctxOf(T.start()))));
  fs.rmSync(B.log); fs.mkdirSync(B.log);
  const asDir = B.start();
  row('a log that cannot be read at all: nothing printed, no error', 'quiet', quiet(asDir));
  fs.rmSync(B.log, { recursive: true });

  // The budget. A stub stands in for the briefing, sleeping, and with a child that outlives it
  // holding its output: what the hook must not wait for.
  const stage = path.join(B.h, 'stage');
  for (const d of ['hooks', 'lib', 'bin']) fs.mkdirSync(path.join(stage, d), { recursive: true });
  fs.copyFileSync(B.hookPath, path.join(stage, 'hooks', 'fleet-event.sh'));
  fs.cpSync(path.join(ROOT, 'lib'), path.join(stage, 'lib'), { recursive: true });
  const called = path.join(B.h, 'stub-calls');
  fs.writeFileSync(path.join(stage, 'bin', 'fleet-know-event'), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${called}"\ncase "$1" in brief) printf 'partial output' ; sleep 8 ;; esac\nexit 0\n`, { mode: 0o755 });
  const stubbed = path.join(stage, 'hooks', 'fleet-event.sh');
  const t0 = Date.now();
  const late = B.fire('SessionStart', { source: 'startup' }, { CLAUDE_FLEET_KNOW_BRIEF_BUDGET_MS: '1000' }, stubbed);
  const took = Date.now() - t0;
  row('over the budget: prints nothing, not even what it had', 'quiet', quiet(late));
  row('...and the hook is back inside the bound, not after the sleep', 'yes', took < 6000 ? 'yes' : `no: ${took}ms`);
  row('...and it was given the chance', 'yes', yes(waitFor(() => /^brief /m.test(text(called)), 2000)));
  row('...and writes down why', 'yes', yes(waitFor(() => /^hook event=KnowBrief .*why=over its 1000ms budget/m.test(text(called)), 4000)));
  row('...leaving no temp file behind', '0', fs.readdirSync(B.fl).filter(f => f.endsWith('.brief')).length);
  fs.rmSync(called, { force: true });
  // Through the stub, because the real writer honours the kill switch as well and would hide a hook
  // that had stopped reading it: the session start would wait on a process with nothing to say.
  const killed = B.fire('SessionStart', { source: 'startup' }, { CLAUDE_FLEET_KNOW: 'off', CLAUDE_FLEET_KNOW_BRIEF_BUDGET_MS: '1000' }, stubbed);
  row('the kill switch: the briefing is never even started', 'quiet no', `${quiet(killed)} ${yes(/^brief /m.test(text(called)))}`);
  fs.rmSync(called, { force: true });
  fs.rmSync(path.join(B.xdir, 'know-brief.enabled'));
  const offStub = B.fire('SessionStart', { source: 'startup' }, {}, stubbed);
  waitFor(() => text(called).includes('event=SessionStart'), 3000);
  row('off means gone: with the switch off the briefing is never even started', 'quiet no', `${quiet(offStub)} ${yes(/^brief /m.test(text(called)))}`);
  B.on();
  // ...and through the real writer: the miss is an event a later evaluation can count.
  const R = briefRig('brief-budget');
  R.on(); seed(R);
  K.record('rule', { text: 'A rule the budget will miss', scope: 'profile' }, { fleetDir: R.fl, project: K.NO_PROJECT, t: Date.now(), src: LEAD_SRC });
  const miss = R.start('startup', {}, { CLAUDE_FLEET_KNOW_BRIEF_BUDGET_MS: '1' });
  row('a real miss: nothing printed', 'quiet', quiet(miss));
  waitFor(() => R.briefs().length >= 1);
  const me = R.briefs()[0] || { f: {} };
  row('...recorded, with no characters and the reason', '0 yes', `${me.f.chars} ${yes(/budget/.test(me.f.why || ''))}`);
  row('...and the writer catches the snapshot up for the next one', 'yes', yes(waitFor(() => fs.existsSync(R.snap), 8000)));
});

await section('compaction', () => {
  const B = briefRig('compact');
  seed(B);
  const recF = path.join(B.fl, 's-lead.json');
  const pre = (extra = {}, more = {}) => B.fire('PreCompact', { trigger: 'manual', ...extra }, more);
  B.fire('Stop', { stop_hook_active: false, transcript_path: '' });
  waitFor(() => fs.existsSync(recF));
  const statusNow = () => { try { return JSON.parse(text(recF)).status; } catch { return 'none'; } };
  const stood = statusNow();
  const compacts = () => lines(B.log).filter(e => e.kind === 'session.compact');
  const off = pre();
  row('PreCompact, switch off: silent, nothing recorded, the status untouched', `0 empty 0 ${stood}`, `${off.status} ${off.stdout === '' ? 'empty' : 'printed'} ${compacts().length} ${statusNow()}`);
  B.on();
  const on = pre();
  row('on, a lead: an instruction for the summary', 'yes yes yes yes', `${yes(/decisions and standing rules/.test(on.stdout))} ${yes(/open ask/.test(on.stdout))} ${yes(/PR numbers in flight/.test(on.stdout))} ${yes(on.stdout.length < 400)}`);
  row('...in plain words: Claude Code appends stdout, and JSON would be read as text', 'no', yes(on.stdout.trim().startsWith('{')));
  row('...and a compaction does not paint an idle session busy', stood, statusNow());
  waitFor(() => compacts().length >= 1);
  const ev = compacts()[0] || { f: {}, src: {} };
  row('...a session.compact event: session, slot, trigger', 's-lead master manual', `${ev.src.session} ${ev.src.slot} ${ev.f.trigger}`);
  const wp = pre({ cwd: B.wt, session_id: 's-w', trigger: 'auto' }, { CLAUDE_FLEET_SLOT: 'api-fix' });
  row('a worker gets no instruction', '0 empty', `${wp.status} ${wp.stdout === '' ? 'empty' : 'printed'}`);
  row('...and its compaction is still on record', 'yes', yes(waitFor(() => compacts().some(e => e.src.session === 's-w'))));
  row('...none of it activity on a project, or on its page', 'no', yes(/session\.compact/.test(kh(B, ['acme-api']).stdout)));
  K.record('rule', { text: 'Still told after a compact', scope: 'profile' }, { fleetDir: B.fl, project: K.NO_PROJECT, t: Date.now(), src: LEAD_SRC });
  row('the SessionStart that follows briefs again', 'yes', yes(/Still told after a compact/.test(B.ctxOf(B.start('compact')))));
});

await section('reads', async () => {
  const X = twoProfiles('reads');
  seed(X);
  // What the fold says for itself, past the readers that skip these lines before it sees them.
  {
    const all = () => lines(X.log);
    const t = Date.now();
    K.record('know.read', { verb: 'find', q: 'x', hits: 0 }, onApi(X, t, LEAD_SRC));
    K.record('session.compact', { trigger: 'manual' }, onApi(X, t + 1, LEAD_SRC));
    K.record('know.brief', { source: 'startup', chars: 1, ids: [] }, onApi(X, t + 2, LEAD_SRC));
    row('a log holding what the memory notes about itself folds to the same graph', 'true', String(JSON.stringify(K.derive(all())) === JSON.stringify(K.derive(all().filter(e => !K.TELEMETRY.has(e.kind))))));
  }
  K.record('decision', { text: 'A decision to read about', source: 'stated' }, onApi(X, Date.now(), LEAD_SRC));
  const reads = () => lines(X.log).filter(e => e.kind === 'know.read');
  const last = () => reads().pop() || { f: {}, src: {} };
  const before = asJson(kh(X, ['acme-api', '--json']));
  const n0 = reads().length;
  const worker = { ...WORKER, CLAUDE_FLEET_SOCK: 'cf-acme-api' };
  kh(X, ['find', 'decision', 'read'], worker);
  row('a read leaves a line: verb, query, hits, session', 'find decision read 1 api-fix cf-acme-api cli', (() => { const e = last(); return `${e.f.verb} ${e.f.query} ${e.f.hits} ${e.src.slot} ${e.src.sock} ${e.src.via}`; })());
  kh(X, ['find', 'nothing', 'about', 'this']);
  row('...and a miss says so', 'find 0', `${last().f.verb} ${last().f.hits}`);
  kh(X, ['acme-api']);
  row('...the page', 'about acme-api 1', `${last().f.verb} ${last().f.query} ${last().f.hits}`);
  kh(X, ['acme-web']);
  row('...a project of this machine\'s that nothing was recorded for, though the read fails', 'about acme-web 0', `${last().f.verb} ${last().f.query} ${last().f.hits}`);
  kh(X, []);
  row('...the list', 'overview', last().f.verb);
  kh(X, ['waiting']);
  row('...what waits', 'waiting', last().f.verb);
  kh(X, ['touched', 'src/no-such.js']);
  row('...what touched a file', 'touched src/no-such.js 0', `${last().f.verb} ${last().f.query} ${last().f.hits}`);
  kh(X, ['rule', 'list', 'acme-api']);
  row('...the rules', 'rule.list acme-api 0', `${last().f.verb} ${last().f.query} ${last().f.hits}`);
  kh(X, ['fact', 'acme-api', 'never.set']);
  row('...a keyed fact', 'fact 0', `${last().f.verb} ${last().f.hits}`);
  row('every one of those landed', '9', reads().length - n0);
  const tok = `gh${'p'}_${'a1B2'.repeat(9)}`;
  kh(X, ['find', 'token', tok]);
  row('the query is scrubbed like any other text', 'no yes', `${yes(text(X.log).includes(tok))} ${yes(/\[redacted:github-token\]/.test(last().f.query))}`);

  // Nothing a read writes changes what anybody reads.
  const after = asJson(kh(X, ['acme-api', '--json']));
  const shape = (b) => JSON.stringify({ d: b.decisions, r: b.openRequests, s: (b.sessions || []).map(s => [s.slot, s.last]), w: b.waiting, e: b.earlier, last: b.last });
  row('reads never count as activity, or show on a page', 'yes no', `${yes(shape(before) === shape(after))} ${yes(/know\.read/.test(kh(X, ['acme-api']).stdout))}`);
  row('...the project\'s last-seen does not move', 'yes', (() => {
    const a = probe(X, `const v = await K.view({ sync: false }); return { last: K.projectsIn(v).find(p => p.name === 'acme-api').last };`);
    kh(X, ['acme-api']);
    const b = probe(X, `const v = await K.view({ sync: false }); return { last: K.projectsIn(v).find(p => p.name === 'acme-api').last };`);
    return yes(a.last > 0 && a.last === b.last);
  })());
  row('...no project appears from them', 'no', yes(/^-\s/m.test(kh(X, []).stdout)));
  kh(X, ['find', 'zebra-crossing']);
  row('...find never finds a question', 'yes', yes(/^not recorded/.test(kh(X, ['find', 'zebra-crossing']).stdout)));
  const served = probe(X, `const rows = K.eventsForPeer({ after: 0 }); return { kinds: [...new Set((rows.events || rows).map(e => e.kind))] };`);
  row('...and none crosses to a paired machine', 'no yes', `${yes((served.kinds || []).includes('know.read'))} ${yes((served.kinds || []).includes('decision'))}`);
  const peerIn = probe(X, `const files = K.peerFiles(process.env.HOME + '/.claude/fleet', 'vm'); return K.ingestPeerEvents(files, 'vm', [{ id: 'kpeerread', kind: 'know.read', t: 5, f: {} }, { id: 'kpeerbrief', kind: 'know.brief', t: 6, f: {} }], 0);`);
  row('...in either direction', '0', String(peerIn.added));
  row('the graph with reads in the log rebuilds to the same thing', '0', kh(X, ['rebuild', '--check']).status);

  // The report.
  const n1 = reads().length;
  const rep = kh(X, ['reads']);
  const j = asJson(kh(X, ['reads', '--json']));
  row('fleet-know reads: zero-hit questions first', 'yes', yes(rep.stdout.indexOf('ZERO HITS') === 0 && rep.stdout.indexOf('zebra-crossing') < rep.stdout.indexOf('ANSWERED') && rep.stdout.indexOf('decision read') > rep.stdout.indexOf('ANSWERED')));
  row('...the same question twice is one row with a count', '2', String(((j.missing || []).find(r => r.query === 'zebra-crossing') || {}).count));
  row('...says who asked', 'yes', yes(((j.answered || []).find(r => r.query === 'decision read') || { who: [] }).who.includes('acme-api/api-fix')));
  row('...reading the report is not itself a read', '0', reads().length - n1);
  const future = asJson(kh(X, ['reads', '--since', String(Date.now() + 60000), '--json']));
  const recent = asJson(kh(X, ['reads', '--since', '1h', '--json']));
  row('--since narrows it', '0 yes', `${(future.missing || []).length + (future.answered || []).length} ${yes((recent.missing || []).length > 0)}`);
  row('--since reads the same times --at does', '2', kh(X, ['reads', '--since', 'not-a-time']).status);

  // A log nobody else writes to must not be rescanned from further back at every read.
  const Y = twoProfiles('reads-slack');
  seed(Y);
  kh(Y, ['acme-api']);
  const b0 = probe(Y, `K.snapshot(process.env.HOME + '/.claude/fleet'); return { b: K.loadSnapshot(process.env.HOME + '/.claude/fleet').bytes };`);
  sleep(0);
  for (let i = 0; i < 400; i++) K.record('know.read', { verb: 'find', query: `padding the log out ${'x'.repeat(200)} ${i}`, hits: 0 }, { fleetDir: Y.fl, project: K.NO_PROJECT, t: Date.now(), src: { via: 'cli' } });
  const b1 = probe(Y, `K.snapshot(process.env.HOME + '/.claude/fleet'); return { b: K.loadSnapshot(process.env.HOME + '/.claude/fleet').bytes, size: (await import('node:fs')).statSync(process.env.HOME + '/.claude/fleet/' + K.LOG).size };`);
  row('reads alone: the snapshot still moves past them', 'yes', yes(b1.b > b0.b && b1.size - b1.b < 1024));

  // Through the MCP tool, flags beside find included.
  await new Promise((res) => {
    const calls = [
      { name: 'fleet_know', arguments: { rules: 'acme-api' } },
      { name: 'fleet_know', arguments: { rules: '' } },
      { name: 'fleet_know', arguments: { about: 'acme-api', fact: 'never.set' } },
      { name: 'fleet_know', arguments: { find: 'zebra-crossing', json: true } },
      { name: 'fleet_know', arguments: { rules: '-rf' } },
      { name: 'fleet_know', arguments: { about: 'acme-api', fact: '--json' } },
    ];
    const ch = spawn('node', [path.join(ROOT, 'mcp', 'fleet-mcp.mjs')], { env: { ...base(), HOME: X.h, CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'api-fix' }, stdio: ['pipe', 'pipe', 'ignore'] });
    const got = new Map();
    let buf = '';
    const n2 = reads().length;
    ch.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const o = JSON.parse(l); if (o.id != null) got.set(o.id, o); } catch {} }
    });
    ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }) + '\n');
    ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n');
    calls.forEach((c, i) => ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i + 2, method: 'tools/call', params: c }) + '\n'));
    const end = Date.now() + 25000;
    const tick = () => {
      if (got.size < calls.length + 2 && Date.now() < end) { setTimeout(tick, 50); return; }
      ch.kill();
      const txt = (i) => { const r = (got.get(i) || {}).result || {}; return ((r.content || [])[0] || {}).text || ''; };
      const err = (i) => !!((got.get(i) || {}).result || {}).isError;
      const t = (((got.get(1) || {}).result || {}).tools || []).find(x => x.name === 'fleet_know');
      row('fleet_know: rules and fact are in the schema', 'yes yes', `${yes(!!(t && t.inputSchema.properties.rules))} ${yes(!!(t && t.inputSchema.properties.fact))}`);
      row('...and who, knows and its topics', 'yes yes yes', `${yes(!!(t && t.inputSchema.properties.who))} ${yes(!!(t && t.inputSchema.properties.knows))} ${yes(!!(t && t.inputSchema.properties.topics))}`);
      row('...rules: what applies to a project', 'yes', yes(/most specific wins/.test(txt(2))));
      row('...with an empty name, what applies to every project in this profile', 'yes', yes(/every project in work/.test(txt(3))));
      row('...about with fact: one key, and not recorded when it is not', 'yes', yes(/^not recorded/.test(txt(4))));
      row('...a flag beside find is obeyed, not searched for', 'json', (() => { try { return JSON.parse(txt(5)).query ? 'json' : 'no query'; } catch { return `text: ${txt(5).slice(0, 50)}`; } })());
      row('...a flag where a name goes is refused', 'yes yes', `${yes(err(6))} ${yes(err(7))}`);
      const mine = reads().slice(n2);
      row('every fleet_know call is a read', '4 mcp', `${mine.length} ${[...new Set(mine.map(e => e.src.via))].join(',')}`);
      row('...with the calling session', 'api-fix cf-acme-api', `${(mine[0] || { src: {} }).src.slot} ${(mine[0] || { src: {} }).src.sock}`);
      res();
    };
    tick();
  });
  {
    // WHAT IS NOT A QUESTION. Most of a week's zero-hit reads were the interface missing: a verb that
    // does not exist, an option-looking word, an event id, each looked up as a project and logged as
    // memory nobody had. Each answers as what it is and leaves no zero-hit line; each stands beside a
    // read of the same shape that does log, so a log that stopped recording anything would not pass.
    const m0 = reads().length;
    const miss = (args) => { const r = kh(X, args); return { r, said: r.stdout + r.stderr, logged: reads().length }; };
    const dm = /did you mean find <words>, waiting or history <project>\?/;
    const v1 = miss(['inflight']), v2 = miss(['explain', 'the recall']), v3 = miss(['-s']);
    row('an unknown verb: did you mean find / waiting / history, and no project lookup logged', '1 yes 2 yes 2 yes 0',
      `${v1.r.status} ${yes(dm.test(v1.said))} ${v2.r.status} ${yes(dm.test(v2.said))} ${v3.r.status} ${yes(dm.test(v3.said))} ${v3.logged - m0}`);
    const known = miss(['acme-web']);
    row('...while a project this machine has, with nothing recorded, is still a miss on the log, with no verb offered', '1 1 no',
      `${known.r.status} ${known.logged - v3.logged} ${yes(dm.test(known.said))}`);
    const dec = K.record('decision', { text: 'Exports keep their column order', source: 'stated' }, onApi(X, Date.now(), LEAD_SRC));
    const n3 = reads().length;
    const sh = miss(['show', dec.id]), bare = miss([dec.id]);
    row('show <id>: the event whole, and a bare id is the same', '0 yes yes 0 yes',
      `${sh.r.status} ${yes(sh.said.startsWith(dec.id) && /^ {2}text: Exports keep their column order$/m.test(sh.said))} ${yes(/^ {2}source: stated$/m.test(sh.said))} ${bare.r.status} ${yes(bare.said === sh.said)}`);
    row('...logged as the show it was, answered', 'show 1 2', `${last().f.verb} ${last().f.hits} ${reads().length - n3}`);
    const none = miss(['show', 'k0000000000000000']), bad = miss(['show', 'acme-api']);
    row('...an id that names nothing says so and is not logged; a word that is not an id is refused', '1 yes 0 2',
      `${none.r.status} ${yes(/^not recorded: no event k0000000000000000$/m.test(none.said))} ${bad.logged - bare.logged} ${bad.r.status}`);
    row('...and none of it reaches the zero-hit list', 'no no no no', ['inflight', 'explain', '-s', 'k0000000000000000'].map(q => yes((asJson(kh(X, ['reads', '--json'])).missing || []).some(r => r.query === q))).join(' '));
  }
});

// ══ history: what the machine already had on record, and reading it back ══════════════════
// A fleet that started recording last week still has months behind it: merged PRs, ledgers,
// manifests, a default branch. The rig has all of them, a second profile that does not record, a
// live hook's view of some of the same things, and a clock pinned well after every source's time,
// so "the source's time" and "when this ran" cannot be mistaken for each other.
const DAY = 86400e3, HOUR = 3600e3;
const BF_T = Date.UTC(2026, 0, 10, 12), BF_NOW = BF_T + 60 * DAY;
const LOGIN = ['acme', 'dev'].join('-');         // built here: a login in the tree is what the name sweep reads for
const bfRig = (name, { live = true } = {}) => {
  const X = twoProfiles(name);
  const env = { CLAUDE_FLEET_NOW_MS: String(BF_NOW), PATH: `${path.join(X.h, 'stub-bin')}:${process.env.PATH}` };
  fs.mkdirSync(path.join(X.h, 'stub-bin'));
  fs.writeFileSync(path.join(X.h, 'stub-bin', 'gh'), `#!/bin/sh\necho "$*" >> "$HOME/gh.calls"\ncase "$*" in *"--repo acme/acme-api "*"--state merged"*) cat "$HOME/gh.json" ;; *) echo '[]' ;; esac\nexit 0\n`, { mode: 0o755 });
  const pr = (number, branch, title, created, merged) => ({ number, headRefName: branch, title, author: { login: LOGIN }, createdAt: iso(created), mergedAt: iso(merged), mergeCommit: { oid: `${number}abc` } });
  fs.writeFileSync(path.join(X.h, 'gh.json'), JSON.stringify([
    pr(1173, 'chore/y', 'Tidy the release script', BF_T + 3 * DAY, BF_T + 3 * DAY + HOUR),
    pr(1172, 'feat/x', 'Add the webhook retry', BF_T + 2 * DAY, BF_T + 5 * DAY),
    pr(1171, 'docs/typo', 'Fix a typo in the docs', BF_T + DAY, BF_T + 2 * DAY),
    pr(1170, 'fix/csv-export', 'Fix the CSV export', BF_T, BF_T + DAY),
  ]));
  const repo = path.join(X.h, 'gf-demo', 'acme-api');
  fs.mkdirSync(repo, { recursive: true });
  const g = (args, t) => run('git', ['-C', repo, ...args], { home: X.h, env: t ? { GIT_COMMITTER_DATE: `${Math.floor(t / 1000)} +0000`, GIT_AUTHOR_DATE: `${Math.floor(t / 1000)} +0000` } : {} });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  g(['remote', 'add', 'origin', 'https://github.com/acme/acme-api.git']);
  const commit = (subject, t) => { fs.appendFileSync(path.join(repo, 'a'), `${subject}\n`); g(['add', 'a']); g(['commit', '-qm', subject], t); };
  commit('Fix the CSV export (#1170)', BF_T + DAY);
  commit('Fix a typo in the docs (#1171)', BF_T + 2 * DAY);
  commit('Bump the version', BF_T + 4 * DAY);
  g(['update-ref', 'refs/remotes/origin/main', 'HEAD']); g(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
  g(['branch', 'fix/from-reflog'], BF_T + 6 * DAY);
  const session = (dir, sid, sock, items) => {
    if (sock) fs.writeFileSync(path.join(dir, `${sid}.json`), JSON.stringify({ session_id: sid, sock, slot: 'api-fix' }));
    fs.writeFileSync(path.join(dir, `${sid}.ledger`), JSON.stringify({ v: 1, seq: items.length, items }));
  };
  session(X.fl, 's-old', 'cf-acme-api', [
    { id: 1, text: 'Fix the CSV export', source: 'user', at: BF_T, state: 'done', closedAt: BF_T + HOUR, proof: 'https://github.com/acme/acme-api/pull/1170', closedBy: 'agent' },
    { id: 2, text: 'Write the migration note', source: 'fleet', at: BF_T + HOUR, state: 'done', closedAt: BF_T + 2 * HOUR, closedBy: 'agent' },
    { id: 3, text: 'I will merge when green', source: 'promise', at: BF_T + 2 * HOUR, state: 'stale', closedAt: BF_T + 3 * HOUR, closedBy: 'judge' },
    { id: 4, text: 'Nobody ever closed this', source: 'user', at: BF_T + 3 * HOUR, state: 'open' },
    { id: 5, text: 'Waiting on the owner this week', source: 'user', at: BF_NOW - 2 * DAY, state: 'waiting', progress: { at: BF_NOW - DAY } },
    { id: 6, text: 'Open since before recording started', source: 'user', at: BF_T + 4 * HOUR, state: 'open' },
  ]);
  session(X.fl, 's-q', 'cf-acme-api', [
    { id: 1, text: 'Pick the export format', source: 'user', at: BF_T + 4 * HOUR, state: 'open', replies: [{ at: BF_T + 5 * HOUR, text: '2', source: 'user', asked: 'Which format? 1. CSV 2. Parquet' }] },
    { id: 2, text: 'A brief from the lead', source: 'fleet', at: BF_T + 5 * HOUR, state: 'open', replies: [{ at: BF_T + 6 * HOUR, text: '1', source: 'fleet', asked: 'Merge it? 1. yes 2. no' }] },
    { id: 3, text: 'A brief with an old reply', source: 'fleet', at: BF_T + 6 * HOUR, state: 'open', replies: [{ at: BF_T + 7 * HOUR, text: '1' }] },
    { id: 4, text: 'Keep the old endpoint?', source: 'user', at: BF_T + 7 * HOUR, state: 'open', replies: [{ at: BF_T + 8 * HOUR, text: 'yes' }] },
    { id: 6, text: 'Ship on Friday or Monday?', source: 'fleet', at: BF_T + 8 * HOUR, state: 'open', woke: BF_T + 9 * HOUR },
    { id: 7, text: 'Monday', source: 'user', at: BF_T + 9 * HOUR, state: 'done', closedAt: BF_T + 9 * HOUR + 1000 },
    { id: 8, text: 'Deploy the site', source: 'fleet', at: BF_T + 9 * HOUR, state: 'open', woke: BF_T + 10 * HOUR },
    { id: 9, text: 'the deploy failed again', source: 'user', at: BF_T + 10 * HOUR, state: 'done', closedAt: BF_T + 10 * HOUR + 1000 },
    { id: 10, text: 'Which host?', source: 'fleet', at: BF_T + 10 * HOUR, state: 'open', woke: BF_T + 11 * HOUR },
    { id: 11, text: 'Use the vm', source: 'fleet', at: BF_T + 11 * HOUR, state: 'done', closedAt: BF_T + 11 * HOUR + 1000 },
    { id: 12, text: 'keep v1 for now', source: 'user', at: BF_T + 12 * HOUR, state: 'open', asked: 'Which API? 1. v1 2. v2' },
    { id: 13, text: 'Rename the export', source: 'user', at: BF_T + 13 * HOUR, state: 'open', replies: [{ at: BF_T + 14 * HOUR, text: '1', source: 'user' }] },
  ]);
  session(X.fl, 's-lost', '', [{ id: 1, text: 'From a folder nobody registered', source: 'user', at: BF_T, state: 'open' }]);
  const gone = path.join(X.h, 'gf-demo', 'acme-api-w1'), there = path.join(X.h, 'gf-demo', 'acme-api-w3');
  fs.mkdirSync(there);
  fs.writeFileSync(path.join(X.fl, 'cf-acme-api.manifest.tsv'), [
    `${gone}\tapi-fix\tfix/csv-export\tFix the CSV export`,
    `${there}\trate-limit\tfix/rate\tAdd a rate limit`,
    `${path.join(X.h, 'gf-demo', 'acme-api-w4')}\tcache-keys\tfix/from-reflog\tCache keys`,
    `${path.join(X.h, 'gf-demo', 'acme-api-w5')}\tdocs-pass\tdocs/untimed\tNo time anywhere for this one`,
    `${path.join(X.h, 'gf-demo', 'acme-api-w6')}\thealth`,
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(X.fl, 'cf-acme-api.brief.tsv'), [
    `${(BF_T - HOUR) / 1000}\t${gone}\tapi-fix\tdone\titems\t900\tabc`,
    `${(BF_T + 7 * DAY) / 1000}\t${there}\trate-limit\tdone\titems\t900\tabd`,
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(X.fl, 'cf-elsewhere.manifest.tsv'), `/tmp/nowhere\tghost\tghost/branch\tA fleet that is not on the list\n`);
  // The second profile has everything a backfill reads, and no log.
  fs.writeFileSync(path.join(X.pl, 'cf-personal-billing-svc.manifest.tsv'), `${path.join(X.h, 'gf-demo', 'billing-w1')}\tapi-fix\tfix/invoice\tInvoice replay\n`);
  fs.writeFileSync(path.join(X.pl, 'cf-personal-billing-svc.brief.tsv'), `${BF_T / 1000}\t${path.join(X.h, 'gf-demo', 'billing-w1')}\tapi-fix\tdone\titems\t900\tabe\n`);
  session(X.pl, 's-personal', 'cf-personal-billing-svc', [{ id: 1, text: 'Replay the invoices', source: 'user', at: BF_T, state: 'open' }]);
  if (live) {
    const on = (t, src) => onApi(X, t, src);
    const hook = { via: 'hook', session: 's-live', slot: 'master' };
    // Seen by the live hooks, each at the time they saw it, which is not GitHub's time.
    K.record('pr.merge', { repo: 'acme/acme-api', number: 1171, branch: 'docs/typo' }, on(BF_T + 2 * DAY + HOUR, { via: 'fleet-merged' }));
    K.record('turn.end', { repo: 'acme/acme-api', status: 'done', prs: [{ op: 'merge', repo: 'acme/acme-api', number: 1172, branch: 'feat/x' }] }, on(BF_T + 5 * DAY + HOUR, hook));
    K.record('request.open', { req: 's-old/6', text: 'Open since before recording started', source: 'user', state: 'open' }, on(BF_T + 4 * HOUR, { via: 'mod', session: 's-old', slot: 'api-fix' }));
    K.record('request.open', { req: 's-old/2', text: 'Write the migration note', source: 'fleet', state: 'open' }, on(BF_T + HOUR, { via: 'mod', session: 's-old', slot: 'api-fix' }));
    K.record('spawn', { worker: 'rate-limit', branch: 'fix/rate', repo: 'acme/acme-api', task: 'Add a rate limit' }, on(BF_T + 7 * DAY + 5000, { via: 'fleet-spawn', slot: 'master' }));
  }
  const bf = (...a) => run('node', [KNOW, 'backfill', ...a], { home: X.h, env });
  const hist = (...a) => run('node', [KNOW, 'history', ...a], { home: X.h, env });
  const page = (...a) => run('node', [KNOW, ...a], { home: X.h, env });
  const graph = () => K.rebuild(X.fl, { save: false }).graph;
  return { ...X, repo, gone, there, env, bf, hist, page, graph, commit, g };
};
const sameBytes = (f, before) => (text(f) === before ? 'same' : `moved by ${text(f).length - before.length}`);

await section('backfill: a dry run', () => {
  const X = bfRig('bf-dry');
  const before = text(X.log), n0 = lines(X.log).length;
  const r = X.bf('--dry-run');
  row('--dry-run answers', '0', r.status);
  const out = JSON.parse(X.bf('--dry-run', '--json').stdout);
  const w = out.profiles.find(p => p.profile === 'work') || { counts: {}, projects: {}, skipped: {} };
  row('...writes no line', 'same', sameBytes(X.log, before));
  row('...and no snapshot', 'no', yes(fs.existsSync(X.snap)));
  row('...and no read of itself', String(n0), lines(X.log).length);
  row('...prints a count per source', 'yes', yes(/by source: +prs \d+ +ledgers \d+ +spawns \d+ +commits \d+/.test(r.stdout)));
  row('...and per project', 'yes', yes(/by project:\n +acme-api +prs \d+ +ledgers \d+ +spawns \d+ +commits \d+/.test(r.stdout)));
  row('...counts each source', 'yes yes yes yes', ['prs', 'ledgers', 'spawns', 'commits'].map(s => yes(w.counts[s] > 0)).join(' '));
  row('...says it wrote nothing', 'yes', yes(/would add \d+ events \(a dry run: nothing written\)/.test(r.stdout)));
  row('...the real run adds exactly what it counted', String(w.added), JSON.parse(X.bf('--json').stdout).profiles.find(p => p.profile === 'work').wrote);
});

await section('backfill: once, and at the time it happened', () => {
  const X = bfRig('bf-main');
  const n0 = lines(X.log).length;
  const first = X.bf();
  const n1 = lines(X.log).length;
  const after = text(X.log);
  const built = fs.existsSync(X.snap) ? JSON.parse(text(X.snap)).bytes : -1;
  const again = X.bf();
  row('a run adds to the log', 'yes', yes(n1 > n0));
  row('...and leaves the graph built, so the next session\'s start does not pay for it', fs.statSync(X.log).size, built);
  row('...and a second run adds nothing', 'same', sameBytes(X.log, after));
  row('...and says why', 'yes', yes(/added 0 events/.test(again.stdout) && /already on record, so not added: \d+/.test(again.stdout)));
  const evs = lines(X.log), bf = evs.filter(e => e.src && e.src.via === 'backfill');
  row('every line it wrote says where it came from', String(n1 - n0), bf.length);
  row('...and has one id', String(bf.length), new Set(bf.map(e => e.id)).size);
  const one = (kind, pred) => bf.filter(e => e.kind === kind && pred(e.f));
  const merge = one('pr.merge', f => f.number === 1170)[0] || { f: {} };
  row('a merge carries GitHub\'s time, not this run\'s', iso(BF_T + DAY), iso(merge.t || 0));
  row('...and this run\'s as when it was known', iso(BF_NOW), iso(merge.rec || 0));
  row('...its title, branch and author', `Fix the CSV export fix/csv-export ${LOGIN}`, `${merge.f.title} ${merge.f.branch} ${merge.f.author}`);
  row('a request\'s close is the time it closed', iso(BF_T + HOUR), iso((one('request.state', f => f.req === 's-old/1')[0] || {}).t || 0));
  row('its opening is the PR\'s own time', iso(BF_T), iso((one('pr.open', f => f.number === 1170)[0] || {}).t || 0));
  const before = X.page('acme-api', '--at', iso(BF_T + DAY - HOUR)).stdout, then = X.page('acme-api', '--at', iso(BF_T + DAY + HOUR)).stdout;
  row('--at before a backfilled merge: not merged', 'yes no', `${yes(/PR #1170 open/.test(before))} ${yes(/PR #1170 merged/.test(before))}`);
  row('...and after it: merged', 'no yes', `${yes(/PR #1170 open/.test(then))} ${yes(/PR #1170 merged/.test(then))}`);
  const unknown = X.page('acme-api', '--at', iso(BF_T + DAY + HOUR), '--known-at', iso(BF_NOW - HOUR)).stdout;
  row('--known-at before the run: nobody knew it yet', 'no', yes(/PR #1170/.test(unknown)));
  row('...nor a merge a live writer saw later than that', 'no', yes(/PR #1171/.test(unknown)));
  const knew = X.page('acme-api', '--at', iso(BF_T + 3 * DAY), '--known-at', iso(BF_NOW - HOUR)).stdout;
  row('...but the one it did see, once it had happened', 'yes no', `${yes(/PR #1171 merged/.test(knew))} ${yes(/PR #1170/.test(knew))}`);
  // WHAT THE LIVE HOOKS SAW STAYS WHAT THEY SAW
  row('a merge a live writer recorded is not added again', '0 1', `${one('pr.merge', f => f.number === 1171).length} ${evs.filter(e => e.kind === 'pr.merge' && e.f.number === 1171).length}`);
  row('...nor one a turn\'s end recorded', '0', one('pr.merge', f => f.number === 1172).length);
  row('...while one nobody saw is', '1', one('pr.merge', f => f.number === 1173).length);
  const merged = K.attr(X.graph().nodes[K.prId('acme/acme-api', 1171)], 'merged');
  row('...and the graph keeps the live writer\'s time', iso(BF_T + 2 * DAY + HOUR), iso(merged || 0));
  row('a request a live hook opened is not opened again', '0 1', `${one('request.open', f => f.req === 's-old/2').length} ${evs.filter(e => e.kind === 'request.open' && e.f.req === 's-old/2').length}`);
  row('...and the close it never saw is added', 'done', (one('request.state', f => f.req === 's-old/2')[0] || { f: {} }).f.state);
  row('...and a spawn a live one recorded is not spawned again', '0', one('spawn', f => f.branch === 'fix/rate').length);
  // WHAT IT LEAVES ALONE
  const g = X.graph();
  row('no session comes back to life', 'no', yes(!!g.nodes['session:s-q']));
  row('a commit costs a line and no node', 'no', yes(Object.values(g.nodes).some(n => n.type === 'commit' && /^[0-9a-f]{40}$/.test(K.attr(n, 'sha') || ''))));
  row('an old open item stops reading as open, and says who closed it', 'expired backfill', (() => { const e = one('request.state', f => f.req === 's-old/4')[0] || { f: {} }; return `${e.f.state} ${e.f.by}`; })());
  row('...a week on, not today', iso(BF_T + 3 * HOUR + 7 * DAY), iso((one('request.state', f => f.req === 's-old/4')[0] || {}).t || 0));
  row('...and one a live hook opened stays the live hook\'s to close', '0', one('request.state', f => f.req === 's-old/6' && f.state === 'expired').length);
  row('...and this week\'s waiting item still waits', 'waiting', K.attr(g.nodes['request:s-old/5'], 'state'));
  const it = (req) => K.attr(g.nodes[`request:${req}`], 'authority');
  row('the owner\'s item is the owner\'s, a brief the lead\'s, a promise the worker\'s', 'owner lead worker', `${it('s-old/1')} ${(evs.find(e => e.kind === 'request.open' && e.f.req === 's-old/2') ? 'lead' : '?')} ${it('s-old/3')}`);
  row('...a proof that names a PR links it', 'yes', yes(!!g.edges[`closed-by|request:s-old/1|${K.prId('acme/acme-api', 1170)}`]));
  row('the derived graph still matches a rebuild', '0', X.page('rebuild', '--check').status);
  row('...once per row, however many lines that row would have been', 'yes', yes(/^ +1 +spawns: no time on record$/m.test(first.stdout)));
  row('it says how many of the owner\'s decisions it wrote', 'yes', yes(/the owner's answers, as the owner's decisions: 3$/m.test(first.stdout)));
  row('it prints what it skipped, and why', 'yes yes yes yes', [/ledgers: a session with no project on the list/, /spawns: no time on record/, /spawns: a manifest row with no branch/, /spawns: a manifest row from a fleet not on the project list/].map(p => yes(p.test(first.stdout))).join(' '));
  // A MANIFEST HAS NO TIME OF ITS OWN
  const sp = (b) => one('spawn', f => f.branch === b)[0] || {};
  row('a worker\'s start is the spawn\'s own line', iso(BF_T - HOUR), iso(sp('fix/csv-export').t || 0));
  row('...else its branch\'s first reflog line', iso(BF_T + 6 * DAY), iso(sp('fix/from-reflog').t || 0));
  row('...and no row gets a time it does not have', '0', one('spawn', f => f.branch === 'docs/untimed').length);
  row('a worker whose folder is gone finished when its PR merged', iso(BF_T + DAY), iso((one('retire', f => f.branch === 'fix/csv-export')[0] || {}).t || 0));
  row('...and one whose folder is still there is not ended', '0', one('retire', f => f.branch === 'fix/rate').length);
  row('commits: the subject and the PR it names', 'Fix the CSV export (#1170) 1170', (() => { const f = (one('commit', x => x.pr === 1170)[0] || { f: {} }).f; return `${f.subject} ${f.pr}`; })());
  row('...one that names no PR is kept too', 'yes', yes(one('commit', x => x.subject === 'Bump the version').length === 1));
  row('...at its commit time', iso(BF_T + 4 * DAY), iso((one('commit', x => x.subject === 'Bump the version')[0] || {}).t || 0));
  // AND A LATER RUN PICKS UP WHAT IS NEW, AND ONLY THAT
  X.commit('Add the changelog', BF_T + 8 * DAY);
  X.g(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const n2 = lines(X.log).length;
  X.bf();
  row('a later run adds only what is new', '1 Add the changelog', (() => { const a = lines(X.log).slice(n2); return `${a.length} ${(a[0] || { f: {} }).f.subject}`; })());
});

await section('backfill: which profiles', () => {
  const X = bfRig('bf-scope');
  const r = X.bf('--dry-run');
  row('a profile with no log is skipped, and it says so', 'yes', yes(/skipped profile personal: no know\.jsonl/.test(r.stdout)));
  row('...its ledger and manifest are not counted', 'no', yes(/personal: would add/.test(r.stdout)));
  X.bf();
  row('...and a real run does not start its log', 'no', yes(fs.existsSync(X.plog)));
  const pl = text(X.plog);
  const named = X.bf('--profile', 'personal', '--dry-run');
  row('--dry-run with --profile reads it', 'yes', yes(/personal: would add [1-9]/.test(named.stdout)));
  row('...and still writes nothing, not even the log', 'no', yes(fs.existsSync(X.plog) || pl !== ''));
  row('...and is not asked about the others', 'no', yes(/\bwork:/.test(named.stdout)));
  const real = X.bf('--profile', 'personal');
  row('--profile starts it, and only it', 'yes', yes(/personal: added [1-9]/.test(real.stdout) && lines(X.plog).length > 0));
  row('...with the same rules', 'yes', yes(lines(X.plog).every(e => e.src.via === 'backfill' && e.profile === 'personal')));
  row('a profile that is not there is refused', '1', X.bf('--profile', 'nosuch').status);
  // The recording profile's project the owner excluded: not asked of gh, not read, not written.
  const E = bfRig('bf-exclude');
  const web = path.join(E.h, 'gf-demo', 'acme-web');
  fs.mkdirSync(web, { recursive: true });
  const gw = (...a) => run('git', ['-C', web, ...a], { home: E.h });
  gw('init', '-q', '-b', 'main'); gw('config', 'user.email', 't@t'); gw('config', 'user.name', 't');
  gw('remote', 'add', 'origin', 'https://github.com/acme/acme-web.git');
  fs.writeFileSync(path.join(web, 'a'), 'a\n'); gw('add', 'a'); gw('commit', '-qm', 'Secret launch plan');
  fs.writeFileSync(path.join(E.fl, 'cf-acme-web.know'), 'exclude\n');
  fs.writeFileSync(path.join(E.fl, 'cf-acme-web.manifest.tsv'), `${web}-w1\tapi-fix\tfix/web\tA worker there\n`);
  fs.writeFileSync(path.join(E.fl, 'cf-acme-web.brief.tsv'), `${BF_T / 1000}\t${web}-w1\tapi-fix\tdone\titems\t900\tabf\n`);
  const ex = E.bf();
  row('an excluded project writes nothing', '0', lines(E.log).filter(e => e.project === 'acme-web').length);
  row('...and is not asked of gh', 'no', yes(/acme-web/.test(text(path.join(E.h, 'gh.calls')))));
  row('...and it says so', 'yes', yes(/projects: excluded from the memory/.test(ex.stdout)));
  row('...beside the project that was read', 'yes', yes(/acme-api/.test(text(path.join(E.h, 'gh.calls')))));
  const S = bfRig('bf-since');
  const sn = S.bf('--since', iso(BF_T + 4 * DAY), '--json');
  const w = JSON.parse(sn.stdout).profiles[0];
  const added = lines(S.log).filter(e => e.src.via === 'backfill');
  row('--since keeps what happened from then on', 'yes yes', `${yes(added.length > 0 && added.every(e => e.t >= BF_T + 4 * DAY))} ${yes(w.beforeSince > 0)}`);
  row('--since with a bad date is refused', '2', S.bf('--since', 'not a date').status);
  const G = bfRig('bf-nogh');
  // A runner can ship gh in /usr/bin. Only the two executables this read needs belong on
  // PATH; prepending an empty directory still finds the host's gh farther down it.
  const noGh = path.join(G.h, 'no-gh');
  fs.mkdirSync(noGh);
  fs.symlinkSync(process.execPath, path.join(noGh, 'node'));
  const git = run('sh', ['-c', 'command -v git'], { home: G.h }).stdout.trim();
  fs.symlinkSync(git, path.join(noGh, 'git'));
  const missing = run('gh', ['--version'], { home: G.h, env: { PATH: noGh } });
  row('no gh: the fixture really cannot execute gh', 'ENOENT', missing.error?.code);
  const off = run('node', [KNOW, 'backfill'], { home: G.h, env: { ...G.env, PATH: noGh } });
  row('no gh: the rest still lands, and it says what it could not read', 'yes yes', `${yes(lines(G.log).some(e => e.kind === 'commit'))} ${yes(/prs: gh is not installed/.test(off.stdout))}`);
});

await section('the owner\'s answers', async () => {
  const L = await import(path.join(ROOT, 'mods', 'ghostfleet', 'hooks', 'ledger.js'));
  const X = bfRig('bf-answers');
  const run1 = X.bf();
  const ans = lines(X.log).filter(e => e.kind === 'decision' && e.src.via === 'backfill');
  const g = X.graph();
  const by = Object.fromEntries(ans.map(e => [e.f.req, e]));
  const auth = (e) => (e ? K.attr(g.nodes[`decision:${e.id}`], 'authority') : '');
  row('a reply the owner sent becomes the owner\'s decision', 'owner', auth(by['s-q/1']));
  row('...at the time they sent it', iso(BF_T + 5 * HOUR), iso((by['s-q/1'] || {}).t || 0));
  row('...quoting the answer and the question', '2 | Which format? 1. CSV 2. Parquet', `${(by['s-q/1'] || { f: {} }).f.answer} | ${(by['s-q/1'] || { f: {} }).f.question}`);
  row('...and spells out what "2" picked', 'yes', yes(/already answered "2" \(Parquet\) to: Which format\?/.test((by['s-q/1'] || { f: {} }).f.text)));
  row('a lead\'s reply to a worker never does', 'no', yes('s-q/2' in by));
  row('...nor one from before replies said who sent them, on a lead\'s brief', 'no', yes('s-q/3' in by));
  row('...nor one on the owner\'s own item, since the item\'s text is their ask and no question put to them', 'no no', `${yes('s-q/4' in by)} ${yes('s-q/13' in by)}`);
  row('...and it says how many it could not quote', 'yes', yes(/^ +2 +ledgers: a reply of the owner's whose question is not on record$/m.test(run1.stdout)));
  row('a message right after a numbered question answers it', 'owner Which API? 1. v1 2. v2', `${auth(by['s-q/12'])} ${(by['s-q/12'] || { f: {} }).f.question}`);
  row('a lead\'s question the owner woke is answered', 'owner Monday Ship on Friday or Monday?', `${auth(by['s-q/6'])} ${(by['s-q/6'] || { f: {} }).f.answer} ${(by['s-q/6'] || { f: {} }).f.question}`);
  row('...but a wake that was no question is not a decision', 'no', yes('s-q/8' in by));
  row('...nor a wake by a lead\'s own message', 'no', yes('s-q/10' in by));
  row('the backfill writes no owner\'s word of any other kind', '3', ans.length);
  const page = X.page('acme-api').stdout;
  row('the project page shows it', 'yes', yes(/\[owner\] The owner already answered "2" \(Parquet\)/.test(page)));
  // THE LIVE PATH: a reply lands, ledgerChanges says so, the writer records it. Nothing else changes.
  const asked = L.askedIn('Here is where it stands.\n\nWhich way?\n1. Keep v1\n2. Move to v2');
  row('the question is read off the end of the turn', 'Which way? 1. Keep v1 2. Move to v2', asked);
  const base0 = L.addItem(L.emptyLedger(), { text: 'Move the API', at: BF_T, source: 'user', turnId: 't1' });
  const noop = L.ledgerChanges(base0, base0).filter(c => c.op === 'answer').length;
  const replied = L.addPrompt(base0, { text: '2', at: BF_T + HOUR, source: 'user', choiceTurn: 't1', asked }, [], []);
  const ch = L.ledgerChanges(base0, replied).filter(c => c.op === 'answer');
  row('ledgerChanges says a reply is new, once', '0 1 0', `${noop} ${ch.length} ${L.ledgerChanges(replied, replied).filter(c => c.op === 'answer').length}`);
  const fromLead = L.addPrompt(base0, { text: '2', at: BF_T + HOUR, source: 'fleet', choiceTurn: 't1', asked }, [], []);
  row('...and a lead\'s same "2" is no answer of the owner\'s', '0', L.ledgerChanges(base0, fromLead).filter(c => c.op === 'answer').length);
  const worded = L.addPrompt(base0, { text: 'move to v2 but keep the docs', at: BF_T + HOUR, source: 'user', choiceTurn: 't1', asked }, [], []);
  row('a worded answer is one too', 'move to v2 but keep the docs', (L.ledgerChanges(base0, worded).find(c => c.op === 'answer') || {}).answer);
  const fresh = L.addPrompt(base0, { text: 'move to v2 but keep the docs', at: BF_T + HOUR, source: 'user', choiceTurn: '', asked }, [], []);
  row('...and the same words with no question before them are not', '0', L.ledgerChanges(base0, fresh).filter(c => c.op === 'answer').length);
  const leadWords = L.addPrompt(base0, { text: 'move to v2 but keep the docs', at: BF_T + HOUR, source: 'fleet', choiceTurn: 't1', asked }, [], []);
  row('...a lead\'s words after a question carry no question at all', 'no', yes(leadWords.items.some(i => i.asked)));
  const brief = L.addPrompt(base0, { text: `Here is a whole new brief. ${'Do the next thing carefully. '.repeat(30)}`, at: BF_T + HOUR, source: 'user', choiceTurn: 't1', asked }, [], []);
  row('...nor a new brief that happens to come next', '0', L.ledgerChanges(base0, brief).filter(c => c.op === 'answer').length);
  // A NEW QUESTION AFTER A LEAD'S QUESTION IS NOT AN ANSWER. The lead's turn ended on a question, and
  // the owner's next message was about something else ("what is open? are the fixes merged?"): it was
  // recorded as the owner's answer, which never decays and rides every briefing.
  const asked2 = 'Your gap-list question is still open. Which do you want next? 1. Ship the migration 2. Fix the exporter';
  const answerCount = (text) => L.ledgerChanges(base0, L.addPrompt(base0, { text, at: BF_T + HOUR, source: 'user', choiceTurn: 't1', asked: asked2 }, [], [])).filter(c => c.op === 'answer').length;
  row('a new question on another subject after a lead\'s question is not an answer', '0', answerCount('hey what is open? are the fixes already merged? what about the other one'));
  // A yes answers what a yes can. To "Which next? 1. … 2. …" it says nothing of which, and as the
  // owner's decision it would be a pick nobody made; to an offer it is the whole answer.
  const offer = 'Shipped: 1. the login fix 2. the export endpoint Want me to open the PR?';
  const offerCount = (text) => L.ledgerChanges(base0, L.addPrompt(base0, { text, at: BF_T + HOUR, source: 'user', choiceTurn: 't1', asked: offer }, [], [])).filter(c => c.op === 'answer').length;
  row('...while "2" still is, and "yes" and "do it" are to a question a yes answers, and not to a which', '1 0 0 | 1 1 1', `${answerCount('2')} ${answerCount('yes')} ${answerCount('do it')} | ${offerCount('yes')} ${offerCount('do it')} ${offerCount('hazlo')}`);
  row('...and so is one that shares the question\'s words, even with a question in it', '1 1', `${answerCount('ship the migration first')} ${offerCount('yes, and why is the exporter broken?')}`);
  // PICKS IN THE OWNER'S OWN WORDS. Each was a real answer the rule above turned away: the option's
  // number inside a sentence, an option named by a word only it has (written the owner's way), and
  // a who, which or how long answered with what the question offered.
  const pickCount = (asked, text) => L.ledgerChanges(base0, L.addPrompt(base0, { text, at: BF_T + HOUR, source: 'user', choiceTurn: 't1', asked }, [], [])).filter(c => c.op === 'answer').length;
  row('an option\'s number inside a short message picks it', '1 1', `${answerCount('vamos con la 2')} ${answerCount('ok, 1 then, and keep going')}`);
  row('...an option named by a word only it has, run together or not', '1 1',
    `${pickCount('Which name for the CLI? 1. Tool Box 2. Scratch Pad', 'make it responsive and change it to ToolBox')} ${pickCount('Which name for the CLI? 1. Tool Box 2. Scratch Pad', 'scratchpad, and keep the old alias')}`);
  row('...a which or who answered with the names it offered', '1 1',
    `${pickCount('Which repos get the new CI: Acme, Toolbox or Billing?', 'todos menos Billing')} ${pickCount('Who should get the release notes, Acme or someone else?', 'not to Acme, to Toolbox and Billing')}`);
  row('...a how long answered with a quantity in its unit', '1', pickCount('How long should the demo slot be, 15 or 30 minutes?', 'I think 20 minutes, do a normal half split'));
  row('...but not a number past the options, a number in a question back, or a name it never offered', '0 0 0',
    `${answerCount('lo 7 primero')} ${answerCount('what does 2 change?')} ${pickCount('Which repos get the new CI: Acme, Toolbox or Billing?', 'ask Scratch first')}`);
  // OPENING WITH AN ANSWER'S WORD IS NOT ANSWERING. Each of these was on record as the owner's decision
  // on the list before it: the word also opens requests and reports, "si" is also "if", two words are
  // shared with nearly anything, and a list of new work opens with a number.
  const wrong = ['all pages need a footer', 'no the header is still too big, fix it', 'ok now add a dark theme', 'ok, now add a dark theme', '3 tests fail in the suite',
    'si el login falla muestra el error', 'the exporter page is slow, look at it', 'page 2 is broken', '1. make the header smaller 2. add a dark theme', '1. achica el header\n2. agrega un tema oscuro'];
  row('a request or a report that opens like an answer, in English or Spanish, is not one', 'none', wrong.filter(t => answerCount(t)).join(' | ') || 'none');
  const right = ['the exporter', 'fix the exporter', 'ok, 2 then', 'the second one', 'no, neither', 'not yet', 'dale con la 2'];
  row('...while each of these still is', 'none', right.filter(t => answerCount(t) !== 1).join(' | ') || 'none');
  row('a word of address changes neither: "dale bro" is the yes, and "ok bro add a footer" is a request', '1 1 1 | 0 0 0',
    `${offerCount('dale bro')} ${offerCount('si dale')} ${answerCount('2 pls')} | ${offerCount('ok bro add a footer')} ${offerCount('bro the login is slow')} ${answerCount('dale bro')}`);
  // A turn whose questions are items of their own has its answers on record there, one per question
  // it closed. A message that closed none of them is not the owner's answer to the whole list.
  const THREE = 'Three calls:\n\n1. Should acme-api keep the v1 export?\n2. Should billing-svc keep the webhook log for 30 days?\n3. Should toolbox drop node 18?';
  const withQs = L.captureForYou(base0, L.turnForYou(THREE), { at: BF_T, turnId: 't1' }).ledger;
  const typed = (text) => { const s = L.settlePerson(withQs, text, { at: BF_T + HOUR, choiceTurn: 't1', view: null }); return L.addPrompt(s ? s.ledger : withQs, { text, at: BF_T + HOUR, source: 'user', choiceTurn: 't1', asked: s ? '' : L.askedIn(THREE) }, [], []); };
  const told = (text) => L.ledgerChanges(withQs, typed(text)).filter(c => c.op === 'answer').map(c => `${c.how}:${c.answer}`).join(' ') || 'none';
  row('a message that closes none of a turn\'s questions is no decision; one that answers is each question\'s own',
    'none none none | question:1. yes question:2. no', `${told('all the acme-web tests are failing')} ${told('the billing-svc webhook page is slow')} ${told('1. make the header smaller 2. add a dark theme')} | ${told('1. yes\n2. no')}`);
  // A lead's question to a worker, woken by two shared words: read by the same test.
  const asks = { ...L.emptyLedger(), seq: 1, items: [{ id: '1', text: 'Should billing-svc rotate the webhook log weekly or monthly?', at: BF_T, state: 'waiting', source: 'fleet', progress: { at: BF_T, reason: 'waits' } }] };
  const wokeBy = (text) => { const l = L.addPrompt(asks, { text, at: BF_T + HOUR, source: 'user' }, [], []); return `${l.items[0].state}:${L.ownerAnswers(l).length}`; };
  row('a lead\'s question the owner\'s message woke is answered only by an answer', 'open:0 open:1', `${wokeBy('the billing-svc webhook page is slow, look at it')} ${wokeBy('rotate the webhook log monthly')}`);
  // What an older ledger holds by the looser reading stays in it, and is not written out again.
  const older = { ...L.emptyLedger(), seq: 2, items: [{ id: '1', text: 'all pages need a footer', at: BF_T, state: 'done', source: 'user', asked: asked2 }, { id: '2', text: 'the exporter', at: BF_T + 1, state: 'done', source: 'user', asked: asked2 }] };
  row('an answer an older ledger recorded loosely is left there and not written as a decision', '2 the exporter', `${L.parseLedger(JSON.stringify(older)).items.filter(i => i.asked).length} ${L.ownerAnswers(older).map(a => a.answer).join(' ')}`);
  const W = bfRig('bf-live-answer', { live: false });
  fs.writeFileSync(path.join(W.fl, 's-live2.json'), JSON.stringify({ session_id: 's-live2', sock: 'cf-acme-api', slot: 'api-fix' }));
  run(WRITER, ['ledger', 'session=s-live2', `fleet=${W.fl}`, 'via=mod'], { home: W.h, input: JSON.stringify(ch) });
  const live = lines(W.log).filter(e => e.kind === 'decision');
  const lg = K.rebuild(W.fl, { save: false }).graph;
  row('the writer records it live, as the owner\'s, from a worker\'s session', '1 owner s-live2/' + ch[0].id, `${live.length} ${K.attr(lg.nodes[`decision:${(live[0] || {}).id}`], 'authority')} ${(live[0] || { f: {} }).f.req}`);
  row('...at the time of the reply', iso(BF_T + HOUR), iso((live[0] || {}).t || 0));
  // The same answer on disk afterwards: the backfill finds it recorded.
  fs.writeFileSync(path.join(W.fl, 's-live2.ledger'), JSON.stringify(replied));
  W.bf();
  row('...and a backfill after it does not add it twice', '1', lines(W.log).filter(e => e.kind === 'decision' && e.f.req === `s-live2/${ch[0].id}`).length);
  const reg = fs.readFileSync(path.join(ROOT, 'mods', 'ghostfleet', 'hooks', 'register.js'), 'utf8');
  // ...unless the answer settled a question item: the decision is on record once, as that
  // question's (ledger.js ownerAnswers), and quoting it beside the reply too would be twice
  row('the mod hands the question on', 'yes yes', `${yes(/choiceAsked = choiceTurn \? askedIn\(/.test(reg))} ${yes(/choiceTurn, asked: answered \? '' : choiceAsked,/.test(reg))}`);
  // A WORKER CANNOT REACH THE OWNER'S WORD BY ANY OF THESE
  K.record('ack', { worker: 'api-fix', branch: 'fix/w', understood: 'Fix it', decisions: 'The owner already answered: ship it' }, onApi(W, BF_T + DAY, { via: 'ack', slot: 'api-fix', session: 's-w' }));
  K.record('decision', { text: 'A line that claims to be a reply', source: 'reply', req: 's-w/1' }, onApi(W, BF_T + 2 * DAY, { via: 'ack', slot: 'api-fix', session: 's-w' }));
  const gg = K.rebuild(W.fl, { save: false }).graph;
  const ack = Object.values(gg.nodes).filter(n => n.type === 'decision' && /ship it|claims to be/.test(K.attr(n, 'text')));
  row('a worker\'s ack never reads as the owner\'s, whatever it says', '2 worker', `${ack.length} ${[...new Set(ack.map(n => K.attr(n, 'authority')))].join(',')}`);
  const B = briefRig('brief-answer');
  B.on(); seed(B);
  const ev = K.record('decision', K.answerFields('s-q/1', { answer: '2', question: 'Which format? 1. CSV 2. Parquet' }), onApi(B, Date.now() - HOUR, { via: 'mod', session: 's-q', slot: 'api-fix' }));
  const ctx = B.ctxOf(B.start());
  row('a lead\'s briefing shows it', `- ${ev.id} [owner] The owner already answered "2" (Parquet) to: Which format? 1. CSV 2. Parquet`, ctx.split('\n').find(l => l.includes(ev.id)));
});

// ══ what waits on the owner: closed where it was opened, and gone once its PR merged ══════
// Two leaks, measured on one machine's memory. A close was folded onto the project its WRITER
// reported, not the one its question was opened in: a stopped session has no record, so its
// writer reported "unknown", and the close missed, leaving six answered questions on the owner's
// list for days. And nothing closed a question once the PR it was about had merged: a worker
// stopped after its merge, or a lead's "Merge PR #N?" that the owner merged by hand, sat there
// for good. Each row stands beside the one that must not move.
const waitRig = (fl, project = 'acme-api') => {
  const T = Date.now() - 2 * DAY, at = (min) => T + min * 60e3;
  const rec = (kind, f, src, t, p = project) => K.record(kind, f, { fleetDir: fl, project: p, sock: 'cf-acme-api', t, rec: t, src });
  const lead = { via: 'ledger', session: 's-lead', slot: 'master' }, spawner = { via: 'fleet-spawn', slot: 'master' }, gh = { via: 'fleet-merged' };
  const w1 = { via: 'mod', session: 's-w1', slot: 'api-fix' }, w2 = { via: 'mod', session: 's-w2', slot: 'docs-pass' };
  rec('session.start', { repo: 'acme/acme-api', branch: 'main' }, { via: 'hook', session: 's-lead', slot: 'master' }, at(0));
  for (const [worker, branch] of [['api-fix', 'fix/w1'], ['docs-pass', 'docs/w2']]) rec('spawn', { worker, branch, repo: 'acme/acme-api', task: `Work for ${worker}` }, spawner, at(1));
  rec('session.start', { repo: 'acme/acme-api', branch: 'fix/w1' }, { via: 'hook', session: 's-w1', slot: 'api-fix' }, at(2));
  rec('session.start', { repo: 'acme/acme-api', branch: 'docs/w2' }, { via: 'hook', session: 's-w2', slot: 'docs-pass' }, at(2));
  const ask = (src, id, text) => rec('request.open', { req: `${src.session}/${id}`, text, source: 'question', state: 'open' }, src, at(10));
  ask(w1, 1, 'Merge the CSV fix once CI is green? 1. yes 2. no');
  ask(w2, 1, 'Should the docs keep the old flag name?');
  ask(lead, 1, 'Merge PR #1181 now that review is done?');
  ask(lead, 2, 'Merge acme/acme-web#1182 as well?');
  ask(lead, 3, 'Review PR #1183 when you can?');
  ask(lead, 5, 'Which plan tier gets the rate limit?');
  ask(lead, 6, 'Rename the export endpoint to v2?');
  // answered, by writers that reported the wrong project: the session's own, once its record was
  // gone, and a hand-run close from another project's checkout
  rec('request.state', { req: 's-lead/5', state: 'done', proof: 'the owner picked the pro tier' }, lead, at(20), 'unknown');
  rec('request.state', { req: 's-lead/6', state: 'done', proof: 'the owner said yes' }, { via: 'fleet-ledger', slot: 'master' }, at(20), 'acme-web');
  for (const [n, branch] of [[1180, 'fix/w1'], [1181, 'feat/export'], [1183, 'feat/cache']]) rec('pr.open', { repo: 'acme/acme-api', number: n, branch }, gh, at(5));
  rec('pr.merge', { repo: 'acme/acme-api', number: 1180, branch: 'fix/w1' }, gh, at(90));
  rec('pr.merge', { repo: 'acme/acme-api', number: 1181, branch: 'feat/export' }, gh, at(90));
  rec('pr.merge', { repo: 'acme/acme-web', number: 1182, branch: 'feat/web' }, gh, at(90), 'acme-web');
};
const WAIT_ROWS = [['the CSV fix', /Merge the CSV fix/], ['old flag', /old flag name/], ['#1181', /Merge PR #1181/], ['acme-web#1182', /acme-web#1182/],
  ['#1183', /Review PR #1183/], ['plan tier', /Which plan tier/], ['export v2', /Rename the export endpoint/]];
const waitSays = (text) => WAIT_ROWS.map(([k, re]) => `${k}:${yes(re.test(text))}`).join(' ');

await section('waiting on the owner', async () => {
  const X = newHome('waiting-close');
  waitRig(X.fl);
  const n0 = lines(X.log).filter(e => !/^know\./.test(e.kind)).length;
  const w = kh(X, ['waiting']).stdout;
  row('waiting: a close its writer filed under "unknown" or another project still closes the question', 'no no',
    `${yes(/Which plan tier/.test(w))} ${yes(/Rename the export endpoint/.test(w))}`);
  row('...read off a log written before the fix, adding no event to it', String(n0), lines(X.log).filter(e => !/^know\./.test(e.kind)).length);
  row('a worker\'s question leaves once its PR merges, and a question naming PR #N once #N merges', 'no no',
    `${yes(/Merge the CSV fix/.test(w))} ${yes(/Merge PR #1181/.test(w))}`);
  row('...while these stay: another repo\'s #N, a PR still open, a worker with no PR', 'yes yes yes',
    `${yes(/acme-web#1182/.test(w))} ${yes(/Review PR #1183/.test(w))} ${yes(/old flag name/.test(w))}`);
  const j = kjson(X, ['waiting']);
  const WANT = 'the CSV fix:no old flag:yes #1181:no acme-web#1182:yes #1183:yes plan tier:no export v2:no';
  row('...and its JSON says the same', WANT, waitSays(JSON.stringify(j.rows || [])));
  // A SNAPSHOT FOLDED BY THE OLD RULE IS NOT TRUSTED. Its version (6) is the one before closes moved
  // to the request's own project; a reader that still took it would go on showing what it held.
  const snap = JSON.parse(text(X.snap));
  for (const [k, e] of Object.entries(snap.graph.edges)) if (/^request-in\|request:s-lead\/5\|/.test(k)) e.m = e.m.filter(x => x[1] !== 'close');
  fs.writeFileSync(X.snap, JSON.stringify({ ...snap, v: 6 }));
  row('...and a snapshot saved by the old rule is rebuilt, not read', 'no', yes(/Which plan tier/.test(kh(X, ['waiting']).stdout)));
  // A WRITER WITH NO SESSION RECORD (stopped, its <sid>.json gone) files under the project the log
  // already knows the session by, and never under "unknown"
  const ch = [{ op: 'state', id: '3', state: 'done', proof: 'reviewed', t: Date.now() }];
  run(WRITER, ['ledger', 'session=s-lead', `fleet=${X.fl}`, 'via=mod'], { home: X.h, input: JSON.stringify(ch) });
  const last = lines(X.log).filter(e => e.kind === 'request.state' && e.f.req === 's-lead/3').pop() || {};
  row('a writer with no session record files its close under the session\'s project, not "unknown"', 'acme-api', last.project);
  row('...so that close takes the question off the list', 'no', yes(/Review PR #1183/.test(kh(X, ['waiting']).stdout)));
  // THE BRIEFING AND THE MCP read the same list
  const B = briefRig('brief-waiting');
  B.on(); waitRig(B.fl);
  const ctx = B.ctxOf(B.start());
  row('the lead\'s briefing agrees', WANT, waitSays(ctx));
  await new Promise((res) => {
    const ch2 = spawn('node', [path.join(ROOT, 'mcp', 'fleet-mcp.mjs')], { env: { ...base(), HOME: X.h, CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'master' }, stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '', got = '';
    ch2.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const o = JSON.parse(l); if (o.id === 2) got = (((o.result || {}).content || [])[0] || {}).text || ''; } catch {} }
    });
    ch2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }) + '\n');
    ch2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fleet_know', arguments: { waiting: true } } }) + '\n');
    const end = Date.now() + 25000;
    const tick = () => {
      if (!got && Date.now() < end) { setTimeout(tick, 50); return; }
      ch2.kill();
      row('...and so does fleet_know waiting, the reviewed one gone from both', `${WANT.replace('#1183:yes', '#1183:no')} same`, `${waitSays(got)} ${waitSays(got) === waitSays(kh(X, ['waiting']).stdout) ? 'same' : 'differs'}`);
      res();
    };
    tick();
  });
});

await section('history', () => {
  const X = bfRig('bf-history');
  const on = (t, src) => onApi(X, t, src);
  K.record('deploy', { target: 'acme-web production', cmd: 'vercel deploy', commit: 'a1b2c3d4e5' }, on(BF_T + 6 * DAY, { via: 'hook', slot: 'master', session: 's-live' }));
  K.record('fact', { key: 'api.version', value: 'v1' }, on(BF_T + DAY + HOUR, LEAD_SRC));
  K.record('fact', { key: 'api.version', value: 'v2' }, on(BF_T + 5 * DAY, OWNER_SRC));
  K.record('rule', { text: 'Never force-push the release branch', scope: 'project:acme-api' }, on(BF_T + 3 * DAY, OWNER_SRC));
  K.record('rule', { text: 'A rule about the other project', scope: 'project:acme-web' }, on(BF_T + 3 * DAY, OWNER_SRC));
  K.record('rule', { text: 'Every project waits for green', scope: 'profile' }, on(BF_T + 3 * DAY + 1000, LEAD_SRC));
  K.record('decision', { text: 'Keep the v1 export', source: 'stated' }, on(BF_T + 4 * DAY, LEAD_SRC));
  K.record('decision', { text: 'Use RFC 4180 quoting', source: 'ack' }, on(BF_T + 4 * DAY + 1000, { via: 'ack', slot: 'api-fix', session: 's-w' }));
  X.bf();
  const r = X.hist('acme-api'), L = r.stdout.trimEnd().split('\n');
  row('history answers', '0', r.status);
  row('...one line per thing, each with its time', 'yes', yes(L.slice(1).every(l => /^\d{4}-\d{2}-\d{2}$/.test(l) || /^ {2}\d{2}:\d{2} {2}\S/.test(l))));
  const days = L.filter(l => /^\d{4}-\d{2}-\d{2}$/.test(l));
  row('...grouped by day', 'yes', yes(days.length >= 5 && new Set(days).size === days.length));
  row('...oldest day first, so the newest is last', 'yes', yes(days.join() === [...days].sort().join()));
  row('...and in order inside a day', 'yes', yes((() => {
    const seen = []; let d = '';
    for (const l of L.slice(1)) { if (/^\d{4}/.test(l)) d = l; else seen.push(`${d} ${l.slice(2, 7)}`); }
    return seen.join() === [...seen].sort().join();
  })()));
  const has = (p) => L.filter(l => p.test(l)).length;
  row('a merged PR, with its title, branch and author', 1, has(new RegExp(`PR #1170 merged: Fix the CSV export \\(fix/csv-export\\) by ${LOGIN}`)));
  row('...once, however many writers saw it', '1 1', `${has(/PR #1171 merged/)} ${has(/PR #1172 merged/)}`);
  row('a commit a merge already said is not said again', '0 0', `${has(/commit .*\(#1170\)/)} ${has(/commit .*\(#1171\)/)}`);
  row('...and one nothing else said is', 1, has(/commit [0-9a-f]{8} Bump the version/));
  row('a decision, saying who said it', 1, has(/\[lead\] decision: Keep the v1 export/));
  row('...a worker\'s says so', 1, has(/\[worker api-fix\] decision: Use RFC 4180 quoting/));
  row('...and an owner\'s answer', 1, has(/\[owner\] decision: The owner already answered "2" \(Parquet\)/));
  row('a rule, saying who', 1, has(/\[owner\] rule \(project:acme-api\): Never force-push/));
  row('...one for the whole profile is here too', 1, has(/\[lead\] rule \(profile\): Every project waits/));
  row('...another project\'s is not', 0, has(/A rule about the other project/));
  row('a deploy', 1, has(/deploy .*vercel deploy.* at a1b2c3d4/));
  row('a keyed fact changing', '1 1', `${has(/\[lead\] api\.version = v1$/)} ${has(/\[owner\] api\.version = v2 \(was v1\)/)}`);
  row('a worker starting, with what it was for', 1, has(/worker api-fix started on fix\/csv-export: Fix the CSV export/));
  row('...and finishing', 1, has(/worker api-fix finished \(fix\/csv-export\)/));
  const hms = (l) => l.slice(2, 7);
  row('a merge sits on the day GitHub says it happened', 'yes', yes((() => {
    const i = L.findIndex(l => /PR #1170 merged/.test(l));
    return L.slice(0, i).filter(x => /^\d{4}-/.test(x)).pop() === iso(BF_T + DAY).slice(0, 10) && hms(L[i]) === iso(BF_T + DAY).slice(11, 16);
  })()));
  const sinceDay = iso(BF_T + 4 * DAY).slice(0, 10), untilDay = iso(BF_T + 4 * DAY).slice(0, 10);
  const nar = X.hist('acme-api', '--since', sinceDay, '--until', untilDay).stdout;
  row('--since and --until narrow it, a bare date meaning that whole day', 'yes yes no', `${yes(/Keep the v1 export/.test(nar))} ${yes(/Bump the version/.test(nar))} ${yes(/PR #1170/.test(nar))}`);
  row('...an empty range says so', 'yes', yes(/nothing recorded in that range/.test(X.hist('acme-api', '--since', iso(BF_NOW + DAY)).stdout)));
  row('...a date it cannot read is refused', '2', X.hist('acme-api', '--until', 'someday').status);
  const at = X.hist('acme-api', '--at', iso(BF_T + DAY + 2 * HOUR)).stdout;
  row('--at stops it there', 'yes no', `${yes(/PR #1170 merged/.test(at))} ${yes(/PR #1173/.test(at))}`);
  const ka = X.hist('acme-api', '--known-at', iso(BF_NOW - HOUR)).stdout;
  row('--known-at before the backfill: only what was recorded by then', 'no yes', `${yes(/PR #1170 merged/.test(ka))} ${yes(/PR #1171 merged/.test(ka))}`);
  const nobody = X.hist('nosuch');
  row('a project nobody knows is not recorded', '1 yes', `${nobody.status} ${yes(/^fleet-know: not recorded/m.test(nobody.stderr))}`);
  row('no project named is refused', '2', X.hist().status);
  row('--json carries the rows', 'yes', yes((() => { const j = JSON.parse(X.hist('acme-api', '--json').stdout); return j.project === 'acme-api' && j.rows.some(x => x.kind === 'pr') && j.earlier === 0; })()));
  row('history is a read, and leaves a line like any', 'yes', yes(lines(X.log).some(e => e.kind === 'know.read' && e.f.verb === 'history')));
  // THE BOUND: 260 lines in a range, of which the 200 newest print.
  const H = newHome('bf-bound');
  for (let i = 0; i < 260; i++) K.record('commit', { sha: `c${String(i).padStart(39, '0')}`, subject: `Commit number ${i}` }, { fleetDir: H.fl, project: 'acme-web', sock: 'cf-acme-web', t: BF_T + i * HOUR, src: { via: 'backfill' } });
  const b = kh(H, ['history', 'acme-web']).stdout, bl = b.split('\n');
  row('a long range keeps the newest', 'yes no', `${yes(/Commit number 259$/m.test(b))} ${yes(/Commit number 59$/m.test(b))}`);
  row('...the same number however long the log', 200, bl.filter(l => /Commit number/.test(l)).length);
  const more = /^\+(\d+) earlier: --since (\S+) --until (\S+)$/m.exec(b) || [];
  row('...and says how many earlier, and how to read them', '60', more[1]);
  const back = more[2] ? kh(H, ['history', 'acme-web', '--since', more[2], '--until', more[3]]).stdout : '';
  row('...which is exactly the rest', '60 yes yes', `${back.split('\n').filter(l => /Commit number/.test(l)).length} ${yes(/Commit number 59$/m.test(back))} ${yes(/Commit number 0$/m.test(back))}`);
  row('...and that page has no earlier line', 'no', yes(/ earlier: --since/.test(back)));
  row('a repeated sha is one line', 'yes', yes((() => {
    K.record('commit', { sha: `c${String(259).padStart(39, '0')}`, subject: 'Commit number 259', repo: 'acme/acme-web' }, { fleetDir: H.fl, project: 'acme-web', sock: 'cf-acme-web', t: BF_T + 259 * HOUR, src: { via: 'backfill' } });
    return kh(H, ['history', 'acme-web']).stdout.split('\n').filter(l => /Commit number 259$/.test(l)).length === 1;
  })()));
  // PRIVACY, ON THE FIXTURE'S OWN PROJECTS
  const hsp = know(['history', 'scratch'], { env: ON_PERSONAL });
  row('a private project of another profile has no history here; from its own it has, plain and unwarned', '1 0 yes no',
    `${know(['history', 'scratch']).status} ${hsp.status} ${yes(/Parse in chunks of 64 KiB/.test(hsp.stdout))} ${yes(hsp.stdout.includes(K.PRIV_NOTE.slice(0, 30)))}`);
  row('...an excluded one is not there', '1', know(['history', 'toolbox']).status);
  // Excluded after it recorded: the lines stay in the log, and no answer shows them.
  K.record('decision', { text: 'A launch nobody should read about', source: 'stated' }, { fleetDir: X.fl, project: 'acme-web', sock: 'cf-acme-web', t: BF_T, src: LEAD_SRC });
  const shown = X.hist('acme-web');
  fs.writeFileSync(path.join(X.fl, 'cf-acme-web.know'), 'exclude\n');
  const hidden = X.hist('acme-web');
  row('...nor one excluded after it recorded, though its lines stay in the log', 'yes 1 no', `${yes(/A launch nobody/.test(shown.stdout))} ${hidden.status} ${yes(/A launch nobody/.test(hidden.stdout))}`);
  // The fixture fleet, through the command, for what a lead would see of a real one.
  const fx1 = know(['history', 'acme-api']).stdout;
  row('the fixture: its merge, its deploy, its worker, its decision', 'yes yes yes yes', [/PR #1170 merged/, /deploy .*vercel deploy/, /worker \S+ started/, /decision: Keep the v1 export/].map(p => yes(p.test(fx1))).join(' '));
  // The example in the docs, against what the fixture fleet prints, the way the briefing's is held: a
  // fixture of its own, since the shared one has been written to by the time this runs.
  const F3 = path.join(DIR, 'fx-docs-history');
  const built = run('node', [path.join(ROOT, 'test', 'helpers', 'know-fixture.mjs'), F3], { home: F3 });
  const sample = run('node', [KNOW, 'history', 'acme-api', '--no-sync'], { home: F3, env: { CLAUDE_FLEET_NOW_MS: String(Number(built.stdout.trim()) + 111 * 60000) } }).stdout.trim();
  row('the fixture\'s history is the one docs/MEMORY.md prints', 'yes', yes(sample.length > 200 && text(path.join(ROOT, 'docs', 'MEMORY.md')).includes(sample)));
});

// Every line a backfill writes lands behind the snapshot's high-water, which is the one shape a read
// cannot just fold onto what it holds. So a snapshot exists first, as on any machine with a log.
await section('backfill: a read after it is still right', () => {
  const home = path.join(DIR, 'bench-bf');
  const bench = path.join(ROOT, 'test', 'helpers', 'know-bench.mjs');
  const benv = { ...base(), HOME: FX };
  const kn = (...a) => spawnSync('node', [KNOW, ...a], { encoding: 'utf8', timeout: 60000, env: { ...base(), HOME: home } });
  const g = spawnSync('node', [bench, 'gen', home, '3000', '--projects', '5', '--now', String(BF_NOW)], { encoding: 'utf8', timeout: 60000, env: benv });
  const before = kn('acme-api', '--no-sync');
  const bf = spawnSync('node', [bench, 'backfill', home, '3000', '--now', String(BF_NOW)], { encoding: 'utf8', timeout: 60000, env: benv });
  const evs = lines(path.join(home, '.claude', 'fleet', K.LOG));
  const old = evs.filter(e => e.src && e.src.via === 'backfill');
  row('the bench adds a backfill of the size asked, and says so', `yes ${old.length}`, `${yes(g.status === 0 && before.status === 0 && bf.status === 0 && old.length >= 3000)} ${String(bf.stdout).trim()}`);
  row('...of lines older than everything else in the log', 'yes', yes(old.every(e => e.t < BF_NOW - 60 * DAY)));
  const after = kn('acme-api', '--no-sync');
  row('...and the page reads it', 'yes', yes(after.status === 0 && /WHERE IT STANDS/.test(after.stdout)));
  row('...and the graph it read is the one a rebuild makes', '0', kn('rebuild', '--check').status);
});

// ══ recall: the owner's words, matched to the memory, in a lead's turn ═════════
// The failure: a lead compacted a hundred times recommended cancelling work it had planned itself,
// while the reason sat in this memory. So each message the OWNER sends a LEAD is searched, and the
// best few matches ride into that turn (lib/know-recall.mjs, hooks/fleet-event.sh). Every row
// stands beside its opposite: the owner's words beside the fleet's same words, a lead beside a
// worker, a match beside none, a Claude lead beside a codex one.
const RECALL_HEAD = "[fleet] From the fleet's memory, matched to the owner's words above";
const recallOf = (B, r) => { const c = B.ctxOf(r); const i = c.indexOf(RECALL_HEAD); return i < 0 ? '' : c.slice(i); };
const recallRows = (t) => (t.match(/^- \d{4}-\d{2}-\d{2} k[0-9a-f]{16} \[/gm) || []).length;
const ups = (B, prompt, more = {}, extra = {}) => B.fire('UserPromptSubmit', { prompt, ...extra }, { CLAUDE_FLEET_RECALL_BUDGET_MS: '30000', ...more });
const DAYMS = 86400e3;
// The ordinary traffic of a fleet, sharing no rare word with the asks below: what makes a word rare.
const noise = (B, n, t0) => {
  for (let i = 0; i < n; i++) K.record('turn.end', { status: 'done', said: `Ran the suite on branch fix/n${i}: green, ${i % 7} files touched` }, onApi(B, t0 - i * 1000, { via: 'hook', session: `s-n${i}`, slot: `api-n${i % 5}` }));
};

await section('recall', () => {
  const B = briefRig('recall');
  seed(B);
  const t0 = Date.now() - 3 * DAYMS;
  noise(B, 40, t0);
  const why = K.record('decision', { text: 'Re-read all 80 renewals one by one: the billing report needs per-account values, so the batch is not cancelled', source: 'stated' }, onApi(B, t0, OWNER_SRC));
  K.record('decision', { text: 'The CSV export keeps its column order', source: 'stated' }, onApi(B, t0 + 1, LEAD_SRC));
  const ASK = 'Should we cancel the 80 renewals? It looks like a lot of work';

  const r = ups(B, ASK);
  const rc = recallOf(B, r);
  row('recall: the owner\'s words to a lead bring back the decision they match, with its date and id', 'yes yes yes',
    `${yes(rc.includes(why.id))} ${yes(rc.includes(new Date(t0).toISOString().slice(0, 10)))} ${yes(/per-account values/.test(rc))}`);
  row('...as that turn\'s context, in the one JSON object the hook prints', 'UserPromptSubmit yes',
    `${(() => { try { return JSON.parse(r.stdout).hookSpecificOutput.hookEventName; } catch { return r.stdout.slice(0, 60) || 'nothing'; } })()} ${yes(r.stdout.trim().startsWith('{') && r.stdout.trim().endsWith('}'))}`);
  row('...said to be recorded events, not the owner speaking now', 'yes', yes(/not the owner speaking now/.test(rc)));
  row('...and says who said it, of what kind, where', 'yes', yes(new RegExp(`${why.id} \\[decision, owner, acme-api\\]`).test(rc)));
  row('...and leaves out what shares none of the words', 'no', yes(/column order/.test(rc)));
  row('...nor brings back the message itself, which the hook has just written down', 'no', yes(rc.includes('lot of work')));
  // Every row of absence below carries, first, the presence it is the opposite of: on a tree that
  // recalls nothing at all, an absence alone would pass.
  const has = (prompt, more, extra) => yes(recallOf(B, ups(B, prompt, more, extra)).includes(why.id));
  row('the same words from the fleet bring nothing', 'yes no', `${has(ASK)} ${has(`[fleet] resume: ${ASK}`)}`);
  row('...nor from Claude Code itself', 'yes no', `${has(ASK)} ${has(`<task-notification> ${ASK}`)}`);
  row('the owner on Telegram is the owner', 'yes', yes(recallOf(B, ups(B, `[telegram] ${ASK}`)).includes(why.id)));

  // What a session cannot tell from the words alone: whether fleet-send put them there. The real
  // fleet-send, into a real pane, leaves the mark the hook reads; --owner marks them the owner's.
  const tm = (...a) => spawnSync('tmux', ['-u', '-L', 'cf-acme-api', ...a], { encoding: 'utf8', timeout: 10000, env: base() });
  tm('kill-server');
  // A composer drawn once: fleet-send confirms a submit by its words NOT being in that box, so
  // each send returns at once instead of waiting out its ~8s confirmation against a bare sleep.
  const composer = path.join(B.h, 'composer');
  fs.writeFileSync(composer, '#!/bin/sh\nprintf "────────────\\n❯ \\n────────────\\n"\nexec sleep 120\n', { mode: 0o755 });
  tm('new-session', '-d', '-s', 'master', '-c', B.repo, composer);
  const send = (...a) => run(path.join(ROOT, 'bin', 'fleet-send'), ['-s', 'cf-acme-api', ...a], { home: B.h, env: { CLAUDE_FLEET_DIR: B.fl, CLAUDE_FLEET_SUBMIT_DELAY: '0.1' } });
  const marks = () => { try { return fs.readdirSync(path.join(B.fl, 'cf-acme-api.master.from')); } catch { return []; } };
  const FLEET_ASK = 'Cancel the 80 renewals if nobody needs them';
  const s1 = send('master', FLEET_ASK);
  row('fleet-send leaves a mark of what it delivered, named by digest and kind', `0 yes`,
    `${s1.status} ${yes(marks().some(n => /^\d+\.[0-9a-f]{12}\.brief$/.test(n)))}`);
  const viaFleet = recallOf(B, ups(B, FLEET_ASK));
  row('...and the mark is taken by the turn it marked', '0', marks().length);
  row('...and the same words, arriving as that delivery, bring nothing; typed, they bring the match', 'no yes',
    `${yes(viaFleet !== '')} ${has(FLEET_ASK)}`);
  const OWNER_ASK = 'Do the 80 renewals still matter?';
  const s2 = send('--owner', 'master', OWNER_ASK);
  row('a delivery marked the owner\'s (the phone, Telegram, --owner) is the owner\'s', '0 yes',
    `${s2.status} ${yes(recallOf(B, ups(B, OWNER_ASK)).includes(why.id))}`);
  const s3 = send('master', 'Cancel the 80 renewals now');
  row('a delivery whose words changed on the way in is not called the owner\'s', '0 no',
    `${s3.status} ${yes(recallOf(B, ups(B, 'Cancel the 80 renewals now, please')) !== '')}`);
  tm('kill-server');
  // That mark is fresh for half a minute and would make every row below pass for its reason.
  fs.rmSync(path.join(B.fl, 'cf-acme-api.master.from'), { recursive: true, force: true });
  row('...and with no mark left, the owner\'s words bring the match again', 'yes', yes(recallOf(B, ups(B, ASK)).includes(why.id)));

  // A BUSY CODEX TURN IS JOINED UNDER THE FLEET'S OWN LABEL. fleet-send pastes its queued-work line
  // in front of the sender's words (bin/fleet-send _lbl, read from there so a reworded label is
  // the one tested), and marks the whole of it. So the MARK says whose words these are, before a
  // `[fleet]` at the start does: the owner's, here. And the label's words are not the owner's
  // question: a decision that shares only them (closing report, replacement, task) is not
  // recalled, while one that shares the owner's own words is.
  const LBL = (/^\s*_lbl="([^"]+)"/m.exec(fs.readFileSync(path.join(ROOT, 'bin', 'fleet-send'), 'utf8')) || [])[1] || '';
  const lbl = K.record('decision', { text: 'The closing report of each replacement task stays in the audit binder', source: 'stated' }, onApi(B, t0 + 3, OWNER_SRC));
  const fromD = path.join(B.fl, 'cf-acme-api.master.from');
  const joined = (words) => {
    const p = `${LBL}\n\n${words}`;
    fs.mkdirSync(fromD, { recursive: true });
    fs.writeFileSync(path.join(fromD, `${Date.now()}.${KR.digest12(p)}.owner`), '');
    const r = recallOf(B, ups(B, p, { CLAUDE_FLEET_EVENT_AGENT: 'codex' }));
    return { r, left: (() => { try { return fs.readdirSync(fromD).length; } catch { return 0; } })() };
  };
  const j1 = joined(ASK);
  row('the owner\'s words joined to a busy codex turn, under the fleet\'s label, are still the owner\'s', 'yes yes 0',
    `${yes(LBL.startsWith('[fleet] '))} ${yes(j1.r.includes(why.id))} ${j1.left}`);
  const j2 = joined('Is the 2024 tax filing done yet?');
  row('...and the label\'s own words are not searched', 'no 0', `${yes(j2.r.includes(lbl.id))} ${j2.left}`);
  fs.rmSync(fromD, { recursive: true, force: true });

  // Leads only: master, and a session that has children of its own. Never a worker.
  //   A decision of its own, with words nothing above has used: a dozen messages about the
  // renewals have made those words common in a log this small, and a row that passed because of
  // that would pass with the lead check gone (watched: it did).
  const arch = K.record('decision', { text: 'The invoice archive holds seven years of PDFs, for the tax audit', source: 'stated' }, onApi(B, t0 + 2, OWNER_SRC));
  const SUB = 'How long does the invoice archive hold PDFs?';
  const archHas = (slot, sid) => yes(recallOf(B, ups(B, SUB, { CLAUDE_FLEET_SLOT: slot }, { cwd: B.wt, session_id: sid })).includes(arch.id));
  row('the owner\'s words to a worker bring nothing, the same words to the lead the match', 'no yes',
    `${archHas('api-fix', 's-w')} ${yes(recallOf(B, ups(B, SUB)).includes(arch.id))}`);
  const before = archHas('api-lead', 's-sl');
  fs.writeFileSync(path.join(B.fl, 'cf-acme-api.api-sub.parent'), 'api-lead\n');
  row('...and to a sub-lead, a session with children of its own, bring the match', 'no yes', `${before} ${archHas('api-lead', 's-sl')}`);

  const any = (prompt, more) => yes(recallOf(B, ups(B, prompt, more)) !== '');
  row('words that match nothing bring nothing, beside words that match', 'yes no', `${has(ASK)} ${any('Rename the logo colour to teal')}`);
  row('...nor words the whole log is full of', 'yes no', `${has(ASK)} ${any('Run the suite on the branch again')}`);
  row('...nor anything at all with the recall switched off', 'yes no', `${has(ASK)} ${any(ASK, { CLAUDE_FLEET_RECALL: 'off' })}`);
  row('...or with the memory off', 'yes no', `${has(ASK)} ${any(ASK, { CLAUDE_FLEET_KNOW: 'off' })}`);
  // A budget the read cannot meet costs the lead the recall, never the turn.
  const slow = ups(B, ASK, { CLAUDE_FLEET_RECALL_BUDGET_MS: '0' });
  row('...and a recall over its budget adds nothing and fails nothing', 'yes 0 no', `${has(ASK)} ${slow.status} ${yes(recallOf(B, slow) !== '')}`);
});

await section('recall has a cap', () => {
  const B = briefRig('recall-cap');
  seed(B);
  const t0 = Date.now() - 2 * DAYMS;
  noise(B, 1200, t0);
  // Two sets of forty, so each bound is the one that binds: short lines, where four rows fit with
  // room to spare and only the row limit stops a fifth; long ones, where the characters run out.
  // Spread over five projects, since one project gives two rows at most.
  const P5 = ['acme-api', 'acme-web', 'toolbox', 'billing-svc', 'scratch'];
  const onAny = (i, t) => ({ fleetDir: B.fl, project: P5[i % 5], sock: `cf-${P5[i % 5]}`, t, rec: t, src: OWNER_SRC });
  for (let i = 0; i < 40; i++) K.record('decision', { text: `The nightly invoice replay ${i} stays on`, source: 'stated' }, onAny(i, t0 + i));
  const long = 'and the rest of this decision goes on at length about why, '.repeat(6);
  for (let i = 0; i < 40; i++) K.record('decision', { text: `The ledger rebuild ${i} keeps every row: ${long}`, source: 'stated' }, onAny(i, t0 + 100 + i));
  const short = recallOf(B, ups(B, 'Is the invoice replay finished?'));
  row('recall: forty short matches give four rows, the row limit', '4 yes', `${recallRows(short)} ${yes(short.length > 0 && short.length <= 1200)}`);
  const lng = recallOf(B, ups(B, 'Is the ledger rebuild finished?'));
  row('...and forty long ones stay under 1,200 characters', 'yes yes', `${yes(recallRows(lng) >= 1)} ${yes(lng.length > 0 && lng.length <= 1200)}`);
  row('...each row one line, clipped', 'yes', yes(lng.length > 0 && lng.split('\n').every(l => l.length <= 260)));
  // The cap is on characters as well as rows: with no limit on rows it still holds, and it is what
  // stops them.
  const code = `const R = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know-recall.mjs'))}); const o = R.recall({ prompt: 'Is the ledger rebuild finished?', fleetDir: ${JSON.stringify(B.fl)}, sock: 'cf-acme-api', rows: 99 }); process.stdout.write(JSON.stringify({ n: o.ids.length, chars: o.text.length, cap: R.RECALL_CAP }));`;
  const lib = (() => { try { return JSON.parse(run('node', ['--input-type=module', '-e', code], { home: B.h }).stdout); } catch { return { n: 0, chars: 0, cap: 0 }; } })();
  row('...and with no limit on rows, still under the cap in characters', 'yes yes', `${yes(lib.n >= 1 && lib.n < 40)} ${yes(lib.chars <= lib.cap && lib.cap === 1200)}`);
});

// ══ recall: what no longer holds, and words that match only where they start ═════
await section('recall: noise', () => {
  const B = briefRig('recall-noise');
  seed(B);
  const t0 = Date.now() - 3 * DAYMS;
  noise(B, 40, t0);
  const ids = (prompt) => recallOf(B, ups(B, prompt));
  // A decision a later one supersedes is not recalled; the one that replaced it is.
  const d1 = K.record('decision', { text: 'Hibernation parks idle sessions after ten minutes', source: 'stated' }, onApi(B, t0, OWNER_SRC));
  const Q1 = 'Do hibernation parks still wait for idle sessions?';
  row('recall: a decision with nothing after it is recalled', 'yes', yes(ids(Q1).includes(d1.id)));
  const d2 = K.record('decision', { text: 'Hibernation parks idle sessions after an hour', source: 'stated', supersedes: d1.id }, onApi(B, t0 + 10, OWNER_SRC));
  const r1 = ids(Q1);
  row('...once a later decision supersedes it, only the later one comes back', 'no yes', `${yes(r1.includes(d1.id))} ${yes(r1.includes(d2.id))}`);
  // A rule superseded, or closed, stops applying.
  const ru1 = K.record('rule', { text: 'Workers never push the staging branch directly', scope: 'profile' }, onApi(B, t0 + 20, OWNER_SRC));
  const Q2 = 'Can workers push the staging branch directly?';
  row('a rule in force is recalled', 'yes', yes(ids(Q2).includes(ru1.id)));
  const ru2 = K.record('rule', { text: 'Workers push the staging branch only through a pull request', scope: 'profile', supersedes: ru1.id }, onApi(B, t0 + 30, OWNER_SRC));
  const r2 = ids(Q2);
  row('...a rule superseded is not, and the one that replaced it is', 'no yes', `${yes(r2.includes(ru1.id))} ${yes(r2.includes(ru2.id))}`);
  const ru3 = K.record('rule', { text: 'Every deploy log is kept for a fortnight', scope: 'profile' }, onApi(B, t0 + 40, OWNER_SRC));
  const Q3 = 'How long is the deploy log kept?';
  const on3 = yes(ids(Q3).includes(ru3.id));
  K.record('rule.close', { target: ru3.id, reason: 'no longer needed' }, onApi(B, t0 + 50, OWNER_SRC));
  row('...and a rule that was closed is not', 'yes no', `${on3} ${yes(ids(Q3).includes(ru3.id))}`);
  // A fact whose key has a newer value, or was turned off.
  const f1 = K.record('fact', { key: 'release.freeze', value: 'Friday afternoon freeze window' }, onApi(B, t0 + 60, LEAD_SRC));
  const Q4 = 'Is the release freeze window still Friday afternoon?';
  const on4 = yes(ids(Q4).includes(f1.id));
  const f2 = K.record('fact', { key: 'release.freeze', value: 'Monday morning freeze window' }, onApi(B, t0 + 70, LEAD_SRC));
  const r4 = ids('Is the release freeze window Monday morning or Friday afternoon?');
  row('a fact is recalled, and once its key has a newer value only the newer is', 'yes no yes', `${on4} ${yes(r4.includes(f1.id))} ${yes(r4.includes(f2.id))}`);
  const f3 = K.record('fact', { key: 'canary.rollout', value: 'Canary rollout runs on the staging cluster' }, onApi(B, t0 + 80, LEAD_SRC));
  const Q5 = 'Does the canary rollout still run on the staging cluster?';
  const on5 = yes(ids(Q5).includes(f3.id));
  K.record('fact', { key: 'canary.rollout', off: true }, onApi(B, t0 + 90, LEAD_SRC));
  row('...and a fact whose key was turned off is not', 'yes no', `${on5} ${yes(ids(Q5).includes(f3.id))}`);

  // Words match where a word STARTS, and short ones only whole.
  row('"bro" is not in "browser" or "broken", "open" not in "opencode", "merg" is in "merged"', 'no no no no yes yes',
    [[{ t: 'bro' }, 'the browser is broken'], [{ t: 'bro' }, 'a broken pipe'], [{ t: 'open' }, 'the opencode adapter'], [{ t: 'open' }, 'reopen it'], [{ t: 'merg', pre: true }, 'it merged'], [{ t: 'open' }, 'it opened twice']]
      .map(([t, hay]) => yes(KR.occurs(hay, t))).join(' '));
  row('...a three-letter word only whole, and a number only whole', 'yes no no yes', `${yes(KR.occurs('the api is up', { t: 'api' }))} ${yes(KR.occurs('the apis are up', { t: 'api' }))} ${yes(KR.occurs('in 1980', { t: '80', num: true }))} ${yes(KR.occurs('the 80 renewals', { t: '80', num: true }))}`);
  row('...and the owner\'s slang is not a word to search', '', KR.terms('hey bro pls pues ya q').map(x => x.t).join(' '));
  // THE OWNER'S OWN MESSAGE, against rows that share only its slang and its stems: none come back.
  const unrelated = [
    K.record('decision', { text: 'The browser extension is broken on the old build, so memory use stays flat', source: 'stated' }, onApi(B, t0 + 100, OWNER_SRC)),
    K.record('decision', { text: 'The opencode adapter reads one memory file per session', source: 'stated' }, onApi(B, t0 + 101, OWNER_SRC)),
    K.record('decision', { text: 'A broken build of opencode left the memory limit unset', source: 'stated' }, onApi(B, t0 + 102, OWNER_SRC)),
  ];
  const real = K.record('decision', { text: 'The memory fixes merged last week stay in the release', source: 'stated' }, onApi(B, t0 + 103, OWNER_SRC));
  const probe = ids('hey bro what is open is the fixes already merged? what about the memory one');
  row('the owner\'s message brings none of the rows that share only "bro" and "open"', 'no no no yes',
    `${yes(probe.includes(unrelated[0].id))} ${yes(probe.includes(unrelated[1].id))} ${yes(probe.includes(unrelated[2].id))} ${yes(probe.includes(real.id))}`);
});

await section('recall and privacy', () => {
  const B = briefRig('recall-priv');
  fs.writeFileSync(path.join(B.fl, 'cf-acme-api.know'), 'private\n');
  seed(B);
  const t0 = Date.now() - DAYMS;
  noise(B, 30, t0);
  const priv = K.record('decision', { text: 'The 80 renewals are re-read for the billing report', source: 'stated' }, onApi(B, t0, OWNER_SRC));
  const shared = K.record('decision', { text: 'acme-web shows the 80 renewals on the billing page', source: 'stated' }, { fleetDir: B.fl, project: 'acme-web', sock: 'cf-acme-web', t: t0 + 1, rec: t0 + 1, src: OWNER_SRC });
  const ASK = 'What happens to the 80 renewals and the billing report?';
  const cl = recallOf(B, ups(B, ASK));
  row('recall: a private project\'s plain memory reaches a Claude lead, unmarked and with no note', 'yes no no',
    `${yes(cl.includes(priv.id))} ${yes(new RegExp(`${priv.id} .*\\[private\\]$`, 'm').test(cl))} ${yes(cl.includes(K.PRIV_NOTE))}`);
  const cx = ups(B, ASK, { CLAUDE_FLEET_EVENT_AGENT: 'codex' });
  const cxr = recallOf(B, cx);
  row('...and never a codex lead\'s context, which still gets what is not private', 'yes no no',
    `${yes(cxr.includes(shared.id))} ${yes(cx.stdout.includes(priv.id))} ${yes(/re-read for the billing report/.test(cx.stdout))}`);
  fs.writeFileSync(path.join(B.fl, 'cf-acme-api.know'), 'exclude\n');
  const ex = recallOf(B, ups(B, ASK));
  row('an excluded project\'s memory reaches no lead at all', 'yes no', `${yes(ex.includes(shared.id))} ${yes(ex.includes(priv.id))}`);
});

// ══ recall: the owner's own words back, and another project's newer outcome ══════
// THE FAILURE. The owner wrote to a lead quoting three of its own lines from the day before. Those
// lines matched every quoted word, took the own-project boost and set the floor, and filled the
// rows; the outcome another project had recorded was not shown. Each fix has its own row here, and
// each row carries the presence its absence is the opposite of.
const recallLib = (B, prompt, { session = 's-lead', agent = 'claude', now } = {}) => {
  const code = `const R = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know-recall.mjs'))}); const o = R.recall({ prompt: ${JSON.stringify(prompt)}, fleetDir: ${JSON.stringify(B.fl)}, sock: 'cf-acme-api', session: ${JSON.stringify(session)}, agent: ${JSON.stringify(agent)}${now ? `, now: ${now}` : ''} }); process.stdout.write(JSON.stringify(o));`;
  try { return JSON.parse(run('node', ['--input-type=module', '-e', code], { home: B.h }).stdout); } catch { return { text: '', ids: [], why: 'failed' }; }
};
const onP = (B, project, t, src) => ({ fleetDir: B.fl, project, sock: `cf-${project}`, t, rec: t, src });
const rowsIn = (t) => (t.match(/^- \d{4}-\d{2}-\d{2} k[0-9a-f]{16} \[[^\]]*\]/gm) || []);

await section('recall: the owner quoting a lead', () => {
  const B = briefRig('recall-quote');
  seed(B); seed(B, 'toolbox', 'cf-toolbox');
  const now = Date.now(), t0 = now - 3 * DAYMS;
  noise(B, 40, t0);
  // The lead's status, said in three sentences and repeated over a day of turns, as a lead does.
  const SAID = 'The invoice webhook retries are still pending on the billing gateway. I left the backoff at thirty seconds until the gateway team answers. Nothing else blocks the release train.';
  const echoes = ['s-lead', 's-lead', 's-lead-2', 's-lead-3'].map((session, i) =>
    K.record('turn.end', { status: 'done', said: `${i ? `Turn ${i}: ` : ''}${SAID}${i === 3 ? ' I will check again tomorrow.' : ''}` }, onApi(B, now - DAYMS + i * 60e3, { via: 'hook', session, slot: 'master' })));
  // Two days earlier, another project recorded the outcome: once as a turn's last words, and once
  // where "done" is usually written down, a ledger close with its proof.
  const outTurn = K.record('turn.end', { status: 'done', said: 'Shipped the billing gateway change: invoice webhook retries are on, with a five second backoff.' }, onP(B, 'toolbox', now - 2 * DAYMS, { via: 'hook', session: 's-tb', slot: 'master' }));
  K.record('request.open', { req: 's-tb2/1', text: 'Turn on invoice webhook retries in the billing gateway', source: 'user' }, onP(B, 'toolbox', now - 2 * DAYMS - 3600e3, { via: 'mod', session: 's-tb2', slot: 'master' }));
  const outClose = K.record('request.state', { req: 's-tb2/1', state: 'done', text: 'Turn on invoice webhook retries in the billing gateway', proof: 'gateway retries enabled in PR #4812' }, onP(B, 'toolbox', now - 2 * DAYMS + 60e3, { via: 'mod', session: 's-tb2', slot: 'master' }));
  const QUOTE = `You said yesterday: "${SAID}" Is that still where it stands?`;
  const rc = recallOf(B, ups(B, QUOTE));
  row('recall: the owner quoting a lead\'s own lines gets the newer outcome another project recorded', 'yes yes',
    `${yes(rc.includes(outTurn.id))} ${yes(rc.includes(outClose.id))}`);
  row('...and not one of the lines the owner quoted', 'no no', `${yes(echoes.some(e => rc.includes(e.id)))} ${yes(/still pending on the billing gateway/.test(rc))}`);
  // Asked about without being quoted, the same lines are what the lead is reminded of: the skip is
  // for a quote, not for the lead's own turns.
  const plain = recallOf(B, ups(B, 'Where do the invoice webhook retries stand on the gateway?'));
  row('...while the same lines, asked about in other words, are recalled', 'yes', yes(echoes.some(e => plain.includes(e.id))));
  // THE FLOOR COMES AFTER THE SKIP. A long line pasted back matches every word of the prompt, and
  // the outcome under it a handful, well under a third of the paste's score. Set by the best match,
  // the floor stood where the skipped paste put it and held the outcome down with it.
  const LONG = 'The pallet scanner firmware upgrade stalled because the vendor portal rejected our signing certificate, so courier labels, customs manifests and freight bills are queued at the depot router until procurement renews the certificate.';
  const pasted = K.record('turn.end', { status: 'done', said: LONG }, onApi(B, now - DAYMS, { via: 'hook', session: 's-lead-4', slot: 'master' }));
  const after = K.record('turn.end', { status: 'done', said: 'Procurement renewed the signing certificate; the vendor portal takes it again.' }, onP(B, 'toolbox', now - 2 * DAYMS, { via: 'hook', session: 's-tb-4', slot: 'master' }));
  const fl = recallOf(B, ups(B, `"${LONG}" Where is this now?`));
  row('the floor is set by the first row shown: a pasted line that matched every word does not hold down the outcome under it', 'yes no',
    `${yes(fl.includes(after.id))} ${yes(fl.includes(pasted.id))}`);
  // What counts as a quote, each way: a long run of the prompt's words, or a near copy (one word
  // dropped, no long run left) whose five-word shingles are mostly in it; and not a line that shares
  // ordinary phrasing, or one too short to be told from a question about it.
  const qt = KR.quoter('You wrote: "The backoff stays at thirty seconds until the gateway team answers". Is that still true?');
  row('a quote is a run of eight of the prompt\'s words, or a near copy; a shared phrase, or a short line asked back, is not', 'yes yes no no',
    [qt('Earlier: the backoff stays at thirty seconds until the gateway team answers, as before.'), qt('The backoff stays at thirty seconds until gateway team answers'),
      qt('The backoff stays at thirty seconds on the export retries, not on the webhook.'), qt('Until the gateway team answers')].map(yes).join(' '));
  // THE CASE THE RECALL EXISTS FOR, with the reason in the lead's own earlier message and not in a
  // decision: the owner told it once, weeks ago, and it was compacted away.
  const told = K.record('prompt', { text: 'Run the 80 items one by one, because the auditors need a per-account total for each of them' }, onApi(B, now - 20 * DAYMS, { via: 'hook', session: 's-lead-old', slot: 'master' }));
  const why80 = recallOf(B, ups(B, 'Should we cancel the 80 items? It looks like a lot of work'));
  row('the reason a lead was told in its own message weeks ago still comes back', 'yes yes', `${yes(why80.includes(told.id))} ${yes(/auditors need a per-account total/.test(why80))}`);
  // ABSTENTION: a question the memory holds nothing about gets nothing, beside one it does.
  row('a question about something the memory does not hold brings no rows', 'yes no no',
    `${yes(why80 !== '')} ${yes(recallOf(B, ups(B, 'Which volcano erupted during the knitting fair?')) !== '')} ${yes(recallOf(B, ups(B, 'Did the lighthouse keeper repaint the ferry dock?')) !== '')}`);
});

await section('recall: closes, own project, one voice each, newer first', () => {
  const B = briefRig('recall-rank');
  seed(B);
  const now = Date.now(), t0 = now - 3 * DAYMS;
  noise(B, 40, t0);
  // A LEDGER CLOSE WITH ITS PROOF is searched, and stands for the ask it answered. One without a
  // proof (waiting) is not an outcome, and its ask still shows.
  K.record('request.open', { req: 's-w1/1', text: 'Rotate the signing keys for the partner portal', source: 'user' }, onP(B, 'acme-web', now - 5 * DAYMS, { via: 'mod', session: 's-w1', slot: 'master' }));
  const open1 = lines(B.log).filter(e => e.kind === 'request.open').pop();
  const close1 = K.record('request.state', { req: 's-w1/1', state: 'done', text: 'Rotate the signing keys for the partner portal', proof: 'rotated in PR #5120, old keys revoked' }, onP(B, 'acme-web', now - 4 * DAYMS, { via: 'fleet-ledger', session: 's-w9', slot: 'web-keys' }));
  const open2 = K.record('request.open', { req: 's-w2/1', text: 'Rotate the signing keys for the vendor portal', source: 'user' }, onP(B, 'billing-svc', now - 5 * DAYMS, { via: 'mod', session: 's-b1', slot: 'master' }));
  const wait2 = K.record('request.state', { req: 's-w2/1', state: 'waiting', for: 'you', text: 'Rotate the signing keys for the vendor portal' }, onP(B, 'billing-svc', now - 4 * DAYMS, { via: 'mod', session: 's-b1', slot: 'master' }));
  const kr = recallLib(B, 'Did we rotate the portal signing keys?');
  row('recall: a ledger close with its proof is recalled, in place of the ask it closed', 'yes yes no',
    `${yes(kr.ids.includes(close1.id))} ${yes(/done: Rotate the signing keys for the partner portal — proof: rotated in PR #5120/.test(kr.text))} ${yes(kr.ids.includes(open1 && open1.id))}`);
  row('...a state with no proof is not, and the ask it left open still is', 'no yes', `${yes(kr.ids.includes(wait2.id))} ${yes(kr.ids.includes(open2.id))}`);
  // The owner asking again in the first message's words: the ask is quoted, the proof is not.
  const again = recallLib(B, 'Rotate the signing keys for the partner portal — did that ever happen?');
  row('...and a close is judged by its proof, so the owner repeating the ask still gets it', 'yes', yes(again.ids.includes(close1.id)));

  // THE OWN PROJECT counts for more in what it decided, not in what it said. Same words, the other
  // project's a second newer: a decision of the lead's own ranks first all the same; a turn of its
  // own does not.
  const at = now - 2 * DAYMS;
  // (Not the same text: one thing said twice is one row, wherever it was said.)
  const ownD = K.record('decision', { text: 'The quarterly tariff table stays frozen until the audit closes', source: 'stated' }, onApi(B, at, LEAD_SRC));
  const othD = K.record('decision', { text: 'The quarterly tariff table stays frozen until the audit is closed', source: 'stated' }, onP(B, 'acme-web', at + 1000, LEAD_SRC));
  const ownT = K.record('turn.end', { status: 'done', said: 'The courier manifest export now pads every parcel weight to grams' }, onApi(B, at, { via: 'hook', session: 's-o1', slot: 'master' }));
  const othT = K.record('turn.end', { status: 'done', said: 'The courier manifest export pads every parcel weight to whole grams now' }, onP(B, 'acme-web', at + 1000, { via: 'hook', session: 's-o2', slot: 'master' }));
  const order = (o, a, b) => { const i = o.ids.indexOf(a.id), j = o.ids.indexOf(b.id); return i < 0 || j < 0 ? 'missing' : i < j ? 'first' : 'second'; };
  row('the lead\'s own decision outranks another project\'s; its own turn does not', 'first second',
    `${order(recallLib(B, 'Is the quarterly tariff table still frozen?'), ownD, othD)} ${order(recallLib(B, 'Does the courier manifest export pad parcel weight?'), ownT, othT)}`);

  // ONE VOICE EACH: one row per session, two per project. A session that decided it five times (in
  // a project that could give two), and a project that decided it four times over four sessions,
  // leave room for the one other project that mentions it, a word short of the rest.
  const chatty = [0, 1, 2, 3, 4].map(i => K.record('decision', { text: `Pass ${i}: the ledger reconciliation cutoff moves to the twentieth`, source: 'stated' }, onP(B, 'toolbox', now - DAYMS + i * 1000, { via: 'fleet-know', session: 's-chatty', slot: 'master' })));
  const decided = [0, 1, 2, 3].map(i => K.record('decision', { text: `Ledger reconciliation cutoff, part ${i}: it moves to the twentieth`, source: 'stated' }, onP(B, 'acme-web', now - DAYMS + i * 1000, OWNER_SRC)));
  const lone = K.record('decision', { text: 'The ledger reconciliation cutoff is announced in the billing newsletter', source: 'stated' }, onP(B, 'billing-svc', now - 3 * DAYMS, OWNER_SRC));
  const dv = recallLib(B, 'When does the ledger reconciliation cutoff move?');
  const count = (evs) => evs.filter(e => dv.ids.includes(e.id)).length;
  row('one row per session, two per project, and the other project that mentions it shows', '1 2 yes',
    `${count(chatty)} ${count(decided)} ${yes(dv.ids.includes(lone.id))}`);

  // NEWER FIRST between lines about the same thing: an older mention that shares one more of the
  // words still ranks below an outcome recorded since. A decision does not age.
  const oldT = K.record('turn.end', { status: 'done', said: 'The barcode scanner firmware rollout is pending at the warehouse' }, onApi(B, now - 40 * DAYMS, { via: 'hook', session: 's-r1', slot: 'master' }));
  const newT = K.record('turn.end', { status: 'done', said: 'The barcode scanner firmware rollout finished at the warehouse' }, onP(B, 'toolbox', now - 2 * DAYMS, { via: 'hook', session: 's-r2', slot: 'master' }));
  const oldD = K.record('decision', { text: 'The pallet label printer keeps the thermal ribbon stock from the depot', source: 'stated' }, onP(B, 'acme-web', now - 60 * DAYMS, OWNER_SRC));
  const newD = K.record('decision', { text: 'The pallet label printer keeps its ribbon', source: 'stated' }, onP(B, 'billing-svc', now - 2 * DAYMS, OWNER_SRC));
  row('newer first: a recent outcome above an older mention with more of the words; an older decision keeps its place', 'first first',
    `${order(recallLib(B, 'Is the barcode scanner firmware rollout at the warehouse still pending?'), newT, oldT)} ${order(recallLib(B, 'Does the pallet label printer keep the thermal ribbon stock?'), oldD, newD)}`);
});

// ══ recall: unchanged where none of that applies ═════════════════════════════════
// The prompts of the recall rows above, against the same memory written at fixed times, so every id
// and date is the same on every run: no quote, no project twice, no session twice, nothing that
// ages. Their output is held to the byte, as the recall printed it before quotes, own-project
// chatter, diversity and age were weighed. A change that moves one of these is a change to recall
// itself, and the digest to pin is the one this row prints.
await section('recall: unchanged where nothing applies', () => {
  const TG = Date.UTC(2026, 9, 1, 12), NOW = TG + 3 * DAYMS;
  // The same log twice: billing-svc private from the start, then include from the start. A marker
  // removed afterwards would prove nothing, because what was written under it stays private.
  const build = (X, billingPrivate) => {
    if (billingPrivate) fs.writeFileSync(path.join(X.fl, 'cf-billing-svc.know'), 'private\n');
    const on = (t, src = OWNER_SRC, project = 'acme-api') => ({ fleetDir: X.fl, project, sock: `cf-${project}`, t, rec: t, src });
    K.record('session.start', { branch: 'main' }, on(TG - 100e3, { via: 'hook', session: 's-acme-api', slot: 'master' }));
    for (let i = 0; i < 40; i++) K.record('turn.end', { status: 'done', said: `Ran the suite on branch fix/n${i}: green, ${i % 7} files touched` }, on(TG - i * 1000, { via: 'hook', session: `s-n${i}`, slot: `api-n${i % 5}` }));
    const d = (text, t, src = OWNER_SRC, extra = {}, project) => K.record('decision', { text, source: 'stated', ...extra }, on(t, src, project));
    d('Re-read all 80 renewals one by one: the billing report needs per-account values, so the batch is not cancelled', TG);
    d('The CSV export keeps its column order', TG + 1, LEAD_SRC);
    d('The invoice archive holds seven years of PDFs, for the tax audit', TG + 2);
    d('The closing report of each replacement task stays in the audit binder', TG + 3);
    const d1 = d('Hibernation parks idle sessions after ten minutes', TG + 10);
    d('Hibernation parks idle sessions after an hour', TG + 20, OWNER_SRC, { supersedes: d1.id });
    const ru1 = K.record('rule', { text: 'Workers never push the staging branch directly', scope: 'profile' }, on(TG + 30));
    K.record('rule', { text: 'Workers push the staging branch only through a pull request', scope: 'profile', supersedes: ru1.id }, on(TG + 40));
    const ru3 = K.record('rule', { text: 'Every deploy log is kept for a fortnight', scope: 'profile' }, on(TG + 50));
    K.record('rule.close', { target: ru3.id, reason: 'no longer needed' }, on(TG + 60));
    K.record('fact', { key: 'release.freeze', value: 'Friday afternoon freeze window' }, on(TG + 70, LEAD_SRC));
    K.record('fact', { key: 'release.freeze', value: 'Monday morning freeze window' }, on(TG + 80, LEAD_SRC));
    K.record('fact', { key: 'canary.rollout', value: 'Canary rollout runs on the staging cluster' }, on(TG + 90, LEAD_SRC));
    K.record('fact', { key: 'canary.rollout', off: true }, on(TG + 100, LEAD_SRC));
    d('The browser extension is broken on the old build, so memory use stays flat', TG + 110);
    d('The opencode adapter reads one memory file per session', TG + 111);
    d('A broken build of opencode left the memory limit unset', TG + 112);
    d('The memory fixes merged last week stay in the release', TG + 113);
    d('The 80 renewals are re-read for the billing report', TG + 120, OWNER_SRC, {}, 'billing-svc');
    d('acme-web shows the 80 renewals on the billing page', TG + 121, OWNER_SRC, {}, 'acme-web');
  };
  const PROMPTS = [
    ['Should we cancel the 80 renewals? It looks like a lot of work'],
    ['[telegram] Should we cancel the 80 renewals? It looks like a lot of work'],
    ['How long does the invoice archive hold PDFs?'],
    ['Do hibernation parks still wait for idle sessions?'],
    ['Can workers push the staging branch directly?'],
    ['How long is the deploy log kept?'],
    ['Is the release freeze window Monday morning or Friday afternoon?'],
    ['Does the canary rollout still run on the staging cluster?'],
    ['hey bro what is open is the fixes already merged? what about the memory one'],
    ['What happens to the 80 renewals and the billing report?'],
    ['What happens to the 80 renewals and the billing report?', 'codex'],
    ['Is the 2024 tax filing done yet?'],
    ['Rename the logo colour to teal'],
    ['Run the suite on the branch again'],
  ];
  const recallAll = (X) => {
    const code = `import crypto from 'node:crypto'; const R = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know-recall.mjs'))});
    const out = ${JSON.stringify(PROMPTS)}.map(([p, agent]) => { const o = R.recall({ prompt: p, fleetDir: ${JSON.stringify(X.fl)}, sock: 'cf-acme-api', session: 's-lead', agent: agent || 'claude', now: ${NOW} });
      return { d: crypto.createHash('sha256').update(o.text + '\\x1f' + o.ids.join(',')).digest('hex').slice(0, 12), n: o.ids.length }; });
    process.stdout.write(JSON.stringify(out));`;
    try { return JSON.parse(run('node', ['--input-type=module', '-e', code], { home: X.h }).stdout); } catch { return []; }
  };
  const X = newHome('recall-same');
  build(X, true);
  const got = recallAll(X);
  // Pinned on this fixture, where billing-svc is private. Against what 240fc713 printed on it, three
  // moved and by one thing only: billing-svc's plain line now reads unmarked, with no warning under
  // it, the line otherwise the same (the codex prompt is unchanged: a private project gives another
  // vendor nothing, then and now). The pass below builds the same log with billing-svc include from
  // the start, and is held to what 240fc713 printed on THAT log, all fourteen: where nothing is
  // private or sensitive, reading what a row says changed no byte.
  const PINNED = [
    'bd83c9c0e97d 3',
    'bd83c9c0e97d 3',
    '801c388fd0bc 1',
    'f5013ddc75df 1',
    'b9304f714297 1',
    'ffe679bb831c 0',
    '9bbbc8d49b79 1',
    'ffe679bb831c 0',
    'd94912b6879b 1',
    '1b10f75c1963 3',
    'bb4b6777ab70 2',
    '801c388fd0bc 1',
    'ffe679bb831c 0',
    'ffe679bb831c 0',
  ];
  row('recall: the fixed prompts recall something, and not everything', 'yes', yes(got.length === PROMPTS.length && got.filter(g => g.n).length >= 8 && got.some(g => !g.n)));
  PROMPTS.forEach(([p, agent], i) => row(`...unchanged to the byte: "${p.slice(0, 48)}"${agent ? ` (${agent})` : ''}`, PINNED[i] || 'unpinned', got[i] ? `${got[i].d} ${got[i].n}` : 'none'));
  const XI = newHome('recall-same-include');
  build(XI, false);
  const gotInc = recallAll(XI);
  const PINNED_INCLUDE = [
    '2778ba66cde8 3', '2778ba66cde8 3', '801c388fd0bc 1', 'f5013ddc75df 1', 'b9304f714297 1', 'ffe679bb831c 0', '9bbbc8d49b79 1',
    'ffe679bb831c 0', 'd94912b6879b 1', '1070ec315aa6 3', '1070ec315aa6 3', '801c388fd0bc 1', 'ffe679bb831c 0', 'ffe679bb831c 0',
  ];
  PROMPTS.forEach(([p, agent], i) => row(`...all include, as 240fc713 printed it: "${p.slice(0, 48)}"${agent ? ` (${agent})` : ''}`, PINNED_INCLUDE[i] || 'unpinned', gotInc[i] ? `${gotInc[i].d} ${gotInc[i].n}` : 'none'));
});

// ══ the classifier itself (lib/know-sensitive.mjs) ════════════════════════════════════════════
// Each category in both languages, beside the developer's words that look like them and are not;
// and the owner's own list, which is a file outside the repo: read when it is there, ignored when it
// does not parse, and picked up by the next read after an edit. Run in children with a scratch HOME,
// so this machine's own file is never what answers.
await section('what a row says', async () => {
  const X = newHome('classify');
  const own = path.join(X.h, 'own-words.json');
  const cls = (texts, file) => {
    const code = `const S = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know-sensitive.mjs'))}); process.stdout.write(JSON.stringify(${JSON.stringify(texts)}.map(t => typeof t === 'string' ? S.categoryOfText(t) : S.category(t)).map(c => c || 'plain').join(' ')));`;
    try { return JSON.parse(run('node', ['--input-type=module', '-e', code], { home: X.h, env: file ? { GHOSTFLEET_SENSITIVE_FILE: file } : {} }).stdout); } catch { return 'error'; }
  };
  row('each of the six, in English', 'immigration money health identity job keys', cls([
    'The visa interview is next week', 'My salary arrives on Friday', 'I have a doctor appointment at noon',
    'Scan the passport for the form', 'My boss moved the review to Monday', 'The password for the router changed']));
  row('...and in Spanish, accents or none', 'immigration money health identity job keys', cls([
    'La cita consular es el viernes', 'Mi sueldo de este mes', 'Mañana tengo cita médica',
    'Saqué la cédula nueva', 'Mi jefe pidió el informe', 'Cambié la contrasena del correo']));
  row('...a plural, a prefix, and the mark a redacted key leaves', 'immigration health keys', cls([
    'Two visas expired', 'The therapist called back', 'Rotate [redacted:github-token] tonight']));
  row('what a coding fleet says all day is plain, in both languages', 'plain plain plain plain plain plain plain plain plain plain plain plain', cls([
    'Count the tokens of each model call', 'The quarterly plan costs 40 dollars per seat', 'The hook fired twice',
    'Fix the tech debt in the parser', 'The HTTP client retries on a 503', 'Reproduce the symptom before you diagnose it',
    'La migración de la base de datos corre esta noche', 'La deuda técnica del parser sigue ahí',
    'Apliqué la migración en producción', 'Esta fase no tiene migración', 'La migración 20261115 agrega una columna',
    'Quedan 80 centavos de saldo en la API']));
  row('...while the same words about the owner are not: a crossing at a border, his own balance', 'immigration immigration money money', cls([
    'Mi mamá pasa migración en el aeropuerto', 'El agente de migración lo investiga', 'Mi saldo bajó este mes',
    'El saldo de mi cuenta no cuadra']));
  row('a branch is not read, only what somebody said', 'plain immigration', cls([
    { kind: 'spawn', f: { branch: 'fix/visa-form', task: 'Fix the form layout' } },
    { kind: 'spawn', f: { branch: 'fix/form', task: 'Fix the visa form layout' } }]));
  row('the owner\'s own words: a word the repo does not ship is plain until the local file lists it', 'plain job',
    `${cls(['Lunch with the zephyrine team'])} ${(fs.writeFileSync(own, JSON.stringify({ job: ['zephyrine'] })), cls(['Lunch with the zephyrine team'], own))}`);
  row('...a key it does not know is ignored', 'plain', (fs.writeFileSync(own, JSON.stringify({ nonsense: ['zephyrine'] })), cls(['Lunch with the zephyrine team'], own)));
  row('...a file that does not parse is no file, and the shipped words still apply', 'plain immigration',
    (fs.writeFileSync(own, '{ "job": ["zephyrine"'), cls(['Lunch with the zephyrine team', 'The visa interview is next week'], own)));
  fs.writeFileSync(own, JSON.stringify({ money: ['zephyrine'] }));
  const before = cls(['Lunch with the zephyrine team'], own);
  fs.writeFileSync(own, JSON.stringify({}));
  row('...and an edit applies to the next read', 'money plain', `${before} ${cls(['Lunch with the zephyrine team'], own)}`);
});

// ══ what a row says decides where it may go (lib/know-sensitive.mjs, lib/know.mjs reach) ══════════
// THE FAILURE. Privacy was a project's setting and nothing else. A private project's plain decision
// reached every other project wrapped in a warning, as if it were a secret, and an include
// project's line about a visa or a salary reached every project, every paired machine and the model
// behind the inferred pass, as if it were not. Now what a row SAYS is read as well, and the account
// it was said in is a boundary of its own. Each row stands beside its opposite: plain beside
// sensitive, the session that owns a row beside one that does not, English beside Spanish, a row
// before its correction and after it.
const recallAt = (B, prompt, sock, { agent = 'claude', fleetDir = B.fl, cap = 0 } = {}) => {
  const code = `const R = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know-recall.mjs'))}); const o = R.recall({ prompt: ${JSON.stringify(prompt)}, fleetDir: ${JSON.stringify(fleetDir)}, sock: ${JSON.stringify(sock)}, session: 's-lead', agent: ${JSON.stringify(agent)}${cap ? `, cap: ${cap}` : ''} }); process.stdout.write(JSON.stringify(o));`;
  try { return JSON.parse(run('node', ['--input-type=module', '-e', code], { home: B.h }).stdout).text || ''; } catch { return ''; }
};
const leadOf = (sock, more = {}) => ({ CLAUDE_FLEET_SOCK: sock, CLAUDE_FLEET_SLOT: 'master', ...more });
// The line that carries an id, and whether it carries the mark: recall puts it at the end, find before the id.
const markedLine = (t, id) => t.split('\n').some(l => l.includes(id) && l.includes('[private]'));
const heldLine = (t, n, p) => new RegExp(`^${n} private rows? in ${p} — ask its lead$`, 'm').test(t);
// fleet_know through the real server, one batch per call so a write is done before the read after it.
const mcpAsk = async (home, env, args) => {
  const ch = spawn('node', [path.join(ROOT, 'mcp', 'fleet-mcp.mjs')], { env: { ...base(), HOME: home, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  const got = new Map();
  let buf = '';
  ch.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const o = JSON.parse(l); if (o.id != null) got.set(o.id, o); } catch {} }
  });
  ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }) + '\n');
  args.forEach((a, i) => ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'fleet_know', arguments: a } }) + '\n'));
  const end = Date.now() + 25000;
  while (got.size < args.length + 1 && Date.now() < end) await new Promise(r => setTimeout(r, 50));
  ch.kill();
  return args.map((_, i) => { const r = (got.get(i + 1) || {}).result || {}; return { text: ((r.content || [])[0] || {}).text || '', err: !!r.isError }; });
};

await section('fact privacy', async () => {
  const B = briefRig('fact-priv');
  // toolbox and scratch beside acme-api on the work profile, both private; acme-web is sealed below.
  fs.appendFileSync(path.join(B.h, '.config', 'ghostfleet', 'projects'), `toolbox\t${B.h}/gf-demo/toolbox\twork\nscratch\t${B.h}/gf-demo/scratch\twork\n`);
  for (const p of ['toolbox', 'scratch']) fs.writeFileSync(path.join(B.fl, `cf-${p}.know`), 'private\n');
  seed(B); seed(B, 'toolbox', 'cf-toolbox'); seed(B, 'scratch', 'cf-scratch');
  const t0 = Date.now() - 2 * DAYMS;
  noise(B, 30, t0);
  const dec = (project, text, t, src = OWNER_SRC) => K.record('decision', { text, source: 'stated' }, onP(B, project, t, src));
  const plainEn = dec('toolbox', 'The CSV export quotes every field that holds a comma', t0 + 1);
  const sensEn = dec('toolbox', 'The CSV export of the salary statements goes to the accountant', t0 + 2);
  const plainEs = dec('toolbox', 'El informe de facturación usa punto y coma como separador', t0 + 3);
  const sensEs = dec('toolbox', 'El informe de facturación de mi sueldo va al contador', t0 + 4);
  const EN = 'How does the CSV export handle a comma?', ES = '¿Qué separador usa el informe de facturación?';

  // acme-api's lead, through the real hook
  const ae = recallOf(B, ups(B, EN)), as = recallOf(B, ups(B, ES));
  row('fact privacy: a private project\'s plain decision reaches another project\'s recall, unmarked, in English and in Spanish', 'yes no yes no',
    `${yes(ae.includes(plainEn.id))} ${yes(markedLine(ae, plainEn.id))} ${yes(as.includes(plainEs.id))} ${yes(markedLine(as, plainEs.id))}`);
  row('...with no warning beside it', 'no no', `${yes(ae.includes(K.PRIV_NOTE))} ${yes(as.includes(K.PRIV_NOTE))}`);
  row('...while the sensitive one beside it reaches no acme-api reader: no id, no word of it', 'no no no no',
    `${yes(ae.includes(sensEn.id))} ${yes(/salary/.test(ae))} ${yes(as.includes(sensEs.id))} ${yes(/sueldo/.test(as))}`);
  row('...only whose it is', 'yes yes', `${yes(heldLine(ae, 1, 'toolbox'))} ${yes(heldLine(as, 1, 'toolbox'))}`);
  const fa = kh(B, ['find', 'CSV', 'export'], leadOf('cf-acme-api')).stdout;
  row('...and find, from acme-api: the plain row unmarked, the sensitive one only counted', 'yes no no no yes',
    `${yes(fa.includes(plainEn.id))} ${yes(markedLine(fa, plainEn.id))} ${yes(fa.includes(sensEn.id))} ${yes(/salary/.test(fa))} ${yes(heldLine(fa, 1, 'toolbox'))}`);
  const tl = recallAt(B, EN, 'cf-toolbox'), tf = kh(B, ['find', 'CSV', 'export'], leadOf('cf-toolbox')).stdout;
  row('...toolbox\'s own lead reads the sensitive one, marked, with the warning, and the plain one unmarked', 'yes yes yes no',
    `${yes(tl.includes(sensEn.id))} ${yes(markedLine(tl, sensEn.id))} ${yes(tl.includes(K.PRIV_NOTE))} ${yes(markedLine(tl, plainEn.id))}`);
  row('...and so does its find, with no count of its own rows', 'yes yes no', `${yes(tf.includes(sensEn.id))} ${yes(markedLine(tf, sensEn.id))} ${yes(/private rows? in toolbox/.test(tf))}`);
  const ha = kh(B, ['history', 'toolbox'], leadOf('cf-acme-api')).stdout, ht = kh(B, ['history', 'toolbox'], leadOf('cf-toolbox')).stdout;
  row('...history of toolbox, from acme-api: its plain decisions, and the sensitive two only counted', 'yes no yes',
    `${yes(/holds a comma/.test(ha) && /punto y coma/.test(ha))} ${yes(/salary|sueldo/.test(ha))} ${yes(heldLine(ha, 2, 'toolbox'))}`);
  row('...and from toolbox itself, all four', 'yes yes', `${yes(/salary/.test(ht) && /sueldo/.test(ht))} ${yes(/holds a comma/.test(ht) && /punto y coma/.test(ht))}`);
  B.on();
  const bt = B.ctxOf(B.start('resume', {}, { CLAUDE_FLEET_SOCK: 'cf-toolbox' }));
  row('...toolbox\'s briefing carries its sensitive decision marked, and its plain one not', 'yes yes',
    `${yes(/goes to the accountant[^\n]*\[private\]/.test(bt))} ${yes(/holds a comma/.test(bt) && !/holds a comma[^\n]*\[private\]/.test(bt))}`);
  const qsrc = { via: 'mod', session: 's-toolbox', slot: 'master' };
  K.record('request.open', { req: 's-toolbox/1', text: 'Which visa appointment date works for the trip?', source: 'question', state: 'open', for: 'you' }, onP(B, 'toolbox', t0 + 5, qsrc));
  K.record('request.open', { req: 's-toolbox/2', text: 'Which delimiter should the CSV export use?', source: 'question', state: 'open', for: 'you' }, onP(B, 'toolbox', t0 + 6, qsrc));
  const wa = kh(B, ['waiting'], leadOf('cf-acme-api')).stdout, wt = kh(B, ['waiting'], leadOf('cf-toolbox')).stdout;
  row('...waiting, from acme-api: the plain question, and the one about a visa only counted', 'yes no yes',
    `${yes(/Which delimiter/.test(wa))} ${yes(/visa/.test(wa))} ${yes(heldLine(wa, 1, 'toolbox'))}`);
  row('...and from toolbox, both', 'yes yes', `${yes(/Which delimiter/.test(wt))} ${yes(/visa appointment/.test(wt))}`);
  const cx = recallAt(B, EN, 'cf-acme-api', { agent: 'codex' });
  row('...a codex lead of acme-api is given nothing of a private project, and no count of it', 'no no no',
    `${yes(cx.includes(plainEn.id))} ${yes(cx.includes(sensEn.id))} ${yes(/private rows? in/.test(cx))}`);

  // M2: the outcome was recorded in a private project, as a plain fact.
  const pend = K.record('fact', { key: 'invoice.backfill', value: 'pending until the replica catches up' }, onP(B, 'acme-api', t0 + 10, LEAD_SRC));
  const done = K.record('fact', { key: 'invoice.backfill', value: 'done: the invoice backfill finished on the replica' }, onP(B, 'scratch', t0 + 20, LEAD_SRC));
  const m2 = recallAt(B, 'Is the invoice backfill still pending?', 'cf-acme-api');
  row('M2: acme-api held the backfill pending, scratch (private) recorded it done: acme-api reads it done, unmarked', 'yes no',
    `${yes(m2.includes(done.id))} ${yes(markedLine(m2, done.id))}`);

  // A CORRECTION wins over the classifier, either way; only the owner or a lead may call a row plain.
  const marks0 = ofKind(B, K.MARK).length;
  const wp = kh(B, ['mark', sensEn.id, 'plain'], WORKER);
  row('mark: a worker cannot call a row plain, and nothing is written', '1 0', `${wp.status} ${ofKind(B, K.MARK).length - marks0}`);
  const lp = kh(B, ['mark', sensEn.id, 'plain'], leadOf('cf-toolbox'));
  const ae3 = recallAt(B, EN, 'cf-acme-api');
  row('...a lead can, and from then on acme-api reads it, unmarked, and counts nothing', '0 yes no no',
    `${lp.status} ${yes(ae3.includes(sensEn.id))} ${yes(markedLine(ae3, sensEn.id))} ${yes(heldLine(ae3, 1, 'toolbox'))}`);
  const ws = kh(B, ['mark', plainEn.id, 'sensitive'], WORKER);
  const ae4 = recallAt(B, EN, 'cf-acme-api');
  row('...anyone may call a row sensitive, a worker too: acme-api no longer reads it, and is told whose it is', '0 no yes',
    `${ws.status} ${yes(ae4.includes(plainEn.id))} ${yes(heldLine(ae4, 1, 'toolbox'))}`);
  // A refusal comes back as the command's own words, not as a failed call (fleet-mcp.mjs: a call
  // that RAN is its output), so what is asserted is the refusal and what reached the log.
  const marksOn = (id) => ofKind(B, K.MARK).filter(e => e.f.target === id).length;
  const [mw] = await mcpAsk(B.h, WORKER, [{ mark: [sensEs.id], as: 'plain' }]);
  const [ml] = await mcpAsk(B.h, leadOf('cf-toolbox'), [{ mark: [plainEs.id], as: 'sensitive' }]);
  const [about] = await mcpAsk(B.h, leadOf('cf-acme-api'), [{ about: 'toolbox' }]);
  row('MCP: fleet_know marks as the CLI does: a worker\'s plain refused and not written, a lead\'s sensitive written', 'yes 0 no 1',
    `${yes(/only the owner or a lead marks an event plain/.test(mw.text))} ${marksOn(sensEs.id)} ${yes(/only the owner or a lead/.test(ml.text))} ${marksOn(plainEs.id)}`);
  row('...and the page it serves acme-api about toolbox holds what was marked plain, and nothing sensitive', 'yes no no',
    `${yes(/salary statements/.test(about.text))} ${yes(/sueldo/.test(about.text))} ${yes(/punto y coma/.test(about.text))}`);
  const mk = ofKind(B, K.MARK).filter(e => e.f.target === plainEn.id).map(e => e.id);
  kh(B, ['forget', plainEn.id]);
  const tombs = new Set(ofKind(B, K.FORGET).map(e => e.f.target));
  row('forget takes an event\'s marks with it: each tombstoned, none left in the graph', '1 1 no',
    `${mk.length} ${mk.filter(id => tombs.has(id)).length} ${yes(K.marksOf(K.snapshot(B.fl).graph).has(plainEn.id))}`);

  // THE PAIRING sends what an include project says plainly, and nothing else.
  const sent = () => { const o = probe(B, 'return K.eventsForPeer({ after: 0 });'); return new Set((o.events || []).map(e => e.id)); };
  const incP = dec('acme-api', 'The CSV export ships its column order to the paired laptop', t0 + 50);
  const incS = dec('acme-api', 'The CSV export of the visa forms stays on this machine', t0 + 51);
  let px = sent();
  row('pairing: an include project\'s plain line crosses, its sensitive one does not, a private project\'s nothing', 'yes no no no',
    `${yes(px.has(incP.id))} ${yes(px.has(incS.id))} ${yes(px.has(sensEn.id))} ${yes(px.has(done.id))}`);
  kh(B, ['mark', incS.id, 'plain'], LEAD); kh(B, ['mark', incP.id, 'sensitive'], WORKER);
  px = sent();
  row('...a correction moves it both ways: marked plain it crosses, marked sensitive it stays', 'yes no', `${yes(px.has(incS.id))} ${yes(px.has(incP.id))}`);
  // What a paired machine already holds is read by the same rule: refused on arrival, and a line an
  // older version left in the cache reaches no reader and no count.
  fs.writeFileSync(path.join(B.h, '.config', 'ghostfleet', 'serve-peers.json'), JSON.stringify({ self: 'laptop', peers: [{ id: 'p1', key: 'vm', label: 'vm', out: 'o'.repeat(64), in: 'i'.repeat(64), url: 'http://127.0.0.1:9' }] }));
  const vm = (text, t) => K.makeEvent({ t, rec: t, kind: 'decision', machine: 'vm', profile: 'work', project: 'acme-api', src: { via: 'fleet-know', by: 'terminal', sock: 'cf-acme-api' }, f: { text, source: 'stated' } });
  const vmS = vm('The CSV export of the visa forms on the vm', t0 + 60), vmP = vm('The CSV export on the vm keeps its column order', t0 + 61);
  const pf = K.peerFiles(B.fl, 'vm');
  row('a paired machine\'s sensitive line is refused on arrival, the plain one beside it kept', '1', K.ingestPeerEvents(pf, 'vm', [vmS, vmP], 0, Date.now()).added);
  fs.appendFileSync(pf.log, JSON.stringify(vmS) + '\n');
  const fv = kh(B, ['find', 'CSV', 'export', '--no-sync'], leadOf('cf-acme-api')).stdout;
  row('...and one already in the cache is read by no project there, and counted by none', 'yes no no',
    `${yes(fv.includes(vmP.id))} ${yes(fv.includes(vmS.id))} ${yes(/private rows? in acme-api@vm/.test(fv))}`);

  // SEALED: a project of this profile whose rows only its own sessions read.
  fs.writeFileSync(path.join(B.fl, 'cf-acme-web.know'), 'sealed\n');
  const sp = dec('acme-web', 'The CSV export moves to the streaming writer', t0 + 30);
  const ssn = dec('acme-web', 'The CSV export of the salary history stays on this laptop', t0 + 31);
  const onDisk = lines(B.log).find(e => e.id === sp.id) || {};
  row('sealed: what it writes carries the seal, and reads as private to a reader from before seals', 'project private', `${onDisk.seal} ${onDisk.priv}`);
  const none = (t) => yes(t.includes(sp.id) || t.includes(ssn.id) || /in acme-web/.test(t));
  row('...another project\'s recall and find hold nothing of it: no row, no count, no name', 'no no',
    `${none(recallAt(B, EN, 'cf-acme-api'))} ${none(kh(B, ['find', 'CSV', 'export', '--no-sync'], leadOf('cf-acme-api')).stdout)}`);
  row('...nor does its overview, its page, its history or what waits', 'no 1 1 no',
    `${yes(/acme-web/.test(kh(B, ['--no-sync'], leadOf('cf-acme-api')).stdout))} ${kh(B, ['acme-web', '--no-sync'], leadOf('cf-acme-api')).status} ${kh(B, ['history', 'acme-web', '--no-sync'], leadOf('cf-acme-api')).status} ${yes(/acme-web/.test(kh(B, ['waiting', '--no-sync'], leadOf('cf-acme-api')).stdout))}`);
  row('...nor another project of its own profile', 'no', none(recallAt(B, EN, 'cf-toolbox')));
  const wl = recallAt(B, EN, 'cf-acme-web'), wf = kh(B, ['find', 'CSV', 'export', '--no-sync'], leadOf('cf-acme-web')).stdout;
  row('...its own sessions read all of it, the sensitive row marked', 'yes yes yes yes',
    `${yes(wl.includes(sp.id))} ${yes(markedLine(wl, ssn.id))} ${yes(wf.includes(sp.id))} ${yes(markedLine(wf, ssn.id))}`);
  px = sent();
  row('...and nothing of it is sent to a paired machine', 'no no', `${yes(px.has(sp.id))} ${yes(px.has(ssn.id))}`);
  fs.rmSync(path.join(B.fl, 'cf-acme-web.know'));
  const sa = dec('acme-web', 'The CSV export keeps the streaming writer for good', t0 + 32);
  const ra = recallAt(B, EN, 'cf-acme-api');
  row('...opened again, what was written under the seal stays sealed, and what is written after reaches', 'no no yes',
    `${yes(ra.includes(sp.id))} ${yes(sent().has(sp.id))} ${yes(ra.includes(sa.id))}`);
  row('a worker may seal a project, and may not open one', '0 1',
    `${kh(B, ['privacy', 'scratch', 'sealed'], WORKER).status} ${kh(B, ['privacy', 'scratch', 'private'], WORKER).status}`);

  // THE ACCOUNT IS A BOUNDARY: personal is another profile. Nothing of it reaches work unless it
  // shares with work, and then only what is plain; a sealed profile shares nothing.
  const PL = path.join(B.h, '.claude-personal');
  const onPers = { CLAUDE_CONFIG_DIR: PL, CLAUDE_FLEET_SLOT: 'master' };
  const bp = idOf(kh(B, ['decide', 'billing-svc', 'The billing export runs every night', '--json'], onPers));
  const bsn = idOf(kh(B, ['decide', 'billing-svc', 'The billing export of my salary runs every night too', '--json'], onPers));
  const fw = () => kh(B, ['find', 'every', 'night', '--no-sync'], leadOf('cf-acme-api')).stdout;
  const rw = () => recallAt(B, 'Does the billing export run every night?', 'cf-acme-api');
  row('the account is a boundary: personal\'s plain decision is not read from work by default, nor counted', 'no no no no',
    `${yes(fw().includes(bp))} ${yes(rw().includes(bp))} ${yes(/billing-svc/.test(fw()))} ${yes(/billing-svc/.test(rw()))}`);
  row('...work\'s lead cannot open personal to work, nor can personal\'s worker', '1 1',
    `${kh(B, ['privacy', '--profile', 'personal', 'share-with', 'work'], LEAD).status} ${kh(B, ['privacy', '--profile', 'personal', 'share-with', 'work'], { ...onPers, CLAUDE_FLEET_SLOT: 'api-fix' }).status}`);
  const sw = kh(B, ['privacy', '--profile', 'personal', 'share-with', 'work'], onPers);
  const f2 = fw(), r2 = rw();
  row('...personal\'s own lead can, and work then reads its plain decision, unmarked', '0 yes yes no',
    `${sw.status} ${yes(f2.includes(bp))} ${yes(r2.includes(bp))} ${yes(markedLine(f2, bp))}`);
  row('...and never its sensitive one, nor a count of it: that is another account\'s', 'no no no',
    `${yes(f2.includes(bsn))} ${yes(r2.includes(bsn))} ${yes(/private rows? in billing-svc/.test(f2 + r2))}`);
  const lst = kh(B, ['privacy'], onPers).stdout;
  row('...and the listing says what each profile lets out', 'yes yes',
    `${yes(/^profile personal: include \(default\); its plain rows also reach work \(share-with\)$/m.test(lst))} ${yes(/^profile work: include \(default\); nothing of it reaches another profile$/m.test(lst))}`);
  row('...a plain row of personal crosses a pairing, before its profile is sealed', 'yes no', `${yes(sent().has(bp))} ${yes(sent().has(bsn))}`);
  const sealIt = kh(B, ['privacy', '--profile', 'personal', 'sealed'], { ...onPers, CLAUDE_FLEET_SLOT: 'api-fix' });
  row('a sealed profile: a worker may seal it, and then work reads nothing of it, shared or not', '0 no no no',
    `${sealIt.status} ${yes(fw().includes(bp))} ${yes(rw().includes(bp))} ${yes(/billing-svc/.test(fw()))}`);
  row('...nor does a paired machine', 'no', yes(sent().has(bp)));
  const pOwn = kh(B, ['find', 'every', 'night', '--no-sync'], { CLAUDE_CONFIG_DIR: PL }).stdout;
  const bOwn = kh(B, ['find', 'every', 'night', '--no-sync'], leadOf('cf-personal-billing-svc', { CLAUDE_CONFIG_DIR: PL })).stdout;
  row('...its own sessions read it: every one its plain rows, billing-svc\'s lead its sensitive one too, marked', 'yes no yes yes',
    `${yes(pOwn.includes(bp))} ${yes(pOwn.includes(bsn))} ${yes(bOwn.includes(bsn))} ${yes(markedLine(bOwn, bsn))}`);
  fs.writeFileSync(path.join(B.pl, 's-bill.json'), JSON.stringify({ session_id: 's-bill', sock: 'cf-personal-billing-svc', slot: 'master', ts: 1 }));
  const gate = String(run(WRITER, ['privacy', 'session=s-bill', `fleet=${B.pl}`], { home: B.h }).stdout).trim();
  const p0 = lines(B.plog).length;
  run(WRITER, ['infer', 'session=s-bill', `fleet=${B.pl}`, 'turn=t-bill'], { home: B.h, input: JSON.stringify([{ text: 'Use a ring buffer for the chunks', why: 'bounded memory' }]) });
  row('...the inferred pass is told sealed, and its writer records nothing', 'sealed 0', `${gate} ${lines(B.plog).length - p0}`);

  // A rule the owner put before the whole profile, sensitive: every project of the profile is
  // briefed on it, marked; no other profile is, and no paired machine is sent it.
  const wide = K.record('rule', { text: 'Never put the visa appointment on the shared calendar', scope: 'profile' }, { fleetDir: B.fl, project: K.NO_PROJECT, t: Date.now(), src: OWNER_SRC });
  const briefOf = (more) => B.ctxOf(B.start('resume', {}, more));
  row('a sensitive rule scoped to the profile is in the briefing of acme-api, toolbox and scratch, marked', 'yes yes yes',
    ['cf-acme-api', 'cf-toolbox', 'cf-scratch'].map(sk => yes(/Never put the visa appointment on the shared calendar[^\n]*\[private\]/.test(briefOf({ CLAUDE_FLEET_SOCK: sk })))).join(' '));
  const bb = briefOf({ CLAUDE_CONFIG_DIR: PL, CLAUDE_FLEET_SOCK: 'cf-personal-billing-svc' });
  row('...not in another profile\'s, which is briefed on its own', 'yes no', `${yes(/billing export runs every night/.test(bb))} ${yes(/visa appointment/.test(bb))}`);
  const tfx = kh(B, ['find', 'visa', 'appointment', '--no-sync'], leadOf('cf-toolbox')).stdout;
  row('...and so is find, from any project of the profile: shown, marked, not counted as withheld', 'yes yes no',
    `${yes(tfx.includes(wide.id))} ${yes(markedLine(tfx, wide.id))} ${yes(/private rows? in/.test(tfx))}`);
  const pfx = kh(B, ['find', 'visa', 'appointment', '--no-sync'], leadOf('cf-personal-billing-svc', { CLAUDE_CONFIG_DIR: PL })).stdout;
  row('...nor read by another profile\'s find, nor counted there', 'no no', `${yes(pfx.includes(wide.id))} ${yes(/private rows? in/.test(pfx))}`);
  row('...and never sent to a paired machine', 'no', yes(sent().has(wide.id)));
});

// ══ the withheld line: what the answer would have shown, not everything that matched ══════════════
// THE FAILURE. The line counted every sensitive row of another project that matched above the
// floor. Replayed over a month of the owner's prompts it rode on 39% of the answers while 10% had
// lost a row they would have shown, and a line that is there four times in ten is read by nobody.
// It counts what would have been one of the rows, by the checks a shown row passes: no more of one
// project than an answer shows of one, one row of a session, nothing a full answer ranked below its
// last row, and nothing the prompt itself quotes. It runs the same pick again with the withheld
// rows put back, so every rule that decides a row decides this too.
await section('the withheld line', () => {
  const B = briefRig('held-line');
  fs.appendFileSync(path.join(B.h, '.config', 'ghostfleet', 'projects'), `toolbox\t${B.h}/gf-demo/toolbox\twork\nscratch\t${B.h}/gf-demo/scratch\twork\n`);
  for (const p of ['toolbox', 'scratch']) fs.writeFileSync(path.join(B.fl, `cf-${p}.know`), 'private\n');
  seed(B); seed(B, 'toolbox', 'cf-toolbox'); seed(B, 'scratch', 'cf-scratch');
  const t0 = Date.now() - 2 * DAYMS;
  noise(B, 30, t0);
  const dec = (project, text, t, src = OWNER_SRC) => K.record('decision', { text, source: 'stated' }, onP(B, project, t, src));
  for (let i = 0; i < 3; i++) dec('toolbox', `The ledger export of the salary statements runs on day ${i + 1} of the month`, t0 + i);
  const r1 = recallAt(B, 'When does the ledger export of the statements run?', 'cf-acme-api');
  row('the withheld line: three rows of one project that would all have matched count as two, what an answer shows of one project', 'yes no',
    `${yes(heldLine(r1, 2, 'toolbox'))} ${yes(heldLine(r1, 3, 'toolbox'))}`);
  dec('acme-api', 'The invoice reconciliation batch archives the vendor receipts every night', t0 + 10);
  dec('acme-api', 'The invoice reconciliation batch archives the vendor receipts before the audit', t0 + 11);
  dec('scratch', 'The invoice reconciliation batch archives the vendor receipts in cold storage', t0 + 12);
  dec('scratch', 'The invoice reconciliation batch archives the vendor receipts by quarter', t0 + 13);
  // Matches enough of the words to clear the floor, and fewer than the four rows above it.
  const weak = dec('toolbox', 'My salary slips sit beside the invoice reconciliation vendor receipts', t0 + 14);
  const shown = (t) => t.split('\n').filter(l => /^- \d{4}-/.test(l)).length;
  const r2 = recallAt(B, 'Where does the invoice reconciliation batch archive the vendor receipts?', 'cf-acme-api');
  row('...a full answer does not count a row it ranked below its last one', '4 no no', `${shown(r2)} ${yes(r2.includes(weak.id))} ${yes(/private rows? in toolbox/.test(r2))}`);
  const r3 = recallAt(B, 'Where do my salary slips sit?', 'cf-acme-api');
  row('...and the same row is counted where it would have been shown', 'no yes', `${yes(r3.includes(weak.id))} ${yes(heldLine(r3, 1, 'toolbox'))}`);
  const r4 = recallAt(B, 'He wrote "my salary slips sit beside the invoice reconciliation vendor receipts", so where do my salary slips sit?', 'cf-acme-api');
  row('...but not where the prompt quotes it: an echo is not shown, so it is not missing either', 'no no', `${yes(r4.includes(weak.id))} ${yes(/private rows? in toolbox/.test(r4))}`);
  const tsrc = { via: 'hook', session: 's-toolbox-letters', slot: 'master' };
  dec('toolbox', 'My salary advice letters sit in the archive drawer', t0 + 20, tsrc);
  dec('toolbox', 'My salary advice letters moved to the second archive drawer', t0 + 21, tsrc);
  const r5 = recallAt(B, 'Where do the salary advice letters of the archive drawer sit?', 'cf-acme-api');
  row('...and two rows of one session count as one, as an answer shows one row of a session', 'yes no', `${yes(heldLine(r5, 1, 'toolbox'))} ${yes(heldLine(r5, 2, 'toolbox'))}`);
  // ROOM FOR THE LINE. Where a row was lost from a full answer, the rows shown have spent the cap,
  // and a count made and then dropped for want of room says nothing: the lowest row makes way.
  // The shown row ranks BELOW the withheld one (another project's, so no own-project weight):
  // ranked above it, it would have taken the room in any case, and nothing would be missing.
  dec('scratch', 'The packing slips sit in the warehouse tray beside the label printer', t0 + 30);
  const told = (t) => /private rows? in toolbox — ask its lead$/m.test(t);
  const r6 = recallAt(B, 'Where do my salary slips sit?', 'cf-acme-api');
  const tight = r6.split('\n').filter(l => !/private rows? in/.test(l)).join('\n').length + 5;
  const r7 = recallAt(B, 'Where do my salary slips sit?', 'cf-acme-api', { cap: tight });
  row('...and an answer whose rows spent the cap makes room for the line, its lowest row giving way', `yes some yes ${shown(r6) - 1}`,
    `${yes(told(r6))} ${shown(r6) > 0 ? 'some' : 'none'} ${yes(told(r7))} ${shown(r7)}`);
  // ...and the other way: where a shown row outranks the withheld one and takes the room, the
  // withheld row would not have been shown either. Counted with no cap, it was, in 67 answers of a
  // month that had lost nothing, and a row that was shown made way for a line about it.
  dec('acme-api', 'The packing slips sit in the warehouse rack beside the label printer', t0 + 31);
  const r8 = recallAt(B, 'Where do my salary slips sit?', 'cf-acme-api');
  const first = r8.split('\n').find(l => /^- \d{4}-/.test(l)) || '';
  const r9 = recallAt(B, 'Where do my salary slips sit?', 'cf-acme-api', { cap: r8.split('\n')[0].length + 1 + first.length + 5 });
  row('...but not where a shown row outranked it and took the room: nothing is missing, so nothing makes way', 'acme-api no 1',
    `${/, acme-api\] /.test(first) ? 'acme-api' : 'other'} ${yes(told(r9))} ${shown(r9)}`);
});

// ══ who knows what, and the look before a lead asks the owner (lib/know-who.mjs) ═════════════
// THE FAILURE. A lead told the owner, for days, that something waited on him that another project
// had recorded as done, and asked him for something another project knew he had. The memory held
// both, and nothing looked: the recall answers the owner's words, and here the lead was the one
// asking. Now a lead's ask is looked up first: the map of which project knows what (`knows`,
// `describe`), and the rows and private counts of every project the lead may read. Every row
// stands beside its opposite: found beside not found, a block beside the turn that is let go,
// shown beside withheld, the switch on beside off.
const lfOn = (B) => fs.writeFileSync(path.join(B.xdir, 'know-lookfirst.enabled'), 'on\n');
const lfOff = (B) => fs.rmSync(path.join(B.xdir, 'know-lookfirst.enabled'), { force: true });
const LF = { CLAUDE_FLEET_LOOKFIRST_BUDGET_MS: '30000' };
const stopSays = (B, said, { session = 's-lead', turn = 't-1', active = false, more = {} } = {}) =>
  B.fire('Stop', { session_id: session, last_assistant_message: said, prompt_id: turn, stop_hook_active: active }, { ...LF, ...more });
const blockOf = (r) => { try { const o = JSON.parse(r.stdout); return o.decision === 'block' ? String(o.reason || '') : ''; } catch { return ''; } };
const guardAsks = (B, questions, { session = 's-lead', cwd = B.repo, more = {} } = {}) => run('bash', [path.join(ROOT, 'hooks', 'fleet-guard.sh')], {
  home: B.h, env: { ...B.env, ...LF, ...more },
  input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: session, cwd, tool_name: 'AskUserQuestion',
    tool_input: { questions: questions.map(q => ({ question: q, header: 'Ask', multiSelect: false, options: [{ label: 'Yes', description: 'go' }, { label: 'No', description: 'wait' }] })) } }) });
const denyOf = (r) => { try { const o = JSON.parse(r.stdout).hookSpecificOutput; return o.permissionDecision === 'deny' ? String(o.permissionDecisionReason || '') : ''; } catch { return ''; } };
const whoSays = (B, q, env) => kh(B, ['who', q, '--no-sync'], env).stdout;

await section('who knows what', async () => {
  const B = briefRig('who');
  fs.appendFileSync(path.join(B.h, '.config', 'ghostfleet', 'projects'), `toolbox\t${B.h}/gf-demo/toolbox\twork\nscratch\t${B.h}/gf-demo/scratch\twork\n`);
  fs.writeFileSync(path.join(B.fl, 'cf-toolbox.know'), 'private\n');
  fs.writeFileSync(path.join(B.fl, 'cf-scratch.know'), 'sealed\n');
  seed(B); seed(B, 'acme-web', 'cf-acme-web'); seed(B, 'toolbox', 'cf-toolbox'); seed(B, 'scratch', 'cf-scratch');
  const t0 = Date.now() - 2 * DAYMS;
  noise(B, 40, t0);
  const dec = (project, text, t) => K.record('decision', { text, source: 'stated' }, onP(B, project, t, OWNER_SRC));
  // acme-web: a plain decision and a plain line on the map; toolbox: the same, about money; scratch:
  // the same again, under a seal; billing-svc: another profile's.
  const web = dec('acme-web', 'The invoice PDF renderer dropped the wkhtmltopdf path for good', t0 + 1);
  const tool = dec('toolbox', 'The salary statements go out through the Quickbooks bridge on the first Monday', t0 + 2);
  const sealed = dec('scratch', 'The Kafka consumer group rebalances every night at two', t0 + 3);
  const kWeb = kh(B, ['knows', 'acme-web', 'the Grafana dashboards and the alert routing'], leadOf('cf-acme-web'));
  kh(B, ['knows', 'acme-web', 'a worker guesses: the deploy scripts'], { ...WORKER, CLAUDE_FLEET_SOCK: 'cf-acme-web' });
  kh(B, ['knows', 'toolbox', 'the salary statements and the payroll export'], leadOf('cf-toolbox'));
  kh(B, ['knows', 'scratch', 'the Kafka consumer groups and their offsets'], leadOf('cf-scratch'));
  const PL = path.join(B.h, '.claude-personal');
  const onPers = { CLAUDE_CONFIG_DIR: PL, CLAUDE_FLEET_SLOT: 'master' };
  const pers = idOf(kh(B, ['decide', 'billing-svc', 'The Stripe webhook retries three times before it pages', '--json'], onPers));
  kh(B, ['knows', 'billing-svc', 'the Stripe webhooks and the refund flow'], onPers);
  const API = leadOf('cf-acme-api');

  // ── knows, and who ──
  row('knows: a lead records what its project knows', '0 yes', `${kWeb.status} ${yes(/recorded what acme-web knows \(k[0-9a-f]{16}\)/.test(kWeb.stdout))}`);
  row('...and with no topics it is refused', '2', kh(B, ['knows', 'acme-web'], API).status);
  const w1 = whoSays(B, 'Should the invoice PDF renderer keep the wkhtmltopdf path?', API);
  row('who: another project\'s plain row, with the command that asks its lead', 'yes yes',
    `${yes(w1.includes(web.id))} ${yes(w1.includes('ask its lead: fleet-send -s cf-acme-web --reply-to me'))}`);
  const w2 = whoSays(B, 'Who set up the alert routing for Grafana?', API);
  row('...a project whose line on the map names it, by the lead\'s line and not a worker\'s', 'yes no yes',
    `${yes(/^- acme-web knows: the Grafana dashboards and the alert routing — ask its lead: fleet-send -s cf-acme-web/m.test(w2))} ${yes(/deploy scripts/.test(w2))} ${yes(/^what the memory holds on:/m.test(w2))}`);
  const w3 = whoSays(B, 'Which colour should the onboarding banner use?', API);
  row('...and where nothing bears on it, says so', 'yes', yes(/^nothing in the memory bears on it/.test(w3)));
  const wj = asJson(kh(B, ['who', 'Should the invoice PDF renderer keep the wkhtmltopdf path?', '--no-sync', '--json'], API));
  row('...as JSON, the rows and the command per project', 'yes yes', `${yes(wj.found === true && (wj.rows || []).some(r => r.id === web.id))} ${yes(/^fleet-send -s cf-acme-web /.test((wj.ask || {})['acme-web'] || ''))}`);

  // ── the lens ──
  const ASK_T = 'When does the Quickbooks bridge send the statements?';
  const w4 = whoSays(B, ASK_T, API);
  row('privacy: another project\'s sensitive row is only counted, with whom to ask: no id, no word of it', 'yes no no',
    `${yes(/^- 1 private row in toolbox — ask its lead: fleet-send -s cf-toolbox /m.test(w4))} ${yes(w4.includes(tool.id))} ${yes(/salary/.test(w4))}`);
  const w4o = whoSays(B, ASK_T, leadOf('cf-toolbox'));
  row('...its own lead reads it, marked', 'yes yes', `${yes(w4o.includes(tool.id))} ${yes(/\[private\]/.test(w4o))}`);
  const w5 = whoSays(B, 'Who has the payroll export?', API);
  row('...a sensitive line on the map is counted the same way, its words never shown', 'yes no',
    `${yes(/^- 1 private row in toolbox — ask its lead/m.test(w5))} ${yes(/salary statements/.test(w5))}`);
  const w6 = whoSays(B, 'Why does the Kafka consumer group rebalance every night?', API);
  row('...a sealed project gives nothing: no row, no count, no line, no name', 'no no',
    `${yes(w6.includes(sealed.id))} ${yes(/scratch|Kafka consumer groups and/.test(w6))}`);
  row('...while its own lead reads its row', 'yes', yes(whoSays(B, 'Why does the Kafka consumer group rebalance every night?', leadOf('cf-scratch')).includes(sealed.id)));
  const PERS_Q = 'How many times does the Stripe webhook retry?';
  const w7 = whoSays(B, PERS_Q, API);
  row('...another profile gives nothing: no row, no line, no name', 'no no', `${yes(w7.includes(pers))} ${yes(/billing-svc/.test(w7))}`);
  const cx = whoSays(B, ASK_T, { ...API, CLAUDE_FLEET_AGENT: 'codex' });
  const cxPlain = whoSays(B, 'Should the invoice PDF renderer keep the wkhtmltopdf path?', { ...API, CLAUDE_FLEET_AGENT: 'codex' });
  row('...another vendor\'s lead: no sensitive text, nor a count of it, and the plain row still', 'no no no yes',
    `${yes(cx.includes(tool.id))} ${yes(/salary/.test(cx))} ${yes(/private rows? in toolbox/.test(cx))} ${yes(cxPlain.includes(web.id))}`);

  // ── the briefing ──
  B.on();
  const bt = B.ctxOf(B.start('resume'));
  const whoPart = (t) => { const i = t.indexOf('WHO KNOWS WHAT'); return i < 0 ? '' : t.slice(i); };
  const wp = whoPart(bt);
  row('the briefing: a WHO KNOWS WHAT section with another project\'s line, small', 'yes yes',
    `${yes(/^- acme-web knows: the Grafana dashboards and the alert routing$/m.test(wp))} ${yes(wp.length > 0 && wp.length <= 300 + 80)}`);
  row('...never a sensitive line, a sealed project, another profile or its own', 'no no no no',
    `${yes(/salary|payroll|toolbox knows/.test(wp))} ${yes(/scratch/.test(wp))} ${yes(/billing-svc/.test(wp))} ${yes(/^- acme-api /m.test(wp))}`);
  row('...and its head says memory is no proof of current state, and to look first', 'yes',
    yes(bt.includes('Memory is a record, not proof of current state') && bt.includes('fleet_know who:')));

  // BEFORE ANY STOP. Each Stop that goes through records the lead's message. The search leaves one
  // lead's own earlier messages out of how common a word is, but each Stop here is its own session,
  // so in a log this small a dozen of them make the question's words common enough to be no
  // evidence (the bar is √N lines; on a real log of 33k a dozen do not move it). The guard and the
  // tool record nothing.
  // ── the same look before AskUserQuestion ──
  const Q = 'Should the invoice PDF renderer keep the wkhtmltopdf path?';
  lfOn(B);
  const d1 = guardAsks(B, [Q], { session: 's-q' });
  const dr = denyOf(d1);
  row('AskUserQuestion: held once, with the row and whom to ask', '0 yes yes yes',
    `${d1.status} ${yes(dr.includes(web.id))} ${yes(dr.includes('fleet-send -s cf-acme-web'))} ${yes(/ask the question again and it goes through/.test(dr))}`);
  row('...asked again, it goes through', 'empty', denyOf(guardAsks(B, [Q], { session: 's-q' })) || 'empty');
  row('...a question the memory holds nothing on goes through at once', 'empty', denyOf(guardAsks(B, ['Which colour should the onboarding banner use?'], { session: 's-q2' })) || 'empty');
  row('...a worker\'s, a linked worktree\'s, or any with the switch off, go through', 'empty empty empty',
    `${denyOf(guardAsks(B, [Q], { session: 's-qw', more: { CLAUDE_FLEET_SLOT: 'api-fix' } })) || 'empty'} ${denyOf(guardAsks(B, [Q], { session: 's-qt', cwd: B.wt })) || 'empty'} ${(lfOff(B), denyOf(guardAsks(B, [Q], { session: 's-qo' })) || 'empty')}`);
  lfOn(B);
  row('...and late, it says nothing', 'empty', denyOf(guardAsks(B, [Q], { session: 's-ql', more: { CLAUDE_FLEET_LOOKFIRST_BUDGET_MS: '1' } })) || 'empty');
  lfOff(B);

  // ── MCP: fleet_know who, and knows ──
  const [m1, m2, m3] = await mcpAsk(B.h, { CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'master' },
    [{ who: Q }, { knows: 'acme-web' }, { who: ASK_T }]);
  row('fleet_know who: the same answer as the command', 'yes yes', `${yes(m1.text.includes(web.id))} ${yes(m1.text.includes('fleet-send -s cf-acme-web'))}`);
  row('...knows without topics is refused', 'yes', yes(m2.err));
  row('...and the lens holds there too', 'yes no', `${yes(/1 private row in toolbox/.test(m3.text))} ${yes(/salary/.test(m3.text))}`);
  // ── the look first, at a lead's Stop ──
  const ASKS_EN = 'Merged the CSV fix.\n\nPending on you:\n- Decide whether the invoice PDF renderer keeps the wkhtmltopdf path';
  const off = stopSays(B, ASKS_EN, { session: 's-off' });
  row('look-first: off by default, and the Stop passes', '0 empty', `${off.status} ${off.stdout.trim() === '' ? 'empty' : off.stdout.slice(0, 60)}`);
  lfOn(B);
  const b1 = stopSays(B, ASKS_EN, { session: 's-en' });
  const r1 = blockOf(b1);
  row('...on: a lead\'s ask that the memory holds something on stops the turn, pointing at the row and the project', '0 yes yes yes',
    `${b1.status} ${yes(r1.includes(web.id))} ${yes(r1.includes('fleet-send -s cf-acme-web --reply-to me'))} ${yes(/keep the question for the owner/.test(r1))}`);
  // A session that has not looked yet: what lets this one through is the flag alone.
  row('...ONCE per turn: the continuation\'s own Stop passes, marked as one', 'empty', blockOf(stopSays(B, ASKS_EN, { session: 's-act', active: true })) || 'empty');
  // Another ask, with evidence of its own: what lets it through is that this turn was stopped once.
  row('...and so does the same turn\'s Stop from a client that does not mark it, whatever it asks', 'empty',
    blockOf(stopSays(B, 'Open asks:\n- Who set up the alert routing for Grafana?', { session: 's-en' })) || 'empty');
  row('...and the same ask in a later turn: it was looked at, while a session that has not looked is still stopped', 'empty yes',
    `${blockOf(stopSays(B, ASKS_EN, { session: 's-en', turn: 't-2' })) || 'empty'} ${yes(blockOf(stopSays(B, ASKS_EN, { session: 's-en2' })).includes(web.id))}`);
  const NONE = [
    'Merged PR #1184; both suite legs are green on the invoice PDF renderer change, and the wkhtmltopdf path is gone.',
    'Listo: el renderizador de PDF de facturas ya no usa wkhtmltopdf, y los dos legs del suite están en verde.',
    'Nothing is waiting on you: the invoice PDF renderer and the wkhtmltopdf path are both settled.',
  ];
  row('...a message that asks the owner nothing never stops, even when the memory holds its words', 'empty empty empty',
    NONE.map((m, i) => blockOf(stopSays(B, m, { session: `s-none${i}` })) ? 'BLOCK' : 'empty').join(' '));
  const ES = '¿Quién arregla el enrutamiento de alertas de Grafana? Te toca decidirlo.';
  const rEs = blockOf(stopSays(B, ES, { session: 's-es' }));
  row('...in Spanish too, through a line on the map', 'yes yes', `${yes(/acme-web knows: the Grafana dashboards/.test(rEs))} ${yes(rEs.includes('fleet-send -s cf-acme-web'))}`);
  const rPriv = blockOf(stopSays(B, 'Open asks:\n- When does the Quickbooks bridge send the statements?', { session: 's-priv' }));
  row('...another project\'s sensitive row stops it only as a count, with whom to ask', 'yes no no',
    `${yes(/1 private row in toolbox — ask its lead: fleet-send -s cf-toolbox/.test(rPriv))} ${yes(rPriv.includes(tool.id))} ${yes(/salary/.test(rPriv))}`);
  row('...a worker is never stopped', 'empty', blockOf(stopSays(B, ASKS_EN, { session: 's-w', more: { CLAUDE_FLEET_SLOT: 'api-fix' } })) || 'empty');
  row('...nor a lead in a linked worktree, nor a bridged agent\'s lead', 'empty empty',
    `${blockOf(B.fire('Stop', { session_id: 's-wt', cwd: B.wt, last_assistant_message: ASKS_EN, prompt_id: 't-1' }, LF)) || 'empty'} ${blockOf(stopSays(B, ASKS_EN, { session: 's-cx', more: { CLAUDE_FLEET_EVENT_AGENT: 'codex' } })) || 'empty'}`);
  // PASS ON ERROR: late, or unable to keep its once-only state, it says nothing, and the Stop is the
  // ordinary one. Each beside the same Stop going through when nothing is wrong.
  // Topics of their own: the Stops above have made the renderer's words common in this small log,
  // and a row about failing quietly has to stand beside the same Stop stopping when nothing fails.
  const search = dec('acme-web', 'The search index rebuild moved off Elasticsearch onto Meilisearch', t0 + 5);
  const LATE = 'Pending on you:\n- Decide whether the search index rebuild goes back to Elasticsearch';
  const late = stopSays(B, LATE, { session: 's-late', more: { CLAUDE_FLEET_LOOKFIRST_BUDGET_MS: '1' } });
  row('...over its budget it says nothing, and the Stop passes; in time, the same Stop is stopped', '0 empty yes',
    `${late.status} ${blockOf(late) || 'empty'} ${yes(blockOf(stopSays(B, LATE, { session: 's-ontime' })).includes(search.id))}`);
  const crawl = dec('acme-web', 'The nightly sitemap builder moved off the Puppeteer crawler', t0 + 4);
  const CRAWL = 'Pending on you:\n- Say whether the sitemap builder goes back to the Puppeteer crawler';
  const stuck = path.join(B.fl, 'lookfirst');
  fs.renameSync(stuck, `${stuck}.away`); fs.writeFileSync(stuck, 'not a directory\n');
  const bad = stopSays(B, CRAWL, { session: 's-bad' });
  fs.rmSync(stuck); fs.renameSync(`${stuck}.away`, stuck);
  row('...unable to keep its once-only state it says nothing, rather than stop a turn it cannot let go', '0 empty yes',
    `${bad.status} ${blockOf(bad) || 'empty'} ${yes(blockOf(stopSays(B, CRAWL, { session: 's-bad', turn: 't-2' })).includes(crawl.id))}`);

  // ── a task for the owner is held to its rows ──
  // What only he can DO, which the memory cannot do for him: a line on the map that names the same
  // machine says only that a project holds something on it. Measured live: a status reply stopped on
  // two such tasks through one word each, on a line about the owner's devices. Each task beside the
  // same subject asked as a question, and as a task that states a fact, both still stopped by the
  // same line; and a task beside a row the memory recorded, which still stops it.
  kh(B, ['knows', 'acme-web', 'the Windows test laptop and the Android tablet'], leadOf('cf-acme-web'));
  const onMap = (r) => /acme-web knows: the Windows test laptop/.test(r);
  const TQ = ['Which Windows build is on the test laptop now?', '¿Qué build de Windows tiene ahora la laptop de pruebas?'];
  row('a question on a line of the map still stops the turn, in English and Spanish', 'yes yes',
    TQ.map((m, i) => yes(onMap(blockOf(stopSays(B, m, { session: `s-tq${i}` }))))).join(' '));
  const TP = [
    'Pending on you:\n- Install the toolbox build on the Windows test laptop, since you do not have one set up yet.',
    'Pendiente de ti:\n- Instalar el build de toolbox en la laptop Windows de pruebas, ya que aún no tienes una.',
  ];
  row('...and so does a task that states a fact the memory may hold the other side of', 'yes yes',
    TP.map((m, i) => yes(onMap(blockOf(stopSays(B, m, { session: `s-tp${i}` }))))).join(' '));
  const TT = [
    'Pending on you:\n- Install the toolbox build on the Windows test laptop and open it once.',
    'Pendiente de ti:\n- Instalar el build de toolbox en la laptop Windows de pruebas y abrirlo una vez.',
  ];
  row('...while a task for the owner, through the same line alone, does not', 'empty empty',
    TT.map((m, i) => blockOf(stopSays(B, m, { session: `s-tt${i}` })) || 'empty').join(' '));
  const signed = dec('acme-web', 'The toolbox installer is signed with the Sectigo code-signing certificate since Tuesday', t0 + 6);
  const firmado = dec('acme-web', 'El instalador de toolbox ya se firma con el certificado de Sectigo desde el martes', t0 + 7);
  const TR = [
    'Pending on you:\n- Sign the toolbox installer with a Sectigo code-signing certificate.',
    'Pendiente de ti:\n- Firmar el instalador de toolbox con un certificado de Sectigo.',
  ];
  row('...but a task the memory recorded a row on still stops it, pointing at the row', 'yes yes',
    TR.map((m, i) => yes(blockOf(stopSays(B, m, { session: `s-tr${i}` })).includes([signed, firmado][i].id))).join(' '));

});

// ══ what counts as an ask of the owner (lib/know-who.mjs detectAsks) ══════════════════════════
// Deterministic, English and Spanish, and in both directions: what asks him and what does not.
await section('the asks in a message', async () => {
  const W = await import(path.join(ROOT, 'lib', 'know-who.mjs'));
  const n = (t) => W.detectAsks(t).length;
  const ASKS = [
    'Should I merge the CSV export fix now?',
    '¿Quieres que despliegue acme-web hoy?',
    'Done with the export.\n\nPending on you:\n- Approve the billing-svc rate limit change\n- Pick a name for the toolbox release',
    'Listo el export. Pendiente de ti: aprobar el cambio de límites en billing-svc.',
    'The deploy waits on your go-ahead for acme-web.',
    'Me falta tu visto bueno para publicar acme-web.',
  ];
  row('asks: a question to him, and what waits on him, in English and Spanish', '1 1 2 1 1 1', ASKS.map(n).join(' '));
  const NOT = [
    'Merged PR #1184; both suite legs are green.',
    'Listo: desplegué acme-web y el suite pasó.',
    'Nothing is waiting on you.',
    'No hay nada pendiente de ti.',
    'The PR is pending its checks; I will merge it when they pass.',
    'The worker asked "should we retry?" and I told it to retry once.',
    'Run `fleet-know who "is it done?"` to see what the memory holds.',
  ];
  row('...and not: a report, a negation, what is pending on something else, a quotation, code', '0 0 0 0 0 0 0', NOT.map(n).join(' '));
  const opts = W.detectAsks('Which export format should acme-web use?\n  1. CSV with semicolons\n  2. Excel');
  row('...a question\'s options are part of it, not asks of their own', '1 yes', `${opts.length} ${yes(/Excel/.test((opts[0] || {}).text || ''))}`);
  row('...and a long message is cut at ten', String(W.MAX_ASKS), n(Array.from({ length: 14 }, (_, i) => `- Should acme-web ship change number ${i + 1} today?`).join('\n')));
  // A task: an ask that tells him to do something, and states no fact (who() holds it to its rows).
  const form = (t) => W.detectAsks(t).map(a => (a.task ? 'task' : 'ask')).join(',') || 'none';
  const TASKS = [
    'Pending on you:\n- Test the Windows installer on your PC',
    'Pending on you: you will need to scan the pairing QR on your phone.',
    'Pendiente de ti:\n- Probar el instalador de Windows en tu PC',
    'Pendiente de ti:\n- Crea los certificados de firma en tu Mac',
    'Te toca escanear el QR de emparejamiento con tu celular.',
  ];
  row('...an ask that tells him to do something is a task, in English and Spanish', 'task task task task task', TASKS.map(form).join(' '));
  const NOT_TASKS = [
    'Should I test the Windows installer on your PC?',
    '¿Pruebo el instalador de Windows en tu PC?',
    'Pending on you:\n- Decide whether acme-web ships the Windows installer',
    'Pendiente de ti:\n- Aprobar el cambio de límites en billing-svc',
    'Pending on you:\n- Create the signing certificates, since you do not have them yet',
    'Pendiente de ti:\n- Crear los certificados de firma, ya que aún no los tienes',
    'Do you already have an Apple developer account? If not, enroll in the program.',
    'Pendiente de ti:\n- acme-web: sigue esperando tu "sí" para el build 111',
  ];
  row('...and not: a question, a decision, a task that states or doubts a fact, a status that reads like an order',
    'ask ask ask ask ask ask ask ask', NOT_TASKS.map(form).join(' '));
});

// ══ the why: what a brief is FOR, kept beside the task ══════════════════════════
await section('the why', () => {
  const B = briefRig('why');
  seed(B);
  const w = (...a) => run(WRITER, a, { home: B.h });
  // Exactly the call fleet-spawn makes, why= and all.
  w('spawn', `fleet=${B.fl}`, 'sock=cf-acme-api', `cwd=${B.wt}`, 'worker=api-fix', 'branch=fix/w1', `worktree=${B.wt}`,
    'task=Re-read the 80 renewals one by one', 'why=the billing report needs per-account values', 'kind=', 'parent=master', 'base=main', 'agent=claude');
  const sp = ofKind(B, 'spawn').pop() || { f: {} };
  row('the why: a spawn stores it with the task', 'the billing report needs per-account values', sp.f.why);
  B.on();
  const c = B.ctxOf(B.start());
  row('...and the lead\'s briefing shows it beside the task', 'yes yes',
    `${yes(/^IN FLIGHT, AND WHY/m.test(c))} ${yes(/^- api-fix: Re-read the 80 renewals one by one — the billing report needs per-account values$/m.test(c))}`);
  const page = kh(B, ['acme-api']).stdout;
  row('...and so does where it stands, on the project\'s page', 'yes', yes(/fix\/w1.*Re-read the 80 renewals one by one — the billing report needs per-account values/.test(page)));
  // fleet-send --why: the newest statement of what the work is for.
  w('purpose', `fleet=${B.fl}`, 'sock=cf-acme-api', `cwd=${B.wt}`, 'worker=api-fix', 'branch=fix/w1', 'why=the auditors asked for the per-account totals');
  const c2 = B.ctxOf(B.start('compact'));
  row('...a later why replaces it', 'yes no', `${yes(/— the auditors asked for the per-account totals$/m.test(c2))} ${yes(/— the billing report needs per-account values$/m.test(c2))}`);
  w('purpose', `fleet=${B.fl}`, 'sock=cf-acme-api', `cwd=${B.wt}`, 'worker=api-fix', 'branch=fix/w1', 'why=');
  row('...and an empty one is not written', '1', ofKind(B, 'purpose').length);
  // Not retroactive: a task with no why reads as it did.
  w('spawn', `fleet=${B.fl}`, 'sock=cf-acme-api', `cwd=${B.wt}`, 'worker=api-docs', 'branch=docs/w2', 'task=Update the export docs', 'why=', 'parent=master');
  const page2 = kh(B, ['acme-api']).stdout;
  row('a task with no why shows as it always did', 'yes no', `${yes(/docs\/w2.*Update the export docs/.test(page2))} ${yes(/Update the export docs —/.test(page2))}`);
  row('...and is not listed as in flight with a why', 'no', yes(/^- api-docs:/m.test(B.ctxOf(B.start('compact')))));
});

// ══ what is over stops reading as current ═════════════════════════════════════
// Two projects of one profile with a checkout each, and a third that holds both folders, as a
// registered home directory does. Every row that says a thing ended stands beside one that did not.
await section('ended work', () => {
  const H = path.join(DIR, 'ended'), FL = path.join(H, '.claude', 'fleet'), cfg = path.join(H, '.config', 'ghostfleet');
  for (const d of [FL, cfg]) fs.mkdirSync(d, { recursive: true });
  const at = (n) => path.join(H, 'code', n);
  for (const n of ['acme-api', 'acme-web']) {
    fs.mkdirSync(at(n), { recursive: true });
    spawnSync('git', ['-C', at(n), 'init', '-q']);
    spawnSync('git', ['-C', at(n), 'remote', 'add', 'origin', `git@github.com:acme/${n}.git`]);
  }
  fs.writeFileSync(path.join(cfg, 'projects'), `toolbox\t${H}\twork\nacme-api\t${at('acme-api')}\twork\nacme-web\t${at('acme-web')}\twork\n`);
  fs.mkdirSync(at('acme-api-live'));
  const repo = 'acme/acme-api';
  let t = Date.now() - 3600_000;
  const put = (kind, f, project = 'acme-api', src = { via: 'test' }) =>
    run('node', ['--input-type=module', '-e', `const K = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know.mjs'))});
      K.record(${JSON.stringify(kind)}, ${JSON.stringify(f)}, ${JSON.stringify({ fleetDir: FL, project, t: (t += 1000), src })});`], { home: H });
  const open = (number, branch, project) => put('turn.end', { branch, repo, status: 'working', prs: [{ op: 'open', repo, number, branch }] }, project, { via: 'hook', session: `s${number}`, slot: `w${number}` });
  const spawned = (worker, branch, wt) => put('spawn', { worker, branch, repo, worktree: at(wt), task: `task of ${worker}` });
  const page = (name = 'acme-api') => { const r = run('node', [KNOW, 'brief', name, '--json', '--no-sync'], { home: H }); try { return JSON.parse(r.stdout); } catch { return {}; } };
  const openNums = (name) => (page(name).openPrs || []).map(p => p.number).sort().join(',');
  const branchNames = () => (page().branches || []).map(b => b.name).sort().join(',');

  open(1, 'fix/one'); open(2, 'fix/two'); open(3, 'fix/three');
  put('pr.merge', { repo, number: 1, branch: 'fix/one' }, 'toolbox');
  put('pr.close', { repo, number: 2, branch: 'fix/two' }, 'toolbox');
  put('pr.merge', { repo: 'acme/acme-web', number: 3, branch: 'fix/three' }, 'toolbox');
  row('a merge or close filed under another project ends the PR; another repo\'s same number does not', '3', openNums());
  open(4, 'fix/four'); put('pr.merge', { repo, number: 4, branch: 'fix/four' }, 'toolbox'); open(4, 'fix/four');
  row('...a turn that ends after the merge does not open it again', '3', openNums());
  put('pr.open', { repo, number: 5, branch: 'fix/five' }, 'toolbox');
  row('an open PR filed under another project is on its repo\'s page, and not on another repo\'s', '3,5 ', `${openNums()} ${openNums('acme-web')}`);

  spawned('live', 'fix/live', 'acme-api-live');
  spawned('gone', 'fix/gone', 'acme-api-gone');
  spawned('unseen', 'fix/unseen', 'unmounted/acme-api-x');
  spawned('master', 'HEAD', 'acme-api');
  spawned('merged', 'fix/merged', 'acme-api-live');
  put('pr.open', { repo, number: 6, branch: 'fix/merged' }); put('pr.merge', { repo, number: 6, branch: 'fix/merged' }, 'toolbox');
  put('pr.open', { repo, number: 7, branch: 'fix/again' }); put('pr.merge', { repo, number: 7, branch: 'fix/again' });
  spawned('again', 'fix/again', 'acme-api-live');
  // live stays; gone folder, detached HEAD and merged PR go; a folder nobody can look for stays,
  // and so does a branch name spawned again after its last PR merged
  row('a branch ends with its worktree or its PR, and no sooner', 'fix/again,fix/live,fix/unseen', branchNames());

  // the writer: from a folder no repo's project holds, on a first cache, for a PR a turn opened
  open(8, 'fix/eight');
  const cache = path.join(FL, 'prs.acme_acme-api');
  fs.writeFileSync(cache, 'fix/eight\x1f8\x1fMERGED\nold/history\x1f9\x1fMERGED\n');
  run(WRITER, ['prs', `fleet=${FL}`, 'sock=cf-toolbox', `repo=${repo}`, `new=${cache}`, `cwd=${H}`], { home: H, input: '' });
  const merged = lines(path.join(FL, K.LOG)).filter(e => e.kind === 'pr.merge' && [8, 9].includes(e.f.number));
  row('fleet-merged: a PR the memory holds open ends, filed under its repo\'s project; history it never saw is not news',
    '8:acme-api:cf-acme-api', merged.map(e => `${e.f.number}:${e.project}:${e.src.sock}`).join(' '));
});

// ══ the graph is no session record: where it lives, and where it used to ═══════════════════
// Every `*.json` directly in a fleet dir is read as a session record, by some forty readers on
// the status path. The graph sat there as know.graph.json and grew with the log, so at 54 MB
// each status read spent 1.38 s parsing it where the records alone took 0.036 s. It lives in a
// folder now, and a read moves one it finds at the old path: as the same file, so the graph a
// fleet already had is kept rather than folded again from the log.
await section('the graph lives outside the records', () => {
  const X = newHome('graph-home');
  const t0 = Date.now() - 60_000;
  for (let i = 0; i < 5; i++) K.append(X.fl, K.makeEvent({ ...onApi(X, t0 + i), kind: 'pr.open', machine: 'laptop', profile: 'work', project: 'acme-api', f: { repo: 'acme/acme-api', number: 40 + i, branch: `fix/g${i}` } }));
  const legacy = path.join(X.fl, 'know.graph.json'); // the old path, spelled out: it is history, not a setting
  const first = K.snapshot(X.fl, { now: t0 + 30_000 });
  row('a read writes the graph into a folder of its own, not at the top of the fleet dir',
    'know/graph.json no', `${path.relative(X.fl, X.snap)} ${yes(fs.existsSync(legacy))}`);
  row('...where it is the graph', 'yes', yes(fs.existsSync(X.snap) && Object.keys(first.graph.edges).length > 0));

  // A fleet dir as the code before the move left it: the same graph at the old path, nothing at the new.
  fs.renameSync(X.snap, legacy);
  fs.rmSync(path.dirname(X.snap), { recursive: true, force: true });
  const ino = fs.statSync(legacy).ino, built = first.built;
  const moved = K.snapshot(X.fl, { now: t0 + 40_000 });
  row('a graph at the old path is moved out of the records on the next read', 'no yes', `${yes(fs.existsSync(legacy))} ${yes(fs.existsSync(X.snap))}`);
  row('...as the same file, not one folded again from the log', `${ino} ${built}`, `${fs.statSync(X.snap).ino} ${moved.built}`);
  row('...and it answers as it did', 'yes', yes(K.sameGraph(first.graph, moved.graph)));

  // Code that still runs the old module (a server started before the deploy) writes the old path
  // again. The new path already has the graph, so the next read takes the copy out.
  fs.writeFileSync(legacy, JSON.stringify({ ...first, built: 1 }));
  const before = fs.readFileSync(X.snap, 'utf8');
  K.snapshot(X.fl, { now: t0 + 50_000 });
  row('a copy an old writer leaves at the old path is removed, and the graph in the folder kept', 'no yes',
    `${yes(fs.existsSync(legacy))} ${yes(fs.readFileSync(X.snap, 'utf8') === before)}`);
  fs.writeFileSync(legacy, '{}');
  K.loadSnapshot(X.fl);
  row('...by a bare load as well', 'no', yes(fs.existsSync(legacy)));
  fs.writeFileSync(legacy, '{}');
  K.snapshot(X.fl, { save: false, now: t0 + 50_000 });
  row('...and by a read that saves nothing, since leaving it there costs every record reader its parse', 'no', yes(fs.existsSync(legacy)));

  // A purge is for text that must not stay on the disk, and a copy at the old path holds it too.
  // The rebuild after the purge would move that copy into place and overwrite it; the purge also
  // deletes it first, so a rebuild that fails part way does not leave the text behind.
  const leak = 'leaked-token-shape-for-the-purge';
  const ev = K.makeEvent({ ...onApi(X, t0 + 10), kind: 'prompt', machine: 'laptop', profile: 'work', project: 'acme-api', f: { text: leak } });
  K.append(X.fl, ev);
  K.snapshot(X.fl, { now: t0 + 50_000 });
  fs.copyFileSync(X.snap, legacy);
  row('...a copy that holds the text the purge is for', 'yes', yes(fs.readFileSync(legacy, 'utf8').includes(leak)));
  const p = probe(X, `return K.forget(${JSON.stringify(ev.id)}, { purge: true }).ok;`);
  row('forget --purge removes the copy at the old path too', 'true no no',
    `${p} ${yes(fs.existsSync(legacy))} ${yes(fs.readFileSync(X.snap, 'utf8').includes(leak))}`);
});

// ══ nothing but a session record lands where the records are read ═══════════════════════════
// The same mistake, caught the next time rather than measured: every fleet dir this file's
// writers used (the hook, fleet-spawn/ack/stop, the ledger, fleet-merged, the reads), each
// `*.json` directly in it must be a session record — `<session_id>.json` holding that
// session_id. Three small files from before this rule are named rather than moved (each
// a handful of bytes, read by live account and model/agent switching, so moving them is its own
// change): accounts.json, and a slot's settings-backup, settings-before and convs. Anything else
// belongs in a folder of its own, as know/, ports/ and know-peers/ already do.
await section('the fleet dir holds records', () => {
  const LEGACY = /^(accounts|[^/]+\.(settings-backup|settings-before|convs))\.json$/;
  const dirs = [];
  const walk = (d, depth) => {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.name === 'fleet' && /^\.claude/.test(path.basename(d))) dirs.push(p);
      else if (depth < 6) walk(p, depth + 1);
    }
  };
  walk(DIR, 0);
  let records = 0, graphs = 0; const bad = [];
  for (const d of dirs) {
    if (fs.existsSync(path.join(d, K.SNAP))) graphs++;
    for (const n of fs.readdirSync(d)) {
      if (!n.endsWith('.json') || n.startsWith('.')) continue;
      let j = null; try { j = JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')); } catch {}
      if (j && typeof j === 'object' && typeof j.session_id === 'string' && `${j.session_id}.json` === n) records++;
      else if (!LEGACY.test(n)) bad.push(`${path.relative(DIR, d)}/${n}`);
    }
  }
  row('the sweep reached fleet dirs that hold session records and a graph', 'yes yes', `${yes(records > 0)} ${yes(graphs > 0)}`);
  row('every *.json directly in a fleet dir is a session record', 'none', bad.join(' ') || 'none');
});

for (const r of rows) process.stdout.write(r.join('\x1f') + '\n');
