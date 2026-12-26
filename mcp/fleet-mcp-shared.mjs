#!/usr/bin/env node
// fleet-mcp — ONE ghostfleet MCP server per machine and profile, over HTTP, instead of a stdio
// process per Claude session; and the same daemon starts heavy stdio MCP servers (the browser
// tool) only when a session first calls one, and stops them when it goes quiet.
//
//   fleet-mcp serve   [--profile P] [--port N]     run the daemon (what launchd / systemd run)
//   fleet-mcp start | stop | restart | status [--profile P]
//   fleet-mcp ensure  [--profile P]                start it if it should run and does not
//   fleet-mcp wire    [--profile P | --config DIR] point a profile's Claude config at it (install.sh)
//   fleet-mcp unwire  [--profile P]                put the stdio servers back
//   fleet-mcp shared  on|off [--profile P]         whether install wires this profile at all
//   fleet-mcp lazy    [list | add <name> | remove <name>] [--profile P]
//
// WHY. Claude Code starts its own copy of every MCP server for every session and keeps it for the
// session's whole life. Measured on one 64 GB Mac with 26 sessions open and 10.6 of 12 GB of swap
// in use: 28 copies of fleet-mcp.mjs (465 MB), and 22 copies of the browser tool at THREE processes
// each — an `npm exec` wrapper, the server, and its telemetry watchdog — about 1.7 GB, for a tool
// almost no session ever opened. A per-session server also goes STALE: a five-day-old fleet-mcp.mjs
// accepted an argument a `cf-sync` had added and silently ignored it.
//
// THE SHAPE, and why each part is the way it is.
//
//   One daemon per PROFILE, on 127.0.0.1. A profile is one Claude config dir (~/.claude-<p>), and
//   its .claude.json is where Claude reads user-scope MCP servers, so a profile is the unit that
//   can be pointed somewhere. Its settings, key, port and caches live in
//   ~/.config/ghostfleet/mcp/<profile>/ — on this machine, never in a repo.
//
//   IDENTITY RIDES ON EVERY REQUEST. A stdio server knew whose it was from the environment it
//   inherited (TMUX, CLAUDE_FLEET_SOCK, CLAUDE_FLEET_DIR, CLAUDE_CONFIG_DIR, the slot…); a shared
//   one has no such thing. Claude Code expands ${VAR:-} inside an http server's `headers` from
//   the SESSION's environment (measured on 2.1.321: user scope, `claude mcp list` and a live
//   session alike), so the config names each variable once and every request carries the
//   caller's own values. IDENTITY below is that list, and the config is written FROM it, so the
//   two cannot drift.
//
//   EVERY CALL RUNS IN A CHILD with exactly that environment: mcp/fleet-mcp.mjs, the stdio server,
//   handed one tools/call line. So a tool acts as the calling session through the very code path
//   it always took — no second implementation of "who am I", no shared process.env two concurrent
//   callers could see each other through — and the code that runs is whatever is on disk NOW,
//   which is the staleness case gone for the verbs themselves. ~50 ms of node start per call,
//   against commands that take hundreds.
//
//   A KEY PER PROFILE, in a header the config passes. What it protects: a web page (a browser can
//   POST to 127.0.0.1, and nothing else here would stop a page driving fleet_send — Origin and
//   Host are refused too, for DNS rebinding), another user on the machine (the key file and the
//   config are 0600), and one profile's session acting in another profile (the key must be THIS
//   profile's, and the config dir the request claims must be this daemon's). What it does NOT
//   protect: a process running as you can read the key exactly as it can read your config — and
//   it could already run bin/fleet-* as any session from a shell. It is not a sandbox and does
//   not pretend to be one.
//
//   THE HEAVY SERVERS ARE PROXIED, under their OWN names. /mcp/<name> answers initialize and
//   tools/list from a cache, so every session still sees the browser tool's tools (named
//   mcp__chrome-devtools__*, as before: permissions and skills keep matching), and spawns the
//   real server only on a call — one per session, because browser state must never cross
//   sessions — and stops it after `idle_minutes` (10) without one. A session that never calls it
//   spawns nothing. The alternative, folding those tools into the ghostfleet server, renames every
//   one of them; a stdio shim per session still costs a process per session, which is the cost
//   being removed.
//
//   SUPERVISED LIKE fleet-telegram: launchd on macOS, a systemd --user unit on Linux, a pidfile
//   elsewhere — KeepAlive / Restart=always bring it back, and it exits by itself when its own code
//   changes on disk (a cf-sync), so the supervisor restarts it on the new code.
//
// Node builtins only: ghostfleet is a zero-dependency package.
import { isMain } from '../lib/is-main.mjs';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cfgFor, projectForSock } from '../lib/projects.mjs';
import { durablePath, launchdLoad } from '../lib/service-unit.mjs';

const HOME = os.homedir();
const SELF = (() => { try { return fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return fileURLToPath(import.meta.url); } })();
const MCPDIR = path.dirname(SELF);
const STDIO = path.join(MCPDIR, 'fleet-mcp.mjs');
const DISPATCH = path.join(MCPDIR, 'fleet-dispatch.mjs');
const VERSION = '1.0.0';

// ── who a request is ────────────────────────────────────────────────────────
// header -> the variable the session had -> what a legal value looks like. ORDER IS NOT
// SIGNIFICANT; the set is the variables bin/fleet-* and mcp/fleet-dispatch.mjs read to know
// which session, fleet, profile and checkout they are acting for (measured with a grep over
// fleet-spawn, -send, -list, -inbox, -know, -worktrees, -read, -answer, -stop and -ledger;
// the CLAUDE_FLEET_* names it also found are timings and test switches). Anything
// else in the child's environment is the daemon's own, never the caller's: a header can name a
// variable only from this table, so a request cannot set NODE_OPTIONS or PATH for the child.
const ABS = /^\/[^\x00-\x1f\x7f]{0,4095}$/;
const WORD = /^[^\x00-\x1f\x7f]{1,256}$/;
export const IDENTITY = [
  ['X-Fleet-Tmux',    'TMUX',                 /^\/[^\x00-\x1f\x7f,]{1,1024},\d{1,10},\d{1,10}$/],
  ['X-Fleet-Pane',    'TMUX_PANE',            /^%\d{1,10}$/],
  ['X-Fleet-Sock',    'CLAUDE_FLEET_SOCK',    /^[A-Za-z0-9._-]{1,200}$/],
  ['X-Fleet-Dir',     'CLAUDE_FLEET_DIR',     ABS],
  ['X-Fleet-Config',  'CLAUDE_CONFIG_DIR',    ABS],
  ['X-Fleet-Slot',    'CLAUDE_FLEET_SLOT',    WORD],
  ['X-Fleet-Profile', 'CLAUDE_FLEET_PROFILE', /^[A-Za-z0-9_-]{1,64}$/],
  ['X-Fleet-Scope',   'CLAUDE_FLEET_SCOPE',   WORD],
  ['X-Fleet-Root',    'CLAUDE_FLEET_ROOT',    ABS],
  ['X-Fleet-Agent',   'CLAUDE_FLEET_AGENT',   /^[a-z0-9_-]{1,32}$/],
  ['X-Fleet-Model',   'CLAUDE_FLEET_MODEL',   WORD],
  ['X-Fleet-Cwd',     'PWD',                  ABS],
  // Not identity but the owner's own setting, and one a profile's settings.json `env` may
  // carry: where fleet-spawn puts a worktree (docs/OPERATIONS.md). The stdio server had it
  // from the session; without it here a spawn would quietly land in the default place.
  ['X-Fleet-Worktree-Dir', 'CLAUDE_FLEET_WORKTREE_DIR', /^[^\x00-\x1f\x7f]{1,4096}$/],
];
const KEY_HEADER = 'X-Fleet-Key';
const IDENTITY_VARS = new Set([...IDENTITY.map(([, v]) => v), 'OLDPWD']);

