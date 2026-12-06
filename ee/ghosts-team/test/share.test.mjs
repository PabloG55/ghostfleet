// Sharing a ghost as a COPY, end to end: the REAL Team server (index.mjs, spaces mode, real mode,
// the real spaces.mjs relay and share.mjs), two people signed in by passkey, and a space each that
// is the REAL gate (ee/ghosts-team/space/gate.mjs) in front of the REAL lib/ghosts.mjs, automations
// engine and files in a scratch HOME (helpers/share-space.mjs: fleet-serve's Ghosts route, with only
// a session's start written down instead of run). Alice makes a ghost; Bob gets the copy.
//
// The rows are the brief's, in order, and they share one company: each reads the state the rows
// before it left. What each one holds is in its name. The second Team server, at the end, is the
// "never across Team servers" row.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { spacesServer } from '../../team/test/helpers/spaces-rig.mjs';
import { createGate } from '../space/gate.mjs';
import { guardOf, COMPUTER_FILE, SCREEN_FILE, readComputer, readScreen, computerOf, screenOf } from '../../../lib/ghost-guard.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SPACE = fileURLToPath(new URL('./helpers/share-space.mjs', import.meta.url));
const listen = (srv, ...a) => new Promise((r) => srv.listen(...a, r));
const DAY = 86400 * 1000;
// A new ghost's switches, every one asking first: what a copy must start with. The screen's three
// are the same kind of switch, for a press on a Windows app instead of a tool call.
const NEW_SWITCHES = guardOf({}).switches, NEW_SCREEN = guardOf({}).screen;
const cleanups = [];
const T = { after: (fn) => cleanups.push(fn) };
after(async () => { for (const fn of cleanups.reverse()) { try { await fn(); } catch {} } });

// ── a space: a child process with the real lib/ghosts.mjs, behind the real gate ────────────────
async function space(dir, id, logins, seen) {
  const home = path.join(dir, 'home'), memory = path.join(dir, 'memory');
  fs.mkdirSync(path.join(home, '.config', 'ghostfleet'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'ghostfleet', 'automations.enabled'), 'on\n');
  fs.cpSync(path.join(ROOT, 'test/fixtures/memory/linux-host'), memory, { recursive: true });
  const env = { ...process.env, HOME: home, TMUX_TMPDIR: dir, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', SHELL: '/bin/sh', ENV: '',
    GHOSTFLEET_SERVE_CONFIG: path.join(dir, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(dir, 'serve-audit.jsonl'), DISABLE_AUTOUPDATER: '1' };
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete env[k];
  delete env.CLAUDE_CONFIG_DIR; delete env.GHOSTFLEET_SECRET_KEYCHAIN;
  Object.assign(env, { CLAUDE_FLEET_GHOSTS_HOME: path.join(home, 'ghosts'), CLAUDE_FLEET_GHOSTS_PROFILE: 'work', GHOSTFLEET_SECRET_FILE_KEY: '1',
    CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_MEMORY_ROOT: memory });
  const child = spawn(process.execPath, [SPACE], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; child.stderr.on('data', (d) => { err += d; });
  const port = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => { out += d; const m = /\{"port":(\d+)\}/.exec(out); if (m) resolve(Number(m[1])); });
    child.once('exit', (c) => reject(new Error(`space ${id} exited ${c}: ${err}`)));
  });
  cleanups.push(async () => { if (child.exitCode === null) { const e = once(child, 'exit'); child.kill('SIGTERM'); await e; } });
  const gateToken = crypto.randomBytes(32).toString('hex');
  const gate = createGate({ token: gateToken, upstreamPort: () => port,
    login: { status: async () => logins.get(id) || { state: 'connected', account: `${id}@acme.example` }, start: async () => ({}), code: async () => ({}) },
    usage: async () => ({ days: {}, lastTurnAt: null }) });
  const srv = http.createServer((req, res) => { seen.push({ space: id, method: req.method, url: req.url }); gate.handle(req, res); });
  await listen(srv, 0, '127.0.0.1');
  cleanups.push(() => new Promise((r) => srv.close(r)));
  return { home, memory, gateToken, gate: srv, ghosts: path.join(home, 'ghosts') };
}

// The provisioner's socket protocol (provisioner/client.mjs), whose create makes a space above.
async function provisioner() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir().length < 60 ? os.tmpdir() : '/tmp', 'gfs-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const socket = path.join(dir, 'p.sock'), tokenFile = path.join(dir, 'p.token');
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  const spaces = new Map(), seen = [], logins = new Map();
  const view = (id, s) => ({ id, state: s.state, uid: 20001, gateToken: s.gateToken, archivedAt: null,
    address: s.state === 'running' ? `127.0.0.1:${s.gate.address().port}` : null });
  const srv = http.createServer(async (req, res) => {
    const out = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== `Bearer ${token}`) return out(401, { ok: false });
    const m = /^\/v1\/spaces(?:\/([a-z0-9-]{1,32})(?:\/(create|start|stop|archive|delete))?)?$/.exec(req.url);
    if (!m) return out(404, { ok: false });
    const [, id, verb] = m;
    if (!id) return out(200, { spaces: [...spaces].map(([i, s]) => ({ id: i, state: s.state })) });
    const s = spaces.get(id);
    if (verb === 'create') {
      if (s) return out(409, { ok: false, text: 'exists' });
      const n = { state: 'running', ...await space(path.join(dir, id), id, logins, seen) };
      spaces.set(id, n);
      return out(201, view(id, n));
    }
    if (!s) return out(404, { ok: false, text: 'no such space' });
    if (verb === 'stop' || verb === 'archive') s.state = verb === 'stop' ? 'stopped' : 'archived';
    if (verb === 'start') s.state = 'running';
    out(200, view(id, s));
  });
  await listen(srv, socket);
  cleanups.push(() => new Promise((r) => srv.close(r)));
  return { env: { GFW_PROVISIONER_SOCKET: socket, GFW_PROVISIONER_TOKEN_FILE: tokenFile }, spaces, seen, logins };
}

