// Spaces mode's client: what a person is offered once the server says spaces:true. The screens are
// JSX, which node cannot load, so the pure pieces that decide it are LIFTED out of the files that
// ship and run here exactly as they are written there: a change to one of them is a change to what
// these rows run, not to a copy kept beside them.
//
//   mode.jsx     a server with one app to offer names it (`fixedMode`), and is not asked which;
//                without it the account's own choice is read, and an account that has made none
//                opens in Ghosts where it may have ghosts and in the whole app where it may not
//   app.jsx      Ghosts-only sends every other address to Ghosts, except the pages an app keeps of
//                its own: the team's Administration, for an admin
//   adapter.js   spaces mode offers the Ghosts app and nothing of Ghostfleet's: no route, tasks,
//                activity, automations or switch to reach them by
//   auth.jsx     the invite token leaves the address bar on the first read and survives a reload
//   first-run.jsx  the first-run stepper opens by itself while the space has no Claude, and not once
//                Claude is connected or the account carries its mark; with the company's key it
//                has no Claude step; New ghost is blocked exactly while a ghost needs Claude
//   adapter.js   a server refusal for Claude (claude-not-connected) opens the stepper at the right
//                step and is marked as said, so the page does not toast it too
//
// The browser half (a member's 0 links to Administration, #/admin/users landing on #/ghosts, the
// address bar after a passkey) was watched in a headless run against the demo server; CI cannot
// build this app, so it is not a row here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODES, knownMode, modeOf, saysMode } from '../../../lib/ui-mode.mjs';
import { selfUser } from '../server/users.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// One top-level definition: a one-line `const NAME = …;`, or a function up to the first line that
// is a lone `}` (how every file here closes a top-level function). `export` is dropped.
function lift(text, name) {
  const c = text.match(new RegExp(`^(?:export )?const ${name} = .*;$`, 'm'));
  if (c) return c[0].replace(/^export /, '');
  const f = text.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([^]*?^}$`, 'm'));
  assert.ok(f, `${name} is defined at the top level`);
  return f[0].replace(/^export /, '');
}

// The read of which app, as mode.jsx does it: what each fleet comes to, on a browser that keeps nothing. `later` is the
// few seconds given to a server that does not answer, which is not asked about here (test/helpers/mode-late-check.mjs).
function modeReader() {
  const mode = src('web/ui/mode.jsx'), emitted = [];
  const m = new Function('subs', 'later', 'MODES', 'knownMode', 'modeOf', 'lastSeen', 'keepLast',
    `let cur = { state: 'idle', mode: null }, whose = 0;\n${['emit', 'offersMode', 'ask', 'load'].map((n) => lift(mode, n)).join('\n')}\nreturn { offersMode, load };`)(
    [(v) => emitted.push(v)], () => {}, MODES, knownMode, modeOf, () => null, () => {});
  // The read goes on after load() has returned, so what it came to is looked at once it has been answered.
  return { offersMode: m.offersMode, load: async (fleet) => { m.load(fleet); await new Promise((r) => setImmediate(r)); return emitted.at(-1); } };
}

test('a server that offers Ghosts only gets Ghosts, and is not asked which app', async () => {
  const m = modeReader();
  let asked = 0;
  const full = { ghosts: async () => ({}), uiMode: async () => { asked++; return saysMode('ghostfleet'); }, setUiMode: async () => {} };

  assert.equal(m.offersMode(full), true, 'a fleet with both apps offers the choice');
  assert.deepEqual(await m.load(full), { state: 'ready', mode: 'ghostfleet' }, 'and asks the server, whose answer is the app');
  assert.equal(asked, 1);

  asked = 0;
  const one = { ...full, fixedMode: 'ghosts' };
  assert.equal(m.offersMode(one), false, 'Settings draws no app switch');
  assert.deepEqual(await m.load(one), { state: 'ready', mode: 'ghosts' });
  assert.equal(asked, 0, 'the server is not asked which app');
});

// From the account as the server keeps it (server/users.mjs selfUser, which /api/me answers) to the app that opens.
test('an account that has not chosen opens in Ghosts where it may have ghosts, and in the whole app where it may not', async () => {
  const file = src('ee/team/web/src/adapter.js'), line = src('ee/team/web/src/api.js').match(/^ {2}uiMode: (.*),$/m)[1];
  const opens = async (account, { mode = 'real' } = {}) => {
    const user = selfUser({ id: 'u1', name: 'Sam', color: 'teal', ...account });
    const api = new Proxy({ uiMode: new Function('call', 'saysMode', `return ${line};`)(async () => ({ user }), saysMode) }, { get: (o, k) => o[k] || (() => {}) });
    const adapter = new Function('api', 'teamScreenExtras', 'spacesAdapter', 'place', 't', 'claudeFirst', 'location', 'ATTACH_PER_MESSAGE', 'teamSlots',
      `${lift(file, 'teamAdapter')}\nreturn teamAdapter;`)(api, () => ({}), null, () => null, (k) => k, (f) => f, { origin: 'https://team.example' }, 1, () => ({}));
    const fleet = adapter({ admin: user.role === 'admin', mode, me: user, usersById: {}, signIn() {}, go() {} });
    const m = modeReader();
    return { ...await m.load(fleet), switch: m.offersMode(fleet), stored: user.uiMode, whose: fleet.uiModeFor() };
  };
  const got = async (...a) => { const { mode, switch: s, stored } = await opens(...a); return [mode, s, stored]; };
  assert.deepEqual(await got({ role: 'admin' }), ['ghosts', true, null], 'an admin of a real fleet has ghosts: that is the default, and it is not written down');
  assert.deepEqual(await got({ role: 'admin', uiMode: 'ghostfleet' }), ['ghostfleet', true, 'ghostfleet'], 'whoever chose the whole app keeps it');
  assert.deepEqual(await got({ role: 'admin', uiMode: 'ghosts' }), ['ghosts', true, 'ghosts']);
  assert.deepEqual(await got({ role: 'member' }), ['ghostfleet', false, null], 'a member has no ghosts, so there is one app and no switch');
  assert.deepEqual(await got({ role: 'admin' }, { mode: 'demo' }), ['ghostfleet', false, null], "nor has the demo's admin");
  assert.equal((await opens({ role: 'admin' })).whose, 'https://team.example u1', 'what a browser saw last is kept by account, since two people may share one');
});

test('Ghosts-only sends every other page to Ghosts, and keeps the pages an app names', () => {
  const app = src('web/ui/app.jsx');
  const route = new Function(`${lift(app, 'GHOSTS_ONLY')}\n${lift(app, 'ghostsOnlyRoute')}\nreturn ghostsOnlyRoute;`)();
  const to = (view) => ({ view, id: null, rest: [], q: '' });
  for (const v of ['tasks', 'activity', 'automations', 'project', 'session', 'usage', 'admin']) {
    assert.equal(route(to(v)).view, 'ghosts', `${v} is not a Ghosts-only page`);
  }
  assert.equal(route(to('settings')).view, 'settings');
  assert.equal(route(to('admin'), ['admin']).view, 'admin', "an admin's Administration stays");
  assert.equal(route(to('tasks'), ['admin']).view, 'ghosts', 'keeping one page keeps only that page');
  // The app frame passes the team's own list through, and the team names Administration for an
  // admin only: a member keeps nothing.
  assert.match(app, /ghostsOnlyRoute\(asked, ownKept\)/);
  assert.match(app, /const ownKept = extra\?\.keep \|\| \[\];/);
  // Not only in spaces mode: an admin who has chosen nothing opens in Ghosts on any team server, and Settings and the
  // licence's line lead to Administration. And with no sidebar on a wide screen, Settings is where they sign out.
  assert.match(src('ee/team/web/src/main.jsx'), /keep: admin \? \['admin'\] : \[\],/);
  assert.match(src('ee/team/web/src/main.jsx'), /\{only && admin \? <a href="#\/admin" class="icon-btn"/);
  assert.match(app, /frame\.foot\(close, only\)/);
  assert.match(src('ee/team/web/src/slots.jsx').split('function SpacesPeople')[0], /onClick=\{ctx\.logout\}>\{t\('nav\.logout'\)\}/);
});

test('the spaces adapter offers the Ghosts app and nothing of Ghostfleet', () => {
  const file = src('ee/team/web/src/adapter.js');
  const api = new Proxy({}, { get: (o, k) => (o[k] ||= Object.defineProperty(() => {}, 'name', { value: String(k) })) });
  const gate = { get: () => ({ blocked: false, held: false }) };
  const make = new Function('api', 'ATTACH_PER_MESSAGE', 't', 'place', 'teamSlots', 'firstRun', 'ghostGate', 'CLAUDE_FIRST',
    `${lift(file, 'claudeFirst')}\n${lift(file, 'spacesAdapter')}\nreturn spacesAdapter;`);
  const a = make(api, 1, (k) => k, () => null, () => ({ settingsPeople: () => null }), { refused() {} }, gate, 'claude-not-connected')({ mode: 'real', signIn: () => {}, go: () => {} });

  assert.equal(a.fixedMode, 'ghosts');
  assert.equal(a.ghosts, api.ghosts, 'the same api.ghosts the relay serves, no path of its own');
  // Making or starting a ghost goes through the guard for Claude (the next rows), to the same calls.
  assert.equal(typeof a.ghostVerb, 'function');
  assert.equal(typeof a.act, 'function');
  assert.equal(a.ghostGate, gate, 'New ghost reads the first run\'s gate');
  assert.equal(a.saveLang, api.setLang);
  for (const k of ['route', 'tasks', 'activity', 'uiMode', 'setUiMode', 'automations', 'saveAutomation', 'users',
    'projects', 'usage', 'lead', 'spawn', 'hosts', 'review']) {
    assert.ok(!(k in a), `${k} is Ghostfleet's, and spaces mode does not offer it`);
  }
  assert.equal(a.hasPeople, false);
  // A ghost's sheet asks for the models: the space's own fleet-serve answers, through the relay.
  assert.equal(typeof a.models, 'function');
  // And teamAdapter hands every spaces-mode person to it before anything else is decided.
  assert.match(lift(file, 'teamAdapter'), /^function teamAdapter\(ctx\) \{\n {2}if \(ctx\.spaces\) return spacesAdapter\(ctx\);/);
});

