// test/relay/join.test.mjs — one code to join a relay, and the gate on joining from the app
// (docs/relay.md §3, "The join code"; §6.2, "Who may see the QR").
//
// The join code is a pure function pair (lib/relay/join-code.mjs), so its rows run in-process. The
// gate is fleet-serve's: a real daemon in its own HOME, NOT joined, the suite's dumb router
// standing where the relay would (test/helpers/relay-router.mjs takes any invite), and a passkey
// made at localhost as the desktop client's would be. Each refusal is asserted beside a 200 from
// the same daemon on the same route: a route that refused everything would pass every "refused"
// row, and the accepted ones are what make that visible.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startRouter } from '../helpers/relay-router.mjs';
import { Authenticator, request } from '../helpers/serve-client.mjs';
import { stopChild, stillRunning } from '../helpers/serve-up.mjs';
import * as PEERS from '../../lib/peers.mjs';
import { joinCode, parseJoinCode, JOIN_V, DEFAULT_CLIENT_ORIGIN, DEFAULT_RELAY, RELAY_BY_ITSELF, ownRelay } from '../../lib/relay/join-code.mjs';
import { endpoint, normalizeRelayUrl } from '../../lib/relay/protocol.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVE = path.join(ROOT, 'bin/fleet-serve.mjs');
const CLIENT = 'https://relay-client.example';
const INVITE = 'aW52aXRlLWZvci10aGUtdGVzdC0wMDAx';
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');

// ── the code itself ─────────────────────────────────────────────────────────
test('a join code carries the relay, the invite and the page, and reads back as them', () => {
  const code = joinCode({ url: 'https://relay.example/relay/', invite: INVITE, client: CLIENT });
  assert.match(code, /^[A-Za-z0-9_-]+$/, 'one opaque string: nothing a terminal or a paste would split');
  assert.deepEqual(parseJoinCode(code), { url: 'https://relay.example/relay', invite: INVITE, client: CLIENT });
  // As it arrives from a terminal that wrapped it, or a paste that added a line break.
  const wrapped = `  ${code.slice(0, 40)}\n${code.slice(40, 90)} \r\n${code.slice(90)}\n`;
  assert.deepEqual(parseJoinCode(wrapped), parseJoinCode(code));
  assert.equal(JSON.parse(Buffer.from(code, 'base64url').toString()).v, JOIN_V, 'the version is in it');
});

// The address is signed as it is written, so one that a join code hands on in another form is a machine the
// relay does not know.
test('the relay for whoever runs none is written the way a join code and a sign-in write it', () => {
  assert.equal(normalizeRelayUrl(DEFAULT_RELAY), DEFAULT_RELAY);
  assert.equal(parseJoinCode(joinCode({ url: DEFAULT_RELAY, invite: INVITE, client: DEFAULT_CLIENT_ORIGIN })).url, DEFAULT_RELAY);
  assert.equal(endpoint(DEFAULT_RELAY, 'machine'), 'wss://relay.ghostfleet.pablogarces.dev/relay/v1/machine');
});

// Off until a phone's app reads that QR (join-code.mjs). Turning it on is that one line and this one, on purpose:
// every test that starts a computer would then ask the real relay for a place, so they need `relay_self: false` first.
test('no computer joins a relay by itself yet, and one installation can say otherwise for itself', () => {
  assert.equal(RELAY_BY_ITSELF, false);
  assert.equal(ownRelay({}), null); assert.equal(ownRelay(undefined), null);
  assert.equal(ownRelay({ relay_self: true }), DEFAULT_RELAY);
  assert.equal(ownRelay({ relay_self: false }), null);
  assert.equal(ownRelay({ relay_self: 'https://relay.example/relay/' }), 'https://relay.example/relay');
  for (const bad of ['relay.example', 'ftp://relay.example', '', 1, {}]) assert.equal(ownRelay({ relay_self: bad }), null, `${JSON.stringify(bad)} is no relay, and never ours instead`);
});

