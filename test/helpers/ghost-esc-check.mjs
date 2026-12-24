#!/usr/bin/env node
// AN ESC ON THE SCREEN HOLDS UNTIL THE OWNER'S OWN NEXT WORD (lib/ghost-screen.mjs held), whatever else
// starts the ghost a turn. Any prompt used to lift it, and most of a ghost's prompts are not the owner: the
// note that a page it watched moved on, a check-in, a routine, another ghost. A watch made it one the person
// meets every day: they press Esc, go and do the step that is theirs, and doing it gave the screen back.
//
// Nothing here stands in for the parts that decide. A prompt is run through every UserPromptSubmit hook in
// the ghost's own settings, as Claude Code runs them; the watch, its record, its note and the answers to
// boxes are lib/ghosts.mjs's; the screen is the tool's own class. Only the helper (no screen here), the
// clock of the watch and the delivery are this file's.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(under, 'esc-')));
const HOME = path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts');
for (const k of Object.keys(process.env)) if (/^(CLAUDE_|GHOSTFLEET_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME, CLAUDE_FLEET_GHOSTS_HOME: GH, GHOSTFLEET_SERVE_CONFIG: path.join(HOME, 'serve.json'), GHOSTFLEET_SECRET_FILE_KEY: '1' });
fs.mkdirSync(path.join(HOME, '.config/ghostfleet'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.claude/fleet'), { recursive: true });
fs.mkdirSync(GH, { recursive: true });
fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), '');
fs.writeFileSync(path.join(HOME, '.config/ghostfleet/projects'), `ghosts\t${GH}\twork\tclaude\n`);

const G = await import('../../lib/ghosts.mjs');
const GG = await import('../../lib/ghost-guard.mjs');
const M = await import('../../lib/ghosts-model.mjs');
const W = await import('../../lib/ghost-watch.mjs');
const { Screen, PAUSED, PAUSED_LOST } = await import('../../lib/ghost-screen.mjs');

const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const words = (r) => (r?.content || []).map(c => c.text || '').join('\n');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const CREATED = 1700000000;