// A call to a space's gate as the Team server makes one, with that space's token: for the rows
// that ask what a space does with a bundle that did not come from a space.
async function gateCall(sp, p, body) {
  const r = await fetch(`http://127.0.0.1:${sp.gate.address().port}${p}`, { method: 'POST', headers: { Authorization: `Bearer ${sp.gateToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, body: json, text };
}

// ── what the rows read ──────────────────────────────────────────────────────────────────────────
const readJ = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const metaOf = (sp, slug) => readJ(path.join(sp.ghosts, slug, '.ghost.json'));
const ghostsIn = (sp) => { try { return fs.readdirSync(sp.ghosts).filter(n => fs.existsSync(path.join(sp.ghosts, n, '.ghost.json'))).sort(); } catch { return []; } };
function tree(dir) {
  const out = [];
  const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const f = path.join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
    const st = fs.lstatSync(f);
    if (st.isSymbolicLink()) out.push([r, 'LINK']);
    else if (st.isDirectory()) walk(f, r);
    else out.push([r, fs.readFileSync(f, 'utf8')]);
  } };
  if (fs.existsSync(dir)) walk(dir, '');
  return out;
}
const skillsOf = (sp, slug) => tree(path.join(sp.ghosts, slug, '.claude', 'skills'));
const routinesOf = (sp, slug) => {
  const all = readJ(path.join(sp.home, '.config/ghostfleet/automations/automations.json'))?.automations || [];
  const m = metaOf(sp, slug);
  return (m?.routines || []).map(id => all.find(a => a.id === id)).filter(Boolean)
    .map(a => ({ trigger: { mode: a.trigger.mode, at: a.trigger.at, days: a.trigger.days, date: a.trigger.mode === 'once' ? a.trigger.date : undefined },
                 prompt: a.steps[0].prompt, about: a.name.slice(a.name.indexOf(' · ') + 3), session: a.steps[0].session }));
};
const shareable = (g) => ({
  rules: (g?.rules || []).filter(r => r.state === 'on').map(r => ({ id: r.id, words: r.words, rule: r.rule })),
  allows: (g?.allows || []).filter(x => ['http', 'program', 'tool'].includes(x.kind)).map(({ at, from, copied, ...x }) => x),
});
function filesHolding(dir, needle) {
  const hits = [];
  const walk = (d) => { let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) { const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f); else if (e.isFile() && fs.readFileSync(f).includes(needle)) hits.push(f); } };
  walk(dir);
  return hits;
}

function namedUnder(dir, name) {
  const hits = [];
  const walk = (d) => { let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) { const f = path.join(d, e.name); if (e.name === name) hits.push(f); if (e.isDirectory()) walk(f); } };
  walk(dir);
  return hits;
}

// ── the company ─────────────────────────────────────────────────────────────────────────────────
// Things Alice's ghost has that must never reach Bob, each a word found nowhere else.
const NEVER = { notes: 'NOTE-7f3a-ledger-of-alice', heartbeat: 'BEAT-91c2-check-the-queue', file: 'FILE-55e0-in-its-folder',
  login: 'LOGIN-c4d1-claude-credential', chat: 'CHAT-2b8e-what-was-said', secret: 'SECRET-a0f9-kept-in-the-store' };
let s, prov, alice, bob, A, B, offer, copySlug, held;
const RULE = 'a1b2c3d4e5', PROPOSED = 'b1b2b3b4b5', HTTP = 'c1c1c1c1c1', PROG = 'c2c2c2c2c2', TOOL = 'c3c3c3c3c3', HOST = 'c4c4c4c4c4';
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

before(async () => {
  prov = await provisioner();
  s = await spacesServer(T, { preload: true, env: { ...prov.env, TEST_SPACES_REAL: '1' } });
  const b = await s.firstAdmin('bob');
  const inv = await s.invite(b.login, 'alice');
  const a = await s.join(inv.token, 'alice');
  assert.equal(a.status, 200, a.text);
  alice = { login: a.login, auth: a.auth, id: a.body.user.id };
  bob = { login: b.login, auth: b.auth, id: b.body.user.id };
  A = prov.spaces.get(alice.id); B = prov.spaces.get(bob.id);
  assert.ok(A && B, 'a space each');

  // Alice's ghost, made the way the screen makes one, with a routine and a heartbeat.
  const made = await s.call('POST', '/api/ghosts/new', { ghost: { name: 'Steady Heron', color: 'yellow', about: 'Reads the orders queue every morning',
    role: 'You read the acme-api orders queue and write a digest of what changed.' } }, alice.login);
  assert.equal(made.status, 200, made.text);
  const r1 = await s.call('POST', '/api/ghosts/routine-add', { slug: 'steady-heron', routine: { mode: 'days', days: [1, 2, 3, 4, 5], at: '08:30', prompt: 'Follow the orders-digest skill.', about: 'Morning digest' } }, alice.login);
  assert.equal(r1.status, 200, r1.text);
  const r2 = await s.call('POST', '/api/ghosts/routine-add', { slug: 'steady-heron', routine: { mode: 'once', date: '2027-01-04', at: '09:00', prompt: 'Read the year-end orders.' } }, alice.login);
  assert.equal(r2.status, 200, r2.text);
  const hb = await s.call('POST', '/api/ghosts/heartbeat', { slug: 'steady-heron', minutes: 60, text: `Look at the queue. ${NEVER.heartbeat}` }, alice.login);
  assert.equal(hb.status, 200, hb.text);
  const two = await s.call('POST', '/api/ghosts/new', { ghost: { name: 'Amber Otter', color: 'teal', role: 'You keep the billing-svc runbook current.' } }, alice.login);
  assert.equal(two.status, 200, two.text);

  // What the ghost wrote into its own folder over time: two skills, notes, a file, and the
  // rules and allows the owner gave it, with the switches the owner turned off.
  const g = path.join(A.ghosts, 'steady-heron');
  write(path.join(g, '.claude/skills/orders-digest/SKILL.md'), '---\nname: orders-digest\ndescription: Write the morning digest of the orders queue\n---\n\nRead `GET https://api.acme.example/v1/orders`, then fill templates/digest.md.\n');
  write(path.join(g, '.claude/skills/orders-digest/templates/digest.md'), '# Orders, {date}\n\n- new: {new}\n- cancelled: {cancelled}\n');
  write(path.join(g, '.claude/skills/orders-digest/scripts/count.sh'), '#!/bin/sh\njq length "$1"\n');
  write(path.join(g, '.claude/skills/toolbox-search/SKILL.md'), '---\nname: toolbox-search\ndescription: Search the toolbox docs\n---\n\nUse the toolbox search tool.\n');
  fs.appendFileSync(path.join(g, 'CLAUDE.md'), `\n## My own notes\n${NEVER.notes}\n`);
  write(path.join(g, 'notes.md'), NEVER.file);
  write(path.join(A.home, '.claude/.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: NEVER.login } }));
  write(path.join(A.home, '.claude/projects/-ghosts-steady-heron/0001.jsonl'), JSON.stringify({ message: { content: NEVER.chat } }));
  write(path.join(A.home, '.config/ghostfleet/secrets/acme-api.json'), JSON.stringify({ value: NEVER.secret }));
  const m = metaOf(A, 'steady-heron');
  const now = Math.floor(Date.now() / 1000);
  m.guard = { switches: { message: false, data: true, money: false, host: true },
    rules: [{ id: RULE, words: 'ask before deleting an order', at: now, state: 'on', rule: { method: 'DELETE', host: '127.0.0.1:8899', path: '/orders/*' } },
            { id: PROPOSED, words: 'ask before running psql', at: now, state: 'proposed', rule: { program: 'psql' } }],
    allows: [{ id: HTTP, at: now, kind: 'http', method: 'GET', host: 'api.acme.example', path: '/v1/orders', from: 'amber-otter', label: 'orders-digest' },
             { id: PROG, at: now, kind: 'program', program: 'jq' }, { id: TOOL, at: now, kind: 'tool', tool: 'mcp__toolbox__search' },
             { id: HOST, at: now, kind: 'host', host: 'cdn.acme.example' }],
    once: [{ fp: 'f'.repeat(16), at: now }], screen: { issue: false, void: true, unknown: true } };
  m.principal = true;
  m.asks = [{ id: 'd1d1d1d1d1d1', at: now, q: 'Which queue?' }];
  fs.writeFileSync(path.join(g, '.ghost.json'), JSON.stringify(m, null, 2));
  // ...and the two switches that hand a ghost the account's own reach, both on for it: Use this
  // computer and Use the screen. Each is kept beside the ghosts, never in the ghost's own file, in
  // the shape the owner's route writes: the ghost's slug, and the `created` it counts for.
  const reach = { 'steady-heron': { created: m.created, at: now, by: 'local' } };
  for (const f of [COMPUTER_FILE, SCREEN_FILE]) fs.writeFileSync(path.join(A.ghosts, f), `${JSON.stringify(reach, null, 2)}\n`);
});

test('an offer shows the teammate exactly what comes, by name, before anything is made', async () => {
  const look = await s.call('POST', '/api/share/look', { slug: 'steady-heron' }, alice.login);
  assert.equal(look.status, 200, look.text);
  const w = look.body.what;
  assert.deepEqual(w.skills.map(x => x.title).sort(), ['Orders digest', 'Toolbox search'].sort());
  assert.equal(w.routines.length, 2);
  assert.deepEqual(w.rules.map(r => r.id), [RULE], 'only a rule that is on');
  assert.deepEqual(w.allows.map(x => x.id).sort(), [HTTP, PROG, TOOL].sort(), 'only the three kinds a ghost hands on');
  assert.equal(JSON.stringify(look.body).includes('jq length'), false, 'no file text in what the maker sees');
  const sent = await s.call('POST', '/api/share/offer', { slug: 'steady-heron', to: bob.id }, alice.login);
  assert.equal(sent.status, 200, sent.text);
  const inbox = await s.call('GET', '/api/share/offers', undefined, bob.login);
  assert.equal(inbox.body.incoming.length, 1);
  offer = inbox.body.incoming[0];
  // What the Team server holds while the offer is open: the bundle itself, read for its shape below.
  held = readJ(path.join(s.dir, 'offers.json')).offers.find(o => o.id === offer.id).bundle;
  assert.equal(offer.from.id, alice.id);
  assert.deepEqual(offer.what, w);
  assert.equal(JSON.stringify(inbox.body).includes('jq length'), false, 'the offer carries names, never the files');
  assert.equal(ghostsIn(B).length, 0, 'nothing is made in Bob\'s space by an offer');
});

test('accept makes an identical ghost in the recipient\'s space', async () => {
  const r = await s.call('POST', '/api/share/accept', { id: offer.id }, bob.login);
  assert.equal(r.status, 200, r.text);
  copySlug = r.body.ghost.slug;
  assert.equal(copySlug, 'steady-heron');
  const a = metaOf(A, 'steady-heron'), b = metaOf(B, copySlug);
  for (const k of ['name', 'color', 'about', 'role']) assert.equal(b[k], a[k], k);
  assert.deepEqual(skillsOf(B, copySlug), skillsOf(A, 'steady-heron'), 'every skill file, byte for byte');
  assert.deepEqual(routinesOf(B, copySlug).map(({ session, ...x }) => x), routinesOf(A, 'steady-heron').map(({ session, ...x }) => x), 'the same routines');
  assert.ok(routinesOf(B, copySlug).every(x => x.session === copySlug), 'each routine runs the copy');
  assert.deepEqual(shareable(b.guard), shareable({ ...a.guard, rules: a.guard.rules.filter(x => x.id !== PROPOSED), allows: a.guard.allows.filter(x => x.id !== HOST) }),
    'the rules that are on and the allows of the three kinds, exactly');
  assert.deepEqual(lines(path.join(B.home, 'started.jsonl')), [{ slug: copySlug }], 'and its session was started');
});

test('nothing in "never moves" arrives', async () => {
  for (const [what, word] of Object.entries(NEVER)) assert.deepEqual(filesHolding(B.home, word), [], `${what} reached Bob's space`);
  const b = metaOf(B, copySlug);
  assert.equal(b.principal, false);
  assert.equal(b.heartbeat, 0, 'no heartbeat');
  assert.deepEqual([b.asks ?? [], b.holds ?? []], [[], []]);
  assert.equal(fs.existsSync(path.join(B.ghosts, copySlug, 'notes.md')), false);
  assert.equal(fs.existsSync(path.join(B.home, '.claude/.credentials.json')), false, 'no Claude login');
  // What the Team server kept once the offer was answered: the names, never the bundle.
  const kept = readJ(path.join(s.dir, 'offers.json'));
  assert.equal(kept.offers.find(o => o.id === offer.id).bundle, undefined, 'the bundle is dropped once answered');
  assert.equal(JSON.stringify(kept).includes('jq length'), false);
  // The audit of Alice's space stays there.
  assert.equal(lines(path.join(B.home, 'audit.jsonl')).some(x => x.verb === 'ghost_share_out' || x.verb === 'ghost_new'), false);
});

test('nothing else of the maker\'s guard arrives: no Allow once, and no field the copy does not name', async () => {
  const b = metaOf(B, copySlug);
  // A copy carries no field it does not name, so no switch of the maker's can arrive in its file
  // whatever it is called. Use this computer and Use the screen are not kept there at all: the row
  // after next reads them where they are kept.
  assert.deepEqual(b.guard.once ?? [], [], 'no Allow once');
  const allowed = new Set(['name', 'slug', 'color', 'about', 'role', 'principal', 'created', 'madeBy', 'heartbeat', 'heartbeatId', 'routines', 'seq', 'guard', 'copiedFrom', 'run', 'skills']);
  assert.deepEqual(Object.keys(b).filter(k => !allowed.has(k)), [], 'a field the copy does not name');
});

test('the copy\'s four Ask-first switches are all on: set as a new ghost\'s, never copied from the maker', async () => {
  // SET, NOT COPIED, and the fixture can tell the two apart: the maker turned two of the four off, so
  // a copied switch would arrive off. All on only narrows what the copy may do without asking.
  assert.deepEqual(metaOf(A, 'steady-heron').guard.switches, { message: false, data: true, money: false, host: true },
    'the maker\'s own two stay off in the maker\'s space');
  const bundleKeys = (x) => Object.keys(x).sort();
  assert.deepEqual(bundleKeys(held), ['allows', 'ghost', 'routines', 'rules', 'skills', 'v'], 'the bundle has no place for a switch');
  assert.equal(JSON.stringify(held).includes('"switches"'), false, 'no switch rides in it under another field');
  const ALL_ON = { message: true, data: true, money: true, host: true };
  assert.deepEqual(metaOf(B, copySlug).guard.switches, ALL_ON, 'every switch on, in the copy\'s own file');
  assert.deepEqual(NEW_SWITCHES, ALL_ON, 'which is what a new ghost starts with');
  const view = await s.call('GET', '/api/ghosts', undefined, bob.login);
  assert.deepEqual(view.body.ghosts.find(x => x.slug === copySlug).guard.switches, ALL_ON, '...and what the copy\'s Edit reads');
});

test('the copy arrives with Use this computer and Use the screen both off, though the maker\'s ghost has both on', async () => {
  // The fixture is live first: the maker's own Edit reads both on, so the copy has something to inherit.
  const mine = (await s.call('GET', '/api/ghosts', undefined, alice.login)).body.ghosts.find(x => x.slug === 'steady-heron');
  assert.deepEqual([mine.guard.computer, mine.guard.usesScreen], [true, true], 'the maker\'s ghost has both on');
  const b = metaOf(B, copySlug), dir = path.join(B.ghosts, copySlug);
  // Where each is kept, beside the ghosts and under the ghost's slug. The copy has the maker's slug, so
  // an entry carried across would name it, even one whose `created` no longer counts.
  for (const f of [COMPUTER_FILE, SCREEN_FILE]) assert.equal(Object.hasOwn(readJ(path.join(B.ghosts, f)) || {}, copySlug), false, `${f} names the copy`);
  assert.deepEqual([computerOf(readComputer(B.ghosts), copySlug, b.created), screenOf(readScreen(B.ghosts), copySlug, b.created)], [false, false],
    'neither counts for the copy');
  // What a session of the copy starts with: no screen tools, none let in unasked, and no words saying
  // it has the account's reach. These are what the switches do; the files above are what they say.
  // The tools are re-derived from those files on every start and on a list's first look at a ghost
  // (startSession, list), so they follow an entry: the tools wired with no entry were gone again by
  // the time this row read them, and an entry with these two checks the only ones left turned
  // "no screen tools" red.
  assert.equal(JSON.stringify(readJ(path.join(dir, '.mcp.json')) ?? {}).includes('ghost-screen'), false, 'no screen tools in its .mcp.json');
  assert.equal((readJ(path.join(dir, '.claude', 'settings.json'))?.enabledMcpjsonServers ?? []).includes('ghost-screen'), false, 'none enabled');
  assert.equal(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8').includes('The owner lets you use this computer'), false, 'its CLAUDE.md does not say it may');
  // The screen's own three Ask-first switches are a new ghost's, as the four are: the maker turned one off.
  assert.equal(guardOf(metaOf(A, 'steady-heron').guard).screen.issue, false, 'the maker\'s stays off in the maker\'s space');
  assert.deepEqual(guardOf(b.guard).screen, NEW_SCREEN, 'the copy\'s are a new ghost\'s');
  assert.deepEqual(Object.values(NEW_SCREEN), [true, true, true], 'which all ask first');
  const view = (await s.call('GET', '/api/ghosts', undefined, bob.login)).body.ghosts.find(x => x.slug === copySlug);
  assert.deepEqual([view.guard.computer, view.guard.usesScreen], [false, false], '...and the copy\'s Edit reads both off');
});

test('copied rules are marked from the maker, and the copy records who and when', async () => {
  const view = await s.call('GET', '/api/ghosts', undefined, bob.login);
  const row = view.body.ghosts.find(x => x.slug === copySlug);
  assert.equal(row.copiedFrom.by, alice.id);
  assert.equal(row.copiedFrom.name, 'alice');
  assert.equal(row.copiedFrom.ghost, 'Steady Heron');
  assert.equal(row.copiedFrom.offer, offer.id);
  assert.ok(row.copiedFrom.at > 0);
  assert.ok(row.guard.rules.length === 1 && row.guard.rules.every(r => r.from === alice.id && r.copied === true), JSON.stringify(row.guard.rules));
  assert.ok(row.guard.allows.length === 3 && row.guard.allows.every(x => x.from === alice.id && x.copied === true), JSON.stringify(row.guard.allows));
  // ...and Alice's own are as they were: a copy is the copy's.
  const a = metaOf(A, 'steady-heron');
  assert.ok([...a.guard.rules, ...a.guard.allows].every(x => x.copied === undefined && x.from !== alice.id));
  assert.equal(a.guard.allows.find(x => x.id === HTTP).from, 'amber-otter', 'handed by her other ghost, and still so');
  assert.equal(row.guard.allows.find(x => x.id === HTTP).label, 'orders-digest', 'the label of a handed allow comes too');
});

test('the maker can take back only what they gave, only by narrowing, and can add nothing', async () => {
  // Bob gives his copy an allow of his own (a teammate's never carries this mark).
  const g = path.join(B.ghosts, copySlug, '.ghost.json');
  const m = readJ(g);
  m.guard.allows.push({ id: 'e1e1e1e1e1', at: 1, kind: 'program', program: 'curl' });
  fs.writeFileSync(g, JSON.stringify(m, null, 2));
  const ids = () => { const x = metaOf(B, copySlug).guard; return [...x.rules.map(r => r.id), ...x.allows.map(a => a.id)].sort(); };
  const was = ids();

  let r = await s.call('POST', '/api/share/back', { id: offer.id, ids: [HTTP] }, alice.login);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.taken.map(x => x.id), [HTTP]);
  assert.deepEqual(ids(), was.filter(x => x !== HTTP), 'the allow is gone: the copy asks again');

  // Bob's own allow, and the Ask-first rule (taking it would widen), are refused at the server,
  // which does not even ask his space...
  const asked = () => prov.seen.filter(x => x.url === '/gate/share/back').length;
  const n = asked();
  for (const id of ['e1e1e1e1e1', RULE]) {
    r = await s.call('POST', '/api/share/back', { id: offer.id, ids: [id] }, alice.login);
    assert.equal(r.status, 403, `${id}: ${r.text}`);
  }
  assert.equal(asked(), n, 'the server refused it itself');
  // ...and by Bob's space itself, asked directly as the server would ask it.
  for (const id of ['e1e1e1e1e1', RULE]) {
    r = await gateCall(B, '/gate/share/back', { slug: copySlug, from: alice.id, ids: [id] });
    assert.equal(r.status, 403, `${id} at the space: ${r.text}`);
  }
  // A take-back that carries a rule to add, an allow, or a widened form adds nothing.
  r = await s.call('POST', '/api/share/back', { id: offer.id, ids: [PROG], rules: [{ id: 'f0f0f0f0f0', words: 'x', state: 'on', rule: { program: 'rm' } }],
    allows: [{ id: 'f1f1f1f1f1', kind: 'http', method: '*', host: 'evil.example', path: '*' }], guard: { switches: { money: false } } }, alice.login);
  assert.equal(r.status, 200, r.text);
  r = await gateCall(B, '/gate/share/back', { slug: copySlug, from: alice.id, ids: [TOOL], allows: [{ id: 'f2f2f2f2f2', kind: 'program', program: 'rm' }] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(ids(), was.filter(x => ![HTTP, PROG, TOOL].includes(x)), 'only removals, and only of hers');
  assert.deepEqual(metaOf(B, copySlug).guard.switches, NEW_SWITCHES, 'no switch was touched');
  // Nobody else takes back from Alice's offer, and Bob cannot take back as Alice from his side.
  r = await s.call('POST', '/api/share/back', { id: offer.id, ids: [TOOL] }, bob.login);
  assert.equal(r.status, 404, r.text);
  r = await gateCall(B, '/gate/share/back', { slug: copySlug, from: bob.id, ids: ['e1e1e1e1e1'] });
  assert.equal(r.status, 403, 'only the maker named on the copy');
  assert.ok(ids().includes('e1e1e1e1e1'));
});

test('the recipient can remove a copied rule', async () => {
  let r = await s.call('POST', '/api/ghosts/rule-remove', { slug: copySlug, id: RULE }, bob.login);
  assert.equal(r.status, 200, r.text);
  assert.equal(metaOf(B, copySlug).guard.rules.some(x => x.id === RULE), false);
  r = await s.call('POST', '/api/ghosts/allow-remove', { slug: copySlug, id: 'e1e1e1e1e1' }, bob.login);
  assert.equal(r.status, 200, r.text);
});

test('the verbs are never reached from a browser: the relay and the gate both refuse them', async () => {
  const before = prov.seen.length;
  for (const v of ['share-in', 'share-out', 'share-back']) {
    const r = await s.call('POST', `/api/ghosts/${v}`, { slug: 'steady-heron', bundle: { v: 1 }, from: { id: alice.id, name: 'alice' }, ids: [RULE] }, bob.login);
    assert.equal(r.status, 404, `${v}: ${r.text}`);
  }
  assert.equal(prov.seen.length, before, 'a refused share verb reached a space');
  for (const v of ['share-in', 'share-out', 'share-back']) {
    const r = await gateCall(B, `/api/ghosts/${v}`, { slug: copySlug });
    assert.equal(r.status, 404, `${v} at the gate: ${r.text}`);
  }
});

test('refused: a ghost that is not the sender\'s own, a copy, themselves, and nobody', async () => {
  // Only the sender's own space is read, so another person's ghost is not there to send.
  let r = await s.call('POST', '/api/share/offer', { slug: 'amber-otter', to: alice.id }, bob.login);
  assert.equal(r.status, 404, r.text);
  // A copy somebody shared is not its holder's to pass on.
  r = await s.call('POST', '/api/share/offer', { slug: copySlug, to: alice.id }, bob.login);
  assert.equal(r.status, 403, r.text);
  assert.match(r.body.text, /only the person who made a ghost shares it/);
  assert.match(r.body.text_es, /solo quien hizo un ghost lo comparte/);
  r = await s.call('POST', '/api/share/offer', { slug: 'amber-otter', to: alice.id }, alice.login);
  assert.equal(r.status, 400, r.text);
  r = await s.call('POST', '/api/share/offer', { slug: 'amber-otter', to: 'nobody-here' }, alice.login);
  assert.equal(r.status, 404, r.text);
  // Accept and Decline are the addressee's only.
  const sent = await s.call('POST', '/api/share/offer', { slug: 'amber-otter', to: bob.id }, alice.login);
  assert.equal(sent.status, 200, sent.text);
  r = await s.call('POST', '/api/share/accept', { id: sent.body.offer.id }, alice.login);
  assert.equal(r.status, 404, r.text);
  r = await s.call('POST', '/api/share/decline', { id: sent.body.offer.id }, alice.login);
  assert.equal(r.status, 404, r.text);
});

test('accept is refused without the recipient\'s Claude, in the words New ghost uses', async () => {
  const o = (await s.call('GET', '/api/share/offers', undefined, bob.login)).body.incoming.find(x => x.ghost.slug === 'amber-otter');
  prov.logins.set(bob.id, { state: 'idle' });
  try {
    const before = ghostsIn(B);
    const r = await s.call('POST', '/api/share/accept', { id: o.id }, bob.login);
    const made = await s.call('POST', '/api/ghosts/new', { ghost: { name: 'Quiet Tern', role: 'x' } }, bob.login);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.code, 'claude-not-connected');
    assert.deepEqual({ status: r.status, text: r.body.text }, { status: made.status, text: made.body.text });
    assert.deepEqual(ghostsIn(B), before);
  } finally { prov.logins.delete(bob.id); }
});

test('accept is refused when the memory gate says no, in the words it already uses', async () => {
  const o = (await s.call('GET', '/api/share/offers', undefined, bob.login)).body.incoming.find(x => x.ghost.slug === 'amber-otter');
  fs.rmSync(B.memory, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'test/fixtures/memory/linux-2g-full'), B.memory, { recursive: true });
  try {
    const before = ghostsIn(B);
    const r = await s.call('POST', '/api/share/accept', { id: o.id }, bob.login);
    const made = await s.call('POST', '/api/ghosts/new', { ghost: { name: 'Quiet Tern', role: 'x' } }, bob.login);
    assert.equal(r.status, 409, r.text);
    assert.equal(made.status, 409, made.text);
    assert.equal(r.body.text, made.body.text);
    assert.equal(r.body.text_es, made.body.text_es);
    assert.equal(r.body.memory.full, true);
    assert.deepEqual(ghostsIn(B), before);
    const still = (await s.call('GET', '/api/share/offers', undefined, bob.login)).body.incoming;
    assert.ok(still.some(x => x.id === o.id), 'a refused accept leaves the offer open');
  } finally {
    fs.rmSync(B.memory, { recursive: true, force: true });
    fs.cpSync(path.join(ROOT, 'test/fixtures/memory/linux-host'), B.memory, { recursive: true });
  }
});

test('decline drops the offer and makes nothing; accept may rename the copy', async () => {
  const o = (await s.call('GET', '/api/share/offers', undefined, bob.login)).body.incoming.find(x => x.ghost.slug === 'amber-otter');
  const before = ghostsIn(B);
  let r = await s.call('POST', '/api/share/decline', { id: o.id }, bob.login);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(ghostsIn(B), before);
  assert.equal(readJ(path.join(s.dir, 'offers.json')).offers.find(x => x.id === o.id).bundle, undefined);
  r = await s.call('POST', '/api/share/accept', { id: o.id }, bob.login);
  assert.equal(r.status, 409, 'an answered offer is answered');
  const again = await s.call('POST', '/api/share/offer', { slug: 'amber-otter', to: bob.id }, alice.login);
  assert.equal(again.status, 200, again.text);
  r = await s.call('POST', '/api/share/accept', { id: again.body.offer.id, name: 'Billing Otter' }, bob.login);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.ghost.name, 'Billing Otter');
  assert.equal(metaOf(B, 'billing-otter').copiedFrom.ghost, 'Amber Otter');
});

// A bad bundle, at the end that writes it: the maker is told which file, and nothing is sent.
test('a bad bundle is refused where it is written: a link, a path out, an oversize file, a binary, a secret', async () => {
  const skill = path.join(A.ghosts, 'steady-heron', '.claude/skills/orders-digest');
  const cases = [
    ['link', 'hosts.md', () => fs.symlinkSync('/etc/hosts', path.join(skill, 'hosts.md'))],
    ['link', 'up', () => fs.symlinkSync('../../../../..', path.join(skill, 'up'))],
    ['path', '.env', () => write(path.join(skill, '.env'), 'X=1\n')],
    ['size', 'big.md', () => write(path.join(skill, 'big.md'), 'x'.repeat(32 * 1024 + 1))],
    ['binary', 'logo.png', () => fs.writeFileSync(path.join(skill, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]))],
    ['secret', 'notes.md', () => write(path.join(skill, 'notes.md'), `Use the key ghp_${'A1b2C3d4E5'.repeat(3)} for the API.\n`)],
  ];
  for (const [why, name, make] of cases) {
    make();
    try {
      const r = await s.call('POST', '/api/share/offer', { slug: 'steady-heron', to: bob.id }, alice.login);
      assert.equal(r.status, why === 'path' || why === 'link' || why === 'size' || why === 'binary' || why === 'secret' ? 422 : 0, `${why}: ${r.text}`);
      assert.equal(r.body.why, why);
      assert.equal(r.body.file, `orders-digest/${name}`);
      assert.ok(r.body.text.includes(`orders-digest/${name}`) && r.body.text_es.includes(`orders-digest/${name}`), 'the maker is told which file');
    } finally { fs.rmSync(path.join(skill, name), { recursive: true, force: true }); }
  }
  assert.equal((await s.call('GET', '/api/share/offers', undefined, bob.login)).body.incoming.length, 0, 'nothing was offered');
  assert.equal((await s.call('POST', '/api/share/look', { slug: 'steady-heron' }, alice.login)).status, 200, 'and with them gone, it shares');
});

// ...and at the end that reads it, asked directly with a bundle no space wrote.
test('a bad bundle is refused where it is read: a path escape, a link, an oversize file, a binary, a secret', async () => {
  const good = { v: 1, ghost: { name: 'Quiet Tern', color: 'red', about: '', role: 'You keep scratch tidy.' },
    skills: [{ dir: 'tidy', files: [{ path: 'SKILL.md', text: '---\nname: tidy\n---\nTidy.\n' }] }], routines: [], rules: [], allows: [] };
  const withFile = (f) => ({ ...good, skills: [{ dir: 'tidy', files: [...good.skills[0].files, f] }] });
  const cases = [
    ['path', withFile({ path: '../../../../escape.md', text: 'out' })],
    ['path', withFile({ path: '/etc/cron.d/x', text: 'out' })],
    ['path', withFile({ path: 'a\\..\\..\\b', text: 'out' })],
    ['path', { ...good, skills: [{ dir: '..', files: good.skills[0].files }] }],
    ['binary', withFile({ path: 'link', symlink: '/etc/passwd' })],
    ['size', withFile({ path: 'big.md', text: 'x'.repeat(32 * 1024 + 1) })],
    ['total', { ...good, skills: [0, 1, 2, 3, 4].map(i => ({ dir: `s${i}`, files: [{ path: 'SKILL.md', text: 'y'.repeat(30 * 1024) }] })) }],
    ['binary', withFile({ path: 'bin.md', text: 'PNG\u0000\u0001' })],
    ['secret', withFile({ path: 'keys.md', text: `aws AKIA${'ABCDEFGHIJKLMNOP'}` })],
    ['secret', { ...good, ghost: { ...good.ghost, role: `Use sk-${'abcdefghij'.repeat(3)} to call it.` } }],
  ];
  const before = ghostsIn(B);
  for (const [why, bundle] of cases) {
    const r = await gateCall(B, '/gate/share/in', { bundle, from: { id: alice.id, name: 'alice' } });
    assert.equal(r.status, 422, `${why}: ${r.text}`);
    assert.equal(r.body.why, why, r.text);
  }
  assert.deepEqual(ghostsIn(B), before, 'nothing was made');
  assert.deepEqual(namedUnder(path.dirname(path.dirname(B.home)), 'escape.md'), [], 'nothing was written where the path pointed');
  // The same bundle with nothing wrong is made, so each refusal above was for its one fault.
  const r = await gateCall(B, '/gate/share/in', { bundle: good, from: { id: alice.id, name: 'alice' } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(skillsOf(B, 'quiet-tern'), [['tidy/SKILL.md', good.skills[0].files[0].text]]);
});

test('the audit rows exist, on the Team server and in each space', async () => {
  const rows = s.activity();
  const has = (verb, result, user) => rows.some(r => r.verb === verb && r.result === result && (!user || r.user === user));
  for (const [v, res, u] of [['share_offer', 'ran', alice.id], ['share_offer', 'refused', alice.id], ['share_offer', 'refused', bob.id],
    ['share_accept', 'ran', bob.id], ['share_accept', 'refused', bob.id], ['share_decline', 'ran', bob.id],
    ['share_back', 'ran', alice.id], ['share_back', 'refused', alice.id]]) assert.ok(has(v, res, u), `${v} ${res} by ${u}`);
  assert.ok(rows.some(r => r.verb === 'share_back' && /took back: GET api\.acme\.example\/v1\/orders/.test(r.output)), 'the take-back says what');
  assert.equal(JSON.stringify(rows).includes('jq length'), false, 'no file text in the log');
  const inB = lines(path.join(B.home, 'audit.jsonl'));
  assert.ok(inB.some(r => r.verb === 'ghost_share_in' && r.ok && r.subject === copySlug));
  assert.ok(inB.some(r => r.verb === 'ghost_share_back' && r.ok && /took back/.test(r.output)), 'the take-back, in the recipient\'s space');
  assert.ok(inB.some(r => r.verb === 'ghost_share_back' && !r.ok), 'and the refused one');
  assert.ok(lines(path.join(A.home, 'audit.jsonl')).some(r => r.verb === 'ghost_share_out' && r.ok));
});

test('an offer expires after seven days, said in its words, with one audit row', async () => {
  const sent = await s.call('POST', '/api/share/offer', { slug: 'steady-heron', to: bob.id }, alice.login);
  // Bob already holds a Steady Heron; he would rename it, but it never gets that far.
  assert.equal(sent.status, 200, sent.text);
  const id = sent.body.offer.id;
  s.advance(7 * DAY - 60000);
  bob.login = (await s.signIn(bob.auth)).login;
  assert.ok((await s.call('GET', '/api/share/offers', undefined, bob.login)).body.incoming.some(x => x.id === id), 'open on its last minute');
  s.advance(7 * DAY + 60000);
  bob.login = (await s.signIn(bob.auth)).login;
  assert.equal((await s.call('GET', '/api/share/offers', undefined, bob.login)).body.incoming.some(x => x.id === id), false);
  const r = await s.call('POST', '/api/share/accept', { id, name: 'Late Heron' }, bob.login);
  assert.equal(r.status, 410, r.text);
  assert.match(r.body.text, /expired/);
  assert.equal(fs.existsSync(path.join(B.ghosts, 'late-heron')), false);
  assert.equal(s.activity().filter(x => x.verb === 'share_expire').length, 1);
  assert.equal(readJ(path.join(s.dir, 'offers.json')).offers.find(x => x.id === id).bundle, undefined, 'its bundle went with it');
});

test('never across Team servers: a person of another server is nobody here, and so is its offer', async () => {
  const other = await spacesServer(T, {});
  const carol = await other.firstAdmin('scratch');
  const carolId = carol.body.user.id;
  alice.login = (await s.signIn(alice.auth)).login;
  // Alice names somebody who exists only on the other server.
  let r = await s.call('POST', '/api/share/offer', { slug: 'amber-otter', to: carolId }, alice.login);
  assert.equal(r.status, 404, r.text);
  // And an offer of this server, named on the other, is nobody's there.
  const o = (await s.call('GET', '/api/share/offers', undefined, alice.login)).body.sent[0];
  r = await other.call('POST', '/api/share/accept', { id: o.id }, carol.login);
  assert.equal(r.status, 404, r.text);
  r = await other.call('POST', '/api/share/back', { id: o.id, ids: [TOOL] }, carol.login);
  assert.equal(r.status, 404, r.text);
});
