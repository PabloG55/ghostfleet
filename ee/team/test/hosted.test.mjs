// A server that is somebody's for other people, not a company's for its own (GFW_HOSTED=1,
// docs/ghosts-team.md §5): the words speak to one person, nobody is shown anybody else, no key pays
// for everybody, and what the server keeps of a person ends. Each row that is about the setting is
// asked of a server without it too, so that a Team server is seen to stay as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spacesServer, atEnd, seated, filesUnder } from './helpers/spaces-rig.mjs';
import { authenticator } from './helpers/webauthn-soft.mjs';
import en from '../shared/i18n/en.js';
import es from '../shared/i18n/es.js';
import hosted from '../shared/i18n/hosted.js';
import { createInvite } from '../server/people.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 24 * 3600 * 1000;
// An admin's invite, by the console: the one invite a hosted server takes. → its token
const fromConsole = async (s, name) => { const r = await s.cli('invite-admin', name, '--another'); assert.equal(r.code, 0, r.stderr); return s.tokenOf(r.stdout.split('\n').find((l) => l.includes('/join#'))); };
// Everything a person's own pages and the routes behind them are written in.
const PAGES = ['web/src/auth.jsx', 'web/src/code.jsx', 'web/src/leave.jsx', 'web/src/phone-code.jsx', 'web/src/connect-claude.jsx', 'web/src/first-run.jsx', 'web/src/slots.jsx',
  'web/src/passkey.js', 'server/people.mjs', 'server/codes.mjs', 'server/app-door.mjs', 'server/spaces.mjs', 'server/passkey.mjs'];
// ...except these, which such a person is never shown.
const NOT_THEIRS = {
  'auth.setup.who': 'the shared fleet\'s setup', 'auth.setup.then': 'the shared fleet\'s setup', 'auth.tagline': 'the shared fleet\'s name line',
  'settings.askAdmin': 'the shared fleet\'s Settings', 'settings.adminWhere': 'the shared fleet\'s Settings', 'nav.admin': 'the admin\'s', 'admin.users': 'the admin\'s',
  'spaces.setup.who': 'nobody has an account yet: whoever installs it', 'spaces.setup.then': 'the same', 'spaces.up.admin': 'the admin\'s button',
  'spaces.claude.company': 'a company\'s key, which a hosted server has not', 'spaces.first.s3company': 'the same', 'people.err.mode': 'the same', 'people.err.noGateway': 'the same',
  'err.lastAdmin': 'the admin\'s', 'people.err.useDeactivate': 'the admin\'s',
};
const COMPANY = /\b(company|companies|admins?|administrators?|employees?|teams?|teammates?|coworkers?)\b|empresa|compañía|\badmins?\b|administrador|\bequipo\b|emplead|colega/i;

test('no word of a person\'s own pages speaks of a company, an admin or a team', () => {
  const keys = new Set();
  for (const f of PAGES) for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/'([a-z][\w-]*(?:\.[\w-]+)+)'/g)) if (m[1] in en) keys.add(m[1]);
  // The refusals of a code are put together from the word the server found.
  for (const k of Object.keys(en)) if (k.startsWith('code.no.')) keys.add(k);
  assert.ok(keys.size > 120, `read ${keys.size} keys`);
  const bad = [];
  for (const [l, words] of [['en', { ...en, ...hosted.en }], ['es', { ...es, ...hosted.es }]])
    for (const k of keys) if (!NOT_THEIRS[k] && COMPANY.test(words[k])) bad.push(`${l} ${k}: ${words[k]}`);
  assert.deepEqual(bad, []);
  // The other direction: the words of a company's server are what this looks for.
  assert.ok(COMPANY.test(en['spaces.signin.new']) && COMPANY.test(es['spaces.signin.new']) && COMPANY.test(en['people.err.space']));
});

test('the words laid over are in both languages, with the same blanks, over words that exist', () => {
  assert.deepEqual(Object.keys(hosted.en).sort(), Object.keys(hosted.es).sort());
  const blanks = (s) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join();
  for (const l of ['en', 'es']) for (const [k, v] of Object.entries(hosted[l])) {
    const base = (l === 'en' ? en : es)[k];
    assert.ok(base !== undefined, `${k} is not a word of ${l}.js`);
    assert.ok(blanks(base).includes(blanks(v)), `${l} ${k} asks for a blank nobody fills`);
  }
});