test('the invite token leaves the address bar at once and survives a reload of /join', () => {
  const auth = src('ee/team/web/src/auth.jsx');
  const store = new Map();
  const replaced = [];
  const env = {
    location: { pathname: '/join', hash: '' },
    history: { replaceState: (s, t, url) => { replaced.push(url); env.location.hash = ''; } },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
  };
  const { joinToken, leaveJoin } = new Function('location', 'history', 'sessionStorage',
    `${lift(auth, 'JOIN_KEY')}\n${lift(auth, 'joinToken')}\n${lift(auth, 'leaveJoin')}\nreturn { joinToken, leaveJoin };`)(env.location, env.history, env.sessionStorage);

  env.location.hash = '#fixture-token-made-up-for-this-row';
  assert.equal(joinToken(), 'fixture-token-made-up-for-this-row');
  assert.deepEqual(replaced, ['/join'], 'the fragment is replaced away, not pushed: Back does not bring it back');
  assert.equal(env.location.hash, '');
  assert.equal(joinToken(), 'fixture-token-made-up-for-this-row', 'a reload of /join still has it, from this tab only');

  replaced.length = 0;
  env.location.hash = '#/ghosts';
  store.clear();
  assert.equal(joinToken(), '', 'an app route is not a token');
  assert.deepEqual(replaced, []);

  store.set('gfw.join', 'x');
  leaveJoin();
  assert.equal(store.size, 0, 'used or abandoned, the token is gone from the tab');
  assert.deepEqual(replaced, ['/']);
});

