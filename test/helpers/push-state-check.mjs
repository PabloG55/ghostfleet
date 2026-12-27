#!/usr/bin/env node
// test/helpers/push-state-check.mjs — what is news after fleet-serve did not look for a while, and the file that
// remembers what it knew (lib/push-state.mjs, and the rules of bin/fleet-serve.mjs that read it), with no server:
//
//     node test/helpers/push-state-check.mjs [root]     one "name <US> want <US> got" row each
//
// A restart, a machine that was away and a laptop that slept are push-restart-live-check.mjs.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const is = (name, want, got) => console.log([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));
const lib = (n) => import(pathToFileURL(path.join(ROOT, n)).href);
const PS = await lib('lib/push-state.mjs'), PP = await lib('lib/paired-push.mjs'), GA = await lib('lib/ghost-alerts.mjs'), { scanStatus } = await lib('lib/fleet-scan.mjs'), FS = await lib('bin/fleet-serve.mjs');
const T0 = 1800000000, SECRET = 'pay the acme-web invoice';

// ── did it begin to wait since the last look ────────────────────────────────
const live = { since: T0, gap: false, long: false }, gap = { ...live, gap: true };
is('what was not there at the last look: by its date, the very second of the look included', [false, true, true], [T0 - 1, T0, T0 + 5].map(ts => PS.beganSince(ts, live)));
is('what waited then too: only after a gap, and only when its record is of a later wait', [false, false, false, true], [[T0 + 50, live, T0], [T0, gap, T0], [T0 + 10, gap, T0], [T0 + 11, gap, T0]].map(a => PS.beganSince(...a)));
is('with no date, or with no last look, nothing says so', [false, false, false, false], [[undefined, gap], [NaN, gap], [0, { ...gap, since: 0 }], [T0, null]].map(a => PS.beganSince(...a)));

// ── when each machine was last read ─────────────────────────────────────────
{ const L = PS.createLooks(), at = (h, t) => { const l = L.last(h, t); return l && [l.since - T0, l.gap, l.long]; };
  is('a machine never read has no last look', [null, null], [at('', T0), at('vm', T0)]);
  L.read('', T0); L.read('vm', T0);
  is('three seconds later there is one, and no gap', [[0, false, false], [0, false, false]], [at('', T0 + 3), at('vm', T0 + 3)]);
  is('a minute without a look is a gap for a paired machine, and not for this one, which slept', [[0, false, false], [0, true, false], [0, false, false]], [at('vm', T0 + 60), at('vm', T0 + 61), at('', T0 + 7200)]);
  L.silent('vm'); L.silent('new'); const away = [at('vm', T0 + 6), at('new', T0 + 6)]; L.read('vm', T0 + 6);
  is('one that gave no answer comes after a gap, once, and one never read is still not known', [[[0, true, false], null], [6, false, false]], [away, at('vm', T0 + 9)]);
  L.resume(T0 + 5);
  is('so does everything after a restart, and a clock that was set back does not hide it', [[0, true, false], [5, true, false], [0, true, true]], [at('', T0 + 8), at('vm', T0 + 8), at('', T0 + 601)]);
  L.only(new Set(['desk'])); is('a machine no longer paired is forgotten, and this one never', [[0, true, false], null], [at('', T0 + 8), at('vm', T0 + 8)]); }
is('after a long gap an answer and a switched account are old, and all that waits is not', [true, true, false, false, false, false, false],
   [{ kind: 'answer' }, { kind: 'account' }, { kind: 'account', orgStopped: '/work' }, { kind: 'needs-you' }, { kind: 'waiting' }, { kind: 'permission' }, { kind: 'disk' }].map(PS.passes));
is('the machine an event is about, whatever kind it is', ['', 'vm', 'vm', '', 'vm', '', 'vm', '', 'vm', ''], [{ sock: 'cf-x' }, { host: 'vm', sock: 'vm/cf-x' }, { secret: true, id: 'vm/1' }, { secret: true, id: '/1' }, { orgStopped: 'vm/work' }, { orgStopped: '/work' },
   { login: true, sock: 'vm/cf-x' }, { login: true, sock: 'cf-x' }, { disk: 'vm/a/b', host: 'My VM' }, { disk: '/a/b', host: 'This Mac' }].map(PS.hostOf));

