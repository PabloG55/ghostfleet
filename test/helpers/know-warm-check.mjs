#!/usr/bin/env node
// test/helpers/know-warm-check.mjs <dir> — the warm model (lib/know-warm.mjs), on the stub embedder.
//
// Prints one row per check, `name \x1f want \x1f got`, for test/run.sh to assert. The recall and
// the look-first check ask a warm process for rows BY MEANING and never load a model themselves;
// each guarantee that makes that safe in a hook is a row here beside its opposite:
//   1. warm, a row that shares no word with the question is found by its meaning, by both callers
//   2. cold, the caller answers by words and starts one in the background, at no cost to its budget
//   3. a warm process that never answers holds nobody up
//   4. it leaves when idle, and takes its socket with it
//   5. two that start at once leave one
//   6. what it serves goes through the reader's lens after ranking, as words do (#315)
//   7. switched off, nothing ever starts
// The stub (lib/semantic.mjs stubEmbedder) maps words to concepts, so "factura" can mean "invoice"
// without a model, and each case below is a trio of concepts no other case uses.
//
// Every warm process this starts is registered in $TMUX_TMPDIR/serve.pids, so the suite's sweep
// reaps it if this is killed, and it is stopped here by its pid on the way out. Never by a pattern.
import './reap.mjs';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = fs.realpathSync(process.argv[2]);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REG = process.env.TMUX_TMPDIR ? path.join(process.env.TMUX_TMPDIR, 'serve.pids') : '';
for (const k of Object.keys(process.env)) if (/^(CLAUDE_FLEET_|CLAUDE_CONFIG_DIR$|CLAUDECODE$|GHOSTFLEET_)/.test(k)) delete process.env[k];
const H = path.join(DIR, 'h');
process.env.HOME = H;
const K = await import(path.join(ROOT, 'lib', 'know.mjs'));
const W = await import(path.join(ROOT, 'lib', 'know-warm.mjs'));
const Sem = await import(path.join(ROOT, 'lib', 'semantic.mjs'));

const rows = [];
const row = (name, want, got) => rows.push([name, String(want), String(got)]);
const yes = (b) => (b ? 'yes' : 'no');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 15000, step = 100) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v || Date.now() > end) return v; await sleep(step); } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// ── the fixture ────────────────────────────────────────────────────────────
// Three profiles: personal (the reader's), side (another account), and work (never indexed).
const PL = path.join(H, '.claude-personal', 'fleet'), SL = path.join(H, '.claude-side', 'fleet'), WL = path.join(H, '.claude', 'fleet');
for (const d of [PL, SL, WL, path.join(H, '.config', 'ghostfleet')]) fs.mkdirSync(d, { recursive: true });
const SRC = path.join(H, 'src');
fs.writeFileSync(path.join(H, '.config', 'ghostfleet', 'projects'),
  ['acme-api', 'acme-web', 'toolbox', 'scratch'].map(n => `${n}\t${SRC}/${n}\tpersonal`).join('\n') + `\nbilling-svc\t${SRC}/billing-svc\tside\n`);
