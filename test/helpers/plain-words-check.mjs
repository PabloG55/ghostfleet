// PLAIN WORDS (web/ui/words): what a person who has never opened a terminal reads. Four things,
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
//   3. WHERE A REVIEW STANDS (web/ui/review-words.js): every label lib/shots.mjs can give, in both languages.
//   4. WHICH APP, with nobody asked (lib/ui-mode.mjs): Ghosts for whoever has not chosen, the choice for whoever
//      has, and on a read that says nothing the app this browser showed last, never the whole one on a guess.
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';
import { permissionNote, permissionOption, permissionOptions, permissionTitle } from '../../web/ui/permission-labels.js';
import { promptOn, promptSummary } from '../../lib/permission-dialog.mjs';
import { MODES, DEFAULT_MODE, saysMode, modeOf } from '../../lib/ui-mode.mjs';
import { runState } from '../../lib/shots.mjs';
import { runWords } from '../../web/ui/review-words.js';
import { setLangSource } from '../../web/ui/i18n.js';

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
const NAMED = ['ghosts.signinSay', 'ghosts.signinHint', 'ghosts.needsSignin', 'phone.offline', 'phone.offlineNever', 'phone.noNetwork', 'phone.noNetworkNever', 'chat.offline',
  'sess.bypass.ghost', 'sess.bypass.agent', 'sess.bypass.more', 'sess.bypass.no', 'sess.bypass.yes', 'sess.checkCmd', 'sess.opt.yes', 'sess.opt.yesAlways', 'sess.opt.yesEdits', 'sess.opt.yesUse', 'sess.opt.yesRead', 'sess.opt.yesReadChat', 'sess.opt.yesFor', 'sess.opt.yesStarting', 'sess.opt.yesEditsIn', 'sess.opt.agents', 'sess.opt.script', 'sess.opt.summary', 'sess.opt.planFirst', 'sess.opt.yesAsk', 'sess.opt.planChange', 'sess.agentsSaved', 'sess.opt.yesAuto', 'sess.opt.no', 'sess.asksPermission',
  'lock.asking', 'lock.scan.again', 'lock.windowClosed', 'dev.mac.enrol', 'dev.phone.enrol', 'dev.mac.enrolBtn', 'dev.phone.enrolBtn',
  'pair.missing.name', 'pair.missing.tls', 'pair.missing.serve', 'pair.missing.down', 'pair.fixHow', 'pair.fix.title',
  'sea.empty', 'sea.emptyGhosts', 'secrets.scope', 'secrets.scopeHost', 'connect.hint', 'status.asleep.hint',
  'status.limit', 'status.limit.hint', 'status.parked.hint', 'sess.quotaBack', 'sess.resumeOnQuota', 'acct.exhausted', 'acct.profExhausted',
  'phone.event.limit', 'phone.event.limit.hint', 'phone.event.limit.verb', 'phone.state.limit', 'look.warn', 'group.rest.hint',
  'mode.ghosts', 'mode.ghostfleet', 'mode.toFleet', 'mode.wayBack', 'settings.appMode', 'settings.appModeHint',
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
  ["Yes, and don't ask again for npm commands in /work/acme-api", 'sess.opt.yesFor'],
  ["Yes, and don't ask again for this tool in this project", 'sess.opt.yesAlways'],
  ['No, and tell Claude what to do differently (esc)', 'sess.opt.no'],
  ['No, and tell Codex what to do differently (esc)', 'sess.opt.no'],
  ['No', 'sess.opt.no'],
  ['Yes (y)', 'sess.opt.yes'],
  ['Yes, and switch to auto mode · auto mode handles these prompts for you', 'sess.opt.yesAuto'],
  ['Yes, and switch to auto mode (shift+tab)', 'sess.opt.yesAuto'],
];
for (const [label, key] of OPTS) is(`permission: "${label.slice(0, 48)}" is ${key}`, key, permissionOption(label).key);
is('permission: an option it does not know keeps its own label (no key)', [null, ''], [permissionOption('Maybe later').key, permissionOption('Maybe later').kind]);
is('permission: nothing in its sentences carries a key hint or a developer word', [], ['sess.opt.yes', 'sess.opt.yesAlways', 'sess.opt.yesEdits', 'sess.opt.yesUse', 'sess.opt.yesRead', 'sess.opt.yesReadChat', 'sess.opt.yesFor', 'sess.opt.yesStarting', 'sess.opt.yesEditsIn', 'sess.opt.agents', 'sess.opt.script', 'sess.opt.summary', 'sess.opt.planFirst', 'sess.opt.yesAsk', 'sess.opt.planChange', 'sess.agentsSaved', 'sess.opt.yesAuto', 'sess.opt.no'].flatMap(k => [en[k], es[k]]).filter(s => /shift|tab\)|esc|accept edits|worktree|session/i.test(s)));
is('permission: the three plain labels the brief names', ['Yes', "Yes, and don't ask again in this chat about changing or deleting files", 'No, tell it something else'],
   [en['sess.opt.yes'], en['sess.opt.yesEdits'], en['sess.opt.no']]);
