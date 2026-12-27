#!/usr/bin/env node
// test/helpers/paired-push-check.mjs — the rules by which a phone rings for a paired machine's sessions
// (lib/paired-push.mjs, and pushEvents/waitingEvents over its rows), with no server:
//
//     node test/helpers/paired-push-check.mjs [root]     one "name <US> want <US> got" row each
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const is = (name, want, got) => console.log([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));
const tried = (f) => { try { return f(); } catch (e) { return String(e); } };
const PP = await import(pathToFileURL(path.join(ROOT, 'lib', 'paired-push.mjs')).href);
const [SC, PA, PR] = await Promise.all(['fleet-scan', 'permission-asks', 'projects'].map(n => import(pathToFileURL(path.join(ROOT, 'lib', `${n}.mjs`)).href)));
const FS = await import(pathToFileURL(path.join(ROOT, 'bin', 'fleet-serve.mjs')).href);

// ── what goes ───────────────────────────────────────────────────────────────
const shown = [{ sock: 'cf-toolbox', name: 'toolbox' }, { sock: 'cf-ghosts', name: 'ghosts' }];
const row = (sock, slot, status = 'ready', more = {}) => ({ sock, slot, status, ts: 5, ...more });
const item = (sock, key, state = 'waiting') => ({ sock, key, state, project: 'x', text: 'pay it', plain: 'why' });
const out = PP.outgoing({ rows: [row('cf-toolbox', 'api-2', 'ready', { turn: 'resumed' }), row('cf-ghosts', 'amber-otter'), row('cf-private', 'tax-run')], shown, ghostSock: 'cf-ghosts',
  held: { rows: [item('cf-toolbox', 's:1'), item('cf-toolbox', 's:2', 'later'), item('cf-private', 's:3')], socks: new Set(['cf-toolbox', 'cf-private']) },
  asks: [{ sock: 'cf-toolbox', session: 'api-2', prompt: { fingerprint: 'f', tool: 'Bash', command: 'rm x' }, line: 'rm x', lead: 'landed' }, { sock: 'cf-private', session: 'tax-run', prompt: { fingerprint: 'g' } }] });
is('a session goes as four fields, its turn when it has one, and whether it is a ghost', [{ project: 'toolbox', sock: 'cf-toolbox', slot: 'api-2', status: 'ready', turn: 'resumed' }, { project: 'ghosts', sock: 'cf-ghosts', slot: 'amber-otter', status: 'ready', ghost: true }], out.sessions);
is('only what waits on him goes of a lead\'s items', [['cf-toolbox', 1]], out.leads.map(l => [l.sock, l.items.length]));
is('a dialog goes as where, a digest and whether its lead knows', [['id', 'lead', 'project', 'slot', 'sock'], 'landed'], [Object.keys(out.asks[0]).sort(), out.asks[0].lead]);
is('nothing of a project that is not shown', false, /private|tax-run/.test(JSON.stringify(out)) || out.asks.length !== 1);
is('...nor of what is asked', false, /pay it|why|rm x|Bash|s:1/.test(JSON.stringify(out)));
is('a lead with nothing waiting is there, or its first item would be a first sight', [[]], PP.outgoing({ shown, held: { rows: [], socks: new Set(['cf-toolbox']) } })?.leads.map(l => l.items));
const told = [{ slug: 'amber-otter', id: 'd1' }], G = { shown, ghostSock: 'cf-ghosts', told };
is('a morning summary goes as which ghost and a digest, and only where the ghosts are shared', [[['id', 'project', 'slot', 'sock'], 'amber-otter', true], null, false],
   [((r) => [Object.keys(r).sort(), r.slot, r.id !== 'd1' && /^[A-Za-z0-9_-]{16}$/.test(r.id)])(PP.outgoing(G).told[0]), PP.outgoing({ ...G, shown: shown.slice(0, 1) }), 'told' in out]);
