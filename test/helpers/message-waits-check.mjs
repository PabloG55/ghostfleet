#!/usr/bin/env node
// A MESSAGE IS NOT AN ANSWER: bin/fleet-schedule and bin/fleet-send at a pane that is asking something. The
// Enter behind a "continue" scheduled hours before said yes to a command on codex, and a send did the same.
//   A pane here is a real capture of a question. A key answers it and leaves an input box; what the box is
// sent is logged. The grid's own schedule and cancel are lifted out of bin/fleet-grid.mjs, so what is
// cancelled here is what the `s` screen cancels.
//   MESSAGE_WAITS_SOURCE=<dir> runs that checkout's commands instead, which is how the rows are watched red.
// Prints one row per line, name \x1f want \x1f got.
//   The pane is a file of its own (message-waits-pane.mjs). It is started once a row and reads none of ghostfleet's
// code, so it needs no home made for it; this file does, and makes it before anything else.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reapTmux, rmDir } from './reap.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../..'), src = process.env.MESSAGE_WAITS_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-waits-')));
reapTmux(tmp);
const rows = [], is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) { const v = f(); if (v) return v; } return f(); };
const SOCK = 'gf-waits', F = path.join(tmp, 'fleet'); fs.mkdirSync(F); fs.mkdirSync(path.join(tmp, 'cfg'));
const env = { ...process.env, TMUX: '', TMUX_PANE: '', TMUX_TMPDIR: tmp, CLAUDE_FLEET_DIR: F, CLAUDE_CONFIG_DIR: path.join(tmp, 'cfg'), CLAUDE_FLEET_AWAKE: 'off',
  CLAUDE_FLEET_SCHED_EVERY: '0.3', CLAUDE_FLEET_SUBMIT_DELAY: '0.1', PATH: `${src}/bin:${process.env.PATH}` };
