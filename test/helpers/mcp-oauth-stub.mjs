#!/usr/bin/env node
// A throwaway MCP server over HTTP with an OAuth login of its own, which can be expired on
// demand. It exists to run Connect's re-auth (docs/CONNECT.md §11) against a login that no
// other session shares; the runbook is mcp-oauth-stub.md beside this file.
//
//   mcp-oauth-stub.mjs serve  --port N --state DIR [--authorize-url https://…/authorize]
//   mcp-oauth-stub.mjs expire --port N
//
// It binds 127.0.0.1 and nothing else. --authorize-url is only what the metadata ADVERTISES as
// the authorize endpoint: an app opens that page on a phone, and the re-auth capture takes an
// https URL only, so something with a certificate has to forward it here. The admin route
// refuses a forwarded request, so a front that forwards too much still cannot expire anything.
//
// State is DIR/state.json (clients, and tokens as digests) and DIR/log. The log has logins,
// expiries and tool calls, never a token, a code or a verifier.
//
// Node builtins only.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';

const [verb = '', ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i += 2) opt[String(rest[i]).replace(/^--/, '')] = rest[i + 1];
const port = Number(opt.port);
const usage = () => {
  console.error('usage: mcp-oauth-stub.mjs serve --port N --state DIR [--authorize-url https://…/authorize]\n'
    + '       mcp-oauth-stub.mjs expire --port N');
  process.exit(2);
};
if (!Number.isInteger(port) || port < 0 || (verb !== 'serve' && verb !== 'expire')) usage();

if (verb === 'expire') {
  const r = await fetch(`http://127.0.0.1:${port}/admin/expire`, { method: 'POST' });
  console.log(await r.text());
  process.exit(r.ok ? 0 : 1);
}

if (!opt.state) usage();
const dir = path.resolve(opt.state);
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const stateFile = path.join(dir, 'state.json');
let state = { clients: {}, access: {}, refresh: {} };
try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state) + '\n', { mode: 0o600 });
const log = (line) => fs.appendFileSync(path.join(dir, 'log'), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const mint = (p) => `${p}_${crypto.randomBytes(24).toString('hex')}`;
const codes = new Map(); // one-time, in memory: a restart voids a sign-in half done
let base = '';

const send = (res, status, body, headers = {}) => {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(text);
};
const read = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (d) => { raw += d; if (raw.length > 65536) req.destroy(); });
  req.on('end', () => resolve(raw));
});
const loopbackRedirect = (s) => {
  try { const u = new URL(s); return u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname); }
  catch { return false; }
};
const issue = (client) => {
  const access = mint('at'), refresh = mint('rt');
  state.access[digest(access)] = client;
  state.refresh[digest(refresh)] = client;
  save();
  return { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh, scope: 'whoami' };
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, base);
  const p = url.pathname;
  if (process.env.MCP_STUB_TRACE) log(`request ${req.method} ${p}`);

  if (p === '/admin/expire') {
    if (req.method !== 'POST' || req.headers['x-forwarded-for'] || req.headers.host !== `127.0.0.1:${server.address().port}`)
      return send(res, 403, { error: 'localhost only' });
    // Both halves: with the refresh token left, the client renews in silence and nobody is asked.
    const n = Object.keys(state.access).length;
    state.access = {}; state.refresh = {}; codes.clear(); save();
    log(`expire: ${n} access token(s) and their refresh tokens revoked`);
    return send(res, 200, { expired: n });
  }

  if (p.startsWith('/.well-known/oauth-protected-resource'))
    return send(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ['header'] });
  if (p.startsWith('/.well-known/oauth-authorization-server'))
    return send(res, 200, {
      issuer: base,
      authorization_endpoint: opt['authorize-url'] || `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });

  if (p === '/register' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await read(req)); } catch {}
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!uris.length || !uris.every(loopbackRedirect)) return send(res, 400, { error: 'invalid_redirect_uri' });
    const id = mint('cid');
    state.clients[id] = uris; save();
    log('register: a client');
    return send(res, 201, { ...body, client_id: id, token_endpoint_auth_method: 'none' });
  }

  // No form: opening the page is the approval, and the redirect is what the app posts back.
  if (p === '/authorize' || p === '/authorize/') {
    const q = url.searchParams;
    const client = q.get('client_id'), redirect = q.get('redirect_uri') || '';
    if (!state.clients[client] || !loopbackRedirect(redirect) || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge'))
      return send(res, 400, { error: 'invalid_request' });
    const code = mint('code');
    codes.set(code, { client, redirect, challenge: q.get('code_challenge'), at: Date.now() });
    const to = new URL(redirect);
    to.searchParams.set('code', code);
    if (q.get('state')) to.searchParams.set('state', q.get('state'));
    log('authorize: approved');
    return send(res, 302, undefined, { location: to.href });
  }

  if (p === '/token' && req.method === 'POST') {
    const f = new URLSearchParams(await read(req));
    if (f.get('grant_type') === 'authorization_code') {
      const c = codes.get(f.get('code'));
      codes.delete(f.get('code'));
      const challenge = crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
      if (!c || Date.now() - c.at > 600000 || c.client !== f.get('client_id') || c.redirect !== f.get('redirect_uri') || c.challenge !== challenge) {
        log('login: refused');
        return send(res, 400, { error: 'invalid_grant' });
      }
      log('login: a new token');
      return send(res, 200, issue(c.client));
    }
    if (f.get('grant_type') === 'refresh_token') {
      const key = digest(f.get('refresh_token'));
      const client = state.refresh[key];
      if (!client) { log('refresh: refused'); return send(res, 400, { error: 'invalid_grant' }); }
      delete state.refresh[key];
      log('refresh: a new token');
      return send(res, 200, issue(client));
    }
    return send(res, 400, { error: 'unsupported_grant_type' });
  }

  if (p === '/mcp') {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    const authed = bearer && state.access[digest(bearer)];
    const raw = req.method === 'POST' ? await read(req) : '';
    let msg = null;
    try { msg = JSON.parse(raw); } catch {}
    if (!authed) {
      if (msg?.method === 'tools/call') log(`call ${msg.params?.name}: 401, no valid token`);
      return send(res, 401, { error: 'invalid_token' }, {
        'www-authenticate': `Bearer error="invalid_token", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
      });
    }
    if (req.method !== 'POST') return send(res, req.method === 'DELETE' ? 200 : 405);
    if (!msg || typeof msg !== 'object') return send(res, 400, { error: 'bad_request' });
    if (msg.id === undefined) return send(res, 202);
    const reply = (result) => send(res, 200, { jsonrpc: '2.0', id: msg.id, result });
    if (msg.method === 'initialize')
      return reply({ protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'mcp-oauth-stub', version: '1' } });
    if (msg.method === 'ping') return reply({});
    if (msg.method === 'tools/list')
      return reply({ tools: [{ name: 'whoami', description: 'Returns "ok". A harmless call that needs the stub\'s own login.',
        inputSchema: { type: 'object', properties: {} } }] });
    if (msg.method === 'tools/call' && msg.params?.name === 'whoami') {
      log('call whoami: ok');
      return reply({ content: [{ type: 'text', text: 'ok' }] });
    }
    return send(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } });
  }

  return send(res, 404, { error: 'not_found' });
});

server.listen(port, '127.0.0.1', () => {
  base = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(path.join(dir, 'port'), `${server.address().port}\n`, { mode: 0o600 });
  console.log(`mcp-oauth-stub: ${base}/mcp (state in ${dir})`);
});
server.on('error', (e) => { console.error(`mcp-oauth-stub: ${e.message}`); process.exit(1); });