// ── a ghost with the person's mouse, and the two windows it works in ─────────────────────────────
// `apply` holds the step that is the owner's; `invoices` is where the ghost has their mouse.
const APPLY = { handle: 11, title: 'Apply - acme web', process: 'Browser' }, INVOICES = { handle: 22, title: 'Stand-in invoices', process: 'Invoices' };
function helper(page) {
  const h = { running: true, paused: false, watching: false, mode: '', pressed: 0 };
  h.request = async (op, a = {}) => {
    const state = () => ({ ok: true, watching: h.watching, paused: h.paused, pausedBy: h.paused ? 'escape' : '', mode: h.mode, fought: 0 });
    if (op === 'hello') return { ok: true, interactive: true };
    if (op === 'state') return state();
    if (op === 'watch') { h.paused = false; h.watching = true; h.mode = a.mode; return state(); }
    // Both helpers keep an Esc through this: it is the next `watch` that forgets it.
    if (op === 'release') { h.watching = false; h.mode = ''; return state(); }
    if (op === 'windows') return { ok: true, windows: [APPLY, INVOICES], foreground: 22 };
    if (op === 'tree') return { ok: true, window: APPLY, elements: [{ depth: 0, type: 'Window', name: APPLY.title }, { depth: 1, type: 'Document', name: 'Apply', value: page.url }, { depth: 2, type: 'Text', kind: 'heading', name: page.heading }] };
    if (op === 'resolve') return { ok: true, target: { name: a.name, type: 'Button', enabled: true, runtimeId: '1' }, point: [5, 5], window: INVOICES };
    if (h.paused) return { ok: false, error: 'paused' };
    if (op === 'bg') return { ok: true, result: 'none', why: 'not offered' };
    if (op === 'click') { h.pressed += 1; return { ok: true, fought: 0 }; }
    return { ok: true };
  };
  h.close = () => {};
  // Heard only while the ghost has their mouse: in the background an Esc is the person's own.
  h.esc = () => { if (h.mode === 'foreground') { h.paused = true; h.watching = false; h.mode = 'stopped'; } };
  return h;
}
let made = 0;
const NAMES = ['steady-heron', 'amber-otter', 'quiet-tern', 'sage-crane'];
function ghost() {
  const slug = `${NAMES[made % 4]}-${made += 1}`, dir = path.join(GH, slug), page = { url: 'https://acme-web.example/apply/terms', heading: 'Accept the terms' };
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.ghost.json'), JSON.stringify({ name: 'Steady Heron', slug, created: CREATED }));
  for (const f of [GG.SCREEN_FILE, GG.COMPUTER_FILE, GG.BROWSER_FILE]) {
    const p = path.join(GH, f); let j = {}; try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
    fs.writeFileSync(p, JSON.stringify({ ...j, [slug]: { created: CREATED, at: 1, by: 'local' } }), { mode: 0o600 });
  }
  G.guardSettings(dir);
  const g = { slug, dir, page, caller: { sock: G.ghostsProject().sock, slot: slug }, got: [], t: 0 };
  // THE DELIVERY: the words go to the ghost's session, which runs its hooks on them before the model reads
  // one. Straight away, where the real one takes seconds.
  g.prompt = (text) => {
    g.got.push(text);
    for (const e of JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')).hooks.UserPromptSubmit) {
      for (const k of e.hooks) spawnSync('sh', ['-c', k.command], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: text }), encoding: 'utf8' });
    }
  };
  g.send = async (_t, _slug, text) => { g.prompt(text); return { ok: true }; };
  g.session = () => {
    g.h = helper(page);
    g.s = new Screen({ helper: g.h, name: 'Steady Heron', dir, check: async () => ({ verdict: 'allow', by: 'once' }) });
    // The watch's clock is this file's; the server's, which dates its record, is the real one.
    g.t = Date.now(); g.next = null;
    g.s.watcher = new W.Watcher({ tool: 'screen', dir, now: () => g.t, timers: { setTimeout: (fn, ms) => (g.next = { fn, ms }), clearTimeout: () => { g.next = null; } },
      look: async (w, o) => { const real = g.s.now; g.s.now = () => g.t; try { return await g.s.watchLook(w, o); } finally { g.s.now = real; } }, ended: () => g.s.watchEnded(),
      tell: async (op, body) => { try { const r = await G.watchPage({ op, ...body, dir }, { caller: g.caller, send: g.send }); return { status: 200, json: r }; } catch (e) { return { status: e.status || 500, json: { text: e.message } }; } } });
  };
  g.session();
  g.pass = async (ms) => { const end = g.t + ms; while (g.next && g.t + g.next.ms <= end) { const n = g.next; g.next = null; g.t += n.ms; n.fn(); await until(() => g.next || !g.s.watcher.w); } };
  g.press = () => g.s.call('click', { name: 'Guardar', window: 'Stand-in' });
  // The person's mouse in the ghost's hands, one Esc, and the ghost's next call, which is told of it.
  g.esc = async () => { await g.press(); g.h.esc(); };
  g.paused = async () => { await g.esc(); const r = await g.press(); await sleep(12); return words(r) === PAUSED; };
  // What the ghost gets now: 'paused', or 'goes on' with the press really made.
  g.now = async () => { const n = g.h.pressed, r = await g.press(); return words(r) === g.s.pausedWhy && r.isError ? 'paused' : g.h.pressed > n ? 'goes on' : words(r); };
  return g;
}
const until = async (fn) => { for (let i = 0; i < 400 && !fn(); i++) await sleep(5); };
const WATCH = { window: 'Apply', reason: 'the owner accepts the terms' };
const MIN = 60000;

{
  const g = ghost(), first = await g.now();
  is('the ghost has the person\'s mouse, one Esc stops it, and it stays stopped with nobody writing', ['goes on', true, 'paused'], [first, await g.paused(), await g.now()]);
}
{
  // 1. A watch on one window, the ghost at work in another with the mouse, Esc, and the watched page moves on.
  const g = ghost();
  const w = await g.s.call('watch', WATCH);
  const stopped = await g.paused();
  Object.assign(g.page, { url: 'https://acme-web.example/apply/details', heading: 'Your details' });
  await g.pass(MIN);
  is('ESC, AND THEN THE NOTE THAT WAKES IT: a page it watched moved on, and the ghost is still paused', [undefined, true, 1, 'paused'], [w.isError, stopped, g.got.length, await g.now()]);
  is('...and the note says so, in place of telling it to go on', [true, true, false], [g.got[0]?.startsWith('[ghostfleet:note] Your watch ended: the page has moved on'), /You are still paused: the person pressed Esc/.test(g.got[0]), /go on with the job/.test(g.got[0])]);
  g.prompt('go on');
  is('...until the owner writes', 'goes on', await g.now());
}
{
  // 2. A paused ghost starts the watch itself.
  const g = ghost(), stopped = await g.paused(), w = await g.s.call('watch', WATCH);
  is('A PAUSED GHOST MAY WATCH, which only reads, and is told it is still paused and must not promise to go on by itself', [true, undefined, true, false, false],
     [stopped, w.isError, /You are still paused: the person pressed Esc/.test(words(w)), /go on by yourself/.test(words(w)), g.h.watching]);
  const between = await g.now();
  // The press it was refused did not end the watch, or take the screen.
  Object.assign(g.page, { url: 'https://acme-web.example/apply/details', heading: 'Your details' });
  await g.pass(MIN);
  is('...and neither the watch nor its note lifts the Esc', ['paused', 1, 'paused'], [between, g.got.length, await g.now()]);
}
{
  // An Esc the ghost has not met yet, since it has called nothing after it.
  const g = ghost();
  await g.esc();
  const w = await g.s.call('watch', WATCH);
  await sleep(12); g.prompt('go on');
  is('an Esc just before the watch is heard by it, so one message of the owner\'s after it is enough', [true, 'goes on'], [/You are still paused/.test(words(w)), await g.now()]);
  const d = ghost();
  await d.esc(); await d.s.call('done');
  const still = await d.now(); await sleep(12); d.prompt('go on');
  is('...and by giving the screen back', ['paused', 'goes on'], [still, await d.now()]);
}

