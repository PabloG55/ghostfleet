// test/helpers/org-dialog-check.mjs — is a pane stopped on Claude Code's "This session belongs to
// another organization" dialog (lib/org-dialog.mjs), what the readers that share that answer do with
// it, and one push per profile (bin/fleet-serve.mjs orgEventsFrom). Rows: name<US>want<US>got.
//
// THE CAPTURES. test/fixtures/claude-org-dialog-188col.txt: captured, 188x50, names replaced.
// test/fixtures/claude-org-dialog-80col-no-blanks.txt: captured at about 80 columns the other way
// round, blank lines removed, names replaced. Every narrower shape below is one of those two
// re-wrapped here, not a capture: no pane narrower than 80 has been seen with the dialog up.
// THE SECOND SCREEN IS NOT A CAPTURE. test/fixtures/claude-org-dialog-confirm-reconstructed.txt is
// put together from its words as somebody read them off a narrow pane; its line breaks, its blank lines
// and its top edge are guesses, so it is asked below without each of them.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || new URL('../..', import.meta.url).pathname);
const load = (f) => import(pathToFileURL(path.join(root, f)));
const O = await load('lib/org-dialog.mjs');
const D = await load('lib/permission-dialog.mjs');
const L = await load('lib/limit-resume.mjs');
const S = await load('bin/fleet-serve.mjs');
const Q = await load('web/ui/queue-filter.js');
const row = (name, want, got) => console.log(`${name}\x1f${want}\x1f${got}`);
const FX = path.join(root, 'test/fixtures');
const fx = (f) => fs.readFileSync(path.join(FX, f), 'utf8');
const on = (pane) => (O.onOrgDialog(pane) ? 'on it' : 'not');

const WIDE = 'claude-org-dialog-188col.txt', NARROW = 'claude-org-dialog-80col-no-blanks.txt';
const CONFIRM = 'claude-org-dialog-confirm-reconstructed.txt';
const wide = fx(WIDE), narrow = fx(NARROW), second = fx(CONFIRM);

// ── both directions, over every capture there is ─────────────────────────────
row(`on it: ${WIDE}`, 'on it', on(wide));
row(`on it: ${NARROW}`, 'on it', on(narrow));
row(`on it: ${CONFIRM}`, 'on it', on(second));
let n = 0; const loud = [];
for (const f of fs.readdirSync(FX).filter(f => f.endsWith('.txt') && !f.startsWith('claude-org-dialog-'))) { n++; if (O.onOrgDialog(fx(f))) loud.push(f); }
row('silent on every other capture (idle, working, permission, sign-in, menus, other agents)', 'none', loud.join(',') || 'none');
row('...and there are enough of them to mean something', 'yes', n >= 150 ? 'yes' : `only ${n}`);

// ── blank lines, and where they are, decide nothing ──────────────────────────
row('the wide capture with its blank lines removed', 'on it', on(wide.split('\n').filter(l => l.trim()).join('\n')));
row('the narrow one with a blank line between every row', 'on it', on(narrow.split('\n').join('\n\n')));
row('...and with the empty rows of a tall pane under it', 'on it', on(narrow + '\n'.repeat(30)));
row('the second screen with no blank lines, and with one between every row', 'on it,on it', [on(second.split('\n').filter(l => l.trim()).join('\n')), on(second.split('\n').join('\n\n'))].join(','));
row('...with no top edge, under a conversation', 'on it', on(`⏺ Ready.\n\n✻ Sautéed for 12s\n\n${second.split('\n').slice(1).join('\n')}`));
row('...with its top scrolled off a short pane', 'on it', on(second.split('\n').filter(l => l.trim()).slice(-7).join('\n')));

