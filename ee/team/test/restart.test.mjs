// "Restart my space" (server/restart.mjs, docs/ghosts-team.md §4): the real server with the real spaces.mjs,
// over a pretended provisioner that writes down every verb it is asked for. The page is walked by
// code-door.test.mjs, and the phone app's way by app-door.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeProvisioner } from '../../ghosts-team/test/fake-provisioner.mjs';
import { spacesServer, seated } from './helpers/spaces-rig.mjs';

const VERBS = ['create', 'start', 'stop', 'archive', 'delete'], MIN = 60000;
async function rig(t) {
  const prov = await fakeProvisioner(t);
  const s = await seated(t, { env: { ...prov.env, GFW_HOSTED: '1', TEST_SPACES_REAL: '1' } });
  const admin = await s.firstAdmin(), logins = { admin: admin.login }; let clock = 0;
  for (const who of ['sam', 'ana']) logins[who] = (await s.join(s.tokenOf((await s.cli('invite-admin', who, '--another')).stdout.split('\n').find((l) => l.includes('/join#'))), who)).login;
  // What the server does by itself at the start (its first sweep) is over before a row counts verbs.
  const until = async (what, fn) => { for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`waited 10 s for ${what}`); };
  const state = async (who) => (await s.call('GET', '/api/space/state', undefined, logins[who])).body;
  for (const who of ['admin', 'sam', 'ana']) await until(`${who}'s space`, async () => (await state(who)).ready);
  // A hosted server's ids are drawn, not made of the name. The spaces were made in this order.
  const ids = Object.fromEntries(prov.calls.filter(([v]) => v === 'create').map(([, id], i) => [['admin', 'sam', 'ana'][i], id]));
  const who = (id) => Object.keys(ids).find((k) => ids[k] === id) || id;
  prov.calls.length = 0;
  return { ...s, prov, ids, logins, state, until, space: (name) => prov.spaces.get(ids[name]),
    pass: (ms) => { clock += ms; s.advance(clock); },
    did: () => prov.calls.filter(([v]) => VERBS.includes(v)).map(([v, id]) => `${v} ${who(id)}`),
    rows: () => s.activity().filter((r) => r.verb === 'space_restart').map((r) => [who(r.user), r.result]),
    press: (who, body = {}, q = '') => s.call('POST', `/api/me/restart${q}`, body, logins[who] || '') };
}

test('a healthy space: stopped and started, once and in that order, and nothing that touches the files', async (t) => {
  const r = await rig(t);
  assert.equal((await r.state('sam')).restart, null);
  const no = await r.press('sam');
  assert.deepEqual([no.status, no.body.ok, no.body.restart.going], [202, true, true], no.text);
  const back = await r.until('the space again', async () => { const s = await r.state('sam'); return s.ready && s; });
  assert.deepEqual(r.did(), ['stop sam', 'start sam']);
  assert.deepEqual([back.restart.going, back.restart.wait > 500], [false, true], 'back, and the ten minutes go on');
  assert.deepEqual(r.rows(), [['sam', 'ran']]);
});

test('while it is being stopped nobody is told that it is up, and nothing starts it a second time', async (t) => {
  const r = await rig(t);
  r.pass(31000);   // that page asks for a start at most every thirty seconds, and the sign-up was one
  r.space('sam').takes = { stop: 1500, start: 1500 };
  const press = r.press('sam');
  await r.until('the stop', () => r.did().length);
  const s = await r.state('sam');
  assert.deepEqual([s.ready, s.restart.going], [false, true], 'its gate still answers, and that is not that it is back');
  // Stopped, and the start under way: the page that waits for a space asks for one that is down to be started.
  await r.until('the start', () => r.did().length === 2);
  await r.call('GET', '/api/me/space', undefined, r.logins.sam);
  assert.equal((await press).status, 202);
  await r.until('the space again', async () => (await r.state('sam')).ready);
  assert.deepEqual(r.did(), ['stop sam', 'start sam']);
});

test('only their own: whatever a request names, and an admin too', async (t) => {
  const r = await rig(t);
  assert.equal((await r.press('sam', { id: r.ids.ana, user: r.ids.ana, space: r.ids.ana }, `?id=${r.ids.ana}`)).status, 202);
  await r.until('the start', () => r.did().length === 2);
  assert.deepEqual(r.did(), ['stop sam', 'start sam']);
  assert.equal((await r.press('admin', { id: r.ids.ana })).status, 202);
  await r.until('the start', () => r.did().length === 4);
  assert.deepEqual(r.did().slice(2), ['stop admin', 'start admin']);
  assert.deepEqual(r.rows(), [['sam', 'ran'], ['admin', 'ran']]);
});

test('signed out: refused, and nothing is asked of anybody\'s space', async (t) => {
  const r = await rig(t);
  assert.equal((await r.press('nobody', { id: r.ids.sam })).status, 401);
  assert.equal((await r.call('POST', '/api/me/restart', {}, 'gfw=not-a-sign-in')).status, 401);
  // Closed by an admin: the sign-in of before is good for nothing.
  assert.equal((await r.call('POST', '/api/admin/people/deactivate', { id: r.ids.ana }, r.logins.admin)).status, 200);
  const was = r.did().length;
  assert.equal((await r.press('ana')).status, 401);
  assert.deepEqual([r.did().length, r.rows()], [was, []]);
});

