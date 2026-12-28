#!/usr/bin/env node
// ee/ghosts-team/space/gate.mjs: the one listener a person's space has on its network.
// Under the ghostfleet Team License (ee/LICENSE).
//
// The Team server reaches a space only here (docs/ghosts-team.md, "3. The space"). It answers
// a request that carries the gate token the provisioner made for this container, and nothing
// else, and it forwards an allowlist of the single-person Ghosts API to fleet-serve on this
// container's own loopback. fleet-serve is unchanged: the gate's request IS a loopback request
// from the same uid with only the headers a browser on localhost sends, which is exactly what
// fleet-serve's local trust accepts (bin/fleet-serve.mjs localRequest). Inside the container
// that trust is the right one: the only person this fleet belongs to is the one the Team
// server signed in and routed here.
//
// The token only lets the Team server in. Anything running in the container is already in, so
// knowing the token gains it nothing; it is still taken out of the environment before anything
// is started, so it is not handed to every process for no reason.
import { isMain } from '../../../lib/is-main.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from './relay.mjs';
import { keepRoom } from './room.mjs';
import { createScreen } from './screen.mjs';

export const GATE_PORT = 8790;
const MAX_BODY = 32 * 1048576;       // an attachment is the largest thing that comes through

// What may come through, by method and path. Anything not here is 404 from the gate itself.
const GETS = new Set(['/api/ghosts', '/api/session', '/api/pane', '/api/grid', '/api/models', '/api/secrets', '/api/waiting', '/api/health']);
const POSTS = new Set(['/api/verb', '/api/attach', '/api/secrets/answer', '/api/secrets/forget']);
const GHOST_VERB = /^\/api\/ghosts\/[a-z][a-z-]{0,30}$/;
// The fleet verbs a ghost's chat uses, on the ghosts project only. Everything that makes or
// removes a session goes through /api/ghosts/<verb>, which knows what a ghost is.
const TOOLS = new Set(['fleet_send', 'fleet_interrupt', 'fleet_reopen', 'fleet_wake', 'fleet_model', 'fleet_answer', 'fleet_pause', 'fleet_resume', 'fleet_unqueue']);
const PROJECT = process.env.CLAUDE_FLEET_GHOSTS_PROJECT || 'ghosts';
// A copy of a ghost for a teammate (lib/ghosts.mjs shareOut, shareIn, shareBack): the Team
// server's own calls, on paths of the gate's own, each forwarded to one verb. The browser's relay
// carries /api/ghosts/<verb>, so those three verbs are refused on that path: a person cannot make
// a "copy" in their own space that claims a teammate shared it, or take something back as if they
// were the maker. The bundle is checked by the verb itself, at this end as at the other.
const SHARE = new Map([['/gate/share/out', '/api/ghosts/share-out'], ['/gate/share/in', '/api/ghosts/share-in'], ['/gate/share/back', '/api/ghosts/share-back']]);
const SHARE_VERB = /^\/api\/ghosts\/share-/;