// ── any width ────────────────────────────────────────────────────────────────
// Claude wraps a row at a word and indents what follows; a pane made narrower after the dialog was
// drawn is cut by tmux in the middle of one.
const wrap = (text, w, hard) => text.split('\n').flatMap((l) => {
  if (/^▔+$/.test(l)) return ['▔'.repeat(w)];
  if (l.length <= w) return [l];
  const pad = /^\s*/.exec(l)[0], out = [];
  if (hard) { for (let i = 0; i < l.length; i += w) out.push(l.slice(i, i + w)); return out; }
  let cur = '';
  for (const word of l.trim().split(' ')) {
    if (cur && (pad + cur + ' ' + word).length > w) { out.push(pad + cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
  }
  return [...out, pad + cur];
}).join('\n');
for (const hard of [false, true]) {
  const missed = [];
  for (const [name, text] of [['wide', wide], ['narrow', narrow], ['second', second]]) for (let w = 20; w <= 200; w++) if (!O.onOrgDialog(wrap(text, w, hard))) missed.push(`${name}@${w}`);
  row(`re-wrapped at every width from 20 to 200, ${hard ? 'cut mid-word' : 'at a word'}`, 'none missed', missed.length ? missed.slice(0, 6).join(' ') : 'none missed');
}
const rowsOf = wide.split('\n').filter(l => l.trim());
row('a short pane with the title and both accounts scrolled off the top', 'on it', on(rowsOf.slice(-5).join('\n')));

// ── a conversation that only talks about it ──────────────────────────────────
const RULE = '─'.repeat(80), BOX = (draft = '') => `${RULE}\n❯ ${draft}\n${RULE}\n  ~/code/acme-api · 41% left`;
const quoted = narrow.split('\n').map(l => `  ${l}`).join('\n');
row('an idle pane whose conversation quotes the whole dialog', 'not', on(`⏺ It says:\n\n${quoted}\n\n✻ Sautéed for 12s\n\n${BOX()}`));
row('...or its second screen', 'not', on(`⏺ It says:\n\n${second.split('\n').map(l => `  ${l}`).join('\n')}\n\n✻ Sautéed for 12s\n\n${BOX()}`));
row('another menu that ends in "Go Back" and "esc to cancel"', 'not', on('▔'.repeat(80) + '\n  Remove this server?\n\n    Remove\n  ❯ Go Back\n\n  enter to confirm · esc to cancel'));
row('...with the box drawn under it and nothing under the box', 'not', on(`⏺ It says:\n\n${quoted}\n\n${RULE}\n❯ \n${RULE}`));
row('the dialog pasted into the input box as a draft', 'not', on(`⏺ Ready.\n\n${BOX(narrow.split('\n').filter(l => !/^▔/.test(l)).join('\n  '))}`));
row('a question of an agent\'s own whose choices are its rows, numbered', 'not',
  on(`${RULE}\n ☐ Dialog\n\nWhich row should it pick?\n\n❯ 1. Exit Claude Code\n  2. Change login\n  3. Continue, and don't ask again for this pair\n\nEnter to select · ↑/↓ to navigate · Esc to cancel`));
row('an empty pane', 'not', on(''));

// ── A SESSION WITH A TITLE has it drawn into the composer's top rule, and the same line under a dialog
// with no composer after it. Captured under a permission dialog and a question (claude-titled-*); under
// this dialog it is put there here, in the shapes those captures have.
const TITLES = [['a long run ahead of it', `${'─'.repeat(40)} fix the login page ─`], ['two glyphs', '── fix the login page ─'], ['cut to the pane', ' fix the login pa… ─'],
  ['a run, and a status line under it', `${'─'.repeat(40)} fix the login page ─\n  ⏵⏵ bypass permissions on`]];
for (const [name, line] of TITLES) {
  row(`titled, ${name}: still on it, all three`, 'on it,on it,on it', [wide, narrow, second].map(x => on(`${x.trimEnd()}\n${line}`)).join(','));
  if (!/\n/.test(line)) row(`...and an idle one that quotes it is not`, 'not,not', [quoted, second.split('\n').map(l => `  ${l}`).join('\n')].map(x => on(`⏺ It says:\n\n${x}\n\n${line}\n❯ \n${RULE}\n  ~/code/acme-api · 41% left`)).join(','));
}

// ── A WORDING THAT MOVED IS STILL NOT A PANE TO TYPE INTO ────────────────────
// This reader leans to yes. Nothing may choose a row on its word (lib/org-dialog.mjs).
row('the title reworded', 'on it', on(wide.replace('This session belongs to another organization', 'This conversation is from a different organization')));
row('its rows in another order', 'on it', on((() => { const l = narrow.split('\n'), i = l.findIndex(x => /Exit Claude Code/.test(x)); [l[i], l[i + 1]] = [l[i + 1], l[i]]; return l.join('\n'); })()));
row('"Exit Claude Code" reworded', 'on it', on(wide.replace('Exit Claude Code', 'Quit')));

// ── the shell half is the same answer and the same words ─────────────────────
const sh = (script, input = '', env = {}) => spawnSync('bash', ['-c', `set -uo pipefail; ORG_DIALOG_LIB="${root}/lib"; . "$ORG_DIALOG_LIB/org-dialog.sh"; ${script}`],
  { encoding: 'utf8', input, env: { ...process.env, ...env } });
const shOn = (pane, env) => (sh('org_dialog_in "$(cat)" && echo "on it" || echo not', pane, env).stdout.trim());
row('lib/org-dialog.sh says the same sentence', O.ORG_DIALOG_WHY, sh('printf %s "$ORG_DIALOG_WHY"').stdout);
row('...reads all three as on it', 'on it,on it,on it', [wide, narrow, second].map(p => shOn(p)).join(','));
row('...in a C locale too', 'on it,on it,on it', [wide, narrow, second].map(p => shOn(p, { LC_ALL: 'C' })).join(','));
row('...an ordinary idle pane as not', 'not', shOn(`⏺ Done.\n\n${BOX()}`));
row('...and one that quotes it as not', 'not', shOn(`⏺ It says:\n\n${quoted}\n\n${BOX()}`));
{
  // A node that cannot start answers nothing, and nothing is not "go ahead and type".
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'orgd-'));
  fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}` };
  row('...with a node that fails, a pane with its words counts as on it', 'on it', shOn(wide, env));
  row('...and a pane without them still costs no node', 'not', shOn(`⏺ Done.\n\n${BOX()}`, env));
  fs.rmSync(bin, { recursive: true, force: true });
}
row('many panes at once: the names of those on it, and only those', 'api-fix docs-pass',
  spawnSync(process.execPath, [path.join(root, 'lib/org-dialog.mjs'), '--each', '@@m@@'], { encoding: 'utf8',
    input: `@@m@@api-fix\n${wide}\n@@m@@web-nav\n⏺ It says:\n\n${quoted}\n\n${BOX()}\n@@m@@docs-pass\n${narrow}\n@@m@@master\n${BOX()}\n` }).stdout.trim().split('\n').join(' '));

// ── CLAUDE'S CONSENT TO RUN WITHOUT ASKING FIRST (onConsentAsk), the third the same file reads ──
// test/fixtures/claude-bypass-consent-*.txt: captured from Claude Code 2.1.332 to 2.1.352, 56 to 200 columns.
{
  const all = fs.readdirSync(FX).filter(f => f.endsWith('.txt')), mine = all.filter(f => f.startsWith('claude-bypass-consent-'));
  const asks = (p) => (O.onConsentAsk(p) ? 'asks' : 'not');
  row('the consent: read off every capture of it', `${mine.length} of ${mine.length}`, `${mine.filter(f => O.onConsentAsk(fx(f))).length} of ${Math.max(mine.length, 10)}`);
  row('...and off no other capture', 'none', all.filter(f => !mine.includes(f) && O.onConsentAsk(fx(f))).join(',') || 'none');
  row('...as the one word for it, and the default mode as the other', 'consent mode null', [fx(mine[0]), fx('claude-auto-default-56col.txt'), BOX()].map(x => String(O.opensOnAsk(x))).join(' '));
  const C = fx('claude-bypass-consent-80col-2.1.352.txt').trimEnd(), missed = [];
  for (const hard of [false, true]) for (let w = 20; w <= 200; w++) if (!O.onConsentAsk(wrap(C, w, hard).replace(/^─+(?:\n─+)*$/m, '─'.repeat(w)))) missed.push(`${hard ? 'cut' : 'word'}@${w}`);
  row('...re-wrapped at every width from 20 to 200', 'none missed', missed.slice(0, 6).join(' ') || 'none missed');
  const under = C.split('\n').filter(l => l.trim()).slice(-3), told = under.map(l => `  ${l}`).join('\n');
  row('...with the warning scrolled off a short pane, and on either answer', 'asks asks', [under.join('\n'), under.join('\n').replace('❯ No', '  No').replace('  Yes', '❯ Yes')].map(asks).join(' '));
  row('an idle pane whose conversation quotes it, or whose box holds it as a draft', 'not not not',
    [`⏺ It says:\n\n${told}\n\n✻ Sautéed for 12s\n\n${BOX()}`, `⏺ It says:\n\n${told}\n\n❯ \n  ⏵⏵ bypass permissions on`, `⏺ Ready.\n\n${BOX(under.join('\n  '))}`].map(asks).join(' '));
  row('...and a numbered question of an agent\'s own with those answers', 'not', asks(`${RULE}\n Go on?\n\n❯ 1. No, exit\n  2. Yes, I accept\n\nEnter to select · Esc to cancel`));
  row('the shell half says which it is, and that one\'s sentence', `consent|${O.CONSENT_ASK_WHY}`, sh('org_dialog_in "$(cat)" && printf "%s|%s" "$ORG_DIALOG_KIND" "$ORG_DIALOG_WHY"', C, { LC_ALL: 'C' }).stdout.trim());
  row('many panes at once: each name says which of the three', 'api-fix (consent) web-nav (mode) docs-pass', spawnSync(process.execPath, [path.join(root, 'lib/org-dialog.mjs'), '--each', '@@m@@'], { encoding: 'utf8',
    input: `@@m@@api-fix\n${C}\n@@m@@web-nav\n${fx('claude-auto-default-56col.txt')}\n@@m@@docs-pass\n${narrow}\n@@m@@master\n${BOX()}\n` }).stdout.trim().replace(/\t(\w+)/g, ' ($1)').split('\n').join(' '));
}

// ── CLAUDE'S QUESTION ABOUT ITS DEFAULT MODE (onModeAsk), read by the same file for the same senders ──
// test/fixtures/claude-auto-default-{120,56,30}col.txt: captured from Claude Code 2.1.354 at its start, at
// those three widths, in a home of its own with `permissions.defaultMode` set to something but auto.
{
  const MODE = [120, 56, 30].map(w => fx(`claude-auto-default-${w}col.txt`)), asks = (p) => (O.onModeAsk(p) ? 'asks' : 'not');
  row('the default mode: read at all three widths', 'asks,asks,asks', MODE.map(asks).join(','));
  row('...and none of them is the other-organization dialog', 'not,not,not', MODE.map(on).join(','));
  row('...nor is that one this question', 'not,not,not', [wide, narrow, second].map(asks).join(','));
  const heard = fs.readdirSync(FX).filter(f => f.endsWith('.txt') && !f.startsWith('claude-auto-default-') && O.onModeAsk(fx(f)));
  row('...and it is silent on every other capture', 'none', heard.join(',') || 'none');
  const missed = [];
  for (const hard of [false, true]) for (let w = 20; w <= 200; w++) if (!O.onModeAsk(wrap(MODE[0], w, hard).replace(/^─+(?:\n─+)*$/m, '─'.repeat(w)))) missed.push(`${hard ? 'cut' : 'word'}@${w}`);
  row('...re-wrapped at every width from 20 to 200', 'none missed', missed.slice(0, 6).join(' ') || 'none missed');
  const under = MODE[0].split('\n').filter(l => l.trim()).slice(-7);
  row('...with its title scrolled off a short pane', 'asks', asks(under.slice(-3).join('\n')));
  row('...with the title line of a named session under it', 'asks', asks(`${MODE[0].trimEnd()}\n${'─'.repeat(40)} fix the login page ─`));
  const told = under.map(l => `  ${l}`).join('\n');
  row('an idle pane whose conversation quotes it', 'not', asks(`⏺ It says:\n\n${told}\n\n✻ Sautéed for 12s\n\n${BOX()}`));
  row('...the same with nothing under the box', 'not', asks(`⏺ It says:\n\n${told}\n\n${RULE}\n❯ \n${RULE}`));
  // An input box with no rules around it (pane-no-composer-box.txt) leaves the quote in reach of the reader.
  row('...with an input box drawn without its rules', 'not', asks(`⏺ It says:\n\n${told}\n\n❯ \n  ⏵⏵ bypass permissions on`));
  row('...or with a reply going on under the quote', 'not', asks(`⏺ It says:\n\n${told}\n\n  So the first one is Yes.\n  It is written down.\n  The other is No.\n  Nothing was pressed.\n  That is all of it.`));
  row('...it pasted into the input box as a draft', 'not', asks(`⏺ Ready.\n\n${BOX(under.join('\n  '))}`));
  row('...and a numbered question of an agent\'s own with those answers', 'not', asks(`${RULE}\n Make auto mode your default permission mode?\n\n❯ 1. Yes, set auto mode as my default permission mode\n  2. No, keep manual mode\n\nEnter to select · Esc to cancel`));
  const kind = (pane, env) => sh('org_dialog_in "$(cat)" && printf "%s|%s" "$ORG_DIALOG_KIND" "$ORG_DIALOG_WHY" || echo not', pane, env).stdout.trim();
  row('the shell half: which of the two it is, and that one\'s sentence', `mode|${O.MODE_ASK_WHY} org|${O.ORG_DIALOG_WHY}`, [kind(MODE[2], { LC_ALL: 'C' }), kind(wide)].join(' '));
  row('...and the sentence is not left over from the pane before', `${O.ORG_DIALOG_WHY}|`, sh('org_dialog_in "$(cat)"; org_dialog_in "⏺ Done."; printf "%s|%s" "$ORG_DIALOG_WHY" "$ORG_DIALOG_KIND"', MODE[0]).stdout);
  row('many panes at once: each name says which', 'api-fix (mode) docs-pass', spawnSync(process.execPath, [path.join(root, 'lib/org-dialog.mjs'), '--each', '@@m@@'], { encoding: 'utf8',
    input: `@@m@@api-fix\n${MODE[1]}\n@@m@@web-nav\n${BOX()}\n@@m@@docs-pass\n${narrow}\n` }).stdout.trim().replace(/\tmode/g, ' (mode)').split('\n').join(' '));
  // What the app draws, and what an answer walks to: two answers at every width, the No at 30 columns included.
  const drawn = MODE.map(x => D.promptSummary(x));
  row('the app gets the question by its title', 'default-mode,default-mode,default-mode true', `${drawn.map(d => d.screen).join(',')} ${drawn.every(d => d.question.startsWith('Make auto mode your default permission mode? Auto mode lets Claude'))}`);
  row('...with its two answers whole at every width', 'yes', drawn.every(d => JSON.stringify(d.options.map(o => `${o.n} ${o.label}`)) === '["1 Yes, set auto mode as my default permission mode","2 No, keep manual mode"]') ? 'yes' : JSON.stringify(drawn.map(d => d.options)));
  row('...and the same fingerprint at every width', '1', String(new Set(drawn.map(d => d.fingerprint)).size));
  const no = MODE[2].replace('❯ Yes, set auto', '  Yes, set auto').replace('  No, keep manual', '❯ No, keep manual');
  row('...the selection read on either answer', '1 2', `${D.promptOn(MODE[2]).selected} ${D.promptOn(no).selected}`);
  row('two other answers under that title are a menu like any other', 'undefined', String((D.promptSummary(MODE[0].replace('No, keep manual mode', 'Not now')) || {}).screen));
}

// ── what the app and the lead are handed ─────────────────────────────────────
const p = D.promptSummary(wide);
row('the prompt the app draws offers no option to tap', 'org 0', p ? `${p.kind} ${p.options.length}` : 'none');
// WHAT THE OWNER IS TOLD TO PICK, and the two accounts, in the dialog's own words and its own direction.
const A = 'dev@example.com (Acme)', B = 'dev@example.com (Acme Backup)', ask = (pane) => { const a = O.orgAsk(pane); return a ? `${a.row}: ${a.from} → ${a.to}` : 'none'; };
row('...and carries the row to pick, and both accounts', `keep: ${B} → ${A}`, `${p.org.row}: ${p.org.from} → ${p.org.to}`);
row('the other capture is the other direction', `keep: ${A} → ${B}`, ask(narrow));
row('the second screen says so, with the same two', `confirm: ${A} → ${B}`, ask(second));
const noKeep = narrow.split('\n').filter(l => !/don't ask again|^ {4}dev@/.test(l)).join('\n');
row('without the "don\'t ask again" row, the Copy row is the one named', `copy: ${A} → ${B}`, ask(noKeep));
row('...and with neither, no row is', `: ${A} → ${B}`, ask(noKeep.split('\n').filter(l => !/Copy to/.test(l)).join('\n')));
{
  const off = [];
  for (const [name, text] of [['wide', wide], ['narrow', narrow], ['second', second]]) for (let w = 34; w <= 200; w++) if (ask(wrap(text, w, false)) !== ask(text)) off.push(`${name}@${w}`);
  row('...the same at every width it is wrapped at a word', 'none', off.slice(0, 6).join(' ') || 'none');
  const half = new Set();
  for (let w = 20; w <= 120; w++) for (const text of [narrow, second]) { const a = O.orgAsk(wrap(text, w, true)); for (const x of [a.from, a.to]) if (x && x !== A && x !== B) half.add(`${x}@${w}`); }
  row('cut in the middle of a word, no broken name is handed on', 'none', [...half].slice(0, 4).join(' | ') || 'none');
}
row('a pane not on it asks nothing', 'none', ask(BOX()));
row('the line a lead reads says what it is', O.ORG_DIALOG_ASK, (D.askLine(wide) || {}).ask);
row('a permission dialog is still read as one', 'permission', (D.promptSummary(fx('claude-permission-bash.txt')) || {}).kind);

// ── the limit resumer leaves it alone, and remembers what it already sent ────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orgl-')), SAID = Date.UTC(2026, 11, 20, 3, 0) / 1000, RESET = SAID + 1200;
  const limited = fx('claude-limit-hit-30col.txt');
  fs.writeFileSync(path.join(dir, 's1.json'), JSON.stringify({ session_id: 's1', sock: 'cf-acme-api', slot: 'api-fix', status: 'need-you', ts: SAID }));
  const run = (pane, now) => { const sent = []; L.tick({ dir, now, capture: () => pane, send: (k, s) => { sent.push(s); return true; }, room: { ok: true } }); return sent.join(',') || 'nothing'; };
  const both = `${limited}\n${narrow}`;
  row('a pane with a passed reset still in view and the dialog under it: nothing sent', 'nothing', run(both, RESET + 60));
  row('...and the same pane without the dialog: sent', 'api-fix', run(limited, RESET + 60));
  row('...then on the dialog, nothing', 'nothing', run(both, RESET + 120));
  row('...and once it is gone, not the same limit a second time', 'nothing', run(limited, RESET + 180));
  fs.rmSync(path.join(dir, 's1.json')); for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, 's1.json'), JSON.stringify({ session_id: 's1', sock: 'cf-acme-api', slot: 'api-fix', status: 'need-you', ts: SAID }));
  row('a passed reset in view over the question about the default mode: nothing sent, and nothing claimed', 'nothing 0', `${run(`${limited}\n${fx('claude-auto-default-56col.txt')}`, RESET + 60)} ${fs.readdirSync(dir).filter(f => /limit\.resumed/.test(f)).length}`);
  row('...and once it is answered, the resume goes', 'api-fix', run(limited, RESET + 120));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── ONE PUSH PER PROFILE ─────────────────────────────────────────────────────
const at = (profile, names, more = {}) => ({ id: `org-${profile}`, profile, unread: false, sessions: names.map(s => ({ project: 'acme-api', session: s, sock: 'cf-acme-api' })), ...more });
const seen = new Set(), ev = (rows, silent) => S.orgEventsFrom(rows, seen, silent).length;
row('three sessions of one profile stopped: one push', '1', String(ev([at('work', ['api-fix', 'docs-pass', 'web-nav'])])));
row('...a fourth joins them: none', '0', String(ev([at('work', ['api-fix', 'docs-pass', 'web-nav', 'cache-keys'])])));
row('...all but one answered: none', '0', String(ev([at('work', ['cache-keys'])])));
row('...a scan that could not read that one: none, and not forgotten', '0,0', [ev([at('work', [], { unread: true })]), ev([at('work', ['cache-keys'])])].join(','));
row('another profile is its own push', '1', String(ev([at('work', ['cache-keys']), at('personal', ['onboarding'])])));
row('a paired machine\'s profile of the same name is its own', '1', String(ev([at('work', ['cache-keys']), at('personal', ['onboarding']), at('work', ['nightly'], { host_key: 'vm' })])));
row('...that machine asleep for one scan: none, and none when it is back', '0,0',
  [ev([at('work', ['cache-keys']), at('personal', ['onboarding'])], new Set(['vm'])), ev([at('work', ['cache-keys']), at('personal', ['onboarding']), at('work', ['nightly'], { host_key: 'vm' })])].join(','));
row('none stopped any more, then the next switch: news again', '0,1', [ev([]), ev([at('work', ['api-fix'])])].join(','));

const [one] = S.orgEventsFrom([at('work', ['api-fix', 'docs-pass'])], new Set());
const pay = (events, detail = 'named') => S.pushPayload(events, detail);
row('the payload: which profile, how many, and the Queue to open', '{"event":"org-stopped","stopped":2,"profile":"work"} waiting', `${JSON.stringify(pay([one]).account)} ${pay([one]).open}`);
row('...no profile in anonymous mode', '{"event":"org-stopped","stopped":2}', JSON.stringify(pay([one], 'anonymous').account));
row('...said before the switch that caused it, in one burst', 'org-stopped', pay([{ kind: 'account', project: '', session: '', account: { event: 'switched', profile: 'work', to: 'spare' } }, one]).account.event);
row('a device with workers switched off still gets it', 'false', String(S.isWorkerEvent(one, () => true)));
{
  const held = S.holdStep([], { events: [one], here: true, now: 100, hold: 600, readAt: 0, status: () => '' }).held;
  const later = S.holdStep(held, { events: [{ kind: 'account', project: '', session: '', account: { event: 'resumed', profile: 'work' } }], here: false, now: 130, hold: 600, readAt: 0, status: () => '' });
  row('held at the keyboard: dropped once none is stopped', '1', String(later.send.length));
}
const src = fs.readFileSync(path.join(root, 'web/src/sw.js'), 'utf8'), i = src.indexOf('function accountText(');
const say = new Function(src.slice(i, src.indexOf('\n}\n', i) + 2) + '; return accountText;')();
row('the notification: two sessions', 'work: 2 sessions stopped', say(pay([one]).account).title);
row('...one', 'work: 1 session stopped', say({ event: 'org-stopped', profile: 'work', stopped: 1 }).title);

// ── ONE CARD, under every project it has a session of ────────────────────────
const cards = [{ ...at('work', []), sessions: [{ project: 'acme-api', session: 'api-fix' }, { project: 'acme-api', session: 'docs-pass' }, { project: 'acme-web', session: 'onboarding' }] }, at('personal', [])];
row('a profile with nothing stopped has no card', '1', String(Q.stoppedIn(cards).length));
row('its card counts once under each project', 'acme-api 1,acme-web 1', Q.projectChips(Q.stoppedChips(cards)).map(c => `${c.project} ${c.n}`).join(','));
{
  const s = (session, row_, from = '', to = '') => ({ project: 'acme-api', session, row: row_, from, to });
  row('both directions stopped: one set of steps each, the ones to do once first', `keep ${A} → ${B}: api-fix docs-pass | keep ${B} → ${A}: web-nav | copy ${A} → ${B}: scratch | confirm ${A} → ${B}: onboarding`,
    Q.orgGroups([s('onboarding', 'confirm', A, B), s('api-fix', 'keep', A, B), s('web-nav', 'keep', B, A), s('scratch', 'copy', A, B), s('docs-pass', 'keep', A, B)]).map(g => `${g.row} ${g.from} → ${g.to}: ${g.sessions.map(x => x.session).join(' ')}`).join(' | '));
  row('a row this app does not know is read as none', '', Q.orgGroups([s('api-fix', 'exit', A, B)])[0].row);
}
row('...and there lists only that project\'s sessions', 'onboarding', Q.stoppedIn(cards, (r) => r.project === 'acme-web')[0].sessions.map(s => s.session).join(','));
// ONE PROJECT'S PAGE: its tab has the card with that project's sessions alone, and the card counts one.
{
  const share = (project, more = {}, profile = 'work') => { const x = Q.projectShare({ project, profile }, { stopped: cards, ...more }); return `${x.n}: ${x.stopped.map(c => c.sessions.map(s => s.session).join(' ')).join(' | ')}`; };
  row('a project\'s page: two of its sessions, one card, one in its count', '1: api-fix docs-pass', share('acme-api'));
  row('...as many as its chip says, beside what else waits there', '3: api-fix docs-pass', share('acme-api', { items: [{ project: 'acme-api', profile: 'work', id: '1' }], logins: [{ project: 'acme-api', profile: 'work', id: 'l1' }] }));
  row('...none of them in a project with none stopped, nor in one of its name in another profile, nor on another machine', '0: ,0: ,0: ', [share('toolbox'), share('acme-api', {}, 'personal'), share('acme-api@vm')].join(','));
  row('...and none before the page knows its profile', '0', String(Q.projectShare(null, { stopped: cards }).n));
}