// A YES THAT DOES MORE NEVER READS AS A PLAIN ONE. "Yes, and switch to auto mode" was drawn as a second
// "Yes", so one of two equal buttons stopped the questions for the rest of the session. The four are
// Claude 2.1.354's own, off a real pane; the words are read in both languages.
const FOUR = ['Yes', "Yes, and don't ask again for npm install and npm test commands in ~/work/acme-api", 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No'];
const drawn = (labels, table) => permissionOptions(labels.map((label, i) => ({ n: String(i + 1), label })), (k) => table[k]);
for (const [lang, table] of [['en', en], ['es', es]])
  is(`permission: ${lang}: the four answers of a real question, each in its own words, numbered and tinted`,
     [['1', table['sess.opt.yes'], 'yes'], ['2', `${table['sess.opt.yesFor']} npm install and npm test`, 'yes'], ['3', table['sess.opt.yesAuto'], 'yes'], ['4', table['sess.opt.no'], 'no']], drawn(FOUR, table).map(o => [o.n, o.text, o.kind]));
is('permission: the third says who decides from then on, and for how long', ['Yes, and let Claude decide by itself from now on in this chat', 'Sí, y que Claude decida por su cuenta desde ahora en este chat'], [en['sess.opt.yesAuto'], es['sess.opt.yesAuto']]);
const WHOLE = ['Yes, and always allow access to ~/work/acme-api from every project', 'Yes, allow all edits in ~/work during this session', 'Yes, and accept edits (everywhere)', 'Yes, and switch to auto mode for every project', 'Yes (for every project)', "Yes, and don't ask again", "Yes, and don't ask again for anything", "Yes, and don't ask again for this tool in every project", 'Yes, proceed (y)', 'No, and stop the other sessions', 'No (and close it)', 'Not now'];
// One question each: beside one another the look-alike rule would show them whole and hide a loose match.
for (const [lang, table] of [['en', en], ['es', es]])
  is(`permission: ${lang}: a yes or a no it does not know is shown whole, as Claude wrote it`, WHOLE, WHOLE.map(l => drawn([l], table)[0].text));
is('...in the tint of a yes or a no, and of neither when it is neither', ['yes', 'yes', 'yes', 'yes', 'yes', 'yes', 'yes', 'yes', 'yes', 'no', 'no', ''], drawn(WHOLE, en).map(o => o.kind));
// Two that would read the same are each shown whole, and the ones beside them keep our words.
const TWO = ['Yes', "Yes, and don't ask again for npm commands in ~/work/acme-api", "Yes, and don't ask again for npm commands in ~/work", 'No'];
for (const [lang, table] of [['en', en], ['es', es]])
  is(`permission: ${lang}: two answers that would read the same are both shown whole`, [table['sess.opt.yes'], TWO[1], TWO[2], table['sess.opt.no']], drawn(TWO, table).map(o => o.text));
// Every permission question captured from a real pane: no two answers alike, and a bare word only for a bare label.
const FIX = path.join(WEB, '../test/fixtures'), asked = fs.readdirSync(FIX).filter(f => f.endsWith('.txt')).map(f => [f, promptOn(fs.readFileSync(path.join(FIX, f), 'utf8'))]).filter(([, p]) => p && p.kind === 'permission' && !p.signin);
is('permission: the captured questions are read (none would prove nothing)', true, asked.length >= 8);
is('permission: ...and in none of them do two answers read the same, or does a longer Yes read as a plain one', [], asked.filter(([, p]) => [en, es].some(table => {
  const out = permissionOptions(p.options, (k) => table[k], p.tool);
  return new Set(out.map(o => o.text)).size !== out.length || out.some((o, i) => o.text === table['sess.opt.yes'] && !/^Yes(?: \(\w\))?$/.test(p.options[i].label));
})).map(([f]) => f));
// The number each button sends is the option's own: session.jsx answers String(o.n) whatever the label.
const sj = fs.readFileSync(path.join(WEB, 'ui/session.jsx'), 'utf8');
is('permission: a tap still sends the option\'s own number', true, /onClick=\{\(\) => onAnswer\(String\(o\.n\), false\)\}/.test(sj));
is('permission: the original label is no longer drawn under a recognised one', false, /op\.sub/.test(sj));
// ── the card's title ──
// WHAT WILL HAPPEN, and not what the tool is called. Each of Claude's titles, read off a pane that shows it.
const said = (table) => (k, p = {}) => String(table[k] ?? `no ${k}`).replace(/\{(\w+)\}/g, (m, n) => p[n] ?? m);
const onPane = (f) => promptSummary(fs.readFileSync(path.join(FIX, `${/^codex-/.test(f) ? '' : 'claude-'}${f}.txt`), 'utf8'));
const TITLED = [
  ['hook-ours-56col', 'Bash command', 'Run a command', 'Ejecutar un comando'],
  ['permission-unsandboxed-56col', 'Bash command · unsandboxed', 'Run a command without its usual limits', 'Ejecutar un comando sin sus límites habituales'],
  ['permission-create-56col', 'Create file', 'Make a new file', 'Crear un archivo'],
  ['permission-overwrite-56col', 'Overwrite file', 'Replace a whole file', 'Reemplazar un archivo completo'],
  ['permission-edit-56col', 'Edit file', 'Change a file', 'Cambiar un archivo'],
  ['permission-notebook-56col', 'Edit notebook', 'Change a file', 'Cambiar un archivo'],
  ['permission-read-56col', 'Read file', 'Read a file', 'Leer un archivo'],
  ['permission-fetch-56col', 'Fetch', 'Read a web page', 'Leer una página web'],
  ['permission-search-56col', 'Tool use', 'Search the web', 'Buscar en internet'],
  ['permission-mcp-tool-120col', 'Tool use', 'Use a connected app', 'Usar una app conectada'],
  ['permission-mcp-tool-30col', 'Tool use', 'Use a connected app', 'Usar una app conectada'],
  ['hook-skill-56col', 'Use skill "release-notes"?', 'Use the skill “release-notes”', 'Usar la habilidad “release-notes”'],
  ['permission-workflow-56col', 'Run a dynamic workflow', 'Put several agents to work at once', 'Poner a trabajar a varios agentes a la vez'],
  ['permission-plan-enter-56col', 'Enter plan mode', 'Make a plan first, and change nothing yet', 'Hacer primero un plan, sin cambiar nada todavía'],
  ['permission-plan-exit-56col', 'Ready to code?', 'Start on this plan', 'Empezar con este plan'],
  ['permission-mcp-signin', 'mcp__acme_stub__complete_authentication', 'Sign in to a connected app', 'Iniciar sesión en una app conectada'],
];
for (const [f, theirs, inEn, inEs] of TITLED) { const p = onPane(f); is(`title: "${theirs}" (${f}) says what will happen, in both languages`, [theirs, inEn, inEs], [p?.tool, permissionTitle(p, said(en)), permissionTitle(p, said(es))]); }
// One it does not know, or knows only the beginning of, is Claude's own.
const STRANGE = ['Delete file', 'Bash command · as root', 'Create file and share it', 'constructor'];
is('title: one it does not know stays as Claude wrote it', STRANGE, STRANGE.map(tool => permissionTitle({ tool }, said(es))));
is('title: a tool that only mentions an app or a search is not taken for one', ['Use a tool', 'Use a tool', 'Use a tool'],
   [{ about: 'Asks about (MCP) things' }, { command: 'Look up Web Search("x")' }, undefined].map(parts => permissionTitle({ tool: 'Tool use', parts }, said(en))));
// THE ANSWERS OF ONE QUESTION, each off the pane that shows it, with its number and its tint.
const ANSWERED = [
  ['permission-workflow-56col', [['1', 'Yes, put them to work', 'Sí, ponlos a trabajar', 'yes'], ['2', 'Show the code it would run', 'Mostrar el código que ejecutaría', ''], ['3', 'No, tell it something else', 'No, dile otra cosa', 'no']]],
  ['permission-workflow-script-56col', [['1', 'Yes, put them to work', 'Sí, ponlos a trabajar', 'yes'], ['2', 'Go back to the summary', 'Volver al resumen', ''], ['3', 'No, tell it something else', 'No, dile otra cosa', 'no']]],
  ['permission-plan-enter-30col', [['1', 'Yes, and change nothing until I approve its plan', 'Sí, y que no cambie nada hasta que yo apruebe su plan', 'yes'], ['2', 'No, tell it something else', 'No, dile otra cosa', 'no']]],
  ['permission-plan-exit-30col', [['1', en['sess.opt.yesAuto'], es['sess.opt.yesAuto'], 'yes'], ['2', 'Yes, but ask me before changing or deleting a file', 'Sí, pero pregúntame antes de cambiar o borrar un archivo', 'yes'],
    ['3', 'No, tell it what to change in the plan', 'No, dile qué cambiar en el plan', 'no']]],
];
for (const [f, want] of ANSWERED) { const p = onPane(f), l = permissionOptions(p?.options, said(en), p?.tool), m = permissionOptions(p?.options, said(es), p?.tool);
  is(`answers: ${f}: each says what follows from it, in both languages, on its own number`, want, l.map((o, i) => [o.n, o.text, m[i].text, o.kind])); }
// AN ANSWER ABOUT ONE FOLDER OR ONE KIND OF COMMAND says what follows and names it, whole in its text for a page that
// draws only that, and apart for one that draws it as code. A path broken at 30 columns keeps the break Claude made.
const OUT = '/private/tmp/gf-cap/outside', NAMES = [
  ['permission-folder-56col', '2', 'Yes, and let this project use this folder', 'Sí, y que este proyecto pueda usar esta carpeta', '/private/tmp/gf-cap/acme-api'],
  ['permission-read-project-56col', '2', 'Yes, and let this project read this folder', 'Sí, y que este proyecto pueda leer esta carpeta', OUT],
  ['permission-read-56col', '2', 'Yes, and let it read this folder for the rest of this chat', 'Sí, y que lea esta carpeta durante el resto de este chat', OUT],
  ...[['permission-bash-30col', 'npm publish *'], ['permission-dashed', 'mkdir -p build/cache and rm -rf build/cache'], ['permission-fetch-56col', 'shop.example'], ['permission-mcp-tool-120col', 'shop — Place Order']]
    .map(([f, what]) => [f, '2', "Yes, and don't ask again in this project for", 'Sí, y no vuelvas a preguntar en este proyecto por', what]),
  ['codex-approval', '2', "Yes, and don't ask again when it starts with", 'Sí, y no vuelvas a preguntar cuando empiece por', 'touch /private/tmp/gf-cap/notes.txt'],
  ...[['56', OUT], ['120', OUT], ['30', '/private/tmp/gf-cap/out side']].map(([w, at]) => [`permission-edit-outside-${w}col`, '2',
    "Yes, and don't ask again in this chat about changing or deleting files, in this folder too", 'Sí, y no vuelvas a preguntar en este chat por cambiar o borrar archivos, tampoco en esta carpeta', at]),
];
for (const [f, n, inEn, inEs, what] of NAMES) { const p = onPane(f), one = (t) => { const o = permissionOptions(p?.options, said(t), p?.tool).find(x => x.n === n) || {}; return [o.said, o.what, o.text, o.kind]; };
  is(`answers: ${f}: what follows, and the folder or the pattern as Claude wrote it`, [[inEn, what, `${inEn} ${what}`, 'yes'], [inEs, what, `${inEs} ${what}`, 'yes']], [one(en), one(es)]); }
is('answers: two folders in one question are told apart by their names', ['a', 'b'].map(d => `${en['sess.opt.yesUse']} ~/work/${d}`),
   permissionOptions(['a', 'b'].map((d, i) => ({ n: String(i + 1), label: `Yes, and always allow access to ~/work/${d} from this project` })), said(en)).map(o => o.text));
const THEIRS = ['Yes, run it', 'View raw script', 'Yes, and use auto mode', 'Yes, manually approve edits', 'Tell Claude what to change'], options = THEIRS.map((label, i) => ({ n: String(i + 1), label }));
is('answers: under any other title the same labels stay as Claude wrote them', [THEIRS, THEIRS, THEIRS], ['Bash command', 'constructor', undefined].map(tool => permissionOptions(options, said(es), tool).map(o => o.text)));
is('answers: ...and so does one that says a word more', ['Yes, run it every time', 'Yes, and use auto mode for every project'],
   [['Yes, run it every time', 'Run a dynamic workflow'], ['Yes, and use auto mode for every project', 'Ready to code?']].map(([label, tool]) => permissionOptions([{ n: '1', label }], said(en), tool)[0].text));
is('answers: what a yes to the agents leaves saved is said there, and nowhere else', [en['sess.agentsSaved'], es['sess.agentsSaved'], ''],
   [permissionNote(onPane('permission-workflow-56col'), said(en)), permissionNote(onPane('permission-workflow-56col'), said(es)), permissionNote(onPane('hook-ours-56col'), said(en))]);
// Claude's answers still in its own words, by name. None in the captures there are: a new one shows up here.
const own = new Set(asked.filter(([f]) => /^claude-/.test(f)).flatMap(([f]) => { const p = promptSummary(fs.readFileSync(path.join(FIX, f), 'utf8')); return permissionOptions(p.options, (k) => k, p.tool).map(o => o.text).filter(l => !l.startsWith('sess.')); })
  .map(l => l.replace(/(access to|reading from) .+ (from|during)/, '$1 … $2').replace(/(again for:) .+/, '$1 …')));
is('answers: the ones of Claude\'s that are still in its own words', [], [...own].sort());
// EVERY CAPTURE THERE IS, of any agent: the ones whose title we do not know. A new one shows up here by name.
is('title: the captures whose title is not known', [], asked.map(([f]) => [f, promptSummary(fs.readFileSync(path.join(FIX, f), 'utf8'))])
  .filter(([, p]) => p?.kind === 'permission' && permissionTitle(p, () => '') !== '').map(([f, p]) => `${f}: ${p.tool}`));

// ── where a review stands ── the computer's own label for every way of marking a recording and three pictures, one of them
// flagged by the run, as the list of reviews says it. A label it does not know would come out in English in both.
const inWords = (l, label) => { setLangSource(() => l); try { return runWords(label); } finally { setLangSource(() => 'en'); } };
const film = { video: 'flow.mp4', steps: [{ n: 1, notes: ['answered 404'] }] }, stills = { steps: [{ n: 1, notes: [] }, { n: 2, notes: [] }, { n: 3, notes: ['answered 404'] }] };
const ways = ['', 'approve', 'reject'].map(v => [film, { flow: { v } }]), V = ['', 'ok', 'problem', 'skip'];
for (const a of V) for (const b of V) for (const c of V) for (const note of ['', 'known']) ways.push([stills, { 1: { v: a }, 2: { v: b }, 3: { v: c, note } }]);
const labels = [...new Set(ways.map(([m, v]) => runState(m, v).label))].sort();
is('a review: each label the computer gives, in English', { '1 flagged': '1 flagged', '1 problem': '1 problem', '1 unreviewed': '1 not reviewed', '2 problem': '2 problems', '2 unreviewed': '2 not reviewed', '3 problem': '3 problems', approved: 'approved', rejected: 'rejected', unreviewed: 'not reviewed' },
   Object.fromEntries(labels.map(x => [x, inWords('en', x)])));
is('a review: ...and in Spanish', { '1 flagged': '1 con alerta', '1 problem': '1 problema', '1 unreviewed': '1 sin revisar', '2 problem': '2 problemas', '2 unreviewed': '2 sin revisar', '3 problem': '3 problemas', approved: 'aprobado', rejected: 'rechazado', unreviewed: 'sin revisar' },
   Object.fromEntries(labels.map(x => [x, inWords('es', x)])));
is('a review: a label nobody knows here is shown as it came, and none is no word', ['on hold', '2 on hold', 'constructor', '', ''], ['on hold', '2 on hold', 'constructor', '', undefined].map(x => inWords('es', x)));
is('a review: the list shows no label of the computer as it came', [], [...fs.readFileSync(path.join(WEB, 'ui/reviews.jsx'), 'utf8').matchAll(/(.{9})\w+(?:\.latest)?\.state\?\.label/g)].map(m => m[1]).filter(x => x !== 'runWords('));

// ── which app ──
is('which app: the default is Ghosts, and it is one of the two', ['ghosts', true], [DEFAULT_MODE, MODES.includes(DEFAULT_MODE)]);
is('which app: a server says the app and whether it was chosen', [['ghosts', false], ['ghosts', false], ['ghosts', true], ['ghostfleet', true]],
   [null, 'neither', 'ghosts', 'ghostfleet'].map(saysMode).map(x => [x.mode, x.chosen]));
const app = (o) => { const v = modeOf(o); return [v.mode, v.guess]; };
is('which app: the answer decides, whatever was seen last', [['ghosts', false], ['ghostfleet', false]],
   [app({ said: { mode: 'ghosts' }, last: 'ghostfleet' }), app({ said: { mode: 'ghostfleet' }, last: 'ghosts' })]);
is('which app: a server from before the default, whose owner has not chosen, is the default too', ['ghosts', false], app({ said: { mode: null, ask: true }, last: 'ghostfleet' }));
is('which app: a server from before there was a choice has no Ghosts', ['ghostfleet', false], app({ status: 404, last: 'ghosts' }));
is('which app: no answer is a guess, the one seen last and else Ghosts', [['ghostfleet', true], ['ghosts', true], ['ghosts', true], ['ghosts', true]],
   [app({ last: 'ghostfleet' }), app({ last: 'ghosts' }), app({}), app({ status: 500, last: 'neither' })]);

process.stdout.write(rows.join('\n') + '\n');
