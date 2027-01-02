// web/api.js — the only file that knows where the fleet lives.
//
// The client is built against FIXTURES, so it can be finished and reviewed before
// fleet-serve exists (docs/mobile.md §3). Pointing it at the real daemon is meant to be
// a URL change and nothing else, which only stays true if every request in the app goes
// through this file. Nothing else in web/ may call fetch().
//
// ── the contract fleet-serve has to meet ──────────────────────────────────
//   GET  /api/projects                          -> { home, projects: [ … ] }
//   GET  /api/grid?project=<name>[&sub=<session>] -> docs/mobile.md §4, verbatim (sub = that sub-lead's grid)
//   GET  /api/session?project=&session=&limit=20[&before=<ts>]
//                                               -> { session, total, messages: [ {ts,role,text,steps?} ], live, note? }
//                                                  (steps: { n, list: [{tool,arg}], open? } on a turn's last answer;
//                                                   live: { open, n, step } — what the turn under way is on)
//   GET  /api/pane?project=&session=[&scrollback=N]
//                                               -> { session, rows?, cols?, at, pane: "<SGR text>" }
//   GET  /api/checkouts?project=<name>          -> { roots, checkouts }
//   GET  /api/status                            -> { at, rows, machines, totals }  (one row per project; lib/status-rows.mjs)
//   GET  /api/ports?project=&session=           -> { at, state, items, can_refresh, can_stop }  (the last scan; runs nothing)
//   POST /api/ports/refresh?project=<name>      -> { at }          (a direct localhost request only)
//   POST /api/ports/stop?project=&session=  { want, kill }  -> { result, text, item }  (a direct localhost
//                                               request only; 409 with the reason when the item is refused)
//   GET  /api/settings?project=<name>           -> { global_nudge, sessions: { name: on|off|inherit } }
//   GET  /api/usage                             -> { enabled, off?, threshold, profiles: [ accounts.mjs describe() ] }
//   GET  /api/logins                            -> { items: pending authorizations, each with its session and host }
//   POST /api/verb   { tool, args }             -> { ok, text }        (Bearer token required)
//     fleet_login_finish uses finishLogin() below: its callback must bypass verb history.
//   GET  /api/auth/challenge                    -> { challenge, rp_id, user, enrolling }
//   POST /api/auth/register { code, … }         -> { token, expires_at }
//   POST /api/auth/assert                       -> { token, expires_at }
//
// `code` on register is the one-time code `fleet-serve enroll <client-id>` printed, and it
// is NOT optional: the server refuses a registration that no window and no code
// authorised, because the endpoint is remote code execution and trust-on-first-use loses
// to whoever wins the race to be first. The contract used to omit it and the client never
// sent one, so every enrolment was a 403 and the phone could not get in at all.
//
// `tool` is the MCP tool name, unchanged — fleet_list, fleet_send, fleet_read,
// fleet_spawn, fleet_worktrees, fleet_inbox, fleet_answer, fleet_pause, fleet_resume,
// fleet_stop, fleet_rename, fleet_project_add, fleet_projects — so the server dispatches
// through the handlers it already has (§2) instead of growing a second verb vocabulary.
// Seven more are things the GRID does by writing a marker file or calling a sibling
// script, which have no MCP tool today: fleet_schedule, fleet_label, fleet_nudge,
// fleet_budget, fleet_order, fleet_project_order, fleet_project_remove, and
// fleet_worktree_remove for the `x` on a FREE card. They are named the same way, listed
// in web/README.md, and they are the only additions this client asks for.
//
// ── and the one rule about that contract ──────────────────────────────────
// The DESTRUCTIVE list below is a UI affordance — it decides which taps ask for a
// fingerprint. It is not the enforcement. §7: enforcement is server-side on the tool
// name, because a client-side restriction is a suggestion, and `curl` does not run this
// file. Anything added here has to be added there too, and the server is the half that
// matters.

import { setHome, bareName } from './grid.js';

// ── inside the relay's frame (docs/relay.md §7, "The bridge") ─────────────
// A phone with no tailnet runs THIS client inside the relay bootstrap's sandboxed frame: an
// opaque origin with no network, no storage of its own and no reach into the page around it.
// What it has instead is `gfBridge`, one MessagePort to that page, which the frame's loader
// (web/relay/public/frame.js) defines before this module runs and which nothing can replace.
// It is read ONCE, here, and it is the only switch: the same bytes on the tailnet find no
// gfBridge and take every branch they always took.
//   What crosses the port is a PATH on the one machine this frame belongs to, never a URL: the
// page around it answers for that machine or refuses (web/relay/src/loader.js), adds the
// session token itself, and runs the passkey ceremonies. So nothing this file holds in the
// frame is a secret: its "token" is a word that means "the page says this machine is
// unlocked", and the Authorization header every call site builds out of it is dropped in
// bridgeFetch, before the port, and again on the far side.
const BRIDGE = (() => {
  try { const b = globalThis.gfBridge; return b && typeof b.post === 'function' && typeof b.on === 'function' ? b : null; }
  catch { return null; }
})();
export const bridged = () => !!BRIDGE;
const BOOT = BRIDGE && BRIDGE.boot && typeof BRIDGE.boot === 'object' ? BRIDGE.boot : {};
// { id, name } of the machine this frame was opened for, or null off the relay.
export const bridgeMachine = () => (BRIDGE ? { id: String(BOOT.machine?.id || ''), name: String(BOOT.machine?.name || '') } : null);
const RELAY_TOKEN = 'relay';                     // a word, not a credential (above)
let bn = 0;
const waiting = new Map();                       // id -> resolve, for every question asked of the page
const sockets = new Map();                       // id -> BridgeSocket
const nextId = (p) => `${p}${++bn}`;
// The page only ever answers, so the port is listened to from the first thing this frame sends.
// Attached up here as a statement, it ran above every declaration after it, which this client
// keeps none of (test/helpers/pwa-check.mjs, 5b, says why).
let listening = false;
function post(msg) {
  if (!listening) { listening = true; BRIDGE.on(fromPage); }
  BRIDGE.post(msg);
}
function fromPage(m) {
  if (!m || typeof m !== 'object' || typeof m.id !== 'string') return;
  if (m.t === 'res' || m.t === 'answer') { const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } return; }
  // Refused outright (an id or a shape the page would not take): the question is answered "no".
  if (m.t === 'refused') { const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f({ ok: false, error: `refused: ${m.reason || 'by the page'}`, name: 'Error', message: 'refused' }); } return; }
  if (m.t === 'wsopen' || m.t === 'wsmsg' || m.t === 'wsclose') { const s = sockets.get(m.id); if (s) s._event(m); }
}
const ask = (msg) => new Promise((resolve) => { const id = nextId('q'); waiting.set(id, resolve); post({ ...msg, id }); });

// fetch(), for a path on this frame's machine. Everything a call site can hand fetch (a string,
// FormData, a Blob) is turned into bytes by the platform's own Request, so no caller changes.
// An X-Fleet-Assertion this frame made (passkey.js, `{ bridge: <handle> }`) is not an assertion:
// it names the one the page made for this action (bridgeAssert), which the page attaches.
async function bridgeFetch(url, init = {}) {
  const path = String(url);
  if (!path.startsWith('/') || path.startsWith('//')) throw new TypeError('the relay carries a path on this machine, not an address');
  const req = new Request('https://machine.invalid' + path, { method: init.method || 'GET', headers: init.headers, body: init.body });
  const headers = {};
  let assert = '';
  for (const [k, v] of req.headers) {
    if (k === 'authorization') continue;
    if (k === 'x-fleet-assertion') {
      let a = null; try { a = JSON.parse(v); } catch {}
      if (a && typeof a.bridge === 'string') assert = a.bridge.slice(0, 64);
      continue;
    }
    headers[k] = v;
  }
  const body = req.method === 'GET' || req.method === 'HEAD' ? null : await req.arrayBuffer();
  const signal = init.signal;
  const aborted = () => new DOMException('The operation was aborted.', 'AbortError');
  if (signal && signal.aborted) throw aborted();
  const id = nextId('r');
  return new Promise((resolve, reject) => {
    const onAbort = () => { waiting.delete(id); post({ t: 'abort', id }); reject(aborted()); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    waiting.set(id, (m) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      // Refused or lost on the way: what fetch says when there is no answer, so every caller's
      // OfflineError path is the one it takes.
      if (m.error || !Number.isInteger(m.status) || m.status < 200 || m.status > 599) return reject(new TypeError(String(m.error || 'no answer')));
      const empty = m.status === 204 || m.status === 205 || m.status === 304 || req.method === 'HEAD';
      resolve(new Response(empty ? null : m.body, { status: m.status, headers: m.headers || {} }));
    });
    post({ t: 'req', id, method: req.method, path, headers, body, ...(assert ? { assert } : {}) });
  });
}
const net = (url, init) => (BRIDGE ? bridgeFetch(url, init) : fetch(url, init));

// The terminal's WebSocket, as the page carries it: the same events and the same calls term.js
// makes on a real one. Each message is acknowledged once it has been handed on, and that count
// is how the page knows this frame is still reading (it closes a stream that stops).
class BridgeSocket {
  constructor(path) {
    this.readyState = 0; this.binaryType = 'arraybuffer';
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    this.id = nextId('s'); sockets.set(this.id, this);
    post({ t: 'ws', id: this.id, path });
  }
  send(data) {
    if (this.readyState !== 1) return;
    const bin = typeof data !== 'string';
    const bytes = !bin ? data : data instanceof ArrayBuffer ? data.slice(0)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer;
    post({ t: 'wsmsg', id: this.id, bin, data: bytes });
  }
  close(code = 1000) {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    post({ t: 'wsclose', id: this.id, code: Number.isInteger(code) ? code : 1000 });
  }
  _event(m) {
    if (m.t === 'wsopen') { this.readyState = 1; if (this.onopen) this.onopen({ type: 'open' }); return; }
    if (m.t === 'wsmsg') {
      try { if (this.onmessage) this.onmessage({ data: m.bin ? m.data : String(m.data) }); }
      finally { post({ t: 'ack', id: this.id, n: Number(m.n) || 0 }); }
      return;
    }
    sockets.delete(this.id);
    this.readyState = 3;
    if (this.onclose) this.onclose({ code: Number(m.code) || 1006, reason: String(m.reason || ''), wasClean: false });
  }
}

// THE PASSKEY, ASKED OF THE PAGE. The page holds this machine's credential and runs §8's
// ceremony against a challenge the machine issued to it; the machine verifies. What comes back
// here is whether it worked and until when, never a challenge, an assertion or a token.
export async function bridgeUnlock({ auto = false } = {}) {
  const a = await ask({ t: 'unlock', auto: !!auto });
  if (!a.ok) throw Object.assign(new Error(String(a.message || 'the passkey did not finish')), { name: String(a.name || 'Error') });
  setToken(RELAY_TOKEN, Number(a.exp) || 0);
  return true;
}
// A destructive verb's fresh assertion (§7), made by the page: what comes back is a handle the next
// request spends, and a cancelled sensor rejects here as it would have on the tailnet.
export async function bridgeAssert(purpose) {
  const a = await ask({ t: 'assert', purpose: String(purpose || 'action').slice(0, 40) });
  if (!a.ok) throw Object.assign(new Error(String(a.message || 'the passkey did not finish')), { name: String(a.name || 'Error') });
  return { bridge: String(a.handle) };
}
// "Have a challenge ready for the next destructive tap" (passkey.js prepareFresh), so the page
// can call the authenticator inside the tap instead of after a round trip.
export function bridgePrepare() { if (BRIDGE) post({ t: 'prepare', id: nextId('p') }); }
// In the frame the session is the page's: locking is asking it to drop the one it holds.
function lockPage() { if (BRIDGE) post({ t: 'lock', id: nextId('l') }); }
let bootLeft = !!BOOT.unlocked;                  // the page's "unlocked" at mount, read once

const LS = {
  base: 'gf.base',          // absent = ask this page's own origin; see pref()
  fixture: 'gf.fixture',    // which grid fixture the fixture backend serves
  // Sessions the FIXTURE treats as having shipped their task, comma-separated. fleet-send
  // refuses a send to one (bin/fleet-send, "a new task is a new session"), so this is how
  // the fixture shows a send the daemon would refuse — the path a failed send takes in the
  // client, which no fixture could reach while every fixture send succeeded.
  shipped: 'gf.fixture.shipped',
  lost: 'gf.fixture.lost',
  // Milliseconds the fixture takes to answer a send — a slow tunnel. The client's promise
  // that a draft outlives a send that has not been answered yet is only testable with a
  // send that has not been answered yet.
  delay: 'gf.fixture.delay',
  // How the fixture refuses an answer, as the daemon would: 'unmoved' (an unnumbered menu whose
  // selection never reached the option, so nothing was chosen: bin/fleet-answer's exit 5), 'unknown' (it
  // went in and the same question is still there: its exit 6) or
  // 'refused' (any other refusal). Absent: answers go through.
  answerRefusal: 'gf.fixture.answerRefusal',
  // Set, the fixture refuses a new session with these words, as fleet-spawn does with no room for it.
  spawnRefusal: 'gf.fixture.spawnRefusal',
  attach: 'gf.fixture.attach',
  // A second machine paired with this one, as fixtures: '' (one machine, the default), 'online'
  // (the vm answering, its projects listed after this one's) or 'offline' (the vm asleep).
  // The only way to see the paired screens without two fleet-serves — and the way the suite
  // looks at them.
  paired: 'gf.fixture.paired',
  // 'on': that machine lets this one act on it (`fleet-serve pair --agents on`, run there), so a
  // connected app's sign-in switch on it can be turned on from here. Absent: it does not, which
  // is a real pairing's default.
  pairAgents: 'gf.fixture.pairAgents',
  // '1': the fixture answers as the owner's own browser on this machine would be answered (a
  // direct localhost request), so a session's Details offers Refresh and Stop. Absent, it
  // answers as the phone is, with neither: the default, because a demo is mostly a phone.
  local: 'gf.fixture.local',
  // What the fixture's machine hears in a voice note, when it can hear at all: set, /api/voice
  // says hearing is ready and every note is heard as these words, after `hearDelay` ms (800 when
  // unset). Absent, the fixture's machine cannot hear (fixtures/jarvis.json), as before.
  hear: 'gf.fixture.hear',
  hearDelay: 'gf.fixture.hearDelay',
  // The fixture's device as one that has notifications, so Settings → Notifications can be looked
  // at without a push service: a JSON {on, workers}, and each switch flipped here is written back.
  // Absent, demo data has no push at all and the section says so, as before.
  push: 'gf.fixture.push',
  // The new-passkey notices the fixture's device has to answer (getNotices): a JSON array.
  notices: 'gf.fixture.notices',
};
const fixtureHears = () => { try { return localStorage.getItem(LS.hear); } catch { return null; } };
export const fixtureHearing = () => mode() !== 'server' && fixtureHears() != null;
const fixturePushRead = () => { try { const j = JSON.parse(localStorage.getItem(LS.push) || 'null'); return j && typeof j === 'object' ? j : null; } catch { return null; } };
export const fixturePush = () => mode() !== 'server' && !!fixturePushRead();
export async function fixturePushState() {
  const j = fixturePushRead() || {};
  return { ready: true, on: j.on === true, workers: j.on === true && j.workers === true, why: '' };
}
export async function fixturePushSet(change) {
  await new Promise((r) => setTimeout(r, 240));       // a round trip, so the switch is seen to wait for it
  const j = { ...(fixturePushRead() || {}), ...change };
  try { localStorage.setItem(LS.push, JSON.stringify(j)); } catch {}
  record('push_subscribe', change, 'ok (fixture — recorded, not executed)');
}

// Verbs that take a second passkey assertion at the moment of action (§7).
export const DESTRUCTIVE = new Set(['fleet_spawn', 'fleet_stop', 'fleet_rename']);

// ── which backend, and how we know ────────────────────────────────────────
// `gf.base` was one string with two meanings — a URL, or '' for fixtures — and nothing
// ever set it. So the client that fleet-serve ITSELF serves defaulted to fixtures: a
// phone opening the daemon's own URL over the tailnet was shown four projects that do
// not exist on this machine, offered a local-only passkey with no enrolment prompt, and
// never made one request — which is why `fleet-serve clients` said "(no clients
// enrolled)" and nothing anywhere said why. Both halves did what they were told; nobody
// wired the default.
//
// Three states now, and the third is the one that was missing:
//
//   absent / ''    ask the origin this page came from whether a fleet is behind it
//   'fixtures'     fixtures because someone chose them — the escape hatch for demoing
//                  the client while the daemon is the thing serving it
//   a URL          that origin, wherever the page itself came from
//
// "Unset" and "chosen" HAVE to be different values. While they were the same one, the
// only safe reading of unset was the wrong one. A URL cannot collide with the sentinel:
// every base has a scheme.
const FORCED_FIXTURES = 'fixtures';

// WHERE THE PROBE ASKS — a route the server really has, and that is the whole care in
// this constant. Every path under /api/ answers 401 today because the token gate runs
// before the routing table, so a probe at an invented path (/api/cards, say) looks like
// it works — right until the gate moves and the invented path starts 404ing, which this
// file reads as "no server" and answers with fixtures. That is this same bug, one
// release later. test/helpers/pwa-check.mjs asserts the path against fleet-serve's own
// routing table, and asserts it is NOT in that server's OPEN set, because a 401 is the
// signal being relied on.
export const PROBE_PATH = '/api/health';
// NO ANSWER IS NOT "NO FLEET HERE". The probe used to give up after four seconds and take that, or a connection that
// ended, for a page with nothing behind it: a computer that was slow to wake showed four projects that do not exist, or
// the lock to somebody who was signed in, and nothing asked again. So only an answer decides (probeVerdict), whenever it
// comes, and until there is one it is asked for again. One ask has no time limit, because a slow answer is an answer.
// Past ASK_BESIDE there is a second one beside it, new every ASK_RENEW, because a request that was out when the network
// changed is never answered at all. One that ends with no answer is asked again after 1 s, 2 s, 4 s and then every 5 s.
const ASK_BESIDE = 4000, ASK_RENEW = 15000;
// How long a caller of ready() waits for one before it is told there is none yet.
const READY_WAIT = 5000;

// ── configuration ─────────────────────────────────────────────────────────
// pref() is what is STORED; resolution() is what we are actually talking to. They are
// only the same thing once an explicit setting exists.
export function pref() {
  let v = '';
  try { v = (localStorage.getItem(LS.base) || '').trim(); } catch {}
  if (!v) return { kind: 'auto' };
  if (v === FORCED_FIXTURES) return { kind: 'fixtures' };
  return { kind: 'server', base: v.replace(/\/+$/, '') };
}
let resolved = null;      // { mode, base, source, detail } — decided once per load, by an answer
let search = null;        // the asking under way ({ ask, stop }), one for every caller
let pinned = false;       // pinToPage: this load answers for the page's own origin, whatever is stored
const wanting = new Set();                  // found()'s callers
const missing = new Set();                  // ready()'s: told when an ask ends with no answer
function forgetPlace() { resolved = null; if (search) search.stop(); }
function store(v) {
  try { if (v) localStorage.setItem(LS.base, v); else localStorage.removeItem(LS.base); } catch {}
  forgetPlace();                            // a different backend is a different answer
  if (wanting.size) look();                 // whoever waits for one waits for this one's
}
export function setBaseUrl(u) { store(String(u || '').trim().replace(/\/+$/, '')); }
export function useFixtures() { store(FORCED_FIXTURES); }
export function useAutoDetect() { store(''); }

