// The space's gate: the token or nothing, an allowlist, and a request fleet-serve's local trust
// accepts as it stands (bin/fleet-serve.mjs localRequest), carrying nothing the caller sent
// beyond the body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGate, createUsage } from '../space/gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const TOKEN = 'c'.repeat(64);
// fleet-serve's own list of the headers a browser on localhost sends, read from its source so
// this row follows it rather than a copy.
const DIRECT = (() => {
  const src = fs.readFileSync(path.join(ROOT, 'bin/fleet-serve.mjs'), 'utf8');
  const m = src.match(/const DIRECT_HEADERS = new Set\(\(([\s\S]*?)\)\.split/);
  return new Set(m[1].replace(/'\s*\+\s*'/g, '').replace(/'/g, '').trim().split(/\s+/));
})();

async function rig({ login = null, usage = null } = {}) {
  const seen = [];
  const up = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body, from: req.socket.remoteAddress });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'x=1' });
      res.end(JSON.stringify({ ok: true, url: req.url }));
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const upPort = up.address().port;
  const gate = createGate({ token: TOKEN, upstreamPort: () => upPort, login, usage });
  const srv = http.createServer((req, res) => gate.handle(req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const req = async (method, p, { token = TOKEN, body, headers = {} } = {}) => {
    const r = await fetch(base + p, { method, body, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...headers } });
    return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
  };
  return { req, seen, upPort, close: () => { srv.close(); up.close(); } };
}

test('no token, a wrong token, or a token of another length: 401, and nothing reaches fleet-serve', async () => {
  const r = await rig();
  try {
    for (const t of [null, 'd'.repeat(64), TOKEN.slice(1), TOKEN + 'c'])
      assert.equal((await r.req('GET', '/api/ghosts', { token: t })).status, 401, String(t));
    for (const h of [`Basic ${TOKEN}`, TOKEN, `Bearer  ${TOKEN}`])
      assert.equal((await r.req('GET', '/api/ghosts', { token: null, headers: { authorization: h } })).status, 401, h);
    assert.equal(r.seen.length, 0);
  } finally { r.close(); }
});

test('it refuses to start without a well-formed token', () => {
  for (const t of [undefined, '', 'x'.repeat(64), 'c'.repeat(63)]) assert.throws(() => createGate({ token: t, upstreamPort: () => 1 }));
});

test('what it forwards is a request fleet-serve\'s local trust accepts, with nothing of the caller\'s', async () => {
  const r = await rig();
  try {
    await r.req('GET', '/api/session?project=ghosts&session=g', { headers: { cookie: 'gfw=1', 'x-forwarded-for': '1.2.3.4', 'x-fleet-assertion': '{}' } });
    await r.req('POST', '/api/ghosts/start', { body: JSON.stringify({ ghost: 'g' }), headers: { origin: 'https://evil.example', cookie: 'gfw=1' } });
    assert.equal(r.seen.length, 2);
    for (const s of r.seen) {
      assert.equal(s.from, '127.0.0.1');
      assert.equal(s.headers.host, `localhost:${r.upPort}`);
      for (const h of Object.keys(s.headers)) assert.ok(DIRECT.has(h), `fleet-serve would refuse header ${h}`);
      for (const h of ['cookie', 'authorization', 'x-forwarded-for', 'x-fleet-assertion']) assert.equal(s.headers[h], undefined, h);
    }
    assert.equal(r.seen[1].headers.origin, `http://localhost:${r.upPort}`);
    assert.deepEqual(JSON.parse(r.seen[1].body), { ghost: 'g' });
  } finally { r.close(); }
});

