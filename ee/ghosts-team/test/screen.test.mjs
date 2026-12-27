// Claude Code's own sign-in screen through a space's gate (space/screen.mjs), on a real tmux with a
// stand-in for `claude` that shows a menu, takes a key and then a line.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createGate } from '../space/gate.mjs';
import { createScreen, KEYS } from '../space/screen.mjs';

const TOKEN = 'd'.repeat(64), KEY = 'sk-stand-in-0123456789';
const ADDRESS = `https://claude.ai/oauth/authorize?z-${'A'.repeat(43)}`;
let d, server, base, screen; const printed = [];
for (const k of ['log', 'error', 'warn', 'info']) { const was = console[k]; console[k] = (...a) => { printed.push(a.map(String).join(' ')); was(...a); }; }
const call = async (method, p, body, token = TOKEN) => {
  const r = await fetch(base + p, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
};
const until = async (fn) => { for (let i = 0; i < 80; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timed out'); };
const shows = (text) => until(async () => { const { json } = await call('GET', '/gate/screen'); return json.lines?.join('\n').includes(text) ? json : null; });

before(async () => {
  d = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-scr-'));
  fs.writeFileSync(path.join(d, 'claude'), `#!/bin/sh
echo "$@" >> '${d}/args'
echo ' Select login method:'; echo ' 1. Claude account'; echo ' 2. Console account'
read -r pick; echo "picked [$pick]"
echo 'Other address: https://evil.example/oauth/authorize?z-x'
echo '${ADDRESS}'
printf 'Paste code here if prompted > '; read -r code; echo "got $code"; echo "$code" > '${d}/typed'
sleep 60
`, { mode: 0o755 });
  const env = { ...process.env, TMUX_TMPDIR: d }; delete env.TMUX;
  screen = createScreen({ home: d, env, claude: path.join(d, 'claude'), idleMs: 1500 });
  const gate = createGate({ token: TOKEN, upstreamPort: () => 1, screen, home: d });
  server = http.createServer((q, s) => gate.handle(q, s)); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await screen.close(); server.close(); fs.rmSync(d, { recursive: true, force: true }); });

test('a person signs in on Claude Code\'s own menu: they see it, press a key, type a line, and only Anthropic\'s address is a link', async () => {
  assert.deepEqual((await call('GET', '/gate/screen')).json, { state: 'closed' });
  assert.equal((await call('POST', '/gate/screen/open', {})).json.state, 'open');
  let s = await shows('2. Console account');
  assert.equal(s.link, undefined);
  await call('POST', '/gate/screen/open', {});
  assert.equal(fs.readFileSync(path.join(d, 'args'), 'utf8'), '/login\n', 'opened twice it is the same one, and it is told what to show');
  await call('POST', '/gate/screen/type', { text: '2' });
  await call('POST', '/gate/screen/type', { key: 'enter' });
  s = await shows('Paste code here'); assert.ok(s.lines.join('\n').includes('picked [2]')); assert.equal(s.link, ADDRESS);
  await call('POST', '/gate/screen/type', { text: 'Enter' });
  await call('POST', '/gate/screen/type', { text: `${KEY}; $(touch ${d}/ran) -X` });
  await call('POST', '/gate/screen/type', { key: 'enter' });
  await until(() => fs.existsSync(path.join(d, 'typed')) && fs.readFileSync(path.join(d, 'typed'), 'utf8'));
  assert.equal(fs.readFileSync(path.join(d, 'typed'), 'utf8'), `Enter${KEY}; $(touch ${d}/ran) -X\n`, 'typed as it is: no word of it is a key, and nobody\'s shell reads it');
  assert.equal(fs.existsSync(path.join(d, 'ran')), false);
});

test('it takes one line or one of its keys, and nothing it refuses is repeated', async () => {
  for (const b of [{}, { text: 'a', key: 'enter' }, { key: 'C-c' }, { key: 'constructor' }, { text: '' }, { text: `${KEY}\nrm` }, { text: `${KEY}\u001b[A` }, { text: 'x'.repeat(4097) }, { text: 5 }]) {
    const r = await call('POST', '/gate/screen/type', b);
    assert.equal(r.status, 400, JSON.stringify(b).slice(0, 40)); assert.ok(!JSON.stringify(r.json).includes('sk-'));
  }
  assert.ok(Object.keys(KEYS).length < 12);
  assert.equal((await call('GET', '/gate/screen/open')).status, 405);
  assert.equal((await call('POST', '/gate/screen/run', {})).status, 404);
  assert.equal((await call('GET', '/gate/screen', undefined, 'e'.repeat(64))).status, 401);
  assert.ok(!printed.join('\n').includes('sk-'), 'and none of it is printed, which is a space\'s log');
});

test('it ends when it is closed, and by itself when nobody looks at it', async () => {
  const there = () => { try { execFileSync('tmux', ['-L', 'ghost-screen', 'has-session'], { env: { ...process.env, TMUX: '', TMUX_TMPDIR: d }, stdio: 'ignore' }); return true; } catch { return false; } };
  assert.equal(there(), true);
  assert.deepEqual((await call('POST', '/gate/screen/close', {})).json, { state: 'closed' }); assert.equal(there(), false);
  await call('POST', '/gate/screen/open', {}); assert.equal(there(), true);
  await until(() => !there());
  assert.deepEqual((await call('POST', '/gate/screen/type', { text: 'x' })).json, { state: 'closed' });
});
