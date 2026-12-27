#!/usr/bin/env node
// ONE ANSWER, ONE QUESTION (lib/one-key.mjs): bin/fleet-answer against a pane that asks a second question right
// behind the first (test/helpers/two-questions-tui.mjs), with every tmux call as it is, and 0.2 s and 1 s slower,
// as on a loaded machine. The Enter behind a number said yes to the second question, which nobody had read.
//   ONE_KEY_SOURCE=<dir> runs that checkout's fleet-answer instead, which is how these rows are watched going red.
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../..');
const src = process.env.ONE_KEY_SOURCE || root;
const { promptSummary } = await import(path.join(src, 'lib/permission-dialog.mjs'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-onekey-')));
reapTmux(tmp);
const rows = [], is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fixture = (f) => path.join(root, 'test/fixtures', f);
const SOCK = 'gf-onekey', shim = path.join(tmp, 'shim'), real = execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
fs.mkdirSync(shim); fs.writeFileSync(path.join(shim, 'tmux'), `#!/bin/sh\nsleep "$SLOW"\nexec '${real}' "$@"\n`, { mode: 0o755 });
const env = { ...process.env, TMUX: '', TMUX_PANE: '', TMUX_TMPDIR: tmp, CLAUDE_FLEET_DIR: path.join(tmp, 'fleet'), CLAUDE_CONFIG_DIR: path.join(tmp, 'cfg') };
fs.mkdirSync(env.CLAUDE_FLEET_DIR); fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
const tmux = (...a) => { try { return execFileSync('tmux', ['-u', '-L', SOCK, '-f', '/dev/null', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
let n = 0;
// One pane, one call of fleet-answer, and what the pane says was answered 0.6 s after it came back.
async function press(capture, how, args, { slow = 0, cols = 120, rows: high = 60, expect = true } = {}) {
  const s = `w${++n}`, log = path.join(tmp, `${s}.log`); fs.writeFileSync(log, '');
  tmux('new-session', '-d', '-x', String(cols), '-y', String(high), '-s', s, `'${process.execPath}' '${path.join(here, 'two-questions-tui.mjs')}' '${fixture(capture)}' '${log}' '${JSON.stringify(how)}'`);
  let pane = ''; for (let i = 0; i < 100 && !pane.trim(); i++) { await sleep(50); pane = tmux('capture-pane', '-p', '-t', s); }
  await sleep(150);
  const fp = promptSummary(tmux('capture-pane', '-p', '-t', s))?.fingerprint;
  const out = await new Promise((done) => { let err = '';
    const p = spawn('bash', [path.join(src, 'bin/fleet-answer'), '-s', SOCK, '--human-approved', ...(expect && fp ? ['--expect', fp] : []), ...(args[0] === '--key' ? [s, ...args] : ['--', s, ...args])],
      { env: slow ? { ...env, PATH: `${shim}:${env.PATH}`, SLOW: String(slow) } : env, stdio: ['ignore', 'ignore', 'pipe'] });
    p.stderr.on('data', d => { err += d; }); p.on('close', code => done({ code, err })); });
  await sleep(600);
  const answers = fs.readFileSync(log, 'utf8').split('\n').filter(l => /^\d+: |^sent: /.test(l)); tmux('kill-session', '-t', s);
  return { answers, code: out.code, err: out.err };
}
const took = (r) => [r.answers.join(' + ') || 'nothing', r.code];

const CLAUDE = 'claude-permission-bash.txt', CODEX = 'codex-approval.txt', NEXT = ['notes.txt', 'other.txt'];
// Measured: Claude ignores a new question's keys for 0.15 s, codex takes them at once.
const claude = { then: NEXT, grace: 150 }, codex = { then: NEXT };
try {
  // ── a second question behind the first ─────────────────────────────────────────────────
  for (const slow of [0, 0.2, 1]) {
    const as = slow ? `each tmux call ${slow} s slower` : 'at rest';
    for (const [who, cap, how, delays] of [['Claude', CLAUDE, claude, slow === 0.2 ? [0, 50, 200] : [0]], ['codex', CODEX, codex, [0]]]) for (const delay of delays)
      is(`${who}, the next question ${delay ? `${delay} ms` : 'at once'} behind, ${as}: the 1 answers the first and nothing answers the second`,
        ['1: 1 by its number', 0], took(await press(cap, { ...how, delay }, ['1'], { slow })));
  }
  const twin = await press(CLAUDE, { then: 'same', grace: 150 }, ['1'], { slow: 0.2 });
  is('the next question asks for the very same thing: still only the first is answered, and it says it cannot tell', ['1: 1 by its number', 6], took(twin));
  is('...the same when somebody had moved the highlight to the 2 before: a new question opens on its 1, and that is no sign of ours',
    ['1: 1 by its number', 6], took(await press(CLAUDE, { on: '2', then: 'same', grace: 150 }, ['1'], { slow: 0.2 })));
  is('a No sends nothing behind it either', ['1: 3 by its number', 0], took(await press(CLAUDE, claude, ['3'], { slow: 0.2 })));
  is('a letter that question does not take chooses nothing', ['nothing', 6], took(await press(CODEX, codex, ['y'])));

  // ── the Enter where it is wanted ───────────────────────────────────────────────────────
  is('a plan\'s "Tell Claude what to change", whose number only opens a line to write in, still gets its Enter',
    ['1: 3 by Enter', 0], took(await press('claude-permission-plan-exit-120col.txt', { moves: ['3'] }, ['3'])));
  is('...and with each tmux call 0.2 s slower', ['1: 3 by Enter', 0], took(await press('claude-permission-plan-exit-120col.txt', { moves: ['3'] }, ['3'], { slow: 0.2 })));
  is('codex\'s question whether to trust a folder does nothing on its 1, and still gets its Enter', ['1: 1 by Enter', 0], took(await press('codex-trust.txt', { deaf: ['1'] }, ['1'])));
  is('...its 2 is taken by itself, and gets none', ['1: 2 by its number', 0], took(await press('codex-trust.txt', { deaf: ['1'], then: { file: fixture(CODEX) } }, ['2'])));
  is('a menu whose number only moves the highlight still gets its Enter', ['1: 2 by Enter', 0], took(await press('codex-update.txt', { moves: ['1', '2', '3'] }, ['2'])));
  is('agy\'s question, which nobody has measured: the Enter goes if the question stands there', ['1: 1 by Enter', 0], took(await press('agy-permission.txt', { moves: ['1', '2', '3', '4'] }, ['1'])));

  // ── the same question drawn again ──────────────────────────────────────────────────────
  is('the way to see a workflow\'s script shows it, and does not start the workflow', ['1: 2 by its number', 0],
    took(await press('claude-permission-workflow-120col.txt', { then: { file: fixture('claude-permission-workflow-script-120col.txt') } }, ['2'], { slow: 0.2 })));

  // ── what cannot be told is said, and gets no Enter ─────────────────────────────────────
  const deaf = await press(CLAUDE, { deaf: ['1'] }, ['1']);
  is('a question that is still there after its number: no Enter', ['nothing', 6], took(deaf));
  is('...and the caller is told that it is not known', true, /whether it was taken is not known\. Enter was NOT pressed/.test(deaf.err));
  const gone = await press(CLAUDE, { dies: true }, ['1']);
  is('a pane that cannot be read afterwards: said, and no Enter', [6, true], [gone.code, /could not be read afterwards/.test(gone.err)]);
  const word = await press(CLAUDE, {}, ['yes']);
  is('a word that is none of the answers does not choose the highlighted one', ['nothing', 6], took(word));

  // ── keys sent by name ──────────────────────────────────────────────────────────────────
  is('Down, then Enter: the second answer', ['1: 2 by Enter', 0], took(await press(CLAUDE, claude, ['--key', 'Down', '--key', 'Enter'])));
  const two = await press(CODEX, codex, ['--key', 'Enter', '--key', 'Enter']);
  is('Enter twice: the second does not reach the next question', ['1: 1 by Enter', 6], took(two));
  is('...and it says which key was not sent', true, /'Enter' was NOT sent to 'w\d+' behind 'Enter'/.test(two.err));

  // ── the watching itself, on a clock of its own ─────────────────────────────────────────
  const K = await import(path.join(src, 'lib/one-key.mjs')).catch(() => null);
  const text = fs.readFileSync(fixture(CLAUDE), 'utf8'), at = (n) => text.replace('❯ 1. Yes', '  1. Yes').replace(new RegExp(`^   ${n}\\. `, 'm'), ` ❯ ${n}. `);
  const watch = async (panes, answer) => { let t = 0, i = 0; if (!K) return 'no lib/one-key.mjs';
    const then = await K.settle(() => panes[Math.min(i++, panes.length - 1)], K.asked(text, answer), answer, { clock: () => t, sleep: async (ms) => { t += ms; } }); return [then, i, t]; };
  is('a highlight seen on the answer once, and then another question: the number took it, and no Enter', ['taken', 2, 100], await watch([at(3), text.replaceAll('notes.txt', 'other.txt')], '3'));
  is('...seen there twice: the Enter', ['enter', 2, 100], await watch([at(3)], '3'));
  is('a question that does not go: three seconds, and then it is not known', ['unsure', 31, 3000], await watch([text], '1'));
  is('a pane that cannot be read: at once', ['unread', 1, 0], await watch([null], '1'));

  // ── words for the input box ────────────────────────────────────────────────────────────
  is('with nothing asked, the text is sent with its Enter', ['sent: 2', 0], took(await press('claude-idle.txt', { box: true }, ['2'])));
  const came = await press('claude-idle.txt', { box: true, then: { file: fixture(CLAUDE) } }, ['go on'], { slow: 0.2 });
  is('a question that comes up over the typed words does not get their Enter', ['nothing', 6], took(came));
  is('...unless Claude says there that the Enter sends the words', 0,
    (await press('claude-idle.txt', { box: true, then: { file: fixture(CLAUDE) }, over: 'Send or clear your message to answer' }, ['go on'], { slow: 0.2 })).code);
} catch (e) { is('the check ran to its end', 'yes', String(e?.stack || e).slice(0, 400)); }
finally { rmDir(tmp); }
process.stdout.write(rows.join('\n') + '\n');
