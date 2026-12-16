// lib/connect-auth.mjs — the store behind "connected apps" (docs/CONNECT.md).
//
// A connected app is a phone app the owner signs in to ghostfleet once: a passkey, then one
// of his agent sessions, then consent. After that the app holds a bearer token and nothing
// else. This file is everything that token is checked against, and it is read on the
// machine where the agent runs, on every call — a forwarding host relays a bearer and never
// decides about one (bin/fleet-serve.mjs, the connect dispatcher).
//
// THREE FILES under <config>/connect/, each 0600 in a 0700 directory:
//   clients.json  the apps the owner registered with `fleet-connect client add`: an id, a
//                 display name, the ONE redirect URI it may be sent to (exact match, never a
//                 prefix), an optional setup URI, and the scope a turn it starts is held to
//   tokens.json   one row per issued token: the sha256 of the token, never the token, the
//                 client, the agent it talks to, the scope the owner consented to, and when
//                 it was made and last used
//   codes.json    the authorization codes in flight: sha256 again, and each one is bound to
//                 the client, the exact redirect, the PKCE S256 challenge and the agent picked
//   sms.json      the doors an iPhone posts its texts through for sign-in codes (gfsms_ tokens,
//                 sha256 again: docs/ghosts/browser.md §7), and whether this Mac's own Messages
//                 is read for them. At the end of this file.
//
// WHY THE SCOPE IS COPIED INTO THE TOKEN. The consent sheet showed the owner one scope, and
// that is the scope he agreed to. Reading the client's live registration on every call would
// let a later edit widen what an existing token may do without anybody consenting again — so
// a client cannot be edited in place at all: removing it drops its tokens, and adding it back
// is a new consent on the next connect.
//
// EVERY READ-MODIFY-WRITE TAKES ONE LOCK. The server writes last-use stamps while the CLI
// revokes, and a revoke lost to a concurrent stamp would be a token that comes back to life.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
// A token's photos go with it (docs/CONNECT.md §4). Imported both ways: this module calls it only
// from inside a revoke, never while either module is still loading.
import { dropAttachments, dropAudio } from './connect-media.mjs';
import { redactConnectToken as redact } from './secret-shape.mjs';

export const connectDir = () => process.env.GHOSTFLEET_CONNECT_DIR || path.join(os.homedir(), '.config', 'ghostfleet', 'connect');
const clientsFile = () => path.join(connectDir(), 'clients.json');
const tokensFile = () => path.join(connectDir(), 'tokens.json');
const codesFile = () => path.join(connectDir(), 'codes.json');

export const TOKEN_RE = /^gfapp_[A-Za-z0-9_-]{43}$/;
export const IDLE_MS = 90 * 24 * 3600 * 1000;      // a token nobody used for 90 days stops working
export const CODE_TTL_MS = 120 * 1000;             // an authorization code lives two minutes, once
// A last-use stamp is a disk write. The app long-polls every 25 s, and the only reader of the
// stamp is a 90-day idle rule and a Settings row, so a minute of resolution costs nothing.
const STAMP_EVERY_MS = 60 * 1000;

export const CLIENT_ID_OK = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const GLOB_OK = /^[A-Za-z0-9_*.:-]{1,128}$/;
export const SKILL_OK = /^[A-Za-z0-9_.:-]{1,64}$/;
const TOKEN_ID_OK = /^tk_[0-9a-f]{16}$/;

// A token's own redaction is in lib/secret-shape.mjs, with the fleet's other secret shapes: the
// memory and this server redact the same token by one rule.
export { redact };
export const digest = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const b64sha = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url');

// Hex digests of equal length, compared without an early exit: a lookup that returned faster
// for a longer matching prefix would let a caller learn a stored hash a byte at a time.
function sameHex(a, b) {
  const x = Buffer.from(String(a), 'utf8'), y = Buffer.from(String(b), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function read(f, fallback) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } }
function write(f, value) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, f);
}
function withLock(fn) {
  const dir = connectDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, '.lock');
  for (let i = 0; i < 500; i++) {
    let fd;
    try { fd = fs.openSync(lock, 'wx'); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // A lock nobody released belongs to a writer that died: every holder here does a
      // read and a rename, which is milliseconds, never five seconds.
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.unlinkSync(lock); } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      continue;
    }
    try { return fn(); } finally { try { fs.closeSync(fd); fs.unlinkSync(lock); } catch {} }
  }
  throw new Error(`the connect store is locked (${lock}) — remove the file if no fleet-connect or fleet-serve is writing`);
}

// ── clients ───────────────────────────────────────────────────────────────────────────
// A redirect or setup URI the owner registers. A URL with a scheme, and never one a page
// could be scripted through. A fragment is refused because the code is appended as a query.
export function uriProblem(u, what = 'redirect') {
  let x;
  try { x = new URL(String(u)); } catch { return `${what} '${u}' is not an absolute URI`; }
  if (['javascript:', 'data:', 'file:', 'blob:', 'about:', 'vbscript:'].includes(x.protocol)) return `${what} may not use ${x.protocol}`;
  if (x.hash) return `${what} may not carry a #fragment`;
  if (x.username || x.password) return `${what} may not carry credentials`;
  if (x.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(x.hostname)) return `${what} over plain http is only allowed for localhost`;
  if (/[\s<>"'`\\]/.test(String(u))) return `${what} may not contain spaces, quotes or angle brackets`;
  return '';
}

export function clients() {
  const v = read(clientsFile(), { clients: [] });
  return Array.isArray(v.clients) ? v.clients.filter(c => c && CLIENT_ID_OK.test(c.id)) : [];
}
export const client = (id) => clients().find(c => c.id === id) || null;

// Every root is stored RESOLVED (realpath), so a guard compares against the real place and
// a symlink in the registered path cannot point the scope somewhere else later.
export function normScope({ tools = [], deny = [], read: roots = [], skills = [] } = {}) {
  const bad = [...tools, ...deny].find(g => !GLOB_OK.test(String(g)));
  if (bad !== undefined) throw new Error(`'${bad}' is not a tool glob (letters, digits, _ * . : -)`);
  const badSkill = skills.find(s => !SKILL_OK.test(String(s)));
  if (badSkill !== undefined) throw new Error(`'${badSkill}' is not a skill name`);
  const real = roots.map(r => {
    if (!path.isAbsolute(String(r))) throw new Error(`--read '${r}' must be an absolute path`);
    try { return fs.realpathSync(String(r)); } catch { throw new Error(`--read '${r}' does not exist`); }
  });
  const uniq = (a) => [...new Set(a.map(String))];
  return { tools: uniq(tools), deny: uniq(deny), read: uniq(real), skills: uniq(skills) };
}

export function addClient({ id, name, redirect, setup = '', scope = {} }) {
  if (!CLIENT_ID_OK.test(String(id || ''))) throw new Error(`client id '${id}' must be 1-64 lowercase letters, digits, _ or -, starting with a letter or digit`);
  const nm = String(name || '').trim();
  if (!nm || nm.length > 64 || /[\u0000-\u001f\u007f<>]/.test(nm)) throw new Error('--name must be 1-64 printable characters, no angle brackets');
  const rp = uriProblem(redirect, 'redirect');
  if (rp) throw new Error(rp);
  if (setup) { const sp = uriProblem(setup, 'setup'); if (sp) throw new Error(sp); }
  const sc = normScope(scope);
  return withLock(() => {
    const all = clients();
    if (all.some(c => c.id === id)) throw new Error(`client '${id}' is already registered — remove it first (fleet-connect client remove ${id}); that signs out its apps, which then connect again and are asked to consent to the new scope`);
    const rec = { id, name: nm, redirect: String(redirect), ...(setup ? { setup: String(setup) } : {}), scope: sc, created: new Date().toISOString() };
    write(clientsFile(), { clients: [...all, rec] });
    return rec;
  });
}

export function removeClient(id) {
  const r = withLock(() => {
    const all = clients();
    if (!all.some(c => c.id === id)) return { removed: false, tokens: 0 };
    write(clientsFile(), { clients: all.filter(c => c.id !== id) });
    const t = rawTokens(), keep = t.filter(x => x.client !== id);
    if (keep.length !== t.length) write(tokensFile(), { tokens: keep });
    return { removed: true, tokens: t.length - keep.length, gone: t.filter(x => x.client === id).map(x => x.id) };
  });
  for (const tid of r.gone || []) { dropAttachments(tid); dropAudio(tid); }
  return { removed: r.removed, tokens: r.tokens };
}

// ── tokens ────────────────────────────────────────────────────────────────────────────
function rawTokens() {
  const v = read(tokensFile(), { tokens: [] });
  return Array.isArray(v.tokens) ? v.tokens.filter(t => t && TOKEN_ID_OK.test(t.id) && /^[0-9a-f]{64}$/.test(t.sha256)) : [];
}
const lastUse = (t) => Date.parse(t.last_used || t.created) || 0;
export const idleExpired = (t, at = Date.now()) => at - lastUse(t) > IDLE_MS;

const agentOk = (a) => a && typeof a.sock === 'string' && a.sock && typeof a.session === 'string' && a.session;

// The token itself is returned ONCE, to be handed to the app, and never written anywhere.
export function mintToken({ client: id, agent }) {
  const c = client(id);
  if (!c) throw new Error(`no client '${id}' is registered here`);
  if (!agentOk(agent)) throw new Error('a token needs an agent: {sock, session, profile}');
  const token = `gfapp_${crypto.randomBytes(32).toString('base64url')}`;
  const rec = { id: `tk_${crypto.randomBytes(8).toString('hex')}`, sha256: digest(token), client: c.id,
    agent: { sock: agent.sock, session: agent.session, profile: String(agent.profile || '') },
    scope: c.scope, created: new Date().toISOString(), last_used: null };
  withLock(() => write(tokensFile(), { tokens: [...rawTokens(), rec] }));
  return { token, id: rec.id, scope: rec.scope };
}

// What every /api/connect call is checked with, on the agent's host. A revoked token has no
// row; an idle one has a row that is refused; a token whose client was removed is refused
// with it. Constant-time over every row, so no answer comes back faster for a near miss.
export function checkAppToken(bearer) {
  if (!TOKEN_RE.test(String(bearer || ''))) return null;
  const h = digest(bearer), at = Date.now();
  let hit = null;
  for (const t of rawTokens()) if (sameHex(t.sha256, h)) hit = t;
  if (!hit || idleExpired(hit, at)) return null;
  const c = client(hit.client);
  if (!c) return null;
  if (at - lastUse(hit) > STAMP_EVERY_MS || !hit.last_used) {
    try {
      withLock(() => {
        const all = rawTokens(), row = all.find(t => t.id === hit.id);
        if (!row) return;                                   // revoked between the read and now
        row.last_used = new Date(at).toISOString();
        write(tokensFile(), { tokens: all });
      });
    } catch {}
    // ...and the revoke that won that race wins the call too.
    if (!rawTokens().some(t => t.id === hit.id)) return null;
  }
  return { id: hit.id, client: c.id, name: c.name, agent: { ...hit.agent }, scope: hit.scope };
}

// IS THIS TOKEN STILL GOOD, by its id and without its bearer: for a turn queued while the
// token was live and delivered later, which must not run if the owner revoked the app in
// between. The same refusals as checkAppToken, and no last-use stamp — nobody used it.
export function tokenById(id) {
  if (!TOKEN_ID_OK.test(String(id || ''))) return null;
  const t = rawTokens().find(x => x.id === id);
  if (!t || idleExpired(t)) return null;
  const c = client(t.client);
  return c ? { id: t.id, client: c.id, name: c.name, agent: { ...t.agent }, scope: t.scope } : null;
}

// The Settings rows and `fleet-connect tokens`: everything but the hash.
export function listTokens() {
  const names = new Map(clients().map(c => [c.id, c.name]));
  return rawTokens().map(t => ({ id: t.id, client: t.client, name: names.get(t.client) || t.client,
    agent: { ...t.agent }, created: t.created, last_used: t.last_used, expired: idleExpired(t),
    approve_signin: signinOf(t) }));
}

// ── the sign-in switch (docs/CONNECT.md §11) ─────────────────────────────────────────
// Claude Code asks the desk before `mcp__<server>__complete_authentication` runs, and nothing
// a hook or an allow rule says answers that dialog, so an app's one-tap re-auth waited on a
// person until its turn failed. With this switch on for ONE connection, lib/connect-approve.mjs
// answers that one dialog in that connection's own re-auth step and nowhere else.
//   IT LIVES ON THE TOKEN ROW, the grant the consent sheet created: connecting the app again is
// a new token with the switch off, and revoking the app takes the switch with it. It is not in
// what checkAppToken or tokenById return, so no app route can read it, and the only writers are
// setSigninSwitch (the owner's route behind a fresh passkey, or `fleet-connect approve-signin`
// at the desk) and noteSigninApproved (the approver, which can only stamp `last`).
//   ONE CONNECTION AT A TIME. Turning it on while another token has it on is refused, naming
// that one: the owner turns it off there first, so there is never a second app it is on for
// that he forgot about.
const signinOf = (t) => {
  const s = t && typeof t.approve_signin === 'object' && t.approve_signin ? t.approve_signin : {};
  const last = s.last && typeof s.last === 'object' && typeof s.last.at === 'string'
    ? { at: s.last.at, server: String(s.last.server || ''), turn: String(s.last.turn || '') } : null;
  return { on: s.on === true, at: typeof s.at === 'string' ? s.at : null, by: typeof s.by === 'string' ? s.by : null, last };
};
// The switch for a live token, or null: a revoked, idle or orphaned token's switch is off,
// whatever its row still says.
export function signinSwitch(id) {
  if (!tokenById(id)) return null;
  return signinOf(rawTokens().find(t => t.id === id));
}
export function setSigninSwitch(id, on, { by = '' } = {}) {
  if (!TOKEN_ID_OK.test(String(id || ''))) return { ok: false, code: 'no_token', text: 'no such token' };
  return withLock(() => {
    const all = rawTokens(), row = all.find(t => t.id === id);
    if (!row || (on && idleExpired(row)) || (on && !client(row.client))) return { ok: false, code: 'no_token', text: 'no such token' };
    if (on) {
      const other = all.find(t => t.id !== id && signinOf(t).on && !idleExpired(t) && client(t.client));
      if (other) {
        const name = client(other.client)?.name || other.client;
        return { ok: false, code: 'one_app', text: `it is already on for ${name} (${other.id}); turn it off there first`, other: { id: other.id, client: other.client, name } };
      }
    }
    const was = signinOf(row);
    row.approve_signin = { on: !!on, at: new Date().toISOString(), by: String(by).slice(0, 64), ...(was.last ? { last: was.last } : {}) };
    write(tokensFile(), { tokens: all });
    return { ok: true, approve_signin: signinOf(row) };
  });
}
// The approver's stamp, shown in the app's row. It cannot turn the switch on: a row whose switch
// is off keeps it off, and a stamp on it says what happened while it was on.
export function noteSigninApproved(id, { at, server, turn } = {}) {
  if (!TOKEN_ID_OK.test(String(id || ''))) return false;
  return withLock(() => {
    const all = rawTokens(), row = all.find(t => t.id === id);
    if (!row) return false;
    const was = signinOf(row);
    row.approve_signin = { on: was.on, at: was.at, by: was.by,
      last: { at: new Date(Number(at) || Date.now()).toISOString(), server: String(server || ''), turn: String(turn || '') } };
    write(tokensFile(), { tokens: all });
    return true;
  });
}

export function revokeToken(id) {
  if (!TOKEN_ID_OK.test(String(id || ''))) return false;
  const ok = withLock(() => {
    const all = rawTokens(), keep = all.filter(t => t.id !== id);
    if (keep.length === all.length) return false;
    write(tokensFile(), { tokens: keep });
    return true;
  });
  if (ok) { dropAttachments(id); dropAudio(id); }
  return ok;
}

// DELETE /api/connect/token: the app signing itself out, by the bearer it holds.
export function revokeBearer(bearer) {
  if (!TOKEN_RE.test(String(bearer || ''))) return false;
  const h = digest(bearer);
  const gone = withLock(() => {
    const all = rawTokens();
    let gone = null;
    for (const t of all) if (sameHex(t.sha256, h)) gone = t.id;
    if (!gone) return false;
    write(tokensFile(), { tokens: all.filter(t => t.id !== gone) });
    return gone;
  });
  if (!gone) return false;
  dropAttachments(gone); dropAudio(gone);
  return true;
}

// ── authorization codes ──────────────────────────────────────────────────────────────
// PKCE: the app sent b64url(sha256(verifier)) to /connect and sends the verifier itself with
// the code. RFC 7636 §4.1 bounds the verifier to 43-128 unreserved characters.
export const CHALLENGE_OK = /^[A-Za-z0-9_-]{43}$/;
export const VERIFIER_OK = /^[A-Za-z0-9._~-]{43,128}$/;
export const pkceS256 = (verifier) => b64sha(verifier);

function rawCodes(at = Date.now()) {
  const v = read(codesFile(), { codes: [] });
  return (Array.isArray(v.codes) ? v.codes : []).filter(c => c && /^[0-9a-f]{64}$/.test(c.sha256) && c.exp > at);
}

// `agent` here carries whatever the page showed and where the agent lives (`host`: '' for
// this machine, or a paired host's key); the token minted from it keeps only sock, session
// and profile, on the machine the session runs on.
//   The client and its redirect are NOT looked up here. The registration that counts is the
// one on the agent's host, which may be a paired machine: the caller checked the pair against
// that registration, and the token is minted there against it again.
export function issueCode({ client: id, redirect, challenge, agent }) {
  if (!CLIENT_ID_OK.test(String(id || ''))) throw new Error(`'${id}' is not a client id`);
  if (uriProblem(redirect)) throw new Error('a code needs the exact redirect it will be sent to');
  if (!CHALLENGE_OK.test(String(challenge || ''))) throw new Error('code_challenge must be 43 base64url characters (S256)');
  if (!agentOk(agent)) throw new Error('a code needs an agent');
  const code = crypto.randomBytes(32).toString('base64url');
  const rec = { sha256: digest(code), client: id, redirect, challenge, agent, exp: Date.now() + CODE_TTL_MS };
  withLock(() => write(codesFile(), { codes: [...rawCodes(), rec] }));
  return code;
}

// ONE-TIME MEANS ONE ATTEMPT. The row is deleted by the first redemption that names it,
// whatever that redemption's verifier or redirect turn out to be: a code that survived a
// wrong verifier could be tried again, and the app never needs a second try at a code it
// made itself two minutes ago — it starts the flow again.
export function redeemCode({ code, client: id, redirect, verifier }) {
  const fail = (why) => ({ error: 'invalid_grant', why });
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) return fail('malformed code');
  const h = digest(code);
  const rec = withLock(() => {
    const all = rawCodes();
    let hit = null;
    for (const c of all) if (sameHex(c.sha256, h)) hit = c;
    write(codesFile(), { codes: all.filter(c => c !== hit) });
    return hit;
  });
  if (!rec) return fail('unknown, used or expired code');
  if (rec.client !== id) return fail('the code was issued to another client');
  if (rec.redirect !== redirect) return fail('redirect_uri does not match the one the code was issued for');
  if (!VERIFIER_OK.test(String(verifier || ''))) return fail('code_verifier must be 43-128 unreserved characters');
  if (!sameHex(pkceS256(verifier), rec.challenge)) return fail('code_verifier does not match the code_challenge');
  return { ok: true, client: rec.client, redirect: rec.redirect, agent: rec.agent };
}

// ── what the server says about it ────────────────────────────────────────────────────
// docs/CONNECT.md §8: every refusal an app sees has one shape, so the app can act on `code`
// without reading prose — 401 auth_revoked drops the token, 503 agent_offline retries, and so on.
// `limit_bytes` is the cap a 413 refused it under, so the app can size the next one to fit.
export const appError = (code, message, { retryable = false, retry_after_ms, limit_bytes } = {}) =>
  ({ error: { code, message: redact(message), retryable, ...(retry_after_ms ? { retry_after_ms } : {}),
              ...(Number.isInteger(limit_bytes) ? { limit_bytes } : {}) } });

// The GET /connect query, checked BEFORE anything is shown. A bad one gets an error page and is
// never redirected: until the client and its redirect have been matched to a registration, the
// redirect is just a string somebody typed, and sending the browser to it would make this page
// an open redirector that carries a code.
export const STATE_OK = /^[A-Za-z0-9_-]{22,512}$/;          // ≥16 random bytes, base64url
export function authorizeProblem(q) {
  const g = (k) => (typeof q.get === 'function' ? q.get(k) : q[k]);
  if (!CLIENT_ID_OK.test(String(g('client_id') || ''))) return 'client_id is missing or malformed';
  if (uriProblem(g('redirect_uri') || '')) return 'redirect_uri is missing or not a URI this server would send anyone to';
  if (g('response_type') !== 'code') return "response_type must be 'code'";
  if (g('code_challenge_method') !== 'S256') return "code_challenge_method must be 'S256'";
  if (!CHALLENGE_OK.test(String(g('code_challenge') || ''))) return 'code_challenge must be 43 base64url characters';
  if (!STATE_OK.test(String(g('state') || ''))) return 'state must be at least 16 random bytes, base64url';
  return '';
}

// A redirect is the registered URI with the result appended. String concatenation, not URL:
// a custom-scheme URI must come back byte for byte as it was registered, and URL's
// serialiser is free to normalise one (an empty path, a host's case) on the way out.
export function redirectWith(uri, params) {
  const qs = Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  return `${uri}${uri.includes('?') ? '&' : '?'}${qs}`;
}

// The base_url an app is handed, for a session here (no key) or on a paired machine. The app
// appends `/api/connect/…` to it verbatim, so it must never end in '/': an origin typed with
// one (`fleet-serve init --origin https://box/`) would otherwise reach the app as
// `https://box/`, and every request it built would start `//api/connect/…`. Built here, once,
// for every place that emits one.
export const baseUrl = (origin, key = '') => String(origin || '').replace(/\/+$/, '') + (key ? `/host/${key}` : '');

// What the consent sheet and the token exchange say the app may use, in words a person reads:
// the MCP servers its tool globs name, the folders and files it may read (their last path
// segment, never the whole path), and its skills. The full scope stays on the agent's host.
//   Display only: no route takes these back. Two roots with one name (a file notes/setup.md and a
// folder skills/setup) read "setup, setup", which says nothing about what is being allowed, so
// those two take parent folders, only as many as tell them apart, and keep their extension.
export function readLabels(roots = []) {
  const parts = roots.map(r => String(r).split(path.sep).filter(Boolean));
  const short = roots.map(r => path.basename(r).replace(/\.[A-Za-z0-9]+$/, ''));
  return roots.map((r, i) => {
    const rivals = parts.filter((_, j) => j !== i && short[j] === short[i]);
    if (!rivals.length) return short[i];
    let n = 2;
    const tail = (p) => p.slice(-n).join('/');
    while (n < parts[i].length && rivals.some(p => tail(p) === tail(parts[i]))) n++;
    return tail(parts[i]);
  });
}
export function scopeSummary(scope = {}) {
  const mcp = [...new Set((scope.tools || []).map(g => /^mcp__([^_*]+(?:_[^_*]+)*)__/.exec(g)?.[1]).filter(Boolean))];
  return { mcp, read: readLabels(scope.read || []), skills: [...(scope.skills || [])] };
}

// A grid card, as the app is told it: asleep, idle or busy. A session waiting on a person
// (need-you) is in the middle of a turn, so a message from the app would queue behind it.
export function agentState(card) {
  const st = card.team_status || card.status;
  if (card.asleep || st === 'parked' || st === 'asleep') return 'asleep';
  return ['working', 'starting', 'need-you'].includes(st) ? 'busy' : 'idle';
}
// The ship's colour is its status light (brand/tokens.css, .gf-led): the same colour the grid
// draws, as a hex the app can paint without our stylesheet.
const LED_HEX = { working: '#5fd7d7', 'need-you': '#ff5f5f', ready: '#87d787', starting: '#ffd75f',
  limit: '#ffd75f', interrupted: '#ffd75f', unknown: '#ffd75f' };
export const shipColor = (card) => (card.asleep ? '#8a8a8a' : LED_HEX[card.team_status || card.status] || '#8a8a8a');
export const isWorkProfile = (p) => !p || p === 'work' || p === 'default';

// ── the door for texts (docs/ghosts/browser.md §7) ────────────────────────────────────────────
// An iPhone automation posts each text it gets to POST /api/sms with one of these tokens, so a
// ghost signing in can be handed the code in it. A token opens that one door and nothing else: it
// is not an app token, it reaches no agent and no route but /api/sms, and what it brings is kept in
// memory only (lib/otp-sms.mjs). Shown ONCE when made; only its sha256 is written. The Settings
// rows list them beside the connected apps, each with a Revoke.
export const SMS_TOKEN_RE = /^gfsms_[A-Za-z0-9_-]{43}$/;
const SMS_ID_OK = /^sm_[0-9a-f]{16}$/;
const smsFile = () => path.join(connectDir(), 'sms.json');
const rawSms = () => {
  const v = read(smsFile(), {});
  return { tokens: Array.isArray(v?.tokens) ? v.tokens.filter(t => t && SMS_ID_OK.test(t.id) && /^[0-9a-f]{64}$/.test(t.sha256)) : [],
           mac: v?.mac && typeof v.mac === 'object' ? { on: v.mac.on === true, at: typeof v.mac.at === 'string' ? v.mac.at : null } : { on: false, at: null } };
};
export function mintSmsToken() {
  const token = `gfsms_${crypto.randomBytes(32).toString('base64url')}`;
  const rec = { id: `sm_${crypto.randomBytes(8).toString('hex')}`, sha256: digest(token), created: new Date().toISOString(), last_used: null };
  withLock(() => { const v = rawSms(); write(smsFile(), { ...v, tokens: [...v.tokens, rec] }); });
  return { token, id: rec.id };
}
// The door's check: the id of the token, or null. Constant-time over every row, as an app token's.
export function checkSmsToken(bearer) {
  if (!SMS_TOKEN_RE.test(String(bearer || ''))) return null;
  const h = digest(bearer), at = Date.now();
  let hit = null;
  for (const t of rawSms().tokens) if (sameHex(t.sha256, h)) hit = t;
  if (!hit) return null;
  if (!hit.last_used || at - Date.parse(hit.last_used) > STAMP_EVERY_MS) {
    try {
      withLock(() => {
        const v = rawSms(), row = v.tokens.find(t => t.id === hit.id);
        if (!row) return;
        row.last_used = new Date(at).toISOString();
        write(smsFile(), v);
      });
    } catch {}
    if (!rawSms().tokens.some(t => t.id === hit.id)) return null;
  }
  return { id: hit.id };
}
export function listSmsTokens() {
  return rawSms().tokens.map(t => ({ id: t.id, created: t.created || null, last_used: t.last_used || null }));
}
export function revokeSmsToken(id) {
  if (!SMS_ID_OK.test(String(id || ''))) return false;
  return withLock(() => {
    const v = rawSms(), keep = v.tokens.filter(t => t.id !== id);
    if (keep.length === v.tokens.length) return false;
    write(smsFile(), { ...v, tokens: keep });
    return true;
  });
}
export const isSmsTokenId = (id) => SMS_ID_OK.test(String(id || ''));
// Whether this Mac's own Messages is read for codes: off until the owner turns it on.
export const smsMac = () => rawSms().mac;
export function setSmsMac(on) {
  return withLock(() => {
    const v = rawSms();
    const mac = { on: !!on, at: new Date().toISOString() };
    write(smsFile(), { ...v, mac });
    return mac;
  });
}