export function createGate({ token, upstreamPort, login = null, screen = null, usage = null, relay = null, home = process.env.HOME }) {
  const want = Buffer.from(String(token || ''));
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) throw new Error('gate: no valid gate token');

  const send = (res, status, json) => {
    const body = JSON.stringify(json);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };
  const readBody = (req, cap) => new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > cap) { reject(Object.assign(new Error('too big'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
  const json = (buf) => { try { return JSON.parse(buf.toString('utf8') || '{}'); } catch { throw Object.assign(new Error('body is not JSON'), { status: 400 }); } };

  // The request fleet-serve receives: loopback, Host localhost:<port>, an Origin of the same
  // on a write, and only the headers a browser sends. No cookie, no authorization, nothing
  // the Team server or the browser behind it sent beyond the content type.
  function forward(req, res, url, body) {
    const port = upstreamPort();
    const origin = `http://localhost:${port}`;
    const headers = { host: `localhost:${port}`, accept: 'application/json' };
    if (req.method === 'POST') {
      headers.origin = origin;
      headers['content-type'] = req.headers['content-type'] === 'application/octet-stream' ? 'application/octet-stream' : 'application/json';
      headers['content-length'] = String(body.length);
    }
    const up = http.request({ host: '127.0.0.1', port, path: url.pathname + url.search, method: req.method, headers, timeout: 120000 }, (r) => {
      const h = { 'content-type': r.headers['content-type'] || 'application/json', 'cache-control': 'no-store' };
      if (r.headers['content-length']) h['content-length'] = r.headers['content-length'];
      res.writeHead(r.statusCode || 502, h);
      r.pipe(res);
    });
    up.on('timeout', () => up.destroy(new Error('fleet-serve did not answer')));
    up.on('error', () => { if (!res.headersSent) send(res, 502, { ok: false, text: 'this space is starting; try again in a moment' }); else res.destroy(); });
    up.end(req.method === 'POST' ? body : undefined);
  }

  async function handle(req, res) {
    try {
      // The scheme is part of what is checked: a bare token, or one under another scheme, is refused.
      const auth = String(req.headers.authorization || '');
      const got = Buffer.from(auth.startsWith('Bearer ') ? auth.slice(7) : '');
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return send(res, 401, { ok: false, text: 'no' });
      const url = new URL(req.url || '/', 'http://gate');
      const p = url.pathname;

      if (p.startsWith('/gate/login/')) {
        if (!login) return send(res, 501, { ok: false, text: 'Connect Claude is not in this image' });
        const verb = p.slice('/gate/login/'.length);
        if (verb === 'status' && req.method === 'GET') return send(res, 200, await login.status());
        if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST' });
        if (verb === 'start') { await readBody(req, 1024); return send(res, 200, await login.start()); }
        if (verb === 'code') {
          // The code goes to the one process that asked for it, as a string, and is in no log
          // here and in no error: a failure answers with the login's own state.
          const b = json(await readBody(req, 4096));
          return send(res, 200, await login.code(String(b.code ?? '')));
        }
        return send(res, 404, { ok: false, text: 'no such login step' });
      }
      // Claude Code's own sign-in screen (screen.mjs), for the Team server's own calls as well: what is
      // typed there can be a key, so no answer and no error repeats it.
      if (p === '/gate/screen' || p.startsWith('/gate/screen/')) {
        if (!screen) return send(res, 501, { ok: false, why: 'not-here' });
        const verb = p.slice('/gate/screen/'.length), get = p === '/gate/screen';
        if (get ? req.method !== 'GET' : req.method !== 'POST') return send(res, 405, { ok: false, why: 'method' });
        if (get) return send(res, 200, await screen.read());
        if (!['open', 'type', 'close'].includes(verb)) return send(res, 404, { ok: false, why: 'no-such-step' });
        try { const b = json(await readBody(req, 16384)) || {}; return send(res, 200, await (verb === 'type' ? screen.type(b) : screen[verb]())); }
        catch (e) { return send(res, e.status || 500, { ok: false, why: e.why || (e.status === 400 ? 'body' : 'failed') }); }
      }
      // The space's place on the relay (relay.mjs), for the Team server's own calls: a link that
      // pairs a phone is a way in, so it is answered here and is on no path the browser's relay
      // carries. A refusal is a word of relay.mjs's, never what the program printed.
      if (p === '/gate/relay' || p.startsWith('/gate/relay/')) {
        if (!relay) return send(res, 501, { ok: false, why: 'not-here' });
        const verb = p.slice('/gate/relay/'.length);
        if (p === '/gate/relay' ? req.method !== 'GET' : req.method !== 'POST') return send(res, 405, { ok: false, why: 'method' });
        if (p !== '/gate/relay' && !['join', 'pair', 'revoke'].includes(verb)) return send(res, 404, { ok: false, why: 'no-such-step' });
        try {
          if (p === '/gate/relay') return send(res, 200, await relay.status());
          const b = json(await readBody(req, 4096)) || {};
          return send(res, 200, await (verb === 'join' ? relay.join(b.code) : verb === 'pair' ? relay.pair(b.name) : relay.revoke(b.id)));
        } catch (e) { return send(res, e.status || 500, { ok: false, why: e.why || (e.status === 400 ? 'body' : 'failed') }); }
      }
      if (p === '/gate/usage' && req.method === 'GET') return send(res, 200, usage ? await usage() : { days: {}, lastTurnAt: null });
      if (SHARE.has(p)) {
        if (req.method !== 'POST') return send(res, 405, { ok: false, text: 'POST' });
        const body = await readBody(req, 1048576);
        json(body);
        return forward(req, res, new URL(SHARE.get(p), 'http://gate'), body);
      }
      if (SHARE_VERB.test(p)) return send(res, 404, { ok: false, text: 'not here' });

      if (req.method === 'GET' && (GETS.has(p))) return forward(req, res, url, null);
      if (req.method === 'POST' && (POSTS.has(p) || GHOST_VERB.test(p))) {
        const body = await readBody(req, p === '/api/attach' ? MAX_BODY : 1048576);
        if (p === '/api/verb') {
          const b = json(body);
          if (!TOOLS.has(b.tool)) return send(res, 403, { ok: false, text: `${String(b.tool).slice(0, 40)} is not a ghost's` });
          if (!b.args || b.args.project !== PROJECT) return send(res, 403, { ok: false, text: 'only the ghosts project lives here' });
        }
        if (p === '/api/attach' && url.searchParams.get('project') !== PROJECT) return send(res, 403, { ok: false, text: 'only the ghosts project lives here' });
        return forward(req, res, url, body);
      }
      return send(res, 404, { ok: false, text: 'not here' });
    } catch (e) {
      if (!res.headersSent) send(res, e.status || 500, { ok: false, text: e.status ? e.message : 'internal error' });
    }
  }
  return { handle };
}

// Tokens per UTC day and the last turn's time, from this home's transcripts. Numbers only:
// the admin's view is built from this and must never carry a word of what was said.
export function createUsage({ home, roots }) {
  const dirs = roots || [path.join(home, '.claude', 'projects')];
  const seen = new Map();          // file -> {mtime, size, days, last}
  const read = (f) => {
    const st = fs.statSync(f);
    const c = seen.get(f);
    if (c && c.mtime === st.mtimeMs && c.size === st.size) return c;
    const days = {}; let last = 0;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.includes('"usage"')) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      const u = o?.message?.usage; const ts = Date.parse(o?.timestamp || '');
      if (!u || !Number.isFinite(ts)) continue;
      const n = [u.input_tokens, u.output_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens]
        .reduce((a, v) => a + (Number.isFinite(v) && v > 0 ? v : 0), 0);
      const day = new Date(ts).toISOString().slice(0, 10);
      days[day] = (days[day] || 0) + n;
      last = Math.max(last, ts);
    }
    const r = { mtime: st.mtimeMs, size: st.size, days, last };
    seen.set(f, r);
    return r;
  };
  return async function usage() {
    const days = {}; let last = 0;
    const walk = (d, depth) => {
      let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const f = path.join(d, e.name);
        if (e.isDirectory() && depth < 3) walk(f, depth + 1);
        else if (e.isFile() && e.name.endsWith('.jsonl')) {
          try { const r = read(f); for (const [k, v] of Object.entries(r.days)) days[k] = (days[k] || 0) + v; last = Math.max(last, r.last); } catch {}
        }
      }
    };
    for (const d of dirs) walk(d, 0);
    return { days, lastTurnAt: last ? Math.floor(last / 1000) : null };
  };
}