is('nothing to say is no list at all, and all private is the same', [null, null], [PP.outgoing({ shown }), PP.outgoing({ shown: [], rows: [row('cf-private', 'tax-run')] })]);
is('the lists end somewhere', [PP.MOST.sessions, PP.MOST.leads, PP.MOST.items, PP.MOST.asks], ((o) => [o.sessions.length, o.leads.length, o.leads[0].items.length, o.asks.length])(PP.outgoing({
  shown: Array.from({ length: 900 }, (_, k) => ({ sock: `cf-${k}`, name: `p${k}` })), rows: Array.from({ length: 900 }, (_, k) => row(`cf-${k}`, 's')), held: { socks: new Set(Array.from({ length: 900 }, (_, k) => `cf-${k}`)), rows: Array.from({ length: 900 }, (_, k) => item('cf-0', `k${k}`)) },
  asks: Array.from({ length: 900 }, (_, k) => ({ sock: `cf-${k}`, session: 's', prompt: { fingerprint: 'f' } })) })));

// ── what comes in ───────────────────────────────────────────────────────────
const S = { project: 'toolbox', sock: 'cf-toolbox', slot: 'api-2', status: 'need-you' }, one = (j) => PP.incoming(j, 'vm');
is('a row is named with its machine, and its socket can stand for none here', [{ host: 'vm', sock: 'vm/cf-toolbox', project: 'toolbox on vm', addr: 'toolbox@vm', slot: 'api-2', status: 'need-you' }], one({ sessions: [{ ...S, note: 'x', host: 'laptop' }] }).rows);
is('one that is not exactly a session is dropped', [], tried(() => one({ sessions: [null, 7, 'x', {}, { ...S, sock: '../cf-x' }, { ...S, sock: 5 }, { ...S, slot: '' }, { ...S, slot: 'a\nb' }, { ...S, project: 'x'.repeat(101) }, { ...S, status: 'need you' }, { ...S, status: undefined }] }).rows));
is('a turn or a ghost it does not know is left out, and the row kept', [{ turn: 'resumed', ghost: true }, {}], one({ sessions: [{ ...S, turn: 'resumed', ghost: true }, { ...S, turn: 'x', ghost: 'yes' }] }).rows.map(({ turn, ghost }) => ({ turn, ghost })));
const lead = (items) => ({ project: 'toolbox', sock: 'cf-toolbox', items });
is('an item is its digest or nothing', [['k1'], 1], ((h) => [h.rows.map(r => r.key), h.socks.size])(one({ leads: [lead(['k1', 'a b', 5, null])] }).held));
is('a lead without a list is no lead', 0, one({ leads: [{ ...lead(), items: 'k1' }, { ...lead(['k']), project: 7 }] }).held.socks.size);
is('a dialog has a place and a digest, and a word about its lead that is known or none', [['d1', 'landed'], ['d2', '']], one({ asks: [{ ...S, id: 'd1', lead: 'landed' }, { ...S, id: 'd2', lead: 'maybe' }, { ...S, id: 'a b' }, { ...S, id: 'd3', slot: 4 }] }).asks.map(a => [a.prompt.fingerprint, a.lead]));
is('a summary has a place and a digest or is dropped', [['amber-otter', 'd1', 'ghosts@vm']], one({ told: [{ project: 'ghosts', sock: 'cf-ghosts', slot: 'amber-otter', id: 'd1' }, { project: 'ghosts', sock: 'cf-ghosts', slot: 'amber-otter', id: 'a b' }, { sock: 'cf-ghosts', slot: 'x', id: 'd2' }, null] }).told.map(r => [r.session, r.id, r.addr]));
is('a longer list than any machine sends is cut', [PP.MOST.sessions, PP.MOST.items, PP.MOST.asks], ((r) => [r.rows.length, r.held.rows.length, r.asks.length])(one({ sessions: Array(900).fill(S), leads: [lead(Array(900).fill('k'))], asks: Array(900).fill({ ...S, id: 'd' }) })));
is('a machine of an older version says none of it, and that is no error', [0, 0, 0, 0], [undefined, null, 'x', {}].map(j => tried(() => { const r = one(j); return r.rows.length + r.asks.length + r.held.rows.length + r.held.socks.size; })));

