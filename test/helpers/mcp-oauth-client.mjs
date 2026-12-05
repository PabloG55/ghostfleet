#!/usr/bin/env node
// The client half of mcp-oauth-stub.mjs, for the suite's scripted session: what Claude Code
// does with an HTTP MCP server that needs a login, over real HTTP.
//
//   mcp-oauth-client.mjs <state file> <server url> call                 ok | needs-auth
//   mcp-oauth-client.mjs <state file> <server url> authenticate <name>  the tool's result, as JSON
//   mcp-oauth-client.mjs <state file> <server url> complete <callback>  ok | refused
//
// authenticate: protected-resource metadata, authorization-server metadata, registration, then
// an authorize URL with PKCE, a state and a loopback redirect_uri that nothing listens on.
//
// Node builtins only.
import fs from 'node:fs';
import crypto from 'node:crypto';

const [file, server, verb, arg = ''] = process.argv.slice(2);
const origin = new URL(server).origin;
let st = {};
try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
const save = () => fs.writeFileSync(file, JSON.stringify(st), { mode: 0o600 });
const getJson = async (u, init) => (await fetch(u, init)).json();

if (verb === 'call') {
  const r = await fetch(server, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(st.token ? { authorization: `Bearer ${st.token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
  });
  console.log(r.status === 401 ? 'needs-auth' : (await r.json()).result.content[0].text);
} else if (verb === 'authenticate') {
  const resource = await getJson(`${origin}/.well-known/oauth-protected-resource/mcp`);
  const meta = await getJson(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`);
  const redirect = 'http://localhost:47124/callback';
  const reg = await getJson(meta.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'suite', redirect_uris: [redirect] }),
  });
  const verifier = crypto.randomBytes(32).toString('base64url'), state = crypto.randomBytes(16).toString('base64url');
  st = { client: reg.client_id, verifier, redirect, token_endpoint: meta.token_endpoint };
  save();
  const u = new URL(meta.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, state,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) u.searchParams.set(k, v);
  console.log(JSON.stringify({ status: 'auth_url', authUrl: u.href,
    message: `Ask the user to open this URL in their browser to authorize the ${arg} MCP server:\n\n${u.href}` }));
} else if (verb === 'complete') {
  const r = await fetch(st.token_endpoint, { method: 'POST', body: new URLSearchParams({
    grant_type: 'authorization_code', code: new URL(arg).searchParams.get('code'), client_id: st.client,
    redirect_uri: st.redirect, code_verifier: st.verifier }) });
  if (r.ok) { st.token = (await r.json()).access_token; save(); }
  console.log(r.ok ? 'ok' : 'refused');
} else process.exit(2);
