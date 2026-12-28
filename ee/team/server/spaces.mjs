// ee/team/server/spaces.mjs: one isolated space per person, as the Team server sees them.
// Under the ghostfleet Team License (ee/LICENSE). On only when GFW_SPACES=1 (docs/ghosts-team.md §4).
//
// Two jobs. It is the provisioner's client (create, start, stop, archive, remove, status, list),
// and it is the relay that carries a signed-in person's Ghosts calls into THEIR container's gate.
//
// The relay's one rule: whose space is decided by who is signed in, never by the request. No
// route below takes a user id, a container name, an address or a port; `me` is the only input
// that picks a target, and the target's address and gate token come from the provisioner, not
// from anything the browser sent. A person who wants to reach somebody else's ghosts has no
// field to put the other name in.
import http from 'node:http';
import { createClient } from '../../ghosts-team/provisioner/client.mjs';
import { ID_RE, GATE_PORT } from '../../ghosts-team/provisioner/spec.mjs';

const fail = (status, text) => Object.assign(new Error(text), { status });
// A space whose sandbox is dead (`stuck`, the provisioner's word): Docker says that it runs, nothing in it
// answers, and only root on that machine can end it. It is not one that starts, and waiting is no use.
const stuck = () => Object.assign(fail(503, 'your ghosts are stopped by a failure on the server, which has to be mended there'), { state: 'stuck' });

// Paths of the single-person Ghosts API that go through as they are, to the person's own
// fleet-serve (the gate allowlists the same set again on the other side).
const PASS_GET = new Set(['/api/ghosts', '/api/session', '/api/pane', '/api/grid', '/api/models']);
const PASS_POST = new Set(['/api/attach']);
const GHOST_VERB = /^\/api\/ghosts\/[a-z][a-z-]{0,30}$/;
const SHARE_VERB = /^\/api\/ghosts\/share-/;
// What stays the Team server's own in spaces mode: the account, the language, administration,
// and whatever people.mjs answered before this ran. Everything else under /api/ is the
// Ghostfleet app, which has no host fleet to act on here, and answers 404.
const SERVER_OWN = new Set(['/api/logout', '/api/lang', '/api/health']);
const SERVER_OWN_PREFIX = ['/api/admin/', '/api/people/'];
const ATTACH_MAX = 32 * 1048576;
// What makes or starts a ghost's session (lib/ghosts.mjs): New ghost, the page's first "Ghost",
// the intro's last answer (its session starts with it), Start, and the chat's Reopen and Wake.
// Each needs the person's Claude, and is refused without it before it reaches the space
// (people.mjs claudeFirst). An intro's name or color starts nothing, and passes.
export function startsGhost(p, b) {
  if (p === '/api/ghosts/new' || p === '/api/ghosts/start') return true;
  if (p === '/api/ghosts/setup') return typeof b?.slug !== 'string' || b?.answer?.step === 'role';
  if (p === '/api/act') return ['fleet_reopen', 'fleet_wake', 'fleet_resume'].includes(String(b?.tool || ''));
  return false;
}