// From the line that starts with `from` to the line before the one that starts with `to`: the
// first run's store is a few top-level definitions that only make sense together.
function block(text, from, to) {
  const i = text.indexOf(`\n${from}`), j = text.indexOf(`\n${to}`, i + 1);
  assert.ok(i >= 0 && j > i, `${from} … ${to} is in the file`);
  return text.slice(i + 1, j).replace(/^export /gm, '');
}

// The store as first-run.jsx defines it, over a fake api: what the space says about its login and
// the account's mark, and every page change it asks for.
function firstRunStore({ ai = 'own', onboarded = null, login = { state: 'idle' }, mark } = {}) {
  const file = src('ee/team/web/src/first-run.jsx');
  const went = [];
  const api = {
    mySpace: async () => ({ ok: true, state: 'active', ai, onboarded }),
    claudeStatus: async () => login,
    onboarded: async () => { if (mark instanceof Error) throw mark; return { ok: true, onboarded: mark ?? 1 }; },
  };
  const code = [lift(file, 'CLAUDE_FIRST'), lift(file, 'firstRunSteps'), lift(file, 'needsClaude'), lift(file, 'opensItself'),
    block(file, 'const S = ', 'export function useFirstRun')].join('\n');
  const m = new Function('api', 'go', 't', 'CLAUDE_EVENT', `${code}\nreturn { firstRun, ghostGate, firstRunSteps };`)(api, (p) => went.push(p), (k) => k, 'gfw-claude-connected');
  return { ...m, went, setLogin: (l) => { login = l; } };
}