test('a person\'s space never joins by itself, whatever its settings say', () => {
  for (const v of [true, 'https://relay.example/relay']) {
    assert.ok(ownRelay({ relay_self: v }, { space: () => false }));
    assert.equal(ownRelay({ relay_self: v }, { space: () => true }), null);
  }
});

test('a malformed or wrong-version join code is refused, and the reason says which', () => {
  const good = { v: JOIN_V, r: 'https://relay.example/relay', i: INVITE, c: CLIENT };
  const why = (s) => parseJoinCode(s).why;
  assert.equal(why(''), 'empty');
  assert.equal(why('   \n'), 'empty');
  assert.equal(why('this is not a code'), 'bad', 'words');
  assert.equal(why('https://relay.example/relay'), 'bad', 'the relay URL alone');
  assert.equal(why(INVITE), 'bad', 'the invite alone: it decodes, but not to a code');
  assert.equal(why(b64(good).slice(0, 60)), 'bad', 'cut short');
  assert.equal(why(b64('[1,2]')), 'bad', 'JSON, but not ours');
  assert.equal(why(b64({ ...good, i: '' })), 'bad', 'no invite');
  assert.equal(why(b64({ ...good, r: 'ftp://relay.example' })), 'bad', 'not a relay URL');
  assert.equal(why(b64({ ...good, c: 'http://relay-client.example' })), 'bad', 'a page that is not https');
  assert.equal(why(b64({ ...good, c: `${CLIENT}/path` })), 'bad', 'a page with a path');
  assert.equal(why('x'.repeat(5000)), 'bad', 'a whole page pasted');
  const v2 = parseJoinCode(b64({ ...good, v: 2, extra: 'a field this version never heard of' }));
  assert.equal(v2.why, 'version', 'a newer code is "update", not "that is not a code"');
  assert.match(v2.error, /version 2.*version 1.*update ghostfleet/);
  assert.equal(why(b64({ ...good, v: 0 })), 'version');
  assert.equal(why(b64({ ...good, v: '1' })), 'bad', 'a version that is not a number');
  for (const s of ['', 'nope', b64({ ...good, v: 2 })]) assert.ok(parseJoinCode(s).error.length > 10, 'each refusal says why');
});

// ── the daemon: joining from the app, and who may ──────────────────────────
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-join-'));
const env = (() => {
  const e = { ...process.env, HOME: path.join(D, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(D, 'serve.json'),
    GHOSTFLEET_SERVE_AUDIT: path.join(D, 'audit.jsonl'), CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_RELAY_POLL_MS: '150',
    SHELL: '/bin/sh', GHOSTFLEET_SERVE_RETRY_MS: '100', PATH: `${path.join(D, 'bin')}${path.delimiter}${process.env.PATH}` };
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'TMUX', 'TMUX_PANE']) delete e[k];
  return e;
})();
fs.mkdirSync(env.HOME, { recursive: true });
// The daemon asks `tailscale serve status` when it starts and when a phone's address is asked for.
// A stand-in with no answer keeps it off whatever tailscale this computer has: that one belongs to
// the person running the test, and what it says is not the test's to depend on either.
fs.mkdirSync(path.join(D, 'bin'), { recursive: true });
fs.writeFileSync(path.join(D, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const RELAY = path.join(D, 'relay');
const cli = (...args) => new Promise((res) => execFile(process.execPath, [SERVE, ...args], { env, encoding: 'utf8', timeout: 20000 },
  (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const until = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 50)); }
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const relayJson = () => readJson(path.join(RELAY, 'relay.json'));
const audit = (verb) => { try { return fs.readFileSync(env.GHOSTFLEET_SERVE_AUDIT, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.verb === verb); } catch { return []; } };

let router, PORT, LBASE, LHOST, LORIGIN, daemon = null, mac, code;
const browser = () => ({ host: LHOST, origin: LORIGIN, 'user-agent': 'Mozilla/5.0', accept: '*/*', 'sec-fetch-site': 'same-origin' });
const off = () => ({ ...browser(), 'x-not-a-browser': '1' });           // the same request, without local trust
const tok = () => ({ ...off(), authorization: `Bearer ${mac.token}` });
const assertion = async (purpose, tamper) => JSON.stringify(await mac.signChallenge({ purpose, tamper }));
// THIS COMPUTER'S OWN APP, once a passkey is set up here (the desk's, enrolled below): local trust
// alone opens no window then (fleet-serve windowGate), so the app brings one of this computer's
// passkeys, touched for the route's own purpose, as a device does. A fresh one each call: one use.
const app = async (purpose = 'relay-join') => ({ ...browser(), 'x-fleet-assertion': await assertion(purpose) });
const post = (route, headers, body = {}) => request(LBASE, 'POST', route, { headers, body });
// Off the relay again, as the terminal does it, so the next row joins a machine that has not.
const leave = async () => { assert.equal((await cli('relay', 'leave', '--force')).code, 0); assert.equal(relayJson(), null); };
// The pages this machine lists (relay_client_origins), changed under the running daemon, which reads
// its config again when the file changes.
const listPages = (list) => {
  const c = readJson(env.GHOSTFLEET_SERVE_CONFIG);
  c.relay_client_origins = list;
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c, null, 2));
};