export function createSpaces({ socket, tokenFile, token, clock = () => Date.now(), client = null, connect = null, gatePort = GATE_PORT } = {}) {
  const prov = client || createClient({ socket, tokenFile, token });
  // The clock may answer a Date or epoch milliseconds (people.mjs passes Date.now).
  const now = () => { const v = clock(); return typeof v === 'number' ? v : v.getTime(); };
  // address + gate token per person, from the provisioner; dropped on any change of state and
  // on a connection error, so a restarted container (a new address) is found on the next call.
  const targets = new Map();
  const TTL = 30000;
  // Whether a person's gate answers: ONE question open for each, and whoever asks waits SOON for it and no
  // longer. A space that hangs takes the connection and says nothing, and the page that waits for it learnt
  // nothing for as long as that lasts. A busy one needs half a minute, so its question is not given up, and a yes
  // that came between two askings is kept for the next.
  //   began   when this server last started it: a space that starts is silent too
  //   silent  { from, seen }: since when it has been asked in vain, and when last. A page that was closed
  //           meanwhile asks nothing, so what it saw an hour ago says nothing of now.
  const asking = new Map(), began = new Map(), silent = new Map();
  const SOON = 3000, FRESH = 120000, QUIET = 20000, ASKED = 60000;

  const ask = async (verb, id) => {
    // A string, and an id: String(undefined) is 'undefined', which the pattern accepts.
    if (typeof id !== 'string' || !ID_RE.test(id)) throw fail(400, 'not a space id');
    const r = await prov.call(verb, id);
    if (verb !== 'status' && verb !== 'list') { targets.delete(id); asking.delete(id); silent.delete(id); }
    if (r.status === 503) throw stuck();
    if (r.status >= 400) throw fail(r.status === 404 ? 404 : r.status === 409 ? 409 : 502, (r.json && r.json.text) || `provisioner answered ${r.status}`);
    return r.json;
  };

  async function target(id, fresh = false) {
    const t = targets.get(id);
    if (!fresh && t && now() - t.at < TTL) return t;
    const s = await ask('status', id);
    if (s.stuck) throw stuck();
    if (s.state !== 'running' || !s.address || !s.gateToken)
      throw Object.assign(fail(503, s.state === 'running' ? 'your space is starting' : 'your space is not running'), { state: s.state });
    // The provisioner states the gate's whole endpoint, `ip:port`.
    const m = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(String(s.address));
    if (!m) throw fail(502, 'the provisioner gave no usable address');
    const n = { address: m[1], port: m[2] ? Number(m[2]) : gatePort, token: s.gateToken, at: now() };
    targets.set(id, n);
    return n;
  }

  // One request to a person's gate. `body` is a Buffer or null. Resolves the gate's status, its
  // content type and a stream, or, with `collect`, its parsed JSON.
  function toGate(t, method, path, body, { collect = false, contentType, timeout = 120000 } = {}) {
    return new Promise((resolve, reject) => {
      const headers = { Authorization: `Bearer ${t.token}`, Accept: 'application/json' };
      if (body) { headers['Content-Type'] = contentType || 'application/json'; headers['Content-Length'] = body.length; }
      const opts = { host: t.address, port: t.port, path, method, headers, timeout };
      const req = connect ? connect(opts) : http.request(opts);
      req.on('response', (r) => {
        if (!collect) return resolve({ status: r.statusCode, type: r.headers['content-type'], stream: r });
        let buf = ''; r.setEncoding('utf8');
        r.on('data', (c) => { if (buf.length < 4 << 20) buf += c; });
        r.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch {} resolve({ status: r.statusCode, json }); });
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('the space did not answer'), { code: 'ETIMEDOUT' })));
      req.on('error', reject);
      req.end(body || undefined);
    });
  }

  // Retries once with a fresh address when the connection itself failed: the container was
  // restarted (archive then start gives it a new address) since the cached one was read.
  async function withTarget(id, fn) {
    let t = await target(id);
    try { return await fn(t); }
    catch (e) {
      if (!['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET'].includes(e.code)) throw e;
      targets.delete(id);
      t = await target(id, true);
      return await fn(t);
    }
  }

  function answers(id) {
    let a = asking.get(id);
    if (!a || (a.at && now() - a.at > 5000)) {
      a = { at: 0 };
      a.p = withTarget(id, (t) => toGate(t, 'GET', '/api/health', null, { collect: true, timeout: 60000 })).then((r) => r.status === 200, () => false);
      asking.set(id, a);
      a.p.then((yes) => { if (yes) a.at = now(); else if (asking.get(id) === a) asking.delete(id); });
    }
    let timer;
    return Promise.race([a.p, new Promise((r) => { timer = setTimeout(r, SOON, false); })]).finally(() => clearTimeout(timer));
  }

  const api = {
    async create(id) { const r = await ask('create', id); began.set(id, now()); return { state: r.state, uid: r.uid }; },
    async start(id) { const r = await ask('start', id); began.set(id, now()); return { state: r.state }; },
    async stop(id) { const r = await ask('stop', id); return { state: r.state }; },
    async archive(id) { const r = await ask('archive', id); return { state: r.state, archivedAt: r.archivedAt }; },
    async remove(id) { const r = await ask('delete', id); return { state: r.state }; },
    async status(id) {
      try { const r = await ask('status', id); return { state: r.state, archivedAt: r.archivedAt || null, stuck: r.stuck || null }; }
      catch (e) { if (e.status === 404) return { state: 'absent' }; throw e; }
    },
    async list() { const r = await prov.call('list'); if (r.status !== 200) throw fail(502, 'provisioner list failed'); return r.json.spaces; },

    // A call to a person's gate on behalf of the Team server itself (/gate/login/*, /gate/usage,
    // /gate/share/*, the copies one person shares with another: share.mjs, and /gate/relay*, the
    // space's place on the relay and the phones paired with it: app-door.mjs).
    // `body` is an object or null. The answer is JSON; an error carries no part of the body.
    async gate(id, path, { method = 'GET', body = null } = {}) {
      if (!/^\/gate\/(login\/(start|code|status)|usage|share\/(out|in|back)|relay(\/(join|pair|revoke))?)$/.test(path)) throw fail(400, 'not a gate path');
      const buf = body == null ? null : Buffer.from(JSON.stringify(body));
      try { return await withTarget(id, (t) => toGate(t, method, path, buf, { collect: true })); }
      catch (e) { throw e.status ? e : fail(502, 'your space did not answer'); }
    },

    // A browser request, carried to `me`'s gate. `path` is what the gate will see (path+query).
    async relay(req, res, me, path, { method = req.method, body = null, contentType } = {}) {
      if (!me || typeof me.id !== 'string' || !ID_RE.test(me.id)) throw fail(401, 'not signed in');
      let r;
      try { r = await withTarget(me.id, (t) => toGate(t, method, path, body, { contentType })); }
      catch (e) {
        if (e.status) { res.writeHead(e.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ ok: false, text: e.message, state: e.state })); }
        res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ ok: false, text: 'your space did not answer; try again in a moment' }));
      }
      // Only the status and the type come back; no header the container set reaches the browser.
      res.writeHead(r.status || 502, { 'Content-Type': /^application\/json/.test(r.type || '') ? r.type : 'application/json', 'Cache-Control': 'no-store' });
      r.stream.pipe(res);
    },

    // The routes of spaces mode, after sign-in. Returns true when it answered.
    // deps: { body(req) → object, rawBody(req, max, what) → Buffer, send(res, status, json),
    //         audit(row), selfUser(me) }
    async route(req, res, url, me, deps) {
      const p = url.pathname;
      const q = url.search;
      if (p === '/api/me' && req.method === 'GET') {
        deps.send(res, 200, { ok: true, user: { ...deps.selfUser(me), uiMode: 'ghosts' }, spaces: true });
        return true;
      }
      // Ghosts is the app; there is no other mode to choose.
      if (p === '/api/ui-mode') { deps.send(res, 200, { ok: true, mode: 'ghosts' }); return true; }
      // What "Setting up your space…" waits on. `running` is the container; `ready` is its gate
      // answering, which on a first start is a few seconds later (entry.sh fills the volume).
      if (p === '/api/space/state' && req.method === 'GET') {
        // Being stopped at the person's wish (restart.mjs): what it answers now is not that it is back, and the
        // provisioner has no answer for anybody until that stop is over.
        if (deps.restart?.of(me.id)?.working) { deps.send(res, 200, { ok: true, state: 'running', archivedAt: null, ready: false, fresh: true, quiet: false, restart: deps.restart.of(me.id) }); return true; }
        const s = await api.status(me.id), up = s.state === 'running' && !s.stuck;
        const ready = up && await answers(me.id), fresh = now() - (began.get(me.id) ?? -FRESH) < FRESH;
        if (ready) deps.restart?.done(me.id);
        if (!up) asking.delete(me.id);
        const was = silent.get(me.id), from = was && now() - was.seen < ASKED ? was.from : now();
        if (!up || ready || fresh) silent.delete(me.id); else silent.set(me.id, { from, seen: now() });
        deps.send(res, 200, { ok: true, state: s.stuck ? 'stuck' : s.state, archivedAt: s.archivedAt || null, ready, fresh,
          quiet: silent.has(me.id) && now() - from >= QUIET, restart: deps.restart?.of(me.id) || null });
        return true;
      }

      if (p.startsWith('/api/space/login/')) {
        const step = p.slice('/api/space/login/'.length);
        if (step === 'status' && req.method === 'GET') {
          const r = await api.gate(me.id, '/gate/login/status');
          deps.send(res, r.status, r.json || { ok: false, text: 'your space gave no answer' }); return true;
        }
        if (req.method !== 'POST' || (step !== 'start' && step !== 'code')) { deps.send(res, 404, { ok: false, text: 'no such step' }); return true; }
        let payload = null;
        if (step === 'code') {
          // The code is read, handed on, and dropped. No log, no audit text, no error message
          // carries it; the audit row says only that one was relayed.
          const b = await deps.body(req);
          const code = typeof b.code === 'string' ? b.code : '';
          if (!code || code.length > 2048) { deps.send(res, 400, { ok: false, text: 'paste the code Claude showed you' }); return true; }
          payload = { code };
        }
        const r = await api.gate(me.id, `/gate/login/${step}`, { method: 'POST', body: payload ?? {} });
        deps.audit({ user: me.id, verb: step === 'code' ? 'claude_login_code' : 'claude_login_start', subject: me.id, result: r.status === 200 ? 'ran' : 'refused', output: step === 'code' ? 'login code relayed' : '' });
        deps.send(res, r.status, r.json || { ok: false, text: 'your space gave no answer' });
        return true;
      }

      // deps.claudeFirst(me): null to go on, or the refusal to send instead (people.mjs).
      const refused = async (b) => {
        if (!deps.claudeFirst || !startsGhost(p, b)) return false;
        const no = await deps.claudeFirst(me);
        if (!no) return false;
        deps.send(res, no.status, no.json);
        return true;
      };
      if (req.method === 'GET' && PASS_GET.has(p)) { await api.relay(req, res, me, p + q); return true; }
      // A copy for a teammate goes through share.mjs, which decides whose space each half runs in;
      // the verbs themselves are never relayed from a browser (the gate refuses them too).
      if (SHARE_VERB.test(p)) { deps.send(res, 404, { ok: false, text: 'not part of Ghosts for teams' }); return true; }
      if (req.method === 'POST' && GHOST_VERB.test(p)) {
        const b = await deps.body(req);
        if (await refused(b)) return true;
        await api.relay(req, res, me, p + q, { body: Buffer.from(JSON.stringify(b)) });
        return true;
      }
      if (req.method === 'POST' && PASS_POST.has(p)) {
        const buf = await deps.rawBody(req, ATTACH_MAX, 'the file');
        await api.relay(req, res, me, p + q, { body: buf, contentType: 'application/octet-stream' });
        return true;
      }
      // The app's verbs (/api/act) become the space's own /api/verb. confirm/owner are the
      // Team's shared-fleet ideas and mean nothing in a space of one.
      if (p === '/api/act' && req.method === 'POST') {
        const b = await deps.body(req);
        if (await refused(b)) return true;
        const out = Buffer.from(JSON.stringify({ tool: String(b.tool || ''), args: b.args && typeof b.args === 'object' ? b.args : {} }));
        await api.relay(req, res, me, '/api/verb', { method: 'POST', body: out });
        return true;
      }
      if (SERVER_OWN.has(p) || SERVER_OWN_PREFIX.some((x) => p.startsWith(x))) return false;
      deps.send(res, 404, { ok: false, text: 'not part of Ghosts for teams' });
      return true;
    },
  };
  return api;
}
