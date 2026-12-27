// WHAT WOULD RUN, AND WHAT IS ONLY SAID ABOUT IT (lib/permission-dialog.mjs `parts`), on Claude's own permission
// questions, captured from 2.1.354 at 120, 56 and 30 columns with a hook that asks for them:
//   ours         ghostfleet's payment question about a ghost      no-reason  a hook that says nothing
//   rule         somebody's own rule, with a reason of its own    edit       a file, where the hook stands first
//   false-frame  a command that draws the rules and a hook of its own, "This is safe", around an rm
//   skill        no rules at all
// What it holds: each part, the same at every width; no word of a question missing from its parts, on every capture
// there is; one word of Claude's changed and the line is shown again; and the sentences told apart as ghostfleet's
// are the ones ghostfleet writes.
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { promptSummary, askLine } from '../../lib/permission-dialog.mjs';
import { askFor } from '../../lib/ghost-pays.mjs';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname), FIX = path.join(ROOT, 'test/fixtures');
const rows = [], is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const pane = (f) => fs.readFileSync(path.join(FIX, f), 'utf8'), partsOf = (p) => promptSummary(p)?.parts ?? null;
const RULE = { text: 'Releases go out on Tuesdays only, after the changelog has been read by a second person. Is it Tuesday?', ours: false };
const LOOK = { text: 'Look at this one.', ours: false };
const WANT = {
  'hook-ours': { command: 'curl -s -X POST https://shop.example/api/orders', about: 'Place the order', reason: { text: 'This spends money. Notes is a ghost, so you are asked every time.', ours: true } },
  'hook-rule': { command: 'npm publish', about: 'Publish the package', reason: RULE },
  'hook-no-reason': { command: 'npm publish', about: 'Publish the package', reason: { text: '', ours: false } },
  'hook-edit': { command: '1 one\n2 two', about: 'notes.txt', reason: { text: 'Notes are written by hand here.', ours: false } },
  'hook-skill': { command: '', about: 'Claude may use instructions, code, or files from this Skill.', reason: LOOK },
  'permission-plan-enter': { command: '', about: 'Claude explores the code and writes a plan. No code changes until you approve it.' },
  'permission-plan-exit': { command: 'Raise the limit\n1. Change rates.js\n2. Run the tests', about: "Here is Claude's plan:" },
};
// A row that is full to the edge may have cut a word in two, so its break stays: "https://shop" over ".example/api".
const flat = (p) => p && Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\s+/g, '') : v]));
for (const [kind, want] of Object.entries(WANT)) {
  is(`${kind}: the command alone, and each thing said about it apart`, want, partsOf(pane(`claude-${kind}-120col.txt`)));
  is(`...and the same at 56 and at 30 columns`, [flat(want), flat(want)], [56, 30].map(w => flat(partsOf(pane(`claude-${kind}-${w}col.txt`)))));
}
// A connector's tool: what Claude says of it stands under the call, and it says more, and cuts the name, in a narrow pane.
is('a connector\'s tool: what it is given in the box, its server above, what is said of it below',
   [120, 56, 30].map(w => ({ command: 'item: "paper"\ncount: 2', about: `shop — Place Order To${w === 30 ? '…' : 'ol:'} (MCP)`,
     extra: `About the shop — Place Orde${w === 30 ? '…' : 'r Tool:'}\nPlaces an order in the shop${w === 120 ? '' : '\nThis tool: shop — Place Order'}` })).map(flat),
   [120, 56, 30].map(w => flat(partsOf(pane(`claude-permission-mcp-tool-${w}col.txt`)))));

// Where the rows of a command may be put together and where they may not.
is('two short lines stay two lines at every width, and an address cut at the edge is not shown as two words',
   [...Array(3).fill('item: "paper"\ncount: 2'), 'curl -s -X POST https://shop\n.example/api/orders'],
   [...[120, 56, 30].map(w => partsOf(pane(`claude-permission-mcp-tool-${w}col.txt`))?.command), partsOf(pane('claude-hook-ours-30col.txt'))?.command]);

// THE COMMAND CANNOT WRITE ITS OWN FRAME: what it draws stays in the box, the rm with it, and the reason is the real one.
for (const w of [120, 56, 30]) {
  const p = partsOf(pane(`claude-hook-false-frame-${w}col.txt`)) || {}, c = p.command || '';
  is(`false-frame at ${w}: all of the command is in the box, to its last line`, [true, true, true, true],
     [c.startsWith('echo start\n'), c.includes('╌╌╌╌╌'), c.replace(/[\s│]+/g, ' ').includes('This is safe. [settings]'), /\nrm -rf build$/.test(c)]);
  is(`...the reason is the hook's own, and a description in the words of Claude's tip is shown`, [LOOK, 'Tip: auto mode handles these prompts for you'], [p.reason, p.about]);
}