test.before(async () => {
  router = await startRouter();
  PORT = await freePort();
  LBASE = `http://127.0.0.1:${PORT}`; LHOST = `localhost:${PORT}`; LORIGIN = `http://localhost:${PORT}`;
  assert.equal((await cli('init', '--bind', '127.0.0.1', '--port', String(PORT))).code, 0);
  const c = readJson(env.GHOSTFLEET_SERVE_CONFIG);
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  // The page the test's codes name is not the official one, so this machine lists it, as an owner
  // who serves their own does (docs/relay.md §9). Without it every join from the app below is refused.
  c.relay_client_origins = [CLIENT];
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c, null, 2));
  daemon = spawn(process.execPath, [SERVE], { env, stdio: ['ignore', fs.openSync(path.join(D, 'serve.log'), 'w'), fs.openSync(path.join(D, 'serve.err'), 'w')] });
  // Ends as soon as the daemon has exited, with what it said (serve-up.mjs says why).
  await until('the daemon to answer', async () => {
    stillRunning(daemon, [path.join(D, 'serve.log'), path.join(D, 'serve.err')]);
    return (await request(LBASE, 'GET', '/healthz').catch(() => ({ status: 0 }))).status === 200;
  }, 15000);
  mac = new Authenticator({ rpId: 'localhost', origin: LORIGIN, host: LHOST });
  const enrol = ((await cli('enroll', 'desk')).out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
  assert.equal((await mac.enroll(LBASE, enrol)).status, 200);
  mac._base = LBASE;
  code = joinCode({ url: router.url, invite: INVITE, client: CLIENT });
});
test.after(async () => {
  if (daemon) await stopChild(daemon);      // at once for a daemon that has already exited
  await router?.close();
  fs.rmSync(D, { recursive: true, force: true });
});

test('the sheet\'s first read says whether this machine is on a relay, before anything is asked of the person', async () => {
  const r = await request(LBASE, 'GET', '/api/relay/pair', { headers: browser() });
  assert.equal(r.status, 200);
  assert.equal(r.json.joined, false);
  assert.equal(r.json.window, null);
  assert.equal(typeof r.json.tailnet, 'boolean', 'and whether the tailnet route can be offered beside it');
  assert.equal((await request(LBASE, 'GET', '/api/relay/pair', { headers: tok() })).json.joined, false, 'a device with a session may read it too');
});