// Their own account deleted, as the page does it: the passkey once more, for this and nothing else.
async function leaves(s, login, auth, over = {}) {
  const o = await s.call('POST', '/api/me/delete/options', {}, login);
  if (o.status !== 200) return o;
  return s.call('POST', '/api/me/delete', { confirm: true, credential: auth.get(o.body.options, { origin: 'https://ghosts.acme.example' }), ...over }, login);
}
// Someone comes in with a code, in a browser.
async function comeIn(s, name, label = name) {
  const made = await s.cli('make-code', label); assert.equal(made.code, 0, made.stderr);
  const code = made.stdout.trim().split('\n')[1], auth = authenticator();
  const l = await s.call('POST', '/api/code/look', { code });
  const o = await s.call('POST', '/api/code/options', { ticket: l.body.ticket, name });
  const f = await s.call('POST', '/api/code/finish', { ticket: l.body.ticket, name, credential: auth.create(o.body.options, { origin: 'https://ghosts.acme.example' }) });
  assert.equal(f.status, 200, f.text);
  return { id: f.body.user.id, login: f.cookie.split(';')[0], auth };
}
const HOSTED = { GFW_HOSTED: '1', GFW_CONTACT: 'mailto:hello@acme.example', GFW_TRIAL: '1' };

test('hosted: an id says nothing of whose it is, and nobody is shown anybody else', async (t) => {
  const s = await spacesServer(t, { env: { ...HOSTED, GFW_SECRET_KEY_FILE: '/dev/null' } });
  const boss = await s.firstAdmin('boss'), ana = await comeIn(s, 'Ana María');
  assert.match(ana.id, /^p-[0-9a-f]{12}$/);
  assert.ok(s.spaces().some((x) => x.op === 'create' && x.id === ana.id));
  const h = (await s.call('GET', '/api/health')).body;
  assert.deepEqual([h.hosted, h.contact, h.trial, h.app], [true, 'mailto:hello@acme.example', true, false]);
  for (const [m, p] of [['GET', '/api/share/people'], ['GET', '/api/share/offers'], ['POST', '/api/share/offer']])
    for (const who of [ana, boss]) assert.equal((await s.call(m, p, m === 'POST' ? {} : undefined, who.login)).status, 404, p);
  for (const m of ['GET', 'POST']) assert.equal((await s.call(m, '/api/admin/company-key', m === 'POST' ? { action: 'set', key: 'x' } : undefined, boss.login)).status, 404);
  // What a person's own server says when their space is away.
  const no = await s.call('POST', '/api/passkey/signin', { credential: {} }, '', { 'X-GFW-Lang': 'es' });
  assert.equal(COMPANY.test(no.text), false, no.text);
});

test('not hosted: an id is a name, a copy can be shared, and the company has a key', async (t) => {
  const s = await spacesServer(t);
  const boss = await s.firstAdmin('boss'), ana = await comeIn(s, 'Ana María');
  assert.equal(ana.id, 'ana-maria');
  assert.equal((await s.call('GET', '/api/share/people', undefined, ana.login)).status, 200);
  assert.equal((await s.call('GET', '/api/admin/company-key', undefined, boss.login)).status, 200);
  const h = (await s.call('GET', '/api/health')).body;
  assert.deepEqual([h.hosted, h.contact, h.trial], [false, null, false]);
});

test('hosted: somebody who deletes their account leaves nothing behind that says who they were', async (t) => {
  const s = await seated(t, { env: HOSTED });
  const boss = await s.firstAdmin('boss'), ana = await comeIn(s, 'Ana María', 'Ana from the gym'), other = await comeIn(s, 'Ana María', 'The other one');
  assert.equal((await s.cli('make-code', 'Ben')).code, 0);
  // Something an admin did about her, and a sign-in of hers.
  await s.call('POST', '/api/admin/people/deactivate', { id: ana.id }, boss.login);
  await s.call('POST', '/api/admin/people/reactivate', { id: ana.id }, boss.login);
  const again = await s.signIn(ana.auth);
  assert.equal(again.status, 200, again.text);
  assert.ok(s.activity().some((r) => r.subject === 'Ana María'));
  await s.call('POST', '/api/admin/people/deactivate', { id: other.id }, boss.login);
  await s.call('POST', '/api/admin/people/reactivate', { id: other.id }, boss.login);
  const rows = (id) => s.activity().filter((r) => r.user === id || r.about === id).length, before = rows(other.id);
  assert.equal(before, 3);
  assert.equal((await leaves(s, again.login, ana.auth, { confirm: undefined })).status, 400);
  const done = await leaves(s, again.login, ana.auth);
  assert.deepEqual([done.status, done.body.state], [200, 'deleted'], done.text);
  assert.match(done.cookie, /gfw=;.*Max-Age=0/);
  assert.ok(s.spaces().some((x) => x.op === 'remove' && x.id === ana.id));
  assert.equal((await s.call('GET', '/api/me/space', undefined, again.login)).status, 401);
  assert.equal((await s.signIn(ana.auth)).status, 401);
  assert.equal(rows(other.id), before, 'somebody else of the same name keeps theirs');
  assert.equal((await s.signIn(other.auth)).status, 200);
  for (const [f, bytes] of filesUnder(s.data)) for (const x of [ana.id, 'Ana from the gym', ana.auth.id])
    assert.equal(bytes.includes(x), false, `${path.basename(f)} still says ${x}`);
  assert.ok(s.activity().some((r) => r.verb === 'leave' && r.user === 'system' && r.subject === ''), 'and the log says that somebody left');
  assert.equal((await s.call('GET', '/api/me/space', undefined, boss.login)).status, 200, 'nobody else was touched');
  assert.ok(fs.readFileSync(path.join(s.dir, 'codes.json'), 'utf8').includes('Ben'), 'nor a code that is still open');
});