test('the first run opens by itself while the space has no Claude, and not once Claude is connected or the account is marked', async () => {
  // Signed up a moment ago, or before the stepper existed: no Claude in the space, no mark.
  const fresh = firstRunStore();
  assert.deepEqual(fresh.ghostGate.get(), { blocked: false, held: true }, 'before the space is read the page makes no ghost of its own, and blocks nothing yet');
  await fresh.firstRun.load();
  assert.deepEqual(fresh.firstRun.get().open, { reason: 'first', full: true, then: null }, 'the whole screen, at the first ghost');
  assert.deepEqual(fresh.firstRunSteps('own'), ['passkey', 'claude', 'ghost']);
  assert.deepEqual(fresh.ghostGate.get(), { blocked: true, held: true });
  // Not connected, and never past it: the step stays until Claude says connected.
  for (const state of ['starting', 'waiting-code', 'checking', 'failed']) {
    const s = firstRunStore({ login: { state } });
    await s.firstRun.load();
    assert.equal(s.firstRun.get().open?.full, true, `${state} is not connected`);
  }

  // Claude connected already (a space from before this, or ② done in another tab): it never opens.
  const on = firstRunStore({ login: { state: 'connected', account: 'sam@acme.example' } });
  await on.firstRun.load();
  assert.equal(on.firstRun.get().open, null);
  assert.deepEqual(on.ghostGate.get(), { blocked: false, held: false }, 'and New ghost is open');

  // A change of account that failed: the one there was still works.
  const old = firstRunStore({ onboarded: 1787300000, login: { state: 'failed', signedIn: true } });
  await old.firstRun.load();
  assert.deepEqual(old.ghostGate.get(), { blocked: false, held: false });

  // ② done once (the mark), and the login lapsed since: not the whole screen again, but New ghost
  // is still blocked, and pressing it opens the sheet at ②.
  const lapsed = firstRunStore({ onboarded: 1787300000 });
  await lapsed.firstRun.load();
  assert.equal(lapsed.firstRun.get().open, null);
  assert.deepEqual(lapsed.ghostGate.get(), { blocked: true, held: false });
  lapsed.ghostGate.open('new', null);
  assert.deepEqual(lapsed.firstRun.get().open, { reason: 'new', full: false, then: null });

  // ③ handed over: the mark, closed, and to the Ghosts page; not opened by itself again.
  fresh.setLogin({ state: 'connected', account: 'sam@acme.example' });
  await fresh.firstRun.refresh();
  assert.deepEqual(fresh.ghostGate.get(), { blocked: false, held: true }, 'connected: unblocked, still held while it is open');
  assert.equal(await fresh.firstRun.handOver(), true);
  assert.equal(fresh.firstRun.get().open, null);
  assert.equal(fresh.firstRun.get().onboarded, 1);
  assert.deepEqual(fresh.went, ['/ghosts']);
  assert.deepEqual(fresh.ghostGate.get(), { blocked: false, held: false });
  await fresh.firstRun.load();
  assert.equal(fresh.firstRun.get().open, null, 'a later load in the same tab does not open it again');

  // The server refusing the mark for Claude (it lapsed between ② and ③): back to ②, nothing closed.
  const late = firstRunStore({ mark: Object.assign(new Error('Connect Claude first'), { body: { code: 'claude-not-connected' } }) });
  await late.firstRun.load();
  assert.equal(await late.firstRun.handOver(), false);
  assert.equal(late.firstRun.get().open?.full, true);
  assert.deepEqual(late.went, []);

  // A sign-in in the same tab starts over: nothing of the last person's choices is kept.
  const tab = firstRunStore();
  await tab.firstRun.load();
  tab.firstRun.close();
  await tab.firstRun.load();
  assert.equal(tab.firstRun.get().open, null, 'closed for this visit');
  await tab.firstRun.load({ fresh: true });
  assert.equal(tab.firstRun.get().open?.full, true, 'a fresh sign-in sees it again');
});