// The `headers` block a profile's config carries: the key, and one ${VAR:-} per identity
// variable. `:-` and not a bare ${VAR}: an unset variable must arrive EMPTY, not as the literal
// text, and not as a connection Claude refuses for a missing variable.
export function headersFor(key) {
  const h = { [KEY_HEADER]: key };
  for (const [name, v] of IDENTITY) h[name] = `\${${v}:-}`;
  return h;
}

// ── where a profile's things live ───────────────────────────────────────────
// The profile is the config dir's name — ~/.claude is `work`, ~/.claude-<p> is <p> — the same
// convention lib/know.mjs profileOf and lib/projects.mjs cfgFor keep, and the one the codex
// bridge keys "a work profile's fleet" off. NOTHING HERE TREATS `work` SPECIALLY: whether install
// touches a profile is that profile's own `shared` setting, on unless set off on this machine.
export function profileOfCfg(cfg) {
  const b = path.basename(path.resolve(cfg));
  if (b === '.claude') return 'work';
  const m = /^\.claude-([A-Za-z0-9_-]+)$/.exec(b);
  if (m) return m[1];
  const env = process.env.CLAUDE_FLEET_PROFILE;
  return /^[A-Za-z0-9_-]{1,64}$/.test(env || '') ? env : (b.replace(/[^A-Za-z0-9_-]/g, '') || 'work');
}
const baseDir = () => process.env.CLAUDE_FLEET_MCP_DIR || path.join(HOME, '.config', 'ghostfleet', 'mcp');
export const profDir = (p) => path.join(baseDir(), p);
const settingsFile = (p) => path.join(profDir(p), 'settings.json');
const stateFile = (p) => path.join(profDir(p), 'state.json');
const keyFile = (p) => path.join(profDir(p), 'key');
const pidFile = (p) => path.join(profDir(p), 'pid');
const logFile = (p) => path.join(profDir(p), 'serve.log');
const cacheFile = (p, name) => path.join(profDir(p), 'cache', `${name}.json`);

const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } };
function writeJson(f, v, mode = 0o600) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const t = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(t, JSON.stringify(v, null, 2) + '\n', { mode });
  fs.renameSync(t, f);
}

// SETTINGS are the owner's (what they decided); STATE is this program's (what it recorded). Kept
// apart so a person editing the first can never clobber the stdio definitions held in the second.
//   shared        false = install leaves this profile's Claude config exactly as it is
//   lazy          names of stdio servers to start on first call; chrome-devtools by default
//   idle_minutes  how long a started one may sit without a call (10)
export const DEFAULTS = { shared: true, lazy: ['chrome-devtools'], idle_minutes: 10 };
export function settings(p) {
  const s = { ...DEFAULTS, ...readJson(settingsFile(p), {}) };
  if (!Array.isArray(s.lazy)) s.lazy = [];
  s.lazy = s.lazy.filter(n => typeof n === 'string' && NAME.test(n) && n !== 'ghostfleet');
  return s;
}
const NAME = /^[A-Za-z0-9._-]{1,64}$/;
const state = (p) => ({ servers: {}, ...readJson(stateFile(p), {}) });

function readKey(p) { try { return fs.readFileSync(keyFile(p), 'utf8').trim(); } catch { return ''; } }
function ensureKey(p) {
  const k = readKey(p);
  if (/^[0-9a-f]{64}$/.test(k)) return k;
  const n = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(profDir(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile(p), n + '\n', { mode: 0o600 });
  return n;
}

// A port per profile, chosen once and recorded: it is baked into the profile's config, so it
// must not move under a session. Skips ports other profiles recorded and ports in use now.
async function ensurePort(p) {
  const st = state(p);
  if (Number.isInteger(st.port) && st.port > 1024) return st.port;
  const taken = new Set();
  try { for (const d of fs.readdirSync(baseDir())) { const q = readJson(path.join(baseDir(), d, 'state.json'), {}); if (q.port) taken.add(q.port); } } catch {}
  for (let port = 47610; port < 47900; port++) {
    if (taken.has(port) || !(await portFree(port))) continue;
    writeJson(stateFile(p), { ...state(p), port });
    return port;
  }
  throw new Error('no free port between 47610 and 47900');
}
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const stampOf = (f) => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } };

// ── the daemon ──────────────────────────────────────────────────────────────
let LOG = (...a) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${a.join(' ')}\n`);

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const toolText = (id, text, isError = false) => rpcResult(id, { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });

function send(res, status, body, extra = {}) {
  if (res.headersSent) return;
  if (body === undefined) { res.writeHead(status, extra); return res.end(); }
  const b = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b), ...extra });
  res.end(b);
}

function readBody(req, limit = 4 << 20) {
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', (d) => { n += d.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(d); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

// The caller, from its headers: {env, cwd} to run its call with, or {refuse} saying why not.
// THE PROFILE IS CHECKED, NOT TRUSTED: the config dir the session claims must be the one this
// daemon serves, and a fleet socket a registered project of ANOTHER profile owns is refused —
// so a class session cannot act as a personal one even with a misrouted header, and a request
// that names nothing is a session outside any fleet, exactly as a stdio server outside tmux was.
export function identify(headers, served) {
  const env = {};
  for (const [name, v, re] of IDENTITY) {
    const raw = headers[name.toLowerCase()];
    const val = Array.isArray(raw) ? raw[0] : raw;
    if (val === undefined || val === '') continue;
    if (!re.test(String(val))) return { refuse: `the ${name} header does not look like a ${v} (${String(val).slice(0, 60)})` };
    env[v] = String(val);
  }
  const claimed = env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
  if (real(claimed) !== real(served.cfg))
    return { refuse: `this is profile '${served.profile}'s ghostfleet server (${served.cfg}), and the session's config dir is ${claimed}` };
  const tm = (env.TMUX || '').split(',')[0].split('/').pop();
  const sock = /^cf-/.test(tm) ? tm : env.CLAUDE_FLEET_SOCK;
  if (sock) {
    const owner = projectForSock(sock);
    if (owner && real(owner.cfg) !== real(served.cfg))
      return { refuse: `fleet ${sock} belongs to profile '${owner.profile}', not '${served.profile}'` };
  }
  if (env.CLAUDE_FLEET_DIR) {
    const d = real(env.CLAUDE_FLEET_DIR), mine = real(served.cfg);
    const m = /^(.*\/\.claude(?:-[A-Za-z0-9_-]+)?)(?:\/|$)/.exec(d);
    if (m && real(m[1]) !== mine) return { refuse: `the fleet dir ${env.CLAUDE_FLEET_DIR} is another profile's` };
  }
  // WHERE THE SESSION'S TMUX SOCKETS LIVE. Every bin/fleet-* reaches a fleet as `tmux -L
  // <socket>`, which resolves under $TMUX_TMPDIR — a variable the stdio server inherited from
  // its session and this daemon does not have. Without it a fleet started under any other
  // directory answered "(no sessions on cf-…)" for a fleet that was full. It is not a header of
  // its own: the session's TMUX already names the socket's path, `<dir>/tmux-<uid>/<socket>`.
  const sp = /^(\/.*)\/tmux-(\d+)\/[^/]+$/.exec((env.TMUX || '').split(',')[0]);
  if (sp && Number(sp[2]) === process.getuid()) env.TMUX_TMPDIR = sp[1];
  let cwd = env.PWD && (() => { try { return fs.statSync(env.PWD).isDirectory(); } catch { return false; } })() ? env.PWD : HOME;
  if (cwd === HOME) env.PWD = HOME;
  return { env, cwd };
}

