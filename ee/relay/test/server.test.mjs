// ee/relay/test/server.test.mjs — the relay itself (docs/relay.md §5.1-§5.3, §10, §15).
//
// The real server, with the machine's own sign-in code (lib/relay/machine.mjs signIn) on one
// side and raw phone sockets on the other. The machine here is a stand-in that speaks frames and
// no Noise: the relay never reads past a frame's header, so what it does with one is the same
// whatever is inside. ee/relay/test/e2e.test.mjs runs the real daemon and the test phone through
// it end to end. Each limit runs on a relay of its own, set small enough to reach, and each row
// that says "refused" sits beside a row where the same thing, under the limit, is let through.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { startRelay, parseArgs, LIMITS } from '../server.mjs';
import { createDoor } from '../door.mjs';
import { parseJoinCode } from '../../../lib/relay/join-code.mjs';
import { run as admin } from '../admin.mjs';
import * as S from '../store.mjs';
import * as P from '../../../lib/relay/protocol.mjs';
import { signIn, controlCall, signLink, linkPub } from '../../../lib/relay/machine.mjs';
import { wsConnect, inbox } from '../../../lib/relay/ws.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-ee-'));
let n = 0;
const relays = [];
async function relay(limits = {}, opts = {}) {
  const r = await startRelay({ data: path.join(TMP, `r${++n}`), port: 0, limits: { dbPoll: 50, ...limits }, ...opts });
  relays.push(r);
  return r;
}
test.after(async () => { for (const r of relays) await r.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 5000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(20); }
};
const logLines = (r) => {
  const d = S.files(r.dir).logs;
  return fs.readdirSync(d).flatMap((f) => fs.readFileSync(path.join(d, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
};
function invite(r, label = 'acme-api') {
  const out = [];
  assert.equal(admin(['--data', r.dir, 'invite', '--label', label], { env: {}, out: (s) => out.push(s) }), 0);
  return out[0];
}
async function enrol(r, label = 'acme-api') {
  const code = invite(r, label);
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const s = await signIn({ url: r.url, kind: 'join', invite: code, linkKey: privateKey });
  s.ws.close();
  return { id: s.machine, key: privateKey, label };
}
// A stand-in machine: signs in for real, then records what the relay sends it and (by default)
// echoes every DATA frame back on its stream.
async function machineLink(r, m, { echo = true } = {}) {
  const s = await signIn({ url: r.url, kind: 'auth', machine: m.id, linkKey: m.key });
  const L = { ws: s.ws, opens: [], closes: [], data: [], text: [], bytes: 0, closed: null };
  const on = (msg, bin) => {
    if (!bin) { L.text.push(JSON.parse(msg)); return; }
    const f = P.parseFrame(new Uint8Array(msg));
    if (f.type === P.OPEN) L.opens.push(f.stream);
    else if (f.type === P.CLOSE) L.closes.push(f);
    else { L.data.push(f); L.bytes += f.payload.length; if (echo) s.ws.send(P.frame(P.DATA, f.stream, f.payload)); }
  };
  const { backlog } = s.inbox.detach();
  for (const x of backlog) on(x.m, x.bin);
  s.ws.on('message', on);
  s.ws.on('close', (code, reason) => { L.closed = { code, reason }; });
  return L;
}
// A phone socket: the first frame, the relay's answer, and everything after it.
async function phone(r, id, { headers = {}, first = undefined } = {}) {
  const ws = await wsConnect(P.endpoint(r.url, 'phone'), { maxMessage: P.MAX_NOISE, headers });
  const box = inbox(ws);
  const ph = { ws, box, closed: null };
  ph.done = new Promise((res) => ws.once('close', (code, reason) => { ph.closed = { code, reason }; res(ph.closed); }));
  if (first !== null) ws.send(first ?? JSON.stringify({ v: 1, machine: id }));
  if (first === null) return ph;
  const a = await box.next(3000);
  ph.answer = a && !a.bin ? JSON.parse(a.m) : null;
  return ph;
}
// A socket that is taken and then says nothing: what a stranger can hold.
const silent = (r, kind) => wsConnect(P.endpoint(r.url, kind), { maxMessage: P.MAX_NOISE });
const once = (ws, ev) => new Promise((res) => ws.once(ev, res));
const upgradeStatus = (r, p, headers = {}) => new Promise((res) => {
  const q = http.request({ host: '127.0.0.1', port: r.port, path: p, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), ...headers } });
  q.on('upgrade', (rs, sock) => { sock.destroy(); res(101); });
  q.on('response', (rs) => { rs.resume(); res(rs.statusCode); });
  q.on('error', () => res(0));
  q.end();
});

// ── sign-in ───────────────────────────────────────────────────────────────────────────────────
// An invite is pasted as a shell argument, and `fleet-serve relay join` reads one that begins with
// '-' as a misplaced flag, so it refused it as "join needs a relay URL and an invite". Plain
// base64url begins one code in 64 that way; it surfaced as a browser check whose setup failed
// about one run in 32, two invites each. 2000 codes from the unfixed generator hold one
// with a leading '-' all but always ((63/64)^2000 is about 2e-14).
test('an invite code never begins with a character a command line reads as a flag', () => {
  const codes = Array.from({ length: 2000 }, () => S.newInviteCode());
  assert.deepEqual(codes.filter((c) => c.startsWith('-')), []);
  for (const c of codes.slice(0, 50)) assert.match(c, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(new Set(codes).size, codes.length);
});

test('an invite enrols one machine, once; it is stored as a hash; a used, an expired and an unknown one are refused', async () => {
  const r = await relay();
  const code = invite(r);
  const db = JSON.parse(fs.readFileSync(S.files(r.dir).db, 'utf8'));
  assert.equal(db.invites[0].hash, S.inviteHash(code));
  assert.ok(!fs.readFileSync(S.files(r.dir).db, 'utf8').includes(code), 'the code itself is never written');
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const s = await signIn({ url: r.url, kind: 'join', invite: code, linkKey: privateKey });
  assert.match(s.machine, P.ID_RE);
  assert.equal(s.label, 'acme-api');
  s.ws.close();
  assert.equal(r.db.machines[s.machine].pub, linkPub(privateKey), 'the relay keeps the public key and nothing else');
  // Used.
  await assert.rejects(signIn({ url: r.url, kind: 'join', invite: code, linkKey: privateKey }), { reason: 'invite' });
  // Unknown.
  await assert.rejects(signIn({ url: r.url, kind: 'join', invite: 'not-an-invite', linkKey: privateKey }), { reason: 'invite' });
  // Expired.
  const old = invite(r, 'acme-web');
  S.updateDb(r.dir, (d) => { d.invites.find((i) => i.hash === S.inviteHash(old)).expires = new Date(Date.now() - 1000).toISOString(); });
  await assert.rejects(signIn({ url: r.url, kind: 'join', invite: old, linkKey: privateKey }), { reason: 'invite' });
  // A join signed by a key other than the one it enrols.
  const other = invite(r, 'toolbox');
  const ws = await wsConnect(P.endpoint(r.url, 'machine'));
  const box = inbox(ws);
  const ch = Buffer.from(JSON.parse((await box.next()).m).challenge, 'base64url');
  const k2 = crypto.generateKeyPairSync('ed25519').privateKey;
  ws.send(JSON.stringify({ t: 'join', v: 1, invite: other, link_pub: linkPub(privateKey), sig: signLink(k2, r.url, ch) }));
  assert.equal(JSON.parse((await box.next()).m).reason, 'bad_signature');
  const why = logLines(r).filter((l) => l.ev === 'link_refused').map((l) => l.reason);
  assert.deepEqual(why, ['invite_used', 'invite_unknown', 'invite_expired', 'bad_signature']);
  // The invite the bad join named is still good.
  const k3 = crypto.generateKeyPairSync('ed25519').privateKey;
  const s3 = await signIn({ url: r.url, kind: 'join', invite: other, linkKey: k3 });
  assert.match(s3.machine, P.ID_RE); s3.ws.close();
});

test('a machine signs in with its link key; a wrong key, an unknown id, a replayed signature and a disabled machine are refused', async () => {
  const r = await relay();
  const m = await enrol(r);
  const s = await signIn({ url: r.url, machine: m.id, linkKey: m.key });
  assert.equal(s.machine, m.id);
  assert.ok(r.live.has(m.id));
  s.ws.close();
  const wrong = crypto.generateKeyPairSync('ed25519').privateKey;
  await assert.rejects(signIn({ url: r.url, machine: m.id, linkKey: wrong }), { reason: 'unknown' });
  await assert.rejects(signIn({ url: r.url, machine: S.newMachineId(), linkKey: m.key }), { reason: 'unknown' });
  // Replay: a signature the real key made for one challenge, sent against the next.
  const ws1 = await wsConnect(P.endpoint(r.url, 'machine')); const b1 = inbox(ws1);
  const sig = signLink(m.key, r.url, Buffer.from(JSON.parse((await b1.next()).m).challenge, 'base64url'));
  ws1.close();
  const ws2 = await wsConnect(P.endpoint(r.url, 'machine')); const b2 = inbox(ws2);
  await b2.next();
  ws2.send(JSON.stringify({ t: 'auth', v: 1, machine: m.id, sig }));
  assert.equal(JSON.parse((await b2.next()).m).reason, 'unknown');
  admin(['--data', r.dir, 'disable', m.id], { env: {}, out: () => {} });
  await until('the relay to read the disable', () => r.db.machines[m.id].disabled);
  await assert.rejects(signIn({ url: r.url, machine: m.id, linkKey: m.key }), { reason: 'disabled' });
  admin(['--data', r.dir, 'enable', 'acme-api'], { env: {}, out: () => {} });
  await until('the relay to read the enable', () => !r.db.machines[m.id].disabled);
  const s2 = await signIn({ url: r.url, machine: m.id, linkKey: m.key });
  s2.ws.close();
  // The wire gave an unknown id and a bad signature the same answer; the log tells them apart.
  const why = logLines(r).filter((l) => l.ev === 'link_refused').map((l) => l.reason);
  assert.deepEqual(why, ['bad_signature', 'unknown_id', 'bad_signature', 'disabled']);
});

test('the relay\'s files, copied into a second relay, let nobody pass as any machine', async () => {
  const A = await relay();
  const m = await enrol(A);
  const unused = invite(A, 'acme-web');
  (await signIn({ url: A.url, machine: m.id, linkKey: m.key })).ws.close();
  await sleep(100);
  const copy = path.join(TMP, 'copied');
  fs.cpSync(A.dir, copy, { recursive: true });
  const B = await startRelay({ data: copy, port: 0, limits: { dbPoll: 50 } });
  relays.push(B);
  // Nothing in the files is a private key: not the link key's, in any spelling.
  const d = m.key.export({ format: 'jwk' }).d;
  const raw = Buffer.from(d, 'base64url');
  const all = fs.readdirSync(copy, { recursive: true }).map((f) => path.join(copy, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f));
  for (const spelling of [d, raw.toString('hex'), raw.toString('base64'), raw]) assert.ok(all.every((b) => !b.includes(spelling)), 'a private key is in the relay\'s files');
  // Whoever holds the copy, with a key of their own, is refused as this machine at both relays.
  for (const R of [A, B]) {
    const k = crypto.generateKeyPairSync('ed25519').privateKey;
    await assert.rejects(signIn({ url: R.url, machine: m.id, linkKey: k }), { reason: 'unknown' });
  }
  // The stored invite hash is not an invite.
  const h = JSON.parse(fs.readFileSync(S.files(copy).db, 'utf8')).invites.find((i) => !i.used).hash;
  await assert.rejects(signIn({ url: A.url, kind: 'join', invite: h, linkKey: m.key }), { reason: 'invite' });
  // A relay that holds the copy and stands between the machine and the real one: it hands the
  // machine A's challenge, and the machine (configured for B) signs for B. A refuses it, because
  // A checks the signature against its own URL. The same challenge signed for A gets in.
  const ws = await wsConnect(P.endpoint(A.url, 'machine')); const box = inbox(ws);
  const ch = Buffer.from(JSON.parse((await box.next()).m).challenge, 'base64url');
  ws.send(JSON.stringify({ t: 'auth', v: 1, machine: m.id, sig: signLink(m.key, B.url, ch) }));
  assert.equal(JSON.parse((await box.next()).m).t, 'refused');
  const ws2 = await wsConnect(P.endpoint(A.url, 'machine')); const box2 = inbox(ws2);
  const ch2 = Buffer.from(JSON.parse((await box2.next()).m).challenge, 'base64url');
  ws2.send(JSON.stringify({ t: 'auth', v: 1, machine: m.id, sig: signLink(m.key, A.url, ch2) }));
  assert.equal(JSON.parse((await box2.next()).m).t, 'ok');
  ws2.close();
  // ...and the unused invite still works at A for its holder: the copy did not spend it.
  const k = crypto.generateKeyPairSync('ed25519').privateKey;
  (await signIn({ url: A.url, kind: 'join', invite: unused, linkKey: k })).ws.close();
});

test('a link that never signs in is closed; so is a phone socket with no first frame', async () => {
  const r = await relay({ signIn: 200, firstFrame: 200 });
  const ws = await wsConnect(P.endpoint(r.url, 'machine'));
  const box = inbox(ws);
  await box.next();
  const t0 = Date.now();
  const a = await box.next(2000);
  assert.equal(JSON.parse(a.m).reason, 'timeout');
  assert.ok(Date.now() - t0 < 1500);
  const ph = await phone(r, null, { first: null });
  const c = await ph.done;
  assert.equal(c.code, 4000 + P.WHY.protocol);
});

// ── routing ───────────────────────────────────────────────────────────────────────────────────
test('a machine that is held gets no link from that moment, and its own word for it; let go, it is back at once', async () => {
  const r = await relay(), m = await enrol(r);
  const set = (on) => S.updateDb(r.dir, (db) => { if (on) db.machines[m.id].held = new Date().toISOString(); else delete db.machines[m.id].held; });
  // Not a second later, when the relay looks at its list anyway: a space signs in as it starts.
  for (let i = 0; i < 3; i++) {
    set(true);
    await assert.rejects(signIn({ url: r.url, machine: m.id, linkKey: m.key }), { reason: 'held' });
    set(false);
    (await signIn({ url: r.url, machine: m.id, linkKey: m.key })).ws.close();
  }
  const s = await signIn({ url: r.url, machine: m.id, linkKey: m.key }), shut = new Promise((ok) => s.ws.once('close', (c) => ok(c)));
  set(true);
  const how = await Promise.race([shut, new Promise((ok) => setTimeout(ok, 4000, 'still open'))]);
  assert.ok(Number.isInteger(how) && how !== 4010, `an open link is cut, and not as one that was removed: ${how}`);
  let out = '';
  admin(['--data', r.dir, 'list'], { env: {}, out: (x) => { out += x; } });
  assert.match(out, /  held  /);
  admin(['--data', r.dir, 'enable', m.id], { env: {}, out: () => {} });
  await assert.rejects(signIn({ url: r.url, machine: m.id, linkKey: m.key }), { reason: 'held' }, 'enable is about disable');
});

test('a phone reaches a live machine and frames pass unchanged both ways; offline, unknown and disabled are one answer', async () => {
  const r = await relay();
  const m = await enrol(r);
  const off = await phone(r, m.id);
  assert.deepEqual(off.answer, { t: 'offline', last_seen: null });
  const L = await machineLink(r, m);
  const ph = await phone(r, m.id);
  assert.deepEqual(ph.answer, { t: 'ok' });
  await until('the OPEN', () => L.opens.length === 1);
  const msg = crypto.randomBytes(5000);
  ph.ws.send(msg);
  const back = await ph.box.next();
  assert.ok(back.bin && Buffer.from(back.m).equals(msg), 'the echo came back byte for byte');
  assert.ok(Buffer.from(L.data[0].payload).equals(msg), 'and reached the machine byte for byte');
  // The phone leaves: the machine hears it.
  ph.ws.close();
  await until('the CLOSE', () => L.closes.length === 1);
  assert.equal(L.closes[0].why, 'phone_left');
  // The machine closes a stream: the phone hears the reason it gave.
  const ph2 = await phone(r, m.id);
  await until('the second OPEN', () => L.opens.length === 2);
  assert.ok(L.opens[1] > L.opens[0], 'a stream id is never reused on one link');
  L.ws.send(P.closeFrame(L.opens[1], 'limit'));
  assert.equal((await ph2.done).code, 4000 + P.WHY.limit);
  // Unknown and disabled answer exactly like offline.
  assert.deepEqual((await phone(r, S.newMachineId())).answer, { t: 'offline', last_seen: null });
  admin(['--data', r.dir, 'disable', m.id], { env: {}, out: () => {} });
  await until('the link to be cut', () => L.closed);
  assert.equal(L.closed.code, 4010);
  assert.deepEqual(L.text.at(-1), { t: 'disabled' });
  assert.deepEqual((await phone(r, m.id)).answer, { t: 'offline', last_seen: null });
});

test('the newest link wins: the old one hears replaced, its streams close, and the new one carries the next phone', async () => {
  const r = await relay();
  const m = await enrol(r);
  const L1 = await machineLink(r, m);
  const ph = await phone(r, m.id);
  await until('OPEN on the first link', () => L1.opens.length === 1);
  const L2 = await machineLink(r, m);
  await until('the first link to close', () => L1.closed);
  assert.equal(L1.closed.code, 4000 + P.WHY.replaced);
  assert.deepEqual(L1.text.at(-1), { t: 'replaced' });
  assert.equal((await ph.done).code, 4000 + P.WHY.replaced);
  const ph2 = await phone(r, m.id);
  assert.deepEqual(ph2.answer, { t: 'ok' });
  await until('OPEN on the second link', () => L2.opens.length === 1);
  assert.equal(L1.opens.length, 1, 'nothing more went to the replaced link');
  ph2.ws.close();
});

test('a link that sends nothing is dropped; a stream that carries nothing is closed as idle', async () => {
  const r = await relay({ idle: 300, linkSilence: 600 });
  const m = await enrol(r);
  const L = await machineLink(r, m);
  const ph = await phone(r, m.id);
  await until('OPEN', () => L.opens.length === 1);
  assert.equal((await ph.done).code, 4000 + P.WHY.idle);
  assert.equal(L.closes[0]?.why, 'idle');
  await until('the silent link to be dropped', () => L.closed, 3000);
  assert.ok(!r.live.has(m.id));
});

// ── limits ────────────────────────────────────────────────────────────────────────────────────
test('the ninth stream is refused, and one closing lets the next in', async () => {
  const r = await relay();
  const m = await enrol(r);
  await machineLink(r, m);
  const phones = [];
  for (let i = 0; i < 8; i++) { const p = await phone(r, m.id); assert.deepEqual(p.answer, { t: 'ok' }, `stream ${i + 1}`); phones.push(p); }
  const ninth = await phone(r, m.id);
  assert.equal(ninth.answer.t, 'busy');
  assert.equal(ninth.answer.limit, 'streams', 'the answer names the limit, so the phone can say which');
  assert.ok(ninth.answer.retry_after >= 1);
  assert.equal((await ninth.done).code, 4000 + P.WHY.limit);
  phones[0].ws.close();
  await until('the slot to free', () => r.live.get(m.id).streams.size === 7);
  assert.deepEqual((await phone(r, m.id)).answer, { t: 'ok' });
  assert.ok(logLines(r).some((l) => l.ev === 'limit' && l.which === 'streams' && l.machine === m.id));
  for (const p of phones) p.ws.close();
});

test('new streams per machine are capped per minute, and the answer says when to retry', async () => {
  const r = await relay({ newPerMin: 3 });
  const m = await enrol(r);
  await machineLink(r, m);
  for (let i = 0; i < 3; i++) { const p = await phone(r, m.id); assert.equal(p.answer.t, 'ok'); p.ws.close(); }
  const p = await phone(r, m.id);
  assert.equal(p.answer.t, 'busy');
  assert.equal(p.answer.limit, 'new_streams');
  assert.ok(p.answer.retry_after > 0 && p.answer.retry_after <= 60);
});

test('a reader that never reads is closed at 1 MB, and the other streams carry on', async () => {
  const r = await relay({ rate: 1 << 30, burst: 1 << 30 });
  const m = await enrol(r);
  const L = await machineLink(r, m, { echo: true });
  const stuck = await phone(r, m.id), fine = await phone(r, m.id);
  await until('two OPENs', () => L.opens.length === 2);
  const [sidStuck] = L.opens;
  stuck.ws.socket.pause();                             // this phone stops reading
  const chunk = crypto.randomBytes(60000);
  let sent = 0;
  while (!L.closes.some((c) => c.stream === sidStuck) && sent < 48 * 2 ** 20) {
    L.ws.send(P.frame(P.DATA, sidStuck, chunk));
    sent += chunk.length;
    if (L.ws.bufferedAmount > 4 * 2 ** 20) await new Promise((res) => L.ws.socket.once('drain', res));
    if (sent % (20 * chunk.length) === 0) await sleep(1);
  }
  const c = L.closes.find((x) => x.stream === sidStuck);
  assert.equal(c?.why, 'slow_reader', `the stuck stream was not closed after ${sent} bytes`);
  // The other stream still works, both ways.
  fine.ws.send(Buffer.from('still here'));
  const back = await fine.box.next();
  assert.equal(Buffer.from(back.m).toString(), 'still here');
  assert.ok(logLines(r).some((l) => l.ev === 'stream' && l.why === 'slow_reader'));
  fine.ws.close(); stuck.ws.terminate();
});

test('a machine that stops reading costs its own stream, not the relay', async () => {
  const r = await relay({ rate: 1 << 30, burst: 1 << 30 });
  const m = await enrol(r);
  const L = await machineLink(r, m, { echo: false });
  const ph = await phone(r, m.id);
  await until('OPEN', () => L.opens.length === 1);
  L.ws.socket.pause();
  const chunk = crypto.randomBytes(60000);
  let sent = 0;
  while (!ph.closed && sent < 48 * 2 ** 20) {
    ph.ws.send(chunk);
    sent += chunk.length;
    if (ph.ws.bufferedAmount > 4 * 2 ** 20) await Promise.race([new Promise((res) => ph.ws.socket.once('drain', res)), ph.done]);
    if (sent % (20 * chunk.length) === 0) await sleep(1);
  }
  const c = await ph.done;
  assert.equal(c.code, 4000 + P.WHY.slow_reader, `closed ${JSON.stringify(c)} after ${sent} bytes`);
  L.ws.socket.resume();
});

// What the kernel holds for a socket is memory of this service's too, and no number in Node says it (server.mjs `sent`).
test('what the kernel holds counts too: a phone that reads is never near the limit, one that does not is cut long before 4 MB', async () => {
  const r = await relay({ queued: 600000, rate: 1 << 30, burst: 1 << 30 });
  const m = await enrol(r), L = await machineLink(r, m, { echo: false });
  const good = await phone(r, m.id), deaf = await phone(r, m.id), piece = Buffer.alloc(30000, 7);
  await until('both streams', () => L.opens.length === 2);
  let took = 0; good.ws.on('message', (d) => { took += d.length; });
  for (let i = 0; i < 100; i++) { L.ws.send(P.frame(P.DATA, L.opens[0], piece)); await sleep(1); }
  await until('three MB to arrive', () => took === 3000000);
  assert.equal(good.closed, null, 'five times the limit went through one that takes it');
  deaf.ws.socket.pause();
  let queued = 0, n = 0;
  const st = [...r.live.get(m.id).streams.values()][1];
  assert.equal(r.waits.looks, 0, 'and nobody was looked at for it');
  for (; n < 100 && !st.ended; n++) { L.ws.send(P.frame(P.DATA, L.opens[1], piece)); await sleep(2); queued = Math.max(queued, st.ws.bufferedAmount); }
  assert.ok(st.ended && n * 30000 < 1000000, `after ${n * 30000} bytes`);
  assert.ok(queued < 300000, `Node had only ${queued} of them, so its own count would not have said so`);
  assert.equal(good.closed, null);
  assert.equal(r.waits.looks, 1, 'one look, for the one that was cut');
  await until('its share of the sum to be given back', () => r.waits.bytes < 65536);
  // And a computer that takes nothing of what its phones send is a line with no reader as well.
  L.ws.socket.pause();
  for (let i = 0; i < 100 && r.live.has(m.id); i++) { good.ws.send(piece); await sleep(2); }
  await until('the line to be cut', () => !r.live.has(m.id));
  await until('nothing to be left of the sum', () => r.carried === 0 && r.waits.bytes === 0);
});

test('a frame that waits costs more than its bytes, and nobody is looked at for one: only for a line that goes', async () => {
  const r = await relay({ queued: 1 << 20, rate: 1 << 30, burst: 1 << 30 });
  const m = await enrol(r), L = await machineLink(r, m, { echo: false }), deaf = await phone(r, m.id);
  await until('its stream', () => L.opens.length === 1);
  deaf.ws.socket.pause();
  const st = [...r.live.get(m.id).streams.values()][0], one = P.frame(P.DATA, L.opens[0], Buffer.from([1]));
  for (let i = 0; i < 1500; i++) L.ws.send(one);
  await until('all of them', () => st.down === 1500);
  assert.ok(r.waits.bytes > 700000, `1500 frames of one byte count for ${r.waits.bytes}`);
  assert.deepEqual([st.ended, r.waits.looks], [false, 0]);
  for (let i = 0; i < 1500 && !st.ended; i++) { L.ws.send(one); if (i % 50 === 0) await sleep(1); }
  await until('it to be cut', () => st.ended);
  assert.equal(r.waits.looks, 1);
  assert.ok(r.live.has(m.id), 'its computer stays');
});

test('pings are paid for and their answers are counted: whoever sends them without end is held back, and the others are not asked to wait', async () => {
  const r = await relay({ rate: 50000, burst: 100000, held: 4 });
  const m = await enrol(r), L = await machineLink(r, m), ph = await phone(r, m.id), other = await phone(r, m.id);
  await until('both', () => L.opens.length === 2);
  const sock = [...r.live.get(m.id).streams.values()][0].ws.socket;
  for (let i = 0; i < 2500; i++) ph.ws.ping();
  await until('it to be held back', () => sock.isPaused());
  other.ws.send(Buffer.from('hello'));
  assert.equal(Buffer.from((await other.box.next()).m).toString(), 'hello');
  // An answer that nobody reads waits like anything else.
  const q = await relay({ rate: 1 << 30, burst: 1 << 30 }), n = await enrol(q); await machineLink(q, n, { echo: false });
  const deaf = await phone(q, n.id); deaf.ws.socket.pause();
  for (let i = 0; i < 300; i++) deaf.ws.ping(Buffer.alloc(100));
  await until('the answers to be in the sum', () => q.waits.bytes > 100000);
});

test('what a computer sends to a stream that is over is paid for as well', async () => {
  const r = await relay({ rate: 50000, burst: 100000 });
  const m = await enrol(r), L = await machineLink(r, m), sock = r.live.get(m.id).ws.socket;
  for (let i = 0; i < 4; i++) L.ws.send(P.frame(P.DATA, 9999, Buffer.alloc(30000, 7)));
  await until('its line to be held back', () => sock.isPaused());
  assert.equal(L.closed, null, 'and it is not wrong: it may not know yet');
});

// Before a key or an id was shown there is nobody to hold to account, so all of it has a small end.
test('a socket that has shown nothing may send 16 KB in all, of whatever kind, and is told so', async () => {
  const r = await relay();
  const m = await enrol(r);
  for (const [what, send] of [
    ['pings', (ws) => { for (let i = 0; i < 200; i++) ws.ping(Buffer.alloc(100)); }],
    ['pieces', (ws) => { ws.socket.write(Buffer.from([0x02, 0x80, 0, 0, 0, 0])); for (let i = 0; i < 4000; i++) ws.socket.write(Buffer.from([0x00, 0x80, 0, 0, 0, 0])); }],
    ['a first message that is announced big', (ws) => ws.socket.write(Buffer.from([0x82, 0xfe, 0x4e, 0x20, 0, 0, 0, 0]))],
  ]) for (const p of [P.PATH_PHONE, P.PATH_MACHINE]) {
    const ws = await wsConnect(P.endpoint(r.url, p === P.PATH_PHONE ? 'phone' : 'machine')), over = once(ws, 'close');
    send(ws);
    assert.equal(await over, 1008, `${what}, ${p}`);
  }
  // Shown an id, it is somebody's: far more than that goes through, and comes back.
  const L = await machineLink(r, m), ph = await phone(r, m.id); let back = 0; ph.ws.on('message', (d) => { back += d.length; });
  for (let i = 0; i < 10; i++) ph.ws.send(Buffer.alloc(20000, 7));
  await until('200 KB to come back', () => back === 200000);
  assert.equal(L.closed, null);
});

test('whoever is told no, or says goodbye, is off the relay soon, also when they stay on the line, and one that breaks off there breaks nothing', async () => {
  const r = await relay(), lines = () => new Promise((yes) => r.server.getConnections((e, n) => yes(n)));
  const ask = (path) => new Promise((yes) => {
    const c = net.connect({ port: r.port, host: '127.0.0.1', allowHalfOpen: true }); c.on('error', () => {}); c.resume();
    c.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n\r\n`, () => yes(c));
  });
  const told = await ask('/relay/v1/nothing'), bye = await ask(P.PATH_PHONE), odd = await ask('/relay/v1/nothing');
  await sleep(50); bye.write(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 3, 232])); odd.resetAndDestroy();
  await until('all three to be gone', async () => (await lines()) === 0, 4000);
  assert.equal(await upgradeStatus(r, P.PATH_PHONE), 101, 'and the relay is there');
  for (const c of [told, bye]) c.destroy();
  assert.equal(r.server.maxConnections, LIMITS.lines);
});

test('a phone that hangs up, says goodbye or is hung up on is gone from the relay, also with bytes it never took, and what it left is thrown away', async () => {
  const r = await relay({ rate: 1 << 30, burst: 1 << 30, slowReader: 8 << 20 });
  const m = await enrol(r), L = await machineLink(r, m, { echo: false }), piece = Buffer.alloc(30000, 7);
  for (const pieces of [0, 25, 200]) for (const how of ['it hangs up', 'it says goodbye and stays', 'it says goodbye and hangs up', 'its computer ends it']) {
    const at = `${pieces} pieces, ${how}`, n = L.opens.length, deaf = await phone(r, m.id); await until('its stream', () => L.opens.length > n);
    deaf.ws.socket.pause();
    const st = [...r.live.get(m.id).streams.values()][0], sock = st.ws.socket, was = { reset: 0, closed: false, bad: [] };
    const real = sock.resetAndDestroy.bind(sock); sock.resetAndDestroy = () => { was.reset++; return real(); };
    sock.on('close', () => { was.closed = true; }); sock.on('error', (e) => was.bad.push(e.code));
    for (let i = 0; i < pieces; i++) L.ws.send(P.frame(P.DATA, L.opens.at(-1), piece));
    await until(`${at}: all of it to be on its way`, () => st.down === pieces * piece.length);
    if (how === 'it hangs up') deaf.ws.socket.end(); else if (how === 'it says goodbye and hangs up') { deaf.ws.socket.cork(); deaf.ws._write(0x8, Buffer.from([3, 232])); deaf.ws.socket.end(); deaf.ws.socket.uncork(); } else if (how === 'it says goodbye and stays') deaf.ws._write(0x8, Buffer.from([3, 232])); else L.ws.send(P.closeFrame(L.opens.at(-1), 'machine_closed'));
    await until(`${at}: the socket to be gone`, () => was.closed);
    assert.deepEqual(was.bad.filter((c) => c === 'EINVAL'), [], at);
    // With nothing left to deliver, a line that both ends have ended is gone by itself.
    if (pieces || how !== 'it says goodbye and hangs up') assert.ok(was.reset >= 1, `${at}: reset, not closed`);
    deaf.ws.terminate();
  }
  assert.equal(r.sockets.size, 1, 'the line of the computer, and nothing else');
});

test('held back for its rate is for a few at once: past that the one that spent the most is cut, and one that spent little is not', async () => {
  const r = await relay({ held: 3, rate: 2000, burst: 50000 });
  const all = [];
  for (let i = 0; i < 4; i++) { const m = await enrol(r, `m${i}`), L = await machineLink(r, m, { echo: false }); L.id = m.id; await phone(r, m.id); await until('its phone', () => L.opens.length); all.push(L); }
  const push = (L, size) => L.ws.send(P.frame(P.DATA, L.opens[0], Buffer.alloc(size, 7)));
  push(all[0], 60000); push(all[0], 60000); await sleep(100);
  push(all[1], 52000); push(all[2], 52000); await sleep(100);
  assert.deepEqual(all.map((L) => r.live.has(L.id)), [true, true, true, true], 'three are held, and that is what there is room for');
  push(all[3], 52000);
  await until('one to be cut', () => !r.live.has(all[0].id));
  await sleep(200);
  assert.deepEqual(all.slice(1).map((L) => r.live.has(L.id)), [true, true, true]);
});

test('...and one that was let go again is not counted any more', async () => {
  const r = await relay({ held: 1, rate: 100000, burst: 50000 });
  const all = [];
  for (let i = 0; i < 2; i++) { const m = await enrol(r, `m${i}`), L = await machineLink(r, m, { echo: false }); L.id = m.id; await phone(r, m.id); await until('its phone', () => L.opens.length); all.push(L); }
  for (const L of all) {
    const sock = r.live.get(L.id).ws.socket;
    L.ws.send(P.frame(P.DATA, L.opens[0], Buffer.alloc(60000, 7)));
    await until('it to be held', () => sock.isPaused());
    await until('it to be let go', () => !sock.isPaused());
  }
  assert.deepEqual(all.map((L) => r.live.has(L.id)), [true, true], 'one after the other, there was never more than one');
});

test('over its bandwidth a machine is slowed, not cut: every byte arrives, later', async () => {
  const time = async (limits) => {
    const r = await relay(limits);
    const m = await enrol(r);
    const L = await machineLink(r, m, { echo: false });
    const ph = await phone(r, m.id);
    await until('OPEN', () => L.opens.length === 1);
    const t0 = Date.now();
    for (let i = 0; i < 10; i++) ph.ws.send(crypto.randomBytes(60000));
    await until('every byte', () => L.bytes === 600000, 10000);
    ph.ws.close();
    return Date.now() - t0;
  };
  const free = await time({});
  const slow = await time({ rate: 200000, burst: 100000 });
  assert.ok(free < 1000, `unlimited took ${free} ms`);
  assert.ok(slow >= 2000, `at 200 KB/s with 100 KB in hand, 600 KB took only ${slow} ms`);
});

test('over its month a machine\'s streams close and new ones are told to come back on the 1st', async () => {
  const r = await relay({ month: 200000, rate: 1 << 30, burst: 1 << 30 });
  const m = await enrol(r);
  await machineLink(r, m, { echo: false });
  const ph = await phone(r, m.id);
  ph.ws.send(crypto.randomBytes(60000)); ph.ws.send(crypto.randomBytes(60000)); ph.ws.send(crypto.randomBytes(60000));
  await sleep(100);
  assert.equal(ph.closed, null, '180 KB is under the cap');
  ph.ws.send(crypto.randomBytes(60000));
  assert.equal((await ph.done).code, 4000 + P.WHY.limit);
  const next = await phone(r, m.id);
  assert.equal(next.answer.t, 'busy');
  assert.equal(next.answer.limit, 'month', 'the month says so: the phone tells this apart from a full machine');
  const want = (S.nextMonthStart() - Date.now()) / 1000;
  assert.ok(Math.abs(next.answer.retry_after - want) < 5, `retry_after ${next.answer.retry_after}, the 1st is ${want} s away`);
  // The count survives a restart.
  await r.close();
  assert.ok(S.readUsage(r.dir).bytes[m.id] >= 240000);
});

test('a machine that was taken off leaves no count of its bytes, and the others keep theirs', async () => {
  const r = await relay({ usageFlush: 50 });
  const gone = await enrol(r), stays = await enrol(r);
  for (const m of [gone, stays]) { await machineLink(r, m, { echo: false }); const ph = await phone(r, m.id); ph.ws.send(crypto.randomBytes(5000)); }
  const until = async (ok) => { for (let i = 0; i < 60 && !ok(S.readUsage(r.dir).bytes); i++) await sleep(50); return S.readUsage(r.dir).bytes; };
  const both = await until((b) => b[gone.id] >= 5000 && b[stays.id] >= 5000);
  assert.ok(both[gone.id] >= 5000 && both[stays.id] >= 5000, JSON.stringify(both));
  S.updateDb(r.dir, (d) => { delete d.machines[gone.id]; });
  const left = await until((b) => !(gone.id in b));
  assert.deepEqual(Object.keys(left), [stays.id]);
  assert.ok(left[stays.id] >= 5000);
  await r.close();
});

test('sockets per address: the 17th that has shown nothing is refused, and X-Forwarded-For counts only behind a trusted proxy', async () => {
  const plain = await relay();
  const held = [];
  for (let i = 0; i < 16; i++) held.push(await silent(plain, i % 2 ? 'machine' : 'phone'));
  // A client cannot buy itself a new bucket by writing the header.
  assert.equal(await upgradeStatus(plain, P.PATH_PHONE, { 'X-Forwarded-For': '203.0.113.9' }), 429);
  assert.equal(await upgradeStatus(plain, P.PATH_MACHINE), 429, 'a computer before its sign-in is held to the same 16');
  held[0].close(); await once(held[0], 'close');
  await until('the slot to free', async () => (await upgradeStatus(plain, P.PATH_PHONE)) === 101);
  // Behind a trusted proxy, each client address is its own bucket, and only its network is logged.
  const proxied = await relay({ addrSockets: 1 }, { trustProxy: true });
  assert.equal(await upgradeStatus(proxied, P.PATH_PHONE, { 'X-Forwarded-For': '203.0.113.9' }), 101);
  await sleep(50);
  const a = await phone(proxied, S.newMachineId(), { first: null, headers: { 'X-Forwarded-For': '203.0.113.10' } });
  assert.equal(await upgradeStatus(proxied, P.PATH_PHONE, { 'X-Forwarded-For': '203.0.113.10' }), 429);
  assert.equal(await upgradeStatus(proxied, P.PATH_PHONE, { 'X-Forwarded-For': '198.51.100.7' }), 101);
  a.ws.close();
  const text = fs.readdirSync(S.files(proxied.dir).logs).map((f) => fs.readFileSync(path.join(S.files(proxied.dir).logs, f), 'utf8')).join('');
  assert.match(text, /"net":"203\.0\.113\.0\/24"/);
  assert.ok(!text.includes('203.0.113.10') && !text.includes('203.0.113.9'), 'a full address was written');
  // Per minute, too.
  const perMin = await relay({ addrPerMin: 2 });
  assert.equal(await upgradeStatus(perMin, P.PATH_PHONE), 101);
  assert.equal(await upgradeStatus(perMin, P.PATH_PHONE), 101);
  assert.equal(await upgradeStatus(perMin, P.PATH_PHONE), 429);
});

// One server can hold a space for each of many people, and every space is a computer that dials out
// from that one address. With each of them counted, the seventeenth was refused for as long as the
// others were up, and it looked like a relay that was full.
test('a computer that has signed in does not count against its address: the 17th gets in, and one that has not still counts', async () => {
  const r = await relay({ addrPerMin: 1000 });
  const ms = [];
  for (let i = 0; i < 20; i++) { ms.push(await enrol(r, `space-${i}`)); await machineLink(r, ms[i]); }
  assert.equal(r.live.size, 20);
  // All of them are of use: the last one's phone gets through.
  const ph = await phone(r, ms[19].id);
  assert.deepEqual(ph.answer, { t: 'ok' });
  // Beside them a stranger has the 16 there always were, and not one more.
  const held = [];
  for (let i = 0; i < 16; i++) held.push(await silent(r, 'machine'));
  assert.equal(await upgradeStatus(r, P.PATH_MACHINE), 429);
  // A computer that is known waits too, as long as strangers fill the 16: it has shown nothing yet.
  await assert.rejects(machineLink(r, ms[0]));
  held[0].close(); await once(held[0], 'close');
  await until('its place', async () => { try { return await machineLink(r, ms[0]); } catch { return null; } });
  assert.equal(r.live.size, 20);
  // The link it had is gone by now. Its place was given back when it signed in, and is not given twice.
  await until('the old link to be gone', () => r.sockets.size === 20 + 15 + 1);
  await silent(r, 'phone');
  assert.equal(await upgradeStatus(r, P.PATH_MACHINE), 429, 'a computer that left let one stranger more in');
});

test('a refused sign-in, an unknown computer and a full one give no place back', async () => {
  const r = await relay({ addrPerMin: 6, streams: 1 });
  const m = await enrol(r);                                                     // 1: a join is not a sign-in
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  await assert.rejects(signIn({ url: r.url, kind: 'auth', machine: m.id, linkKey: privateKey }));       // 2
  await machineLink(r, m);                                                      // given back
  assert.equal((await phone(r, S.newMachineId())).answer.t, 'offline');         // 3
  assert.equal((await phone(r, m.id)).answer.t, 'ok');                          // given back
  assert.equal((await phone(r, m.id)).answer.t, 'busy');                        // 4
  (await silent(r, 'phone')).close();                                           // 5
  assert.equal(await upgradeStatus(r, P.PATH_PHONE), 101);                      // 6
  assert.equal(await upgradeStatus(r, P.PATH_PHONE), 429);
});

// A relay that starts again has every computer back at once, and from one address the 61st waited a
// minute for it. Given back without an end, one known key could dial as fast as it liked.
test('the minute: each computer signs in once for nothing, and the second time within it counts', async () => {
  const r = await relay({ addrPerMin: 4 });
  const a = await enrol(r), b = await enrol(r);                                 // 1, 2
  await machineLink(r, a); await machineLink(r, b);
  await machineLink(r, a);                                                      // 3
  await machineLink(r, a);                                                      // 4
  await assert.rejects(machineLink(r, a));
  assert.equal(await upgradeStatus(r, P.PATH_PHONE), 429);
});

// A mobile operator can put many people behind one address.
test('phones per address: past the 16 once their computer is found, and the 65th is refused', async () => {
  const r = await relay({ addrPerMin: 1000 });
  const ms = [], phones = [];
  for (let i = 0; i < 9; i++) { ms.push(await enrol(r, `acme-${i}`)); await machineLink(r, ms[i]); }
  for (let i = 0; i < 64; i++) { const p = await phone(r, ms[i >> 3].id); assert.deepEqual(p.answer, { t: 'ok' }, `phone ${i + 1}`); phones.push(p); }
  assert.equal(await upgradeStatus(r, P.PATH_PHONE), 429);
  // Phones fill their own number and nobody else's: a computer still gets in.
  await machineLink(r, ms[8]);
  phones[0].ws.close(); await phones[0].done;
  await until('the slot to free', async () => (await upgradeStatus(r, P.PATH_PHONE)) === 101);
  // One that has said nothing yet is a phone of the 64 as well, or 16 more could stand on top.
  await sleep(50);
  const s = await silent(r, 'phone');
  assert.equal(await upgradeStatus(r, P.PATH_PHONE), 429);
  s.close();
});

test('the whole relay holds at most its socket cap', async () => {
  const r = await relay({ sockets: 2 });
  const a = await phone(r, null, { first: null }), b = await phone(r, null, { first: null });
  assert.equal(await upgradeStatus(r, P.PATH_PHONE), 503);
  a.ws.close(); await a.done;
  await until('room again', async () => (await upgradeStatus(r, P.PATH_PHONE)) === 101);
  b.ws.close();
});

// ── what it serves and what it writes ─────────────────────────────────────────────────────────
test('it answers two upgrade paths and 404 to everything else, and sets no cookie', async () => {
  const r = await relay();
  for (const p of ['/', '/relay', '/relay/v1/machine', '/relay/v1/phone', '/index.html', '/relay/v1/../v1/phone'])
    await new Promise((res) => http.get({ host: '127.0.0.1', port: r.port, path: p }, (rs) => {
      rs.resume();
      assert.equal(rs.statusCode, 404, p);
      assert.equal(rs.headers['set-cookie'], undefined);
      res();
    }));
  assert.equal(await upgradeStatus(r, '/relay/v1/other'), 404);
  assert.equal(await upgradeStatus(r, '/'), 404);
  assert.equal(await upgradeStatus(r, P.PATH_PHONE), 101);
  assert.equal(await upgradeStatus(r, `${P.PATH_MACHINE}?x=1`), 101);
});

test('it can open no connection of its own: the source names no API that would', () => {
  for (const f of ['server.mjs', 'store.mjs']) {
    const src = fs.readFileSync(path.join(HERE, '..', f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    for (const bad of [/\bfetch\s*\(/, /\bhttps?\.(request|get)\s*\(/, /\bnet\.(connect|createConnection)\b/, /\btls\./, /\bdgram\b/, /node:dns/, /node:https/, /child_process/, /\bwsConnect\b/, /new\s+WebSocket\b/])
      assert.ok(!bad.test(src), `${f} names ${bad}`);
  }
});

test('what crosses is never written: a marker in a frame is in no log line and no file', async () => {
  const r = await relay();
  const m = await enrol(r);
  const L = await machineLink(r, m);
  const MARK = `marker-${crypto.randomBytes(8).toString('hex')}`;
  const ph = await phone(r, m.id, { headers: { 'User-Agent': `agent-${MARK}`, Cookie: `c=${MARK}` } });
  await until('OPEN', () => L.opens.length === 1);
  ph.ws.send(Buffer.from(`payload ${MARK} payload`));
  await ph.box.next();
  ph.ws.close();
  await until('the stream line', () => logLines(r).some((l) => l.ev === 'stream'));
  await r.close();
  const files = fs.readdirSync(r.dir, { recursive: true }).map((f) => path.join(r.dir, f)).filter((f) => fs.statSync(f).isFile());
  const b = Buffer.from(MARK);
  for (const f of files) {
    const body = fs.readFileSync(f);
    for (const sp of [b, Buffer.from(b.toString('base64')), Buffer.from(b.toString('hex')), Buffer.from(b.toString('base64url'))])
      assert.ok(!body.includes(sp), `${path.relative(r.dir, f)} holds the marker`);
  }
  // ...while the stream WAS logged, with its byte counts: the check is not passing on an empty log.
  const st = logLines(r).find((l) => l.ev === 'stream');
  assert.equal(st.machine, m.id);
  assert.ok(st.up > 0 && st.down > 0);
  assert.deepEqual(Object.keys(st).sort(), ['at', 'down', 'ev', 'machine', 'opened', 'up', 'why']);
});

test('the log keeps 14 days and writes a network, never an address', () => {
  const d = path.join(TMP, 'logs');
  let now = Date.parse('2026-03-01T12:00:00Z');
  const log = new S.Log(d, { days: 14, now: () => now });
  for (let i = 0; i < 20; i++) { log.write('x', { i }); now += 24 * 3600 * 1000; }
  // The last line went in on 03-20 at noon. A line is kept 14 days, so 03-06's (written at noon,
  // 14 days before) is still there, and 03-05's is gone with everything before it.
  const days = fs.readdirSync(S.files(d).logs).sort();
  assert.equal(days[0], '2026-03-06.jsonl');
  assert.equal(days.at(-1), '2026-03-20.jsonl');
  assert.equal(days.length, 15);
  assert.equal(S.netOf('203.0.113.77'), '203.0.113.0/24');
  assert.equal(S.netOf('::ffff:198.51.100.4'), '198.51.100.0/24');
  assert.equal(S.netOf('2001:db8:abcd:12::1'), '2001:db8:abcd::/48');
  assert.equal(S.netOf('2001:db8::1'), '2001:db8:0::/48');
  assert.equal(S.netOf('not an address'), 'unknown');
});

// ── a computer that joins by itself (docs/relay.md §5.1, "Without an invite") ─────────────────
const newKey = () => crypto.generateKeyPairSync('ed25519').privateKey;
const run = (r, ...args) => { const out = []; assert.equal(admin(['--data', r.dir, ...args], { env: {}, out: (s) => out.push(s) }), 0); return out; };
// A relay whose door is open, with every client address a test wants to be (X-Forwarded-For, as behind Caddy).
async function openRelay(limits = {}, opts = {}) {
  const r = await relay({ addrPerMin: 10000, ...limits }, { trustProxy: true, ...opts });
  run(r, 'signup', 'open');
  await until('the relay to read it', () => r.db.signup?.open);
  return r;
}
const from = (ip) => ({ 'X-Forwarded-For': ip });
// What a computer says to join, over a socket from any address, and what it hears. signIn takes no headers.
async function signUp(r, key, ip, { url = r.url, t = 'signup' } = {}) {
  const ws = await wsConnect(P.endpoint(r.url, 'machine'), { maxMessage: P.MAX_FRAME, headers: from(ip) });
  const box = inbox(ws);
  const ch = Buffer.from(JSON.parse((await box.next(3000)).m).challenge, 'base64url');
  ws.send(JSON.stringify({ t, v: 1, link_pub: linkPub(key), sig: signLink(key, url, ch) }));
  const a = JSON.parse((await box.next(3000)).m);
  ws.close();
  return a;
}
const signedUp = async (r, ip = '203.0.113.9') => { const key = newKey(), a = await signUp(r, key, ip); assert.equal(a.t, 'ok', JSON.stringify(a)); return { id: a.machine, key }; };
const rewrite = async (r, fn) => { S.updateDb(r.dir, fn); await until('the relay to read it', () => S.stampOf(S.files(r.dir).db) && JSON.stringify(r.db.machines) === JSON.stringify(S.readDb(r.dir).machines)); };

test('nobody joins by themselves until relay-admin says so, and one command ends it: those that joined stay, and an invite gets in all the time', async () => {
  const r = await relay({ addrPerMin: 1000 }, { trustProxy: true });
  assert.match(run(r, 'signup').join('\n'), /by themselves: no\n0 joined/);
  const no = { t: 'refused', reason: 'no_room', text: 'this relay takes no new computers right now' };
  const before = S.stampOf(S.files(r.dir).db);
  assert.deepEqual(await signUp(r, newKey(), '203.0.113.9'), no);
  assert.equal(S.stampOf(S.files(r.dir).db), before, 'a stranger who is refused had the relay write its list');
  run(r, 'signup', 'open');
  await until('it to open', () => r.db.signup?.open);
  const m = await signedUp(r);
  assert.match(run(r, 'signup').join('\n'), /YES, since .*\n1 joined that way \(1 with no phone yet, 0 disabled\)/);
  assert.match(run(r, 'list')[0], /\(joined by itself, no phone yet\)/);
  run(r, 'signup', 'close');
  await until('it to close', () => !r.db.signup?.open);
  assert.deepEqual(await signUp(r, newKey(), '198.51.100.7'), no);
  assert.equal((await machineLink(r, m)).closed, null, 'one that joined goes on');
  assert.equal((await signUp(r, m.key, '203.0.113.9')).machine, m.id, 'and is answered with its place');
  await enrol(r, 'billing-svc');
});

test('its id comes from its key, and nothing else is kept of it: no name, no address; a wrong signature joins nobody', async () => {
  const r = await openRelay();
  const m = await signedUp(r);
  assert.equal(m.id, S.idFromKey(linkPub(m.key)));
  assert.match(m.id, P.ID_RE);
  assert.deepEqual(Object.keys(r.db.machines[m.id]).sort(), ['created', 'label', 'pub', 'self']);
  const text = fs.readdirSync(r.dir, { recursive: true }).map((f) => path.join(r.dir, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('');
  assert.ok(text.includes('203.0.113.0/24') && !text.includes('203.0.113.9'), 'a full address was written');
  // Signed for another relay's URL, so by a computer that never meant this one.
  assert.equal((await signUp(r, newKey(), '203.0.113.9', { url: 'https://relay.example/relay' })).reason, 'bad_signature');
  assert.equal(S.byThemselves(r.db).length, 1);
});

test('three a day from one network, a hundred in all, and an invited one gets in when it is full', async () => {
  const r = await openRelay({ selfMax: 4 });
  for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) await signedUp(r, ip);
  assert.equal((await signUp(r, newKey(), '203.0.113.200')).reason, 'no_room', 'a fourth from the same /24');
  // One that leaves gives its place back, and not its turn: or one network could go round for ever.
  const last = await signedUp(r, '198.51.100.1');
  assert.equal((await signUp(r, newKey(), '192.0.2.1')).reason, 'no_room', 'a fifth, from a network of its own');
  await enrol(r, 'billing-svc');
  const ctl = await signIn({ url: r.url, kind: 'control', machine: last.id, linkKey: last.key });
  await controlCall(ctl, { t: 'leave' }, 'left');
  assert.equal((await signUp(r, newKey(), '203.0.113.201')).reason, 'no_room', 'the network had its three');
  await signedUp(r, '192.0.2.1');
  assert.equal(LIMITS.selfMax, 100); assert.equal(LIMITS.selfPerNet, 3);
  // Tomorrow it has three again.
  await rewrite(r, (d) => { d.signup.nets = d.signup.nets.map(([n, at]) => [n, at - 25 * 3600000]); delete d.machines[Object.keys(d.machines)[0]]; });
  await signedUp(r, '203.0.113.201');
  assert.equal(r.db.signup.nets.length, 1, 'and the networks of yesterday are forgotten');
  // Which of the limits it was is for the log, one line a minute each.
  const said = logLines(r).filter((l) => l.ev === 'limit').map((l) => `${l.which} ${l.net}`).sort();
  assert.deepEqual(said, ['signup_full 192.0.2.0/24', 'signup_network 203.0.113.0/24']);
});

test('a place no phone used goes after 24 hours, and one that nobody saw after 60 days; it comes back as itself, and a blocked one does not', async () => {
  const r = await openRelay({ selfSweep: 100 });
  const [none, used, old, bad] = [await signedUp(r), await signedUp(r), await signedUp(r), await signedUp(r, '198.51.100.9')];
  const inv = await enrol(r, 'billing-svc');
  const L = await machineLink(r, used), N = await machineLink(r, none);
  const ph = await phone(r, used.id);
  ph.ws.send(Buffer.from('hello'));
  await until('the relay to see it answered', () => r.db.machines[used.id].phone);
  // A socket that names a computer and is never answered is no phone: somebody can have read its id anywhere.
  await phone(r, none.id);
  const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
  await sleep(300);
  assert.equal(Object.keys(r.db.machines).length, 5, 'none of them is due yet');
  await rewrite(r, (d) => {
    for (const id of [none.id, used.id, old.id, bad.id, inv.id]) d.machines[id].created = ago(61 * 24);
    d.machines[old.id].phone = ago(61 * 24); d.machines[old.id].last_seen = ago(60 * 24 + 1); d.machines[bad.id].disabled = ago(1);
    d.machines[used.id].last_seen = ago(61 * 24);       // here all that time, and the relay fell over since
  });
  await until('the two to go', () => !r.db.machines[none.id] && !r.db.machines[old.id]);
  await until('its line to be cut', () => N.closed);
  assert.equal(L.closed, null, 'one that is here is not unseen');
  assert.ok(Date.now() - Date.parse(r.db.machines[used.id].last_seen) < 60000, 'and it is written down as seen');
  assert.deepEqual(Object.keys(r.db.machines).sort(), [used.id, bad.id, inv.id].sort(), 'an invited one is never let go');
  assert.equal((await signUp(r, old.key, '192.0.2.7')).machine, old.id, 'the same key is the same id, so its phones find it');
  assert.equal((await signUp(r, bad.key, '192.0.2.8')).reason, 'disabled');
  run(r, 'signup', 'clear', '--all');
  await until('all but the blocked and the invited', () => Object.keys(r.db.machines).length === 2);
});

test('a person\'s space is never one of them: the door\'s invite gets it in when they are full, it has an invited one\'s limits, and it is held and taken off by its name', async (t) => {
  const r = await openRelay({ selfMax: 1, selfStreams: 1, selfSweep: 100 }), self = await signedUp(r);
  const door = createDoor({ data: r.dir, url: r.url, client: 'https://relay-client.example', token: 'a'.repeat(64) });
  await new Promise((ok) => door.listen(0, '127.0.0.1', ok)); t.after(() => door.close());
  const ask = async (verb) => { const a = await fetch(`http://127.0.0.1:${door.address().port}/v1/${verb}`, { method: 'POST', headers: { Authorization: `Bearer ${'a'.repeat(64)}` }, body: '{"label":"space-acme"}' }); assert.equal(a.status, 200); return a.json(); };
  const key = newKey(), { url, invite: code } = parseJoinCode((await ask('invite')).code);
  const s = await signIn({ url, kind: 'join', invite: code, linkKey: key }); s.ws.close();
  const space = { id: s.machine, key };
  assert.deepEqual([r.db.machines[space.id].label, r.db.machines[space.id].self], ['space-acme', undefined]);
  assert.deepEqual(S.byThemselves(r.db).map(([id]) => id), [self.id], 'it is not one of those that joined by themselves');
  assert.match(run(r, 'signup').join('\n'), /\n1 joined that way /);
  const L = await machineLink(r, space);
  for (let i = 0; i < 3; i++) assert.equal((await phone(r, space.id)).answer.t, 'ok', 'and has more phones than one of those');
  // Made older than either of them may be with no phone to its name: the sweep takes the other one, and not this.
  await rewrite(r, (d) => { for (const m of Object.values(d.machines)) { m.created = new Date(Date.now() - 61 * 24 * 3600000).toISOString(); delete m.phone; } });
  await until('the other one to be let go', () => !r.db.machines[self.id]);
  assert.ok(r.db.machines[space.id]);

  // Held, there is no way round it: not by its link, and not by asking to join with the key it has.
  await ask('hold');
  await until('its link to be cut', () => L.closed);
  await assert.rejects(signIn({ url: r.url, machine: space.id, linkKey: key }), { reason: 'held' });
  assert.equal((await signUp(r, key, '198.51.100.7')).reason, 'held');
  await ask('open');
  (await machineLink(r, space)).ws.close();
  await ask('remove');
  await until('it to go', () => !r.db.machines[space.id]);
});

test('what one of them has used this month stays counted when it leaves, for it can be back a moment later', async () => {
  const r = await openRelay({ usageFlush: 50, selfMonth: 40000 }), m = await signedUp(r), inv = await enrol(r, 'billing-svc');
  for (const x of [m, inv]) { await machineLink(r, x, { echo: false }); (await phone(r, x.id)).ws.send(crypto.randomBytes(50000)); }
  await until('both to be counted', () => { const b = S.readUsage(r.dir).bytes; return b[m.id] >= 50000 && b[inv.id] >= 50000; });
  for (const x of [m, inv]) await controlCall(await signIn({ url: r.url, kind: 'control', machine: x.id, linkKey: x.key }), { t: 'leave' }, 'left');
  await until('the invited one\'s count to go', () => !(inv.id in S.readUsage(r.dir).bytes));
  assert.ok(S.readUsage(r.dir).bytes[m.id] >= 50000);
  assert.equal((await signUp(r, m.key, '198.51.100.7')).machine, m.id);
  await machineLink(r, m);
  assert.equal((await phone(r, m.id)).answer.limit, 'month', 'back as itself, with the month it had');
});

test('an address the relay had before is for those it has: nobody signs up at it', async () => {
  const OLD = 'https://old.example/relay', r = await openRelay({}, { oldUrls: [OLD] });
  assert.equal((await signUp(r, newKey(), '203.0.113.9', { url: OLD })).reason, 'bad_signature');
  assert.equal(S.byThemselves(r.db).length, 0);
  await signedUp(r);
});

test('an id whose key was changed is not given back to the old key', async () => {
  const r = await openRelay();
  const m = await signedUp(r), k2 = newKey();
  const ctl = await signIn({ url: r.url, kind: 'control', machine: m.id, linkKey: m.key });
  await controlCall(ctl, { t: 'rotate', link_pub: linkPub(k2), sig: signLink(k2, r.url, ctl.challenge) }, 'rotated');
  assert.equal((await signUp(r, m.key, '198.51.100.7')).reason, 'no_room');
  assert.equal(r.db.machines[m.id].pub, linkPub(k2));
  assert.equal((await signUp(r, k2, '198.51.100.7')).machine, m.id);
});

test('all of them together have a part of the relay: its phones, its bytes a day, and an invited one is not held by either', async () => {
  const r = await openRelay({ selfStreams: 2, selfPhones: 3, selfDay: 300000 });
  const [a, b] = [await signedUp(r), await signedUp(r)], inv = await enrol(r, 'billing-svc');
  for (const m of [a, b, inv]) await machineLink(r, m);
  const p1 = await phone(r, a.id);
  assert.equal(p1.answer.t, 'ok');
  assert.equal((await phone(r, a.id)).answer.t, 'ok');
  assert.equal((await phone(r, a.id)).answer.limit, 'streams', 'one of them has fewer than an invited one');
  assert.equal((await phone(r, b.id)).answer.t, 'ok');
  assert.equal((await phone(r, b.id)).answer.limit, 'self_phones');
  for (let i = 0; i < 4; i++) assert.equal((await phone(r, inv.id)).answer.t, 'ok');
  for (let i = 0; i < 5; i++) p1.ws.send(Buffer.alloc(60000));
  await until('the day to be used up', () => p1.closed);
  const no = (await phone(r, b.id)).answer;
  assert.equal(no.limit, 'self_day');
  assert.ok(no.retry_after > 0 && no.retry_after <= 86400);
  assert.equal((await phone(r, inv.id)).answer.t, 'ok');
  await until('the bytes to be written', async () => { await r.close(); return S.readUsage(r.dir).self?.bytes > 300000; });
});

test('phones that take nothing fill a part of the memory and no more: the fullest is closed, a small one goes on, and an invited one that holds more than any of them is not asked', async () => {
  const r = await openRelay({ selfQueued: 1 << 20, selfRate: 1 << 30, selfBurst: 1 << 30, rate: 1 << 30, burst: 1 << 30, slowReader: 8 << 20 });
  const m = await signedUp(r), L = await machineLink(r, m, { echo: false });
  const inv = await enrol(r), I = await machineLink(r, inv, { echo: false }), own = await phone(r, inv.id);
  await until('the invited one\'s phone', () => I.opens.length); own.ws.socket.pause();
  for (let i = 0; i < 100; i++) I.ws.send(P.frame(P.DATA, I.opens[0], Buffer.alloc(60000, 7)));
  await until('6 MB to wait for it', () => r.waits.bytes > 5 << 20); assert.equal(r.waits.lent, 0);
  const deaf = await phone(r, m.id), deaf2 = await phone(r, m.id), good = await phone(r, m.id);
  deaf.ws.socket.pause(); deaf2.ws.socket.pause();
  const piece = Buffer.alloc(60000, 7), get = () => [...r.live.get(m.id).streams.values()].reduce((n, s) => n + s.ws.bufferedAmount, 0);
  let most = 0;
  for (let i = 0; i < 400; i++) {
    for (const sid of L.opens.slice(0, 2)) L.ws.send(P.frame(P.DATA, sid, piece));
    if (i % 20 === 0) { L.ws.send(P.frame(P.DATA, L.opens[2], Buffer.from('small'))); await sleep(5); }
    most = Math.max(most, r.live.get(m.id) ? get() : 0);
  }
  await until('both to be closed', () => L.closes.length >= 2);
  assert.ok(most < (1 << 20) + 200000, `${most} bytes waited`);
  assert.equal(good.closed, null);
  assert.equal(L.closed, null);
  assert.deepEqual([I.closes.length, I.closed, r.live.get(inv.id).streams.size], [0, null, 1], 'the invited one was asked for it');
});

test('of the sockets held back for their rate they have a part as well, and past it the one of them that spent the most is cut', async () => {
  const r = await openRelay({ selfHeld: 3, selfRate: 20000, selfBurst: 400000, selfPerNet: 9 });
  const all = [];
  for (let i = 0; i < 4; i++) { const m = await signedUp(r, `203.0.${i}.9`), L = await machineLink(r, m, { echo: false }); L.id = m.id; await phone(r, m.id); await until('its phone', () => L.opens.length); all.push(L); }
  const push = (L, n, size) => { for (let i = 0; i < n; i++) L.ws.send(P.frame(P.DATA, L.opens[0], Buffer.alloc(size, 7))); };
  push(all[0], 10, 60000);                       // the one that spends the shared part, and is held
  await sleep(100);
  push(all[1], 1, 100); push(all[2], 1, 100); push(all[3], 1, 100);
  await until('one to be cut', () => !r.live.has(all[0].id));
  await sleep(200);
  assert.deepEqual(all.slice(1).map((L) => r.live.has(L.id)), [true, true, true]);
});

test('a frame of one byte is not free: it counts for what the work is', async () => {
  const r = await openRelay({ rate: 1000, burst: 51200 });
  const m = await signedUp(r), L = await machineLink(r, m, { echo: false }); await phone(r, m.id); await until('its phone', () => L.opens.length);
  const sock = r.live.get(m.id).ws.socket;
  for (let i = 0; i < 90; i++) L.ws.send(P.frame(P.DATA, L.opens[0], Buffer.from('x')));
  await sleep(200); assert.equal(sock.isPaused(), false);
  for (let i = 0; i < 20; i++) L.ws.send(P.frame(P.DATA, L.opens[0], Buffer.from('x')));
  await until('it to be held back', () => sock.isPaused());
  await r.close();
  assert.ok(S.readUsage(r.dir).bytes[m.id] < 200, 'and its month is what it sent');
});

test('one key cannot make the relay write its list all day: new keys, sign-ins and lines that end', async () => {
  const r = await openRelay({ selfLinks: 4 });
  const m = await signedUp(r);
  const ctl = await signIn({ url: r.url, kind: 'control', machine: m.id, linkKey: m.key });
  const turn = (k) => controlCall(ctl, { t: 'rotate', link_pub: linkPub(k), sig: signLink(k, r.url, ctl.challenge) }, 'rotated');
  let key = m.key;
  for (let i = 0; i < 3; i++) { key = newKey(); await turn(key); }
  await assert.rejects(turn(newKey()), { reason: 'limit' });
  m.key = key;
  const writes = new Set();
  for (let i = 0; i < 4; i++) { const L = await machineLink(r, m); L.ws.close(); await until('it to be gone', () => !r.live.has(m.id)); writes.add(S.stampOf(S.files(r.dir).db)); }
  assert.equal(writes.size, 1, 'the end of a line is written once a minute');
  await assert.rejects(machineLink(r, m), { reason: 'limit' });
});

test('an IPv6 home is one address: its /64 has the 16 sockets, and not each of its addresses', async () => {
  assert.equal(S.oneOf('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(S.oneOf('2001:db8:1:2::9'), S.oneOf('2001:0db8:1:2:ffff::'));
  assert.equal(S.oneOf('::ffff:203.0.113.9'), '203.0.113.9');
  const r = await relay({}, { trustProxy: true });
  const got = [];
  for (let i = 0; i < 17; i++) got.push(await wsConnect(P.endpoint(r.url, 'phone'), { maxMessage: P.MAX_NOISE, headers: from(`2001:db8:1:2::${i + 1}`) }).then(() => 101, () => 429));
  assert.deepEqual(got, [...Array(16).fill(101), 429]);
  assert.equal(await upgradeStatus(r, P.PATH_PHONE, from('2001:db8:1:3::1')), 101);
});

test('a day of the log has an end: what a stranger can repeat stops there, with one line, and the rest is still written', () => {
  const log = new S.Log(path.join(TMP, 'full'), { most: 2000 });
  for (let i = 0; i < 100; i++) log.write('link_refused', { reason: 'unknown_id', net: '203.0.113.0/24' });
  log.write('signup', { machine: 'x' });
  const d = S.files(path.join(TMP, 'full')).logs, lines = fs.readFileSync(path.join(d, fs.readdirSync(d)[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l).ev);
  assert.ok(lines.length < 30, `${lines.length} lines`);
  assert.deepEqual(lines.slice(-2), ['log_full', 'signup']);
  assert.equal(lines.filter((l) => l === 'log_full').length, 1);
});

// ── the control link and relay-admin ──────────────────────────────────────────────────────────
test('rotate moves the enrolment to a new key signed on the same challenge; leave forgets the machine', async () => {
  const r = await relay();
  const m = await enrol(r);
  const L = await machineLink(r, m);
  const ctl = await signIn({ url: r.url, kind: 'control', machine: m.id, linkKey: m.key });
  const k2 = crypto.generateKeyPairSync('ed25519').privateKey;
  // A rotate signed on another challenge is refused.
  await assert.rejects(controlCall(ctl, { t: 'rotate', link_pub: linkPub(k2), sig: signLink(k2, r.url, crypto.randomBytes(32)) }, 'rotated'), { reason: 'bad_signature' });
  await controlCall(ctl, { t: 'rotate', link_pub: linkPub(k2), sig: signLink(k2, r.url, ctl.challenge) }, 'rotated');
  ctl.ws.close();
  assert.equal(L.closed, null, 'the live link was not touched: phones notice nothing');
  await assert.rejects(signIn({ url: r.url, machine: m.id, linkKey: m.key }), { reason: 'unknown' });
  const ctl2 = await signIn({ url: r.url, kind: 'control', machine: m.id, linkKey: k2 });
  await controlCall(ctl2, { t: 'leave' }, 'left');
  await until('the live link to be cut', () => L.closed);
  assert.equal(r.db.machines[m.id], undefined);
  await assert.rejects(signIn({ url: r.url, machine: m.id, linkKey: k2 }), { reason: 'unknown' });
});

test('a relay that moved to another host: its machines sign in and change their key at the old address, and nobody joins at it', async () => {
  const pair = () => crypto.generateKeyPairSync('ed25519').privateKey, key = pair(), next = pair();
  const first = await relay(), OLD = first.url, NEW = OLD.replace('127.0.0.1', 'localhost'), here = { data: first.dir, port: first.port, url: NEW };
  const m = await signIn({ url: OLD, kind: 'join', invite: invite(first), linkKey: key });
  m.ws.close(); await first.close();

  const alone = await relay({}, here);
  await assert.rejects(signIn({ url: OLD, machine: m.machine, linkKey: key }), { reason: 'unknown' }, 'a relay that knows only its new address has lost it');
  await alone.close();

  const r = await relay({}, { ...here, oldUrls: [OLD] });
  const s = await signIn({ url: OLD, kind: 'control', machine: m.machine, linkKey: key });
  await controlCall(s, { t: 'rotate', link_pub: linkPub(next), sig: signLink(next, OLD, s.challenge) }, 'rotated');
  s.ws.close();
  for (const url of [OLD, NEW]) (await signIn({ url, machine: m.machine, linkKey: next })).ws.close();
  await assert.rejects(signIn({ url: OLD, machine: m.machine, linkKey: key }), { reason: 'unknown' }, 'the key it had before');
  const code = invite(r, 'acme-web');
  await assert.rejects(signIn({ url: OLD, kind: 'join', invite: code, linkKey: key }), { reason: 'bad_signature' });
  (await signIn({ url: NEW, kind: 'join', invite: code, linkKey: key })).ws.close();
});

test('the relay\'s settings: its old addresses, from the flag or the environment, and one that is no address is refused', () => {
  const need = ['--url', 'https://relay.example/relay', '--data', '/x'];
  assert.deepEqual(parseArgs(need, {}).oldUrls, []);
  assert.deepEqual(parseArgs(need, { GFR_OLD_URLS: 'https://a.example/relay, https://b.example/relay' }).oldUrls, ['https://a.example/relay', 'https://b.example/relay']);
  assert.deepEqual(parseArgs([...need, '--old-url', 'https://a.example/relay'], {}).oldUrls, ['https://a.example/relay']);
  assert.throws(() => parseArgs(need, { GFR_OLD_URLS: 'a.example' }));
});

test('relay-admin: list, caps and remove, by id or label', async () => {
  const r = await relay();
  const m = await enrol(r, 'billing-svc');
  invite(r, 'scratch');
  const out = [];
  admin(['--data', r.dir, 'list'], { env: {}, out: (s) => out.push(s) });
  assert.match(out[0], new RegExp(`^${m.id}  billing-svc  joined`));
  assert.match(out[1], /^invite {2}scratch {2}expires/);
  out.length = 0;
  admin(['--data', r.dir, 'caps', 'billing-svc', '--streams', '2', '--month-gb', '1'], { env: {}, out: (s) => out.push(s) });
  assert.match(out[0], /streams 2 .* month 1 GB/);
  await until('the relay to read the caps', () => r.db.machines[m.id].caps?.streams === 2);
  await machineLink(r, m);
  assert.equal((await phone(r, m.id)).answer.t, 'ok');
  assert.equal((await phone(r, m.id)).answer.t, 'ok');
  assert.equal((await phone(r, m.id)).answer.t, 'busy', 'the machine\'s own cap, not the default 8');
  admin(['--data', r.dir, 'caps', m.id, '--reset'], { env: {}, out: () => {} });
  assert.equal(S.readDb(r.dir).machines[m.id].caps, undefined);
  assert.throws(() => admin(['--data', r.dir, 'remove', 'nobody'], { env: {}, out: () => {} }), /no machine "nobody"/);
  admin(['--data', r.dir, 'remove', 'billing-svc'], { env: {}, out: () => {} });
  await until('the relay to forget it', () => !r.db.machines[m.id]);
  assert.ok(logLines(r).filter((l) => l.ev === 'admin').map((l) => l.verb).join(',') === 'invite,invite,caps,caps,remove');
  assert.equal(LIMITS.streams, 8);
});