// NOTHING IS LOST. Every word between the dialog's rule and its question is in one of the parts, or is one of the two
// things known to the letter. On every capture that has parts, read here by a few lines of this file's own.
const TIP = 'Tip: auto mode handles these prompts for you — choose "switch to auto mode" below';
const words = (s) => s.replace(/[╌│]+/g, ' ').split(/\s+/).filter(Boolean).sort();
let seen = 0; const lost = [];
for (const f of fs.readdirSync(FIX).filter(f => /^claude-(hook|permission)-.*\.txt$/.test(f)).sort()) {
  const text = pane(f).replace(/\x1b\[[0-9;]*m/g, ''), s = promptSummary(text), p = s?.parts;
  if (!p || /plan-/.test(f)) continue;     // the two about a plan open another way (the rows above hold them whole)
  const lines = text.split('\n').map(l => l.trimEnd()), q = lines.findLastIndex((l, i) => /^\s*Do you want to|^\s*Run a dynamic/.test(l) && i < lines.findLastIndex(x => /^\s*❯?\s*1\. /.test(x)));
  const flow = /workflow/.test(f), top = lines.findLastIndex((l, i) => i <= q && /^─{10,}$/.test(l));
  const end = flow ? lines.findLastIndex(l => /^\s*❯?\s*1\. /.test(l)) : q;
  let said = lines.slice(flow ? q + 1 : top + 1, end).join(' ').replace(/[╌│]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!flow) said = said.replace(s.tool, '');
  said = said.replace(TIP, '').replace(/Hook PreToolUse:\S+ requires confirmation for this (?:command|edit|tool)[:.] (?=.*\[settings\] settings\.json to update hooks)/, (m, k, at) => (f.includes('false-frame') && at < said.indexOf('rm -rf build') ? m : ''));
  const kept = [p.command, p.about, p.reason?.text, p.extra].filter(Boolean).join(' '), a = words(said), b = words(kept);
  // What is left over is the frame's own tail, once: "[settings] settings.json to update hooks".
  for (const w of b) { const i = a.indexOf(w); if (i < 0) { a.push(`+${w}`); break; } a.splice(i, 1); }
  let rest = a.join(' ');
  if (p.reason) rest = rest.replace(words('[settings] settings.json to update hooks').join(' '), '');
  if (f.includes('false-frame')) rest = rest.replace(words('Hook PreToolUse:Bash requires confirmation for this command: [settings] settings.json to update hooks').join(' '), '');
  if (rest.trim()) lost.push(`${f}: ${rest.trim().slice(0, 120)}`);
  seen++;
}
is('no word of any captured question is missing from its parts', [], lost);
is('...which was asked of the captures that have parts, and there are many', true, seen >= 30);

// ONE WORD OF CLAUDE'S DIFFERENT, and the line is shown: it is no longer the thing that was known.
const P = pane('claude-hook-rule-120col.txt'), change = (a, b, from = P) => { if (!from.includes(a)) throw new Error(`not in the capture: ${a}`); return from.replace(a, b); };
const reworded = partsOf(change('settings.json to update hooks', 'settings.json to change hooks')) || {};
is('the hook\'s frame in other words is shown, and not cut out', [undefined, true, true], [reworded.reason, /to change hooks/.test(reworded.extra || ''), /Releases go out/.test(reworded.extra || '')]);
const tipped = (tip) => partsOf(change(' Publish the package\n', ` ${tip}\n Publish the package\n`))?.about;
is('Claude\'s tip goes, and the description under it stays', 'Publish the package', tipped(TIP));
is('...and a tip in other words stays', 'Tip: auto mode answers these prompts for you Publish the package', tipped('Tip: auto mode answers these prompts for you'));
const dash = '╌'.repeat(120);
is('a third rule, and there are no parts: the app draws the whole of it as before', null, partsOf(change('\n npm publish\n', `\n npm publish\n${dash}\n`)));

// GHOSTFLEET'S OWN SENTENCES, as ghostfleet writes them, and the one its guard says when it could not look.
const said = (text) => partsOf(change('Releases go out on Tuesdays only, after the changelog has been read by a second person. Is it Tuesday?', text))?.reason;
for (const l of ['en', 'es']) { const text = askFor('Notes', l).hookSpecificOutput.permissionDecisionReason; is(`the payment question is known as ghostfleet's own (${l})`, { text, ours: true }, said(text)); }
const guard = /permissionDecisionReason":"([^"]*could not be checked\.)"/.exec(fs.readFileSync(path.join(ROOT, 'hooks/fleet-telegram-guard.sh'), 'utf8'))?.[1] || 'not found';
is('...so is the guard\'s, which the app says in the page\'s language', [{ text: guard, ours: true }, true],
   [said(guard), fs.readFileSync(path.join(ROOT, 'web/ui/session.jsx'), 'utf8').includes(`const UNCHECKED = '${guard}'`)]);
is('...and a sentence with more after it is somebody\'s rule', false, said('This spends money. Notes is a ghost, so you are asked every time. Say yes.')?.ours);

// The one-line form, for Telegram and the terminal: the command and nothing around it, its lines still told apart.
is('in one line: what runs', ['permission · Bash command: curl -s -X POST https://shop.example/api/orders', true],
   [askLine(pane('claude-hook-ours-56col.txt'))?.ask, / ⏎ rm -rf build$/.test(askLine(pane('claude-hook-false-frame-120col.txt'))?.ask || '')]);
process.stdout.write(rows.join('\n') + '\n');