// The child's environment: the daemon's own, minus every identity variable it may have
// inherited (a daemon started from a fleet pane carries that pane's TMUX, and a request that
// named no fleet would otherwise act as it), plus the caller's.
function childEnv(ident, extra = {}) {
  const env = { ...process.env };
  for (const v of IDENTITY_VARS) delete env[v];
  return { ...env, ...ident, ...extra };
}

// ── /mcp: the ghostfleet verbs ──────────────────────────────────────────────
// tools/list comes from fleet-dispatch.mjs, loaded in this process; the daemon exits when that
// file changes, so the list cannot be older than the code a call will run.
let TOOLS = null;
async function tools() { if (!TOOLS) TOOLS = (await import(DISPATCH)).TOOLS; return TOOLS; }

// One tools/call, run by the stdio server in a child that has the caller's environment. The
// request is one line; the answer is the first line back; THEN stdin closes and the child exits
// by itself — closing first could let it exit before a long answer had drained to the pipe.
function callInChild(ident, cwd, name, args, timeoutMs = 15 * 60e3) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(t); try { child.stdin.end(); } catch {} resolve(v); };
    const child = spawn(process.execPath, [STDIO], { cwd, env: childEnv(ident), stdio: ['pipe', 'pipe', 'pipe'] });
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} finish({ isError: true, text: `ghostfleet: ${name} took longer than ${Math.round(timeoutMs / 1000)}s and was stopped` }); }, timeoutMs);
    child.stdout.on('data', (d) => {
      out += d;
      const i = out.indexOf('\n');
      if (i < 0) return;
      let m; try { m = JSON.parse(out.slice(0, i)); } catch { return finish({ isError: true, text: `ghostfleet: unreadable answer from the tool process: ${out.slice(0, 200)}` }); }
      finish(m.result ? { raw: m.result } : { isError: true, text: m.error?.message || 'ghostfleet: the tool process answered with an error' });
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => finish({ isError: true, text: `ghostfleet: could not start the tool process: ${e.message}` }));
    child.on('exit', (code) => finish({ isError: true, text: `ghostfleet: the tool process exited (${code}) without answering${err ? `: ${err.trim()}` : ''}` }));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args || {} } }) + '\n');
  });
}

async function fleetRpc(m, req, served) {
  const { id, method, params } = m;
  if (method === 'initialize') {
    return { body: rpcResult(id, {
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'ghostfleet', version: VERSION },
    }), headers: { 'mcp-session-id': crypto.randomUUID() } };
  }
  if (method === 'tools/list') return { body: rpcResult(id, { tools: await tools() }) };
  if (method === 'ping') return { body: rpcResult(id, {}) };
  if (method === 'tools/call') {
    const who = identify(req.headers, served);
    if (who.refuse) { LOG(`refused ${params?.name}: ${who.refuse}`); return { body: toolText(id, `ghostfleet refused this call: ${who.refuse}`, true) }; }
    const t0 = Date.now();
    const r = await callInChild(who.env, who.cwd, String(params?.name || ''), params?.arguments || {});
    LOG(`${params?.name} for ${who.env.CLAUDE_FLEET_SLOT || '?'} on ${(who.env.TMUX || '').split(',')[0].split('/').pop() || who.env.CLAUDE_FLEET_SOCK || 'no fleet'}: ${Date.now() - t0} ms${r.raw ? '' : ' (error)'}`);
    return { body: r.raw ? rpcResult(id, r.raw) : toolText(id, r.text, true) };
  }
  return { body: rpcError(id, -32601, `method not found: ${method}`) };
}

// ── /mcp/<name>: a stdio server started on first call ───────────────────────
class Lazy {
  constructor(profile, name, def, idleMs) {
    Object.assign(this, { profile, name, def, idleMs });
    this.sessions = new Map();        // mcp-session-id -> { child, init, cwd, ident, ... }
    this.cachePath = cacheFile(profile, name);
    this.sig = crypto.createHash('sha256').update(JSON.stringify([def.command, def.args || [], def.env || {}])).digest('hex').slice(0, 16);
    this.probing = null;
  }
  cache() { const c = readJson(this.cachePath, null); return c && c.sig === this.sig ? c : null; }