// ── the rules that read it ──────────────────────────────────────────────────
{ const row = (slot, status, ts, more = {}) => ({ sock: 'cf-x', slot, status, ts, ...more }), names = (e) => e.map(x => `${x.kind} ${x.session}`);
  const fresh = (rows, last, before = []) => { const state = new Map(); FS.pushEvents(before, { state }); return names(FS.pushEvents(rows, { state, last: () => last })); };
  is('a session first seen already waiting rings by its date', [['needs-you a'], [], []], [fresh([row('a', 'need-you', T0)], live), fresh([row('b', 'need-you', T0 - 1)], live), fresh([row('c', 'need-you', T0)], null)]);
  is('one first seen with its turn over does not: that date can be a reminder\'s', [], fresh([row('d', 'ready', T0 + 5)], gap));
  is('one that waited before rings for a later wait after a gap, and as ever for none without one', [['needs-you e'], [], []], [fresh([row('e', 'need-you', T0 + 90)], gap, [row('e', 'need-you', T0)]), fresh([row('f', 'need-you', T0)], gap, [row('f', 'need-you', T0)]), fresh([row('g', 'need-you', T0 + 90)], live, [row('g', 'need-you', T0)])]);
  is('...a reminder a minute into the same wait is none', [[], ['needs-you l']], [fresh([row('k', 'need-you', T0 + 62, { began: T0 })], gap, [row('k', 'need-you', T0)]), fresh([row('l', 'need-you', T0 + 99, { began: T0 + 90 })], gap, [row('l', 'need-you', T0 + 62, { began: T0 })])]);
  const state = new Map(), t = (r) => names(FS.pushEvents(r, { state, last: () => gap }));
  t([row('h', 'need-you', T0)]); t([row('h', 'need-you', T0 + 90)]);
  is('...the date of the last one counts, and not of the first', [], t([row('h', 'need-you', T0 + 95)]));
  is('a session of a paired machine goes by that machine\'s last look', ['needs-you i'], names(FS.pushEvents([row('i', 'need-you', T0, { host: 'vm' }), row('j', 'need-you', T0)], { state: new Map(), last: h => (h === 'vm' ? live : null) }))); }
{ const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-ps-')), at = Date.now() - 62000, s = (ms) => Math.floor(ms / 1000);
  const seen = (more, mod = {}) => { fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ sock: 'cf-x', slot: 'a', status: 'ready', ts: s(at) + 62, source: 'mod', state: 'need-you', mod: { pid: process.pid, hb: Date.now(), at, ...mod }, ...more })); const [r] = scanStatus([dir]); return [r.status, r.ts - s(at), r.began === undefined ? null : r.began - s(at)]; };
  is('the record says when the dialog came up, and a reminder does not change it', ['need-you', 62, 0], seen());
  is('...said only of what waits, by a mod that is still there, and never later than the record', [['working', 62, null], ['ready', 62, null], ['need-you', 62, null], ['need-you', 62, null]],
     [seen({ state: 'working' }), seen({}, { hb: at - 1e6 }), seen({}, { at: Date.now() + 1e6 }), seen({}, { at: undefined })]);
  fs.rmSync(dir, { recursive: true }); }
{ const item = (sock, key, since) => ({ sock, key, state: 'question', since: since * 1000, project: 'x' }), run = (rows, seen, last) => FS.waitingEvents({ rows, socks: new Set(rows.map(r => r.sock)) }, seen, undefined, () => last).map(e => e.sock);
  is('a lead first seen with an item rings by the item\'s date', [['cf-a'], [], []], [run([item('cf-a', 'k', T0)], new Map(), live), run([item('cf-a', 'k', T0 - 1)], new Map(), live), run([item('cf-a', 'k', T0)], new Map(), null)]);
  is('...and a lead that was there by what is new, whatever its date', [['cf-a'], []], [run([item('cf-a', 'k', T0 - 9), item('cf-a', 'l', T0 - 9)], new Map([['cf-a', new Set(['k'])]]), gap), run([item('cf-a', 'k', T0 + 9)], new Map([['cf-a', new Set(['k'])]]), gap)]); }
{ const ev = { kind: 'needs-you', sock: 'cf-x', session: 'a' }, held = [{ ev, at: T0 }, { ev: { ...ev, session: 'b', missed: true }, at: T0 }], step = (status) => FS.holdStep(held, { events: [], here: false, now: T0 + 60, hold: 600, readAt: T0 + 30, status: () => status }).send.map(e => e.session);
  is('a poll drops what the desk holds, but for what a gap found; an answer drops both', [['b'], []], [step('need-you'), step('working')]); }
{ const item = (sock, profile) => ({ sock, profile, kind: 'account', status: 'needs-login', session: 's', project: 'x', server: 'Claude account' }), all = [item('cf-x', 'work'), item('vm/cf-y', 'work')], seen = new Set();
  const n = [FS.loginEventsFrom(all, seen).length, FS.loginEventsFrom([], seen, undefined, { keep: k => k.startsWith('vm/') }).length, FS.loginEventsFrom(all, seen).map(e => e.sock)];
  is('a sign-in on a machine that said nothing has not been taken care of, and one that is gone has', [2, 0, ['cf-x']], n); }
{ const r = (host_key, id) => ({ host_key, id, expires: Date.now() + 1e6 }); FS.secretPushEvents([r('', '1'), r('vm', '2')]); FS.secretPushEvents([], new Set(['vm']));
  const live2 = FS.pushResolved({ secret: true, id: 'vm/2' }), again = FS.secretPushEvents([r('', '1'), r('vm', '2')]).map(e => e.id);
  is('a secret asked for on a machine that said nothing still waits, and is not new when it is back', [false, ['/1']], [live2, again]); }