// The origin to ask. file:// gives 'null' for location.origin and has no API behind it,
// so it is not asked at all rather than probed and reported as a failure.
function pageOrigin() {
  if (typeof location === 'undefined' || !location) return '';
  if (!/^https?:$/.test(location.protocol || '')) return '';
  return String(location.origin || '').replace(/\/+$/, '');
}

// THE SIGNAL. A 401 is proof of success, and a stronger one than a 200: it says the
// endpoint exists AND that auth is enforced there (§5). A 200 is the weaker case — at
// first run nothing is enrolled, so there is no authenticated call to make, and
// demanding one would put the client back in fixtures on the very machine it is served
// from. So: any structured answer from the API means the API is there.
//
// The other side of it is what must NOT count. A static server (`python3 -m
// http.server`, how this client gets reviewed) 404s. One with an SPA fallback answers
// 200 text/html, which is the trap — a body arrives, the status is fine, and only the
// content type says it is a page and not an answer. And some *other* JSON service on
// that port is not this one, so the body has to look like fleet-serve's envelope.
//   'unknown' is the third verdict: nothing was said about it. No answer, and a 5xx that is not
// fleet-serve's own: what a proxy in front of a computer says while the computer behind it does
// not answer (tailscale serve's 502 while the daemon restarts).
export function probeVerdict(r) {
  if (!r || !r.status) return 'unknown';                                   // never answered
  if (r.status === 404) return 'fixtures';                                 // a server, but not this one
  const b = /^application\/json\b/i.test(r.contentType || '') ? r.body : null;
  if (b && typeof b === 'object' && ('ok' in b || 'needs' in b || 'error' in b || 'version' in b)) return 'server';
  return r.status >= 500 ? 'unknown' : 'fixtures';
}

async function probeFetch(url, signal) {
  const r = await net(url, { cache: 'no-store', headers: { accept: 'application/json' }, signal });
  const contentType = r.headers.get('content-type') || '';
  let body = null;
  // A body that is not JSON is an answer; one that broke off on its way is none.
  if (/json/i.test(contentType)) { try { body = await r.json(); } catch (e) { if (!(e instanceof SyntaxError)) throw e; } }
  return { status: r.status, contentType, body };
}

const fixturesBecause = (detail) => ({ mode: 'fixtures', base: '', source: 'probe', detail });
// What an answer makes known, or null for one that says nothing. An origin somebody chose is the server whatever it
// answers: all that is asked of it is whether this page is on the computer itself.
function placeOf(p, origin, r) {
  const v = probeVerdict(r), localTrust = r.status === 200 && r.body?.local_trust === true;
  if (v === 'unknown') return null;
  if (p.kind === 'server') return { ...setPlace(p), localTrust };
  if (v === 'server') return { mode: 'server', base: origin, source: 'probe', localTrust, detail: origin };
  return fixturesBecause(`fixtures — ${origin} serves this app but no fleet is behind it `
    + `(${PROBE_PATH} → ${r.status} ${(r.contentType || 'no content-type').split(';')[0]})`);
}
function know(place) {
  resolved = place;
  if (search) search.stop();
  const all = [...wanting]; wanting.clear();
  for (const f of all) f(place);
}
function look() {
  const p = wanted(), origin = p.kind === 'server' ? p.base : pageOrigin();
  if (p.kind === 'fixtures') return know(setPlace(p));
  if (!origin) return know(fixturesBecause('fixtures — this page has no http(s) origin to ask'));
  let long = null, beside = null, timer = 0, ended = 0;
  const next = (ms) => { clearTimeout(timer); timer = setTimeout(ask, ms); if (timer.unref) timer.unref(); };
  const ask = () => {
    const c = new AbortController(), first = !long;
    if (first) long = c; else { if (beside) beside.abort(); beside = c; }
    next(first ? ASK_BESIDE : ASK_RENEW);
    probeFetch(origin + PROBE_PATH, c.signal).then((r) => placeOf(p, origin, r), () => null).then((place) => {
      if (search !== me) return;
      if (c === long) long = null; else if (c === beside) beside = null; else return;      // renewed since
      if (place) return know(place);
      next(Math.min(5000, 1000 * 2 ** ended++));
      for (const f of [...missing]) f();
    });
  };
  const me = search = { ask, stop: () => { clearTimeout(timer); search = null; for (const c of [long, beside]) if (c) c.abort(); } };
  ask();
}

// Synchronous, for the renderer: an explicit setting is known without asking anybody,
// and only the auto case has to wait. 'probing' is a real third mode rather than an
// optimistic 'fixtures' — guessing fixtures for a few hundred milliseconds is how the
// screens end up drawing sample data on a real fleet, which is the bug.
const BRIDGED = { mode: 'server', base: '', source: 'bridge', localTrust: false, detail: 'through the relay' };
const wanted = () => (pinned ? { kind: 'auto' } : pref());
const setPlace = (p) => (p.kind === 'fixtures'
  ? { mode: 'fixtures', base: '', source: 'setting', detail: 'fixtures — chosen in settings' }
  : { mode: 'server', base: p.base, source: 'setting', detail: `${p.base} — set in settings` });
