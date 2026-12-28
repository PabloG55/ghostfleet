// "I have a code", walked in a real browser of a phone's size: the built page, the real server in
// demo mode (its spaces are pretended, spaces-demo.mjs), and a passkey of Chrome's own virtual
// authenticator. From a code made on the console to Connect Claude, and what the second person hears.
//   SHOTS=<dir> keeps a picture of every screen, in both languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spacesServer } from './helpers/spaces-rig.mjs';
import { fakeProvisioner } from '../../ghosts-team/test/fake-provisioner.mjs';
import { phoneOf } from './helpers/phone.mjs';
import { sleep, findChrome } from '../../../lib/browser.mjs';

// The page is opened as http://localhost, the one plain-http origin a browser makes passkeys for, and
// Chrome is told where that is: the server's own port, which only the kernel knows beforehand.
const ORIGIN = 'http://localhost';
const server = (t, env = {}) => spacesServer(t, { origin: ORIGIN, env: { GFW_MODE: 'demo', GFW_PRIVACY_URL: 'https://acme.example/privacy', ...env } });

const phone = (t, s, o) => phoneOf(t, { origin: ORIGIN, to: `127.0.0.1:${s.port}`, ...o });
const consoleCode = async (s, ...args) => { const r = await s.cli('make-code', ...args); assert.equal(r.code, 0, r.stderr); return r.stdout.trim().split('\n')[1]; };

const WORDS = {
  en: { door: 'I have a code', go: 'Continue', wrong: 'That code is not right', before: 'Before you start', plan: 'I have a Claude plan', plans: 'https://claude.com/pricing', where: 'whoever runs it could read them', name: 'What is your name?', make: 'Create a passkey', claude: 'Connect Claude', cc: 'Open Claude sign-in', odd: '“0” is never in a code', short: 'This one has 9', used: 'has already come in' },
  es: { door: 'Tengo un código', go: 'Continuar', wrong: 'Ese código no es correcto', before: 'Antes de empezar', plan: 'Ya tengo un plan de Claude', plans: 'https://claude.com/es/pricing', where: 'quien lo administra podría leerlos', name: '¿Cómo te llamas?', make: 'Crear llave de acceso', claude: 'Conecta Claude', cc: 'Abrir', odd: '«0» nunca aparece en un código', short: 'Este tiene 9', used: 'Ya entraron todas las personas' },
};
// Each row has a server and a browser of its own, so they run side by side, two at a time: a browser is
// what a machine runs out of first.
const rows = [];
// ROWS=<regexp> runs the rows it matches: a browser each is a minute for all of them.
const row = (name, fn) => { if (new RegExp(process.env.ROWS || '').test(name)) rows.push([name, fn]); };
test('a code, in a browser', { concurrency: 2, skip: findChrome() ? false : 'no chrome' }, async (t) => {
  assert.ok(fs.existsSync(new URL('../web/dist/index.html', import.meta.url)), 'no web/dist: run pnpm build in ee/team first');
  await Promise.all(rows.map(([name, fn]) => t.test(name, fn)));
});

for (const lang of ['en', 'es']) row(`${lang}: from the sign-in page, a typed code leads to Connect Claude, and the second person is told`, async (t) => {
  const s = await server(t), W = WORDS[lang];
  const first = await s.firstAdmin();
  assert.ok(first.login);
  const code = await consoleCode(s, 'Sam', 'from', 'the', 'gym');
  const p = await phone(t, s, { lang });
  await p.open('/');
  await p.says(W.door); await p.shot('door');
  await p.tap(W.door);
  await p.type('.code-in', 'gp7cxwrd0r'); await p.tap(W.go); await p.says(W.odd);
  await p.type('.code-in', 'gp7cxwrd4'); await p.tap(W.go); await p.says(W.short);
  await p.type('.code-in', 'gp7cxwrd4r'); await p.tap(W.go); await p.says(W.wrong); await p.shot('wrong-code');
  await p.type('.code-in', code.toLowerCase().replace('-', ' ')); await p.shot('code-typed'); await p.tap(W.go);
  await p.says(W.before); await p.shot('before');
  const before = await p.b.evaluate(() => [...document.querySelectorAll('.auth-card a')].map(a => a.href));
  assert.deepEqual(before, [W.plans, 'https://acme.example/privacy']);
  assert.ok((await p.text()).includes(W.where), 'who could read it is said before anything is spent');
  await p.tap(W.plan);
  await p.says(W.name); await p.type('.auth-card input', 'Sam Rivera'); await p.shot('name');
  await p.tap(W.make);
  await p.until('the space being set up, or up', () => document.querySelector('.space-up, .fr')); await p.shot('setting-up');
  await p.until('the first-run steps', () => document.querySelector('.fr-steps')); await p.says(W.cc); await p.shot('connect-claude');
  assert.equal(await p.where(), `${ORIGIN}/`, 'the code is not left in the address');
  assert.equal(await p.b.evaluate(() => JSON.stringify(sessionStorage).includes('gfw.code')), false, 'nor in the tab');
  assert.deepEqual(p.threw, []);

  const q = await phone(t, s, { lang });
  await q.open(`/code#${code}`);
  await q.says(W.used); await q.shot('second-person');
  assert.equal(await q.where(), `${ORIGIN}/code`, 'the link\'s code left the address bar at once');
});