test('a browser left open is not enough to delete an account: the passkey is asked for, for this, once, and it is theirs', async (t) => {
  const s = await seated(t, { env: HOSTED });
  await s.firstAdmin('boss');
  const ana = await comeIn(s, 'Ana'), ben = await comeIn(s, 'Ben'), origin = 'https://ghosts.acme.example';
  const ask = async (who = ana) => (await s.call('POST', '/api/me/delete/options', {}, who.login)).body.options;
  const del = (credential) => s.call('POST', '/api/me/delete', { confirm: true, credential }, ana.login);
  assert.deepEqual((await ask()).allowCredentials.map((c) => c.id), [ana.auth.id]);
  assert.equal((await s.call('POST', '/api/me/delete/options', {})).status, 401);
  const signin = (await s.call('POST', '/api/passkey/options', {})).body.options;
  const kinds = { 'none': undefined, 'one made for a sign-in': ana.auth.get(signin, { origin }), 'somebody else\'s passkey': ben.auth.get(await ask(), { origin }), 'one asked for by somebody else': ana.auth.get(await ask(ben), { origin }) };
  for (const [what, c] of Object.entries(kinds)) { const r = await del(c); assert.equal(r.status, 403, `${what}: ${r.text}`); }
  assert.equal((await s.call('GET', '/api/me/space', undefined, ana.login)).status, 200, 'still here, and still signed in');
  assert.ok(!s.spaces().some((x) => x.op === 'remove'));
  // And one that was for this does not open a sign-in.
  assert.equal((await s.call('POST', '/api/passkey/signin', { credential: ana.auth.get(await ask(), { origin }) })).status, 401);
  assert.equal((await leaves(s, ana.login, ana.auth)).status, 200);
});

test('hosted: an invite goes with whoever came in by it, and an old one by itself', async (t) => {
  const s = await seated(t, { env: HOSTED });
  await s.firstAdmin('boss');
  const i = await fromConsole(s, 'Cam from work'), open = await fromConsole(s, 'Dee');
  const cam = await s.join(i, 'Cam'); assert.equal(cam.status, 200, cam.text);
  assert.equal((await leaves(s, cam.login, cam.auth)).status, 200);
  for (const [f, bytes] of filesUnder(s.data)) assert.equal(bytes.includes('Cam'), false, `${path.basename(f)} still says Cam`);
  assert.equal((await s.call('POST', '/api/join/look', { token: open })).status, 200, 'the other one is still good');
});

test('hosted: only a code lets somebody in: no invite from Administration, and none left from before works', async (t) => {
  const old = (s) => { const { token, invite } = createInvite(s.dir, { name: 'Eve', by: 'boss', now: Math.floor(Date.now() / 1000) }); return { token, id: invite.id }; };
  const s = await seated(t, { env: HOSTED }), boss = await s.firstAdmin('boss'), was = old(s);
  for (const [p, b] of [['', { name: 'Eve' }], ['', { name: 'Eve', role: 'admin' }], ['/revoke', { id: was.id }]]) assert.equal((await s.call('POST', `/api/admin/invites${p}`, b, boss.login)).status, 404, p);
  assert.deepEqual((await s.call('GET', '/api/admin/people', undefined, boss.login)).body.invites, []);
  // Made while this server was still a company's.
  for (const verb of ['look', 'options', 'finish']) assert.equal((await s.call('POST', `/api/join/${verb}`, { token: was.token, name: 'Eve' })).status, 404, verb);
  // Whoever installs it makes the admins, on the console.
  assert.equal((await s.join(await fromConsole(s, 'Zoe'), 'Zoe')).status, 200);
  const no = await s.cli('invite-admin', 'Zoe');
  assert.equal(no.code, 1); assert.doesNotMatch(no.stderr, /from Administration/); assert.match(no.stderr, /--another/);

  const c = await seated(t), them = await c.firstAdmin('boss'), kept = old(c);
  const inv = await c.invite(them.login, 'Sam');
  assert.equal(inv.status, 200, 'a company\'s invites are as they were');
  assert.equal((await c.call('POST', '/api/join/look', { token: kept.token })).status, 200);
  assert.equal((await c.call('GET', '/api/admin/people', undefined, them.login)).body.invites.length, 2);
  assert.match((await c.cli('invite-admin', 'Zoe')).stderr, /from Administration/);
});

