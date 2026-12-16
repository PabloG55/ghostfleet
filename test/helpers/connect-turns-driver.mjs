// test/helpers/connect-turns-driver.mjs — lib/connect-turns.mjs behind a real HTTP port, for the
// suite's "connected apps: turns queue and reply" group, and the few store writes its rows need.
//
// The server is the dispatcher bin/fleet-serve.mjs puts in front of these handlers, cut down to
// what the turn routes use, plus the photo route a turn's attachments come from (lib/connect-media.mjs): the bearer checked by the real lib/connect-auth.mjs (no token, 401
// auth_revoked), the route matched, the body read, and a request that goes away aborting its
// long-poll. Everything after that is the module's own code, unchanged. It runs under the
// suite's scratch HOME and GHOSTFLEET_CONNECT_DIR, so the projects it resolves and the tokens
// it checks are the group's and nobody else's.
//
//   serve <port file>                        listen on 127.0.0.1:0, write the port when ready
//   client <id> <name> <tool,tool,…>         register an app whose turns may use those tools
//   mint <client> <sock> <session> <profile> <token file>   a token for that session: the bearer
//                                            goes in the file (0600), the token id to stdout
//   revoke <token id>
//   seed <token id> <client> <sock> <session> <count> <minutes ago>
//                                            answered turns that old, as the hourly limit counts them
//   signin <token id> on|off                 the token's sign-in switch (docs/CONNECT.md §11), as the
//                                            desk sets it; prints what setSigninSwitch answered
//   tokens                                   the token rows as Settings lists them, as JSON
//   step <token id> <client> <sock> <session> <server> <redirect> <fleet dir>
//                                            a re-auth step already handed and started, as the
//                                            dispatcher and the prompt hook leave it (§7, §11):
//                                            the turn, its sign-in, its active entry, and the
//                                            session's .app mark and .armed record; the turn id to
//                                            stdout. For rows about the approver alone, with no
//                                            session behind it to run the step's prompt.
//   passes <turn id> <most> [gap ms]         the dispatcher's own passes (tick()), one at a time,
//                                            until the turns log says that turn's prompt was
//                                            approved: prints how many it took, or "none"
// With GHOSTFLEET_TEST_AUDIT set, `serve` appends each audit row the turns module hands
// fleet-serve's audit chain to that file, one JSON line each, so a row can read what it logged.
import './isolated.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib');
const auth = await import(path.join(LIB, 'connect-auth.mjs'));
const turns = await import(path.join(LIB, 'connect-turns.mjs'));
const media = await import(path.join(LIB, 'connect-media.mjs'));

const ROUTES = [
  ['POST', /^\/api\/connect\/turns$/, 'POST /api/connect/turns'],
  ['GET', /^\/api\/connect\/turns$/, 'GET /api/connect/turns'],
  ['GET', /^\/api\/connect\/turns\/([A-Za-z0-9_-]{1,64})$/, 'GET /api/connect/turns/:id'],
  ['POST', /^\/api\/connect\/mcp-auth$/, 'POST /api/connect/mcp-auth'],
  ['POST', /^\/api\/connect\/attachments$/, 'attachments'],
];
const fail = (status, code, message) => ({ status, json: { error: { code, message, retryable: false } } });

async function answer(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const here = ROUTES.filter(([, re]) => re.test(url.pathname));
  const route = here.find(([m]) => m === req.method);
  let r;
  if (!here.length) r = fail(404, 'bad_request', `no route ${url.pathname}`);
  else if (!route) r = fail(405, 'bad_request', `${url.pathname} takes ${here.map(([m]) => m).join(' or ')}`);
  else {
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const token = auth.checkAppToken(bearer);
    let body = {};
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = null; }
    }
    if (!token) r = fail(401, 'auth_revoked', 'that token is not live here');
    else if (body === null) r = fail(400, 'bad_request', 'the body is not JSON');
    else {
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      const id = route[1].exec(url.pathname)?.[1];
      if (route[2] === 'attachments') r = media.postAttachment({ body, token });
      else r = await turns.handlers[route[2]]({ method: req.method, path: url.pathname, params: id ? { id } : {},
        query: Object.fromEntries(url.searchParams), body, token, signal: ac.signal });
    }
  }
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(r.status, { 'content-type': 'application/json' });
  res.end(r.json == null ? '' : JSON.stringify(r.json));
}