for (const k of ['CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'CLAUDE_FLEET_SCHED_HELD', 'CLAUDE_FLEET_SEND_REPORT', 'CODEX_HOME']) delete env[k];
const tmux = (...a) => { try { return execFileSync('tmux', ['-u', '-L', SOCK, '-f', '/dev/null', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const kill = (pid) => { try { process.kill(-pid, 'SIGTERM'); } catch {} };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let n = 0; const started = [];
const pane = async (capture, mode = 'question', agent = 'claude', tall = 60) => {
  const s = `w${++n}`, log = path.join(tmp, `${s}.log`); fs.writeFileSync(log, ''); fs.writeFileSync(path.join(F, `${SOCK}.${s}.agent`), agent + '\n');
  tmux('new-session', '-d', '-x', '120', '-y', String(tall), '-s', s, `'${process.execPath}' '${path.join(here, 'message-waits-pane.mjs')}' '${path.join(root, 'test/fixtures', capture)}' '${log}' ${mode}`);
  await until(() => tmux('capture-pane', '-p', '-t', s).trim()); await sleep(100);
  return { s, log: () => read(log).trim().split('\n').join(' + ') || 'nothing', answer: () => tmux('send-keys', '-t', s, '-l', '1'),
    filed: () => read(path.join(F, `${SOCK}.inbox`)).split('\n').filter(l => l.split('\t')[1] === s).map(l => l.split('\t').slice(2).join(': ')) };
};
const run = (cmd, args, more = {}) => { const p = spawn('bash', [path.join(src, 'bin', cmd), ...args], { env: { ...env, ...more }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { pid: p.pid, code: null, out: '' }; started.push(p.pid); p.stdout.on('data', d => { r.out += d; }); p.stderr.on('data', d => { r.out += d; }); p.on('close', c => { r.code = c; }); return r; };
// GONE IN, SEEN AT BOTH ENDS. The command ends once it has pressed Enter, and the pane is a program of its own that
// has yet to read the key and write its line: read the moment the command ended, the log was still empty on a slow run.
const wentIn = async (w, p, ms, times = 1) => { await until(() => p.code !== null, ms); await until(() => w.log().split('sent: ').length > times, 5000); };
const schedule = (s, words = 'continue') => run('fleet-schedule', [SOCK, s, '0', words]);
// The grid's own marker, schedule and cancel.
const M = await import(path.join(root, 'lib/sched-marker.mjs'));
const grid = fs.readFileSync(path.join(src, 'bin/fleet-grid.mjs'), 'utf8');
const lifted = grid.slice(grid.indexOf('function schedMarker('), grid.indexOf('// ── text helpers')).replace('fileURLToPath(import.meta.url)', JSON.stringify(path.join(src, 'bin/fleet-grid.mjs')));
const G = new Function('fs', 'path', 'spawn', 'process', 'FLEET_DIR', 'SOCK', 'parseWhen', 'schedFile', 'readSchedFile', `${lifted}; return { schedule, cancelSchedule, readSched };`)(fs, path, spawn, { env, kill: process.kill.bind(process) }, F, SOCK, Number, M.schedFile, M.readSched);
const card = (s) => { try { return JSON.parse(execFileSync(process.execPath, [path.join(src, 'bin/fleet-grid.mjs'), SOCK, '--json'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).cards.find(c => c.name === s)?.sched?.msg ?? 'none'; } catch (e) { return `no card: ${e.message}`.slice(0, 120); } };
const book = (s, words) => G.schedule(s, Math.floor(Date.now() / 1000), words, SOCK, F, env);
try {
  // ── a scheduled prompt waits for the answer, in every agent ─────────────────────────────
  for (const [agent, capture] of [['claude', 'claude-permission-bash.txt'], ['codex', 'codex-approval.txt'], ['opencode', 'opencode-permission.txt'], ['agy', 'agy-permission.txt']]) {
    const w = await pane(capture, 'question', agent), p = schedule(w.s);
    await until(() => w.filed().length, 8000); await sleep(1500);
    is(`${agent}: a scheduled prompt answers nothing, and still waits`, ['nothing', null], [w.log(), p.code]);
    is('...its lead is told once, and what it waits behind', [1, true], [w.filed().length, /^need-you: a scheduled prompt waits until this is answered — permission/.test(w.filed()[0] || '')]);
    w.answer(); await wentIn(w, p);
    is('...answered by a person, it goes in, once', ['answered by its number + sent: continue', 0], [w.log(), p.code]);
  }
  const menu = await pane('claude-bypass-consent-80col.txt'), pm = schedule(menu.s); await sleep(2500);
  is('a menu with no numbers holds it too', ['nothing', null], [menu.log(), pm.code]);
  menu.answer(); await wentIn(menu, pm);
  is('...and once its owner has answered it, the prompt goes in', ['answered by its number + sent: continue', 0], [menu.log(), pm.code]);
  // The same question where only its two answers are left on the screen.
  const low = await pane('claude-bypass-consent-80col.txt', 'question', 'claude', 6), pl = schedule(low.s); await until(() => low.filed().length, 8000); await sleep(1000);
  is('...in a pane too short for its words as well', ['nothing', null, 1, true], [low.log(), pl.code, low.filed().length, /^need-you: a scheduled prompt waits until this is answered/.test(low.filed()[0] || '')]);
  low.answer(); await wentIn(low, pl);
  is('...and there too it goes in after the answer', ['answered by its number + sent: continue', 0], [low.log(), pl.code]);
  const free = await pane('codex-approval.txt', 'box', 'codex'), pf = schedule(free.s, 'read the notes'); await wentIn(free, pf);
  is('with no question up it goes in at once, and nothing is filed', ['sent: read the notes', 0, 0], [free.log(), pf.code, free.filed().length]);
  const under = await pane('codex-approval.txt', 'later', 'codex'), pu = schedule(under.s); await until(() => under.filed().length, 8000); await sleep(1000);
  is('a question that comes up under the words gets no Enter', ['nothing', null], [under.log(), pu.code]);
  under.answer(); await wentIn(under, pu);
  is('...and once it is answered the Enter sends the words', ['answered by its number + sent: continue', 0], [under.log(), pu.code]);

  // ── but not for Claude's own menu at a usage limit: nobody is there to answer it ─────────
  const L = await import(path.join(root, 'lib/limit-menu.mjs')).catch(() => ({ onLimitMenu: () => 'no such reader' })), fx = (f) => read(path.join(root, 'test/fixtures', f));
  const all = fs.readdirSync(path.join(root, 'test/fixtures')).filter(f => f.endsWith('.txt') && !/-sgr/.test(f));
  is('the menu is known in every capture of it, and in no other of them all', all.filter(f => /^claude-limit-menu/.test(f)), all.filter(f => L.onLimitMenu(fx(f))));
  is('...six captures of it', 6, all.filter(f => /^claude-limit-menu/.test(f)).length);
  const LM = fx('claude-limit-menu.txt'), r60 = '─'.repeat(60);
  is('...not where a session quotes it', false, L.onLimitMenu(`⏺ It says:\n${LM.trimEnd()}\n\n${r60}\n❯ \n${r60}\n  ? for shortcuts`));
  is('...nor by its question alone, nor by its answer alone', [false, false], [L.onLimitMenu(LM.replace('Stop and wait for limit to reset', 'Add funds to continue')), L.onLimitMenu(LM.replace('What do you want to do?', 'Which one?'))]);
  for (const f of ['claude-limit-menu.txt', 'claude-limit-menu-30col.txt', 'claude-limit-menu-past-reset.txt']) {
    const w = await pane(f), p = schedule(w.s); await wentIn(w, p);
    is(`${f}: one Escape and the scheduled words go in, with nothing filed`, ['Escape + sent: continue', 0, 0], [w.log(), p.code, w.filed().length]);
  }
  const mu = await pane('claude-limit-menu.txt', 'later'), pmu = schedule(mu.s); await wentIn(mu, pmu);
  is('one that opens over words already in the box: they are sent, once', ['Escape + sent: continue', 0], [mu.log(), pmu.code]);
  const st = await pane('claude-limit-menu.txt', 'stuck'), pst = schedule(st.s); await until(() => st.filed().length, 12000);
  is('one that will not close is a question like the rest: it waits, and says so', [null, true, false], [pst.code, /^need-you: a scheduled prompt waits until this is answered — menu: What do you want to do/.test(st.filed()[0] || ''), /chosen|sent/.test(st.log())]); kill(pst.pid);
  for (const how of [[], ['--now'], ['--nudge', '--anyway']]) {
    const w = await pane('claude-limit-menu.txt'), p = run('fleet-send', ['-s', SOCK, ...how, '--', w.s, 'continue']); await wentIn(w, p, 30000);
    is(`fleet-send ${how.join(' ')}${how.length ? ' ' : ''}there: the same key, and the words arrive`, ['Escape + sent: continue', 0], [w.log(), p.code]);
  }
  const su = await pane('claude-limit-menu.txt', 'later'), psu = run('fleet-send', ['-s', SOCK, '--', su.s, 'list the routes']); await wentIn(su, psu, 30000);
  is('...also when it opens under them', ['Escape + sent: list the routes', 0], [su.log(), psu.code]);
  const ss = await pane('claude-limit-menu.txt', 'stuck'), pss = run('fleet-send', ['-s', SOCK, '--', ss.s, 'list the routes'], { CLAUDE_FLEET_SEND_REPORT: 'a brief' }); await until(() => pss.code !== null, 30000);
  is('...and one that will not close: not sent, said and filed', [1, true, 1, false], [pss.code, /not sent to 'w\d+' — it is waiting on an answer in its pane, and an Enter there would give one: Claude's usage-limit menu/.test(pss.out), ss.filed().length, /chosen|sent/.test(ss.log())]);
  const pq2 = await pane('claude-permission-bash.txt'), pp2 = run('fleet-send', ['-s', SOCK, '--', pq2.s, 'list the routes']); await until(() => pp2.code !== null, 30000);
  is("no Escape on any other of Claude's questions: there it is a No", false, /Escape/.test(pq2.log()));

  // ── cancelled while it waits ────────────────────────────────────────────────────────────
  const c = await pane('codex-approval.txt', 'question', 'codex'); book(c.s, 'run the suite');
  const pid = G.readSched(c.s)?.pid; started.push(pid); await until(() => c.filed().length, 8000); await sleep(1300);
  is('the card goes on showing a schedule that is past its time and waits', 'run the suite', card(c.s));
  G.cancelSchedule(c.s); await until(() => !alive(pid), 5000);
  is('cancelled there, its process is gone', false, alive(pid));
  c.answer(); await sleep(1500);
  is('...and the answer that comes later sends nothing', 'answered by its number', c.log());
  is('...nor does the card show it', 'none', card(c.s));
  const r = await pane('codex-approval.txt', 'question', 'codex'); book(r.s, 'the old words'); started.push(G.readSched(r.s)?.pid); await until(() => r.filed().length, 8000);
  book(r.s, 'the new words'); const pid2 = G.readSched(r.s)?.pid; started.push(pid2); await sleep(1500);
  r.answer(); await until(() => !alive(pid2)); await until(() => /sent: /.test(r.log()), 5000);
  is('a new time takes the place of the one that waits', 'answered by its number + sent: the new words', r.log());
  is('...and what was sent leaves no marker', null, G.readSched(r.s));

  const hand = await pane('codex-approval.txt', 'box', 'codex'); G.schedule(hand.s, Math.floor(Date.now() / 1000) + 600, 'for later', SOCK, F, env); started.push(G.readSched(hand.s)?.pid);
  const ph = schedule(hand.s, 'by hand'); await wentIn(hand, ph);
  is('a prompt scheduled by hand goes in and leaves the one on the card', ['sent: by hand', 'for later', 'for later'], [hand.log(), G.readSched(hand.s)?.msg, card(hand.s)]);
  G.cancelSchedule(hand.s);

  // ── the same words, scheduled again and again ───────────────────────────────────────────
  const five = await pane('codex-approval.txt', 'question', 'codex'), ps = [];
  for (let i = 0; i < 5; i++) { ps.push(schedule(five.s, 'check the build')); await sleep(i < 3 ? 700 : 0); }
  const other = schedule(five.s, 'and the docs'); await until(() => ps.filter(p => p.code === null).length === 1 && five.filed().length > 1, 8000);
  is('five of the same words: one of them waits', 1, ps.filter(p => p.code === null).length);
  is('...others wait beside it', null, other.code);
  is('...one row for each that waits', 2, five.filed().length);
  five.answer(); await until(() => [...ps, other].every(p => p.code !== null)); await wentIn(five, other, 0, 2); await sleep(300);
  is('...and the answer brings each once', ['answered by its number', 'sent: and the docs', 'sent: check the build'], five.log().split(' + ').sort());

  const gone = await pane('codex-approval.txt', 'question', 'codex'), pg = schedule(gone.s); await until(() => gone.filed().length, 8000);
  tmux('kill-session', '-t', gone.s); await until(() => pg.code !== null);
  is('its session closed while it waited: said, as not delivered', ['failed: a scheduled prompt not delivered — the session closed before its question was answered', 1], [gone.filed()[1], pg.code]);

  // ── fleet-send, in an agent that is not Claude ──────────────────────────────────────────
  for (const [agent, capture] of [['codex', 'codex-approval.txt'], ['opencode', 'opencode-permission.txt']]) for (const how of [[], ['--now']]) {
    const w = await pane(capture, 'question', agent), p = run('fleet-send', ['-s', SOCK, ...how, '--why', 'x', '--', w.s, 'list the routes'], { CLAUDE_FLEET_SEND_REPORT: 'a brief' });
    await until(() => p.code !== null, 30000); await sleep(300);
    is(`fleet-send${how.length ? ' --now' : ''} at ${agent}'s question: nothing is pressed, and it says so`, ['nothing', 1, true], [w.log(), p.code, /it is waiting on an answer in its pane, and an Enter there would give one: permission/.test(p.out)]);
    is('...and files it for the lead', [1, true], [w.filed().length, /^failed: a brief not delivered — it is waiting on an answer/.test(w.filed()[0] || '')]);
  }
  const q = await pane('codex-approval.txt', 'question', 'codex'), pq = run('fleet-send', ['-s', SOCK, '--would-queue', q.s]); await until(() => pq.code !== null);
  is('...and asked beforehand, it says need-you', 'need-you', pq.out.trim().split('\n').pop());
  const mid = await pane('codex-approval.txt', 'later', 'codex'), pd = run('fleet-send', ['-s', SOCK, '--', mid.s, 'list the routes']); await until(() => pd.code !== null, 30000);
  is('a question that comes up under a send gets no Enter either', ['nothing', 1, true], [mid.log(), pd.code, /pasted into 'w\d+' but not submitted — it is waiting on an answer/.test(pd.out)]);
  const ok = await pane('codex-approval.txt', 'box', 'codex'), po = run('fleet-send', ['-s', SOCK, '--', ok.s, 'list the routes']); await wentIn(ok, po, 30000);
  is('with no question up a send goes in, as before', ['sent: list the routes', 0], [ok.log(), po.code]);
} catch (e) { is('the check ran to its end', '', String(e.stack || e).split('\n').slice(0, 2).join(' ')); } finally {
  for (const pid of started) if (pid) kill(pid);
  tmux('kill-server'); await sleep(200); rmDir(tmp);
  process.stdout.write(rows.join('\n') + '\n');
}