test('not hosted: the company\'s record of who left stays', async (t) => {
  const s = await spacesServer(t);
  await s.firstAdmin('boss');
  const ana = await comeIn(s, 'Ana María');
  assert.equal((await leaves(s, ana.login, ana.auth)).status, 200);
  assert.ok(s.activity().some((r) => r.verb === 'join' && r.subject === 'Ana María'));
  assert.ok(s.activity().some((r) => r.verb === 'leave' && r.user === 'ana-maria'));
});

test('the only admin cannot delete themselves, and a space that will not go keeps its account', async (t) => {
  const flag = path.join('/tmp', `gfw-leave-${process.pid}`);
  t.after(() => fs.rmSync(flag, { force: true }));
  const s = await spacesServer(t, { env: { TEST_SPACES_FAIL_FILE: flag } });
  const boss = await s.firstAdmin('boss'), ana = await comeIn(s, 'Ana');
  assert.equal((await leaves(s, boss.login, boss.auth)).status, 409);
  fs.writeFileSync(flag, 'remove');
  const no = await leaves(s, ana.login, ana.auth);
  assert.equal(no.status, 502);
  fs.writeFileSync(flag, '');
  const in_ = await s.signIn(ana.auth);
  assert.equal(in_.status, 200, 'the account is still there');
  assert.equal((await leaves(s, in_.login, ana.auth)).status, 200);
});

for (const on of [true, false]) test(`what people did is kept ${on ? '30 days on a hosted server' : 'on a company\'s'}`, async (t) => {
  const base = fs.mkdtempSync('/tmp/gfw-act-'), dir = path.join(base, 'data', 'real'), now = Math.floor(Date.now() / 1000);
  atEnd(t, () => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(dir, { recursive: true });
  const inv = (id, days) => ({ id, hash: 'h', name: id, role: 'member', by: 'console', created: 0, expires: now - days * DAY / 1000, used: null, revoked: false });
  fs.writeFileSync(path.join(dir, 'invites.json'), JSON.stringify({ invites: [inv('old', 31), inv('new', 29)] }));
  fs.writeFileSync(path.join(dir, 'activity.jsonl'), [[31, 'old'], [29, 'new']].map(([d, user]) => JSON.stringify({ ts: now - d * DAY / 1000, user, verb: 'login', ip: '203.0.113.9' }) + '\n').join(''));
  fs.writeFileSync(path.join(dir, 'logins.json'), JSON.stringify({ over: { user: 'old', exp: now - 5 }, open: { user: 'new', exp: now + 3600 } }));
  const s = await spacesServer(t, { root: base, env: on ? HOSTED : {} });
  // The sweep runs five seconds after a start.
  for (let i = 0; i < 140 && (on ? s.activity().length > 1 : i < 130); i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(s.activity().map((r) => r.user), on ? ['new'] : ['old', 'new']);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'logins.json'), 'utf8'))), ['open'], 'a sign-in that ran out is off the disk');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'invites.json'), 'utf8')).invites.map((i) => i.id), on ? ['new'] : ['old', 'new']);
});

test('a contact that is no address stops the server, said', async () => {
  const { execFile } = await import('node:child_process');
  const out = await new Promise((r) => execFile(process.execPath, [path.join(root, 'server/index.mjs'), '--port', '0'], { env: { ...process.env, GHOSTFLEET_HOME: path.resolve(root, '..', '..'), GFW_SPACES: '1', GFW_PUBLIC_ORIGIN: 'https://ghosts.acme.example', GFW_CONTACT: 'hello', GFW_DATA: fs.mkdtempSync('/tmp/gfw-c-') }, timeout: 60000 }, (e, o, x) => r([e?.code, String(x)])));
  assert.equal(out[0], 2, out[1]); assert.match(out[1], /GFW_CONTACT/);
});
