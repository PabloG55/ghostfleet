// PLAIN WORDS (web/ui/words): what a person who has never opened a terminal reads. Three things,
// each asserted in both directions, because a check that can only pass proves nothing:
//   1. the SWEEP: no string a Ghosts-mode screen can reach holds a word the owner's audit listed as
//      never reaching this person (terminal, port, session, token, quota, passkey ...), in English
//      and in Spanish. The reach is READ from the source: every t('key') in the screens of the
//      first-run path, plus the named keys other screens share with it, so the next string added
//      to one of those screens is swept without anyone remembering to list it. Developer-only text
//      lives under `pair.fix.` (the sheet behind "How to fix it on the computer") and is the one
//      exemption; it is checked to exist and to be opened by a button, not skipped silently.
//   2. the PERMISSION LABELS (web/ui/permission-labels.js): each recognised Claude option maps to
//      its plain sentence, an unknown one keeps its own label, and no label carries a key hint.
//   3. the CHOOSER's skip (mode.jsx skipsChooser): only a list that has arrived and is empty skips.
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';
import { permissionOption, permissionOptions } from '../../web/ui/permission-labels.js';
import { promptOn } from '../../lib/permission-dialog.mjs';
import { skipsChooser, awaitsProjects } from '../../web/ui/mode-skip.js';

const WEB = path.resolve(new URL('../../web', import.meta.url).pathname);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));