// ── what a paired machine says ──────────────────────────────────────────────
{ const shown = [{ sock: 'cf-x', name: 'x' }], rows = [{ sock: 'cf-x', slot: 'a', status: 'need-you', ts: T0 - 40 }, { sock: 'cf-x', slot: 'b', status: 'ready', ts: T0 - 40 }, { sock: 'cf-x', slot: 'c', status: 'need-you', ts: T0 + 9 }];
  const held = { rows: [{ sock: 'cf-x', key: 'k', state: 'question', since: (T0 - 70) * 1000 + 400 }], socks: new Set(['cf-x']) }, out = PP.outgoing({ rows, shown, held, now: T0 }), old = PP.outgoing({ rows, shown, held });
  is('how long something waits goes in seconds, for a session that needs him and for each item', [[40, undefined, 0], [69]], [out.sessions.map(s => s.ago), out.leads[0].ago]);
  const back = (j, t = T0 + 500) => { const r = PP.incoming(JSON.parse(JSON.stringify(j)), 'vm', t); return [r.rows.map(x => x.ts ?? null), r.held.rows.map(x => x.since ?? null)]; };
  is('...from when it began, and not from the last reminder', 100, PP.outgoing({ rows: [{ ...rows[0], began: T0 - 100 }], shown, held, now: T0 }).sessions[0].ago);
  is('...and is a time by the clock of the one that asked', [[T0 + 460, null, T0 + 500], [(T0 + 431) * 1000]], back(out));
  is('a machine that does not say it, or says anything else, gives no date', [[null, null, null], [null]], back(old));
  is('...so nothing of it is news at first sight', [[null], [null], [null], [null]], ['4', -1, 1.5, null].map(ago => back({ sessions: [{ project: 'x', sock: 'cf-x', slot: 'a', status: 'need-you', ago }] })[0]));
  is('...and its items count one by one', [[(T0 + 495) * 1000, null, null]], [back({ leads: [{ project: 'x', sock: 'cf-x', items: ['k', 'l', 'm'], ago: [5, 'x'] }] })[1]]); }

// ── the file ────────────────────────────────────────────────────────────────
const mk = () => { const asks = new Map(), k = { maps: { looked: new Map(), sessions: new Map(), sizes: new Map() }, sets: { logins: new Set() }, lists: { leads: new Map() }, all: asks, events: { held: [], left: [] },
  asks: (h) => { if (!asks.has(h)) asks.set(h, { seen: new Map(), wait: new Map() }); return asks.get(h); } }; return k; };