// ── who writes ────────────────────────────────────────────────────────────────────────────────────
const after = async (...prompts) => { const out = []; for (const p of prompts) { const g = ghost(); if (!await g.paused()) { out.push('never paused'); continue; } g.prompt(p); out.push(await g.now()); } return out; };
const long = (s, id = 1) => `<pasted_content id="${id}">\n${s}\n</pasted_content id="${id}">`;
is('ESC, AND THEN A CHECK-IN OR A ROUTINE: still paused', ['paused', 'paused'],
   await after(M.markAutomation('a1b2c3', M.HEARTBEAT_PROMPT), M.markAutomation('d4e5f6', 'Send the day\'s invoices')));
is('...or another agent, a plugin, a finished task of its own, or a connected app: still paused', ['paused', 'paused', 'paused', 'paused', 'paused'],
   await after('[fleet] This request comes from another agent (ghosts/amber-otter), not a human: a ghost of your team.', '[fleet] acme-api/master answered your request: done', 'The toolbox plugin sent a message: hi',
     '<task-notification>done</task-notification>', '[app:toolbox t_000000001aaaaaaaaaaaaaaaa] go on'));
is('...or any of these long enough to be pasted, which Claude Code wraps in a tag of its own: still paused', ['paused', 'paused'],
   await after(long(M.watchNote({ reason: 'the owner accepts the terms' }, 'address')), long('[fleet] This request comes from another agent (ghosts/amber-otter), not a human')));
is('ESC, AND THEN THE OWNER\'S MESSAGE: it goes on, from the app, from Telegram, and pasted whole', ['goes on', 'goes on', 'goes on'],
   await after('listo, sigue', '[telegram] go on', long('Go on with these:\nacme-api\nacme-web')));
{
  const g = ghost(); await g.paused();
  G.ownerWrote(g.slug, 'go on', new Date());
  is('...and at once when it was sent into a running turn, whose hook has not run yet', 'goes on', await g.now());
}

// ── the owner answers a box ───────────────────────────────────────────────────────────────────────
// Each through the server's own door, which sends what it sends. `open` puts the box there before the Esc.
async function answered(open, press) {
  const g = ghost(), id = await open(g);
  if (!await g.paused()) return 'never paused';
  const before = await g.now();
  await press(g, id);
  return before === 'paused' ? g.now() : `lifted before the answer: ${before}`;
}
const asks = (q) => async (g) => (await G.ask({ question: 'Which address?', ...q }, { caller: g.caller })).ask.id;
const says = (body, more = {}) => (g, id) => G.answerAsk({ slug: g.slug, id, ...body }, { send: g.send, ...more });
is('ESC, AND THEN AN ANSWER TO ITS QUESTION: it goes on, whether typed, picked, a key saved, or Skip', ['goes on', 'goes on', 'goes on', 'goes on'],
   [await answered(asks({}), says({ text: 'The usual one' })), await answered(asks({ choices: ['Home', 'Work'] }), says({ text: 'Work' })),
    await answered(asks({ key: 'Weather key' }), says({ value: 'wk_live_0xSTANDIN' })), await answered(asks({}), says({ skip: true }))]);