const ADMIN = {
  en: { make: 'Make a code', label: 'Who is it for?', one: 'It lets in 3 people', share: 'Share', done: 'Done', in: '0 of 3 came in', off: 'Turn off', offTitle: 'Turn off the code for', isOff: 'Turned off', text: 'Your code for Ghosts is' },
  es: { make: 'Crear un código', label: '¿Para quién es?', one: 'Deja entrar a 3 personas', share: 'Compartir', done: 'Listo', in: '0 de 3 entraron', off: 'Desactivar', offTitle: '¿Desactivar el código para', isOff: 'Desactivado', text: 'Tu código para Ghosts es' },
};
for (const lang of ['en', 'es']) row(`${lang}: an admin makes a code on a phone, shares it, and turns it off`, async (t) => {
  const s = await server(t, { GFW_MAX_PEOPLE: '3' }), W = ADMIN[lang];
  const first = await s.firstAdmin();
  await s.call('POST', '/api/lang', { lang }, first.login);
  const p = await phone(t, s, { lang });
  const [name, value] = first.login.split('=');
  await p.b.call('Network.setCookie', { name, value, url: ORIGIN });
  await p.open('/#/admin/users');
  await p.until('the setting-up card or the page', () => document.querySelector('.auth-card .link-btn, .admin-users'));
  // The way an admin goes on without a Claude of their own (auth.jsx SettingUp, first-run.jsx).
  await p.until('Administration', () => { if (document.querySelector('.admin-users')) return true; const b = [...document.querySelectorAll('.auth-card .link-btn')].find(x => /Admin/.test(x.innerText)); b?.click(); return false; });
  await p.shot('admin-people');
  await p.tap(W.make); await p.says(W.label);
  await p.type('.modal-body input', 'Sam, del gimnasio'); await p.type('.code-n', '3'); await p.shot('admin-new-code');
  await p.b.evaluate((w) => [...document.querySelectorAll('.modal footer button')].find(x => x.innerText.trim() === w).click(), W.make);
  await p.says(W.one); await p.shot('admin-code');
  const shown = await p.b.evaluate(() => document.querySelector('.code-big').innerText);
  assert.match(shown, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
  await p.tap(W.share);
  const shared = await p.until('what was shared', () => window.__shared);
  assert.ok(shared.text.startsWith(W.text) && shared.text.includes(shown) && shared.text.endsWith(`${ORIGIN}/code#${shown}`), shared.text);
  await p.tap(W.done);
  await p.says(W.in); await p.until('the codes', () => { document.querySelector('.code-row')?.scrollIntoView({ block: 'center' }); return !!document.querySelector('.code-row'); }); await p.shot('admin-codes');
  assert.ok(!(await p.text()).includes(shown), 'shown once');
  await p.tap(W.off); await p.says(W.offTitle); await p.shot('admin-turn-off');
  await p.b.evaluate((w) => [...document.querySelectorAll('.modal footer button')].find(x => x.innerText.trim() === w).click(), W.off);
  await p.says(W.isOff);
  assert.equal((await s.call('POST', '/api/code/look', { code: shown })).body.why, 'off');
  assert.deepEqual(p.threw, []);
});

for (const [lang, make, invite] of [['en', 'Make a code', 'Invite'], ['es', 'Crear un código', 'Invitar']]) row(`${lang}: hosted: Administration has one way to let somebody in, and it is the main button`, async (t) => {
  for (const env of [HOSTED, {}]) {
    const s = await server(t, env), p = await phone(t, s, { lang }), first = await s.firstAdmin(), [name, value] = first.login.split('=');
    await s.call('POST', '/api/lang', { lang }, first.login);
    await p.b.call('Network.setCookie', { name, value, url: ORIGIN });
    await p.open('/#/admin/users');
    await p.until('Administration', () => { if (document.querySelector('.admin-users')) return true; const b = [...document.querySelectorAll('.auth-card .link-btn')].find(x => /Admin/.test(x.innerText)); b?.click(); return false; });
    if (env === HOSTED) await p.shot('hosted-admin');
    const has = await p.b.evaluate(() => [...document.querySelectorAll('.admin-users > .row .btn')].map((x) => [x.innerText.trim(), x.classList.contains('primary')]));
    assert.deepEqual(has, env === HOSTED ? [[make, true]] : [[make, false], [invite, true]]);
    assert.deepEqual(p.threw, []);
  }
});

// Closing a space keeps what is in it, deleting one does not. Which is which stands beside the buttons, and not in a sheet
// that comes after somebody has chosen.
const CLOSE = { en: { close: 'Deactivate', kept: 'Deactivate closes their space', del: 'Delete now', only: 'Only if Ana asked you to', gone: 'Ana is deleted', off: 'Ana is deactivated' },
  es: { close: 'Desactivar', kept: 'Desactivar cierra su espacio', del: 'Borrar ya', only: 'Solo si Ana te lo pidió', gone: 'La cuenta de Ana quedó borrada', off: 'La cuenta de Ana quedó desactivada' } };
for (const lang of ['en', 'es']) row(`${lang}: the way to close a space and the way to delete one are told apart, and deleting asks for the name`, async (t) => {
  const s = await server(t, HOSTED), W = CLOSE[lang], first = await s.firstAdmin(), [name, value] = first.login.split('=');
  await s.call('POST', '/api/lang', { lang }, first.login);
  assert.equal((await s.join(s.tokenOf((await s.cli('invite-admin', 'Ana', '--another')).stdout.split('\n').find((l) => l.includes('/join#'))), 'Ana')).status, 200);
  const p = await phone(t, s, { lang }), foot = (w) => p.b.evaluate((x) => { const b = [...document.querySelectorAll('.modal footer button')].find((y) => y.innerText.trim() === x); if (!b.disabled) b.click(); return b.disabled; }, w);
  await p.b.call('Network.setCookie', { name, value, url: ORIGIN });
  await p.open('/#/admin/users');
  await p.until('Administration', () => { if (document.querySelector('.admin-users')) return true; const b = [...document.querySelectorAll('.auth-card .link-btn')].find(x => /Admin/.test(x.innerText)); b?.click(); return false; });
  await p.until('Ana', () => { const b = [...document.querySelectorAll('.admin-users .row-item')].find((x) => /Ana/.test(x.innerText)); b?.click(); return !!b; });
  await p.says(W.kept); assert.ok(!(await p.text()).includes(W.del), 'nothing here deletes');
  await p.b.evaluate(() => document.querySelector('.admin-danger').scrollIntoView({ block: 'center' })); await p.shot('close-a-space');
  await p.tap(W.close); await foot(W.close); await p.says(W.off);
  await p.says(W.only); await p.b.evaluate(() => document.querySelector('.admin-danger').scrollIntoView({ block: 'center' })); await p.shot('delete-a-space');
  await p.tap(W.del); await p.until('the box', () => !!document.querySelector('.modal input'));
  assert.equal(await foot(W.del), true, 'no name, no delete');
  await p.type('.modal input', 'Ana'); await p.shot('delete-asks-the-name');
  assert.equal(await foot(W.del), false); await p.says(W.gone);
  assert.deepEqual(p.threw, []);
});

// A sign-in that ran out is signed in for Claude until somebody uses it, and nothing at all after that. The ghost whose turn
// ended on it is the one who knows, and one that waits for a first sign-in says no such thing.
const RAN = { en: { on: 'Connected', off: 'Not connected', ran: 'Ran out', say: 'send your ghost its last message once more', again: 'Sign in again', first: 'Connect', more: 'Connect again' }, es: { on: 'Conectada', off: 'Sin conectar', ran: 'Se venció', say: 'vuelve a enviarle a tu ghost el último mensaje', again: 'Iniciar sesión de nuevo', first: 'Conectar', more: 'Conectar de nuevo' } };
for (const lang of ['en', 'es']) row(`${lang}: Settings say of a Claude sign-in that it ran out, that there is none, or that it is connected`, async (t) => {
  const s = await server(t, HOSTED), first = await s.firstAdmin(), [name, value] = first.login.split('='), W = RAN[lang];
  const RUNS = { at: 1787300000, why: 'Claude account sign-in', ran: true }, NEVER = { at: 1787300000, why: 'Claude account sign-in' }, ON = { state: 'connected', account: 'sam@acme.example' };
  for (const [what, login, signin, want] of [['used since', { state: 'idle' }, RUNS, 'ran'], ['not used since', ON, RUNS, 'ran'], ['never signed in', { state: 'idle' }, NEVER, 'off'],
    ['all well', ON, null, 'on'], ['a change that failed, the old one works', { state: 'failed', error: 'x', signedIn: true }, null, 'on'], ['a space that does not answer', ON, 'down', 'on']]) {
    const p = await phone(t, s, { lang, before: `const real = window.fetch; window.fetch = async (u, o) => {
      const at = new URL(u, location.href).pathname, json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
      if (at === '/api/space/login/status') return json(${JSON.stringify(login)});
      if (at === '/api/me/space') return json({ ...(await (await real(u, o)).json()), onboarded: 1787300000 });   // the first steps are behind them
      if (at === '/api/space/login/start') return json({ ok: true, state: 'waiting-code', url: 'https://claude.com/x' });
      if (at === '/api/ghosts' && ${JSON.stringify(signin)} === 'down') return json({ ok: false }, 502);
      return at === '/api/ghosts' ? json({ ok: true, ghosts: [{ slug: 'ada', name: 'Ada', status: 'idle', signin: null }, { slug: 'bo', name: 'Bo', status: ${JSON.stringify(signin ? 'signin' : 'idle')}, signin: ${JSON.stringify(signin)} }] }) : real(u, o);
    };` });
    await s.call('POST', '/api/lang', { lang }, first.login);
    await p.b.call('Network.setCookie', { name, value, url: ORIGIN });
    await p.open('/#/settings');
    await p.until('the panel', (words) => { if (!location.hash.startsWith('#/settings')) location.hash = '#/settings'; return [...document.querySelectorAll('.panel .btn')].some((x) => words.includes(x.innerText.trim())); }, [W.again, W.first, W.more]);
    const pills = await p.b.evaluate(() => [...document.querySelectorAll('.panel .pill')].map((x) => x.innerText.trim())), said = await p.text();
    assert.deepEqual([pills.includes(W.on), said.includes(`${W.off}.`), pills.includes(W.ran), said.includes(W.say)], [want === 'on', want === 'off', want === 'ran', want === 'ran'], what);
    if (what === 'used since') { await p.shot('claude-ran-out'); await p.tap(W.again); await p.until('the sign-in', () => !!document.querySelector('.modal input')); }
    assert.deepEqual(p.threw, []);
  }
});

// After a good sign-in the ghosts are started again one by one, and until then their list says what it said. Whoever
// has just signed in here is not told once more that it ran out; and a page that is open says the new thing by itself.
for (const lang of ['en', 'es']) row(`${lang}: Settings do not send somebody who has just signed in to Claude to sign in again`, async (t) => {
  const s = await server(t, HOSTED), first = await s.firstAdmin(), [name, value] = first.login.split('='), W = RAN[lang];
  await s.call('POST', '/api/lang', { lang }, first.login);
  const page = async (login) => {
    const p = await phone(t, s, { lang, before: `const real = window.fetch; window.__login = ${JSON.stringify(login)}; window.__ran = true; window.fetch = async (u, o) => {
      const at = new URL(u, location.href).pathname, json = (v) => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } });
      if (at === '/api/me/space') return json({ ...(await (await real(u, o)).json()), onboarded: 1787300000 });
      if (at === '/api/space/login/status') return json(window.__login);
      if (at === '/api/space/login/start') return json(window.__login = { state: 'waiting-code', url: 'https://claude.com/x' });
      if (at === '/api/space/login/code') return json(window.__login = { state: 'connected', account: 'sam@acme.example' });
      return at === '/api/ghosts' ? json({ ok: true, ghosts: [{ slug: 'bo', name: 'Bo', status: window.__ran ? 'signin' : 'idle', signin: window.__ran ? { at: 1787300000, why: 'x', ran: true } : null }] }) : real(u, o);
    };` });
    await p.b.call('Network.setCookie', { name, value, url: ORIGIN });
    const pills = () => p.b.evaluate(() => [...document.querySelectorAll('.panel .pill')].map((x) => x.innerText.trim()));
    const says = async (w) => { await p.until(w, (x) => { if (!location.hash.startsWith('#/settings')) location.hash = '#/settings'; return [...document.querySelectorAll('.panel .pill')].some((y) => y.innerText.trim() === x); }, w); return pills(); };
    await p.open('/#/settings');
    return { p, pills, says };
  };
  const a = await page({ state: 'idle' });
  await a.says(W.ran); await a.p.tap(W.again); await a.p.until('the sign-in', () => !!document.querySelector('.modal input'));
  await a.p.type('.modal input', 'good#code'); await a.p.b.evaluate(() => document.querySelector('.modal form').requestSubmit());
  await a.p.until('the end of it', () => { const b = document.querySelector('.modal .cc > footer .btn.primary'); b?.click(); return !!b; });
  assert.ok(!(await a.says(W.on)).includes(W.ran));
  await a.p.b.evaluate(() => { location.hash = '#/'; }); await a.p.until('another page', () => ![...document.querySelectorAll('.panel .pill')].length);
  await a.says(W.on); await new Promise((r) => setTimeout(r, 500));
  assert.ok(!(await a.pills()).includes(W.ran), 'the list has not caught up, and the page knows better');

  const b = await page({ state: 'connected', account: 'sam@acme.example' });
  await b.says(W.ran); await b.p.b.evaluate(() => { window.__ran = false; });
  assert.ok(!(await b.says(W.on)).includes(W.ran), 'signed in from somewhere else: said without a reload');
  assert.deepEqual([...a.p.threw, ...b.p.threw], []);
});

// Turning a ghost's browser on takes a passkey its space knows, and this page's is the Team server's. So the
// switch says where it is done, and asks the space for nothing that it would refuse.
const AWAY = { en: { app: 'Turn it on from the phone app', none: 'this server does not pair phones', edit: 'Edit' }, es: { app: 'Actívalo desde la app del teléfono', none: 'este servidor no conecta teléfonos', edit: 'Editar' } };
for (const lang of ['en', 'es']) row(`${lang}: a ghost's browser is turned on from the phone app, and the page says so`, async (t) => {
  const W = AWAY[lang];
  for (const app of [true, false]) {
    const s = await server(t, HOSTED), first = await s.firstAdmin(), [name, value] = first.login.split('=');
    const p = await phone(t, s, { lang, before: `const real = window.fetch; window.__asked = []; window.fetch = async (u, o) => {
      const at = new URL(u, location.href).pathname, json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
      if (at === '/api/health' || at === '/api/me') { const r = await (await real(u, o)).json(); return json({ ...r, app: ${app}, ...(r.user ? { user: { ...r.user, app: ${app} } } : {}) }); }
      if (at === '/api/space/login/status') return json({ state: 'connected', account: 'sam@acme.example' });
      if (at === '/api/me/space') return json({ ...(await (await real(u, o)).json()), onboarded: 1787300000 });
      if (at === '/api/ghosts/browser') { window.__asked.push(o.body); return json({ ok: false, needs: 'passkey', text: 'no' }, 428); }
      return at === '/api/ghosts' ? json({ ok: true, project: 'ghosts', ghosts: [{ slug: 'ada', name: 'Ada', status: 'idle', signin: null, guard: { usesBrowser: false, rules: [], allows: [], switches: {}, skip: [] } }] }) : real(u, o);
    };` });
    await s.call('POST', '/api/lang', { lang }, first.login);
    await p.b.call('Network.setCookie', { name, value, url: ORIGIN });
    await p.open('/#/ghosts/ada');
    await p.until('the ghost', (w) => { const b = [...document.querySelectorAll('.ghost-edit')][0]; b?.click(); return !!document.querySelector('#ghost-sw-browser'); }, W.edit);
    await p.b.evaluate(() => { const x = document.querySelector('#ghost-sw-browser'); x.scrollIntoView({ block: 'center' }); x.click(); });
    await p.says(app ? W.app : W.none); await p.shot(app ? 'browser-from-the-app' : 'browser-from-nowhere');
    assert.deepEqual([await p.b.evaluate(() => window.__asked), await p.b.evaluate(() => document.querySelector('#ghost-sw-browser').checked)], [[], false]);
    assert.deepEqual(p.threw, []);
  }
});

row('a link with the code in it goes straight on; a full server says so and the code is still good', async (t) => {
  const s = await server(t, { GFW_MAX_PEOPLE: '1' });
  await s.firstAdmin();
  const code = await consoleCode(s, 'Sam');
  const p = await phone(t, s);
  await p.open(`/code#${code}`);
  await p.says('no room for another person'); await p.shot('full');
  assert.match(await p.text(), /not used up: it works until \w+ \d+/);
  assert.equal(await p.b.evaluate(() => document.querySelector('.code-in').value), code, 'and stays there to try again');
});

row('a chat\'s own browser with no passkeys: said first, with a link that still carries the code', async (t) => {
  const s = await server(t);
  await s.firstAdmin();
  const code = await consoleCode(s, 'Sam');
  const p = await phone(t, s, { passkeys: false });
  await p.b.call('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'clipboard', { get: () => ({ writeText: async (x) => { window.__copied = x; } }) });` });
  await p.open(`/code#${code}`);
  await p.says('Passkeys do not work in here'); await p.shot('no-passkeys');
  assert.equal(await p.b.evaluate(() => !!document.querySelector('.code-in')), false, 'no code is asked for that could not be used');
  await p.tap('Copy the link');
  assert.equal(await p.until('the link', () => window.__copied), `${ORIGIN}/code#${code}`);
});

row('signed in already, a code\'s link changes nothing and spends nothing; Back leaves the door', async (t) => {
  const s = await server(t);
  const first = await s.firstAdmin();
  const code = await consoleCode(s, 'Sam');
  const p = await phone(t, s);
  await p.open('/'); await p.tap('I have a code'); await p.says('Type your code');
  assert.equal(await p.where(), `${ORIGIN}/code`);
  await p.b.evaluate(() => history.back());
  await p.says('Sign in with a passkey');
  const [name, value] = first.login.split('=');
  await p.b.call('Network.setCookie', { name, value, url: ORIGIN });
  await p.open(`/code#${code}`);
  await p.says('Your code is not used up');
  assert.ok(!(await p.where()).includes(code));
  assert.equal((await s.call('POST', '/api/code/look', { code })).status, 200);
});

// ── a hosted server (GFW_HOSTED=1): their own phone, their own browser, and leaving ──────────
const HOSTED = { GFW_HOSTED: '1', GFW_TRIAL: '1', GFW_CONTACT: 'mailto:hello@acme.example', GFW_RELAY_SOCKET: '/tmp/no-relay-here.sock' };
const MINE = {
  en: { door: 'I have a code', new: 'Ask us for a code', go: 'Continue', free: 'free during the trial', where: 'live on our server', plan: 'I have a Claude plan', make: 'Create a passkey', app: 'Get a code for the app', appHow: 'I have no computer', done: 'Done', del: 'Delete my account', sure: 'Delete your account?', all: 'It cannot be undone', yes: 'Delete everything', gone: 'Deleted',
    page: 'Delete your ghostfleet account', how: 'How to do it', in: 'Sign in with a passkey', who: 'You are signed in as Sam', person: 'Code for a new phone', brings: 'brings Sam back', hello: 'Welcome back, Sam', lost: 'stop working', back: 'Your account was not deleted' },
  es: { door: 'Tengo un código', new: 'Pídenos un código', go: 'Continuar', free: 'gratis durante la prueba', where: 'viven en nuestro servidor', plan: 'Ya tengo un plan de Claude', make: 'Crear llave de acceso', app: 'Obtener un código para la app', appHow: 'No tengo computadora', done: 'Listo', del: 'Eliminar mi cuenta', sure: '¿Eliminar tu cuenta?', all: 'No se puede deshacer', yes: 'Eliminar todo', gone: 'Eliminada',
    page: 'Eliminar tu cuenta de ghostfleet', how: 'Cómo hacerlo', in: 'Entrar con llave de acceso', who: 'Entraste como Sam', person: 'Código para un teléfono nuevo', brings: 'Con él Sam vuelve', hello: 'Hola de nuevo, Sam', lost: 'dejan de funcionar', back: 'Tu cuenta no se eliminó' },
};
const COMPANY = /\b(company|admins?|administrators?|employees?|teams?)\b|empresa|administrador|\bequipo\b/i;
const cookieOf = async (p) => { const { cookies } = await p.b.call('Network.getCookies', { urls: [ORIGIN] }); const c = cookies.find(x => x.name === 'gfw'); return c ? `gfw=${c.value}` : ''; };
// Sam comes in with a code, and their Claude is connected (the demo's), so the app itself is there.
async function sam(t, s, lang, W) {
  const p = await phone(t, s, { lang });
  await p.open('/'); await p.says(W.new); assert.doesNotMatch(await p.text(), COMPANY); await p.shot('hosted-door');
  await p.open(`/code#${await consoleCode(s, 'Sam')}`);
  await p.says(W.free); await p.says(W.where); assert.doesNotMatch(await p.text(), COMPANY); await p.shot('hosted-before');
  await p.tap(W.plan); await p.type('.auth-card input', 'Sam'); await p.tap(W.make);
  await p.until('the first-run steps', () => document.querySelector('.fr-steps')); assert.doesNotMatch(await p.text(), COMPANY);
  const login = await cookieOf(p);
  // The pretended space comes up a few seconds after it was made, and until then nobody answers in it. The
  // page has the same step open and starts a sign-in of its own, which ends this one: so by what is so now.
  for (let i = 0; i < 100; i++) {
    const at = (await s.call('GET', '/api/space/login/status', undefined, login)).body?.state;
    if (at === 'connected') break;
    if (at === 'waiting-code') await s.call('POST', '/api/space/login/code', { code: 'demo#code' }, login);
    else if (at !== 'checking') await s.call('POST', '/api/space/login/start', {}, login);
    await sleep(150);
  }
  assert.equal((await s.call('POST', '/api/me/onboarded', {}, login)).status, 200);
  return p;
}
for (const lang of ['en', 'es']) row(`${lang}: hosted: a code for their phone, and their account deleted from Settings`, async (t) => {
  const s = await server(t, HOSTED), W = MINE[lang];
  await s.firstAdmin();
  const p = await sam(t, s, lang, W);
  // Read again, now that the first steps are done; it goes to Ghosts by itself, before this or after it.
  await p.b.call('Page.reload');
  await p.until('Settings', (w) => { if (!location.hash.startsWith('#/settings')) location.hash = '#/settings'; return document.body.innerText.includes(w); }, W.app); assert.doesNotMatch(await p.text(), COMPANY);
  await p.tap(W.app); await p.says(W.appHow); await p.shot('settings-app-code');
  assert.match(await p.b.evaluate(() => document.querySelector('.code-big').innerText), /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
  await p.tap(W.done);
  await p.b.evaluate(() => { localStorage.setItem('gfw.drafts', '{"a":"a message not sent"}'); sessionStorage.setItem('gfw.x', '1'); });
  await p.tap(W.del); await p.says(W.sure); await p.says(W.all); await p.shot('settings-delete');
  await p.tap(W.yes); await p.says(W.gone); await p.shot('deleted');
  assert.deepEqual(await p.b.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((k) => k !== 'gfw.lang')), [], 'nothing of theirs is left in the browser');
  assert.equal((await s.call('GET', '/api/me/space', undefined, await cookieOf(p))).status, 401);
  assert.equal(await p.where(), `${ORIGIN}/`);
  assert.deepEqual(p.threw, []);
});
for (const lang of ['en', 'es']) row(`${lang}: hosted: the page that deletes an account without the app, after a lost phone`, async (t) => {
  const s = await server(t, HOSTED), W = MINE[lang];
  const first = await s.firstAdmin();
  const p = await sam(t, s, lang, W);
  await p.open('/'); await p.b.call('Network.clearBrowserCookies');
  // The admin makes a code for Sam alone, on Sam's own panel.
  const a = await phone(t, s, { lang }), [name, value] = first.login.split('=');
  await s.call('POST', '/api/lang', { lang }, first.login);
  await a.b.call('Network.setCookie', { name, value, url: ORIGIN });
  await a.open('/#/admin/users');
  await a.until('Administration', () => { if (document.querySelector('.admin-users')) return true; const b = [...document.querySelectorAll('.auth-card .link-btn')].find(x => /Admin/.test(x.innerText)); b?.click(); return false; });
  await a.b.evaluate(() => [...document.querySelectorAll('.admin-users .row-item')].find(x => /Sam/.test(x.innerText)).click());
  await a.tap(W.person); await a.says(W.brings); await a.shot('admin-new-phone');
  const code = await a.b.evaluate(() => document.querySelector('.code-big').innerText);
  // Sam, on another phone: no name asked, and what this ends is said first.
  const q = await phone(t, s, { lang });
  await q.open(`/code#${code}`); await q.says(W.hello); await q.says(W.lost); await q.shot('welcome-back');
  await q.tap(W.make);
  await q.until('the space again', () => document.querySelector('.space-up, .fr, .app, main'));
  await q.b.call('Network.clearBrowserCookies');
  await q.open('/delete'); await q.says(W.page); await q.says(W.how);
  assert.deepEqual(await q.b.evaluate(() => [...document.querySelectorAll('.leave-ways a')].map(x => x.href)), ['mailto:hello@acme.example']);
  assert.doesNotMatch(await q.text(), COMPANY); await q.shot('delete-page');
  await q.tap(W.in);
  await q.tap(W.in); await q.says(W.who); await q.shot('delete-signed-in');
  assert.equal(await q.b.evaluate(() => document.querySelectorAll('.toast').length), 0, 'nothing lies over the sheet\'s buttons');
  await q.tap(W.del); await q.says(W.sure); await q.tap(W.yes); await q.says(W.gone);
  assert.equal((await s.call('GET', '/api/admin/people', undefined, first.login)).body.people.length, 1);
  assert.deepEqual([...a.threw, ...q.threw], []);
  // The only admin, on the same page: refused, and told that nothing was deleted.
  if (lang === 'en') { await a.open('/delete'); await a.tap(W.del); await a.tap(W.yes); await a.says(W.back); }
});

// ── a space whose sandbox is dead ────────────────────────────────────────────────────────────
// The real server and the real spaces.mjs over a pretended provisioner, because the demo has no such space.
const DEAD = {
  en: { quiet: 'Your space is not answering', kept: 'The files in your space are kept', again: 'Restart my space', sure: 'Restart your space?', cut: 'is cut, and they do not take it up again', no: 'Cancel', busy: 'Restarting your space…', how: 'This page goes on by itself', opening: 'Opening your space…', wait: /You can restart it again in \d+ min\./,
    title: 'Your ghosts are stopped', say: 'We have been told of it', goes: 'it goes on when they are back', not: 'Your account was not deleted', later: 'nothing can be deleted', pill: 'Down' },
  es: { quiet: 'Tu espacio no responde', kept: 'Los archivos de tu espacio se conservan', again: 'Reiniciar mi espacio', sure: '¿Reiniciar tu espacio?', cut: 'se corta, y no lo retoman solos', no: 'Cancelar', busy: 'Reiniciando tu espacio…', how: 'Esta página sigue sola', opening: 'Abriendo tu espacio…', wait: /Puedes reiniciarlo de nuevo en \d+ min\./,
    title: 'Tus ghosts están detenidos', say: 'Ya nos llegó el aviso', goes: 'sigue sola cuando vuelvan', not: 'Tu cuenta no se eliminó', later: 'no se puede eliminar nada', pill: 'Caído' },
};
for (const lang of ['en', 'es']) row(`${lang}: hosted: a space that is dead on the server is said to be, is restarted by its person, and the page goes on when it is back`, async (t) => {
  const { ghosts } = JSON.parse(fs.readFileSync(new URL('../../../web/fixtures/ghosts.json', import.meta.url), 'utf8'));
  const prov = await fakeProvisioner(t, { ghosts: () => ghosts.slice(0, 2) }), W = MINE[lang], D = DEAD[lang];
  const s = await server(t, { ...HOSTED, ...prov.env, GFW_MODE: '', TEST_SPACES_REAL: '1' }), first = await s.firstAdmin();
  const p = await phone(t, s, { lang });
  // Their Claude is connected from the start here, so the code leads straight to their ghosts.
  await p.open(`/code#${await consoleCode(s, 'Sam')}`);
  await p.tap(W.plan); await p.type('.auth-card input', 'Sam'); await p.tap(W.make); await p.says('Steady Heron');
  const id = [...prov.spaces.keys()].at(-1);   // the admin's was made first
  // It dies while the page is open, and nobody touches anything.
  prov.spaces.get(id).stuck = Date.now(); s.advance(60000);
  const bar = () => p.b.evaluate(() => !!document.querySelector('.space-up')), stops = () => prov.calls.filter(([v]) => v === 'stop').length;
  await p.says(D.quiet); await p.says(D.kept);
  assert.equal(await bar(), false, 'nothing is under way, so no bar');
  assert.doesNotMatch(await p.text(), COMPANY); await p.shot('space-quiet');
  // It asks before: a no asks nothing of anybody. A yes is refused by the provisioner, and that is no failure.
  await p.tap(D.again); await p.says(D.sure); await p.says(D.cut); await p.shot('restart-asks');
  await p.tap(D.no); await p.says(D.quiet); assert.equal(stops(), 0);
  await p.tap(D.again); await p.says(D.sure); await p.tap(D.again);
  await p.says(D.busy); await p.says(D.how); await p.shot('restarting');
  assert.deepEqual([await bar(), stops(), (await p.text()).includes(D.say)], [true, 1, false]);
  await p.open('/'); await p.says(D.busy);   // opened again, it says the same
  // Five minutes on, it is called what it is.
  s.advance(60000 + 301000);
  await p.says(D.title); await p.says(D.say); await p.says(D.goes);
  assert.equal(await bar(), false); assert.doesNotMatch(await p.text(), COMPANY); await p.shot('dead-space');
  // Deleting: said not to be done, on the sheet, and the account is still there.
  await p.open('/delete'); await p.tap(W.del); await p.tap(W.yes);
  await p.says(D.not); await p.says(D.later); await p.shot('dead-space-delete');
  assert.doesNotMatch(await p.text(), COMPANY);
  assert.equal(prov.spaces.has(id), true);
  // Administration: which one it is, and the line that mends it.
  const a = await phone(t, s, { lang }), [name, value] = first.login.split('=');
  await s.call('POST', '/api/lang', { lang }, first.login);
  await a.b.call('Network.setCookie', { name, value, url: ORIGIN });
  await a.open('/#/admin/users');
  await a.until('Administration', () => { if (document.querySelector('.admin-users')) return true; [...document.querySelectorAll('.auth-card .link-btn')].find(x => /Admin/.test(x.innerText))?.click(); return false; });
  await a.says(D.pill); await a.shot('dead-space-people');
  await a.b.evaluate(() => [...document.querySelectorAll('.admin-users .row-item')].find(x => /Sam/.test(x.innerText)).click());
  await a.says(`gvisor.sh end gfc-${id}`); await a.shot('dead-space-person');
  // Ended by root, and started again: the page that waits goes on, untouched.
  await p.open('/'); await p.says(D.title);
  delete prov.spaces.get(id).stuck;
  await p.says('Steady Heron');
  assert.deepEqual([...p.threw, ...a.threw], []);
});

// Not dead for Docker, and silent all the same: for this one the page used to say "Setting up your space" for
// as long as the server let a question hang. On a screen of a computer's size, where the picture is another one.
for (const lang of ['en', 'es']) row(`${lang}: hosted: somebody who lands on a space that hangs restarts it, and is in`, async (t) => {
  const { ghosts } = JSON.parse(fs.readFileSync(new URL('../../../web/fixtures/ghosts.json', import.meta.url), 'utf8'));
  const prov = await fakeProvisioner(t, { ghosts: () => ghosts.slice(0, 2) }), W = MINE[lang], D = DEAD[lang];
  const s = await server(t, { ...HOSTED, ...prov.env, GFW_MODE: '', TEST_SPACES_REAL: '1' }); await s.firstAdmin();
  const p = await phone(t, s, { lang, width: 1280, height: 800 });
  await p.open(`/code#${await consoleCode(s, 'Sam')}`);
  await p.tap(W.plan); await p.type('.auth-card input', 'Sam'); await p.tap(W.make); await p.says('Steady Heron');
  const id = [...prov.spaces.keys()].at(-1), space = prov.spaces.get(id);
  assert.ok(!(await p.text()).includes(D.again), 'nobody whose space answers is offered this');
  s.advance(180000); space.hangs = true;
  await p.open('/'); await p.says(D.opening); await p.shot('space-opening');
  s.advance(205000);
  await p.says(D.quiet); await p.shot('space-quiet-wide');
  await p.tap(D.again); await p.says(D.sure); await p.shot('restart-asks-wide');
  space.takes = { stop: 2500 };
  await p.tap(D.again); await p.says(D.busy); await p.shot('restarting-wide');
  await p.says('Steady Heron');
  assert.deepEqual(prov.calls.filter(([v]) => ['stop', 'start', 'archive', 'delete'].includes(v)), [['stop', id], ['start', id]]);
  // It hangs again within the ten minutes: said, with the button there and not yet to be pressed.
  s.advance(205000 + 180000); space.hangs = true;
  await p.open('/'); await p.says(D.opening); s.advance(205000 + 180000 + 25000);
  await p.says(D.quiet); await p.until('until when', (re) => new RegExp(re).test(document.body.innerText), D.wait.source); await p.shot('restart-not-yet');
  assert.equal(await p.b.evaluate((w) => [...document.querySelectorAll('.auth-card button')].find((x) => x.innerText.trim() === w).disabled, D.again), true);
  assert.deepEqual(p.threw, []);
});