export function resolution() {
  if (BRIDGE) return BRIDGED;
  if (resolved) return resolved;
  const p = wanted();
  if (p.kind !== 'auto') return setPlace(p);
  const o = pageOrigin();
  return { mode: 'probing', base: '', source: 'probe',
           detail: o ? `looking for a fleet at ${o}…` : 'looking for a fleet…' };
}
// Only the daemon's answer grants this; never inferred from a hostname or stored locally.
export function localTrusted() { return resolved?.localTrust === true; }
export function haveAccess() { return localTrusted() || haveToken(); }
export function mode() { return resolution().mode; }
export function baseUrl() { return resolution().base; }
// The short form for the header, so every screen can say which fleet it is showing.
export function modeLabel() {
  if (BRIDGE) return bridgeMachine().name || 'this machine';
  const r = resolution();
  if (r.mode === 'server') return r.base.replace(/^https?:\/\//, '');
  return r.mode === 'probing' ? 'looking for a fleet…' : 'fixtures';
}
// Has anything said which it is? An origin somebody chose is the server before it has (mode()), and whether this page is
// on that computer itself is not known until it has: no passkey is asked for, and none refused, on a guess.
export const known = () => !!(BRIDGE || resolved || wanted().kind === 'fixtures');
// What is known, WHENEVER that is: for the door (web/src/phone.jsx), which shows meanwhile that the computer isn't
// answering. It outlives a change of server: the answer is then the new one's.
export function found() {
  if (BRIDGE) resolved = BRIDGED;
  if (resolved) return Promise.resolve(resolved);
  const p = new Promise((ok) => { wanting.add(ok); });
  if (!search) look();
  return p;
}
// Awaited by every call below, so no request can be made before it is known where requests go. The asking happens once
// per load. NOBODY HANGS ON IT, AND NOBODY IS TOLD "FIXTURES" FOR A SILENCE: an ask that ends with no answer, or
// READY_WAIT of nothing, is an OfflineError, which every screen already shows as a read that was not answered. The asking
// goes on under it, and the next call takes what it has found.
export function ready() {
  if (BRIDGE) resolved = BRIDGED;
  if (resolved) return Promise.resolve(resolved);
  return new Promise((ok, no) => {
    const done = () => { clearTimeout(t); missing.delete(quit); };
    const quit = () => { done(); no(new OfflineError(`nothing answered ${resolution().base || pageOrigin()}${PROBE_PATH} yet`)); };
    const t = setTimeout(quit, READY_WAIT);
    missing.add(quit);
    found().then((r) => { done(); ok(r); });
  });
}
// Ask this moment, beside whatever is out: Try again, a phone picked up again, a network that is back.
export function askNow() { if (!known()) { if (search) search.ask(); else look(); } return found(); }
// For "the daemon started after I opened this page", and for the suite: what is known after it, 'probing' if nothing is.
export function reprobe() { forgetPlace(); return ready().catch(() => resolution()); }

// The fixture backend's whole routing table. `project` is the payload's own project
// field, so tapping a project on the Projects screen lands on that project's fixture —
// and the two acme-api fixtures are two states of one fleet, chosen in settings.
export const FIXTURES = [
  { file: 'grid-acme-api.json', project: 'acme-api', title: 'acme-api — a busy fleet' },
  { file: 'grid-degraded.json', project: 'acme-api', title: 'acme-api — unknown · limit · interrupted · parked' },
  { file: 'grid-asleep.json',   project: 'acme-api', title: 'acme-api — asleep: one wakes, one does not' },
  { file: 'grid-free.json',     project: 'toolbox',  title: 'toolbox — free worktrees' },
  { file: 'grid-empty.json',    project: 'scratch',  title: 'scratch — nothing running' },
  { file: 'grid-scratch-leftovers.json', project: 'scratch', title: 'scratch — a done session left things listening' },
  { file: 'grid-jarvis.json',   project: 'jarvis',   title: 'jarvis — the master of masters' },
];
export function fixtureName() {
  try { return localStorage.getItem(LS.fixture) || FIXTURES[0].file; } catch { return FIXTURES[0].file; }
}
export function setFixtureName(f) { try { localStorage.setItem(LS.fixture, f); } catch {} }

// ── the session token (§5) ────────────────────────────────────────────────
// KEPT FOR THE LIFE OF THE PAGE PROCESS, and no longer. It used to be localStorage, so
// that a relaunch inside the idle window walked straight back in — which is exactly what
// the owner did not want: closing the app from the app switcher left it UNLOCKED for
// whoever picked the phone up next, for as long as the server's 15 minutes ran.
//   sessionStorage, measured rather than assumed, in an installed iOS 26.5 home-screen
// app: a kill from the app switcher (and an OS eviction, which is the same new process)
// starts it EMPTY; a resume (switch away and back, screen off and on) is the same page and
// never reads it; and location.reload() — which is how the app takes a new client the
// service worker installed — KEEPS it. A module variable alone would get the first two
// right and lock the owner out on the third, in the middle of using the app, for a swap
// they never asked for.
//   What did not change: the server decides. The token dies after the idle window
// (session_ttl, 15 minutes without a request) and on `fleet-serve revoke` whatever this
// file believes, and the first 401 FOR THAT TOKEN clears the stored copy (refused, below).
//   Scoped by ORIGIN, as the credential is (passkey.js credKey): a token belongs to the
// daemon that minted it. Server mode only — a fixture stub is not worth keeping.
let token = null, tokenExp = 0;
const LS_TOKEN = 'gf.session';
function tokenKey() { const r = resolution(); return r.mode === 'server' && r.base ? `${LS_TOKEN}:${r.base}` : ''; }
function storeToken() {
  const k = tokenKey();
  try { if (k) { if (token) sessionStorage.setItem(k, JSON.stringify({ t: token, exp: tokenExp })); else sessionStorage.removeItem(k); } } catch {}
}
export function setToken(t, expiresAt) { token = t || null; tokenExp = expiresAt || 0; storeToken(); }
export function haveToken() { return !!token && Date.now() / 1000 < tokenExp; }
export function clearToken() {
  if (resolved) resolved.localTrust = false;
  if (token) lockPage();
  token = null; tokenExp = 0; storeToken();
}
// A REFUSAL IS ABOUT WHAT THE REFUSED REQUEST CARRIED, and nothing else. Every 401 used to
// clear whatever this page held when the answer LANDED, which need not be what the request
// went out with. The app's own reload is where that bit: the new page makes a couple of reads
// before resume() has put the session back, those go out with no token, and their 401s land
// after the restore. The first one wiped the session resume() had just proved good, every read
// after it went out bare, and the lock came back for a second Face ID a few seconds after the
// first, on most days, because a deploy is what reloads the app. A token replaced while a slow
// read was out (a relock, then a new unlock) is the same mistake later in the day.
//   `sent` is the bearer the request was built with. The current token is cleared only if it
// is that one. A request with no bearer carried local trust if this page had any, so that is
// what its 401 takes away, and it leaves the stored copy alone: a bare 401 landing BEFORE the
// restore used to delete it, which made the reload start locked the other way round. Every
// caller still throws its AuthError: the refusal is news, just not this session's death.
// EVERY 401 AND 403 IN THIS FILE COMES HERE, so the next one cannot pick the wrong token.
function refused(sent) {
  if (sent) { if (sent === token) clearToken(); return; }
  if (resolved) resolved.localTrust = false;
}
// The reload half: whatever this page process minted before the app reloaded itself, if it
// has not visibly expired. Nothing is trusted from it but the string — passkey.resume()
// asks the server.
export function restoreToken() {
  // In the frame: the page's word that the machine was unlocked when it mounted this, once.
  if (BRIDGE) {
    const ok = bootLeft && Date.now() / 1000 < Number(BOOT.exp);
    bootLeft = false;
    if (ok) { token = RELAY_TOKEN; tokenExp = Number(BOOT.exp); }
    return ok;
  }
  const k = tokenKey();
  if (!k) return false;
  let j = null;
  try { j = JSON.parse(sessionStorage.getItem(k) || 'null'); } catch {}
  if (!j || typeof j.t !== 'string' || !(Date.now() / 1000 < Number(j.exp))) {
    try { sessionStorage.removeItem(k); } catch {}
    return false;
  }
  token = j.t; tokenExp = Number(j.exp);
  return true;
}
// Whether there is a session to ask the server about, read without spending it: what the first
// frame draws hangs on this (phone.jsx Root), and that frame comes before the probe has said which
// origin is the server, so any origin's copy counts. It says nothing about the session being good.
export function mayResume() {
  const live = (exp) => Date.now() / 1000 < Number(exp);
  if (BRIDGE) return bootLeft && live(BOOT.exp);
  try {
    return Object.keys(sessionStorage).some((k) => k.startsWith(`${LS_TOKEN}:`) && live(JSON.parse(sessionStorage.getItem(k))?.exp));
  } catch { return false; }
}
// THE COPY AN OLDER CLIENT LEFT ON THE DEVICE. Every phone that ran the localStorage
// version still holds a token there, and it outlives this change: not used by anything,
// but a live bearer on disk until the server's idle window closes. So it is taken off the
// device AND ended on the server — not merely ignored — because ignoring it would leave a
// session nobody can see open for the rest of its window. Best effort: offline, it is gone
// from the device anyway and dies on the server's clock.
export async function retireStoredToken() {
  const k = tokenKey();
  if (!k) return false;
  let j = null;
  try { j = JSON.parse(localStorage.getItem(k) || 'null'); localStorage.removeItem(k); } catch {}
  if (!j || typeof j.t !== 'string' || !(Date.now() / 1000 < Number(j.exp))) return false;
  try {
    const r = await net(baseUrl() + '/api/auth/end',
      { method: 'POST', headers: { Authorization: `Bearer ${j.t}` }, cache: 'no-store' });
    return r.ok;
  } catch { return false; }
}
// THE SLIDE, mirrored. fleet-serve answers every authenticated request with the session's
// new deadline; without copying it here, haveToken() would expire the token on the
// client's old clock fifteen minutes after Face ID while the server still honoured it —
// the very lockout this exists to end, moved to the other side of the wire.
function slid(r) {
  const x = Number(r && r.headers && r.headers.get && r.headers.get('X-Session-Expires'));
  if (token && Number.isFinite(x) && x > tokenExp) { tokenExp = x; storeToken(); }
}

// ── the audit trail (§7) ──────────────────────────────────────────────────
// Every mutating call is recorded. On a server the row is the server's, surfaced as a
// fleet-inbox entry; here it is what makes the fixture mode honest — you can see
// exactly what the app would have asked the fleet to do.
const audit = [];
export function auditLog() { return audit.slice().reverse(); }
// The same list for the suite, which drives the bundle and has no import of this module: a sheet
// that takes a password is checked against it, so a value that reached the log would be seen.
globalThis.__fixtureAudit = auditLog;
function record(tool, args, result) {
  audit.push({ at: Date.now() / 1000, tool, args, result });
  if (audit.length > 200) audit.shift();
}

// ── plumbing ──────────────────────────────────────────────────────────────
export class AuthError extends Error {}
export class OfflineError extends Error {}

// Secret values bypass the action/audit machinery entirely. Fixtures offer metadata only.
export async function getSecrets() {
  return (await ready()).mode === 'server' ? get('/api/secrets') : { pending: [], secrets: [] };
}
export async function answerSecret(body) {
  if ((await ready()).mode !== 'server') throw new Error('secret answers require the local server');
  return postPairs('/api/secrets/answer', body);
}
export async function forgetSecret(name, host = '', store = '') {
  if ((await ready()).mode !== 'server') throw new Error('secret deletion requires the local server');
  return postPairs('/api/secrets/forget', { name, ...(host ? { host } : {}), ...(store ? { store } : {}) });
}
// THE DAEMON SAID WAIT, and every read from here waits with it. Its read bucket counts per
// client and per address, not per path, so a 429 on the grid is a 429 on the transcript too —
// and a client that went on asking spent a bucket it had just been told was empty. Measured
// in the daemon's log: one phone, 399 reads in under three minutes from polls that had piled
// up behind slow answers, then nineteen 429s in two seconds. So `Retry-After` is honoured for
// ALL reads, by refusing them here without a request, and the pollers ask heldFor() when to
// come back rather than finding out by asking.
export class RateLimitedError extends Error {}
let holdUntil = 0;
export function heldFor() { return Math.max(0, holdUntil - Date.now()); }
function hold(r) {
  const s = Number(r && r.headers && r.headers.get && r.headers.get('Retry-After'));
  // A missing or unreadable header still means "not now": five seconds, the old poll.
  const ms = Math.min(Math.max(Number.isFinite(s) && s > 0 ? s * 1000 : 5000, 1000), 120000);
  holdUntil = Math.max(holdUntil, Date.now() + ms);
}
function held(pathAndQuery, local = false) {
  const ms = heldFor();
  const e = new RateLimitedError(`the Mac asked this device to slow down — trying again in ${Math.ceil(ms / 1000)} s`);
  // `local`: refused here, without asking — the daemon has already been heard once.
  e.status = 429; e.retryAfter = ms; e.path = pathAndQuery; e.local = local;
  return e;
}

// `etag` makes it a conditional read: a 304 comes back as { notModified: true } and the
// caller keeps what it has. `signal` lets a poller drop a read it no longer wants.
//   ASKED AGAIN, A READ ENDS THE DEAD ONES BEFORE IT. A browser gives a server six connections, and a
// read on one that died while the phone was put away can hold it for minutes: six of those, and what
// is asked on coming back never leaves the page. So a read ends every read of the same address that went
// out before the page was last hidden, or long ago; and one that is answered ends every older one still
// out, dead or not. EVERY READ THAT IS OUT IS KEPT HERE, NOT ONLY THE NEWEST: the first read on coming
// back hung, the one a second later took its place and was answered, and then nothing knew of the first,
// so each such return lost a connection and the seventh asked nothing. Whoever still waits for an ended
// one gets the answer of the one that ended it. A caller with a `signal` ends its own (web/ui/transcript.js).
//   ONLY ONE SENT WITH THE SAME TOKEN. What the session before asked is another question: its refusal
// has to arrive as the refusal it is (refused() says whose), and its caller is not handed what the
// session after was told. A read that went out before the token was back is such a one too.
//   ONLY READS COME THROUGH HERE. Nothing that was sent is ended, or asked again.
const DEAD_MS = 9000;                  // under the polls' own patience (web/ui/ui.jsx GIVE_UP_MS)
const reading = new Map();             // address -> the reads of it that are out
let hiddenAt = 0, readNo = 0;          // hiddenAt is set at the foot of this file, below every declaration
async function get(pathAndQuery, opts = {}) {
  if (opts.etag || opts.signal || heldFor() > 0) return getOnce(pathAndQuery, opts);
  const url = baseUrl() + pathAndQuery;
  const me = { n: ++readNo, sent: token, at: Date.now(), ctl: new AbortController(), next: null, answer: null };
  const out = reading.get(url) || new Set();
  reading.set(url, out);
  const end = (which) => { for (const r of out) if (r.n < me.n && r.sent === me.sent && which(r)) { out.delete(r); r.next = me; r.ctl.abort(); } };
  end((r) => r.at <= hiddenAt || me.at - r.at >= DEAD_MS);
  out.add(me);
  me.answer = getOnce(pathAndQuery, { signal: me.ctl.signal })
    .then((j) => { end(() => true); return j; })
    .catch((e) => { if (me.next) return me.next.answer; throw e; })
    .finally(() => { out.delete(me); if (!out.size && reading.get(url) === out) reading.delete(url); });
  return me.answer;
}
async function getOnce(pathAndQuery, { etag = '', signal } = {}) {
  if (heldFor() > 0) throw held(pathAndQuery, true);
  const url = baseUrl() + pathAndQuery;
  const sent = token;
  const headers = sent ? { Authorization: `Bearer ${sent}` } : {};
  if (etag) headers['If-None-Match'] = etag;
  let r;
  try {
    r = await net(url, { headers, cache: 'no-store', signal });
  } catch (e) { throw new OfflineError(String(e && e.message || e)); }
  if (r.status === 401 || r.status === 403) { refused(sent); throw new AuthError('the server rejected the session token'); }
  slid(r);
  if (r.status === 304) return { notModified: true };
  if (r.status === 429) { hold(r); throw held(pathAndQuery); }
  if (!r.ok) { const e = new Error(`${pathAndQuery} → HTTP ${r.status}`); e.status = r.status; throw e; }
  const j = await r.json();
  const tag = r.headers && r.headers.get && r.headers.get('ETag');
  if (tag && j && typeof j === 'object' && !Array.isArray(j)) j.etag = tag;
  return j;
}

// The fixture backend. Same shapes, same pagination, no server: the screens cannot tell
// which one answered them, which is the property that makes this worth doing.
async function fixture(file) {
  const r = await net(`./fixtures/${file}`, { cache: 'no-store' });
  if (!r.ok) throw new OfflineError(`fixture ${file} is not available`);
  return r.json();
}

// ── reads ─────────────────────────────────────────────────────────────────
// `rollup: false` asks for the list alone, with no `sessions` on its rows. The rollup is what
// makes this read dear: the daemon runs a grid for every fleet to count its cards, and a caller
// that takes its sessions from the digest (the app's own poll, every 5 s) was paying for a
// count it never looked at. Measured on a daemon with five small fleets and three devices
// open: 68 grid runs a minute, about fifty processes each, nearly all of them for this.
//   `sessions: true` asks for every row's sessions in the same read (fleet-serve /api/projects),
// a paired machine's rows included: the boats, without a grid read per project.
export async function getProjects({ rollup: counts = true, sessions = false } = {}) {
  if ((await ready()).mode === 'server') {
    const q = [counts ? '' : 'rollup=0', sessions ? 'sessions=1' : ''].filter(Boolean).join('&');
    const j = await get('/api/projects' + (q ? '?' + q : ''));
    setHome(j.home || '');
    return j;
  }
  const j = await fixture('projects.json');
  setHome(j.home || '');
  // In fixture mode the per-project rollup is DERIVED from the grid fixture that
  // project opens, not read from projects.json. Two reasons: the numbers cannot drift
  // out of step with the cards you land on, and switching to the degraded fixture in
  // settings correctly turns acme-api's card red — the projects screen's whole job is
  // to say which project needs you, so a hardcoded 0 there would be the one lie this
  // screen must not tell. On a server the daemon computes it from sessionStatuses,
  // which is where the `sessions` field in the fixture comes from.
  const projects = [];
  for (const p of j.projects || []) projects.push({ ...p, sessions: counts ? await rollup(p.name) : undefined,
    agent: overlay.projAgent.has(p.name) ? overlay.projAgent.get(p.name) : p.agent,
    model: overlay.projModel.has(p.name) ? overlay.projModel.get(p.name) : (p.model ?? null) });
  const pr = await pairedFixture();
  if (!pr) return { ...j, projects };
  // fleet-serve's mergeProjects, as fixtures: this machine's rows keep their places and gain
  // a host; the peer's come after, addressed `<name>@<key>`; and a peer that is down is in
  // `hosts` as offline with no rows of its own.
  const nowS = Math.floor(Date.now() / 1000);
  const rows = projects.map(p => ({ ...p, host: pr.label, host_key: '' }));
  if (pr.mode === 'online')
    for (const p of pr.j.projects) rows.push({ ...p, name: `${p.name}@${pr.j.peer.key}`, host: pr.j.peer.label, host_key: pr.j.peer.key, home: pr.j.home });
  return { ...j, projects: rows, hosts: [
    { key: '', label: pr.label, self: true, online: true },
    { key: pr.j.peer.key, label: pr.peerLabel, self: false, online: pr.mode === 'online',
      last_seen: nowS - (pr.mode === 'online' ? 4 : pr.j.peer.last_seen_ago) }] };
}
async function pairedFixture() {
  let mode = '';
  try { mode = localStorage.getItem(LS.paired) || ''; } catch {}
  if ((mode !== 'online' && mode !== 'offline') || overlay.unpaired) return null;
  const j = await fixture('paired.json');
  return { mode, j, label: overlay.relabel.get('self') || j.self, peerLabel: overlay.relabel.get(j.peer.key) || j.peer.label };
}
async function rollup(project) {
  let g; try { g = await getGrid(project); } catch { return { need: 0, working: 0, parked: 0, total: 0 }; }
  const cards = g.cards || [];
  return {
    need: cards.filter(c => c.status === 'need-you').length,
    working: cards.filter(c => c.status === 'working').length,
    parked: cards.filter(c => c.status === 'parked').length,
    total: cards.length,
  };
}

// ── what every master holds for the owner ───────────────────────────────
// fleet-serve /api/waiting: each master's ledger items that wait on the owner, across every
// project and profile. A daemon older than the list answers 404, which is "no section", not
// a broken Projects screen — the same rule as the Jarvis band.
//   The fixture stores AGES (`since_ago`, `at_ago`, seconds before now) rather than epochs,
// so "waited 2h" stays 2h however long after the file was written the demo is run. A reply
// sent in fixture mode turns its item `replied`, as the daemon's would once the master's
// ledger read the message (ledger.js wakeWaiting); nothing closes it, since only a master can.
const FIXTURE_EXPLAIN_MS = 2500;
// SINCE YOU LEFT (fleet-serve /api/since, lib/since-you-left.mjs): the card for the time the
// owner was away, answered once per absence, else null. In fixtures the card is the fixture's,
// its window ending now, so the screen can be looked at without a fleet behind it.
export async function getSince() {
  if ((await ready()).mode === 'server') {
    try { const j = await get('/api/since'); return j && j.card ? j.card : null; }
    catch (e) { if (e && e.status === 404) return null; throw e; }
  }
  let j;
  try { j = await fixture('since.json'); } catch { return null; }
  const at = Math.floor(Date.now() / 1000);
  return j && j.card ? { ...j.card, at, since: at - (Number(j.card.away) || 7200) } : null;
}

// ── PR watches (lib/pr-watch.mjs) ──────────────────────────────────────────────
// A tap on a PR asks for one push when it is merged, goes green or is closed. The daemon resolves
// the repository from the project's checkout, so the client sends a project and a number. Fixture
// mode has no GitHub to ask: it lists none and says so on a tap (autoPost's own refusal).
export async function getWatches() {
  if ((await ready()).mode !== 'server') return [];
  try { const j = await get('/api/watches'); return Array.isArray(j && j.watches) ? j.watches : []; }
  catch (e) { if (e && (e.status === 404 || e.status === 403)) return []; throw e; }
}
export async function watchPr(project, pr, when) {
  return autoPost('watch_pr', '/api/watches', { project, pr: String(pr), when });
}

// PERMISSION DIALOGS (fleet-serve /api/asks, lib/permission-asks.mjs): every tool call a session
// is waiting on the owner to approve, oldest first, each with its dialog as /api/pane serves it
// (fingerprint included). An answer is fleet_answer through verb(), like the chat's own card. A
// daemon older than the route answers 404, which is "none", not a broken first page. The fixture
// stores ages (`since_ago`) so "waiting 4m" stays 4m whenever the demo is run.
export async function getAsks() {
  if ((await ready()).mode === 'server') {
    try { const j = await get('/api/asks'); return Array.isArray(j && j.asks) ? j.asks : []; }
    catch (e) { if (e && (e.status === 404 || e.status === 403)) return []; throw e; }
  }
  let j;
  try { j = await fixture('asks.json'); } catch { return []; }
  const at = Math.floor(Date.now() / 1000);
  // One answered in this page's life is gone from the demo, as it would be from a computer.
  return (j && Array.isArray(j.asks) ? j.asks : []).filter(a => !overlay.askDone.has(`${a.session}/${a.prompt?.fingerprint}`))
    .map(a => ({ ...a, since: at - (Number(a.since_ago) || 60) }));
}

export async function getWaiting() {
  if ((await ready()).mode === 'server') {
    try { return await get('/api/waiting'); }
    catch (e) { if (e && e.status === 404) return null; throw e; }
  }
  const j = await fixture('waiting.json');
  const nowS = Math.floor(Date.now() / 1000);
  const pr = await pairedFixture();
  const peerItems = pr && pr.mode === 'online'
    ? pr.j.waiting.map(i => ({ ...i, project: `${i.project}@${pr.j.peer.key}`, host: pr.peerLabel })) : [];
  // EXPLÍCAME IN FIXTURE MODE: a tap asks (fleet_ledger explain) and the fixture's
  // `explain_demo` arrives a few seconds later, as a session's turn would. One marked
  // `busy_demo` belongs to a session mid-turn: the ask is queued behind that turn, as
  // fleet-send queues it, and its answer does not come while the demo runs. An option tapped
  // (fleet_ledger answer) takes the item off the list, as the master's ledger does.
  const items = [...(j.items || []).map(i => (pr ? { ...i, host: pr.label } : i)), ...peerItems]
    .filter(i => !overlay.ledgerAnswered.has(`${i.project}#${i.id}`)).map(({ since_ago, at_ago, explain_demo, busy_demo, ...i }) => {
    if (busy_demo) overlay.explainBusy.add(`${i.project}#${i.id}`);
    const row = { ...i, since: nowS - (Number(since_ago) || 0), at: nowS - (Number(at_ago) || 0) };
    const ex = overlay.explain.get(`${i.project}#${i.id}`);
    if (ex) row.explain = explain_demo && Date.now() - ex.askedAt >= FIXTURE_EXPLAIN_MS ? { ...ex, at: ex.askedAt + FIXTURE_EXPLAIN_MS, text: explain_demo } : ex;
    const replied = overlay.replied.get(`${i.project}#${i.id}`);
    return replied && row.state === 'waiting' ? { ...row, state: 'replied', since: replied } : row;
  });
  // The other machine switched off: named, as fleet-serve names one that did not answer (mergeWaiting).
  const away = pr && pr.mode === 'offline' ? { away: [{ key: pr.j.peer.key, label: pr.peerLabel, last_seen: nowS - 3 * 3600 }] } : {};
  return { ...j, items, ...away };
}

export async function getLogins() {
  if ((await ready()).mode !== 'server') {
    try { return await fixture('logins.json'); } catch { return { items: [] }; }
  }
  try { return await get('/api/logins'); }
  catch (e) { if (e?.status === 404) return { items: [] }; throw e; }
}

// Deliberately outside verb(): that path records arguments in the client history.
// The pasted callback lives only in this request body, never in history or a transcript.
export async function finishLogin(project, id, callback, assertion) {
  return loginRequest('fleet_login_finish', { project, id, callback }, assertion);
}
export async function startAccountLogin(project, session, sock) {
  return loginRequest('fleet_account_login_start', { project, session, sock });
}
export async function finishAccountLogin(project, id, code, assertion) {
  return loginRequest('fleet_account_login_finish', { project, id, code }, assertion);
}
async function loginRequest(tool, args, assertion) {
  try {
    const r = await net(baseUrl() + '/api/verb', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
        ...(assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {}) },
      body: JSON.stringify({ tool, args }) });
    slid(r);
    return await r.json();
  } catch { return { ok: false, text: 'could not reach the login host' }; }
}