// ── NOT READ IS NOT NOTHING ─────────────────────────────────────────────────
is('of what a machine could not read, only a half that has a name counts', [['push', 'ghosts'], [], [], []], [['push', 'x', 5, 'ghosts'], 'push', undefined, 5].map(v => tried(() => [...PP.cleanUnread(v)])));
{ const d = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'gf-ppc-')), put = (n, v) => fs.writeFileSync(path.join(d, n), v), look = (f, dirs) => { const m = []; f(dirs, e => m.push(e.code)); return m; };
  fs.mkdirSync(path.join(d, 'ok')); put('ok/a.json', '{"sock":'); put('file', 'x'); fs.mkdirSync(path.join(d, 'rec', 'x.json'), { recursive: true });
  is('a folder or a record that is there and cannot be read is told to the one that asked', [['ENOTDIR'], ['EISDIR'], ['ENOTDIR'], ['EISDIR']], [SC.scanStatus, SC.masterRecords].flatMap(f => [look(f, [path.join(d, 'file')]), look(f, [path.join(d, 'rec')])]));
  is('...and one that does not exist, or is being written, is neither', [[], []], [SC.scanStatus, SC.masterRecords].map(f => look(f, [path.join(d, 'none'), path.join(d, 'ok')])));
  is('a project whose setting cannot be read is not shared, and one with no setting is', ['hide', 'hide', 'share'], [PR.pairFor(path.join(d, 'file'), 'cf-x').mode, (fs.mkdirSync(path.join(d, 'ok', 'cf-x.pair')), PR.pairFor(path.join(d, 'ok'), 'cf-x').mode), PR.pairFor(path.join(d, 'ok'), 'cf-y').mode]);
  fs.rmSync(d, { recursive: true }); }
{ const pane = fs.readFileSync(new URL('../fixtures/claude-permission-bash.txt', import.meta.url), 'utf8'), cache = new Map(), projectOf = new Map([['cf-toolbox', 'toolbox']]);
  let reads = 0, fails = false;
  const at = async (t, ts) => (await PA.collectAsks([row('cf-toolbox', 'w1', 'need-you', { ts })], { projectOf, cache, now: t, keep: true, reread: r => PP.goodFor(r.ts, t), capture: async () => { reads++; return fails ? null : pane; } })).length;
  const first = await at(1000, 1000); fails = true; const kept = [await at(1030, 1000), await at(1031, 1000)]; fails = false;
  is('a pane that cannot be read has not closed its dialog', [1, [1, 1]], [first, kept]);
  reads = 0; for (let t = 5000; t < 8600; t += 3) await at(t, 5000);
  is('a dialog that stands for an hour is read 14 times, asked every three seconds', 14, reads);
  reads = 0; await at(8601, 8600); await at(8602, 8602); is('...and at once when its record changes, a second after the last reading too', 2, reads); }

// ── the rules there are, over those rows ────────────────────────────────────
{ const state = new Map(), at = (status, silent) => FS.pushEvents(status ? one({ sessions: [{ ...S, status }] }).rows : [], { state, silent: new Set(silent ? ['vm'] : []) }).map(e => `${e.kind} ${e.project}`);
  is('a first sight is no event, a change is, and standing there is not another', [[], [], ['needs-you toolbox on vm'], []], [at('need-you'), at('working'), at('need-you'), at('need-you')]);
  is('a machine that says nothing keeps its last word: what stood there is not new when it is back, and what changed is', [[], [], [], [], ['needs-you toolbox on vm']], [at('', true), at('need-you'), at('working'), at('', true), at('need-you')]);
  is('...and a session it says is gone has a first sight again', [[], [], []], [at('working'), at(''), at('need-you')]); }
{ const seen = new Map(), at = (items, silent) => { const h = one({ leads: items ? [lead(items)] : [] }).held; return FS.waitingEvents(h, seen, new Set(silent ? ['vm'] : [])).map(e => `${e.kind} ${e.project} ${e.addr}`); };
  is('a lead\'s first list is no event, and a new item in it is', [[], ['waiting toolbox on vm toolbox@vm'], []], [at(['a']), at(['a', 'b']), at(['a', 'b'])]);
  is('...also the first it ever has, and one that came while the machine was away', [[], ['waiting toolbox on vm toolbox@vm']], [at(null, true), at(['a', 'b', 'c'])]); }
is('a paired ghost is no worker, even when its machine is silent by then', [false, true], [{ ghost: true }, {}].map(m => FS.isWorkerEvent({ kind: 'answer', sock: 'vm/cf-ghosts', session: 'amber-otter', ...m }, () => true)));