const [cmd, ...a] = process.argv.slice(2);
switch (cmd) {
  case 'serve': {
    const sink = process.env.GHOSTFLEET_TEST_AUDIT;
    if (sink) turns.setAudit((row) => fs.appendFileSync(sink, JSON.stringify(row) + '\n'));
    const srv = http.createServer((req, res) => {
      answer(req, res).catch((e) => { try { res.writeHead(500); res.end(JSON.stringify({ error: { code: 'bad_request', message: String(e.message), retryable: false } })); } catch {} });
    });
    srv.listen(0, '127.0.0.1', () => fs.writeFileSync(a[0], String(srv.address().port)));
    process.on('SIGTERM', () => process.exit(0));
    break;
  }
  case 'client':
    auth.addClient({ id: a[0], name: a[1], redirect: 'http://localhost/callback',
      scope: { tools: String(a[2] || '').split(',').filter(Boolean) } });
    break;
  case 'mint': {
    const m = auth.mintToken({ client: a[0], agent: { sock: a[1], session: a[2], profile: a[3] } });
    fs.writeFileSync(a[4], m.token, { mode: 0o600 });
    console.log(m.id);
    break;
  }
  case 'revoke':
    auth.revokeToken(a[0]);
    break;
  case 'signin':
    console.log(JSON.stringify(auth.setSigninSwitch(a[0], a[1] === 'on', { by: 'test' })));
    break;
  case 'tokens':
    console.log(JSON.stringify(auth.listTokens()));
    break;
  case 'seed': {
    const [tid, client, sock, session, count, mins] = a;
    const dir = path.join(turns.turnsDir(), tid);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (let i = 0; i < Number(count); i++) {
      const at = Date.now() - Number(mins) * 60000 - i * 1000;
      const id = `t_${at.toString(36).padStart(9, '0')}${crypto.randomBytes(8).toString('hex')}`;
      fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, token: tid, client, agent: { sock, session, profile: '' },
        client_msg_id: `seed-${i}-${at}`, text: `seeded ${i}`, context: null, state: 'answered', created: at,
        created_at: new Date(at).toISOString(), reply: { text: 'ok', created_at: new Date(at).toISOString() } }) + '\n', { mode: 0o600 });
    }
    break;
  }
  case 'step': {
    const [tid, client, sock, session, server, redirect, fleetDir] = a;
    const dir = path.join(turns.turnsDir(), tid), now = Date.now();
    const id = `t_${now.toString(36).padStart(9, '0')}${crypto.randomBytes(8).toString('hex')}`;
    const aid = `a_${crypto.randomBytes(16).toString('hex')}`;
    fs.mkdirSync(path.join(turns.turnsDir(), 'active'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, `${id}.auth.json`), JSON.stringify({ id: aid, server, expires: now + 600000 }) + '\n', { mode: 0o600 });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, token: tid, client, agent: { sock, session, profile: '' },
      client_msg_id: `step-${now}`, text: 'a turn that needed a sign-in', context: null, state: 'queued', created: now,
      created_at: new Date(now).toISOString(), auth_used: [aid], step: { auth: aid, server, at: now, redirect }, handed: now }) + '\n', { mode: 0o600 });
    fs.writeFileSync(path.join(dir, `${id}.handed`), '', { mode: 0o600 });
    fs.writeFileSync(path.join(turns.turnsDir(), 'active', id), tid + '\n', { mode: 0o600 });
    const mark = path.join(fleetDir, `${sock}.${session}.app`);
    fs.mkdirSync(fleetDir, { recursive: true });
    fs.writeFileSync(mark, JSON.stringify({ client, turn: id, kind: 'auth', auth: aid, dir,
      allow: { tools: [`mcp__${server}__complete_authentication`], deny: [], read: [], skills: [] } }) + '\n');
    fs.writeFileSync(`${mark}.armed`, ['0', id, dir, `auth:${aid}`].join('\x1f') + '\n');
    console.log(id);
    break;
  }
  case 'passes': {
    const [id, most, gap] = [a[0], Number(a[1]) || 1, Number(a[2]) || 0];
    const log = path.join(turns.turnsDir(), 'log');
    const said = () => { try { return fs.readFileSync(log, 'utf8').split('\n').some(l => l.includes(` turn=${id} `) && / approved .*'s sign-in prompt /.test(l)); } catch { return false; } };
    let n = 0;
    for (; n < most && !said(); n++) {
      if (n && gap) await new Promise(r => setTimeout(r, gap));
      await turns.tick();
    }
    console.log(said() ? String(n) : 'none');
    break;
  }
  default:
    console.error('usage: connect-turns-driver.mjs serve|client|mint|revoke|seed|signin|tokens|step|passes …');
    process.exit(2);
}