// The audit's "never" list. Spanish: the same words as Spanish says them. `sesión` alone is not
// listed, because "iniciar sesión" is signing in, which a person does say.
const NEVER_EN = /\b(terminal|commands?|ports?|localhost|sessions?|worktrees?|tmux|sockets?|tokens?|fleet profile|hosts?|servers?|daemon|WSL|Ubuntu|Linux|root|Node\.js|HTTPS|tailnet|Serve|Funnel|enrol\w*|redirect URL|relay|quota|5h|7d|hibernat\w*|passkeys?|exhaust\w*)\b/i;
const NEVER_ES = /\b(terminal|comandos?|puertos?|localhost|sesiones|worktrees?|tmux|sockets?|tokens?|perfil de flota|hosts?|servidor(es)?|daemon|WSL|Ubuntu|Linux|root|HTTPS|tailnet|Serve|Funnel|registr\w*|relay|cupo|5h|7d|hibern\w*|passkeys?|agotad\w*)\b/i;
const bare = (s) => String(s).replace(/\{[^}]*\}/g, '');
const keysIn = (f) => [...fs.readFileSync(path.join(WEB, f), 'utf8').matchAll(/\bt\(\s*['"`]([\w.]+)/g)].map(m => m[1]).filter(k => !k.endsWith('.'));

// The screens of the first-run path, and the keys the other screens share with it.
const SCREENS = ['src/lock.jsx', 'ui/mode.jsx', 'ui/phonepair.jsx', 'ui/claude-signin.jsx', 'ui/gate.jsx'];
const NAMED = ['ghosts.signinSay', 'ghosts.signinHint', 'ghosts.needsSignin', 'phone.offline', 'phone.offlineNever', 'chat.offline',
  'sess.bypass.ghost', 'sess.bypass.agent', 'sess.bypass.more', 'sess.bypass.no', 'sess.bypass.yes', 'sess.checkCmd', 'sess.opt.yes', 'sess.opt.yesAlways', 'sess.opt.yesEdits', 'sess.opt.yesAuto', 'sess.opt.no', 'sess.asksPermission',
  'lock.asking', 'lock.scan.again', 'lock.windowClosed', 'dev.mac.enrol', 'dev.phone.enrol', 'dev.mac.enrolBtn', 'dev.phone.enrolBtn',
  'pair.missing.name', 'pair.missing.tls', 'pair.missing.serve', 'pair.missing.down', 'pair.fixHow', 'pair.fix.title',
  'sea.empty', 'sea.emptyGhosts', 'secrets.scope', 'secrets.scopeHost', 'connect.hint', 'status.asleep.hint',
  'status.limit', 'status.limit.hint', 'status.parked.hint', 'sess.quotaBack', 'sess.resumeOnQuota', 'acct.exhausted', 'acct.profExhausted',
  'phone.event.limit', 'phone.event.limit.hint', 'phone.event.limit.verb', 'phone.state.limit', 'look.warn', 'group.rest.hint',
  'mode.title', 'mode.ghostfleet', 'mode.ghostfleetBody', 'mode.ghosts', 'mode.ghostsBody', 'settings.appMode', 'settings.appModeHint',
  'phone.code', 'phone.callback', 'phone.finishLogin', 'phone.noSensor', 'phone.forget'];
// Keys built from a variable (lock.scan.${why}, pair.missing.${r}, dev.${kind}.enrol) are read as their whole families.
const FAMILIES = Object.keys(en).filter(k => /^(lock|pair|dev)\./.test(k));
const reach = new Set([...SCREENS.flatMap(keysIn), ...NAMED, ...FAMILIES].filter(k => !k.startsWith('pair.fix.') || k === 'pair.fix.title'));
is('the sweep reaches the first-run screens (a broken reader would sweep nothing)', true, reach.size >= 80);
const hits = [];
for (const k of [...reach].sort()) {
  if (en[k] != null && NEVER_EN.test(bare(en[k]))) hits.push(`en ${k}: ${en[k]}`);
  if (es[k] != null && NEVER_ES.test(bare(es[k]))) hits.push(`es ${k}: ${es[k]}`);
}
is('no string on the first-run path holds a word from the never list', [], hits);
const missing = [...reach].filter(k => en[k] == null || es[k] == null);
is('every swept key exists in English and Spanish', [], missing);
// The other direction: the patterns do match what they are there to catch.
is('the English pattern catches the old words', [true, true, true, true],
   ['Out of quota', 'run fleet-serve enroll in its terminal', 'Register a passkey', 'The server is not answering'].map(s => NEVER_EN.test(s)));
is('the Spanish pattern catches the old words', [true, true, true],
   ['Sin cupo', 'En una terminal de esta Mac', 'El servidor no responde'].map(s => NEVER_ES.test(s)));
is('...and stays quiet on the new ones', [false, false, false],
   ["Your Claude plan's allowance is used up until 17:00.", 'Tu teléfono todavía no llega a esta computadora.', 'Inicia sesión en Claude y podrá ponerse a trabajar.'].map((s, i) => (i === 0 ? NEVER_EN : NEVER_ES).test(s)));
// The exemption is real: the developer's sheet has its sentence for every reason (the commands are in
// phonepair.jsx FIX_CMD and are read off the drawn sheet by plain-words-browser.mjs).
is('the developer sheet has a sentence for each reason', [], ['name', 'tls', 'serve', 'down'].filter(r => !en[`pair.fix.${r}`] || !es[`pair.fix.${r}`]));
is('...and the sentence beside it names no command', [], ['name', 'tls', 'serve', 'down'].filter(r => /fleet-serve|tailscale (cert|serve)|serve\.json/.test(en[`pair.missing.${r}`] + es[`pair.missing.${r}`])));

// ── the permission card ──
const OPTS = [
  ['Yes', 'sess.opt.yes'],
  ['Yes, allow all edits during this session (shift+tab)', 'sess.opt.yesEdits'],
  ['Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)', 'sess.opt.yesEdits'],
  ["Yes, and don't ask again for npm commands in /work/acme-api", 'sess.opt.yesAlways'],
  ['No, and tell Claude what to do differently (esc)', 'sess.opt.no'],
  ['No, and tell Codex what to do differently (esc)', 'sess.opt.no'],
  ['No', 'sess.opt.no'],
  ['Yes (y)', 'sess.opt.yes'],
  ['Yes, and switch to auto mode · auto mode handles these prompts for you', 'sess.opt.yesAuto'],
  ['Yes, and switch to auto mode (shift+tab)', 'sess.opt.yesAuto'],
];
for (const [label, key] of OPTS) is(`permission: "${label.slice(0, 48)}" is ${key}`, key, permissionOption(label).key);
is('permission: an option it does not know keeps its own label (no key)', [null, ''], [permissionOption('Maybe later').key, permissionOption('Maybe later').kind]);
is('permission: nothing in its sentences carries a key hint or a developer word', [], ['sess.opt.yes', 'sess.opt.yesAlways', 'sess.opt.yesEdits', 'sess.opt.yesAuto', 'sess.opt.no'].flatMap(k => [en[k], es[k]]).filter(s => /shift|tab\)|esc|accept edits|worktree|session/i.test(s)));
is('permission: the three plain labels the brief names', ['Yes', "Yes, and don't ask again about file changes in this chat", 'No, tell it something else'],
   [en['sess.opt.yes'], en['sess.opt.yesEdits'], en['sess.opt.no']]);
// A YES THAT DOES MORE NEVER READS AS A PLAIN ONE. "Yes, and switch to auto mode" was drawn as a second
// "Yes", so one of two equal buttons stopped the questions for the rest of the session. The four are
// Claude 2.1.354's own, off a real pane; the words are read in both languages.
const FOUR = ['Yes', "Yes, and don't ask again for npm install and npm test commands in ~/work/acme-api", 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No'];
const drawn = (labels, table) => permissionOptions(labels.map((label, i) => ({ n: String(i + 1), label })), (k) => table[k]);
for (const [lang, table] of [['en', en], ['es', es]])
  is(`permission: ${lang}: the four answers of a real question, each in its own words, numbered and tinted`,
     [['1', table['sess.opt.yes'], 'yes'], ['2', table['sess.opt.yesAlways'], 'yes'], ['3', table['sess.opt.yesAuto'], 'yes'], ['4', table['sess.opt.no'], 'no']], drawn(FOUR, table).map(o => [o.n, o.text, o.kind]));
is('permission: the third says who decides from then on, and for how long', ['Yes, and let Claude decide by itself from now on in this chat', 'Sí, y que Claude decida por su cuenta desde ahora en este chat'], [en['sess.opt.yesAuto'], es['sess.opt.yesAuto']]);
const WHOLE = ['Yes, and always allow access to ~/work/acme-api from this project', 'Yes, and switch to auto mode for every project', 'Yes (for every project)', "Yes, and don't ask again", 'Yes, proceed (y)', 'No, and stop the other sessions', 'No (and close it)', 'Not now'];
// One question each: beside one another the look-alike rule would show them whole and hide a loose match.
for (const [lang, table] of [['en', en], ['es', es]])
  is(`permission: ${lang}: a yes or a no it does not know is shown whole, as Claude wrote it`, WHOLE, WHOLE.map(l => drawn([l], table)[0].text));
is('...in the tint of a yes or a no, and of neither when it is neither', ['yes', 'yes', 'yes', 'yes', 'yes', 'no', 'no', ''], drawn(WHOLE, en).map(o => o.kind));
// Two that would read the same are each shown whole, and the ones beside them keep our words.
const TWO = ['Yes', "Yes, and don't ask again for npm install commands in ~/work/acme-api", "Yes, and don't ask again for npm commands in ~/work", 'No'];
for (const [lang, table] of [['en', en], ['es', es]])
  is(`permission: ${lang}: two answers that would read the same are both shown whole`, [table['sess.opt.yes'], TWO[1], TWO[2], table['sess.opt.no']], drawn(TWO, table).map(o => o.text));
// Every permission question captured from a real pane: no two answers alike, and a bare word only for a bare label.
const FIX = path.join(WEB, '../test/fixtures'), asked = fs.readdirSync(FIX).filter(f => f.endsWith('.txt')).map(f => [f, promptOn(fs.readFileSync(path.join(FIX, f), 'utf8'))]).filter(([, p]) => p && p.kind === 'permission' && !p.signin);
is('permission: the captured questions are read (none would prove nothing)', true, asked.length >= 8);
is('permission: ...and in none of them do two answers read the same, or does a longer Yes read as a plain one', [], asked.filter(([, p]) => [en, es].some(table => {
  const out = permissionOptions(p.options, (k) => table[k]);
  return new Set(out.map(o => o.text)).size !== out.length || out.some((o, i) => o.text === table['sess.opt.yes'] && !/^Yes(?: \(\w\))?$/.test(p.options[i].label));
})).map(([f]) => f));
// The number each button sends is the option's own: session.jsx answers String(o.n) whatever the label.
const sj = fs.readFileSync(path.join(WEB, 'ui/session.jsx'), 'utf8');
is('permission: a tap still sends the option\'s own number', true, /onClick=\{\(\) => onAnswer\(String\(o\.n\), false\)\}/.test(sj));
is('permission: the original label is no longer drawn under a recognised one', false, /op\.sub/.test(sj));

// ── the chooser's skip ──
is('chooser: an empty list skips it', true, skipsChooser([]));
is('chooser: a list with a project does not', false, skipsChooser([{ name: 'acme-api' }]));
is('chooser: a list not yet arrived (undefined) or not offered (null) is not an empty fleet', [false, false], [skipsChooser(undefined), skipsChooser(null)]);
is('chooser: only an undefined list is waited for', [true, false, false], [awaitsProjects(undefined), awaitsProjects(null), awaitsProjects([])]);

process.stdout.write(rows.join('\n') + '\n');