{ const seen = new Map(), row = (id) => ({ project: 'ghosts', sock: 'cf-ghosts', slot: 'amber-otter', id }), T = (ids, t, last = {}) => PP.toldEvents(ids ? [{ key: 'vm', told: one({ told: ids.map(row) }).told }] : [], seen, { now: t, last: () => last });
  const ev = { kind: 'answer', host: 'vm', sock: 'vm/cf-ghosts', project: 'ghosts on vm', addr: 'ghosts@vm', session: 'amber-otter', ghost: true, told: true }, kept = () => JSON.stringify([...seen]);
  is('what a ghost there learned rings once as its answer, and what was told before the first look does not', [[], [ev], []], [T(['d1'], 0, null), T(['d1', 'd2'], 3), T(['d1', 'd2'], 6)]);
  is('...not again after an answer that lacks it, nor after none', [[], [], []], [T([], 9), T(null, 12), T(['d1', 'd2'], 18)]);
  is('...and one told while the machine was away rings when it is back', [[], [ev]], [T(null, 21), T(['d2', 'd3'], 24)]);
  const was = kept(); T(['d2', 'd3'], 27);
  is('a look that finds nothing new changes nothing of what is kept', was, kept());
  const both = new Map(), of = (...keys) => PP.toldEvents(keys.map(key => ({ key, told: [{ host: key, id: 'same' }] })), both, { now: 0, last: () => ({}) }).map(e => e.host);
  is('one of this machine and one of another are two, whatever their digests', [[''], ['vm'], []], [of(''), of('', 'vm'), of('', 'vm')]);
  is('one that is named for long, by a clock that was set back, is still the same', [[], []], [30, 33].map(t => T(['d3'], t + 3 * PP.TOLD_S)));
  T([], 36 + 3 * PP.TOLD_S); is('what is off the list for long is not kept', 0, seen.size); }

// ── who rings ───────────────────────────────────────────────────────────────
is('two are one phone by the app\'s token, or by the address when one of them has no app', [true, false, true, false, false],
   [[{ app: 'a', from: '' }, { app: 'a', from: 'f' }], [{ app: 'a', from: 'f' }, { app: 'b', from: 'f' }], [{ app: '', from: 'f' }, { app: 'b', from: 'f' }], [{ app: '', from: 'f' }, { app: '', from: 'g' }], [{ app: '', from: '' }, { app: '', from: '' }]].map(([a, b]) => PP.sameDevice(a, b)));
is('an address goes as a mark, and none as none', [true, '', false], [/^[A-Za-z0-9_-]{16}$/.test(PP.deviceMark('100.64.0.9')), PP.deviceMark(''), PP.deviceMark('100.64.0.9') === PP.deviceMark('100.64.0.1')]);
is('a device named with neither is not one, and its switch is on only when it says so', [{ app: 'a1', from: '', workers: false }], PP.cleanDevices([{ workers: true }, { app: 'a b', from: 5 }, { app: 'a1', from: null, workers: 'yes' }, null]));
is('...forty at most', PP.MOST.devices, PP.cleanDevices(Array(900).fill({ app: 'a1' })).length);
const l = (at, k) => ({ ev: k, endpoint: 'e', at }), re = (left, t, covered, done = [], silent = false) => { const r = PP.recheck(left, { now: t, covered: x => (silent ? null : covered.includes(x.ev)), done: x => done.includes(x.ev) }); return [r.left.map(x => x.ev), r.send.map(x => x.ev)]; };
is('what was left to the other machine stays there while it names the phone, and comes back when it does not', [['a'], ['b']], re([l(100, 'a'), l(100, 'b')], 110, ['a']));
is('...not when it is answered by then, and not after two minutes', [[], []], re([l(100, 'a'), l(0, 'b')], 121, [], ['a']));
is('a machine that misses an answer rings nothing twice, and one still silent after two minutes is not trusted', [[['a'], []], [[], ['a']], [[], []]],
   [re([l(100, 'a')], 220, [], [], true), re([l(100, 'a')], 221, [], [], true), re([l(100, 'a')], 221, [], ['a'], true)]);
process.exit(0);