test('the join gate: local trust while no passkey is set up, or a fresh passkey with UV made for joining — nothing less', async () => {
  const join = (headers) => post('/api/relay/join', headers, { code });
  const r1 = await join(tok());
  assert.equal(r1.status, 428, 'a session token alone');
  assert.equal(r1.json.needs, 'passkey');
  const r2 = await join({ ...tok(), 'x-fleet-assertion': await assertion('relay-join', { flags: 0x01 }) });
  assert.equal(r2.status, 428, 'an assertion without user verification');
  assert.match(r2.json.text, /user verification/);
  const r3 = await join({ ...tok(), 'x-fleet-assertion': await assertion('relay-pair') });
  assert.equal(r3.status, 400, 'an assertion made to show the QR does not join: a 400 that asks again');
  assert.equal(r3.json.why, 'purpose');
  assert.match(r3.json.text, /something else/);
  // A paired machine, signing for the person it carries, with a good assertion beside it.
  const peer = { id: 'p-relay-join-0001', key: 'billing-svc', label: 'billing-svc', url: 'http://127.0.0.1:1', out: 'o'.repeat(43), in: 'i'.repeat(43), created: 0 };
  PEERS.savePeers(PEERS.peersFile(env.GHOSTFLEET_SERVE_CONFIG), { self: 'box', open: null, peers: [{ ...peer, out: peer.in, in: peer.out }] });
  const body = Buffer.from(JSON.stringify({ code }));
  const signed = PEERS.signedHeaders(peer, { method: 'POST', pathq: '/api/relay/join', body, onBehalf: 'desk' });
  const r4 = await request(LBASE, 'POST', '/api/relay/join', { headers: { host: LHOST, ...signed, 'x-fleet-assertion': await assertion('relay-join') }, body: { code } });
  assert.equal(r4.status, 403, 'a paired machine');
  fs.rmSync(PEERS.peersFile(env.GHOSTFLEET_SERVE_CONFIG), { force: true });
  assert.equal(relayJson(), null, 'none of them joined');
  assert.equal(router.joined, undefined, 'none of them reached the relay');

  const ok = await join({ ...tok(), 'x-fleet-assertion': await assertion('relay-join') });
  assert.equal(ok.status, 200, `an enrolled device that has just passed its passkey with UV: ${JSON.stringify(ok.json)}`);
  assert.equal(ok.json.name, 'laptop', 'the name the relay gave it');
  assert.equal(relayJson().url, router.url);
  assert.equal(relayJson().client_origin, CLIENT, 'the page the code named');
  assert.equal(router.joined.invite, INVITE, 'the invite the code carried is the one spent');
  await leave();

  // A passkey is set up here (the desk's), so this computer's own app on local trust alone is
  // refused, naming the terminal's way; with one of this computer's passkeys touched for it, it joins.
  const bare = await join(browser());
  assert.equal(bare.status, 428, 'local trust alone, with a passkey set up here');
  assert.equal(bare.json.why, 'enrolled');
  assert.equal(bare.json.cmd, 'fleet-serve relay join <join-code>');
  assert.equal(relayJson(), null, 'and it joined nothing');
  const local = await join(await app());
  assert.equal(local.status, 200, `this computer's own app, its passkey touched for it: ${JSON.stringify(local.json)}`);
  // Each refusal and each join is audited, with how it was confirmed.
  const rows = audit('relay_join');
  assert.ok(rows.filter((x) => x.result === 'refused').length >= 4, JSON.stringify(rows));
  assert.ok(rows.some((x) => x.result === 'ran' && x.confirmed === 'passkey:relay-join' && x.client === mac.clientId));
  assert.ok(rows.some((x) => x.result === 'ran' && x.confirmed === 'passkey:relay-join' && x.client === '@localhost'));
  assert.ok(!rows.some((x) => x.result === 'ran' && x.confirmed === 'local'), 'no join ran on local trust alone');
});

test('joining twice is refused, from the app and from the terminal, and the first join stands', async () => {
  const first = relayJson();
  assert.ok(first, 'joined by the row before');
  const r = await post('/api/relay/join', await app(), { code: joinCode({ url: router.url, invite: 'c2Vjb25kLWludml0ZS1mb3ItdGhlLXRlc3Q', client: CLIENT }) });
  assert.equal(r.status, 409);
  assert.equal(r.json.why, 'joined');
  const t = await cli('relay', 'join', code);
  assert.notEqual(t.code, 0);
  assert.match(t.err, /already joined/);
  assert.deepEqual(relayJson(), first, 'relay.json is untouched');
  assert.ok(audit('relay_join').some((x) => x.result === 'refused' && /already on/.test(x.output)), 'the refusal is audited');
  await leave();
});

