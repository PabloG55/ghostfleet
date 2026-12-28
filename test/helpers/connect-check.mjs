// Connected apps, end to end on scratch servers: GET /connect, the picker, consent, the code and
// its PKCE, the token exchange, the bearer on the app routes, revocation, and the one signed hop
// to a paired host. Real fleet-serve processes on their own ports, a fake HOME each, tmux servers
// under this run's TMUX_TMPDIR. No live daemon, profile, fleet or token is read or written.
//
//   node test/helpers/connect-check.mjs authorize|pair
// prints one row per assertion, `name \x1f want \x1f got` (JSON), for test/run.sh to judge.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { request, Authenticator } from './serve-client.mjs';
import { uriProblem } from '../../lib/connect-uri.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(process.env.GHOSTFLEET_CONNECT_TEST_ROOT || path.join(HERE, '../..'));
const mode = process.argv[2];
const T = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'connect-check.'));
reapTmux(T);
const RT = path.join(T, 'runtime'), kids = [], socks = [], rows = [];
let bad = false;
const is = (name, want, got) => { rows.push(`${name}\x1f${JSON.stringify(want)}\x1f${JSON.stringify(got)}`); if (JSON.stringify(want) !== JSON.stringify(got)) bad = true; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(50); } return false; };
const read = (f, d = '') => { try { return fs.readFileSync(f, 'utf8'); } catch { return d; } };
const json = f => { try { return JSON.parse(read(f)); } catch { return null; } };
const port = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const files = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]); } catch { return []; } };
const holds = (dir, secret) => files(dir).some(f => { try { return fs.readFileSync(f).includes(secret); } catch { return false; } });
const b64u = (b) => Buffer.from(b).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const REDIRECT = 'toolbox://connect/done';
let env;
function cli(file, args, e = env) { return execFileSync(path.join(RT, 'bin', file), args, { env: e, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }); }
function tmux(sock, ...args) { return execFileSync('tmux', ['-L', sock, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
// A fleet with sessions in it: what the grid lists is what tmux has.
function fleet(sock, ...sessions) {
  for (const s of sessions) tmux(sock, 'new-session', '-d', '-x', '120', '-y', '30', '-s', s, 'sleep 900');
  socks.push(sock);
}
async function host(name, projects) {
  const dir = path.join(T, name), home = path.join(dir, 'home'), p = await port();
  const cfgDir = path.join(home, '.config/ghostfleet');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'local-trust'), 'off\n');
  const lines = [];
  for (const [proj, profile] of projects) { const d = path.join(dir, proj); fs.mkdirSync(d, { recursive: true }); lines.push(`${proj}\t${d}\t${profile}`); }
  fs.writeFileSync(path.join(cfgDir, 'projects'), lines.join('\n') + '\n');
  const e = { ...env, HOME: home, GHOSTFLEET_SERVE_CONFIG: path.join(dir, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(dir, 'audit.jsonl'),
    GHOSTFLEET_AT_MAC_FILE: path.join(dir, 'no-keyboard.json'), GHOSTFLEET_CONNECT_DIR: path.join(cfgDir, 'connect') };
  cli('fleet-serve', ['init', '--bind', '127.0.0.1', '--port', String(p)], e);
  const c = json(e.GHOSTFLEET_SERVE_CONFIG); c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(e.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
  return { name, dir, home, env: e, base: `http://localhost:${p}`, origin: c.origins[0], config: e.GHOSTFLEET_SERVE_CONFIG,
           store: e.GHOSTFLEET_CONNECT_DIR, log: path.join(dir, 'serve.log') };
}
async function start(h) {
  const fd = fs.openSync(h.log, 'a');
  h.kid = spawn('node', [path.join(RT, 'bin/fleet-serve.mjs')], { env: h.env, stdio: ['ignore', fd, fd] }); fs.closeSync(fd); kids.push(h.kid);
  if (!(await until(async () => (await request(h.base, 'GET', '/healthz').catch(() => ({}))).status === 200))) throw new Error(`scratch fleet-serve ${h.name} did not start`);
}
async function phoneOn(h) {
  const code = cli('fleet-serve', ['enroll', 'phone'], h.env).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)?.[0];
  if (!code) throw new Error('no enrolment code');
  const a = new Authenticator({ rpId: 'localhost', origin: h.base });
  const r = await a.enroll(h.base, code);
  if (r.status !== 200 || !a.token) throw new Error(`enrolment refused: ${r.status} ${r.text}`);
  return a;
}
// What an app does: a verifier, its S256 challenge, a state; then the page's two requests.
function pkce() { const verifier = b64u(crypto.randomBytes(32)); return { verifier, challenge: b64u(crypto.createHash('sha256').update(verifier).digest()), state: b64u(crypto.randomBytes(16)) }; }
const query = (k, over = {}) => '?' + new URLSearchParams({ client_id: 'toolbox', redirect_uri: REDIRECT, response_type: 'code',
  code_challenge: k.challenge, code_challenge_method: 'S256', state: k.state, ...over }).toString();
async function grant(phone, base, k, agent, over = {}) {
  const r = await phone.api(base, 'POST', '/api/connect/authorize', { client_id: 'toolbox', redirect_uri: REDIRECT, response_type: 'code',
    code_challenge: k.challenge, code_challenge_method: 'S256', state: k.state, agent, ...over });
  const u = r.json?.redirect ? new URL(r.json.redirect) : null;
  return { r, code: u?.searchParams.get('code') || '', state: u?.searchParams.get('state') || '' };
}
const exchange = (base, code, verifier, over = {}) => request(base, 'POST', '/api/connect/token',
  { body: { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: 'toolbox', redirect_uri: REDIRECT, ...over } });
const bearer = (tok) => ({ headers: { authorization: `Bearer ${tok}` } });
// The path exactly as written. request() resolves its path as a URL, and a URL reads a leading
// '//' as a host, so '//api/connect/agent' would never leave this process as itself.
function raw(base, method, p, { headers = {}, body } = {}) {
  const u = new URL(base), data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: p, method,
      headers: { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } }, (res) => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); let j = null; try { j = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, text, json: j }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
// The same request with one slash and with two where base_url meets the route: every route an
// app reaches from base_url, each with the answer it gives. What is compared is everything a
// route decides (status, error code, agent, redirect, which page), so a doubled slash that
// routed anywhere else differs here.
async function slashes(base, prefix, routes) {
  const differ = [];
  const sig = r => JSON.stringify([r.status, r.json?.error?.code ?? r.json?.agent?.id ?? null, r.headers.location ?? null, /connect\.js/.test(r.text)]);
  for (const [m, p, tok, body] of routes) {
    const o = { headers: tok ? { authorization: `Bearer ${tok}` } : {}, body };
    const one = await raw(base, m, `${prefix}/${p}`, o), two = await raw(base, m, `${prefix}//${p}`, o);
    if (sig(one) !== sig(two)) differ.push(`${m} ${prefix}//${p.split('?')[0]} ${sig(two)}, not ${sig(one)}`);
  }
  return differ;
}
const agentOf = (base, tok, extra = {}) => request(base, 'GET', '/api/connect/agent', { headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...extra } });
const err = (r) => r.json?.error ? [r.status, r.json.error.code] : [r.status, r.json?.text ? 'text' : null];
async function connected(phone, base, agent) {
  const k = pkce();
  const g = await grant(phone, base, k, agent);
  const x = await exchange(base, g.code, k.verifier);
  return x.json || {};
}