is('...or Show the browser, whose words are nobody\'s message', ['goes on', false], [await answered(asks({ browser: true }), says({ text: M.BROWSER_CHOICES[0] }, { shown: 'view' })), M.ownerTyped(M.browserShown)]);
const held = async (g) => { const r = await G.guardCheck({ dir: g.dir, tool_name: 'Bash', tool_input: { command: 'curl -X DELETE https://api.acme-api.example/v1/things/1' } }, { caller: g.caller }); return r.hold?.id; };
// Use this computer on lets the call through, so the box is asked of a ghost with it off for a moment.
const heldOff = async (g) => { const p = path.join(GH, GG.COMPUTER_FILE), have = fs.readFileSync(p, 'utf8'); fs.writeFileSync(p, '{}'); try { return await held(g); } finally { fs.writeFileSync(p, have); } };
const gives = (answer) => (g, id) => G.answerHold({ slug: g.slug, id, answer }, { send: g.send });
is('ESC, AND THEN AN ANSWER TO A PERMISSION BOX: it goes on, whether Allow once, Always or Don\'t', ['goes on', 'goes on', 'goes on'],
   [await answered(heldOff, gives('once')), await answered(heldOff, gives('always')), await answered(heldOff, gives('no'))]);
{
  // The two marks are two because of this: a box answered is not the step done, nor a question dealt with.
  const g = ghost(), id = await heldOff(g);
  await G.ask({ question: 'Which address?' }, { caller: g.caller });
  await g.s.call('watch', WATCH); await sleep(12);
  await gives('once')(g, id);
  await g.pass(MIN);
  const on = !!g.s.watcher.w, again = await G.ask({ question: 'And the date?' }, { caller: g.caller }).then(() => 'asked', e => e.status);
  is('...and that answer ends no watch and frees no open question: the owner has not written', [true, 409], [on, again]);
}
{
  const g = ghost(), id = await heldOff(g);
  await gives('once')(g, id); await sleep(12);
  is('an answer from before the Esc does not lift it', [true, 'paused'], [await g.paused(), await g.now()]);
}
{
  const g = ghost(), id = await asks({})(g);
  await g.paused();
  const no = [await G.answerAsk({ slug: g.slug, id, text: 'go on' }, { caller: g.caller, send: g.send }).catch(e => e.status), await G.answerHold({ slug: g.slug, id: 'abcdef123456', answer: 'once' }, { caller: g.caller, send: g.send }).catch(e => e.status)];
  is('no session answers a box, its own or another\'s, so none lifts an Esc that way', [[403, 403], 'paused'], [no, await g.now()]);
}

// ── what outlives the Esc ─────────────────────────────────────────────────────────────────────────
{
  const g = ghost(); await g.paused();
  g.session();
  const fresh = await g.now();
  g.prompt('go on'); const on = await g.now(); g.session();
  is('its session starts again: the Esc still holds, until the owner writes, and is then over for good', ['paused', 'goes on', 'goes on', false], [fresh, on, await g.now(), fs.existsSync(W.PAUSE_FILE(g.dir))]);
  const e = ghost(); await e.esc(); await e.s.release(); e.session();
  is('...an Esc nobody had called after yet too: the session\'s end hears it', 'paused', await e.now());
  const l = ghost(); await l.press(); l.h.running = false; const lost = words(await l.press()); l.h.running = true; l.session();
  is('...and one that could have been missed keeps its own words', [true, true], [lost === PAUSED_LOST, words(await l.press()) === PAUSED_LOST]);
}
{
  // A ghost from before: its settings date a file on every prompt, and the file is there.
  const g = ghost(), f = path.join(g.dir, '.claude/settings.json'), old = path.join(g.dir, '.claude/ghost-turn');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const own = { hooks: [{ type: 'command', command: 'true # its own' }] };
  j.hooks.UserPromptSubmit = [{ hooks: [{ type: 'command', command: `touch '${old}' 2>/dev/null || true`, timeout: 10 }] }, ...j.hooks.UserPromptSubmit, own];
  fs.writeFileSync(f, JSON.stringify(j)); fs.writeFileSync(old, '');
  const changed = G.guardSettings(g.dir), now = JSON.parse(fs.readFileSync(f, 'utf8')).hooks.UserPromptSubmit;
  await g.paused(); g.prompt(M.markAutomation('a1b2c3', M.HEARTBEAT_PROMPT));
  is('a ghost made before this loses the hook that dated every prompt, and its file, and keeps a hook of its own', [true, false, 1, true, false, 'paused'],
     [changed, JSON.stringify(now).includes('ghost-turn'), now.filter(e => JSON.stringify(e).includes('fleet-ghost-owner')).length, JSON.stringify(now).includes('its own'), fs.existsSync(old), await g.now()]);
}
{
  // Through the server, with Use this computer on, which is the ghost that has the most.
  const g = ghost(), ask = async (tool_name, tool_input) => (await G.guardCheck({ dir: g.dir, tool_name, tool_input }, { caller: g.caller })).verdict;
  const files = [W.OWNER_FILE, W.ANSWER_FILE, W.PAUSE_FILE].map(f => f(g.dir)), got = [];
  for (const f of files) got.push(await ask('Write', { file_path: f, content: '' }), await ask('Bash', { command: `touch ${f}` }));
  got.push(await ask('Bash', { command: `rm -f ${files[2]}` }), await ask('Bash', { command: 'touch /tmp/a-file-of-its-own' }));
  is('a ghost that may use this computer cannot date or remove any of the three itself', ['deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'allow'], got);
}

process.stdout.write(`${rows.join('\n')}\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(0);