test('a bad code is refused before anything reaches the relay, with a reason the app can word', async () => {
  router.joined = undefined;
  for (const [c, why] of [['', 'empty'], ['not a code', 'bad'], [b64({ v: 9, r: router.url, i: INVITE, c: CLIENT }), 'version']]) {
    const r = await post('/api/relay/join', await app(), { code: c });
    assert.equal(r.status, 400, `${why}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.why, why);
  }
  assert.equal(router.joined, undefined);
  assert.equal(relayJson(), null);
  // A relay that does not answer: this computer's network, and said so.
  const dead = await freePort();
  const r = await post('/api/relay/join', await app(), { code: joinCode({ url: `http://127.0.0.1:${dead}/relay`, invite: INVITE, client: CLIENT }) });
  assert.equal(r.status, 502);
  assert.equal(r.json.why, 'offline');
  assert.equal(relayJson(), null);
  assert.ok(audit('relay_join').some((x) => x.result === 'failed'), 'a join that failed is audited as one');
});

// The page in a code is what every phone paired from this machine's relay QR opens, with its key.
// So a code pasted into the app is taken for the official page or one this machine lists, and any
// other is refused before the relay hears of it: no sign-in there, nothing in relay.json. Each
// refusal sits beside a 200 for the same route and the same invite, one change away.
test('a code pasted into the app must name the official page or one this machine lists; the terminal takes any, and says which', async () => {
  assert.equal(relayJson(), null);
  router.joined = undefined;
  const THEIRS = 'https://pages.example';
  const theirs = joinCode({ url: router.url, invite: INVITE, client: THEIRS });
  const before = audit('relay_join').length;
  for (const h of [await app(), { ...tok(), 'x-fleet-assertion': await assertion('relay-join') }]) {
    const r = await post('/api/relay/join', h, { code: theirs });
    assert.equal(r.status, 400, JSON.stringify(r.json));
    assert.equal(r.json.why, 'elsewhere', 'the words for a code that is not for this computer');
  }
  assert.equal(relayJson(), null, 'nothing written to relay.json');
  assert.equal(router.joined, undefined, 'no sign-in reached the relay');
  const rows = audit('relay_join').slice(before);
  assert.deepEqual(rows.map((x) => `${x.result} ${x.subject} ${x.confirmed}`),
    [`refused ${THEIRS} passkey:relay-join`, `refused ${THEIRS} passkey:relay-join`], 'each refusal audited, naming the page');
  assert.ok(rows.every((x) => x.output.includes(THEIRS)), JSON.stringify(rows));

  // The official page, with nothing listed for it.
  const official = await post('/api/relay/join', await app(), { code: joinCode({ url: router.url, invite: INVITE, client: DEFAULT_CLIENT_ORIGIN }) });
  assert.equal(official.status, 200, JSON.stringify(official.json));
  assert.equal(relayJson().client_origin, DEFAULT_CLIENT_ORIGIN);
  await leave();

  // A listed page, and only while it is listed: the list is what lets it in.
  const listed = joinCode({ url: router.url, invite: INVITE, client: CLIENT });
  listPages([]);
  router.joined = undefined;
  const unlisted = await post('/api/relay/join', await app(), { code: listed });
  assert.equal(unlisted.status, 400, JSON.stringify(unlisted.json));
  assert.equal(unlisted.json.why, 'elsewhere');
  assert.equal(router.joined, undefined);
  listPages([`${CLIENT}/`]);                  // as pasted from an address bar: read in the browser's form
  const ok = await post('/api/relay/join', await app(), { code: listed });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(relayJson().client_origin, CLIENT);
  assert.match(audit('relay_join').pop().output, new RegExp(`phones will open ${CLIENT.replace(/\./g, '\\.')}$`));
  await leave();
  listPages([CLIENT]);

  // The terminal takes any page: the one typing it is the one self-hosting. It says which.
  const t = await cli('relay', 'join', theirs);
  assert.equal(t.code, 0, t.err);
  assert.ok(t.out.includes(`joined ${router.url} `), t.out);
  assert.ok(t.out.includes(`Phones paired from it will open ${THEIRS}. That is not the official page`), t.out);
  assert.equal(relayJson().client_origin, THEIRS);
  assert.match(audit('relay_join').pop().output, /phones will open https:\/\/pages\.example$/);
  await leave();
  const t2 = await cli('relay', 'join', joinCode({ url: router.url, invite: INVITE, client: DEFAULT_CLIENT_ORIGIN }));
  assert.ok(t2.out.includes(`Phones paired from it will open ${DEFAULT_CLIENT_ORIGIN}, the official page.`), t2.out);
  await leave();
});

test('the terminal takes the one code too, and the three parts still work', async () => {
  const withClient = await cli('relay', 'join', code, '--client', CLIENT);
  assert.equal(withClient.code, 2, 'a code with --client beside it: two answers to one question');
  const bad = await cli('relay', 'join', 'not-a-join-code');
  assert.equal(bad.code, 2);
  assert.match(bad.err, /not a join code/);
  const j = await cli('relay', 'join', code);
  assert.equal(j.code, 0, j.err);
  assert.match(j.out, /joined .* as 'laptop'/);
  assert.equal(relayJson().client_origin, CLIENT);
  await leave();
  const three = await cli('relay', 'join', router.url, INVITE, '--client', CLIENT);
  assert.equal(three.code, 0, three.err);
  assert.ok(audit('relay_join').filter((x) => x.ip === 'cli' && x.result === 'ran').length >= 2);
});

test('the relay\'s QR from the app: the other purpose is refused, and the sheet can tell its window open, spent and gone', async () => {
  assert.ok(relayJson(), 'joined by the row before');
  const pair = (headers) => post('/api/relay/pair', headers);
  const r1 = await pair({ ...tok(), 'x-fleet-assertion': await assertion('relay-join') });
  assert.equal(r1.status, 400, 'an assertion made to join does not show the QR: a 400 that asks again');
  assert.equal(r1.json.why, 'purpose');
  assert.match(r1.json.text, /something else/);
  const ok = await pair({ ...tok(), 'x-fleet-assertion': await assertion('relay-pair') });
  assert.equal(ok.status, 200);
  const st = (headers) => request(LBASE, 'GET', '/api/relay/pair', { headers }).then((r) => r.json);
  const mine = await st(tok());
  assert.equal(mine.joined, true);
  assert.equal(mine.window?.id, ok.json.id, 'the device that opened it sees its window');
  assert.ok(mine.window.left > 200 && mine.window.left <= 300);
  assert.equal((await st(browser())).window?.id, ok.json.id, 'so does this computer\'s own app');
  // One the terminal opened is not the device's to know of.
  assert.equal((await cli('relay', 'pair')).code, 0);
  assert.equal((await st(tok())).window, null, 'a window the device did not open');
  assert.ok((await st(browser())).window, 'local trust sees any');
  // A phone spends a window: pending while it makes its passkey, then used.
  const local = await pair(await app('relay-pair'));
  assert.equal(local.status, 200, JSON.stringify(local.json));
  const cur = relayJson();
  cur.devices.push({ id: 'dev0000test', pub: 'x', client: 'relay-dev0000test', name: 'phone', created: 0, pending: true, exp: Math.floor(Date.now() / 1000) + 300 });
  cur.pair = null; cur.pair_used = { wid: local.json.id, by: '', device: 'dev0000test' };
  fs.writeFileSync(path.join(RELAY, 'relay.json'), JSON.stringify(cur));
  await until('the daemon to read it', async () => (await st(browser())).window?.pending);
  assert.equal((await st(browser())).window.id, local.json.id, 'spent and still pairing: the sheet keeps waiting');
  assert.equal((await st(tok())).window, null, '...and the device that did not open it is told nothing');
  delete cur.devices.at(-1).pending;
  fs.writeFileSync(path.join(RELAY, 'relay.json'), JSON.stringify(cur));
  await until('the daemon to read it', async () => (await st(browser())).used === local.json.id);
  assert.equal((await st(browser())).window, null);
});