// fleet-serve's port is whatever its own config says (fleet-serve init wrote it at build).
export function servePort(home) {
  for (const f of [path.join(home, '.config', 'ghostfleet', 'serve.json')]) {
    try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); if (Number.isInteger(c.port)) return c.port; } catch {}
  }
  return 8787;
}

if (isMain(import.meta.url)) {
  const token = process.env.GHOST_GATE_TOKEN;
  delete process.env.GHOST_GATE_TOKEN;
  const home = process.env.HOME || '/home/ghost';
  let login = null;
  try { login = (await import('./login.mjs')).createLogin({ home, env: process.env }); }
  catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') console.error(`gate: Connect Claude is off: ${e.message}`); }
  const screen = createScreen({ home });
  const gate = createGate({ token, upstreamPort: () => servePort(home), login, screen, usage: createUsage({ home }),
    relay: createRelay({ home }), home });
  keepRoom({ home });
  const server = http.createServer((req, res) => { gate.handle(req, res); });
  server.headersTimeout = 15000;
  server.listen(GATE_PORT, '0.0.0.0', () => console.log(`gate: listening on :${GATE_PORT}`));
  // A sign-in still open is a tmux server of its own, which does not end because the gate does.
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, async () => { server.close(); try { await login?.close(); await screen.close(); } catch {} process.exit(0); });
}