for (const n of ['acme-api', 'acme-web', 'toolbox', 'scratch', 'billing-svc']) fs.mkdirSync(path.join(SRC, n), { recursive: true });
const SW = path.join(H, 'switches');
fs.mkdirSync(SW);
const switchOn = (on) => (on ? fs.writeFileSync(path.join(SW, 'know-warm.enabled'), 'on\n') : fs.rmSync(path.join(SW, 'know-warm.enabled'), { force: true }));
const SYN = path.join(H, 'syn.json');
fs.writeFileSync(SYN, JSON.stringify({
  // 1: drawing the bill as a document
  dibuja: 'draw', renderer: 'draw', factura: 'bill', invoice: 'bill', documento: 'doc', pdf: 'doc',
  // 2: who signs the payroll (the row says "salary", which makes it sensitive)
  nomina: 'payroll', salary: 'payroll', firma: 'sign', signer: 'sign', aprueba: 'approve', approver: 'approve',
  // 3: a sealed project's rocket
  cohete: 'rocket', launcher: 'rocket', luna: 'moon', lunar: 'moon', orbita: 'orbit', trajectory: 'orbit',
  // 4: another account's garden
  jardin: 'garden', yard: 'garden', riego: 'water', sprinkler: 'water', flores: 'flower', blossoms: 'flower',
  // 6: the work profile's whale, and its twin in a personal project
  ballena: 'whale', cetacean: 'whale', oceano: 'ocean', seawater: 'ocean', marea: 'tide', surge: 'tide',
  // 1: a map line, reached by meaning when no word of the question is in the log
  telescopio: 'telescope', ocular: 'eyepiece', lente: 'lens',
}));
const T0 = Date.now() - 2 * 86400e3;
let tick = 0;
const OWNER = { via: 'fleet-know', by: 'terminal' };
const rec = (fleetDir, project, sock, kind, f, src = OWNER) => K.record(kind, f, { fleetDir, project, sock, t: T0 + ++tick * 1000, rec: T0 + tick * 1000, src });
const P = (name) => `cf-personal-${name}`;
// The ordinary traffic that makes a word rare, sharing nothing with the cases.
for (let i = 0; i < 30; i++) rec(PL, 'acme-api', P('acme-api'), 'turn.end', { status: 'done', said: `Ran the suite on branch fix/n${i}: green, ${i % 7} files touched` }, { via: 'hook', session: `s-n${i}`, slot: `api-n${i % 5}` });
const ledger = rec(PL, 'acme-web', P('acme-web'), 'decision', { text: 'The quarterly ledger closes on Fridays', source: 'stated' });
const drawn = rec(PL, 'acme-web', P('acme-web'), 'decision', { text: 'Invoice renderer pdf', source: 'stated' });
// The lead's own words about it, in its own project: what it said is never evidence of an answer.
const echo = rec(PL, 'acme-api', P('acme-api'), 'turn.end', { status: 'done', said: 'Invoice renderer pdf' }, { via: 'hook', session: 's-lead', slot: 'master' });
const payroll = rec(PL, 'acme-web', P('acme-web'), 'decision', { text: 'Salary signer approver', source: 'stated' });
const rocket = rec(PL, 'scratch', P('scratch'), 'decision', { text: 'Launcher lunar trajectory', source: 'stated' });
const garden = rec(SL, 'billing-svc', 'cf-side-billing-svc', 'decision', { text: 'Yard sprinkler blossoms', source: 'stated' });
const whaleW = rec(WL, 'acme-api', 'cf-acme-api', 'decision', { text: 'Cetacean seawater surge', source: 'stated' });
const whaleP = rec(PL, 'toolbox', P('toolbox'), 'decision', { text: 'Cetacean seawater surge, again', source: 'stated' });
// What two other projects say they know: one line close in meaning to Q.scope, one only near it.
// Neither is a row the recall ranks, and no word of the question is anywhere in the log, so
// they are reached by meaning or not at all.
const scopeK = rec(PL, 'toolbox', P('toolbox'), 'project.knows', { text: 'Telescope eyepiece lens' });
const scopeN = rec(PL, 'acme-web', P('acme-web'), 'project.knows', { text: 'Telescope eyepiece, tripod mount, dome shutter, star charts' });
const sealScratch = (on) => (on ? fs.writeFileSync(path.join(PL, `${P('scratch')}.know`), 'sealed\n') : fs.rmSync(path.join(PL, `${P('scratch')}.know`), { force: true }));
const shareSide = (on) => (on ? fs.writeFileSync(path.join(SL, 'know.share'), 'personal\n') : fs.rmSync(path.join(SL, 'know.share'), { force: true }));
sealScratch(true);

const Q = {
  drawn: '¿Dibuja la factura en documento?',
  payroll: '¿La nómina firma y aprueba?',
  rocket: '¿Cohete, luna y órbita?',
  garden: '¿Jardín, riego y flores?',
  whale: '¿Ballena, océano y marea?',
  ledger: 'When does the quarterly ledger close?',
  scope: '¿Telescopio, ocular y lente?',
};