  // THE TOOL LIST WITHOUT A SESSION'S SERVER: started once, asked, and stopped. Only when the
  // cache is missing or the command changed — never per session.
  probe() {
    if (this.probing) return this.probing;
    this.probing = (async () => {
      const proc = new Proc(this, { ident: {}, cwd: HOME });
      try {
        const init = await proc.start({ protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ghostfleet-probe', version: VERSION } });
        const c = await this.listAll(proc, init);
        writeJson(this.cachePath, c);
        LOG(`${this.name}: cached ${c.tools.length} tools`);
        return c;
      } finally { proc.stop('probed'); this.probing = null; }
    })();
    return this.probing;
  }
  async listAll(proc, init) {
    const page = async (method, key) => {
      const all = []; let cursor;
      for (let i = 0; i < 50; i++) {
        const r = await proc.request(method, cursor ? { cursor } : {});
        all.push(...(r?.[key] || []));
        cursor = r?.nextCursor; if (!cursor) break;
      }
      return all;
    };
    const caps = init.capabilities || {};
    return {
      sig: this.sig, at: new Date().toISOString(), initialize: init,
      tools: caps.tools ? await page('tools/list', 'tools') : [],
      prompts: caps.prompts ? await page('prompts/list', 'prompts').catch(() => []) : [],
      resources: caps.resources ? await page('resources/list', 'resources').catch(() => []) : [],
      resourceTemplates: caps.resources ? await page('resources/templates/list', 'resourceTemplates').catch(() => []) : [],
    };
  }
  async ensureCache() { return this.cache() || this.probe(); }

  session(req) {
    const sid = String(req.headers['mcp-session-id'] || '') || 'none';
    let s = this.sessions.get(sid);
    // AN UNKNOWN ID IS NOT AN ERROR. After a restart of this daemon every session's id is
    // unknown, and answering 404 would make each of them start over; instead it becomes a
    // session here, and its server starts on its next call like anybody's.
    if (!s) { s = { sid, proc: null, init: null, inflight: 0, last: Date.now() }; this.sessions.set(sid, s); }
    const who = identify(req.headers, this.served);
    if (!who.refuse) { s.ident = who.env; s.cwd = who.cwd; }
    return { s, refuse: who.refuse };
  }

  async rpc(m, req, res) {
    const { id, method, params } = m;
    if (method === 'initialize') {
      const c = await this.ensureCache();
      const sid = crypto.randomUUID();
      const s = { sid, proc: null, init: params || null, inflight: 0, last: Date.now() };
      this.sessions.set(sid, s);
      // Identity is checked on the CALL, as /mcp does, not here: a refused initialize shows only
      // as "failed to connect" with the tools gone, and the call's refusal says why.
      const who = identify(req.headers, this.served);
      if (!who.refuse) { s.ident = who.env; s.cwd = who.cwd; }
      const r ={ ...c.initialize, protocolVersion: params?.protocolVersion || c.initialize.protocolVersion };
      return { body: rpcResult(id, r), headers: { 'mcp-session-id': sid } };
    }
    if (method === 'ping') return { body: rpcResult(id, {}) };
    if (method === 'logging/setLevel') return { body: rpcResult(id, {}) };
    const listed = { 'tools/list': 'tools', 'prompts/list': 'prompts', 'resources/list': 'resources', 'resources/templates/list': 'resourceTemplates' };
    if (listed[method]) { const c = await this.ensureCache(); return { body: rpcResult(id, { [listed[method]]: c[listed[method]] || [] }) }; }
    // Anything else is the real server's to answer, so this is where it starts.
    const { s, refuse } = this.session(req);
    if (refuse) return { body: rpcError(id, -32001, `ghostfleet refused this call: ${refuse}`) };
    s.inflight++; s.last = Date.now();
    try {
      if (!s.proc) {
        s.proc = new Proc(this, s);
        const t0 = Date.now();
        const init = await s.proc.start(s.init || { protocolVersion: this.cache()?.initialize?.protocolVersion || '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '' } });
        LOG(`${this.name}: started pid ${s.proc.pid} for session ${s.sid.slice(0, 8)} in ${Date.now() - t0} ms`);
        // The list a real start reports is the freshest there is: a server that changed its
        // tools (an @latest package moving) refreshes the cache for the NEXT session.
        this.listAll(s.proc, init).then((c) => { const old = this.cache(); if (!old || JSON.stringify(old.tools) !== JSON.stringify(c.tools)) writeJson(this.cachePath, c); }).catch(() => {});
      }
      const proc = s.proc;
      // The RESPONSE closing before it was written is a client that hung up; the request's own
      // 'close' fires after every body is read, so it cannot tell the two apart.
      let aborted = false;
      res.on('close', () => { if (!res.writableEnded) aborted = true; });
      const r = await proc.request(method, params, { onAbort: () => aborted });
      return { body: rpcResult(id, r) };
    } catch (e) {
      return { body: method === 'tools/call' ? toolText(id, `${this.name}: ${e.message}`, true) : rpcError(id, -32603, `${this.name}: ${e.message}`) };
    } finally { s.inflight--; s.last = Date.now(); }
  }

  end(sid, why) {
    const s = this.sessions.get(sid);
    if (!s) return false;
    this.sessions.delete(sid);
    if (s.proc) s.proc.stop(why);
    return true;
  }
  sweep(now = Date.now()) {
    for (const s of this.sessions.values()) {
      if (s.proc && s.inflight === 0 && now - s.last >= this.idleMs) { s.proc.stop(`idle ${Math.round((now - s.last) / 1000)}s`); s.proc = null; }
      // A session with no server and no traffic for a day is forgotten; its next request makes
      // a new one. Keeps the map from growing with every session Claude never said goodbye for.
      if (!s.proc && now - s.last > 24 * 3600e3) this.sessions.delete(s.sid);
    }
  }
  stopAll(why) { for (const s of this.sessions.values()) if (s.proc) { s.proc.stop(why); s.proc = null; } }
  running() { return [...this.sessions.values()].filter(s => s.proc).map(s => ({ sid: s.sid.slice(0, 8), pid: s.proc.pid, idle_s: Math.round((Date.now() - s.last) / 1000) })); }
}

// Every process group this daemon started and has not seen gone, so a daemon that is
// stopping knows when it may exit without leaving one behind.
const GROUPS = new Set();
const groupAlive = (g) => { try { process.kill(-g, 0); return true; } catch { return false; } };

// One running stdio server. Its own process GROUP, so a stop reaches what it started (npx's
// wrapper, the server, a watchdog) and not only the first pid.
class Proc {
  constructor(lazy, s) {
    Object.assign(this, { lazy, s });
    this.pending = new Map(); this.nextId = 1; this.buf = ''; this.errTail = ''; this.dead = false;
  }
  start(initParams) {
    const d = this.lazy.def;
    const child = spawn(d.command, d.args || [], {
      cwd: this.s.cwd || HOME, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv(this.s.ident || {}, d.env || {}),
    });
    this.child = child; this.pid = child.pid;
    if (child.pid) GROUPS.add(child.pid);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d2) => this.onData(d2));
    child.stderr.on('data', (d2) => { this.errTail = (this.errTail + d2).slice(-1500); });
    child.on('error', (e) => this.onExit(`could not start: ${e.message}`));
    child.on('exit', (code, sig) => this.onExit(`exited (${sig || code})`));
    child.stdin.on('error', () => {});
    // Capabilities the proxy cannot carry back to Claude (elicitation, sampling) are not
    // offered: the server would ask, and nobody could answer. roots is answered here, below.
    const caps = { ...(initParams?.capabilities || {}) }; delete caps.elicitation; delete caps.sampling;
    return this.request('initialize', { ...initParams, capabilities: caps }, { timeoutMs: 120e3 }).then((r) => {
      this.write({ jsonrpc: '2.0', method: 'notifications/initialized' });
      return r;
    });
  }
  write(m) { try { this.child.stdin.write(JSON.stringify(m) + '\n'); } catch {} }
  request(method, params, { timeoutMs = 0, onAbort } = {}) {
    if (this.dead) return Promise.reject(new Error(`the server ${this.deadWhy || 'is not running'}`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = timeoutMs ? setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} took over ${timeoutMs / 1000}s`)); }, timeoutMs) : null;
      // A caller that hung up: tell the server, so a long call is not finished for nobody.
      const poll = onAbort ? setInterval(() => { if (onAbort()) { clearInterval(poll); this.write({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'the client went away' } }); } }, 1000) : null;
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); clearInterval(poll); resolve(v); }, reject: (e) => { clearTimeout(t); clearInterval(poll); reject(e); } });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }
  onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id !== undefined && m.method === undefined) {           // an answer to us
        const p = this.pending.get(m.id); if (!p) continue;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message || 'error')); else p.resolve(m.result);
      } else if (m.id !== undefined && m.method) {                  // the server asks us
        if (m.method === 'roots/list') {
          const cwd = this.s.cwd || HOME;
          this.write(rpcResult(m.id, { roots: [{ uri: `file://${cwd}`, name: path.basename(cwd) }] }));
        } else if (m.method === 'ping') this.write(rpcResult(m.id, {}));
        else this.write(rpcError(m.id, -32601, `${m.method} is not available through ghostfleet's proxy`));
      }                                                              // notifications: dropped
    }
  }
  onExit(why) {
    if (this.dead) return;
    this.dead = true; this.deadWhy = why;
    const tail = this.errTail.trim().split('\n').slice(-3).join(' | ');
    for (const p of this.pending.values()) p.reject(new Error(`the server ${why}${tail ? `: ${tail}` : ''}`));
    this.pending.clear();
    if (this.s && this.s.proc === this) this.s.proc = null;
  }
  // stdin first — an MCP server exits on EOF and closes its browser itself; then TERM to the
  // group, then KILL. Each step only if the one before did not do it.
  stop(why) {
    if (!this.child) return;
    LOG(`${this.lazy.name}: stopping pid ${this.pid} (${why})`);
    const pid = this.pid, child = this.child;
    try { child.stdin.end(); } catch {}
    const alive = () => groupAlive(pid);
    setTimeout(() => { if (alive()) try { process.kill(-pid, 'SIGTERM'); } catch {} }, 2000).unref();
    setTimeout(() => { if (alive()) try { process.kill(-pid, 'SIGKILL'); } catch {} else GROUPS.delete(pid); }, 6000).unref();
    if (this.s && this.s.proc === this) this.s.proc = null;
  }
}