// ── reviews: the runs fleet-shots recorded ──────────────────────────────────
// fleet-serve /api/shots (lib/shots.mjs). EXPERIMENTAL, behind the `shots` switch, and off
// is a 404 — which here is null, "no Reviews entry anywhere", not a broken Projects screen.
// The same rule as the Jarvis band and the queue.
export async function getShots() {
  if ((await ready()).mode === 'server') {
    try { return await get('/api/shots'); }
    catch (e) { if (e && e.status === 404) return null; throw e; }
  }
  // THE FIXTURE LIST IS DERIVED from the run files, as fleet-serve derives it from the
  // manifests: one group per profile/project/branch, its newest run first. Stored as a list
  // of ids so a verdict given in fixture mode moves the card it belongs to, and so the card
  // and the run it opens cannot disagree about its state.
  let r;
  try { r = await net('./fixtures/shots.json', { cache: 'no-store' }); }
  catch (e) { throw new OfflineError(String(e && e.message || e)); }
  if (r.status === 404) return null;
  if (!r.ok) throw new OfflineError('fixture shots.json is not available');
  const j = await r.json();
  // fleet-serve's paired merge, as fixtures: once a machine is paired every group carries its
  // host, the peer's runs come from paired.json's `shots`, and a peer that is down is one
  // `missing` entry and no runs of its own.
  const pr = await pairedFixture();
  const runs = [];
  for (const id of j.runs || []) { try { runs.push({ ...(await shotsFixtureRun(id)).run, host: pr ? pr.label : undefined, host_key: '' }); } catch {} }
  if (pr && pr.mode === 'online')
    for (const id of pr.j.shots || []) { try { runs.push((await shotsFixtureRun(id, pr.j.peer.key)).run); } catch {} }
  const by = new Map();
  for (const run of runs) {
    const key = `${run.host_key || ''}\x1f${run.profile}\x1f${run.project}\x1f${run.branch}`;
    if (!by.has(key)) by.set(key, { key, profile: run.profile, project: run.project, branch: run.branch, runs: [],
                                    ...(pr ? { host: run.host, host_key: run.host_key || '' } : {}) });
    by.get(key).runs.push({ id: run.id, profile: run.profile, at: run.at, commit: run.provenance.commit, dirty: run.provenance.dirty,
      kind: run.kind, steps: run.steps.length, flagged: run.steps.filter(s => s.notes && s.notes.length).length,
      state: { label: run.state.label, cls: run.state.cls, text: run.state.text } });
  }
  const groups = [...by.values()].map(g => {
    g.runs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const [latest, ...earlier] = g.runs;
    return { key: g.key, profile: g.profile, project: g.project, branch: g.branch, latest, earlier, waiting: latest.state.cls !== 'ok',
             ...(pr ? { host: g.host, host_key: g.host_key } : {}) };
  }).sort((a, b) => Date.parse(b.latest.at) - Date.parse(a.latest.at));
  const profiles = [...new Set(groups.map(g => g.profile))];
  const out = { ok: true, profiles, multi: profiles.length > 1, groups, waiting: groups.filter(g => g.waiting).length };
  if (!pr) return out;
  return { ...out, hosts: [{ key: '', label: pr.label, self: true }, { key: pr.j.peer.key, label: pr.peerLabel }],
           missing: pr.mode === 'online' ? [] : [{ host: pr.peerLabel, host_key: pr.j.peer.key, why: 'did not answer' }] };
}
// The fixture stores AGES (`at_ago`) for the reason waiting.json does: "40 minutes ago"
// stays 40 minutes however long after the file was written the demo runs.
// A paired machine's run is `shots-run-<host key>-<id>.json`: the same folder name can be on
// both machines, as it can on two real ones.
async function shotsFixtureRun(id, host = '') {
  const j = await fixture(`shots-run-${host ? `${host}-` : ''}${id}.json`);
  const at = new Date(Date.now() - (Number(j.run.at_ago) || 0) * 1000).toISOString();
  const { at_ago, ...run } = j.run;
  const ov = `${host}/${run.profile}/${id}`;
  const verdict = overlay.shots.has(ov) ? overlay.shots.get(ov) : (run.verdict || {});
  const pr = host ? await pairedFixture() : null;
  return { ok: true, run: { ...run, at, provenance: { ...run.provenance, at }, verdict, state: shotsState(run, verdict),
                            ...(pr ? { host: pr.peerLabel, host_key: host } : {}) }, media: { ticket: '', exp: 0 } };
}
// One run: its steps, provenance and verdict, and a TICKET for its media — a <video> cannot
// send the bearer the reads carry (lib/shots.mjs, "media tickets"). The URLs are built here,
// once, so the screen never needs to know which backend answered: `videoSrc` and each
// step's `src` are simply where the picture is.
//   `host` is a paired machine's key ('' for this one). Its run is still read from, and its
// media still fetched from, THIS origin — this host proxies both, signed — so the CSP's
// `'self'` holds and the ticket is this host's.
export async function getShotsRun(profile, id, host = '') {
  const server = (await ready()).mode === 'server';
  const hq = host ? `host=${encodeURIComponent(host)}&` : '';
  const j = server ? await get(`/api/shots/run?${hq}profile=${encodeURIComponent(profile)}&run=${encodeURIComponent(id)}`)
                   : await shotsFixtureRun(id, host);
  const k = (j.media && j.media.ticket) || '';
  const src = (file) => !file ? null : server
    ? `${baseUrl()}/api/shots/media?${hq}profile=${encodeURIComponent(profile)}&run=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}&k=${encodeURIComponent(k)}`
    : `./fixtures/shots/${encodeURIComponent(file)}`;
  const run = j.run;
  return { ...j, run: { ...run, videoSrc: src(run.video), steps: run.steps.map(s => ({ ...s, src: src(s.file) })) } };
}
// A verdict. NOT a verb: it runs nothing and goes through no tool, so it has its own route
// and its own audit row on the Mac (verb `shots_verdict`). The body is the whole verdict
// for that run, the way verdict.json holds it, and the answer carries the state it now
// gives — which is what `fleet-shots --check` will say.
export async function postShotsVerdict(body) {
  if ((await ready()).mode === 'server') {
    if (!haveAccess()) throw new AuthError('no live session token');
    const sent = token;
    let r;
    try {
      r = await net(baseUrl() + '/api/shots/verdict', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sent}` }, body: JSON.stringify(body),
      });
    } catch (e) { throw new OfflineError(String(e && e.message || e)); }
    if (r.status === 401 || r.status === 403) { refused(sent); throw new AuthError('the server refused the verdict'); }
    slid(r);
    const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
    record('shots_verdict', { profile: body.profile, run: body.run }, j.ok ? `ok: ${j.state && j.state.label}` : `refused: ${j.text || r.status}`);
    if (!j.ok) throw Object.assign(new Error(j.text || 'the verdict was not saved'), { body: j });
    return j;
  }
  const { run } = await shotsFixtureRun(body.run, body.host || '');
  const v = run.kind === 'recorded'
    ? { flow: body.flow && (body.flow.v || String(body.flow.note || '').trim()) ? { v: body.flow.v || '', note: String(body.flow.note || '') } : null,
        chapters: Object.fromEntries(Object.entries(body.chapters || {}).filter(([, t]) => String(t || '').trim())) }
    : Object.fromEntries(Object.entries(body.state || {}).filter(([, x]) => x && (x.v || String(x.note || '').trim())));
  overlay.shots.set(`${body.host || ''}/${run.profile}/${body.run}`, v);
  const state = shotsState(run, v);
  record('shots_verdict', { profile: body.profile, run: body.run }, `ok (fixture — recorded, not written): ${state.label}`);
  return { ok: true, verdict: v, state };
}
// lib/shots.mjs runState, for the FIXTURE backend only: on a server the state always comes
// from the Mac. A second spelling of one rule is a rule that drifts, so
// test/helpers/phone-check.mjs gives both the same verdicts and compares what they say.
export function shotsState(m, v) {
  v = v || {};
  const note = (n) => String(((v.chapters || {})[String(n)]) || '').trim();
  if (m.video) {
    const fv = (v.flow || {}).v || '';
    const flagged = m.steps.filter(st => st.notes && st.notes.length && !note(st.n)).length;
    const label = fv === 'reject' ? 'rejected' : !fv ? 'unreviewed' : 'approved';
    return { total: 1, marked: fv ? 1 : 0, problem: fv === 'reject' ? 1 : 0, flagged, label,
             cls: fv === 'reject' ? 'bad' : !fv ? 'warn' : 'ok',
             text: fv === 'reject' ? 'rejected' : !fv ? 'not reviewed'
               : flagged ? `approved · ${flagged} flag${flagged === 1 ? '' : 's'} accepted` : 'approved' };
  }
  const at = (n) => v[String(n)] || {};
  const total = m.steps.length;
  const marked = m.steps.filter(st => at(st.n).v).length;
  const problem = m.steps.filter(st => at(st.n).v === 'problem').length;
  const flagged = m.steps.filter(st => st.notes && st.notes.length && !(['ok', 'skip'].includes(at(st.n).v) && (at(st.n).note || '').trim())).length;
  const label = problem ? `${problem} problem` : flagged ? `${flagged} flagged` : marked < total ? `${total - marked} unreviewed` : 'approved';
  const text = problem ? `${problem} needs changes` : marked < total ? `${total - marked} unreviewed` : flagged ? `${flagged} need a reason` : 'approved';
  return { total, marked, problem, flagged, label, text, cls: problem ? 'bad' : (marked < total || flagged) ? 'warn' : 'ok' };
}

// ── one row per project: what needs the owner first ─────────────────────────
// fleet-serve /api/status. A daemon older than the page answers 404, which is "not here". In fixture
// mode this returns the parts (`demo`) and adapter-extras.js puts them together with the server's own
// rule. A row's sessions and questions come from the demo's grid and queue, so they cannot disagree with
// the pages it opens; status.json has what neither knows, with AGES (`*_ago`, seconds) for times.
const aged = (x, nowS) => (Array.isArray(x) ? x.map(v => aged(v, nowS)) : x && typeof x === 'object'
  ? Object.fromEntries(Object.entries(x).map(([k, v]) => (k.endsWith('_ago') ? [k.slice(0, -4), nowS - v] : [k, aged(v, nowS)]))) : x);
export async function getStatus() {
  if ((await ready()).mode === 'server') {
    try { return await get('/api/status'); }
    catch (e) { if (e && e.status === 404) return null; throw e; }
  }
  const nowS = Math.floor(Date.now() / 1000);
  const [f, list, pr, waits] = await Promise.all([fixture('status.json'), fixture('projects.json'), pairedFixture(), getWaiting()]);
  const s = aged(f, nowS);
  const row = async (p, key) => {
    const addr = key ? `${p.name}@${key}` : p.name;
    const cards = (await getGrid(addr).catch(() => ({}))).cards || [], names = (st) => cards.filter(c => c.status === st).map(c => c.name);
    const mine = waits.items.filter(i => i.project === addr).sort((a, b) => b.since - a.since), fresh = mine.filter(i => nowS - i.since < 3 * 86400).length;
    return { project: p.name, profile: p.profile, repo: '', github: 'none', prs: null, deploy: null,
      sessions: { total: cards.length, working: names('working'), need: names('need-you'), last: Math.max(0, ...cards.map(c => (c.age == null ? 0 : nowS - c.age))) },
      waiting: { read: true, fresh, older: mine.length - fresh, newest: mine[0] ? { text: mine[0].text, since: mine[0].since } : null },
      ...(key ? s.peer : s.self)[p.name] };
  };
  const local = { at: nowS, rows: await Promise.all((list.projects || []).map(p => row(p, ''))), read: s.read };
  if (!pr) return { demo: { local, answers: null, self: '' } };
  const { key } = pr.j.peer, up = pr.mode === 'online' ? s.peer_status || 200 : 0;
  const json = up === 200 ? { rows: await Promise.all(pr.j.projects.map(p => row(p, key))), machines: [{ self: true, read: s.peer_read }] } : null;
  return { demo: { local, self: pr.label, answers: [{ key, label: pr.peerLabel, last_seen: nowS - (up ? 4 : pr.j.peer.last_seen_ago), status: up, json }] } };
}

// ── the Claude accounts each profile runs on ───────────────────────────────
// fleet-serve /api/usage: `fleet-accounts list`'s data for the profiles the daemon lists. A
// daemon older than the line answers 404, which is "no line", like the two above. The fixture
// is the payload as served, its times already in words, so it reads the same whenever it runs.
export async function getUsage() {
  if ((await ready()).mode === 'server') {
    try { return await get('/api/usage'); }
    catch (e) { if (e && e.status === 404) return null; throw e; }
  }
  const u = await fixture('usage.json');
  // Its words are as served; the two times the Status page counts with move to now, or every window in
  // the demo would have started over months ago.
  const by = Math.floor(Date.now() / 1000) - (Number(u.at) || 0);
  for (const p of u.profiles || []) for (const a of [p, ...(p.accounts || [])]) for (const w of [a.five_hour, a.seven_day])
    if (w) { if (w.resets) w.resets += by; if (w.at) w.at += by; }
  // fleet-serve's mergeUsage, as fixtures: once a machine is paired every profile line says
  // whose it is. (The fixture vm's accounts are off, so it adds no line of its own.)
  const pr = await pairedFixture();
  return pr ? { ...u, profiles: (u.profiles || []).map(p => ({ ...p, profile: `${pr.label} · ${p.profile}` })) } : u;
}

// §4's payload, whichever end it came from. `overlay` replays the verbs performed in
// fixture mode so a pause you just asked for is visible on the card — on a server the
// fleet itself is the one that changes and there is nothing to replay.
// `fresh`: a read that decides what to DO (bring a lead up: reopen, wake, resume or start) asks
// the daemon to run the grid now rather than hand it the one it keeps for 2.5 s. Through the keep
// a lead that went lost a moment ago read as up, and the button said it was ready and did nothing.
export async function getGrid(project, sub = '', { fresh = false } = {}) {
  if ((await ready()).mode === 'server')
    return get(`/api/grid?project=${encodeURIComponent(project || '')}` + (sub ? `&sub=${encodeURIComponent(sub)}` : '') + (fresh ? '&fresh=1' : ''));
  // A sub-grid is its own fixture, named for the project and the sub-lead — the server
  // answers it from `fleet-grid.mjs --json --sub`, which draws only that team.
  if (sub) {
    try { return applyOverlay(await fixture(`grid-${project}-sub-${sub}.json`)); }
    catch { return applyOverlay({ project, sub: null, counts: {}, cards: [], free_worktrees: [] }); }
  }
  const chosen = FIXTURES.find(f => f.file === fixtureName());
  // The fixture picked in settings wins when it belongs to the project you opened;
  // otherwise the first fixture for that project. A project with no fixture gets the
  // empty one rather than the wrong fleet's cards, which would be a lie with a name on
  // it — the same reason fleet-read refuses to fall back to another session's transcript.
  // Another machine's project (`acme-api@vm`) is drawn from the fixture of the same NAME:
  // the fixtures are one sample fleet, and the address is the only thing that differs.
  const bare = bareName(project);
  const use = (chosen && chosen.project === bare) ? chosen
            : FIXTURES.find(f => f.project === bare)
            || FIXTURES.find(f => f.file === 'grid-empty.json');
  const g = await fixture(use.file);
  // The project you opened is the project the header names, even when the payload came
  // from the shared empty fixture. A screen headed by another fleet's name is exactly
  // the confusion §4 is trying to prevent.
  return applyOverlay(project ? { ...g, project } : g);
}

// The checkouts the `n` (new session) picker offers. The phone has no filesystem of its
// own, so this is a read the daemon has to answer — it is the TUI's discoverCheckouts()
// over CLAUDE_FLEET_ROOT / ~/.config/ghostfleet/checkouts, not something the client can
// guess.
export async function getCheckouts(project) {
  if ((await ready()).mode === 'server') return get(`/api/checkouts?project=${encodeURIComponent(project || '')}`);
  return fixture('checkouts.json');
}

// What one session left listening, running or booted (lib/ports.mjs), for its Details. A
// READ OF THE LAST SCAN, never a scan: the daemon answers from a file the governor rewrites
// every five minutes, so opening Details costs this machine nothing.
export async function getPorts(project, session) {
  if ((await ready()).mode === 'server')
    return get(`/api/ports?project=${encodeURIComponent(project || '')}&session=${encodeURIComponent(session)}`);
  // As the daemon answers: Refresh and Stop for a direct localhost request only, and Stop never
  // in a work-profile project (the demo's acme-api is one, so its Details never offers a Stop;
  // scratch's leftovers fixture is the demo's personal one).
  const local = (() => { try { return localStorage.getItem(LS.local) === '1'; } catch { return false; } })();
  const work = await fixture('projects.json').then(p => (p.projects || p).find?.(x => x.name === bareName(project))?.profile === 'work', () => false);
  try {
    const j = await fixture(`ports-${bareName(project)}-${session}.json`);
    return { ...j, items: (j.items || []).filter(i => !fixtureStopped.has(portsKey(project, session, i))), can_refresh: local, can_stop: local && !work };
  } catch { return { ok: true, session, at: null, state: null, items: [], can_refresh: false, can_stop: false }; }
}
// What a session can be switched to, per agent, and what it runs now: fleet-model's own model
// lists, the agent its marker names, its model, and a switch still waiting on its turn
// (fleet-serve /api/models). Read when the Switch agent sheet opens, never polled.
export async function getModels(project, session) {
  if ((await ready()).mode === 'server')
    return get(`/api/models?project=${encodeURIComponent(project || '')}&session=${encodeURIComponent(session)}`);
  // As the daemon answers, from the card the fixture draws and what a switch made of it.
  const models = await fixture('models.json');
  const g = await getGrid(project).catch(() => ({ cards: [] }));
  const c = (g.cards || []).find(x => x.name === session) || {};
  const w = /^([a-z0-9_-]+)(?: \(([^)]+)\))?$/.exec(c.switching || '');
  return { ok: true, project, session, models, agent: c.agent || 'claude', model: c.model || null,
           switching: w ? { agent: w[1], model: w[2] || null } : null, failed: null };
}
// The fixture's stops: what was stopped this page load, so Details shows it gone. An item the
// fixture marks `ignores_term` stays up after a TERM, which is the only way to see the second
// confirmation (KILL) without a process that really ignores one.
const fixtureStopped = new Set();
const fixtureTermed = new Set();
const portsKey = (project, session, i) => `${bareName(project)}/${session}/${i.kind}:${i.pid || i.id || i.udid}`;
// A scan now. The daemon takes it from a direct localhost request only (`can_refresh` on the
// read says whether this is one), so the phone never draws the button that would ask.
export async function refreshPorts(project) {
  if ((await ready()).mode === 'server') {
    let r;
    try {
      r = await net(baseUrl() + `/api/ports/refresh?project=${encodeURIComponent(project || '')}`,
        { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', ...(haveToken() ? { Authorization: `Bearer ${token}` } : {}) }, body: '{}' });
    } catch (e) { throw new OfflineError(String(e && e.message || e)); }
    const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
    if (!j.ok) throw new Error(j.text || `HTTP ${r.status}`);
    return j;
  }
  return { ok: true, at: Math.floor(Date.now() / 1000) };
}
// Stop ONE item a session left, as Details showed it (`want`: its kind, and its pid, start and
// command, or its container id, or its UDID). `kill` only after a TERM left it running. The
// daemon answers a direct localhost request only (`can_stop` on the read), and a refusal of
// the item is a 409 with the reason, which this throws as the error's text.
export async function stopPorts(project, session, want, kill = false) {
  if ((await ready()).mode === 'server') {
    let r;
    try {
      r = await net(baseUrl() + `/api/ports/stop?project=${encodeURIComponent(project || '')}&session=${encodeURIComponent(session)}`,
        { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', ...(haveToken() ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ want, kill: kill === true }) });
    } catch (e) { throw new OfflineError(String(e && e.message || e)); }
    const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
    if (!j.ok) throw new Error(j.text || `HTTP ${r.status}`);
    return j;
  }
  const read = await getPorts(project, session);
  if (!read.can_stop) throw new Error('fixture: a stop is made from this machine only, and never in a work-profile project');
  const j = await fixture(`ports-${bareName(project)}-${session}.json`).catch(() => ({ items: [] }));
  const it = (j.items || []).find(i => i.kind === want?.kind && (i.pid || i.id || i.udid) === (want.pid || want.id || want.udid));
  if (!it) throw new Error('fixture: nothing matches — it may have stopped already');
  const k = portsKey(project, session, it);
  if (kill && !fixtureTermed.has(k)) throw new Error('fixture: KILL is a second confirmation — send TERM first');
  if (it.ignores_term && !kill) { fixtureTermed.add(k); return { ok: true, result: 'still-running', text: `fixture: sent TERM to pid ${it.pid}; it is still running`, item: it }; }
  fixtureStopped.add(k);
  return { ok: true, result: 'stopped', text: `fixture: stopped ${it.kind === 'listen' ? ':' + it.port : it.name}, nothing ran`, item: it };
}

// The per-session auto-nudge state. Deliberately NOT bolted onto §4: that schema is
// "exactly what cardLines() consumes" and this is not one of those fields, so it gets
// its own read rather than widening the one the whole design leans on.
export async function getSettings(project) {
  if ((await ready()).mode === 'server') return get(`/api/settings?project=${encodeURIComponent(project || '')}`);
  try { return await fixture(`settings-${project}.json`); }
  catch { return { global_nudge: false, sessions: {} }; }
}

// 20 messages and an explicit "load more" (§11.3). The bound is about not pulling 46 MB
// down a tunnel on cellular — it is a performance decision, not a security control, and
// the content itself is served unredacted.
export const PAGE = 20;
// `opts` is get()'s: { etag, signal }. Only the newest page is polled, so only it is worth
// asking conditionally; a page reached with `before` is fetched once, when asked for. And `limit`, for a
// look at more of a conversation than a screen shows (web/ui/sent.js).
export async function getSession(project, session, before = null, opts = {}) {
  if ((await ready()).mode === 'server') {
    const q = `/api/session?project=${encodeURIComponent(project || '')}&session=${encodeURIComponent(session)}` +
              `&limit=${opts.limit || PAGE}` + (before ? `&before=${encodeURIComponent(before)}` : '');
    return get(q, opts);
  }
  // Fixture mode paginates locally over the whole file, so the client walks the same
  // cursor path it will walk against the server.
  let all;
  try { all = await fixture(`session-${bareName(project)}-${session}.json`); }
  catch {
    // fleet-read's own answer for a session that exists but has not taken a turn. Not
    // an empty screen: "no messages" and "no transcript yet" are different facts.
    return { session, total: 0, messages: [], next_before: null,
             note: `no transcript for '${session}' yet — it hasn't taken a turn.` };
  }
  // Anything sent from this client during this session of the app, appended in order —
  // the transcript is what the chat reconciles its optimistic bubble against, so a fixture
  // that never echoes a send cannot exercise that at all.
  const msgs = [...(all.messages || []), ...(overlay.sent.get(session) || [])];
  // ...and what is still WAITING, the field /api/session serves beside the newest page.
  const queue = before == null ? (overlay.queue.get(session) || []).map((text, i) => ({ at: i, text })) : undefined;
  const upTo = before == null ? msgs.length : msgs.findIndex(m => String(m.ts) === String(before));
  const end = upTo < 0 ? msgs.length : upTo;
  const start = Math.max(0, end - (opts.limit || PAGE));
  return { ...all, total: msgs.length, messages: msgs.slice(start, end),
           next_before: start > 0 ? String(msgs[start].ts) : null, ...(queue ? { queue } : {}) };
}

// The session's real pane — `capture-pane -p -e`, escapes and all.
//
// Why this exists next to getSession() rather than instead of it: getSession cannot show
// a command. It goes through `fleet-read --json`, whose payload is {ts, role, text} —
// assistant and user prose — so tool calls, the commands inside them and their results
// are absent from the wire, not merely unrendered. The first person to use this app said
// both halves of that out loud ("it doesn't look like a normal chat and I can't see the
// commands that is running"), and the fix is the one CLAUDE.md already prescribes for
// every other question about a session: read the pane, because THE PANE IS THE TRUTH.
//
// The list stays reachable. It reads better for scrolling back through prose, it is
// paginated over the whole transcript rather than bounded by what is on screen, and the
// pane cannot replace either of those.
export async function getPane(project, session, scrollback = 0) {
  if ((await ready()).mode === 'server') {
    return get(`/api/pane?project=${encodeURIComponent(project || '')}&session=${encodeURIComponent(session)}`
             + (scrollback ? `&scrollback=${scrollback}` : ''));
  }
  // Fixture mode carries a REAL capture — one of a working session mid-turn, one of a
  // live permission dialog — because the thing being checked is a renderer, and a
  // hand-written escape sequence would only prove it can parse what I thought to write.
  try { return await fixture(`pane-${bareName(project)}-${session}.json`); }
  catch {
    return { session, pane: '', rows: 0, cols: 0,
             note: `no pane captured for '${session}' in fixture mode.` };
  }
}

// The key this phone's last project list is sealed with (fleet-serve /api/list-key, read only on a
// live token; web/src/listcache.js does the sealing). null where there is none to have: fixtures, a
// desk on local trust, a daemon from before it.
export async function getListKey() {
  if ((await ready()).mode !== 'server') return null;
  try { const j = await get('/api/list-key'); return j && typeof j.key === 'string' ? j.key : null; }
  catch (e) { if (e && e.status === 404) return null; throw e; }
}

// Every fleet on this machine and its sessions, in ONE read (fleet-serve /api/digest, the
// fleet_digest tool's json). The shared Board draws a boat per session for every project at
// once; asking each project's grid instead is one fleet-grid run per project on every poll.
// Only this machine's fleets: a paired host's projects are not in it, and the caller reads
// their grids. Fixtures have no digest and answer null, which means "read the grids".
export async function getDigest() {
  if ((await ready()).mode !== 'server') return null;
  try { return await get('/api/digest'); }
  catch (e) { if (e && (e.status === 404 || e.status === 502)) return null; throw e; }
}

// What was done to the fleet, newest last (fleet-serve /api/audit, the hash-chained log).
// Fixtures have no daemon to have logged anything, so they answer with what THIS client did
// in this page (auditLog), in the daemon's row shape, marked as recorded and not executed.
export async function getAudit(limit = 100) {
  if ((await ready()).mode === 'server') return get(`/api/audit?limit=${Math.min(500, Math.max(1, limit))}`);
  return { ok: true, fixture: true, rows: audit.map(a => ({
    ts: Math.floor(a.at), client: 'this device', verb: a.tool, project: (a.args && a.args.project) || '',
    subject: (a.args && (a.args.session || a.args.name || a.args.path || a.args.host)) || '-',
    result: /^refused/.test(a.result) ? 'refused' : 'ran', output: a.result, args: a.args })) };
}

// ── auth (the passkey's three requests) ───────────────────────────────────
// Here rather than in passkey.js so that "only api.js talks to the network" is true
// without an exception — an exception is how a second base URL gets introduced, and
// then the app is half-pointed at the server and half at nothing.
//
// AND THE SERVER'S OWN WORDS WHEN IT REFUSES. `${kind} → HTTP 403` is what a phone was
// given for twenty minutes: /api/auth/register refuses in two ways, both of them the only
// thing that says what to do next — "no enrolment is open. On the Mac: fleet-serve enroll
// <client-id>" and "wrong or missing enrolment code" — and this file was throwing the
// sentence away and reporting the number. A button that does nothing is what that looks
// like from the phone.
async function authFetch(kind, path, init) {
  let r;
  try { r = await net(baseUrl() + path, init); }
  catch (e) { throw new OfflineError(String((e && e.message) || e)); }
  slid(r);
  const j = await r.json().catch(() => null);
  // The status and Retry-After travel with the sentence: the lock screen says how long a
  // 429 lasts, and "refused" and "rate limited" are different instructions to a thumb. So does the
  // rest of the body: a ghost refused for memory carries its Spanish and its figures there.
  if (!r.ok) throw Object.assign(new Error((j && (j.text || j.error)) || `${kind} → HTTP ${r.status}`),
    { status: r.status, retryAfter: Number((r.headers && r.headers.get && r.headers.get('Retry-After')) || 0) || 0, json: j });
  return j;
}
export async function authChallenge() {
  await ready();
  return authFetch('challenge', '/api/auth/challenge', { cache: 'no-store' });
}
// Would this code be taken? The register request's own gate, asked before the sensor is: a
// scanned code that expired or was used says so without costing a Face ID. Nothing is consumed.
export async function checkEnrolCode(code) {
  await ready();
  return authFetch('register', '/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, check: true }),
  });
}
export async function authPost(kind, body) {     // kind: 'register' | 'assert'
  await ready();
  const j = await authFetch(kind, `/api/auth/${kind}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  setToken(j.token, j.expires_at);
  return j;
}

// ── push (docs/mobile.md §9) ──────────────────────────────────────────────
// Three calls, all behind the same session token as everything else, which is the whole
// access control: a subscription receives fleet state, so taking one out is exactly as
// hard as reading it. Fixture mode has no push at all and says so rather than pretending
// — there is no server to send one, and a toggle that appears to work would be worse than
// an absent one.
export async function pushKey() {
  if ((await ready()).mode !== 'server') return null;
  return get('/api/push/key');
}
export async function pushSubscribe(sub) {
  if ((await ready()).mode !== 'server') throw new Error('push needs a real fleet-serve, not fixtures');
  if (!haveAccess()) throw new AuthError('no live session token');
  return authFetch('subscribe', '/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(sub),
  });
}
export async function pushUnsubscribe(endpoint) {
  if ((await ready()).mode !== 'server') return { ok: true, removed: 0 };
  if (!haveAccess()) throw new AuthError('no live session token');
  return authFetch('unsubscribe', '/api/push/unsubscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ endpoint }),
  });
}

// ── writes ────────────────────────────────────────────────────────────────
// `assertion` is the fresh WebAuthn assertion for a destructive verb. It is passed
// through to the server, which is what decides whether it counts.
// ── a photo, on its way to becoming a file on the Mac ─────────────────────
// THE ORIGINAL BYTES GO UP. The obvious client-side plan is to downscale first —
// createImageBitmap, a canvas, toBlob — and every measurement behind that (docs/
// attachments.md §3-§4) was taken in Chrome on macOS. An iPhone hands out HEIC, and
// whether Safari's createImageBitmap decodes a HEIC Blob is unmeasured. Sending what the
// picker gave us and converting on the Mac (sips) means the answer does not matter, which
// on a feature that has already been reported broken three times is worth the bytes.
//   Its own route, not a verb, because it is the one request that legitimately carries
// megabytes and the body cap is per purpose (bin/fleet-serve.mjs).
// The same number bin/fleet-serve.mjs enforces. Stated twice on purpose — the server's
// copy is the control and this one is the courtesy — and asserted equal in the suite so
// they cannot drift into a client that refuses what the server would have taken.
// ── Jarvis (docs/jarvis.md) ───────────────────────────────────────────────
// What Jarvis is on this machine — its project, whether it can hear, what waits on the
// owner's yes. The fixture answers with a Jarvis that cannot hear, because it cannot: there
// is no microphone path without a daemon to transcribe on, and a talk button that seemed to
// work against fixtures would be the toggle-that-pretends §9 warns about.
export async function getJarvis() {
  if ((await ready()).mode === 'server') return get('/api/jarvis');
  // The fixture answers the way the daemon does when Jarvis is switched off: a 404, which is
  // how a screen opened before the project list (a #jarvis link) learns the switch.
  const pj = await fixture('projects.json');
  if (pj.jarvis_enabled === false) { const e = new Error('/api/jarvis → HTTP 404'); e.status = 404; throw e; }
  const j = await fixture('jarvis.json');
  return { ...j, pending: (j.pending || []).filter(p => !overlay.answered.has(p.id)) };
}
// A yes carries a fresh assertion (the daemon refuses one without); a no does not need one.
export async function jarvisConfirm(id, answer, assertion = null) {
  if ((await ready()).mode !== 'server') {
    overlay.answered.add(id);
    record('jarvis_confirm', { id, answer }, 'ok (fixture — recorded, not executed)');
    return { ok: true, id, answer, told: false, text: `fixture: ${answer} recorded for ${id}, nothing ran` };
  }
  if (!haveAccess()) throw new AuthError('no live session token');
  const j = await authFetch('confirm', '/api/jarvis/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
               ...(assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {}) },
    body: JSON.stringify({ id, answer }),
  });
  record('jarvis_confirm', { id, answer }, 'ok');
  return j;
}
// ── automations (EXPERIMENTAL, lib/automations.mjs) ─────────────────────────
// Server only. Fixture mode answers the way a daemon with the switch off does, a 404, so the
// screen has exactly one "not here" path. A save holding start or stop carries a fresh
// assertion; without one the daemon answers 428 with needs:'passkey' — NOT 401, which this
// client reads as a dead session token.
export async function getAutomations() {
  if ((await ready()).mode !== 'server') { const e = new Error('/api/automations → HTTP 404'); e.status = 404; throw e; }
  return get('/api/automations');
}
// `signal` lets a caller that stopped waiting let the request go (claude-signin.jsx says why).
async function autoPost(kind, path, body, assertion = null, { signal } = {}) {
  if ((await ready()).mode !== 'server') throw new Error('this needs a real fleet-serve, not fixtures');
  if (!haveAccess()) throw new AuthError('no live session token');
  const sent = token;
  const r = await authFetch(kind, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sent}`,
               ...(assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {}) },
    body: JSON.stringify(body || {}),
    ...(signal ? { signal } : {}),
  }).catch((e) => { if (e.status === 401 || e.status === 403) refused(sent); throw e; });
  record(kind, body && (body.id || body.slug || (body.automation && body.automation.name) || (body.ghost && body.ghost.name)) || '', 'ok');
  return r;
}
export const saveAutomation = (automation, assertion) => autoPost('automation_save', '/api/automations', { automation }, assertion);
export const deleteAutomation = (id) => autoPost('automation_delete', '/api/automations/delete', { id });
export const runAutomation = (id, assertion) => autoPost('automation_run', '/api/automations/run', { id }, assertion);
export const automationsSeen = () => autoPost('automation_seen', '/api/automations/seen', {});
export const automationDraft = (messages, draft) => autoPost('automation_draft', '/api/automations/draft', { messages, draft });
// ── which app the owner uses: Ghosts or Ghostfleet (web/ui/mode.jsx) ──────────────────────────
// The daemon keeps it (fleet-serve /api/ui-mode), so the phone and the desktop open on the same
// one. Fixture mode has no daemon to keep it in, so it keeps it the way it keeps everything else
// it pretends to serve: in this browser.
const FIXTURE_UI_MODE = 'gf.fixture.uimode';
// { mode, chosen }: the app to open, and whether the person picked it or it is the default. The
// demo's server is web/fixtures/, whose ui-mode.json is a daemon's answer for somebody who has not
// chosen: the demo opens as it does for a new person.
export async function getUiMode() {
  if ((await ready()).mode !== 'server') {
    let mine = null;
    try { mine = localStorage.getItem(FIXTURE_UI_MODE); } catch {}
    return mine ? { mode: mine, chosen: true } : fixture('ui-mode.json');
  }
  const r = await get('/api/ui-mode');
  return { mode: (r && r.mode) || null, chosen: !!(r && r.mode) && r.chosen !== false };
}
export async function setUiMode(mode) {
  if ((await ready()).mode !== 'server') { try { localStorage.setItem(FIXTURE_UI_MODE, mode); } catch {} return { ok: true, mode }; }
  return autoPost('ui_mode', '/api/ui-mode', { mode });
}
// ── ghosts (lib/ghosts.mjs) ──────────────────────────────────────────────────
// Server only, like automations: fixture mode answers the way a daemon without them would, a 404,
// so the screen has one "not here" path. Every verb is one route of lib/ghosts.mjs, the same one
// fleet-ghost calls. Making or removing one starts or stops a session, so those carry a fresh
// assertion; without one the daemon answers 428 with needs:'passkey', as an automation save does.
// The ghosts (lib/ghosts.mjs), with each one's card. Fixture mode shows a small team of them, so
// the demo has the page too; making or changing one needs a real daemon (autoPost says so).
export async function getGhosts() {
  if ((await ready()).mode !== 'server') {
    const j = await fixture('ghosts.json');
    // The one that stands on Claude's question has waited as long as its row says, on whatever day this is read.
    const asked = (g) => (g.opening ? { ...g, opening: { ...g.opening, at: Math.floor(Date.now() / 1000) - (g.age || 0) } } : g);
    return links.roster({ ...j, ghosts: (j.ghosts || []).map(asked).map(logins.roster).map(lessons.roster) });
  }
  return get('/api/ghosts');
}
export async function ghostVerb(verb, body, assertion = null) {
  if (LOGIN_VERBS.has(verb) && (await ready()).mode !== 'server') return logins.verb(verb, body || {});
  if ((verb === 'lesson' || verb === 'learn') && (await ready()).mode !== 'server') return lessons.verb(verb, body || {});
  if (/^(link|link-edit|unlink)$/.test(verb) && (await ready()).mode !== 'server') return links.verb(verb, body || {});
  return autoPost(`ghost_${verb.replace('-', '_')}`, `/api/ghosts/${verb}`, body, assertion);
}
// WHAT A GHOST LEARNED, AS A FIXTURE: Keep, Undo and the switch answer in the server's shape
// (lib/ghost-learn.mjs viewOf), from fixtures/ghosts.json and a state kept in this page, so the demo's one
// summary can be used. An Undo moves a lesson between the list and what was put away, both ways.
const lessons = (() => {
  const mine = new Map();
  const roster = (g) => (mine.has(g.slug) ? { ...g, lessons: mine.get(g.slug) } : g);
  const verb = async (v, body) => {
    record(`ghost_${v}`, { slug: body.slug, ...(v === 'learn' ? { on: body.on === true } : { id: body.id, do: body.do }) }, 'ok (fixture — recorded, not executed)');
    const g = (await fixture('ghosts.json')).ghosts.find(x => x.slug === body.slug), s = structuredClone(mine.get(body.slug) || g?.lessons || null);
    if (!s) throw Object.assign(new Error('that ghost has learned nothing yet'), { status: 404 });
    if (v === 'learn') s.on = body.on === true;
    else {
      const x = [...s.list, ...s.away].find(l => l.log === body.id), out = s.away.includes(x);
      if (!x) throw Object.assign(new Error('that is undone already'), { status: 409 });
      const line = s.days.flatMap(d => d.lines).find(l => l.id === x.id);
      if (body.do === 'keep') { Object.assign(x, { kept: true, new: false }); if (line) line.state = 'kept'; }
      else {
        s.list = s.list.filter(l => l !== x); s.away = s.away.filter(l => l !== x);
        if (out) { delete x.why; s.list.unshift(x); } else s.away.unshift({ ...x, why: 'owner' });
        if (line) line.state = line.what === 'learned' ? (out ? (x.kept ? 'kept' : 'open') : 'undone') : (out ? 'undone' : 'away');
      }
    }
    mine.set(body.slug, s);
    return { ok: true, lessons: s };
  };
  return { roster, verb };
})();
// THE OPEN SESSIONS THAT CAN BECOME A GHOST (lib/ghost-links.mjs openLeads): each project's lead, with
// its state and none of its words. Making one a ghost is the verb `link`, changing it `link-edit`, and
// turning it back `unlink`, all by ghostVerb above; none starts or stops anything, so none takes a passkey.
export async function getGhostSessions() {
  if ((await ready()).mode !== 'server') return links.offer();
  return get('/api/ghosts/sessions');
}
// ...and as a fixture: the three verbs in the server's shape, kept in this page. `acme-api` is the one whose
// conversation the demo has.
const links = (() => {
  const mine = new Map();
  const open = async () => (await fixture('ghost-sessions.json')).sessions;
  const free = async () => (await open()).filter(s => ![...mine.values()].some(g => g.project === s.project));
  const roster = async (j) => ({ ...j, ghosts: [...j.ghosts, ...mine.values()], ...((await free()).length ? { from_session: true } : {}) });
  const verb = async (v, body) => {
    record(`ghost_${v.replace('-', '_')}`, body, 'ok (fixture — recorded, not executed)');
    const no = (status, text) => Object.assign(new Error(text), { status });
    if (v === 'link') {
      const s = (await free()).find(x => x.project === body.project);
      if (!s) throw no(404, 'there is no open session of that project to make a ghost of');
      const slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'session';
      if (mine.has(slug) || (await fixture('ghosts.json')).ghosts.some(g => g.slug === slug)) throw no(400, `there is already a ghost named ${body.name}`);
      mine.set(slug, { name: body.name, slug, color: body.color, about: '', created: Math.floor(Date.now() / 1000), linked: true, msg: '', role: '', principal: false, heartbeat: 0, setup: null,
        routines: [], asks: [], holds: [], skills: [], learned: [], lessons: null, project: s.project, project_name: s.project_name, session: s.session, status: s.status, age: s.age,
        card: { name: s.session, status: s.status, agent: 'claude', age: s.age, asleep: false, lost: false, exited: false, lead: true } });
      return { ok: true, ghost: mine.get(slug) };
    }
    const g = mine.get(body.slug);
    if (!g) throw no(404, 'there is no such ghost made from a session');
    if (v === 'unlink') mine.delete(body.slug); else mine.set(body.slug, { ...g, ...body.patch });
    return { ok: true, ghost: mine.get(body.slug) || g };
  };
  return { offer: async () => ({ ok: true, sessions: await free() }), roster, verb };
})();
// ── A GHOST'S BROWSER, ITS SIGN-INS AND THE DOORS FOR TEXTS, AS FIXTURES (docs/ghosts/browser.md §9)
// The demo answers these verbs the way the server does, from fixtures/ghost-logins.json and a
// state kept in this page, so every sheet of web/ui/ghost-logins.jsx can be opened and used
// without a daemon. Each answer has the server's shape and nothing more.
//   A TYPED VALUE IS NEVER KEPT, as on the server: signin-save's `values` and source-save's only
// turn the ref they fill to `set: true`, and are dropped. The call log (record) gets the verb and
// the slug or id, as autoPost writes it, never the body. A minted text key is in sms-token's
// answer and nowhere in this state, which keeps its id alone.
const LOGIN_VERBS = new Set(['browser', 'browser-show', 'browser-hide', 'signins', 'signin-save', 'signin-remove', 'signin-forget',
  'sources', 'source-save', 'sms', 'sms-token', 'sms-token-revoke', 'sms-mac']);