const dump = (k) => JSON.stringify([Object.values(k.maps).map(m => [...m]), [...k.sets.logins], [...k.lists.leads].map(([a, s]) => [a, [...s]]), [...k.all].map(([h, a]) => [h, !!a.seen.primed, [...a.seen], [...a.wait]])]);
const name = (e) => `d-${e.length}`, find = (d) => ({ 'd-5': 'apns:', 'd-6': 'https:' })[d];
const EV = { kind: 'needs-you', project: 'x', session: 'a', sock: 'cf-x' };
const full = mk(); { const { maps, sets, lists } = full;
  maps.looked.set('', T0).set('vm', T0 - 4); maps.sessions.set('cf-x/a', 'need-you'); maps.sizes.set('/f/x.undelivered', 12); sets.logins.add('account-profile:work'); lists.leads.set('cf-x', new Set(['s:1'])).set('cf-y', new Set());
  full.asks('').seen.set('cf-x/a', 'f1').primed = true; full.asks('vm').wait.set('vm/cf-x/w', { ev: { ...EV, kind: 'permission', tool: 'command', permission: true }, at: T0 - 5 });
  full.events = { held: [{ ev: { ...EV, missed: true }, at: T0 - 100 }], left: [{ ev: { ...EV, host: 'vm' }, at: T0 - 20, endpoint: 'apns:' }] }; }