test('only the Ghosts API goes through; the rest of fleet-serve is 404 from the gate', async () => {
  const r = await rig();
  try {
    for (const [m, p] of [['GET', '/api/projects'], ['POST', '/api/term/open'], ['GET', '/api/term/ws'], ['POST', '/api/connect/mint'],
      ['POST', '/api/settings'], ['GET', '/api/audit'], ['POST', '/api/pair/accept'], ['GET', '/'], ['GET', '/api/ghosts/../projects'],
      ['POST', '/api/ui-mode'], ['GET', '/api/ghosts/start'], ['POST', '/api/session']])
      assert.equal((await r.req(m, p, { body: m === 'POST' ? '{}' : undefined })).status, 404, `${m} ${p}`);
    assert.equal(r.seen.length, 0, JSON.stringify(r.seen.map((s) => s.url)));
  } finally { r.close(); }
});

test('/api/verb carries only a ghost\'s verbs, and only on the ghosts project', async () => {
  const r = await rig();
  try {
    const v = (tool, project) => r.req('POST', '/api/verb', { body: JSON.stringify({ tool, args: { project, session: 'g' } }) });
    assert.equal((await v('fleet_spawn', 'ghosts')).status, 403);
    assert.equal((await v('fleet_project_add', 'ghosts')).status, 403);
    assert.equal((await v('fleet_send', 'other')).status, 403);
    assert.equal((await v('fleet_send', undefined)).status, 403);
    assert.equal(r.seen.length, 0);
    assert.equal((await v('fleet_send', 'ghosts')).status, 200);
    assert.equal(r.seen.length, 1);
    assert.equal((await r.req('POST', '/api/attach?project=other&session=g&name=a.txt', { body: 'x', headers: { 'content-type': 'application/octet-stream' } })).status, 403);
    assert.equal(r.seen.length, 1);
  } finally { r.close(); }
});

test('the login code goes to login.code as a string, and the answer is only what login said', async () => {
  const got = [];
  const login = { start: async () => ({ state: 'waiting-code', url: 'https://claude.ai/oauth/authorize?z-x' }),
    code: async (c) => { got.push(c); return { state: 'checking' }; }, status: async () => ({ state: 'checking' }) };
  const r = await rig({ login });
  try {
    assert.deepEqual((await r.req('POST', '/gate/login/start', { body: '{}' })).json, { state: 'waiting-code', url: 'https://claude.ai/oauth/authorize?z-x' });
    const a = await r.req('POST', '/gate/login/code', { body: JSON.stringify({ code: 'SENTINEL-77' }) });
    assert.deepEqual(a.json, { state: 'checking' });
    assert.deepEqual(got, ['SENTINEL-77']);
    // A body that is not JSON fails without echoing it.
    const bad = await r.req('POST', '/gate/login/code', { body: 'SENTINEL-88 not json' });
    assert.equal(bad.status, 400);
    assert.equal(JSON.stringify(bad.json).includes('SENTINEL'), false);
    assert.equal((await r.req('GET', '/gate/login/status')).json.state, 'checking');
    assert.equal(r.seen.length, 0, 'a login step reached fleet-serve');
  } finally { r.close(); }
});

test('usage is numbers per UTC day and a time, and carries no word of any transcript', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-usage-'));
  try {
    const d = path.join(home, '.claude', 'projects', '-home-ghost-ghosts-x');
    fs.mkdirSync(d, { recursive: true });
    const line = (ts, text, u) => JSON.stringify({ timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text }], usage: u } });
    fs.writeFileSync(path.join(d, 's.jsonl'), [
      JSON.stringify({ timestamp: '2026-12-04T10:00:00Z', message: { role: 'user', content: 'SECRET-PLAN' } }),
      line('2026-12-04T10:00:05Z', 'SECRET-ANSWER', { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }),
      line('2026-12-05T23:59:59Z', 'more', { input_tokens: 1, output_tokens: 2 }),
      'not json "usage"',
    ].join('\n'));
    const u = await createUsage({ home })();
    assert.deepEqual(u, { days: { '2026-12-04': 115, '2026-12-05': 3 }, lastTurnAt: Math.floor(Date.parse('2026-12-05T23:59:59Z') / 1000) });
    assert.equal(JSON.stringify(u).includes('SECRET'), false);
    const r = await rig({ usage: createUsage({ home }) });
    try { assert.deepEqual((await r.req('GET', '/gate/usage')).json, u); } finally { r.close(); }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