test('with the company\'s key the first run has no Claude step, and New ghost is never blocked for it', async () => {
  const co = firstRunStore({ ai: 'company-key', login: null });
  assert.deepEqual(co.firstRunSteps('company-key'), ['passkey', 'ghost']);
  await co.firstRun.load();
  assert.deepEqual(co.firstRun.get().open, { reason: 'first', full: true, then: null }, 'opens, at its last step');
  assert.deepEqual(co.ghostGate.get(), { blocked: false, held: true });
  assert.equal(await co.firstRun.handOver(), true);
  assert.deepEqual(co.ghostGate.get(), { blocked: false, held: false });
  const marked = firstRunStore({ ai: 'company-key', onboarded: 1787300000 });
  await marked.firstRun.load();
  assert.equal(marked.firstRun.get().open, null, 'and once handed over, never again');
});

test('a refusal for Claude opens the first run at the step it names, and is not said twice', async () => {
  const file = src('ee/team/web/src/adapter.js');
  const asked = [];
  const firstRun = { refused: (r) => asked.push(r) };
  const claudeFirst = new Function('firstRun', 'CLAUDE_FIRST', `${lift(file, 'claudeFirst')}\nreturn claudeFirst;`)(firstRun, 'claude-not-connected');
  const refuse = async () => { throw Object.assign(new Error('Connect Claude first'), { body: { ok: false, code: 'claude-not-connected', text: 'Connect Claude first' } }); };
  const verb = claudeFirst(refuse, true), act = claudeFirst(refuse, false);
  const cases = [
    [() => verb('setup', { new: true }), 'new'],        // New ghost
    [() => verb('setup', {}), 'first'],                 // the page's own first ghost
    [() => verb('setup', { slug: 'amber-otter', answer: { step: 'role' } }), 'start'],
    [() => verb('start', { slug: 'amber-otter' }), 'start'],
    [() => act('fleet_wake', { session: 'amber-otter' }), 'start'],
  ];
  for (const [call, reason] of cases) {
    asked.length = 0;
    const e = await call().then(() => null, (x) => x);
    assert.ok(e, 'the refusal still reaches the caller');
    assert.equal(e.shown, true, 'marked as said: the stepper says it, not a toast');
    assert.deepEqual(asked, [reason]);
  }
  // Any other failure passes through untouched, and a success is the call's own answer.
  asked.length = 0;
  const other = await claudeFirst(async () => { throw Object.assign(new Error('Your space is not answering.'), { body: { ok: false } }); }, true)('new', {}).then(() => null, (x) => x);
  assert.equal(other.message, 'Your space is not answering.');
  assert.equal(other.shown, undefined);
  assert.deepEqual(asked, []);
  const args = [];
  assert.deepEqual(await claudeFirst(async (...a) => { args.push(a); return { ok: true }; }, true)('new', { name: 'x' }), { ok: true });
  assert.deepEqual(args, [['new', { name: 'x' }]], 'the same verb and body, to the same call');
});