try {
  for (const d of ['bin', 'mcp', 'lib', 'hooks', 'mods', 'web', 'tmux']) if (fs.existsSync(path.join(SRC, d))) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
  env = { ...process.env, TMUX: '', PATH: `${RT}/bin:${process.env.PATH}`, CLAUDE_FLEET_NOTIFIER: 'off', CLAUDE_FLEET_AWAKE: 'off' };
  for (const key of Object.keys(env)) if (/^(CLAUDE_|CODEX_|GHOSTFLEET_|XDG_)/.test(key) && !['CLAUDE_FLEET_NOTIFIER', 'CLAUDE_FLEET_AWAKE'].includes(key)) delete env[key];
  delete env.CLAUDECODE;
  env.TMUX_TMPDIR = path.join(T, 'tmux'); fs.mkdirSync(env.TMUX_TMPDIR, { mode: 0o700 });

  if (mode === 'authorize') {
    const h = await host('scratch', [['acme-web', 'personal'], ['acme-api', 'work']]);
    fleet('cf-personal-acme-web', 'master', 'api-fix');
    fleet('cf-acme-api', 'docs-pass');
    const notes = path.join(h.dir, 'notes'); fs.mkdirSync(notes);
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT, '--setup', 'https://toolbox.example.com/setup',
                          '--mcp', 'mcp__acme_api__*', '--deny', 'Bash', '--read', notes, '--skill', 'toolbox'], h.env);
    await start(h);
    const phone = await phoneOn(h);
    const k = pkce();

    // ── one rule for an app's address, for who writes it down and for who opens it (lib/connect-uri.mjs) ──
    // React Native's URL is not Node's: it leaves the scheme as it was written, and takes anything for a URL. Its answers
    // to these were read off it. "JavaScript:" was none of the refused ones there.
    const NODE = globalThis.URL, LIKE = class { constructor(u) { const m = /^([a-z][a-z0-9+.-]*:)?(?:\/\/)?/i.exec(u); let x = null; try { x = new NODE(u); } catch {}
      Object.assign(this, { protocol: m[1] || '', hash: /#(.*)/.exec(u)?.[1] ? '#x' : '', username: x?.username || '', password: x?.password || '', hostname: x?.hostname || '' }); } };
    const FINE = ['https://toolbox.example.com/setup?x=1', 'toolbox://connect/setup', 'com.example.toolbox:/setup', 'http://localhost:8080/setup', 'http://127.0.0.1/setup'];
    const NEVER = ['javascript:alert(1)', 'JavaScript:alert(1)', 'DATA:text/html,x', 'File:///etc/hosts', 'blob:https://toolbox.example.com/1', 'about:blank', 'vbscript:x', 'http://toolbox.example.com/', 'HTTP://toolbox.example.com/',
      'http://localhost.example.com/', 'http://localhost@toolbox.example.com/', 'https://toolbox.example.com/#x', 'https://me:pw@toolbox.example.com/', ' https://toolbox.example.com/', 'https://toolbox.example.com/a b', '/setup', 'toolbox.example.com', ''];
    for (const [who, U] of [['the computer and the web client', NODE], ['a phone', LIKE]]) {
      globalThis.URL = U; let taken, refused; try { taken = FINE.filter(u => uriProblem(u, 'setup')); refused = [...NEVER, undefined, null].filter(u => !uriProblem(u, 'setup')); } finally { globalThis.URL = NODE; }
      is(`an app's address: ${who} takes these and refuses those`, [[], []], [taken, refused]);
    }
    let said = { status: 0, out: '' }; try { cli('fleet-connect', ['client', 'add', 'billing', '--name', 'Billing', '--redirect', REDIRECT, '--setup', 'JavaScript:alert(1)'], h.env); } catch (e) { said = { status: e.status, out: `${e.stdout}${e.stderr}` }; }
    is('...and the command that writes one down says why not', [true, true], [said.status !== 0, /setup may not use javascript:/.test(said.out)]);

    // ── an app nobody registered, or a redirect nobody registered, is never sent anywhere ──
    const page = await request(h.base, 'GET', '/connect' + query(k));
    is('a registered app with its exact redirect gets the sign-in page', [200, true, null], [page.status, /connect\.js/.test(page.text), page.headers.location ?? null]);
    for (const [why, over] of [['an unknown app', { client_id: 'billing-svc', redirect_uri: 'billing-svc://connect' }],
                                ['a redirect that is not the registered one', { redirect_uri: 'toolbox://connect/elsewhere' }],
                                ['a redirect that only starts with the registered one', { redirect_uri: REDIRECT + '/x' }]]) {
      const r = await request(h.base, 'GET', '/connect' + query(k, over));
      is(`${why} gets an error page and no redirect`, [400, null, false], [r.status, r.headers.location ?? null, r.text.includes(over.redirect_uri)]);
      const c = await request(h.base, 'GET', '/api/connect/check' + query(k, over));
      is(`...and the page's own check hands it nowhere to go (${why})`, [400, false], [c.status, 'cancel' in (c.json || {})]);
      const g = await grant(phone, h.base, k, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' }, { client_id: over.client_id || 'toolbox', redirect_uri: over.redirect_uri });
      is(`...and consent to it issues no code (${why})`, [400, false], [g.r.status, 'redirect' in (g.r.json || {})]);
    }
    const chk = await request(h.base, 'GET', '/api/connect/check' + query(k));
    is('the registered pair is told where Cancel goes', `${REDIRECT}?error=access_denied&state=${k.state}`, chk.json?.cancel);
    const noPkce = await request(h.base, 'GET', '/connect' + query(k, { code_challenge_method: 'plain' }));
    is('a request without S256 is refused before anything is shown', [400, null], [noPkce.status, noPkce.headers.location ?? null]);

    // ── the picker: the owner's sessions, never the work profile, leads only when asked ──
    is('the picker needs the passkey session first', 401, (await request(h.base, 'GET', '/api/connect/authorize' + query(k))).status);
    const pick = await phone.api(h.base, 'GET', '/api/connect/authorize' + query(k));
    const names = (r) => (r.json?.sessions || []).map(s => `${s.project}/${s.session}`).sort();
    is('the picker lists a personal session and hides the lead and the work profile', [200, ['acme-web/api-fix'], 1], [pick.status, names(pick), pick.json?.leads_hidden]);
    const pickAll = await phone.api(h.base, 'GET', '/api/connect/authorize' + query(k) + '&all=1');
    is('"show project leads" adds the lead, never the work profile', ['acme-web/api-fix', 'acme-web/master'], names(pickAll));
    is('the consent sheet is told the scope in words', { mcp: ['acme_api'], read: ['notes'], skills: ['toolbox'] }, pick.json?.hosts?.[0]?.consent);
    is('the picker shows no folder path', false, pick.text.includes(notes));
    const work = await grant(phone, h.base, pkce(), { host: '', sock: 'cf-acme-api', session: 'docs-pass' });
    is('a work-profile session cannot be granted by naming it', [400, false], [work.r.status, 'redirect' in (work.r.json || {})]);
    const gone = await grant(phone, h.base, pkce(), { host: '', sock: 'cf-personal-acme-web', session: 'no-such' });
    is('a session that does not exist cannot be granted', 400, gone.r.status);

    // ── the code: one attempt, two minutes, bound to the redirect and the verifier ──
    const k1 = pkce(), g1 = await grant(phone, h.base, k1, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' });
    is('Allow redirects to the registered URI with a code and the state', [200, true, k1.state], [g1.r.status, g1.r.json?.redirect?.startsWith(`${REDIRECT}?code=`), g1.state]);
    const wrong = await exchange(h.base, g1.code, pkce().verifier);
    is('a wrong verifier is invalid_grant', [400, 'invalid_grant'], err(wrong));
    is('...and burns the code: the right verifier after it is invalid_grant too', [400, 'invalid_grant'], err(await exchange(h.base, g1.code, k1.verifier)));
    const k2 = pkce(), g2 = await grant(phone, h.base, k2, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' });
    const good = await exchange(h.base, g2.code, k2.verifier);
    const tokA = good.json?.access_token || '';
    is('the right verifier gets a token', [200, true, 'Bearer'], [good.status, /^gfapp_[A-Za-z0-9_-]{43}$/.test(tokA), good.json?.token_type]);
    is('the exchange says where to send requests and to whom', [h.origin, 'api-fix', 'acme-web', null],
       [good.json?.base_url, good.json?.agent?.name, good.json?.agent?.project, good.json?.expires_at]);
    is('...and what the app may use', { mcp: ['acme_api'], read: ['notes'], skills: ['toolbox'] }, good.json?.scope);
    is('a reused code is invalid_grant', [400, 'invalid_grant'], err(await exchange(h.base, g2.code, k2.verifier)));
    const k3 = pkce(), g3 = await grant(phone, h.base, k3, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' });
    is('a code redeemed with another redirect is invalid_grant', [400, 'invalid_grant'], err(await exchange(h.base, g3.code, k3.verifier, { redirect_uri: 'toolbox://connect/other' })));
    const k4 = pkce(), g4 = await grant(phone, h.base, k4, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' });
    const codesFile = path.join(h.store, 'codes.json'), cf = json(codesFile);
    for (const c of cf.codes) c.exp = Date.now() - 1000;
    fs.writeFileSync(codesFile, JSON.stringify(cf));
    is('an expired code is invalid_grant', [400, 'invalid_grant'], err(await exchange(h.base, g4.code, k4.verifier)));
    const k5 = pkce(), g5 = await grant(phone, h.base, k5, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' });
    is('a code is bound to its client', [400, 'invalid_grant'], err(await exchange(h.base, g5.code, k5.verifier, { client_id: 'billing-svc' })));

    // ── the bearer ──
    const ag = await agentOf(h.base, tokA);
    is('the token reaches its agent', [200, 'api-fix', true], [ag.status, ag.json?.agent?.name, ['asleep', 'idle', 'busy'].includes(ag.json?.state)]);
    const none = await agentOf(h.base, '');
    is('no token is 401 auth_revoked, in the §8 shape', [401, 'auth_revoked', false, 'string'],
       [none.status, none.json?.error?.code, none.json?.error?.retryable, typeof none.json?.error?.message]);
    is('a passkey session is not an app token', [401, 'auth_revoked'], err(await agentOf(h.base, phone.token)));
    is('an app token is not a passkey session', 401, (await request(h.base, 'GET', '/api/projects', bearer(tokA))).status);
    // ...so it can neither read which devices want pushes about workers nor turn that on for one
    // (fleet-serve deviceSends): the switch is the owner's, on the owner's own device.
    is('an app token cannot read the devices\' workers switch', 401, (await request(h.base, 'GET', '/api/push/key', bearer(tokA))).status);
    is('...nor set it', 401, (await request(h.base, 'POST', '/api/push/subscribe',
       { body: { endpoint: 'https://push.example/app', keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) }, workers: true }, ...bearer(tokA) })).status);
    is('an unsigned on-behalf header beside a good token is refused', 403, (await agentOf(h.base, tokA, { 'x-fleet-on-behalf': 'phone' })).status);
    // Until connect-turns' handlers land a turn route is 501; once they do it is theirs. The bearer
    // is checked first either way, so no route is ever reached without one.
    const turnsHere = fs.existsSync(path.join(RT, 'lib/connect-turns.mjs'));
    const tr = err(await request(h.base, 'GET', '/api/connect/turns', bearer(tokA)));
    is(turnsHere ? 'a turn route is the turn handlers\' once they are here' : 'a turn route answers 501 until its handlers land',
       true, turnsHere ? tr[1] !== 'not_implemented' : tr[0] === 501 && tr[1] === 'not_implemented');
    is('...and without a token it is 401 auth_revoked first', [401, 'auth_revoked'], err(await request(h.base, 'POST', '/api/connect/turns', { body: { text: 'status' } })));

    // ── the sign-in switch (docs/CONNECT.md §11): the owner's, never the app's ──
    // Whether Claude Code's sign-in prompt is answered in this connection's re-auth steps. The
    // app holds a bearer for one agent and nothing else: it can neither turn the switch on nor
    // read it, and holding the owner's assertion does not help it. The owner's session needs a
    // passkey touched for it now, and at the desk the CLI asks at its own terminal. Its own block:
    // the names below are this section's, not the rest of the run's.
    {
    const tfS = path.join(h.store, 'tokens.json'), SW = '/api/connect/apps/approve-signin';
    const idA = json(tfS).tokens.find(t => t.sha256 === sha(tokA))?.id;
    const switchOf = (id) => JSON.stringify(json(tfS)?.tokens.find(t => t.id === id)?.approve_signin ?? null);
    // Touched for this route and this token (fleet-serve approve-signin: `approve-signin <id>`, as the
    // phone names it, web/src/adapter.js approveSignin): one touched for another is a 400.
    const touch = async (id = idA) => JSON.stringify(await phone.fresh(h.base, `approve-signin ${id}`));
    const was = switchOf(idA);
    is('a new connection\'s switch is off: no switch is stored', 'null', was);
    is('the app\'s own token cannot turn its switch on: 401', 401, (await request(h.base, 'POST', SW, { body: { id: idA, on: true }, ...bearer(tokA) })).status);
    is('...not even holding a passkey assertion', 401,
       (await request(h.base, 'POST', SW, { body: { id: idA, on: true }, headers: { authorization: `Bearer ${tokA}`, 'x-fleet-assertion': await touch() } })).status);
    is('...nor read it: Settings\' list is not the app\'s', 401, (await request(h.base, 'GET', '/api/connect/apps', bearer(tokA))).status);
    is('...and nothing the app reads names it', [false, false], [/approve_signin/.test((await agentOf(h.base, tokA)).text), /approve_signin/.test(good.text)]);
    is('...and the stored switch is unchanged', was, switchOf(idA));
    const bare = await phone.api(h.base, 'POST', SW, { id: idA, on: true });
    is('the owner\'s session alone is refused: 400, needs passkey', [400, 'passkey', was], [bare.status, bare.json?.needs, switchOf(idA)]);
    const forged = await phone.api(h.base, 'POST', SW, { id: idA, on: true }, { headers: { 'x-fleet-assertion': JSON.stringify({ ...JSON.parse(await touch()), signature: b64u(crypto.randomBytes(64)) }) } });
    is('...so is a tampered assertion', [400, was], [forged.status, switchOf(idA)]);
    // A token on a paired host is flipped there over the pairing (the pair run below); one this
    // machine is not paired with is not found, and nothing here changes.
    is('...and a host this machine is not paired with is 404', [404, true, was],
       (r => [r.status, /no paired host/.test(r.json?.text || ''), switchOf(idA)])(await phone.api(h.base, 'POST', SW, { id: idA, on: true, host: 'peer' }, { headers: { 'x-fleet-assertion': await touch() } })));
    const on = await phone.api(h.base, 'POST', SW, { id: idA, on: true }, { headers: { 'x-fleet-assertion': await touch() } });
    is('with a passkey touched for it the owner turns it on', [200, true, true], [on.status, on.json?.approve_signin?.on, json(tfS).tokens.find(t => t.id === idA)?.approve_signin?.on]);
    is('...and Settings shows it on', true, (await phone.api(h.base, 'GET', '/api/connect/apps')).json?.tokens?.find(t => t.id === idA)?.approve_signin?.on);
    const tokE = (await connected(phone, h.base, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' })).access_token;
    const idE = json(tfS).tokens.find(t => t.sha256 === sha(tokE))?.id;
    const second = await phone.api(h.base, 'POST', SW, { id: idE, on: true }, { headers: { 'x-fleet-assertion': await touch(idE) } });
    is('it is on for one connection: a second is 409, naming the first', [409, true, 'null'], [second.status, (second.json?.text || '').includes(idA), switchOf(idE)]);
    const off = await phone.api(h.base, 'POST', SW, { id: idA, on: false });
    is('off takes no passkey', [200, false], [off.status, json(tfS).tokens.find(t => t.id === idA)?.approve_signin?.on]);
    const sw = read(h.env.GHOSTFLEET_SERVE_AUDIT).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(r => r.verb === 'connect_signin_switch');
    is('the audit chain has each refusal and each change', [true, true, true], [sw.some(r => r.result === 'refused'), sw.some(r => r.result === 'ran' && r.confirmed === `passkey:approve-signin ${idA}`), sw.some(r => r.result === 'ran' && !r.confirmed)]);
    // At the desk: fleet-connect asks at the terminal it runs in. Without one (an agent's tool
    // call, a pipe) it refuses; a person types the app's id. Detached, so it has no terminal to
    // find even when this suite is run from one.
    const bare2 = await new Promise((r) => { const k = spawn(path.join(RT, 'bin', 'fleet-connect'), ['approve-signin', idE, 'on'], { env: h.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let o = ''; k.stdout.on('data', d => { o += d; }); k.stderr.on('data', d => { o += d; }); k.on('close', c => r({ c, o })); });
    is('fleet-connect with no terminal will not turn it on', [true, true, 'null'], [bare2.c !== 0, /asks you at the terminal/.test(bare2.o), switchOf(idE)]);
    const desk = async (n, typed) => {
      const done = path.join(T, `desk.${n}`);
      execFileSync('tmux', ['-L', 'cf-desk', 'new-session', '-d', '-x', '120', '-y', '30', '-s', `desk-${n}`,
        `${path.join(RT, 'bin', 'fleet-connect')} approve-signin ${idE} on; echo "rc=$?" > ${done}; sleep 60`], { env: h.env, stdio: 'ignore' });
      if (!socks.includes('cf-desk')) socks.push('cf-desk');
      const asked = await until(() => /Type the app's id \(toolbox\)/.test(execFileSync('tmux', ['-L', 'cf-desk', 'capture-pane', '-p', '-t', `desk-${n}`], { env: h.env, encoding: 'utf8' })));
      execFileSync('tmux', ['-L', 'cf-desk', 'send-keys', '-t', `desk-${n}`, '-l', typed], { env: h.env });
      execFileSync('tmux', ['-L', 'cf-desk', 'send-keys', '-t', `desk-${n}`, 'Enter'], { env: h.env });
      await until(() => fs.existsSync(done) && read(done).trim() !== '');
      return { asked, rc: read(done).trim() };
    };
    const wrong = await desk(1, 'billing-svc');
    is('at a terminal it asks for the app\'s id, and another word is a refusal', [true, 'rc=1', 'null'], [wrong.asked, wrong.rc, switchOf(idE)]);
    const right = await desk(2, 'toolbox');
    is('...and the app\'s id turns it on, by the desk', ['rc=0', true, 'desk'], [right.rc, json(tfS).tokens.find(t => t.id === idE)?.approve_signin?.on, json(tfS).tokens.find(t => t.id === idE)?.approve_signin?.by]);
    cli('fleet-connect', ['approve-signin', idE, 'off'], h.env);
    is('...and off from the terminal asks nothing', false, json(tfS).tokens.find(t => t.id === idE)?.approve_signin?.on);
    }

    // ── revoked four ways, and idle for ninety days: each is 401 auth_revoked at once ──
    const tokB = (await connected(phone, h.base, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' })).access_token;
    const tokC = (await connected(phone, h.base, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' })).access_token;
    const tokD = (await connected(phone, h.base, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' })).access_token;
    is('four live tokens before any revoke', [200, 200, 200], [(await agentOf(h.base, tokB)).status, (await agentOf(h.base, tokC)).status, (await agentOf(h.base, tokD)).status]);
    const out = await request(h.base, 'DELETE', '/api/connect/token', bearer(tokA));
    is('the app signs itself out', 204, out.status);
    is('...and its token is 401 auth_revoked', [401, 'auth_revoked'], err(await agentOf(h.base, tokA)));
    const tf = path.join(h.store, 'tokens.json'), tj = json(tf);
    const rowB = tj.tokens.find(t => t.sha256 === sha(tokB));
    rowB.last_used = rowB.created = new Date(Date.now() - 91 * 86400000).toISOString();
    fs.writeFileSync(tf, JSON.stringify(tj));
    is('a token unused for 90 days is 401 auth_revoked', [401, 'auth_revoked'], err(await agentOf(h.base, tokB)));
    const apps = await phone.api(h.base, 'GET', '/api/connect/apps');
    const rowC = (apps.json?.tokens || []).find(t => t.id === tj.tokens.find(x => x.sha256 === sha(tokC))?.id);
    is('Settings lists each token by client, session and last use, never the token', [200, 'toolbox', 'api-fix', false],
       [apps.status, rowC?.client, rowC?.session, /gfapp_/.test(apps.text)]);
    is('Settings offers the app\'s setup pointed at this server', `https://toolbox.example.com/setup?base_url=${encodeURIComponent(h.origin)}`, apps.json?.clients?.[0]?.setup);
    is('revoke from Settings', 200, (await phone.api(h.base, 'POST', '/api/connect/apps/revoke', { id: rowC?.id })).status);
    is('...is 401 auth_revoked on the next request', [401, 'auth_revoked'], err(await agentOf(h.base, tokC)));
    const idD = json(tf).tokens.find(t => t.sha256 === sha(tokD))?.id;
    const list = cli('fleet-connect', ['tokens'], h.env);
    is('fleet-connect tokens lists the session and never a token', [true, false], [list.includes(idD) && list.includes('cf-personal-acme-web/api-fix'), /gfapp_/.test(list)]);
    cli('fleet-connect', ['revoke', idD], h.env);
    is('a revoke from the terminal lands on the running server at once', [401, 'auth_revoked'], err(await agentOf(h.base, tokD)));

    // ── base_url ends in no '/', and a doubled one routes as a single one (contract §0) ──
    // An origin typed with a trailing slash is how one would get in. The second, slash-free
    // entry keeps the Origin check every POST here passes through.
    const cfg0 = json(h.config);
    fs.writeFileSync(h.config, JSON.stringify({ ...cfg0, origins: [`${h.origin}/`, h.origin] }));
    const xE = await connected(phone, h.base, { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' });
    const appsE = await phone.api(h.base, 'GET', '/api/connect/apps');
    const setupE = new URL(appsE.json?.clients?.[0]?.setup || 'x:').searchParams.get('base_url');
    is('base_url never ends in "/": the token exchange, Settings, and the setup link', [h.origin, h.origin, h.origin], [xE.base_url, appsE.json?.base_url, setupE]);
    fs.writeFileSync(h.config, JSON.stringify(cfg0));
    const tokE = xE.access_token || '';
    const differ = await slashes(h.base, '', [['GET', 'api/connect/agent', tokE], ['GET', 'api/connect/agent', ''], ['GET', 'api/connect/turns/t_missing', tokE],
      ['GET', 'api/connect/nope', tokE], ['POST', 'api/connect/token', '', { grant_type: 'authorization_code', code: 'x', code_verifier: 'y', client_id: 'toolbox', redirect_uri: REDIRECT }],
      ['GET', 'connect' + query(pkce())]]);
    const delE = await raw(h.base, 'DELETE', '//api/connect/token', bearer(tokE));
    is('a doubled slash before api/connect routes exactly as one: every route, and a sign-out through it lands', [[], 204, [401, 'auth_revoked']],
       [differ, delE.status, err(await agentOf(h.base, tokE))]);

    // ── the store ──
    const minted = [tokA, tokB, tokC, tokD, tokE];
    is('no token is stored or logged anywhere in plaintext', false, minted.some(t => holds(h.dir, t)));
    const tf2 = json(tf);
    is('the store holds hashes, readable by the owner only', [true, '600', '700'],
       [tf2.tokens.some(t => /^[0-9a-f]{64}$/.test(t.sha256)), (fs.statSync(tf).mode & 0o777).toString(8), (fs.statSync(h.store).mode & 0o777).toString(8)]);
    const audit = read(path.join(h.dir, 'audit.jsonl'));
    is('consent, issue and revoke are audited', [true, true, true], ['connect_authorize', 'connect_token', 'connect_revoke'].map(v => audit.includes(`"verb":"${v}"`)));
  } else if (mode === 'pair') {
    // The phone signs in on one machine (the box); the agent runs on the paired one.
    const box = await host('scratch', [['scratch', 'personal']]);
    const ah = await host('billing-svc', [['acme-web', 'personal']]);
    fleet('cf-personal-scratch', 'playground');
    fleet('cf-personal-acme-web', 'master', 'api-fix');
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT, '--mcp', 'mcp__acme_api__*'], ah.env);
    const P = await import(pathToFileURL(path.join(RT, 'lib/peers.mjs')));
    const shared = { id: crypto.randomUUID(), created: Math.floor(Date.now() / 1000) };
    const boxToAh = crypto.randomBytes(32).toString('hex'), ahToBox = crypto.randomBytes(32).toString('hex');
    P.savePeers(P.peersFile(box.config), { self: 'scratch', peers: [{ ...shared, key: 'billing-svc', label: 'billing-svc', url: ah.base, out: boxToAh, in: ahToBox }] });
    P.savePeers(P.peersFile(ah.config), { self: 'billing-svc', peers: [{ ...shared, key: 'scratch', label: 'scratch', url: box.base, out: ahToBox, in: boxToAh }] });
    await start(box); await start(ah);
    const phone = await phoneOn(box);
    const k = pkce();
    is('the box serves the sign-in page for an app registered on its paired host', 200, (await request(box.base, 'GET', '/connect' + query(k))).status);
    const pick = await phone.api(box.base, 'GET', '/api/connect/authorize' + query(k));
    is('the picker offers the paired host\'s session, by host', [200, [['billing-svc', 'acme-web', 'api-fix']]],
       [pick.status, (pick.json?.sessions || []).map(s => [s.host, s.project, s.session])]);
    const g = await grant(phone, box.base, k, { host: 'billing-svc', sock: 'cf-personal-acme-web', session: 'api-fix' });
    const x = await exchange(box.base, g.code, k.verifier);
    const tok = x.json?.access_token || '';
    is('the token comes from the agent\'s host, addressed through the box', [200, true, `${box.origin}/host/billing-svc`, 'api-fix'],
       [x.status, /^gfapp_/.test(tok), x.json?.base_url, x.json?.agent?.name]);
    is('the box holds no token, hashed or not', [false, 0], [holds(box.dir, tok), (json(path.join(box.store, 'tokens.json'))?.tokens || []).length]);
    is('the agent\'s host holds its hash', true, (json(path.join(ah.store, 'tokens.json'))?.tokens || []).some(t => t.sha256 === sha(tok)));
    const via = (t, extra = {}) => request(box.base, 'GET', '/host/billing-svc/api/connect/agent', { headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...extra } });
    const ok = await via(tok);
    is('a request through the box reaches the agent', [200, 'api-fix'], [ok.status, ok.json?.agent?.name]);
    is('the box logs no bearer', false, read(box.log).includes(tok));
    is('through the box, no token is 401 auth_revoked', [401, 'auth_revoked'], err(await via('')));
    is('through the box, an identity header is refused', 403, (await via(tok, { 'x-fleet-on-behalf': 'phone' })).status);
    is('a token exchange is never forwarded', [400, 'invalid_grant'], err(await request(box.base, 'POST', '/host/billing-svc/api/connect/token', { body: { grant_type: 'authorization_code' } })));
    is('an unknown host is 410 agent_gone', [410, 'agent_gone'], err(await request(box.base, 'GET', '/host/no-such/api/connect/agent', bearer(tok))));

    // THE AGENT'S HOST DECIDES. A token the box minted for itself is good at the box, and means
    // nothing to the paired host; a token revoked on the paired host is dead through the box.
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT], box.env);
    const own = (await connected(phone, box.base, { host: '', sock: 'cf-personal-scratch', session: 'playground' })).access_token;
    is('the box\'s own token works at the box', 200, (await agentOf(box.base, own)).status);
    is('...and is 401 at the agent\'s host when forwarded there', [401, 'auth_revoked'], err(await via(own)));
    const peerAh = P.loadPeers(P.peersFile(ah.config)).peers[0], peerBox = P.loadPeers(P.peersFile(box.config)).peers[0];
    const idOf = (t) => json(path.join(ah.store, 'tokens.json')).tokens.find(r => r.sha256 === sha(t))?.id;
    cli('fleet-connect', ['revoke', idOf(tok)], ah.env);
    is('revoked on the agent\'s host, dead through the box at once', [401, 'auth_revoked'], err(await via(tok)));

    // FORGED: the hop without a signature, a signature that is wrong, and a second hop.
    const tok2 = (await connected(phone, box.base, { host: 'billing-svc', sock: 'cf-personal-acme-web', session: 'api-fix' })).access_token;
    is('a direct request to the agent\'s host with its own token works', 200, (await agentOf(ah.base, tok2)).status);
    is('...and with a forged on-behalf header is refused', 403, (await agentOf(ah.base, tok2, { 'x-fleet-on-behalf': 'phone' })).status);
    const envelope = { method: 'GET', path: '/api/connect/agent', query: '', bearer: tok2 };
    const signed = await P.peerRequest(peerBox, { method: 'POST', pathq: '/api/connect/hop', body: envelope, onBehalf: 'connect', timeout: 15000 });
    is('a signed hop is validated and served on the agent\'s host', [200, 'api-fix'], [signed.status, signed.json?.agent?.name]);
    const forged = await request(ah.base, 'POST', '/api/connect/hop', { body: envelope, headers: { 'x-fleet-pair': peerBox.id, 'x-fleet-on-behalf': 'phone',
      'x-fleet-pair-ts': String(Math.floor(Date.now() / 1000)), 'x-fleet-pair-nonce': b64u(crypto.randomBytes(18)), 'x-fleet-pair-sig': crypto.randomBytes(32).toString('hex') } });
    is('a hop with a forged signature is refused', [401, false], [forged.status, !!forged.json?.agent]);
    const unsigned = await request(ah.base, 'POST', '/api/connect/hop', { body: envelope, ...bearer(tok2) });
    is('a hop with no signature is refused', [true, false], [[401, 403].includes(unsigned.status), !!unsigned.json?.agent]);
    const owner = await phone.api(box.base, 'POST', '/api/connect/hop', { method: 'GET', path: '/api/connect/agent', query: '', bearer: own });
    is('a hop sent by the signed-in owner, not by a paired host, is refused', [403, false], [owner.status, !!owner.json?.agent]);
    const twice = await P.peerRequest(peerBox, { method: 'POST', pathq: '/api/connect/hop', body: { ...envelope, path: '/host/scratch/api/connect/agent' }, onBehalf: 'connect', timeout: 15000 });
    is('a hop that names another host is refused, not forwarded', [403, false], [twice.status, !!twice.json?.agent]);
    const reg = await P.peerRequest(peerAh, { method: 'GET', pathq: '/api/connect/registry', onBehalf: 'connect', timeout: 15000 });
    is('a paired host\'s registry read carries no token or hash', [200, false, false], [reg.status, /gfapp_/.test(reg.text), reg.text.includes(sha(own))]);

    // Settings on the box revokes a token that lives on the paired host.
    const apps = await phone.api(box.base, 'GET', '/api/connect/apps');
    const remote = (apps.json?.tokens || []).find(t => t.host_key === 'billing-svc' && t.id === idOf(tok2));
    is('Settings on the box lists the paired host\'s token', ['billing-svc', 'api-fix'], [remote?.host, remote?.session]);
    is('...and revokes it there', 200, (await phone.api(box.base, 'POST', '/api/connect/apps/revoke', { id: remote?.id, host: 'billing-svc' })).status);
    is('...which is 401 through the box', [401, 'auth_revoked'], err(await via(tok2)));

    // ── the sign-in switch across the pairing (docs/CONNECT.md §11) ──
    // The phone signed in on the box flips the switch of a token that lives on the agent's host.
    // The box checks the passkey, since that is the machine it was enrolled on, and forwards over
    // the one signed hop; the agent's host takes an ON only from a pairing it lets act on it (its
    // agents switch, `fleet-serve pair --agents on`, run there). Off crosses with neither. Both ends
    // audit. Its own block: the names below are this section's.
    {
    const SW = '/api/connect/apps/approve-signin', tfAh = path.join(ah.store, 'tokens.json');
    const tokS = (await connected(phone, box.base, { host: 'billing-svc', sock: 'cf-personal-acme-web', session: 'api-fix' })).access_token;
    const idS = idOf(tokS);
    const switchThere = () => JSON.stringify(json(tfAh)?.tokens.find(t => t.id === idS)?.approve_signin?.on ?? null);
    const rowsOf = (h) => read(h.env.GHOSTFLEET_SERVE_AUDIT).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } })
      .filter(r => r.verb === 'connect_signin_switch' && r.subject === idS);
    const touch = async () => JSON.stringify(await phone.fresh(box.base, `approve-signin ${idS}`));
    const flipThere = async (on, assertion = null) => phone.api(box.base, 'POST', SW, { id: idS, on, host: 'billing-svc' }, assertion ? { headers: { 'x-fleet-assertion': assertion } } : {});
    const listed = async () => ((await phone.api(box.base, 'GET', '/api/connect/apps')).json?.tokens || []).find(t => t.host_key === 'billing-svc' && t.id === idS);
    const agentsThere = (v) => cli('fleet-serve', ['pair', '--agents', v, 'scratch'], ah.env);
    is('a paired host\'s token starts with its switch off', 'null', switchThere());
    const shut = await listed();
    is('Settings says the paired host does not let this machine turn it on, and what allows it, before any tap',
       ['pairing', 'fleet-serve pair --agents on scratch'], [shut?.remote_switch, shut?.remote_cmd]);

    // ON with the pairing's permission off: the box checked the passkey and forwarded it; the
    // agent's host refused it. Both chains have the refusal, and the agent's says where the
    // passkey was checked.
    const off1 = await flipThere(true, await touch());
    is('ON without the pairing\'s permission is refused AT THE AGENT\'S HOST, naming the command, run there', [403, 'agents', 'fleet-serve pair --agents on scratch', 'billing-svc', 'null'],
       [off1.status, off1.json?.needs, off1.json?.cmd, off1.json?.host, switchThere()]);
    const ahRefused = rowsOf(ah).filter(r => r.result === 'refused');
    is('...audited there: via the proxy, from the box, with the passkey checked on the box', [1, 'proxy', 'scratch', 'passkey@scratch'],
       [ahRefused.length, ahRefused[0]?.via, ahRefused[0]?.origin_host, ahRefused[0]?.confirmed]);
    const boxRefused = rowsOf(box).filter(r => r.result === 'refused');
    is('...and on the box, with its own row', [1, 'proxy', 'billing-svc', `passkey:approve-signin ${idS}`], [boxRefused.length, boxRefused[0]?.via, boxRefused[0]?.host, boxRefused[0]?.confirmed]);

    // The owner allows it, on the agent's host.
    agentsThere('on');
    is('with the permission on there, Settings offers the switch', 'allowed', (await listed())?.remote_switch);

    // ON with no fresh passkey: refused on the box and never sent. Asked with the permission ON,
    // so the box's check is the only thing between the request and the switch.
    const ahBefore = rowsOf(ah).length;
    const bare = await flipThere(true);
    is('ON with no fresh passkey is refused at the box: 400, needs passkey', [400, 'passkey', 'null'], [bare.status, bare.json?.needs, switchThere()]);
    const forgedA = await flipThere(true, JSON.stringify({ ...JSON.parse(await touch()), signature: b64u(crypto.randomBytes(64)) }));
    is('...and so is a tampered assertion', [400, 'null'], [forgedA.status, switchThere()]);
    is('...and neither was forwarded: the agent\'s host has no row for them', ahBefore, rowsOf(ah).length);
    is('...while the box audited both', 2, rowsOf(box).filter(r => r.result === 'refused' && !r.confirmed).length);

    // A forged, unsigned or wrongly-addressed hop, with the permission on: nothing but the
    // signature and who it is from stands between it and the switch.
    const hopBody = { id: idS, on: true, passkey: { checked: true, client: 'phone' } };
    const unsignedHop = await request(ah.base, 'POST', '/api/connect/signin-switch', { body: hopBody });
    is('an unsigned hop is refused', [true, 'null'], [[401, 403].includes(unsignedHop.status), switchThere()]);
    const forgedHop = await request(ah.base, 'POST', '/api/connect/signin-switch', { body: hopBody, headers: { 'x-fleet-pair': peerBox.id, 'x-fleet-on-behalf': 'phone',
      'x-fleet-pair-ts': String(Math.floor(Date.now() / 1000)), 'x-fleet-pair-nonce': b64u(crypto.randomBytes(18)), 'x-fleet-pair-sig': crypto.randomBytes(32).toString('hex') } });
    is('a hop with a forged signature is refused', [401, 'null'], [forgedHop.status, switchThere()]);
    const agentHop = await P.peerRequest(peerBox, { method: 'POST', pathq: '/api/connect/signin-switch', body: hopBody, onBehalf: 'agent:cf-personal-scratch/playground', timeout: 15000 });
    is('a signed hop on behalf of a session\'s fleet tools is refused', [403, 'null'], [agentHop.status, switchThere()]);
    const noClaim = await P.peerRequest(peerBox, { method: 'POST', pathq: '/api/connect/signin-switch', body: { id: idS, on: true }, onBehalf: 'phone', timeout: 15000 });
    is('a signed ON that does not say a passkey was touched for it is refused there too', [403, 'passkey', 'null'], [noClaim.status, noClaim.json?.needs, switchThere()]);
    const ownerHop = await phone.api(box.base, 'POST', '/api/connect/signin-switch', { id: idS, on: true });
    is('the hop\'s route is for a paired host only, not the signed-in owner', [403, 'null'], [ownerHop.status, switchThere()]);

    // ON with a fresh passkey and the permission: on, at the agent's host.
    const on1 = await flipThere(true, await touch());
    const stored = json(tfAh)?.tokens.find(t => t.id === idS)?.approve_signin;
    is('ON with a fresh passkey and the permission turns it on at the agent\'s host', [200, true, true, true],
       [on1.status, on1.json?.approve_signin?.on, stored?.on, /^passkey@scratch\//.test(stored?.by || '')]);
    const ahRan = rowsOf(ah).filter(r => r.result === 'ran'), boxRan = rowsOf(box).filter(r => r.result === 'ran');
    is('...audited there via the proxy, from the box, with the passkey checked on the box', [1, 'proxy', 'scratch', 'passkey@scratch'],
       [ahRan.length, ahRan[0]?.via, ahRan[0]?.origin_host, ahRan[0]?.confirmed]);
    is('...and on the box', [1, 'proxy', 'billing-svc', `passkey:approve-signin ${idS}`], [boxRan.length, boxRan[0]?.via, boxRan[0]?.host, boxRan[0]?.confirmed]);
    is('...and Settings on the box shows it on', true, (await listed())?.approve_signin?.on);

    // OFF takes no passkey, and not the permission either.
    agentsThere('off');
    const off2 = await flipThere(false);
    is('OFF crosses with no passkey, and with the permission off', [200, false, 'false'], [off2.status, off2.json?.approve_signin?.on, switchThere()]);
    const ahOff = rowsOf(ah).filter(r => r.result === 'ran' && !r.confirmed);
    is('...audited at both ends', [1, 'proxy', 1], [ahOff.length, ahOff[0]?.via, rowsOf(box).filter(r => r.result === 'ran' && !r.confirmed).length]);
    is('a host this machine is not paired with is 404', 404, (await phone.api(box.base, 'POST', SW, { id: idS, on: false, host: 'no-such' })).status);
    }

    // base_url through the box: no trailing '/' from an origin typed with one, and a doubled
    // slash after /host/<key> forwarded as a single one.
    const box0 = json(box.config);
    fs.writeFileSync(box.config, JSON.stringify({ ...box0, origins: [`${box.origin}/`, box.origin] }));
    const xV = await connected(phone, box.base, { host: 'billing-svc', sock: 'cf-personal-acme-web', session: 'api-fix' });
    fs.writeFileSync(box.config, JSON.stringify(box0));
    is('through the box, base_url never ends in "/" either', `${box.origin}/host/billing-svc`, xV.base_url);
    const tokV = xV.access_token || '';
    const differV = await slashes(box.base, '/host/billing-svc', [['GET', 'api/connect/agent', tokV], ['GET', 'api/connect/agent', ''],
      ['GET', 'api/connect/turns/t_missing', tokV], ['GET', 'api/connect/nope', tokV]]);
    const delV = await raw(box.base, 'DELETE', '/host/billing-svc//api/connect/token', bearer(tokV));
    is('through the box, a doubled slash after /host/<key> is forwarded as one, and a sign-out through it lands', [[], 204, [401, 'auth_revoked']],
       [differV, delV.status, err(await via(tokV))]);

    // The paired host gone: retryable, and not a reason for the app to drop its token.
    const tok3 = (await connected(phone, box.base, { host: 'billing-svc', sock: 'cf-personal-acme-web', session: 'api-fix' })).access_token;
    ah.kid.kill('SIGTERM'); await until(() => ah.kid.exitCode !== null || ah.kid.signalCode !== null, 5000);
    const off = await via(tok3);
    is('the agent\'s host offline is 503 agent_offline, retryable', [503, 'agent_offline', true], [off.status, off.json?.error?.code, off.json?.error?.retryable]);
    // ...and a sign-in switch flipped there from the box says so, never as a 401 that would lock the phone.
    const idOff = idOf(tok3);
    const offSw = await phone.api(box.base, 'POST', '/api/connect/apps/approve-signin', { id: idOff, on: false, host: 'billing-svc' });
    is('a switch flipped on a host that does not answer is 502, saying so', [502, true, true], [offSw.status, offSw.json?.unreached, /did not answer/.test(offSw.json?.text || '')]);
    is('...and the box audits it', true, read(box.env.GHOSTFLEET_SERVE_AUDIT).split('\n').some(l => l.includes('"connect_signin_switch"') && l.includes(idOff) && l.includes('"refused"')));
  } else throw new Error(`unknown connect check '${mode}'`);
} catch (e) { console.error(`connect-check: ${e.name}: ${e.message}`); bad = true; }
finally {
  for (const k of kids) { try { k.kill('SIGTERM'); } catch {} }
  for (const s of socks) { try { tmux(s, 'kill-server'); } catch {} }
  await sleep(300);
  for (const k of kids) if (k.exitCode === null && k.signalCode === null) { try { k.kill('SIGKILL'); } catch {} }
  console.log(rows.join('\n'));
  rmDir(T);
}
process.exitCode = bad ? 1 : 0;