// ── driving the real commands ──────────────────────────────────────────────
// Each warm process is the cache dir's: a case that needs its own gets its own.
const cacheOf = (name) => path.join(DIR, name);
const envOf = (cache, more = {}) => ({
  PATH: process.env.PATH, HOME: H, LANG: process.env.LANG || 'C.UTF-8', TMPDIR: process.env.TMPDIR || '/tmp',
  CLAUDE_FLEET_EXPERIMENTAL_DIR: SW, CLAUDE_FLEET_SEMANTIC_STUB: SYN, CLAUDE_FLEET_SEMANTIC_CACHE: cache,
  CLAUDE_FLEET_SEMANTIC_HOME: path.join(H, 'no-runtime'),
  // Work named on purpose: the scope refuses it, and row 6 proves it is never read anyway.
  CLAUDE_FLEET_SEMANTIC_PROFILES: 'personal,side,work',
  CLAUDE_FLEET_WARM_PAUSE_MS: '50', CLAUDE_FLEET_WARM_LOAD_MAX: '1000', CLAUDE_FLEET_WARM_IDLE_MIN: '10',
  // Correctness rows, not timing ones: a loaded runner's node start must not decide them. The
  // budget rows set their own.
  CLAUDE_FLEET_WARM_DEADLINE_MS: '8000', CLAUDE_FLEET_WARM_LATEST_MS: '20000',
  ...more,
});
let sessions = 0;
const timed = (cmd, args, env, input) => { const t = Date.now(); const r = spawnSync(cmd, args, { encoding: 'utf8', env, input, timeout: 60000 }); return { ...r, ms: Date.now() - t }; };
// The recall, as the hook runs it for a lead: the first line is JSON, the rest is the context.
function recall(prompt, env, { agent = 'claude' } = {}) {
  const r = timed(process.execPath, [path.join(ROOT, 'bin', 'fleet-know-event.mjs'), 'recall', `fleet=${PL}`, `sock=${P('acme-api')}`, 'slot=master', `session=s-r${++sessions}`, `agent=${agent}`], env, prompt);
  const nl = r.stdout.indexOf('\n');
  let head = {};
  try { head = JSON.parse(nl < 0 ? r.stdout : r.stdout.slice(0, nl)); } catch {}
  return { ...head, text: nl < 0 ? '' : r.stdout.slice(nl + 1), ms: r.ms, status: r.status, err: r.stderr };
}
// The look-first check on an AskUserQuestion, as the guard runs it: a denial is a block.
function lookFirst(question, env, { agent = 'claude' } = {}) {
  const r = timed(process.execPath, [path.join(ROOT, 'bin', 'fleet-know-lookfirst.mjs'), 'ask', `fleet=${PL}`, `sock=${P('acme-api')}`, `session=s-l${++sessions}`, `agent=${agent}`],
    { ...env, CLAUDE_FLEET_LOOKFIRST_DEBUG: '1' }, JSON.stringify({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question }] } }));
  let reason = '';
  try { reason = JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason || ''; } catch {}
  const why = (r.stderr.match(/^lookfirst: (.*)$/m) || [])[1] || '';
  return { block: !!reason, reason, why, warm: (why.match(/by meaning: (\w+)/) || [])[1] || (reason ? '' : 'off'), ms: r.ms };
}
// `fleet-know who`, run by hand by a lead: its JSON.
function whoCmd(question, env) {
  const r = timed(process.execPath, [path.join(ROOT, 'bin', 'fleet-know.mjs'), 'who', '--json', question],
    { ...env, CLAUDE_FLEET_DIR: PL, CLAUDE_FLEET_SOCK: P('acme-api'), CLAUDE_FLEET_AGENT: 'claude' });
  try { return JSON.parse(r.stdout); } catch { return { err: r.stderr || r.stdout }; }
}
const started = new Set(), ours = new Set();
const register = (pid) => { if (!pid || started.has(pid)) return; started.add(pid); if (REG) try { fs.appendFileSync(REG, `${pid}\n`); } catch {} };
// Every warm process whose argv names this folder: read from ps, to count them, never to kill.
const daemonsIn = (warmDir) => {
  const out = spawnSync('ps', ['-A', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8' }).stdout || '';
  return out.split('\n').map(l => l.trim().match(/^(\d+)\s+(.*)$/)).filter(m => m && m[2].includes('know-warm-daemon.mjs') && m[2].endsWith(` ${warmDir}`)).map(m => Number(m[1]));
};
// Up, listening, and done embedding what the logs hold.
async function warmUp(env) {
  W.launch(env);
  const ready = await until(() => { const s = W.status(env); if (s.pid) register(s.pid); return s.alive && s.sock && s.vectors > 0 && s.pending === 0 && s; }, 30000);
  return ready || W.status(env);
}

try {
  // ══ 1 and 6: warm, and through the lens ═══════════════════════════════════
  const C1 = cacheOf('c1'), E1 = envOf(C1);
  switchOn(false);
  const offRc = recall(Q.drawn, E1), offLf = lookFirst(Q.drawn, E1);
  const offWho = whoCmd(Q.scope, E1), offLfMap = lookFirst(Q.scope, E1);
  switchOn(true);
  const s1 = await warmUp(E1);
  row('warm: the process comes up, embeds the logs, and says so in its pid file', 'yes yes yes', `${yes(s1.alive)} ${yes(s1.sock)} ${yes(s1.vectors > 0 && s1.pending === 0)}`);
  const rc1 = recall(Q.drawn, E1), lf1 = lookFirst(Q.drawn, E1);
  row('warm: a question sharing no word with a decision finds it by meaning, in the recall', 'off no answered yes',
    `${offRc.warm} ${yes((offRc.ids || []).includes(drawn.id))} ${rc1.warm} ${yes((rc1.meant || []).includes(drawn.id) && rc1.text.includes(drawn.id))}`);
  row('...and in the look-first check, which stops the question with it', 'no answered yes yes',
    `${yes(offLf.block)} ${lf1.warm || (lf1.block ? 'answered' : lf1.why)} ${yes(lf1.block)} ${yes(lf1.reason.includes(drawn.id))}`);
  row('...but never the lead\'s own words about it, by meaning either', 'no no',
    `${yes(rc1.text.includes(echo.id))} ${yes(lf1.reason.includes(echo.id))}`);
  // No word of the question is in the log: nothing matches by words, and no row comes close.
  // What the ask means still reaches the map, which is all there is to go on.
  const who1 = whoCmd(Q.scope, E1), lfMap = lookFirst(Q.scope, E1);
  const names = (l) => (l || []).map(m => m.name).join(',') || '-';
  row('warm: a question no word of which is in the log reaches a map line by meaning (fleet-know who, look-first)', 'no - no yes toolbox yes',
    `${yes(offWho.found)} ${names(offWho.map)} ${yes(offLfMap.block)} ${yes(who1.found)} ${names(who1.map)} ${yes(lfMap.block && lfMap.reason.includes('toolbox'))}`);
  row('...and `fleet-know who` lists the line only near it as a hint, not as found', '- acme-web',
    `${names(offWho.hints)} ${names(who1.hints)}`);

  // 6. Privacy, through the meaning path: each case beside the opposite that shows the row.
  const rc2 = recall(Q.payroll, E1), lf2 = lookFirst(Q.payroll, E1);
  row('privacy: a sensitive row of another project, found by meaning, shows only as a count', 'no yes no yes',
    `${yes(rc2.text.includes(payroll.id) || /Salary/.test(rc2.text))} ${yes(/1 private row in acme-web/.test(rc2.text))} ${yes(lf2.reason.includes(payroll.id) || /Salary/.test(lf2.reason))} ${yes(/1 private row in acme-web/.test(lf2.reason))}`);
  const rc2v = recall(Q.payroll, E1, { agent: 'codex' }), lf2v = lookFirst(Q.payroll, E1, { agent: 'codex' });
  const rc1v = recall(Q.drawn, E1, { agent: 'codex' });
  row('...and to a lead on another vendor\'s agent, not even the count, while a plain row still shows', 'no no no yes',
    `${yes(/private row|Salary/.test(rc2v.text))} ${yes(/private row|Salary/.test(lf2v.reason))} ${yes(lf2v.block)} ${yes(rc1v.text.includes(drawn.id))}`);
  const rc3 = recall(Q.rocket, E1), lf3 = lookFirst(Q.rocket, E1);
  sealScratch(false);
  const rc3o = recall(Q.rocket, E1), lf3o = lookFirst(Q.rocket, E1);
  sealScratch(true);
  row('privacy: a sealed project gives nothing by meaning, not even a count; unsealed, the same row shows', 'no no yes yes',
    `${yes(rc3.text.includes(rocket.id) || /scratch/.test(rc3.text + lf3.reason))} ${yes(lf3.block)} ${yes(rc3o.text.includes(rocket.id))} ${yes(lf3o.reason.includes(rocket.id))}`);
  const rc4 = recall(Q.garden, E1), lf4 = lookFirst(Q.garden, E1);
  shareSide(true);
  const rc4s = recall(Q.garden, E1), lf4s = lookFirst(Q.garden, E1);
  shareSide(false);
  row('privacy: another profile gives nothing by meaning; once it shares with this one, the row shows', 'no no yes yes',
    `${yes(rc4.text.includes(garden.id) || /billing-svc/.test(rc4.text + lf4.reason))} ${yes(lf4.block)} ${yes(rc4s.text.includes(garden.id))} ${yes(lf4s.reason.includes(garden.id))}`);
  // The work profile: asked for by name in the scope, and still never opened.
  const c = W.client({ env: E1, deadline: 8000, latest: Infinity });
  const a = c && !c.cold ? c.ask([Q.whale]) : null;
  const ans = a ? a.result() : null;
  if (a) a.close();
  const ids = ans ? ans.r[0].hits.flatMap(([, evs]) => evs.map(x => x[0])) : [];
  const files = ans ? ans.files : [];
  row('privacy: the work profile\'s log is never read, even named in the scope; the same text in a personal project is found', 'yes no no yes',
    `${yes(!!ans)} ${yes(files.some(f => f.startsWith(WL + path.sep)))} ${yes(ids.includes(whaleW.id))} ${yes(ids.includes(whaleP.id))}`);
  // By the hash the index keys a text by (lib/know-semantic.mjs memoryItems): the work row's text is
  // one no personal project holds, so its hash is in the index only if the work log was read.
  const hashes = (() => { try { return new Set(JSON.parse(fs.readFileSync(path.join(C1, 'know', 'vectors.json'), 'utf8')).hashes); } catch { return new Set(); } })();
  const hashOf = (e) => Sem.sha(`${e.project}\n${e.f.text}`);
  row('...and the index holds a vector for the personal row, the other account\'s, and none for the work row', 'yes yes no',
    `${yes(hashes.has(hashOf(whaleP)))} ${yes(hashes.has(hashOf(garden)))} ${yes(hashes.has(hashOf(whaleW)))}`);

  // ══ 2: cold ═══════════════════════════════════════════════════════════════
  // Nothing listening: the caller answers by words, and starts one without waiting for it.
  const C2 = cacheOf('c2'), E2 = envOf(C2);
  const t2 = process.hrtime.bigint();
  const cl = W.client({ env: E2 });
  const clientMs = Number(process.hrtime.bigint() - t2) / 1e6;
  // About 1 ms here. A stub warm process listens about 60 ms after its start, so a client that
  // waited for the one it started would cost at least that.
  row('cold: asking for a client starts one, and costs the caller a few ms (spawn included)', 'yes yes',
    `${yes(cl && cl.cold)} ${clientMs < 30 ? 'yes' : `no: ${clientMs.toFixed(1)} ms`}`);
  const up2 = await until(() => { const p = daemonsIn(path.join(C2, 'warm')); p.forEach(register); return p.length > 0; }, 15000);
  row('...and that start is a warm process, running on its own', 'yes', yes(up2));
  const s2 = await warmUp(E2);
  W.stop(E2);
  await until(() => !alive(s2.pid), 10000);
  // Through the real recall, on a cold machine: a fresh cache, so the first call finds nothing up.
  const C2b = cacheOf('c2b'), E2b = envOf(C2b, { CLAUDE_FLEET_WARM_DEADLINE_MS: '400', CLAUDE_FLEET_WARM_LATEST_MS: '750' });
  // Each timing beside the same call by words alone, made just before: what this adds is the
  // question, not how fast the runner starts node.
  const NOSW = path.join(H, 'no-switches');
  const byWords = (f, q, env) => f(q, { ...env, CLAUDE_FLEET_EXPERIMENTAL_DIR: NOSW });
  const within = (r, base, ms) => (r.ms - base.ms < ms ? 'yes' : `no: ${r.ms} ms against ${base.ms} by words`);
  const rcBase = byWords(recall, Q.ledger, E2b);
  const rcCold = recall(Q.ledger, E2b);
  const up2b = await until(() => { const p = daemonsIn(path.join(C2b, 'warm')); p.forEach(register); return p.length > 0; }, 15000);
  row('cold: the recall answers by words, inside its budget, and a start was launched', 'cold yes yes yes',
    `${rcCold.warm} ${yes((rcCold.ids || []).includes(ledger.id))} ${within(rcCold, rcBase, 300)} ${yes(up2b)}`);
  const E2c = envOf(cacheOf('c2c'), { CLAUDE_FLEET_WARM_DEADLINE_MS: '400', CLAUDE_FLEET_WARM_LATEST_MS: '750' });
  const lfBase = byWords(lookFirst, Q.drawn, E2c);
  const lfCold = lookFirst(Q.drawn, E2c);
  const up2c = await until(() => { const p = daemonsIn(path.join(cacheOf('c2c'), 'warm')); p.forEach(register); return p.length > 0; }, 15000);
  row('...and so does the look-first check: no block by meaning yet, inside its budget, a start launched', 'cold no yes yes',
    `${lfCold.warm} ${yes(lfCold.block)} ${within(lfCold, lfBase, 300)} ${yes(up2c)}`);

  // ══ 3: a warm process that never answers ══════════════════════════════════
  // A listener on the socket that takes the question and says nothing, in a process of its own.
  const C3 = cacheOf('c3'), E3 = envOf(C3, { CLAUDE_FLEET_WARM_DEADLINE_MS: '400', CLAUDE_FLEET_WARM_LATEST_MS: '750' });
  const wd3 = path.join(C3, 'warm');
  fs.mkdirSync(wd3, { recursive: true, mode: 0o700 });
  const hung = spawn(process.execPath, ['-e', `require('net').createServer(c => { c.on('data', () => {}); }).listen(${JSON.stringify(path.join(wd3, 'sock'))}); setTimeout(() => {}, 600000);`], { stdio: 'ignore' });
  register(hung.pid); ours.add(hung.pid);
  await until(() => fs.existsSync(path.join(wd3, 'sock')), 5000);
  // A start file from just now, so the hung one is not "replaced" under the rows.
  fs.writeFileSync(path.join(wd3, 'start'), `${Date.now()}\n`);
  // The deadline is 400 ms from the ask, and never past 750 ms of the process's life.
  const base3 = byWords(recall, Q.ledger, E3);
  const rcHung = recall(Q.ledger, E3);
  row('hung: the recall still answers by words, inside its budget', 'unanswered yes yes',
    `${rcHung.warm} ${yes((rcHung.ids || []).includes(ledger.id))} ${within(rcHung, base3, 750)}`);
  row('...and says so, so the next minute\'s callers do not ask it', 'yes off', `${yes(fs.existsSync(path.join(wd3, 'slow')))} ${recall(Q.ledger, E3).warm}`);
  fs.rmSync(path.join(wd3, 'slow'), { force: true });
  const lfBase3 = byWords(lookFirst, Q.drawn, E3);
  const lfHung = lookFirst(Q.drawn, E3);
  row('...and so does the look-first check', 'unanswered no yes', `${lfHung.warm} ${yes(lfHung.block)} ${within(lfHung, lfBase3, 750)}`);
  try { process.kill(hung.pid, 'SIGTERM'); } catch {}

  // ══ 4: idle exit ══════════════════════════════════════════════════════════
  const C4 = cacheOf('c4'), E4 = envOf(C4, { CLAUDE_FLEET_WARM_IDLE_MIN: '0.04' });
  const s4 = await warmUp(E4);
  const sock4 = path.join(C4, 'warm', 'sock');
  row('idle: up and listening', 'yes yes', `${yes(s4.alive)} ${yes(fs.existsSync(sock4))}`);
  const gone = await until(() => !alive(s4.pid), 20000, 200);
  row('...and after its idle minutes it leaves, and takes its socket and pid file with it', 'yes no no',
    `${yes(gone)} ${yes(fs.existsSync(sock4))} ${yes(fs.existsSync(path.join(C4, 'warm', 'pid')))}`);

  // ══ 5: two at once ════════════════════════════════════════════════════════
  const C5 = cacheOf('c5'), E5 = envOf(C5);
  const wd5 = path.join(C5, 'warm');
  fs.mkdirSync(wd5, { recursive: true, mode: 0o700 });
  const three = [0, 1, 2].map(() => spawn(process.execPath, ['--no-warnings', W.DAEMON, wd5], { stdio: 'ignore', cwd: wd5, env: W.daemonEnv(E5), detached: true }));
  three.forEach(ch => register(ch.pid));
  await until(() => W.status(E5).alive && fs.existsSync(path.join(wd5, 'sock')), 15000);
  await until(() => three.filter(ch => alive(ch.pid)).length <= 1, 10000, 200);
  const live5 = three.filter(ch => alive(ch.pid)).map(ch => ch.pid);
  row('one at a time: three started in the same instant leave one, the one the pid file names', '1 yes',
    `${live5.length} ${yes(live5.length === 1 && W.status(E5).pid === live5[0])}`);
  // ...and one started while that one is up: the starts above meet in the same instant, where a
  // second bind fails on its own; this is the start that only the lock stops, the one that would
  // otherwise take the socket from under a warm process that is answering.
  const keeper = live5[0];
  const late = spawn(process.execPath, ['--no-warnings', W.DAEMON, wd5], { stdio: 'ignore', cwd: wd5, env: W.daemonEnv(E5), detached: true });
  register(late.pid);
  await until(() => !alive(late.pid), 3000, 100);
  row('...and one started while it runs leaves, and the first keeps its socket and pid file', 'no yes yes',
    `${yes(alive(late.pid))} ${yes(alive(keeper))} ${yes(W.status(E5).pid === keeper && fs.existsSync(path.join(wd5, 'sock')))}`);
  // ...and two callers starting one at once, the way two hooks would.
  const C5b = cacheOf('c5b'), E5b = envOf(C5b);
  const starter = `const W = await import(${JSON.stringify(path.join(ROOT, 'lib', 'know-warm.mjs'))}); W.launch(process.env);`;
  const two = [0, 1].map(() => spawn(process.execPath, ['--input-type=module', '-e', starter], { stdio: 'ignore', env: E5b }));
  await Promise.all(two.map(ch => new Promise(r => ch.on('exit', r))));
  await until(() => W.status(E5b).alive, 15000);
  await sleep(1500);
  const live5b = daemonsIn(path.join(C5b, 'warm'));
  live5b.forEach(register);
  row('...and two hooks starting one at once leave one', '1', live5b.length);

  // ══ 7: switched off ═══════════════════════════════════════════════════════
  switchOn(false);
  const C7 = cacheOf('c7'), E7 = envOf(C7);
  const rc7 = recall(Q.drawn, E7), lf7 = lookFirst(Q.drawn, E7);
  const cl7 = W.client({ env: E7 });
  await sleep(1500);
  row('off: the recall, the look-first check and a client start nothing, and answer by words', 'off off null no no 0',
    `${rc7.warm} ${lf7.warm} ${cl7} ${yes(fs.existsSync(path.join(C7, 'warm')))} ${yes(lf7.block)} ${daemonsIn(path.join(C7, 'warm')).length}`);
  switchOn(true);
  const C7k = cacheOf('c7k'), E7k = envOf(C7k, { CLAUDE_FLEET_KNOW: 'off' });
  W.client({ env: E7k }); W.launch(E7k);
  await sleep(1000);
  row('...and with the memory itself switched off, nothing starts either', 'no 0', `${yes(fs.existsSync(path.join(C7k, 'warm', 'start')))} ${daemonsIn(path.join(C7k, 'warm')).length}`);
  const C7o = cacheOf('c7o'), E7o = envOf(C7o);
  recall(Q.drawn, E7o);
  const up7 = await until(() => { const p = daemonsIn(path.join(C7o, 'warm')); p.forEach(register); return p.length > 0; }, 15000);
  row('...while switched on, the same recall starts one', 'yes', yes(up7));
} finally {
  // By pid, each one this started, and only while that pid is still a warm process or ours.
  const still = () => [...started].filter(p => alive(p) && (ours.has(p) || W.isWarmPid(p)));
  for (const pid of still()) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  await until(() => !still().length, 5000);
  for (const pid of still()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
}

for (const r of rows) process.stdout.write(r.join('\x1f') + '\n');