const logins = (() => {
  let base = null;
  const on = new Map(), mode = new Map();
  // Which store names hold a value, as the server's `has` answers it: the fixture's own, and every
  // name a save in this page filled. Names only; a value never reaches this module's state.
  const stored = new Set();
  const load = async () => {
    if (!base) {
      const j = await fixture('ghost-logins.json');
      base = { signins: JSON.parse(JSON.stringify(j.signins || {})), sources: JSON.parse(JSON.stringify(j.sources || [])),
               sms: JSON.parse(JSON.stringify(j.sms || { tokens: [], mac: { here: false, on: false, fda: false }, url: '' })) };
      for (const list of Object.values(base.signins))
        for (const r of list) for (const ref of [r.password, r.otp && r.otp.seed, r.otp && r.otp.imap && r.otp.imap.password])
          if (ref && ref.source === 'ghostfleet' && ref.set) stored.add(ref.item);
    }
    return base;
  };
  const refused = (status, text, more = {}) => Object.assign(new Error(text), { status, json: { ok: false, text, ...more } });
  const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
  const uses = (g) => (on.has(g.slug) ? on.get(g.slug) : !!(g.guard && g.guard.usesBrowser));
  const roster = (g) => {
    if (!on.has(g.slug) && !mode.has(g.slug)) return g;
    const u = uses(g);
    return { ...g, guard: { ...(g.guard || { switches: {}, rules: [], allows: [] }), usesBrowser: u },
             browser: { mode: !u ? 'off' : mode.get(g.slug) || (g.browser && g.browser.mode !== 'off' ? g.browser.mode : 'stopped') } };
  };
  const ready = (s) => s.id === 'ghostfleet' || (!!s.command && Object.values(s.secrets || {}).every(x => x.set));
  const sourcesOf = (b) => b.sources.map(s => ({ ...s, ready: ready(s) }));
  const refOf = (r, made) => {
    if (made) return { source: 'ghostfleet', item: made, set: true };
    if (!r || typeof r !== 'object') throw refused(400, 'a ref is { source, item }');
    const src = base.sources.find(s => s.id === r.source);
    if (!src || typeof r.item !== 'string' || !r.item) throw refused(400, `there is no source '${String(r.source).slice(0, 24)}', or no item`);
    return { source: r.source, item: r.item, set: r.source === 'ghostfleet' ? stored.has(r.item) : ready(src) };
  };
  const verb = async (v, body) => {
    const b = await load();
    // The call log gets what autoPost would send it: the verb and the slug or id. Never the body.
    record(`ghost_${v.replace(/-/g, '_')}`, { ...(body.slug ? { slug: body.slug } : {}), ...(body.id ? { id: body.id } : {}) }, 'ok (fixture — recorded, not executed)');
    if (v === 'browser') {
      const g = (await fixture('ghosts.json')).ghosts.find(x => x.slug === body.slug);
      if (!g) throw refused(404, 'no such ghost');
      const was = uses(g);
      on.set(body.slug, !!body.on); mode.delete(body.slug);
      return { ok: true, on: !!body.on, restart: !!body.on !== was && (g.status === 'working' || g.status === 'ready') };
    }
    if (v === 'browser-show') {
      const r = await fixture('ghosts.json');
      if (r.browser_display === false && body.how !== 'view') throw refused(409, 'this machine has no display to open a window on', { needs: 'view' });
      mode.set(body.slug, body.how === 'view' ? 'view' : 'visible');
      return { ok: true, mode: mode.get(body.slug) };
    }
    if (v === 'browser-hide') { mode.set(body.slug, 'headless'); return { ok: true, mode: 'headless' }; }
    if (v === 'signins') return { ok: true, signins: (b.signins[body.slug] || []).map(s => JSON.parse(JSON.stringify(s))), sources: sourcesOf(b).map(s => ({ id: s.id, label: s.label, ready: s.ready })) };
    if (v === 'signin-save') {
      const s = body.signin || {}, list = b.signins[body.slug] || (b.signins[body.slug] = []);
      const id = s.id || hex(4), at = list.findIndex(x => x.id === id);
      if (s.id && at < 0) throw refused(404, 'that is not one of this ghost\'s sign-ins');
      let origin;
      try { origin = new URL(String(s.origin || '')).origin; } catch { origin = ''; }
      if (!/^https?:\/\/[^/?#\s\\]+\/?$/i.test(String(s.origin || '').trim()) || !origin) throw refused(400, 'a sign-in\'s site is its origin, like https://portal.example.com');
      // What was typed decides only which names now hold a value. The values themselves go no further.
      const typed = new Set(Object.entries(body.values || {}).filter(([, x]) => typeof x === 'string' && x).map(([k]) => k));
      const name = (part) => `SIGNIN_${id.toUpperCase()}_${part}`;
      const made = { password: typed.has('password') && name('PASSWORD'), seed: typed.has('seed') && name('SEED'), imap: typed.has('imap_password') && name('IMAP') };
      for (const n of Object.values(made)) if (n) stored.add(n);
      const o = s.otp || { method: 'none' };
      const rec = { id, label: String(s.label || ''), origin, username: s.username && typeof s.username === 'object' ? refOf(s.username) : String(s.username || ''),
        password: refOf(s.password, made.password),
        otp: o.method === 'totp' ? { method: 'totp', seed: refOf(o.seed, made.seed) }
          : o.method === 'email' ? { ...o, imap: { ...o.imap, port: Number(o.imap.port) || 993, password: refOf(o.imap.password, made.imap) } }
          : { ...o } };
      // Its login page stays while its site does, as on the server; a save never sets one.
      if (at >= 0 && list[at].login && list[at].origin === origin) rec.login = list[at].login;
      if (at < 0) list.push(rec); else list[at] = rec;
      return { ok: true, signin: rec, text: `sign-in "${rec.label}" saved` };
    }
    if (v === 'signin-remove') {
      const list = b.signins[body.slug] || [];
      if (!list.some(x => x.id === body.id)) throw refused(404, 'that is not one of this ghost\'s sign-ins');
      b.signins[body.slug] = list.filter(x => x.id !== body.id);
      for (const p of ['PASSWORD', 'SEED', 'IMAP']) stored.delete(`SIGNIN_${String(body.id).toUpperCase()}_${p}`);
      return { ok: true, text: 'sign-in removed' };
    }
    if (v === 'signin-forget') {
      const x = (b.signins[body.slug] || []).find(r => r.id === body.id);
      if (!x) throw refused(404, 'that is not one of this ghost\'s sign-ins');
      delete x.login;
      return { ok: true, text: `sign-in "${x.label}" will ask again which page is its login` };
    }
    if (v === 'sources') return { ok: true, sources: sourcesOf(b) };
    if (v === 'source-save') {
      const s = b.sources.find(x => x.id === body.id);
      if (!s || s.id === 'ghostfleet') throw refused(400, 'that source needs no setting up');
      if (body.command !== undefined) {
        if (body.command && !/^\/[^\0\r\n]+$/.test(body.command)) throw refused(400, 'the command is an absolute path to a program');
        s.command = body.command || null;
      }
      if (body.server !== undefined && s.id === 'bitwarden') s.server = body.server || null;
      for (const [k, x] of Object.entries(body.values || {})) if (typeof x === 'string' && x && s.secrets[k]) s.secrets[k] = { ...s.secrets[k], set: true };
      return { ok: true, source: { ...s, ready: ready(s) } };
    }
    if (v === 'sms') return { ok: true, tokens: b.sms.tokens.map(x => ({ ...x })), mac: { ...b.sms.mac }, url: b.sms.url };
    if (v === 'sms-token') {
      const id = `sm_${hex(8)}`;
      b.sms.tokens.push({ id, at: new Date().toISOString(), last: null });
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      return { ok: true, id, token: `gfsms_${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`, url: b.sms.url };
    }
    if (v === 'sms-token-revoke') {
      if (!b.sms.tokens.some(x => x.id === body.id)) throw refused(404, 'no such door for texts here');
      b.sms.tokens = b.sms.tokens.filter(x => x.id !== body.id);
      return { ok: true, id: body.id, revoked: true };
    }
    if (v === 'sms-mac') {
      if (!b.sms.mac.here) throw refused(409, 'this machine is not a Mac, so it has no Messages to read');
      b.sms.mac = { ...b.sms.mac, on: !!body.on };
      return { ok: true, mac: { ...b.sms.mac } };
    }
    throw refused(404, `no such endpoint: /api/ghosts/${v}`);
  };
  // Connected apps draws the same doors (fleet-serve /api/connect/apps `sms`), so a revoke in
  // either place is gone from both.
  const doors = async () => (await load()).sms.tokens.map(x => ({ id: x.id, kind: 'sms', created: x.at, last_used: x.last, host: 'this machine', host_key: '' }));
  const shut = async (id) => { const b = await load(); b.sms.tokens = b.sms.tokens.filter(x => x.id !== id); };
  // How a ghost's browser is shown now, as the roster would say it: what the live view's open asks.
  const modeOf = async (slug) => {
    const g = (await fixture('ghosts.json')).ghosts.find(x => x.slug === slug);
    return g ? ((roster(g).browser || {}).mode || 'off') : '';
  };
  return { roster, verb, doors, shut, modeOf };
})();
// Whether this machine's screen can be used, read now rather than from the roster's minute-old
// answer: { here, mac? } (lib/ghost-screen.mjs screenState). The Mac's setup sheet asks it while it
// waits for the owner's switches in System Settings. Server only: the demo has no Mac to ask.
export async function getGhostScreenHere() {
  if ((await ready()).mode !== 'server') throw new Error('this needs a real fleet-serve, not fixtures');
  return get('/api/ghosts/screen-here');
}
// ── Claude on this machine: signed in or not, and a sign-in to finish (web/ui/claude-signin.jsx) ──
// { signedIn: true|false|null, waiting }. null is unknown, which opens nothing: a daemon from before
// the route (404), and the demo, whose fixture says it is signed in. The sign-in itself comes from
// a fixture in the demo too, which has none: the sheet says so instead of pretending.
export async function getClaudeAccount() {
  if ((await ready()).mode !== 'server') return fixture('claude-account.json').catch(() => ({ signedIn: null, waiting: [] }));
  try { return await get('/api/ghosts/claude'); }
  catch (e) { if (e?.status === 404) return { signedIn: null, waiting: [] }; throw e; }
}
// A refusal carries its reason (`json.reason`, lib/ghosts.mjs openSignin), and the sheet says it in
// words: so a fixture's refusal carries its JSON too, as the daemon's does through authFetch.
// `again` is over a sign-in Claude still counts as one, and the server asks a passkey for it.
export async function openClaudeSignin({ signal, again = false, assertion = null } = {}) {
  if ((await ready()).mode !== 'server') {
    const r = await net(`./fixtures/claude-signin.json${again ? '?again=1' : ''}`, { cache: 'no-store', ...(signal ? { signal } : {}) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new OfflineError((j && j.text) || 'fixture claude-signin.json is not available'), { status: r.status, json: j });
    return j;
  }
  return autoPost('ghost_signin', '/api/ghosts/signin', again ? { again: true } : {}, assertion, { signal });
}

// ── the Mac's ears (every session's talk) ─────────────────────────────────
// Whether the Mac can transcribe, and whether it reads replies with Kokoro. NOT Jarvis's:
// /api/voice answers with Jarvis switched off, which is the whole reason it is its own
// route. A daemon from before the split answers 404, and the caller falls back to the
// `voice` /api/jarvis carries. The fixture cannot hear, for the reason getJarvis gives, and
// says so from the one place the fixtures record the Mac's ears (jarvis.json) — read as a
// file, so it answers with the fixture's Jarvis switched off as the daemon does.
export async function getVoice() {
  if ((await ready()).mode === 'server') return get('/api/voice');
  const j = await fixture('jarvis.json');
  const voice = fixtureHears() != null ? { ready: true, why: null, fix: null } : j.voice || null;
  return { ok: true, voice, speak: j.speak || null, machine: j.machine || null };
}
// One utterance, as WAV bytes, to the Mac's own whisper.cpp. Nothing else hears it.
//   /api/voice/hear first; a 404 there is a daemon from before the split, which only hears
// under Jarvis's name — so that is asked next, and with Jarvis off it 404s as well, which
// is said as what it is rather than as "hearing failed".
async function postHear(path, wav, sent) {
  try {
    return await net(baseUrl() + path, { method: 'POST',
      headers: { 'Content-Type': 'audio/wav', Authorization: `Bearer ${sent}` }, body: wav });
  } catch (e) { throw new OfflineError(String((e && e.message) || e)); }
}
export async function hear(wav) {
  if ((await ready()).mode !== 'server') {
    const words = fixtureHears();
    if (words == null) throw new Error('voice needs a real fleet-serve — fixtures have nothing to transcribe with');
    // What fleet-serve checks first: the body is a WAV, read from its bytes. What was sent is
    // recorded for the suite, the size and the header only — the sound itself is not kept.
    const head = new Uint8Array(await wav.slice(0, 12).arrayBuffer());
    const riff = String.fromCharCode(...head.slice(0, 4)) + String.fromCharCode(...head.slice(8, 12));
    (globalThis.__heardNotes ||= []).push({ bytes: wav.size, riff });
    await new Promise((r) => setTimeout(r, Number(localStorage.getItem(LS.hearDelay)) || 800));
    if (riff !== 'RIFFWAVE') throw new Error('that is not a WAV file');
    return { ok: true, text: words, ms: 1 };
  }
  if (!haveAccess()) throw new AuthError('no live session token');
  const sent = token;
  let r = await postHear('/api/voice/hear', wav, sent);
  if (r.status === 404) r = await postHear('/api/jarvis/hear', wav, sent);
  if (r.status === 401) { refused(sent); throw new AuthError('the server rejected the session token'); }
  slid(r);
  const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
  // `needs: 'voice'` is the machine saying it cannot hear at all, which the caller explains in a
  // sheet rather than as a failed transcription (web/ui/voice.js).
  if (!j.ok) throw Object.assign(new Error(j.text || `hearing failed (HTTP ${r.status})`), j.needs ? { needs: j.needs, fix: j.fix || null } : {});
  return j;
}

// The Mac's Kokoro voice (lib/speech.mjs): the words go up, the sentences come back with
// the voice each one got, and each sentence's audio is fetched by id. A SpeechOff means
// "no Kokoro here" — the caller falls back to the device's own speechSynthesis — and is a
// different thing from a failure, which is worth a toast. Fixtures have no Mac to speak.
export class SpeechOff extends Error {}
// `more`: this text continues the one planned before it (the next chunk of one reply), and `plan`
// is the id the first chunk's answer gave, so the Mac keeps making what is still to be played
// instead of superseding it. `total` is the whole reply's length, sent with the first chunk.
// Answers { sentences, plan }.
export async function speakPlan(text, { more = false, plan = '', total = 0 } = {}) {
  if ((await ready()).mode !== 'server') throw new SpeechOff('fixtures have no Kokoro');
  if (!haveAccess()) throw new AuthError('no live session token');
  const sent = token;
  let r;
  try {
    r = await net(baseUrl() + '/api/speak', { method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sent}` },
      body: JSON.stringify(more ? { text, more: true, plan } : total ? { text, total } : { text }) });
  } catch (e) { throw new OfflineError(String((e && e.message) || e)); }
  if (r.status === 401) { refused(sent); throw new AuthError('the server rejected the session token'); }
  slid(r);
  const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
  // 404 too: a daemon from before /api/speak existed is a machine without Kokoro.
  if (r.status === 503 || r.status === 404) throw new SpeechOff(j.text || 'no Kokoro on the Mac');
  if (!j.ok) throw new Error(j.text || `speech failed (HTTP ${r.status})`);
  return { sentences: j.sentences || [], plan: j.plan || '' };
}
// The phone's stop, so the Mac stops making the rest of that reply. Nobody waits on the answer.
export async function speakStop(plan) {
  if (!plan || (await ready()).mode !== 'server' || !haveAccess()) return;
  try {
    await net(baseUrl() + '/api/speak', { method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ stop: true, plan }) });
  } catch {}
}
export async function speakAudio(id, plan = '') {
  let r;
  const q = plan ? `?plan=${encodeURIComponent(plan)}` : '';
  const sent = token;
  try { r = await net(baseUrl() + '/api/speak/' + encodeURIComponent(id) + q, { headers: { Authorization: `Bearer ${sent}` } }); }
  catch (e) { throw new OfflineError(String((e && e.message) || e)); }
  if (r.status === 401) { refused(sent); throw new AuthError('the server rejected the session token'); }
  slid(r);
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw (r.status === 503 ? new SpeechOff(j.text || 'Kokoro failed') : new Error(j.text || `audio HTTP ${r.status}`));
  }
  return r.arrayBuffer();
}

export const ATTACH_MAX_BYTES = 6 * 1024 * 1024;
// Photos in one message. fleet-serve sizes its per-session quota to hold this many at the
// limit above, so a message can never push its own first photos off the disk.
export const ATTACH_PER_MESSAGE = 10;
// An upload the server (or the size check) refused, with the HTTP status the words key off
// (ui/attach-prep.js whyKey). The message stays technical: it is for the log, never the person.
export class AttachError extends Error { constructor(m, status) { super(m); this.status = status; } }
let attachN = 0;
export async function attach(project, session, file) {
  if ((await ready()).mode !== 'server') {
    // A stand-in upload, switched on by hand (test/helpers/chat-attach.mjs and the screenshots):
    // a path that names nothing, handed out in order.
    let stand = '';
    try { stand = localStorage.getItem(LS.attach) || ''; } catch {}
    if (stand) {
      // A refusal on demand, for the screenshots and the browser rows: the status the server would answer.
      let fail = 0;
      try { fail = Number(localStorage.getItem('gf.fixture.attachFail')) || 0; } catch {}
      if (fail) throw new AttachError(`refused (HTTP ${fail})`, fail);
      attachN += 1;
      const path = `${stand}/${attachN}.${/png/.test(file.type) ? 'png' : /^image/.test(file.type) ? 'jpg' : 'txt'}`;
      record('attach', { project, session, bytes: file.size }, `ok: ${path}`);
      return { ok: true, path };
    }
    // In fixture mode there is no disk to write to and no agent to read it. Say so rather
    // than inventing a path that would go into a prompt and name nothing.
    throw new Error('attachments need a real fleet — there is nowhere to put a file in fixture mode');
  }
  if (!haveAccess()) throw new AuthError('no live session token');
  // CHECKED BEFORE IT IS SENT. The server caps this too and has to, but a phone that
  // uploads five megabytes over a tunnel to be told the number would have spent the five
  // megabytes. Same limit, said the same way, before the cost is paid.
  if (file.size > ATTACH_MAX_BYTES) {
    const mb = (n) => Math.round(n / 1048576 * 10) / 10;
    throw new AttachError(`that photo is ${mb(file.size)} MB and the limit is ${mb(ATTACH_MAX_BYTES)} MB`, 413);
  }
  const data = await new Promise((res, rej) => {
    const fr = new FileReader();
    // readAsDataURL rather than ArrayBuffer + manual base64: the browser does the encoding,
    // and a hand-rolled base64 over a 5 MB buffer is a loop that blocks the one thread the
    // composer is drawn on.
    fr.onload = () => res(String(fr.result || '').split(',')[1] || '');
    fr.onerror = () => rej(new Error('could not read that file off the phone'));
    fr.readAsDataURL(file);
  });
  let r;
  const sent = token;
  try {
    r = await net(baseUrl() + '/api/attach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sent}` },
      body: JSON.stringify({ project, session, data }),
    });
  } catch (e) { throw new OfflineError(String(e && e.message || e)); }
  if (r.status === 401 || r.status === 403) { refused(sent); throw new AuthError('the server refused the upload'); }
  slid(r);
  const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
  record('attach', { project, session, bytes: file.size }, j.ok ? `ok: ${j.path}` : `refused: ${j.text || r.status}`);
  if (!j.ok) throw new AttachError(j.text || `attach failed (HTTP ${r.status})`, r.status);
  return j;
}

// ── the terminal (bin/fleet-serve.mjs TERMINAL) ───────────────────────────
// Server mode only: a fixture fleet has no tmux to attach to, and a terminal that appeared
// to open against one would be the one lie this screen cannot afford. Three requests and a
// socket. The socket is opened HERE because this is the file that knows where the fleet is
// — a ticket from /api/term/open is good for one upgrade within half a minute, and the
// browser sends no Authorization on a WebSocket, which is why there is a ticket at all.
export class TermRefused extends Error {}
async function termCall(path, method, body, assertion) {
  if ((await ready()).mode !== 'server') throw new TermRefused('the terminal needs the fleet server — fixtures have no shell to open');
  if (!haveAccess()) throw new AuthError('no live session token');
  const sent = token;
  let r;
  try {
    r = await net(baseUrl() + path, {
      method, cache: 'no-store',
      headers: { Authorization: `Bearer ${sent}`, ...(body ? { 'Content-Type': 'application/json' } : {}),
                 ...(assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) { throw new OfflineError(String(e && e.message || e)); }
  slid(r);
  const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
  // A 401 that asks for a PASSKEY is about the fresh assertion, not the session: the token
  // is fine and clearing it would lock the app over a cancelled Face ID.
  if (r.status === 401) { refused(sent); throw new AuthError('the server refused the session'); }
  if (!j.ok) throw Object.assign(new TermRefused(j.text || `HTTP ${r.status}`), { status: r.status, needs: j.needs || '' });
  return j;
}
export const getTerm = () => termCall('/api/term', 'GET');
// kind 'edit' is the desk's Ctrl-n editor tab instead of the shell: the same request, the
// same gates. Left out for the terminal, so a daemon from before the editor still answers it.
export const termOpen = (project, size, assertion, kind = 'term') =>
  termCall('/api/term/open', 'POST', { project, ...size, ...(kind === 'term' ? {} : { kind }) }, assertion);
export function termSocket(ticket) {
  if (BRIDGE) return new BridgeSocket('/api/term/ws?ticket=' + encodeURIComponent(ticket));
  const u = new URL(baseUrl() + '/api/term/ws');
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.searchParams.set('ticket', ticket);
  const ws = new WebSocket(u.href);
  ws.binaryType = 'arraybuffer';
  return ws;
}

// ── THE LIVE VIEW OF A GHOST'S BROWSER (web/ui/browser-view.jsx, lib/ghost-view.mjs) ─────────
// The terminal's shape: a ticket from POST /api/ghosts/browser-view, good for one upgrade within
// half a minute, then the socket. Its own request, not autoPost: that one writes the body's slug to
// the call log, and the call log is the wrong place to start a habit of logging what this sheet
// sends. What the owner types goes through the socket and nothing else here: not record(), not
// storage, not a toast.
//   A refusal keeps the server's `why`: 'not-view' is the browser not being shown, which the sheet
// draws as such rather than as an error. `host` (a ghost on a paired machine) is the roster's
// host_key; the machine that answered mints the ticket the socket spends.
//   FIXTURE MODE answers with the fixture's ticket, and its socket draws one canned frame of a
// sign-in portal (fixtures/browser-view.png) and drops whatever is sent to it: the demo has no
// ghost's browser to reach, and nothing typed into it is kept anywhere either.
export const VIEW_FIXTURE = { ticket: 'fixture', title: 'Report', url: 'https://portal.example.com/form', w: 1280, h: 900 };
export async function ghostViewOpen(body) {
  if ((await ready()).mode !== 'server') {
    // As the server does (browser.md §10): a ticket only for a browser shown as the view, so the demo's
    // Show goes the real way, through the sheet's one browser-show from the owner's press.
    const m = await logins.modeOf(body.slug);
    if (m !== 'view') throw Object.assign(new Error('the browser is not shown as the view'), { status: 409, why: 'not-view', mode: m });
    return { ok: true, slug: body.slug, ticket: VIEW_FIXTURE.ticket, title: VIEW_FIXTURE.title, url: VIEW_FIXTURE.url, ttl: 30 };
  }
  if (!haveAccess()) throw new AuthError('no live session token');
  const sent = token;
  let r;
  try {
    r = await net(baseUrl() + '/api/ghosts/browser-view', {
      method: 'POST', cache: 'no-store',
      headers: { Authorization: `Bearer ${sent}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: body.slug, ...(body.host ? { host: body.host } : {}) }),
    });
  } catch (e) { throw new OfflineError(String(e && e.message || e)); }
  slid(r);
  const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
  if (r.status === 401) { refused(sent); throw Object.assign(new AuthError('the server refused the session'), { status: 401 }); }
  if (!j.ok) throw Object.assign(new Error(j.text || `HTTP ${r.status}`), { status: r.status, why: j.why || '', mode: j.mode || '' });
  return j;
}
export function ghostViewSocket(ticket, slug) {
  if (ticket === VIEW_FIXTURE.ticket) return new ViewFixtureSocket();
  const q = `slug=${encodeURIComponent(slug)}&ticket=${encodeURIComponent(ticket)}`;
  if (BRIDGE) return new BridgeSocket(`/api/ghosts/browser-view/ws?${q}`);
  const u = new URL(baseUrl() + `/api/ghosts/browser-view/ws?${q}`);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(u.href);
  ws.binaryType = 'arraybuffer';
  return ws;
}
// The fixture's socket: a WebSocket's four handlers and two methods, a hello and one frame. send()
// takes the message and keeps nothing of it, as the demo has nowhere for it to go.
class ViewFixtureSocket {
  constructor() {
    this.readyState = 0; this.binaryType = 'arraybuffer';
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    setTimeout(async () => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.({ type: 'open' });
      const f = VIEW_FIXTURE;
      this.onmessage?.({ data: JSON.stringify({ t: 'hello', slug: '', mode: 'view', title: f.title, url: f.url, w: f.w, h: f.h }) });
      try {
        const r = await net('./fixtures/browser-view.png', { cache: 'no-store' });
        const b = await r.arrayBuffer();
        if (this.readyState === 1) this.onmessage?.({ data: b });
      } catch {}
    }, 30);
  }
  send() {}
  close(code = 1000) {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ code, reason: '', wasClean: true }), 0);
  }
}

// ── the machines this one answers for (fleet-serve pair) ─────────────────────
// Unpair and rename, from the settings sheet. Neither is a verb: they change this daemon's
// pairing file rather than a fleet, and a paired host can ask for neither.
async function postPairs(path, body, extra = {}) {
  if (!haveAccess()) throw new AuthError('no live session token');
  const sent = token;
  let r;
  try {
    r = await net(baseUrl() + path, { method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sent}`, ...extra }, body: JSON.stringify(body) });
  } catch (e) { throw new OfflineError(String(e && e.message || e)); }
  if (r.status === 401) { refused(sent); throw new AuthError('the server refused the session'); }
  slid(r);
  const j = await r.json().catch(() => ({ ok: false, text: `HTTP ${r.status}` }));
  // The server's own word for what went wrong rides on the error beside its text, so a screen
  // can put it into words in the person's language (web/ui/phonepair.jsx) instead of showing a
  // daemon's English.
  // `cmd` is the terminal's way to the same thing, when the server refused this computer's own app
  // because a passkey is already set up and this browser has none (fleet-serve windowGate).
  if (!j.ok) throw Object.assign(new Error(j.text || `HTTP ${r.status}`), { status: r.status, why: j.why || '', needs: j.needs || '', cmd: j.cmd || '' });
  return j;
}
// A NEW PASSKEY, TOLD TO THE OTHER DEVICES (fleet-serve /api/notices, web/ui/enrol-notice.jsx). GET
// is the notices this device has to answer; POST answers one, `mine` or `remove`. On local trust the
// answer takes this browser's passkey, touched for it: this computer alone answers nothing.
//   As fixtures, the notices are what `gf.fixture.notices` holds (a JSON array, the server's shape),
// and an answer takes its notice out of it: the only way to look at the sheet without enrolling a
// second device.
export async function getNotices() {
  if ((await ready()).mode !== 'server') {
    let j = []; try { j = JSON.parse(localStorage.getItem(LS.notices) || '[]'); } catch {}
    return { ok: true, notices: Array.isArray(j) ? j : [] };
  }
  return get('/api/notices');
}
export async function answerNotice(id, answer, assertion = null) {
  if ((await ready()).mode !== 'server') {
    await new Promise((r) => setTimeout(r, 240));
    let j = []; try { j = JSON.parse(localStorage.getItem(LS.notices) || '[]'); } catch {}
    try { localStorage.setItem(LS.notices, JSON.stringify((Array.isArray(j) ? j : []).filter((n) => n.id !== id))); } catch {}
    record('enroll_notice', { id, answer }, 'ok (fixture — recorded, not executed)');
    return { ok: true, answer };
  }
  return postPairs('/api/notices/answer', { id, answer }, assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {});
}
// "Connect a phone" (fleet-serve /api/phone-pair). POST opens a one-use enrolment window and
// answers its code and QR: on local trust, or with a fresh passkey assertion. GET says whether
// that window still is.
export async function openPhonePair(assertion = null) {
  return postPairs('/api/phone-pair', {}, assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {});
}
export async function phonePairStatus() { return get('/api/phone-pair'); }
// A passkey for this computer's own app (fleet-serve /api/desk-enrol, web/ui/passkey-setup.jsx):
// the same gate as Connect a phone, and its code goes straight on to /api/auth/register from the
// page, so the person never types it.
export async function openDeskEnrol(assertion = null) {
  return postPairs('/api/desk-enrol', {}, assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {});
}
// The Update button (fleet-serve /api/update, web/ui/update.jsx). GET is what this computer runs,
// whether something newer is out, and the last run; POST starts one. The owner only: a paired
// machine, a connected app and a helper are refused by the server, not here.
export async function getUpdate() { return get('/api/update'); }
export async function startUpdate() { return postPairs('/api/update', {}); }
// The same sheet, through the relay (fleet-serve /api/relay/pair and /api/relay/join,
// docs/relay.md §3 and §6.2). GET is what the sheet reads before the tap: whether this computer is
// on a relay, whether the tailnet's QR can be offered beside it, and the relay window. POST opens
// the relay's QR, and the join takes the code relay-admin printed; each on local trust or with a
// fresh passkey assertion made for it.
export async function relayPairState() { return get('/api/relay/pair'); }
// `join`: a computer that is on no relay joins ours by itself first (fleet-serve relayJoinItself).
export async function openRelayPair(assertion = null, join = false) {
  return postPairs('/api/relay/pair', join ? { join: true } : {}, assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {});
}
export async function joinRelay(code, assertion = null) {
  return postPairs('/api/relay/join', { code }, assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {});
}
// ── connected apps (docs/CONNECT.md) ──────────────────────────────────────
// The sign-in page an app opens (web/connect.js) and Settings' "Connected apps". The page
// answers for the server that served it and nothing else: a browser whose own copy of this app
// was pointed at fixtures or at another server must not take that choice to an app's sign-in,
// so it is pinned to its own origin for this load, and nothing is stored.
export function pinToPage() { pinned = true; forgetPlace(); return found(); }
async function connectFetch(path, { method = 'GET', body, assertion = null } = {}) {
  const sent = token;
  let r;
  try {
    r = await net(baseUrl() + path, { method, cache: 'no-store',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(sent ? { Authorization: `Bearer ${sent}` } : {}),
                 ...(assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch (e) { throw new OfflineError(String(e && e.message || e)); }
  if (r.status === 401) { refused(sent); throw new AuthError('the server refused the session'); }
  slid(r);
  const j = await r.json().catch(() => null);
  // A refusal keeps what it says beyond its words (`needs`, and for a paired machine's sign-in
  // switch the machine and the command that allows it), so a screen can answer it with a sheet.
  if (!r.ok || !j || j.ok === false) throw Object.assign(new Error((j && j.text) || `HTTP ${r.status}`), { status: r.status,
    ...(j && typeof j.needs === 'string' ? { needs: j.needs } : {}), ...(j && typeof j.cmd === 'string' ? { cmd: j.cmd } : {}),
    ...(j && typeof j.why === 'string' ? { why: j.why } : {}), ...(j && typeof j.host === 'string' ? { host: j.host } : {}) });
  return j;
}
// The page's first question takes no session: is this app, with this redirect, registered.
export const connectCheck = (search) => connectFetch(`/api/connect/check${search}`);
export const connectAuthorize = (search) => connectFetch(`/api/connect/authorize${search}`);
// Allow, with the passkey touched for it when this computer's own page asks on local trust once one
// is set up (fleet-serve gateWindow, 'connect-app'); a session's Allow sends none.
export const connectGrant = (body, assertion = null) => connectFetch('/api/connect/authorize', { method: 'POST', body, assertion });
// As fixtures, fleet-serve's answer: this machine's apps, and with a paired machine (gf.fixture.paired)
// that one's tokens after them, each saying whether its sign-in switch can be turned on from here
// (gf.fixture.pairAgents), or the machine listed as not answering. A switch flipped here stays flipped.
//   The two files are read TOGETHER, not one after the other. A browser check waits for a target to
// hold still with no read out, measured twice 120 ms apart (test/helpers/press.mjs); two reads in a
// row leave two moments with none out and the list not yet drawn, and on a slow runner the two
// measures fell one in each, called the target still, and the list landed during the press: a press
// aimed at Paired machines' Unpair… hit Connected apps' heading. One round trip leaves one moment.
const fixtureActs = () => { try { return localStorage.getItem(LS.pairAgents) === 'on'; } catch { return false; } };
export async function connectApps() {
  if ((await ready()).mode === 'server') return connectFetch('/api/connect/apps');
  const [j0, pr, sms] = await Promise.all([fixture('connect-apps.json'), pairedFixture(), logins.doors().catch(() => [])]);
  const j = { ...j0, sms };
  const flipped = (t) => (overlay.signin.has(`${t.host_key}/${t.id}`)
    ? { ...t, approve_signin: { ...(t.approve_signin || {}), on: overlay.signin.get(`${t.host_key}/${t.id}`) } } : t);
  if (!pr) return { ...j, tokens: j.tokens.map(flipped) };
  if (pr.mode !== 'online') return { ...j, tokens: j.tokens.map(flipped), offline: [pr.peerLabel] };
  const acts = fixtureActs();
  const there = (pr.j.connect?.tokens || []).map(t => ({ ...t, host: pr.peerLabel, host_key: pr.j.peer.key,
    remote_switch: acts ? 'allowed' : 'pairing', ...(acts ? {} : { remote_cmd: `fleet-serve pair --agents on ${pr.j.peer.as}` }) }));
  return { ...j, tokens: [...j.tokens, ...there].map(flipped) };
}
// Whether that app's MCP sign-in prompt is answered in its re-auth step (docs/CONNECT.md §11),
// on this host or, with `host`, on the paired one its token lives on. On takes a passkey touched
// for it; the server refuses it without one, local trust included.
//   As fixtures, the paired machine answers as fleet-serve relays it: not at all when it is asleep,
// and with its refusal when it does not let this machine act on it.
export async function connectApproveSignin(id, on, assertion = null, host = '') {
  if ((await ready()).mode === 'server') return connectFetch('/api/connect/apps/approve-signin', { method: 'POST', body: { id, on, ...(host ? { host } : {}) }, assertion });
  if (host) {
    const pr = await pairedFixture();
    if (!pr || pr.mode !== 'online' || pr.j.peer.key !== host)
      throw Object.assign(new Error(`${pr ? pr.peerLabel : host} did not answer — the switch is unchanged there`), { status: 502 });
    if (on && !fixtureActs()) {
      const cmd = `fleet-serve pair --agents on ${pr.j.peer.as}`;
      throw Object.assign(new Error(`turning on a connected app's sign-in switch from '${pr.label}' is not allowed on '${pr.peerLabel}': that pairing may read here, not act. To allow it, run on '${pr.peerLabel}' (that machine): ${cmd}`),
        { status: 403, needs: 'agents', host: pr.peerLabel, cmd });
    }
  }
  overlay.signin.set(`${host}/${id}`, on);
  record('connect_approve_signin', { id, on, ...(host ? { host } : {}) }, 'ok (fixture — recorded, not executed)');
  return { ok: true };
}
export async function connectRevoke(id, host = '') {
  if ((await ready()).mode === 'server') return connectFetch('/api/connect/apps/revoke', { method: 'POST', body: { id, ...(host ? { host } : {}) } });
  record('connect_revoke', { id }, 'ok (fixture — recorded, not executed)');
  if (/^sm_[0-9a-f]{16}$/.test(String(id))) await logins.shut(id);
  return { ok: true };
}

export async function unpairHost(host) {
  if ((await ready()).mode === 'server') return postPairs('/api/pairs/unpair', { host });
  overlay.unpaired = true;
  record('unpair', { host }, 'ok (fixture — recorded, not executed)');
  return { ok: true, told: true, text: `fixture: unpaired ${host}, nothing ran` };
}
export async function relabelHost(host, label) {
  if ((await ready()).mode === 'server') return postPairs('/api/pairs/label', { host, label });
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/.test(String(label || ''))) throw new Error('a label is 1-24 letters, digits, space, dot, dash or underscore');
  overlay.relabel.set(host, label);
  return { ok: true };
}

export async function verb(tool, args, assertion = null) {
  if ((await ready()).mode === 'server') {
    if (!haveAccess()) throw new AuthError('no live session token');
    const sent = token;
    let r;
    try {
      r = await net(baseUrl() + '/api/verb', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sent}`,
          ...(assertion ? { 'X-Fleet-Assertion': JSON.stringify(assertion) } : {}),
        },
        body: JSON.stringify({ tool, args }),
      });
    }
    // No answer is not a refusal: the call may have run. Marked, so a screen can say which it was.
    catch (e) { throw Object.assign(new OfflineError(String(e && e.message || e)), { unconfirmed: true }); }
    if (r.status === 401 || r.status === 403) { refused(sent); throw Object.assign(new AuthError('the server refused the verb'), { body: await r.json().catch(() => null) }); }
    slid(r);
    // A body that is not JSON is something in between talking, so it carries no `ok` of the server's.
    const j = await r.json().catch(() => ({ text: `HTTP ${r.status}` }));
    record(tool, args, j.ok ? 'ok' : `refused: ${j.text || r.status}`);
    // The body rides on the error: a refusal can carry a fact the caller acts on beyond
    // its sentence (fleet_unqueue's `delivered` — too late to edit, not a failure).
    if (!j.ok) throw Object.assign(new Error(j.text || `${tool} failed`), { body: j, unconfirmed: !!j.unconfirmed || r.status >= 500 });
    return j;
  }
  const wait = tool === 'fleet_send' ? (() => { try { return Number(localStorage.getItem(LS.delay)) || 0; } catch { return 0; } })() : 0;
  if (wait > 0) await new Promise((r) => setTimeout(r, Math.min(wait, 30000)));
  // ...and a line that dropped: `gf.fixture.lost` names the sessions whose sends are never answered.
  if (tool === 'fleet_send' && (() => { try { return String(localStorage.getItem(LS.lost) || '').split(',').includes(args.session); } catch { return false; } })())
    throw Object.assign(new OfflineError('no answer (fixture)'), { unconfirmed: true });
  const res = fixtureVerb(tool, args);
  record(tool, args, res.ok ? 'ok (fixture — recorded, not executed)' : `refused: ${res.text}`);
  if (!res.ok) throw Object.assign(new Error(res.text), { body: res });
  return res;
}

// ── the fixture backend's idea of a verb ──────────────────────────────────
// Kept as an OVERLAY rather than by editing the fixture in memory, so reloading always
// lands back on the shipped fixture and no test can pass because a previous tap left
// something behind.
const overlay = { status: new Map(), gone: new Set(), sched: new Map(), label: new Map(), added: [], freeGone: new Set(), order: [], sent: new Map(), projAgent: new Map(), projModel: new Map(), answered: new Set(), askDone: new Set(), queue: new Map(), replied: new Map(),
                  explain: new Map(), ledgerAnswered: new Set(), explainBusy: new Set(),
                  shots: new Map(), unpaired: false, relabel: new Map(), woke: new Set(), agent: new Map(), switching: new Map(),
                  signin: new Map(), leads: new Set() };
// What each card's FIXTURE says it is, before any tap: a send to a session the shipped
// fixture shows mid-turn is queued, as bin/fleet-send queues it — and keyed on the fixture
// rather than on the overlay, so a send that merely set a card working does not start
// queueing every later send in a run that never asked for a queue.
const baseStatus = new Map();
// What each card last said it was, as drawn — so a send to a session the fixture shows as
// need-you is held the way the daemon holds it (bin/fleet-send: "queued behind a question").
const lastStatus = new Map();
// ...and which agent it runs, as drawn: a switch names where it moves FROM, as fleet-model does.
const lastAgent = new Map();
function applyOverlay(g) {
  for (const c of g.cards || []) baseStatus.set(c.name, c.status);
  let cards = (g.cards || [])
    .filter(c => !overlay.gone.has(c.name))
    .map(c => ({
      ...c,
      status: overlay.status.get(c.name) || c.status,
      // Woken: the flag goes, as fleet-grid drops it once the marker does (statusOf reads it first).
      ...(overlay.woke.has(c.name) ? { asleep: false } : null),
      sched: overlay.sched.has(c.name) ? overlay.sched.get(c.name) : c.sched,
      label: overlay.label.has(c.name) ? overlay.label.get(c.name) : c.label,
      ...(overlay.agent.has(c.name) ? overlay.agent.get(c.name) : null),
      ...(overlay.switching.has(c.name) ? { switching: overlay.switching.get(c.name) } : null),
    }));
  for (const c of overlay.added) if (!cards.some(x => x.name === c.name)) cards.push(c);
  // A lead started on a project that had none (fleet_lead_start) is that project's, and only its:
  // overlay.added is every grid's, and a master put there would head every fleet at once. It
  // comes up ready, as fleet-project start leaves one, so the start that waits for it (web/src/
  // lead.js) finds it on its first look, as it does on a daemon.
  if (g.project && overlay.leads.has(g.project) && !cards.some(c => c.lead))
    cards.unshift({ name: 'master', label: null, status: 'ready', folder: bareName(g.project), branch: 'main', agent: 'claude',
                    msg: '', age: 0, attached: false, sched: null, limit_at: null, lead: true });
  for (const c of cards) { lastStatus.set(c.name, c.status); lastAgent.set(c.name, c.agent || 'claude'); }
  // applyOrder(), same rule as the TUI: the names the order file knows, in its order,
  // then anything it has not heard of — a new session appears at the end rather than
  // vanishing because it is not in the list.
  if (overlay.order.length) {
    // The LEAD is pinned first and is not in the order, exactly as gather({lead:true})
    // has it: <sock>.order is written from the TUI's cards, which never include master.
    // Ordering it like a worker here would let the fixture show a layout the real emitter
    // cannot produce.
    const lead = cards.filter(c => c.lead);
    const left = new Map(cards.filter(c => !c.lead).map(c => [c.name, c]));
    const out = [];
    for (const n of overlay.order) { const c = left.get(n); if (c) { out.push(c); left.delete(n); } }
    for (const c of cards) if (left.has(c.name)) out.push(c);
    cards = [...lead, ...out];
  }
  const free = (g.free_worktrees || []).filter(w => !overlay.freeGone.has(w.path));
  return { ...g, cards, free_worktrees: free };
}
function fixtureVerb(tool, a) {
  const ok = text => ({ ok: true, text });
  switch (tool) {
    case 'fleet_pause':
      // The lead is not a worker and the planner refuses it (mcp/fleet-dispatch.mjs); the
      // governor excludes it too. Resume is NOT refused — the recovery direction stays
      // open on both backends.
      if (a.session === 'master')
        return { ok: false, text: "fleet_pause: refusing to park 'master' — it is the fleet's lead, and a fleet whose lead is off dispatches nothing" };
      overlay.status.set(a.session, 'parked'); return ok(`parked '${a.session}'`);
    case 'fleet_resume': overlay.status.set(a.session, a.prompt ? 'working' : 'ready'); return ok(`resumed '${a.session}'`);
    // A wake comes up ready, as fleet-hibernate leaves a session it woke. csv-export's folder went
    // with its merge (grid-asleep.json), so its wake fails as fleet-hibernate's does, in its words
    // less the "FAILED —" fleet-serve strips: the failure sheet (wake.jsx) has a case to show.
    case 'fleet_wake':
      if (a.session === 'csv-export')
        return { ok: false, text: "'csv-export' exited 1s after it started, before it showed a prompt (exit status 1). It is still asleep, so it can be woken again. Its last lines: agent-here: cannot cd to /Users/you/gf-demo/csv-export: No such file or directory" };
      overlay.woke.add(a.session); overlay.status.set(a.session, 'ready');
      return ok(`fleet-hibernate: '${a.session}' is awake (2s, and still up 5s later)`);
    case 'fleet_send': {
      if ((() => { try { return String(localStorage.getItem(LS.shipped) || '').split(',').includes(a.session); } catch { return false; } })())
        return { ok: false, text: `fleet-send: '${a.session}' already finished a task that shipped (fixture) — a new task is a new session: fleet-stop --reclaim ${a.session}, then fleet-spawn <name> --prompt … (--reuse <worktree> keeps the folder). A follow-up on that same work: add --anyway` };
      // A reply to a waiting item (app.js replyText) answers it, as the master's ledger would
      // once it reads the message, queued behind a turn or not.
      const re = /^Re your ledger item (\d+):/.exec(String(a.prompt || ''));
      if (re && a.session === 'master' && a.project) overlay.replied.set(`${a.project}#${re[1]}`, Math.floor(Date.now() / 1000));
      // Held behind the prompt in its pane, as fleet-serve reports it: `queued: 'question'`.
      if (lastStatus.get(a.session) === 'need-you')
        return { ...ok(`fleet-send: → ${a.session} (queued #1 behind a question — it is waiting on an answer in its pane)`), queued: 'question' };
      // Mid-turn in the shipped fixture, or already holding a queue: it waits, in order.
      const q = overlay.queue.get(a.session) || [];
      if (baseStatus.get(a.session) === 'working' && overlay.status.get(a.session) !== 'ready' || q.length) {
        q.push(String(a.prompt || '')); overlay.queue.set(a.session, q);
        return { ...ok(`fleet-send: → ${a.session} (queued #${q.length} — it is mid-turn; this runs as its own turn after that one ends)`), queued: 'turn' };
      }
      overlay.status.set(a.session, 'working');
      // ...and it lands in the transcript, because the chat's optimistic bubble is
      // reconciled against what the transcript says (app.js's reconcilePending). Without
      // the echo, fixture mode shows a message that is "sending…" for three minutes and
      // then silently disappears — which demos the exact failure the reconcile exists to
      // avoid, and leaves the reconcile itself untested.
      const list = overlay.sent.get(a.session) || [];
      list.push({ ts: Math.floor(Date.now() / 1000), role: 'user', text: String(a.prompt || '') });
      overlay.sent.set(a.session, list);
      return ok(`sent to '${a.session}'`);
    }
    // The ledger's two writes from the list of what waits on the owner (fleet-serve fleet_ledger).
    case 'fleet_ledger': {
      const k = `${a.project}#${a.id}`;
      if (a.verb === 'explain') {
        overlay.explain.set(k, { askedAt: Date.now(), lang: 'en' });
        return overlay.explainBusy.has(k)
          ? { ...ok(`asked ${a.session} to explain ${a.id}; it is busy, so the request waits for its turn to end (queued #1)`), queued: 'turn' }
          : ok(`asked ${a.session} to explain ${a.id}`);
      }
      if (a.verb === 'answer') { overlay.ledgerAnswered.add(k); return ok(`ledger: ${a.id} answered`); }
      return ok('ledger: nothing open');
    }
    // Taken back out of the queue, or refused as delivered — the two answers the daemon has.
    case 'fleet_unqueue': {
      const q = overlay.queue.get(a.session) || [];
      const i = q.indexOf(String(a.prompt || ''));
      if (i < 0) return { ok: false, delivered: true, text: `not in ${a.session}'s queue any more — it has already been typed into the session` };
      q.splice(i, 1);
      return ok(`fleet-send: took it back out of ${a.session}'s queue — it was never delivered`);
    }
    // The Escape: the turn ends, the session stays on. A lead takes it like any worker. An
    // interrupt fires no Stop, so the queue is NOT drained by it — as on the daemon.
    case 'fleet_interrupt':
      overlay.status.set(a.session, 'ready');
      return ok(`fleet-pause: interrupted '${a.session}' — its turn ended; the session is still running and takes work as before`);
    // Same rule as the daemon: an answer names the prompt it answers, or nothing is sent.
    case 'fleet_answer': {
      if (!a.expect) return { ok: false, text: 'the prompt changed: the pane you answered was not showing a prompt. Nothing was sent.' };
      const no = (() => { try { return localStorage.getItem(LS.answerRefusal) || ''; } catch { return ''; } })();
      if (no === 'unmoved') return { ok: false, unmoved: true, text: `'Yes, I accept' is not selected on '${a.session}' after 1 × Down — Enter was NOT pressed, so nothing was chosen.` };
      if (no === 'unknown') return { ok: false, unknown: true, text: `'${a.text}' went to '${a.session}', and whether it was taken is not known.` };
      // ...and the two that are no refusal at all: a line that died, and an answer that is not this server's.
      if (no === 'lost') throw Object.assign(new OfflineError('no answer (fixture)'), { unconfirmed: true });
      if (no === 'page') return { text: 'HTTP 502' };
      if (no) return { ok: false, text: `fleet-answer: no pane '${a.session}' on this fleet` };
      overlay.askDone.add(`${a.session}/${a.expect}`);
      overlay.status.set(a.session, 'working'); return ok(`answered '${a.session}'`);
    }
    case 'fleet_stop':
      // The planner refuses the lead before it reaches a command (mcp/fleet-dispatch.mjs),
      // so fixture mode has to refuse it too — this backend stands in for the SERVER, and
      // a demo that cheerfully stops master teaches the opposite of what the daemon does.
      // It compares the NAME because that is what the server compares; the `lead` flag on
      // the card is for the client's own rendering, and nothing here renders.
      if (a.session === 'master')
        return { ok: false, text: "fleet_stop: refusing to stop 'master' — it is the fleet's lead, not a worker" };
      overlay.gone.add(a.session);
      // reclaim also removes the worktree — and fleet-clean's gates decide whether that
      // is SAFE, not whether it was intended. The fixture refuses the one worktree whose
      // branch is not merged, so the `f = remove anyway` step has something to refuse.
      return ok(a.reclaim ? `stopped '${a.session}' and removed its worktree` : `stopped '${a.session}'`);
    case 'fleet_rename': {
      if (a.session === 'master')
        return { ok: false, text: "fleet_rename: refusing to rename 'master' — it is the fleet's lead, not a worker" };
      const st = overlay.status.get(a.session);
      overlay.gone.add(a.session);
      overlay.added.push({ name: a.new_name, label: null, status: st || 'ready', folder: a.new_name,
                           branch: a.new_name, agent: 'claude', msg: '', age: 0, attached: false,
                           sched: null, limit_at: null, lead: false });
      return ok(`renamed '${a.session}' → '${a.new_name}'`);
    }
    case 'fleet_spawn':
      try { const no = localStorage.getItem(LS.spawnRefusal); if (no) return { ok: false, text: no }; } catch {}
      if (a.reuse) overlay.freeGone.add(a.reuse);
      // `lead: false` spelled out, not left off: §4 carries the flag on EVERY card, and a
      // spawned one is the last place you want "is this the lead" to depend on a key that
      // happens to be absent.
      overlay.added.push({ name: a.name, label: null, status: 'starting', folder: a.name,
                           branch: a.branch || a.name, agent: a.agent || 'claude', msg: '', age: null,
                           attached: false, sched: null, limit_at: null, lead: false });
      return ok(`spawned '${a.name}'`);
    case 'fleet_worktree_remove':
      // The refusal path, so the confirmation that follows it is real: only a merged or
      // fully-pushed worktree comes away without --force.
      if (!a.force && !/stack-view/.test(a.path))
        return { ok: false, text: `worktree '${a.path.split('/').pop()}' has unpushed commits on ${a.branch}` };
      overlay.freeGone.add(a.path);
      return ok(`removed worktree '${a.path.split('/').pop()}'`);
    case 'fleet_schedule':
      overlay.sched.set(a.session, a.at ? { at: a.at, msg: a.prompt || 'continue' } : null);
      return ok(a.at ? `scheduled '${a.session}'` : `cleared the schedule on '${a.session}'`);
    case 'fleet_label':
      overlay.label.set(a.session, a.label || null);
      return ok(a.label ? `labelled '${a.session}'` : `cleared the label on '${a.session}'`);
    case 'fleet_order':  overlay.order = (a.order || []).slice(); return ok('card order saved');
    case 'fleet_project_order':  return ok('project order saved');
    case 'fleet_project_remove': return ok(`removed '${a.name}' from the projects list (its sessions and history are untouched)`);
    case 'fleet_project_add':    return ok(`registered '${a.name || a.path}'`);
    case 'fleet_lead_start':     overlay.leads.add(a.project); return ok(`fleet-project: started master of '${a.project}'`);
    // The picker is a WRITE, so fixtures have to make it stick or the sheet reads as a
    // control that does nothing — the same reason every other verb here has an overlay.
    // An empty agent stores '' rather than deleting the key: '' is the real answer (back
    // to the default) and a missing key means "the fixture never said", which is what
    // the card would fall back to and would look like the clear had failed.
    case 'fleet_project_agent':
      overlay.projAgent.set(a.name, String(a.agent || ''));
      return ok(a.agent ? `'${a.name}' will start its master as ${a.agent}`
                        : `'${a.name}' is back to the default agent (claude)`);
    // null, not '', for a cleared one: the daemon sends null for "no default", and the row
    // has to read the same from both.
    case 'fleet_project_model':
      overlay.projModel.set(a.name, String(a.model || '').trim() || null);
      return ok(a.model ? `'${a.name}' sessions start on ${a.model} from their next start`
                        : `'${a.name}' is back to the profile default model`);
    // A switch to another agent (fleet-model <session> <agent>[:<model>]): an idle session is
    // moved at once and its card says the new agent; a working one waits for its turn, and its
    // card says where it is going, as fleet-grid's `switching` does. Its words are fleet-model's.
    case 'fleet_model': {
      const [to, m = ''] = String(a.model || '').split(':');
      const card = lastStatus.get(a.session);
      const from = lastAgent.get(a.session) || 'claude';
      if (!to) return { ok: false, text: 'fleet_model: pass a model' };
      if (card === 'working' || card === 'need-you') {
        overlay.switching.set(a.session, m ? `${to} (${m})` : to);
        return ok(`fleet-model: ${a.session} moves from ${from} to ${to}${m ? ` (${m})` : ''} when its current turn ends, with its thread handed over. Check with: fleet-model ${a.session}`);
      }
      overlay.switching.delete(a.session);
      overlay.agent.set(a.session, { agent: to, model: m || null });
      return ok(`fleet-model: ${a.session} is moving from ${from} to ${to}${m ? ` (${m})` : ''} now, with its thread handed over`);
    }
    case 'fleet_nudge':  return ok(`auto-nudge for '${a.session}' → ${a.state}`);
    case 'fleet_budget': return ok(`budget limit for '${a.project}' → ${a.state}`);
    default: return { ok: false, text: `fixture mode has no handler for ${tool}` };
  }
}
// THE DRAIN, for the suite: the head of a session's queue is typed in and lands in the
// transcript, as the Stop hook's `fleet-send --dequeue` does on the daemon. Fixture mode
// has no turn that ever ends, so nothing else would ever deliver one.
export function fixtureDeliver(session) {
  const q = overlay.queue.get(session) || [];
  const text = q.shift();
  if (text === undefined) return null;
  const list = overlay.sent.get(session) || [];
  list.push({ ts: Math.floor(Date.now() / 1000), role: 'user', text });
  overlay.sent.set(session, list);
  return text;
}
export function resetOverlay() {
  overlay.status.clear(); overlay.gone.clear(); overlay.sched.clear();
  overlay.label.clear(); overlay.freeGone.clear(); overlay.added.length = 0; overlay.order.length = 0;
  overlay.sent.clear(); overlay.answered.clear(); overlay.queue.clear(); overlay.woke.clear();
  overlay.agent.clear(); overlay.switching.clear(); overlay.leads.clear();
}

// When the page was last put away, for get(): a read from before that may be on a dead connection.
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); });