async function serve(profile, opts = {}) {
  const cfg = path.resolve(opts.cfg || cfgFor(profile));
  const served = { profile, cfg };
  const key = readKey(profile);
  if (!/^[0-9a-f]{64}$/.test(key)) { LOG(`no key for profile '${profile}' — run: fleet-mcp wire --profile ${profile}`); process.exit(2); }
  const port = opts.port || state(profile).port;
  if (!port) { LOG(`no port for profile '${profile}' — run: fleet-mcp wire --profile ${profile}`); process.exit(2); }
  const set = settings(profile);
  const idleMs = Number(process.env.CLAUDE_FLEET_MCP_IDLE_MS) || Math.max(1, Number(set.idle_minutes) || 10) * 60e3;
  const lazies = new Map();
  for (const [name, def] of Object.entries(state(profile).servers || {})) {
    if (!NAME.test(name) || !def || typeof def.command !== 'string') continue;
    const l = new Lazy(profile, name, def, idleMs); l.served = served; lazies.set(name, l);
  }
  const keyBuf = Buffer.from(key);
  const keyOk = (got) => { const b = Buffer.from(String(got || '')); return b.length === keyBuf.length && crypto.timingSafeEqual(b, keyBuf); };

  const server = http.createServer(async (req, res) => {
    try {
      const host = String(req.headers.host || '');
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return send(res, 403, rpcError(null, -32001, 'refused: not addressed to 127.0.0.1'));
      // A browser always sends Origin on a cross-origin request; Claude Code sends none.
      if (req.headers.origin) return send(res, 403, rpcError(null, -32001, 'refused: a web page may not call this server'));
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      // 403, not 401: a 401 sends Claude Code looking for an OAuth server that is not there,
      // and the session then shows "needs authentication" instead of this sentence.
      if (!keyOk(req.headers[KEY_HEADER.toLowerCase()]))
        return send(res, 403, rpcError(null, -32001, `refused: this request does not carry profile '${profile}'s ghostfleet key (re-run ./install.sh, then open a new session)`));
      // What is running right now, for `fleet-mcp status` and the suite: per lazy server, the
      // sessions that have one started, its pid and how long it has been quiet.
      if (url.pathname === '/status')
        return send(res, 200, { profile, pid: process.pid, lazy: Object.fromEntries([...lazies].map(([n, l]) => [n, l.running()])) });
      let lazy = null;
      if (url.pathname !== '/mcp') {
        const m = /^\/mcp\/([A-Za-z0-9._-]{1,64})$/.exec(url.pathname);
        lazy = m && lazies.get(m[1]);
        if (!lazy) return send(res, 404, rpcError(null, -32601, `no server here: ${url.pathname}`));
      }
      if (req.method === 'GET') return send(res, 405, undefined, { allow: 'POST, DELETE' });   // no server-initiated stream
      if (req.method === 'DELETE') {
        if (lazy && lazy.end(String(req.headers['mcp-session-id'] || ''), 'the session ended')) LOG(`${lazy.name}: session ended`);
        return send(res, 200, undefined);
      }
      if (req.method !== 'POST') return send(res, 405, undefined, { allow: 'POST, DELETE' });
      let msg;
      try { msg = JSON.parse(await readBody(req)); } catch { return send(res, 400, rpcError(null, -32700, 'parse error')); }
      const one = async (m) => {
        if (!m || typeof m !== 'object' || m.id === undefined || m.method === undefined) return null;   // notifications, responses
        // The 2026 revision opens with server/discover; "not found" is the answer that sends a
        // client back to initialize, which is all this server speaks.
        if (m.method === 'server/discover') return { body: rpcError(m.id, -32601, 'method not found: server/discover') };
        return lazy ? lazy.rpc(m, req, res) : fleetRpc(m, req, served);
      };
      if (Array.isArray(msg)) {
        const out = (await Promise.all(msg.map(one))).filter(Boolean).map(r => r.body);
        return out.length ? send(res, 200, out) : send(res, 202, undefined);
      }
      const r = await one(msg);
      if (!r) return send(res, 202, undefined);
      return send(res, 200, r.body, r.headers || {});
    } catch (e) {
      LOG(`error: ${e.stack || e.message}`);
      return send(res, 500, rpcError(null, -32603, `ghostfleet: ${e.message}`));
    }
  });
  server.keepAliveTimeout = 65e3;
  server.requestTimeout = 0;            // a tool call may legitimately run for minutes
  server.headersTimeout = 30e3;
  await new Promise((resolve) => {
    server.once('error', (e) => { LOG(`cannot listen on 127.0.0.1:${port}: ${e.message}`); process.exit(3); });
    server.listen(port, '127.0.0.1', resolve);
  });
  fs.mkdirSync(profDir(profile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(pidFile(profile), `${process.pid}\n`);
  LOG(`listening on 127.0.0.1:${port} for profile '${profile}' (${cfg}), pid ${process.pid}; lazy: ${[...lazies.keys()].join(', ') || 'none'}; idle ${Math.round(idleMs / 1000)}s`);

  // A missing or outdated tool list is filled now, in the background, so the first session to
  // connect is not the one that waits for it.
  for (const l of lazies.values()) if (!l.cache()) l.probe().catch((e) => LOG(`${l.name}: could not read its tool list: ${e.message}`));
  const sweeper = setInterval(() => { for (const l of lazies.values()) l.sweep(); }, Math.min(30e3, Math.max(250, idleMs / 4)));
  sweeper.unref();

  // THE STALENESS CASE: what this process runs is what was on disk when it started. When that
  // changes (a cf-sync), it finishes what is in flight and exits; the supervisor starts the new
  // code. The verbs themselves never go stale — each call runs fleet-mcp.mjs fresh.
  const watched = [SELF, DISPATCH, path.join(MCPDIR, '..', 'lib', 'projects.mjs')];
  const stamp = () => watched.map(stampOf).join('|');
  const born = stamp();
  const watcher = setInterval(() => { if (stamp() !== born) stop('its code changed on disk'); }, Number(process.env.CLAUDE_FLEET_MCP_WATCH_MS) || 3000);
  watcher.unref();

  let stopping = false;
  function stop(why) {
    if (stopping) return; stopping = true;
    LOG(`stopping: ${why}`);
    for (const l of lazies.values()) l.stopAll('the daemon is stopping');
    server.close(() => {});
    try { if (Number(fs.readFileSync(pidFile(profile), 'utf8').trim()) === process.pid) fs.rmSync(pidFile(profile), { force: true }); } catch {}
    // Out as soon as every server it started is gone, and at the latest once the stop sequence
    // has reached KILL; a connection still open is cut.
    const t0 = Date.now();
    const done = setInterval(() => {
      for (const g of GROUPS) if (!groupAlive(g)) GROUPS.delete(g);
      if (!GROUPS.size || Date.now() - t0 > 6500) { clearInterval(done); process.exit(0); }
    }, 100);
  }
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

// ── wiring a profile's Claude config ────────────────────────────────────────
// Claude reads user-scope MCP servers from <config>/.claude.json — not from settings.json. The
// `claude` CLI writes that file when it is on PATH (it is the writer a running session also
// uses); otherwise the file is rewritten in place, atomically, keeping its mode.
const claudeJson = (cfg) => path.join(cfg, '.claude.json');
function hasClaude() { return spawnSync('/bin/sh', ['-c', 'command -v claude'], { stdio: 'ignore' }).status === 0; }
function setServers(cfg, changes) {
  if (!Object.keys(changes).length) return;
  if (hasClaude() && !process.env.CLAUDE_FLEET_MCP_NO_CLI) {
    for (const [name, def] of Object.entries(changes)) {
      const env = { ...process.env, CLAUDE_CONFIG_DIR: cfg };
      spawnSync('claude', ['mcp', 'remove', '-s', 'user', name], { env, stdio: 'ignore', timeout: 60e3 });
      if (def) {
        const r = spawnSync('claude', ['mcp', 'add-json', '-s', 'user', name, JSON.stringify(def)], { env, encoding: 'utf8', timeout: 60e3 });
        if (r.status !== 0) throw new Error(`claude mcp add-json ${name} failed: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
      }
    }
    return;
  }
  const f = claudeJson(cfg);
  const j = readJson(f, {});
  j.mcpServers = j.mcpServers || {};
  for (const [name, def] of Object.entries(changes)) { if (def) j.mcpServers[name] = def; else delete j.mcpServers[name]; }
  let mode = 0o600; try { mode = fs.statSync(f).mode & 0o777; } catch {}
  writeJson(f, j, mode);
}
const isOurs = (def, port, sub = '') => def && def.type === 'http' && def.url === `http://127.0.0.1:${port}/mcp${sub}`;
// Telemetry off for the browser tool, by its own documented switches (README, "Usage statistics"
// and "Update checks"): with them the server does not start its watchdog process at all.
function quiet(name, def) {
  const isDevtools = name === 'chrome-devtools' || (def.args || []).some(a => /chrome-devtools-mcp/.test(String(a)));
  if (!isDevtools) return def;
  return { ...def, env: { ...(def.env || {}), CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1', CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1' } };
}

export async function wire(cfg, { start = true, say = console.log } = {}) {
  const profile = profileOfCfg(cfg);
  const set = settings(profile);
  if (!set.shared) { say(`· profile '${profile}': shared MCP is off here — its MCP config is left exactly as it is`); return { profile, skipped: true }; }
  const before = JSON.stringify([readKey(profile), state(profile)]);
  const key = ensureKey(profile);
  const port = await ensurePort(profile);
  const st = state(profile);
  const servers = readJson(claudeJson(cfg), {}).mcpServers || {};
  const headers = headersFor(key);
  const changes = {};
  changes.ghostfleet = { type: 'http', url: `http://127.0.0.1:${port}/mcp`, headers };
  for (const name of set.lazy) {
    const cur = servers[name];
    if (cur && cur.command && (cur.type === undefined || cur.type === 'stdio')) {
      st.servers[name] = quiet(name, { command: cur.command, args: cur.args || [], env: cur.env || {} });
    }
    // Replaced only where it is the stdio server just recorded, or already one of ours: an http
    // server the owner configured under the same name is theirs, and is left alone.
    const mine = cur && cur.type === 'http' && /^http:\/\/127\.0\.0\.1:\d+\/mcp\//.test(String(cur.url || ''));
    if (st.servers[name] && cur && (cur.command || mine)) changes[name] = { type: 'http', url: `http://127.0.0.1:${port}/mcp/${name}`, headers };
  }
  // Taken off the list: its stdio definition goes back where it came from.
  for (const name of Object.keys(st.servers)) {
    if (set.lazy.includes(name)) continue;
    if (isOurs(servers[name], port, `/${name}`)) changes[name] = { type: 'stdio', ...st.servers[name] };
    delete st.servers[name];
  }
  // Unchanged entries are not rewritten: a re-install that changes nothing writes nothing.
  for (const [n, d] of Object.entries(changes)) if (JSON.stringify(servers[n]) === JSON.stringify(d)) delete changes[n];
  writeJson(stateFile(profile), st);
  setServers(cfg, changes);
  const lazyNow = Object.keys(st.servers).filter(n => servers[n] || changes[n]);
  say(`✓ profile '${profile}': ghostfleet MCP shared on 127.0.0.1:${port}${lazyNow.length ? `; started on first call: ${lazyNow.join(', ')}` : ''}`);
  // A restart stops every browser the daemon started for every session, so only when what it
  // serves has changed (a new key, port or lazy server); otherwise only make sure it is up.
  const changed = JSON.stringify([readKey(profile), state(profile)]) !== before;
  if (start) say(await service(profile, changed ? 'restart' : 'ensure'));
  return { profile, port, lazy: lazyNow };
}

export function unwire(cfg, say = console.log) {
  const profile = profileOfCfg(cfg);
  const st = state(profile);
  const servers = readJson(claudeJson(cfg), {}).mcpServers || {};
  const changes = {};
  if (servers.ghostfleet && servers.ghostfleet.type === 'http') changes.ghostfleet = { type: 'stdio', command: 'node', args: [STDIO], env: {} };
  for (const [name, def] of Object.entries(st.servers)) if (servers[name] && servers[name].type === 'http') changes[name] = { type: 'stdio', ...def };
  setServers(cfg, changes);
  say(`✓ profile '${profile}': stdio servers restored (${Object.keys(changes).join(', ') || 'nothing to restore'})`);
}

// ── the service ─────────────────────────────────────────────────────────────
// fleet-telegram's three modes, same rules: launchd, systemd --user, else a pidfile.
// NEVER UNDER A HOME THAT IS NOT YOURS: launchd and systemd units are the real user's, so a
// scratch install (the suite's fake $HOME) that registered one would leave a daemon running
// against a directory that is about to be deleted. There it does nothing and says so.
function serviceMode() {
  const forced = process.env.CLAUDE_FLEET_MCP_SERVICE;
  if (forced) return forced;
  let mine = ''; try { mine = os.userInfo().homedir; } catch {}
  if (real(mine) !== real(HOME)) return 'none';
  const has = (b) => spawnSync('/bin/sh', ['-c', `command -v ${b}`], { stdio: 'ignore' }).status === 0;
  if (process.platform === 'darwin' && has('launchctl')) return 'launchd';
  if (process.platform === 'linux' && has('systemctl')
      && spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore', timeout: 5000 }).status === 0) return 'systemd';
  return 'pidfile';
}
const user = (() => { try { return os.userInfo().username.replace(/[^A-Za-z0-9._-]/g, '') || 'user'; } catch { return 'user'; } })();
const label = (p) => `com.${user}.ghostfleet.mcp.${p}`;
const unitName = (p) => `ghostfleet-mcp-${p}.service`;
const plistPath = (p) => path.join(process.env.GHOSTFLEET_LAUNCH_AGENTS || path.join(HOME, 'Library', 'LaunchAgents'), `${label(p)}.plist`);
const unitPath = (p) => path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'systemd', 'user', unitName(p));
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Only what the daemon needs: never the key (a unit file is a plain file), never a session's
// identity (the daemon must have none of its own).
const unitEnv = () => Object.fromEntries(Object.entries({
  HOME, PATH: durablePath(), LANG: process.env.LANG || 'en_US.UTF-8',
  CLAUDE_FLEET_MCP_DIR: process.env.CLAUDE_FLEET_MCP_DIR,
}).filter(([, v]) => v));
function plist(p) {
  const env = Object.entries(unitEnv()).map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label(p))}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(process.execPath)}</string><string>${xml(SELF)}</string><string>serve</string><string>--profile</string><string>${xml(p)}</string></array>
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
  <key>WorkingDirectory</key><string>${xml(HOME)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>2</integer>
  <key>StandardOutPath</key><string>${xml(logFile(p))}</string>
  <key>StandardErrorPath</key><string>${xml(logFile(p))}</string>
</dict>
</plist>
`;
}
function systemdUnit(p) {
  const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return `[Unit]
Description=ghostfleet shared MCP server (profile ${p})

[Service]
ExecStart=${q(process.execPath)} ${q(SELF)} serve --profile ${p}
WorkingDirectory=${HOME}
${Object.entries(unitEnv()).map(([k, v]) => `Environment=${q(`${k}=${v}`)}`).join('\n')}
StandardOutput=append:${logFile(p)}
StandardError=append:${logFile(p)}
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`;
}
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function daemonPid(p) {
  const pid = Number(String((() => { try { return fs.readFileSync(pidFile(p), 'utf8'); } catch { return ''; } })()).trim());
  if (!(pid > 1) || !pidAlive(pid)) return 0;
  const cmd = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout || '';
  return cmd.includes('fleet-mcp-shared.mjs') && cmd.includes(` ${p}`) ? pid : 0;
}
async function health(p) {
  const port = state(p).port;
  if (!port) return false;
  return new Promise((resolve) => {
    const r = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1500 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    r.on('error', () => resolve(false)); r.on('timeout', () => { r.destroy(); resolve(false); });
  });
}

// How long a start may take before it is given up on: the wait for the old job plus the tries.
const startLimit = () => Number(process.env.CLAUDE_FLEET_MCP_START_MS) || 15000;
async function answers(p, ms) {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    if (await health(p)) return true;
    if (Date.now() >= end) return false;
  }
}
// One line, and it is the one install.sh shows without --verbose (its `! ` says so).
const notUp = (p, why) => `! the shared MCP server for '${p}' did not come up${why ? ` (${why})` : ''} — start it with: fleet-mcp ensure --profile ${p}`;

export async function service(p, verb, { limit = startLimit() } = {}) {
  const mode = serviceMode();
  if (verb === 'stop') {
    let did = [];
    if (fs.existsSync(plistPath(p))) { spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${label(p)}`], { stdio: 'ignore' }); fs.rmSync(plistPath(p), { force: true }); did.push('launchd'); }
    if (fs.existsSync(unitPath(p))) { spawnSync('systemctl', ['--user', 'disable', '--now', unitName(p)], { stdio: 'ignore' }); fs.rmSync(unitPath(p), { force: true }); spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' }); did.push('systemd'); }
    const pid = daemonPid(p);
    if (pid) { process.kill(pid, 'SIGTERM'); for (let i = 0; i < 80 && pidAlive(pid); i++) await sleep(100); did.push(`pid ${pid}`); }
    return did.length ? `stopped the shared MCP server for '${p}' (${did.join(', ')})` : `the shared MCP server for '${p}' was not running`;
  }
  if (mode === 'none') return `· not started: ${process.env.CLAUDE_FLEET_MCP_SERVICE ? 'CLAUDE_FLEET_MCP_SERVICE=none' : `$HOME (${HOME}) is not your home directory`} — run it with: fleet-mcp serve --profile ${p}`;
  fs.mkdirSync(profDir(p), { recursive: true, mode: 0o700 });
  // "Started" is said only when the server answers: a supervisor accepting a job says nothing
  // about whether it listens.
  const end = Date.now() + limit;
  const up = () => answers(p, Math.max(end - Date.now(), limit / 3));
  if (mode === 'launchd') {
    fs.mkdirSync(path.dirname(plistPath(p)), { recursive: true });
    const want = plist(p);
    const have = (() => { try { return fs.readFileSync(plistPath(p), 'utf8'); } catch { return ''; } })();
    const job = `gui/${process.getuid()}/${label(p)}`;
    const loaded = spawnSync('launchctl', ['print', job], { stdio: 'ignore' }).status === 0;
    const kick = async () => { spawnSync('launchctl', ['kickstart', '-k', job], { stdio: 'ignore' }); await sleep(300); };
    if (verb === 'ensure' && loaded && have === want) {
      // Loaded is not the same as answering: a wedged or crash-looping job stays loaded. Kick
      // one that does not answer rather than report it running.
      if (await health(p)) return `running (launchd ${label(p)})`;
      await kick();
      return await up() ? `✓ shared MCP server for '${p}' restarted (launchd ${label(p)}): it was loaded but not answering` : notUp(p);
    }
    fs.writeFileSync(plistPath(p), want, { mode: 0o644 });
    let why = '';
    if (loaded && have === want && verb === 'restart') await kick();
    else why = await launchdLoad({ label: label(p), plist: plistPath(p), limit, answers: () => health(p) });
    if (why || !(await up())) return notUp(p, why);
    return `✓ shared MCP server for '${p}' ${verb === 'ensure' ? 'started' : 'running'} (launchd ${label(p)})`;
  }
  if (mode === 'systemd') {
    fs.mkdirSync(path.dirname(unitPath(p)), { recursive: true });
    fs.writeFileSync(unitPath(p), systemdUnit(p), { mode: 0o644 });
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    const r = spawnSync('systemctl', ['--user', 'enable', '--now', unitName(p)], { encoding: 'utf8' });
    if (r.status !== 0) return notUp(p, `systemctl enable: ${String(r.stderr || '').trim().split('\n')[0] || `exit ${r.status}`}`);
    if (verb === 'restart' || !(await health(p))) spawnSync('systemctl', ['--user', 'restart', unitName(p)], { stdio: 'ignore' });
    return await up() ? `✓ shared MCP server for '${p}' running (systemd ${unitName(p)})` : notUp(p);
  }
  // pidfile: nothing restarts it but this. `ensure` is called where ghostfleet enters a project.
  const was = daemonPid(p);
  if (was && verb === 'ensure') return `running (pid ${was})`;
  if (was) { process.kill(was, 'SIGTERM'); for (let i = 0; i < 80 && pidAlive(was); i++) await sleep(100); }
  const out = fs.openSync(logFile(p), 'a', 0o600);
  const env = { ...process.env }; for (const v of IDENTITY_VARS) delete env[v];
  const child = spawn(process.execPath, [SELF, 'serve', '--profile', p], { detached: true, stdio: ['ignore', out, out], env, cwd: HOME });
  child.unref();
  for (let i = 0; i < 50 && daemonPid(p) !== child.pid; i++) await sleep(100);
  return daemonPid(p) === child.pid && await answers(p, 5000) ? `✓ shared MCP server for '${p}' running (pid ${child.pid})` : notUp(p, `log: ${logFile(p)}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function status(p) {
  const s = settings(p), st = state(p);
  const lines = [`profile:   ${p}  (${cfgFor(p)})`,
    `shared:    ${s.shared ? 'on' : 'off — install leaves this profile\'s MCP config as it is'}`];
  if (!s.shared) return lines.join('\n');
  lines.push(`port:      ${st.port || '(not wired yet — fleet-mcp wire)'}`);
  const up = await health(p);
  const pid = daemonPid(p);
  const unit = fs.existsSync(plistPath(p)) ? 'launchd' : fs.existsSync(unitPath(p)) ? 'systemd' : 'pidfile';
  lines.push(`daemon:    ${up ? `up${pid ? ` (pid ${pid}, ${unit})` : ` (${unit})`}` : `DOWN (${unit}) — log: ${logFile(p)}`}`);
  lines.push(`lazy:      ${s.lazy.join(', ') || '(none)'}  — stopped after ${s.idle_minutes} min without a call`);
  for (const n of Object.keys(st.servers)) {
    const c = readJson(cacheFile(p, n), null);
    lines.push(`  ${n}: ${c ? `${(c.tools || []).length} tools cached ${c.at}` : 'no tool list cached yet'}`);
  }
  return lines.join('\n');
}

// ── a call that found the daemon down ─────────────────────────────────────────
// Claude Code keeps an http server's tools for the whole session and opens a new connection
// per call, so a daemon that is back answers the very next call. What it shows while the
// daemon is down is only "ECONNREFUSED: Unable to connect. Is the computer able to access the
// url?" — which names neither the server nor the fix. The mod runs this on PostToolUseFailure:
// for a call that could not connect to THIS profile's daemon, it brings the daemon back and
// tells the session to repeat the call, or, when it will not come up, says what is down and
// where its log is. Anything else (another server, an error the tool itself returned, a profile
// that is not shared) prints nothing, so the hook changes nothing where the daemon is not used.
const UNREACHABLE = /ECONNREFUSED|Unable to connect|fetch failed|ECONNRESET|socket hang up|ETIMEDOUT|EHOSTUNREACH/i;
//   SessionStart is the other half. A session that starts while the daemon is down never lists
// its tools — measured: the daemon came back and the same session still had no fleet_* tools
// — and Claude Code connects its servers only after SessionStart hooks finish (a hook that
// waited 2 s before starting the daemon still got every tool). So at start, a daemon that does
// not answer is started and waited for, which is the window a cf-sync opens: the daemon exits
// on its new code and launchd starts it again a few hundred ms later. Silent when it answers.
// A hook is killed at 15 s (mods/ghostfleet/hooks/hooks.json) and then says nothing, so the
// start it asks for gets less than that.
const HOOK_LIMIT = 7000;
export async function downHook(input, cfg = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude')) {
  if (input?.hook_event_name === 'SessionStart') return startHook(cfg);
  if (!UNREACHABLE.test(String(input?.error || ''))) return null;
  const server = String(input?.mcp_server?.name || String(input?.tool_name || '').split('__')[1] || '');
  const p = profileOfCfg(cfg);
  const st = state(p);
  if (!settings(p).shared || !st.port || !readKey(p)) return null;
  if (server !== 'ghostfleet' && !st.servers[server]) return null;
  let up = await health(p), how = '';
  if (!up) {
    how = await service(p, 'ensure', { limit: HOOK_LIMIT });
    // A service that refused or is not there will not answer in six seconds either.
    for (let i = 0; i < 40 && !/^[!·]/.test(how) && !(up = await health(p)); i++) await sleep(150);
  }
  const where = `ghostfleet's shared MCP server for profile '${p}' (127.0.0.1:${st.port})`;
  const msg = up
    ? `${where} was not answering when this call was made; it is up now${how ? ' (started again)' : ''}. Make the same call again.`
    : `${where} is down and did not come back (${how.replace(/^[!✓·] /, '') || 'no service to start it'}). Its log: ${logFile(p)}. `
      + (server === 'ghostfleet' ? 'Until it is back the same commands work from Bash: fleet-list, fleet-send, fleet-read, fleet-inbox, fleet-spawn and the rest. ' : '')
      + `Tell the owner: \`fleet-mcp status --profile ${p}\` says what is wrong.`;
  return { hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: msg } };
}
async function startHook(cfg) {
  const p = profileOfCfg(cfg);
  const st = state(p);
  if (!settings(p).shared || !st.port || !readKey(p)) return null;
  if (await health(p)) return null;
  const how = await service(p, 'ensure', { limit: HOOK_LIMIT });
  let up = false;
  for (let i = 0; i < 40 && !/^[!·]/.test(how) && !(up = await health(p)); i++) await sleep(150);
  if (up) return null;
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext:
    `ghostfleet's shared MCP server for profile '${p}' (127.0.0.1:${st.port}) is down and did not come back `
    + `(${how.replace(/^[!✓·] /, '') || 'no service to start it'}), so this session started without the fleet_* tools`
    + `${Object.keys(st.servers).length ? ` and without ${Object.keys(st.servers).join(', ')}` : ''}. Its log: ${logFile(p)}. `
    + 'The same fleet commands work from Bash: fleet-list, fleet-send, fleet-read, fleet-inbox, fleet-spawn and the rest. '
    + `Tell the owner: \`fleet-mcp status --profile ${p}\` says what is wrong, and once it is up, /mcp reconnects the server in this session.` } };
}

// ── command line ────────────────────────────────────────────────────────────
function argOf(args, flag) { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; }
function profileArg(args) {
  const p = argOf(args, '--profile');
  if (p !== undefined) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(p)) die(`not a profile name: ${p}`); return p === 'default' ? 'work' : p; }
  const c = argOf(args, '--config');
  if (c) return profileOfCfg(c);
  return profileOfCfg(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude'));
}
function die(m) { console.error(`fleet-mcp: ${m}`); process.exit(1); }
const USAGE = `usage: fleet-mcp serve|start|stop|restart|status|ensure|wire|unwire [--profile P]
       fleet-mcp shared on|off [--profile P]
       fleet-mcp lazy [list | add <name> | remove <name>] [--profile P]`;