const text = JSON.stringify(PS.pack({ ...full, hosts: ['', 'vm'] }, name));
{ const to = mk(), got = PS.unpack(text, to, { t: T0, device: find });
  is('what is written comes back as it was', [true, full.events, false], [dump(to) === dump(full), got.events, got.long]);
  const more = PS.unpack(text, mk(), { t: T0 + 700, device: find });
  is('time stood still for what waited to be sent, and the gap was a long one', [T0 + 600, T0 + 680, true], [more.events.held[0].at, more.events.left[0].at, more.long]);
  is('...and never runs ahead', T0 + 700, PS.unpack(text.replace(`"at":${T0 - 100}`, `"at":${T0 + 50}`), mk(), { t: T0 + 700, device: find }).events.held[0].at);
  is('a device goes by its name in the file, and what was left for one that is gone goes with it', [false, 0, 1], [text.includes('apns:'), ...((g) => [g.events.left.length, g.events.held.length])(PS.unpack(text, mk(), { t: T0, device: () => undefined }))]); }
{ const only = (ev) => { const p = JSON.parse(JSON.stringify(PS.pack({ ...mk(), hosts: [], events: { held: [{ ev, at: T0 }] } }, name))); return [p.events.held[0].ev, PS.unpack(JSON.stringify(p), { ...mk(), events: { held: [] } }, { t: T0, device: find }).events.held[0]?.ev]; };
  is('so does an event that is for one device alone, and a ghost\'s request', [[{ ...EV, only: 'd-6' }, { ...EV, only: 'https:' }], ['d-5', 'apns:']], [only({ ...EV, only: 'https:' }), only({ ...EV, ask: { request: 'r', what: 'ask', ghost: 'g', at: 5, only: 'apns:' } }).map(e => e.ask.only)]); }
{ const all = { ...EV, note: SECRET, cwd: SECRET, undelivered: true, host: 'vm', addr: 'x@vm', ghost: true, told: true, server: 'acme-mcp', login: true, account: { event: 'switched', profile: 'work', to: 'b', pct: 9, needs_login: ['c', 5], why: SECRET, email: 'x' }, items: [{ kind: 'worktree', project: 'x', name: 'w', bytes: 5, note: SECRET }, 7], ask: { request: 'r', what: 'hold', ghost: 'g', at: 5, label: SECRET }, request: { request: 'r', host: 'vm', at: 5, label: SECRET } };
  const t = PS.tidyEvent(all);
  is('an event is written field by field: nothing anybody wrote is in it', [false, false, ['c'], [{ kind: 'worktree', project: 'x', name: 'w', bytes: 5 }]], [JSON.stringify(t).includes('invoice'), 'email' in t.account, t.account.needs_login, t.items]);
  const { note, cwd, ...rest } = all; is('...and nothing it is sent by is lost', Object.keys(rest).sort(), Object.keys(t).sort());
  is('one with no kind is no event', [null, null, null], [null, 'x', { project: 'x' }].map(PS.tidyEvent)); }
{ const k = mk(), to = mk(), look = (m, ids, t) => PP.toldEvents([{ key: 'vm', told: ids.map(id => ({ id })) }], m.maps.told, { now: t, last: () => gap }).length; k.maps.told = new Map(); to.maps.told = new Map();
  const n = look(k, ['a'], T0); PS.unpack(JSON.stringify(PS.pack({ ...k, hosts: [] }, name)), to, { t: T0 + 30, device: find });
  is('what a ghost learned and was rung for is not new when the file is read, and what it was told meanwhile is, once', [1, 1, 0], [n, look(to, ['a', 'b'], T0 + 30), look(to, ['a', 'b'], T0 + 33)]); }
{ const k = mk(); for (let i = 0; i < 900; i++) k.sets.logins.add(`l${i}`); const s = PS.pack({ ...k, hosts: [] }, name).sets.logins; is('of marks that are never taken back the newest are kept', [500, 'l899'], [s.length, s.at(-1)]); }
{ const j = JSON.parse(text), bad = (f) => { const c = JSON.parse(text); f(c); return JSON.stringify(c); };
  const why = (t) => { const to = mk(); to.maps.sessions.set('kept', 'x'); const was = dump(to); try { PS.unpack(t, to, { t: T0, device: find }); return 'read'; } catch (e) { return dump(to) === was ? e.message : 'HALF OF IT WAS TAKEN'; } };
  is('a file that is torn, empty, no object, or of another version says so and changes nothing', ['it is not whole', 'it is not whole', 'it is not one of these files', 'it is not one of these files', 'it is from another version (2)', 'it is from another version (unknown)'],
     [text.slice(0, 90), '', '[]', 'null', bad((c) => { c.v = 2; }), '{}'].map(why));
  is('...without a word of what is in it', false, /cf-x|need-you/.test(why(`{"v":1,"maps":{"sessions":[["cf-x/a",need-you`)));
  const P = 'part of it is not what this version writes';
  is('so does one with a part that is not what is written', Array(12).fill(P), [(c) => { c.maps.sessions = 'x'; }, (c) => { c.maps.sessions[0][1] = { a: 1 }; }, (c) => { c.maps.sessions[0] = ['a']; }, (c) => { c.maps.looked[0][1] = 'x'; }, (c) => { c.sets.logins = [5]; }, (c) => { c.lists.leads[0][1] = 'x'; }, (c) => { c.lists.leads[0][1] = [7]; },
     (c) => { c.asks = [null]; }, (c) => { c.asks[0].seen = [['a', 5]]; }, (c) => { c.asks[1].wait = [{ k: 'a' }]; }, (c) => { c.events.held[0].at = 'x'; }, (c) => { c.events.held[0].ev = {}; }].map(f => why(bad(f))));
  delete j.sets; delete j.asks; delete j.events; delete j.lists; is('one that has fewer names than this version is read, and those are empty', 'read', why(JSON.stringify(j))); }
{ const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-ps-')), f = path.join(d, 'x.json'); fs.writeFileSync(f, 'old', { mode: 0o644 }); PS.save(f, 'new');
  is('it is written whole, beside the old one, and for this account alone', ['new', '600', ['x.json']], [fs.readFileSync(f, 'utf8'), (fs.statSync(f).mode & 0o777).toString(8), fs.readdirSync(d)]); fs.rmSync(d, { recursive: true }); }
{ const L = GA.createLook(), M = GA.createLook(), r = (id, at) => ({ request: id, what: 'ask', ghost: 'g', at, host: '' }); L.next([r('a', T0 - 5000)], { now: T0, hosts: [''] });
  for (const k of ['seen', 'known']) for (const v of L[k]) M[k].add(v);
  is('a ghost\'s request from a long gap is news to a look that knows the one before', ['b'], M.next([r('a', T0 - 5000), r('b', T0 + 1)], { now: T0 + 5000, hosts: [''] }).map(x => x.request)); }