test('twice in a row: once in ten minutes for each person, and it says how long', async (t) => {
  const r = await rig(t);
  const both = await Promise.all([r.press('sam'), r.press('sam')]);
  assert.deepEqual(both.map((x) => x.status).sort(), [202, 429], 'two taps are one');
  await r.until('the start', () => r.did().length === 2);
  r.pass(9 * MIN);
  const no = await r.press('sam');
  assert.deepEqual([no.status, no.body.wait > 0 && no.body.wait <= 60], [429, true], no.text);
  assert.match(no.body.text, /1 min/);
  assert.equal((await r.press('ana')).status, 202, 'somebody else\'s ten minutes are their own');
  r.pass(MIN + 1000);
  assert.equal((await r.press('sam')).status, 202);
  await r.until('the starts', () => r.did().length === 6);
  assert.deepEqual(r.did().filter((x) => /sam/.test(x)), ['stop sam', 'start sam', 'stop sam', 'start sam']);
});

test('a dead one refuses with 503: it is being restarted, not failed, and it is back once root has ended it', async (t) => {
  const r = await rig(t);
  r.space('sam').stuck = Date.now();
  assert.deepEqual([(await r.state('sam')).state, (await r.state('sam')).restart], ['stuck', null]);
  const x = await r.press('sam');
  assert.deepEqual([x.status, x.body.restart.going, x.body.restart.failed], [202, true, false], x.text);
  const s = await r.state('sam');
  assert.deepEqual([s.state, s.ready, s.restart.going, s.restart.late], ['stuck', false, true, false]);
  assert.equal((await r.press('sam')).status, 429);
  assert.deepEqual(r.did(), ['stop sam'], 'asked once: more of it is no use');
  r.pass(5 * MIN);
  assert.equal((await r.state('sam')).restart.late, true, 'after five minutes it is called what it is');
  delete r.space('sam').stuck;     // root ended it, and the provisioner started it by itself
  const back = await r.until('the space again', async () => { const y = await r.state('sam'); return y.ready && y; });
  assert.equal(back.restart.going, false);
  assert.deepEqual(r.rows(), [['sam', 'ran']]);
});

test('one that could not be asked for is said to have failed, and does not cost the ten minutes', async (t) => {
  const r = await rig(t);
  r.space('sam').fails = 'stop';
  const no = await r.press('sam');
  assert.deepEqual([no.status, /could not be restarted/.test(no.body.text)], [502, true], no.text);
  assert.deepEqual([(await r.state('sam')).ready, r.rows()], [true, [['sam', 'refused']]]);
  assert.equal((await r.press('sam')).status, 429, 'not at once');
  delete r.space('sam').fails; r.pass(31000);
  assert.equal((await r.press('sam')).status, 202);
});

test('an account that is closed or deleted while its space is being stopped: not started again, and no name is left', async (t) => {
  const r = await rig(t);
  r.space('sam').takes = { stop: 2500 }; r.space('ana').takes = { stop: 2500 };
  const one = r.press('sam'), two = r.press('ana');
  await r.until('both stops', () => r.did().length === 2);
  // Closing them does not have to wait for that: both are closed, and one is gone, before their stop is over.
  for (const x of ['sam', 'ana']) { r.space(x).takes = null; assert.equal((await r.call('POST', '/api/admin/people/deactivate', { id: r.ids[x] }, r.logins.admin)).status, 200); }
  assert.equal((await r.call('POST', '/api/admin/people/delete', { id: r.ids.ana, name: 'ana' }, r.logins.admin)).status, 200);
  assert.equal(r.rows().length, 0, 'the stop is still under way');
  await Promise.all([one, two]);
  assert.deepEqual(r.did().filter((x) => x.startsWith('start')), []);
  assert.deepEqual(r.rows().filter(([u]) => u === 'ana'), []);
});

test('a space that hangs is named within half a minute, and one that is only busy is let in when it answers', async (t) => {
  const r = await rig(t);
  r.pass(3 * MIN);                 // not just started: one that starts is silent too
  r.space('sam').hangs = true;
  let t0 = Date.now(), s = await r.state('sam');
  assert.deepEqual([s.state, s.ready, s.quiet, s.fresh], ['running', false, false, false]);
  assert.ok(Date.now() - t0 < 6000, 'the page is answered, though the space is not');
  // Somebody who closed the page and is back an hour later has not been waiting for an hour.
  r.pass(60 * MIN);
  assert.equal((await r.state('sam')).quiet, false);
  r.pass(21000);
  assert.equal((await r.state('sam')).quiet, true);
  assert.equal((await r.press('sam')).status, 202);
  await r.until('the space again', async () => (await r.state('sam')).ready);
  // Busy: five seconds for an answer is longer than one asking waits, and the answer is not lost for that.
  r.space('ana').slowMs = 5000; t0 = Date.now();
  assert.equal((await r.state('ana')).ready, false);
  await new Promise((x) => setTimeout(x, 2500));
  s = await r.state('ana');
  assert.deepEqual([s.ready, s.quiet, Date.now() - t0 < 9000], [true, false, true]);
});

test('a space that has just been started is not called silent', async (t) => {
  const r = await rig(t);
  assert.equal((await r.press('sam')).status, 202);
  await r.until('the start', () => r.did().length === 2);
  r.space('sam').hangs = true;
  await r.state('sam'); r.pass(25000);
  const s = await r.state('sam');
  assert.deepEqual([s.fresh, s.quiet], [true, false]);
});