async function main(argv) {
  const [cmd, ...args] = argv;
  const p = profileArg(args);
  const cfg = argOf(args, '--config') || cfgFor(p);
  switch (cmd) {
    case 'serve': {
      const port = Number(argOf(args, '--port')) || undefined;
      return serve(p, { port, cfg: argOf(args, '--config') });
    }
    case 'start': case 'restart': case 'ensure': {
      if (!settings(p).shared) return console.log(`profile '${p}': shared MCP is off here — nothing to start`);
      if (!state(p).port || !readKey(p)) return console.log(`profile '${p}' is not wired yet — fleet-mcp wire --profile ${p}`);
      return console.log(await service(p, cmd === 'start' ? 'restart' : cmd));
    }
    case 'stop': return console.log(await service(p, 'stop'));
    case 'status': return console.log(await status(p));
    case 'down-hook': {
      let input = {}; try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch {}
      const out = await downHook(input);
      if (out) process.stdout.write(JSON.stringify(out));
      return;
    }
    case 'wire': return wire(cfg, { start: !args.includes('--no-start') });
    case 'unwire': return unwire(cfg);
    case 'shared': {
      const v = args.find(a => a === 'on' || a === 'off');
      // Bare, one word: install.sh asks this before it touches a profile at all.
      if (!v) return console.log(settings(p).shared ? 'on' : 'off');
      const cur = readJson(settingsFile(p), {});
      writeJson(settingsFile(p), { ...cur, shared: v === 'on' }, 0o644);
      console.log(`profile '${p}': shared ${v}${v === 'off' ? ` — ./install.sh leaves ${cfg}/.claude.json as it is from now on${readJson(claudeJson(cfg), {}).mcpServers?.ghostfleet?.type === 'http' ? `; it is wired already, and \`fleet-mcp unwire --profile ${p}\` puts the stdio servers back` : ''}` : ' — ./install.sh (or fleet-mcp wire) wires it'}`);
      return;
    }
    case 'lazy': {
      const sub = args[0] && !args[0].startsWith('--') ? args[0] : 'list';
      const s = settings(p);
      if (sub === 'list') return console.log(s.lazy.join('\n') || '(none)');
      const name = args[1];
      if (!name || !NAME.test(name) || name === 'ghostfleet') die(`lazy ${sub} needs a server name`);
      const cur = readJson(settingsFile(p), {});
      const list = new Set(s.lazy);
      if (sub === 'add') list.add(name); else if (sub === 'remove') list.delete(name); else die(USAGE);
      writeJson(settingsFile(p), { ...cur, lazy: [...list] }, 0o644);
      console.log(`profile '${p}': lazy = ${[...list].join(', ') || '(none)'}`);
      if (s.shared) await wire(cfg);
      return;
    }
    default: die(USAGE);
  }
}

if (isMain(import.meta.url)) main(process.argv.slice(2)).catch((e) => die(e.message));
