// Spaces mode's client: what a person is offered once the server says spaces:true. The screens are
// JSX, which node cannot load, so the pure pieces that decide it are LIFTED out of the files that
// ship and run here exactly as they are written there: a change to one of them is a change to what
// these rows run, not to a copy kept beside them.
//
//   mode.jsx     a server with one app to offer names it (`fixedMode`), and the chooser is never
//                drawn nor the server asked; without it the chooser still comes (both directions)
//   app.jsx      Ghosts-only sends every other address to Ghosts, except the pages an app keeps of
//                its own: the team's Administration, for an admin
//   adapter.js   spaces mode offers the Ghosts app and nothing of Ghostfleet's: no route, tasks,
//                activity, automations or chooser to reach them by
//   auth.jsx     the invite token leaves the address bar on the first read and survives a reload
//
// The browser half (a member's 0 links to Administration, #/admin/users landing on #/ghosts, the
// address bar after a passkey) was watched in a headless run against the demo server; CI cannot
// build this app, so it is not a row here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('a server that offers Ghosts only gets Ghosts: no chooser drawn, no question asked', async () => {
  const mode = src('web/ui/mode.jsx');
  const emitted = [];
  const m = new Function('emit', `${lift(mode, 'MODES')}\n${lift(mode, 'offersMode')}\n${lift(mode, 'load')}\nreturn { offersMode, load };`)((v) => emitted.push(v));
  let asked = 0;
  const full = { ghosts: async () => ({}), uiMode: async () => { asked++; return { mode: null, ask: true }; }, setUiMode: async () => {} };

  assert.equal(m.offersMode(full), true, 'a fleet with both apps offers the choice');
  await m.load(full);
  assert.deepEqual(emitted.at(-1), { state: 'ready', mode: null }, 'and asks the server, whose answer is the chooser');
  assert.equal(asked, 1);

  asked = 0;
  const one = { ...full, fixedMode: 'ghosts' };
  assert.equal(m.offersMode(one), false, 'Settings draws no app switch');
  await m.load(one);
  assert.deepEqual(emitted.at(-1), { state: 'ready', mode: 'ghosts' });
  assert.equal(asked, 0, 'the server is not asked which app');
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
  assert.match(src('ee/team/web/src/main.jsx'), /keep: spaces && admin \? \['admin'\] : \[\],/);
});

test('the spaces adapter offers the Ghosts app and nothing of Ghostfleet', () => {
  const file = src('ee/team/web/src/adapter.js');
  const api = new Proxy({}, { get: (o, k) => (o[k] ||= Object.defineProperty(() => {}, 'name', { value: String(k) })) });
  const make = new Function('api', 'ATTACH_PER_MESSAGE', 't', 'place', 'teamSlots', `${lift(file, 'spacesAdapter')}\nreturn spacesAdapter;`);
  const a = make(api, 1, (k) => k, () => null, () => ({ settingsPeople: () => null }))({ mode: 'real', signIn: () => {}, go: () => {} });

  assert.equal(a.fixedMode, 'ghosts');
  assert.equal(a.ghosts, api.ghosts, 'the same api.ghosts the relay serves, no path of its own');
  assert.equal(a.ghostVerb, api.ghostVerb);
  assert.equal(a.saveLang, api.setLang);
  for (const k of ['route', 'tasks', 'activity', 'uiMode', 'setUiMode', 'automations', 'saveAutomation', 'users',
    'projects', 'usage', 'lead', 'spawn', 'hosts', 'review']) {
    assert.ok(!(k in a), `${k} is Ghostfleet's, and spaces mode does not offer it`);
  }
  assert.equal(a.hasPeople, false);
  // A ghost's sheet asks for the models; the relay carries no /api/models, so it is refused, not missing.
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
