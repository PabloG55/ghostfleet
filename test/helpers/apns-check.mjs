#!/usr/bin/env node
// test/helpers/apns-check.mjs — lib/apns.mjs against a stand-in for Apple (apns-stand-in.mjs).
//
//     node test/helpers/apns-check.mjs [root]     one "name <US> want <US> got" row each
//
// The request itself, the token, what each answer means, and what is and is not sent a second time:
// each of Apple's answers and each way a connection fails, by what the stand-in was handed. The clock
// is this file's, so an hour passes at once. The daemon's half (the subscribe route, when a push goes,
// the terminal) is apns-live-check.mjs.
import './isolated.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startApns, makeKey, checkJwt } from './apns-stand-in.mjs';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const US = '\x1f';
const is = (name, want, got) => console.log(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-apns-')));
const A = await import(pathToFileURL(path.join(ROOT, 'lib', 'apns.mjs')).href);

const apple = await startApns({ dir: path.join(T, 'tls') });
process.env.GHOSTFLEET_APNS_ADDR = apple.url;
const file = path.join(T, 'AuthKey_ABC123DEFG.p8'), key = makeKey(file);
const conf = { key: file, key_id: 'ABC123DEFG', team_id: 'DEF123GHIJ', bundle_id: 'com.example.app', environment: 'production' };
const setup = A.apnsSetup(conf);
const D1 = 'a1'.repeat(32), D2 = 'b2'.repeat(32);
let clock = 1_800_000_000;
const made = [];
// A sender of its own per question, so no row inherits another's connection, token or rest.
const sender = (over = {}) => { const s = A.createApns({ now: () => clock, connectOptions: { ca: fs.readFileSync(apple.ca) }, ...over, times: { answer: 4000, connect: 4000, ...over.times } }); made.push(s); return s; };
const msg = { body: A.apnsBody({ title: 'A session needs you', body: 'Open the app to see it' }, 'an-id'), ttl: 900 };
const ask = async (s, answers, device = D1, conf2 = setup, opts) => {
  const list = [...answers]; apple.pushes.length = 0;
  apple.answer = () => (list.length > 1 ? list.shift() : list[0]);
  return s.send(conf2, device, msg, opts);
};
const ok = { status: 200 }, no = (status, reason) => ({ status, reason });
const short = (r) => [r.outcome, r.status, r.reason];
// The i-th push the stand-in was handed; one that never came reads as empty, so its row goes red.
const got = (i = 0) => apple.pushes[i] || { headers: {}, body: '{}' };
const jwt = (i = 0, k = key) => checkJwt(got(i).headers.authorization, k.pub);

// ── the request ─────────────────────────────────────────────────────────────
{
  const s = sender(), r = await ask(s, [ok]), p = got(), h = p.headers;
  is('a push Apple takes is "sent"', ['sent', 200, ''], short(r));
  is('it is a POST to /3/device/<token>', ['POST', `/3/device/${D1}`], [p.method, p.path]);
  is('...for the bundle id, as an alert, at once', ['com.example.app', 'alert', '10'], [h['apns-topic'], h['apns-push-type'], h['apns-priority']]);
  is('...good for as long as a Web Push is', String(clock + 900), h['apns-expiration']);
  is('...with an id of its own, which is the one reported', [true, true], [/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(h['apns-id']), h['apns-id'] === r.id]);
  is('...that takes the place of the alert before it', ['attention', true], [h['apns-collapse-id'], Buffer.byteLength(h['apns-collapse-id'] || '') <= 64]);
  is('...and nothing else in the headers', ['apns-collapse-id', 'apns-expiration', 'apns-id', 'apns-priority', 'apns-push-type', 'apns-topic', 'authorization', 'content-type'], Object.keys(h).sort());
  is('the device and the token are kept out of the header tables', [':path', 'authorization'], p.hidden);
  is('the body is the alert, and the id beside it', { aps: { alert: { title: 'A session needs you', body: 'Open the app to see it' }, sound: 'default' }, id: 'an-id' }, JSON.parse(p.body));

  // ── the token ─────────────────────────────────────────────────────────────
  const j = checkJwt(h.authorization, key.pub);
  is('the token verifies against the public key', 'verified', j.sig);
  is('...says ES256 and the key id, the team and the time, and no more', [{ alg: 'ES256', kid: 'ABC123DEFG' }, { iss: 'DEF123GHIJ', iat: clock }], [j.head, j.claims]);
  is('control: another key does not verify it', 'BAD', checkJwt(h.authorization, makeKey(path.join(T, 'other.p8')).pub).sig);
  const first = h.authorization;
  await ask(s, [ok], D2); const second = got();
  clock += 44 * 60; await ask(s, [ok]); const later = got();
  is('the next push, to another device, has the same token', true, second.headers.authorization === first);
  is('...and so has one 44 minutes on', true, later.headers.authorization === first);
  is('...on the same connection', [1, 1, 1], [p.session, second.session, later.session]);
  is('...with an id of its own each', 3, new Set([h, second.headers, later.headers].map(x => x['apns-id'])).size);
  clock += 2 * 60; await ask(s, [ok]); const renewed = got().headers.authorization;
  is('46 minutes on it is a new one, before Apple calls it old', [true, clock], [renewed !== first, jwt().claims?.iat]);
  clock -= 3 * 3600; await ask(s, [ok]);
  is('a clock that went back does not leave a token from the future', clock, jwt().claims?.iat);
}

// ── what Apple answers ──────────────────────────────────────────────────────
for (const [status, reason] of [[400, 'BadDeviceToken'], [410, 'Unregistered'], [410, 'ExpiredToken']]) {
  const r = await ask(sender(), [no(status, reason)]);
  is(`${status} ${reason}: the device is gone, and it was asked once`, ['no', status, reason, true, 1], [...short(r), r.dead === true, apple.pushes.length]);
}
{
  const r = await ask(sender(), [no(400, 'PayloadEmpty')]);
  is('control: another 400 is not the device\'s fault', ['no', 400, 'PayloadEmpty', false], [...short(r), r.dead === true]);
}
{
  const s = sender(), r = await ask(s, [no(403, 'ExpiredProviderToken'), ok]), [a, b] = [got(0), got(1)];
  is('403 ExpiredProviderToken: a new token, and the push once more', ['sent', 200, '', 2], [...short(r), apple.pushes.length]);
  is('...with another token, which verifies', [true, 'verified'], [a.headers.authorization !== b.headers.authorization, jwt(1).sig]);
  is('...and the same id, so it is one notification', true, a.headers['apns-id'] === b.headers['apns-id']);
  clock += 60;
  const again = await ask(s, [no(403, 'ExpiredProviderToken')]);
  is('expired again a minute later: not renewed again, Apple allows one in 20 minutes', ['no', 1, true], [again.outcome, apple.pushes.length, /clock is wrong/.test(again.refused || '')]);
  clock += 21 * 60;
  const third = await ask(s, [no(403, 'ExpiredProviderToken')]);
  is('...and after 20 minutes it is, once: a second refusal ends it', ['no', 2], [third.outcome, apple.pushes.length]);
}
{
  const s = sender({ state: path.join(T, 'state.json') });
  const r1 = await ask(s, [no(403, 'InvalidProviderToken')]);
  is('a refused key: said, in words', ['no', true, true, 1], [r1.outcome, r1.say, /does not accept the key/.test(r1.refused || ''), apple.pushes.length]);
  const r2 = await ask(s, [no(403, 'InvalidProviderToken')], D2);
  is('...the next push does not ask Apple, whichever device it is for', [true, 0], [r2.resting === true, apple.pushes.length]);
  clock += 15 * 60 + 1;
  const r3 = await ask(s, [no(403, 'InvalidProviderToken')]);
  is('...after 15 minutes it asks again, and does not say it again', [false, 1], [r3.say, apple.pushes.length]);
  const r4 = await ask(sender({ state: path.join(T, 'state.json') }), [no(403, 'InvalidProviderToken')], D1, setup, { force: true });
  is('...nor after a restart', false, r4.say);
  is('what Apple last said is kept for the terminal', [403, 'InvalidProviderToken', 'no', clock], (l => [l.status, l.reason, l.outcome, l.at])(A.lastAnswer(path.join(T, 'state.json')) || {}));
  const kept = fs.existsSync(path.join(T, 'state.json')) ? fs.readFileSync(path.join(T, 'state.json'), 'utf8') : 'no file: BEGIN';
  is('...with no key and no device in it, for this account only', [[], '600'], [[...key.secrets, D1, D2, 'BEGIN'].filter(x => kept.includes(x)), ((fs.statSync(path.join(T, 'state.json'), { throwIfNoEntry: false })?.mode ?? 0) & 0o777).toString(8)]);
  const f2 = path.join(T, 'AuthKey_NEW456NEW4.p8'), k2 = makeKey(f2), fixed = A.apnsSetup({ ...conf, key: f2, key_id: 'NEW456NEW4' });
  const r5 = await ask(s, [ok], D1, fixed);
  is('another key is asked about at once, on a connection of its own', ['sent', 'verified', true], [r5.outcome, jwt(0, k2).sig, r5.say === undefined]);
  const r6 = await ask(s, [no(403, 'InvalidProviderToken')], D1, setup);
  is('...and once Apple took a push, a refusal is news again', true, r6.say);
}
for (const [status, reason] of [[403, 'BadEnvironmentKeyIdInToken'], [400, 'TopicDisallowed'], [403, 'SomethingNew']]) {
  const r = await ask(sender(), [no(status, reason)]);
  is(`${status} ${reason} is the settings' fault, not the device's`, ['no', true, false], [r.outcome, !!r.refused && r.say, r.dead === true]);
}
{
  const s = sender(), r = await ask(s, [no(400, 'DeviceTokenNotForTopic')]);
  is('a device of another app: said, and not removed', [true, false], [r.say, r.dead === true]);
  is('...and the other devices go on', ['sent', true], [(await ask(s, [ok], D2)).outcome, (await ask(s, [ok], D1)).resting === true]);
}
for (const [status, reason] of [[429, 'TooManyRequests'], [500, 'InternalServerError'], [503, 'ServiceUnavailable']]) {
  const s = sender(), r = await ask(s, [no(status, reason)]);
  is(`${status}: not sent again, and Apple is left alone for a minute`, ['no', 60, 1], [r.outcome, r.wait, apple.pushes.length]);
  clock += 59; const early = await ask(s, [ok]);
  is('...inside it nothing is asked', [true, 0], [early.resting === true, apple.pushes.length]);
  clock += 2;
  const waits = []; for (let i = 0; i < 6; i++) { waits.push((await ask(s, [no(status, reason)])).wait); clock += 901; }
  is('...each time in a row it is longer, up to 15 minutes', [120, 240, 480, 900, 900, 900], waits);
  await ask(s, [ok]);
  is('...and a push that is taken starts over', 60, (await ask(s, [no(status, reason)])).wait);
}

// ── a connection that fails ─────────────────────────────────────────────────
{
  const s = sender(); apple.refuseNext = 1;
  const r = await ask(s, [ok]);
  is('cut before the request was sent: sent on a new connection, once', ['sent', 1], [r.outcome, apple.pushes.length]);
  apple.refuseNext = 9;
  const off = await ask(sender(), [ok]);
  is('...and no connection at all is "no", after two tries', ['no', 0, 7], [off.outcome, off.status, apple.refuseNext]);
  apple.refuseNext = 0;
}
{
  const r = await ask(sender(), ['drop', ok]);
  is('cut after the request was sent: it may have arrived, so it is not sent again', ['maybe', 1], [r.outcome, apple.pushes.length]);
  const s = sender({ times: { answer: 400 } }), t0 = Date.now(), q = await ask(s, ['silent', ok]);
  is('no answer at all: the same, and the wait ends', ['maybe', 1, true], [q.outcome, apple.pushes.length, Date.now() - t0 < 3000]);
  const was = got().session;
  is('...and the next push goes, on a new connection', ['sent', 1, true], [(await ask(s, [ok])).outcome, apple.pushes.length, got().session !== was]);
}
{
  const r = await ask(sender(), ['refuse', ok]), [a, b] = [got(0), got(1)];
  is('a stream Apple refused was not looked at: once more, with the same id', ['sent', 2, true], [r.outcome, apple.pushes.length, a.headers['apns-id'] === b.headers['apns-id']]);
  const s = sender(); await ask(s, [ok]);
  is('a connection Apple ended before this push: once more, on a new one', ['sent', 2, true], [(await ask(s, ['goaway', ok])).outcome, apple.pushes.length, got(0).session !== got(1).session]);
}
{
  const s = sender({ times: { idle: -1, ping: 300, answer: 1500 } }); await ask(s, [ok]);
  const one = got().session;
  is('an idle connection that answers a ping is kept', [ 'sent', one], [(await ask(s, [ok])).outcome, apple.pushes[0]?.session]);
  apple.freeze();
  is('...and one that went dead while the machine slept is not trusted with a push', ['sent', 1, true], [(await ask(s, [ok])).outcome, apple.pushes.length, apple.pushes[0]?.session !== one]);
}

// ── where it goes ───────────────────────────────────────────────────────────
is('Apple\'s two hosts, by environment', ['https://api.push.apple.com', 'https://api.sandbox.push.apple.com'], ['production', 'sandbox'].map(e => A.apnsAddress(e, {}).url));
is('in a test run with no stand-in there is no address at all', [undefined, true], (a => [a.url, /test run/.test(a.problem)])(A.apnsAddress('production', { GF_TEST_RUN: '/x' })));
is('the stand-in is only ever this machine, over TLS', [true, true, true, false], ['https://push.example.com', 'http://127.0.0.1:1', 'https://127.0.0.1.example.com', 'https://127.0.0.1:1'].map(u => !!A.apnsAddress('production', { GHOSTFLEET_APNS_ADDR: u }).problem));

// ── the settings ────────────────────────────────────────────────────────────
const problem = (over) => A.apnsSetup({ ...conf, ...over }).problem;
is('nobody set it up: nothing to say', [false, false], (s => [s.configured, s.ok])(A.apnsSetup(null)));
is('what is missing is named, all of it', 'missing: the key file (--key), the key id (--key-id), the team id (--team-id), the app\'s bundle id (--bundle-id)', A.apnsSetup({}).problem);
is('...and one of them alone', 'missing: the team id (--team-id)', problem({ team_id: '' }));
is('production, unless it says sandbox', 'production', A.apnsSetup({ ...conf, environment: undefined }).environment);
is('an environment that is neither is refused', "the environment is 'production' or 'sandbox'", problem({ environment: 'constructor' }));
is('ids that cannot be ones are refused', [true, true, true], [problem({ key_id: 'abc' }), problem({ team_id: 'DEF123GHIJK' }), problem({ bundle_id: 'com.example.app\r\nx: y' })].map(Boolean));
for (const mode of [0o644, 0o640, 0o604]) {
  fs.chmodSync(file, mode);
  is(`a key file others can open (${mode.toString(8)}) is refused, with the command that fixes it`, [false, true], (s => [s.ok, s.problem.endsWith(`chmod 600 '${file}'`)])(A.apnsSetup(conf)));
}
fs.chmodSync(file, 0o600);
is('...and is fine once it was typed', true, A.apnsSetup(conf).ok);
fs.writeFileSync(path.join(T, 'x.p8'), 'not a key\n', { mode: 0o600 }); makeKey(path.join(T, 'p384.p8'), { curve: 'secp384r1' });
is('no file, a folder, something else, another kind of key: each said', ['there is no key file', 'is not a file', 'does not hold a key', 'of another kind'],
   ['none.p8', '', 'x.p8', 'p384.p8'].map((n, i) => { const p = problem({ key: path.join(T, n) }); const w = ['there is no key file', 'is not a file', 'does not hold a key', 'of another kind'][i]; return p.includes(w) ? w : p; }));
is('a setup that is printed or logged shows no key', [], key.secrets.filter(x => (JSON.stringify(setup) + util.inspect(setup, { showHidden: true, depth: 9 })).includes(x)));

// ── a device token ──────────────────────────────────────────────────────────
is('a device token is hex of a sane length', [true, true, true, true, true, true, true, true], ['', 'zz'.repeat(32), 'a'.repeat(63), 'ab'.repeat(8), 'ab'.repeat(201), `${'ab'.repeat(31)}/.`, 7, null].map(t => !!A.tokenProblem(t)));
is('...of any size Apple picks, in either case', [null, null, null], [D1, 'AB'.repeat(32), 'ab'.repeat(100)].map(A.tokenProblem));

// ── the words ───────────────────────────────────────────────────────────────
const names = [{ project: 'acme-api', session: 'api-2' }, { project: 'billing-svc', session: 'master' }];
const P = [];
for (const kind of ['needs-you', 'answer', 'mixed', 'waiting', 'permission', 'since', 'other']) for (const n of [1, 2, 3])
  for (const sessions of [undefined, names.slice(0, 1), names]) P.push({ v: 1, kind, n, ...(sessions ? { sessions: sessions.map(s => ({ ...s, kind, tool: 'command' })) } : {}) });
P.push({ v: 1, kind: 'needs-you', n: 1, sessions: [{ ...names[0], server: 'toolbox' }] }, { v: 1, kind: 'needs-you', n: 2, sessions: names.map(s => ({ ...s, server: 'toolbox' })) }, {}, { n: 0, kind: 'answer' });
for (const outcome of ['merged', 'closed', 'green', 'red', 'x']) for (const when of ['merged', 'closed', 'green']) P.push({ v: 1, kind: 'watch', n: 1, watch: { pr: 4821, when, outcome, project: 'acme-web' } });
for (const event of ['switched', 'exhausted', 'needs-login', 'blocked', 'resumed', 'org-stopped']) for (const workers of ['paused', 'running', 'mixed'])
  P.push({ v: 1, kind: 'account', n: 1, account: { event, workers, cause: 'limit', limit: '5h', pct: 93, until: 1_800_004_821, profile: 'scratch', from: 'toolbox', to: 'billing-svc', account: 'acme-web', stopped: 4, needs_login: ['toolbox'] } }, { v: 1, kind: 'account', n: 1, account: { event, workers } });
for (const items of [undefined, [{ project: 'acme-api', name: 'api-2', bytes: 48210000000 }, { project: 'acme-web', name: 'docs', docker: true }]])
  P.push({ v: 1, kind: 'mixed', n: 2, disk: { free: 4821000000, total: 5, host: 'toolbox', ...(items ? { items } : {}) } }, { v: 1, kind: 'disk', n: 1, disk: { free: 4821000000, total: 1, ...(items ? { items } : {}) } });
const sw = fs.readFileSync(path.join(ROOT, 'web', 'src', 'sw.js'), 'utf8');
const from = sw.indexOf('function pushText(d) {'), to = sw.indexOf("self.addEventListener('push'");
is('web/src/sw.js has its sentences where this lifts them from', true, from > 0 && to > from);
const web = new Function(`${sw.slice(from, to)}; return pushText;`)();
is(`with the details on, an alert says what the web app's says (${P.length} payloads)`, [], P.filter(p => JSON.stringify(web(p)) !== JSON.stringify(A.alertFor(p, true))));
// What Apple can read by default: no name that went in, and no number but how many.
const said = P.map(p => { const a = A.alertFor(p); return { p, text: `${a.title} ${a.body}` }; });
is('by default an alert carries no name, whatever is in the payload', [], said.filter(({ text }) => /acme|api|billing|toolbox|scratch|docs|master|#/i.test(text)).map(x => x.text));
is('...and no number but how many', [], said.filter(({ p, text }) => (text.match(/\d+/g) || []).some(d => Number(d) !== p.n)).map(x => x.text));
is('...only one of these', ['A disk is filling up', 'A project is waiting on you', 'A pull request you were waiting for has news', 'A session asks to use a tool', 'A session has an answer', 'A session needs you', 'A session wants you',
  'One thing waits on you', 'Something needs you', 'There is news about a Claude account'], [...new Set(said.filter(x => (x.p.n || 1) === 1 || x.p.disk).map(x => A.alertFor(x.p).title))].sort());
is('the longest names there are still fit Apple\'s limit', true, Buffer.byteLength(A.apnsBody({ title: 'é'.repeat(4000), body: 'é'.repeat(4000) }, crypto.randomBytes(16).toString('base64url'))) <= A.MAX_PAYLOAD);

for (const s of made) s.close();
apple.close();
fs.rmSync(T, { recursive: true, force: true });
