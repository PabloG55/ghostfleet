// Connect Claude (docs/ghosts-team.md §6): a person's own Claude subscription, signed in from the
// browser. The container half is ee/ghosts-team/space/login.mjs, run here for real in a tmux pane
// against a stub claude (ee/ghosts-team/test/stub-claude) that prints the screen Claude Code
// 2.1.336 prints and ECHOES what is typed, as the real prompt does.
//
// THE SENTINEL ROW pastes a code made up for the run through the Team server's own route, sees
// the stub receive it (by its sha256) and sign in, and then looks for the code everywhere it must
// not be: every file the run wrote, every answer the server gave, everything the server printed,
// and the audit log. No assertion here prints the code, the half before its '#', or any line
// that could hold them: a failure names the file or the source, never the value.
//
// THE SCREEN'S FLOW (web/src/connect-claude.jsx claudeLogin) is lifted out of the file that ships
// and driven against the same routes: it is what the Settings sheet and the first run's second
// step both run, so the reconnect row proves the Settings sheet still does its job after the
// stepper took the same flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLogin, signInAddress } from '../../ghosts-team/space/login.mjs';
import { spacesServer, filesUnder } from './helpers/spaces-rig.mjs';
import { killTmux, reapTmux } from '../../../test/helpers/reap.mjs';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const STUB = here('../../ghosts-team/test/stub-claude');
const SHIM = here('./helpers/tmux-record');
const REAL_TMUX = (() => { try { return execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim(); } catch { return ''; } })();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sentinel = () => `gfwsentinel${crypto.randomBytes(12).toString('hex')}#${crypto.randomBytes(12).toString('hex')}`;
const wait = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise(r => setTimeout(r, 100)); } };

// A private tmux namespace inside whichever one this run was given (test/run.sh gives each run
// its own TMUX_TMPDIR), short enough for a socket path on macOS.
function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gfw-connect-'));
  const tmuxDir = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || '/tmp', 'gfl-'));
  // ONE hook, in this order, because node runs t.after hooks first registered first: removing
  // the directory in a hook of its own ran before the later l.close(), whose kill-server then
  // found no socket, and every run left one tmux server nothing could reach again.
  const closers = [];
  reapTmux(tmuxDir);
  t.after(async () => {
    for (const close of closers) await close();
    killTmux(tmuxDir);      // and whatever the server process's own sign-ins left open
    fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(tmuxDir, { recursive: true, force: true });
  });
  const record = path.join(root, 'stub-record'), tmuxLog = path.join(root, 'tmux-log');
  fs.writeFileSync(record, ''); fs.writeFileSync(tmuxLog, '');
  return { root, tmuxDir, record, tmuxLog, closers,
    received: () => fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse),
    tmuxCalls: () => fs.readFileSync(tmuxLog, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) };
}
function login(t, s, stubEnv = {}, over = {}) {
  const home = path.join(s.root, 'home'); fs.mkdirSync(home, { recursive: true });
  const l = createLogin({ home, claude: STUB, tmux: SHIM, pollMs: 100, startWaitMs: 5000, clearAfterMs: 200, checkTimeoutMs: 15000,
    env: { PATH: process.env.PATH, TMUX_TMPDIR: s.tmuxDir, LANG: 'C.UTF-8', STUB_CLAUDE_RECORD: s.record, TEST_TMUX_LOG: s.tmuxLog, TEST_REAL_TMUX: REAL_TMUX, ...stubEnv }, ...over });
  s.closers.push(() => l.close());
  return { l, home };
}
// One top-level function of a shipped file, as spaces-client.test.mjs lifts them: up to the first
// line that is a lone `}`. `export` is dropped.
function lift(file, name) {
  const f = fs.readFileSync(here(file), 'utf8').match(new RegExp(`^(?:export )?function ${name}\\([^]*?^}$`, 'm'));
  assert.ok(f, `${name} is defined at the top level of ${file}`);
  return f[0].replace(/^export /, '');
}
// After the code was typed: no read of the pane, and the history cleared.
function typedThenCleared(calls) {
  const sub = (c) => c.find(a => ['capture-pane', 'send-keys', 'clear-history', 'new-session', 'kill-server', 'has-session'].includes(a));
  const typed = calls.findIndex(c => sub(c) === 'send-keys' && c.includes('-l'));
  assert.ok(typed > 0, 'the code was typed');
  const after = calls.slice(typed + 1).map(sub);
  assert.ok(!after.includes('capture-pane'), 'the pane was read after the code was typed');
  assert.deepEqual(after.slice(0, 3), ['send-keys', 'send-keys', 'clear-history'], 'Enter, Ctrl-U, then the history cleared');
  assert.deepEqual(calls[typed + 1].slice(-1), ['Enter']);
  assert.deepEqual(calls[typed + 2].slice(-1), ['C-u']);
  assert.equal(calls.slice(0, typed).map(sub).at(-1), 'capture-pane', 'the last read was before the code');
}

test('the sign-in address: the measured 2.1.336 screen and the long form pass; anything else is unexpected', () => {
  const measured = fs.readFileSync(here('./fixtures/claude-auth-login-2.1.336.txt'), 'utf8');
  assert.deepEqual(signInAddress(measured), { url: `https://claude.ai/oauth/authorize?z-${'a'.repeat(43)}`, state: null });
  const long = 'https://claude.com/cai/oauth/authorize?code=true&response_type=code&code_challenge=abc&code_challenge_method=S256&state=xyz';
  assert.deepEqual(signInAddress(`visit:\n${long}\nPaste code here if prompted >`), { url: long, state: 'xyz' });
  const swap = (u) => measured.replace(/^https:\/\/\S+/m, u);
  for (const bad of ['https://claude.ai.evil.example/oauth/authorize?z-' + 'a'.repeat(43), 'http://claude.ai/oauth/authorize?z-' + 'a'.repeat(43),
    'https://claude.ai:8443/oauth/authorize?z-' + 'a'.repeat(43), 'https://x@claude.ai/oauth/authorize?z-' + 'a'.repeat(43),
    'https://claude.ai/login?z-' + 'a'.repeat(43), 'https://claude.ai/oauth/authorize?z-' + 'a'.repeat(43) + '&redirect_uri=https://evil.example',
    'https://claude.ai/oauth/authorize', 'https://claude.ai/oauth/authorize?z-' + 'a'.repeat(43) + '#frag'])
    assert.equal(signInAddress(swap(bad)), null, bad);
  assert.equal(signInAddress(measured.replace('Paste code here if prompted >', '')), null, 'no prompt, no address');
});

test('end to end through the Team routes: the code reaches Claude, and nothing else ever holds it', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s0 = scratch(t);
  const s = await spacesServer(t, { env: { TEST_STUB_CLAUDE: STUB, TEST_SPACE_HOMES: path.join(s0.root, 'spaces'), TEST_TMUX_TMPDIR: s0.tmuxDir,
    STUB_CLAUDE_RECORD: s0.record, TEST_LOGIN_TMUX: SHIM, TEST_TMUX_LOG: s0.tmuxLog, TEST_REAL_TMUX: REAL_TMUX } });
  const admin = (await s.firstAdmin()).login;
  const sam = (await s.join((await s.invite(admin, 'Sam Rivera')).token, 'Sam Rivera')).login;

  const idle = await s.call('GET', '/api/space/login/status', undefined, sam);
  assert.deepEqual(idle.body, { state: 'idle' });
  const start = await s.call('POST', '/api/space/login/start', {}, sam);
  assert.equal(start.status, 200, start.text);
  assert.equal(start.body.state, 'waiting-code');
  assert.match(start.body.url, /^https:\/\/claude\.ai\/oauth\/authorize\?z-[A-Za-z0-9_-]{43}$/);

  const CODE = sentinel();
  const typed = await s.call('POST', '/api/space/login/code', { code: CODE }, sam);
  assert.equal(typed.status, 200);
  assert.ok(['checking', 'connected'].includes(typed.body.state), `state ${typed.body.state}`);
  const done = await wait(async () => { const r = await s.call('GET', '/api/space/login/status', undefined, sam); return r.body.state !== 'checking' && r; });
  assert.deepEqual(done.body, { state: 'connected', account: 'sam@acme.example' });

  // It arrived: the stub saw exactly this code, once.
  assert.deepEqual(s0.received().map(r => r.sha256), [sha(CODE)]);
  typedThenCleared(s0.tmuxCalls());
  // And it is nowhere else.
  const forms = [CODE, CODE.split('#')[0], CODE.split('#')[1], Buffer.from(CODE).toString('base64'), encodeURIComponent(CODE)];
  const scanned = [];
  for (const root of [s.root, s0.root, s0.tmuxDir]) for (const [f, bytes] of filesUnder(root)) {
    scanned.push(f);
    for (const v of forms) assert.ok(!bytes.includes(v), `${path.basename(f)} holds the code`);
  }
  assert.ok(scanned.some(f => f.endsWith('activity.jsonl')) && scanned.some(f => f.endsWith('.claude.json')), 'the scan reached the audit log and the account file');
  for (const [i, a] of s.answers.entries()) for (const v of forms) assert.ok(!a.includes(v), `answer #${i} holds the code`);
  for (const v of forms) assert.ok(!s.log().includes(v), 'the server printed the code');
  const rows = s.activity().filter(r => r.verb === 'claude_login');
  assert.deepEqual(rows.map(r => r.subject), ['start', 'code']);
  assert.equal(rows[1].output, 'login code relayed');
  // The pane went with the sign-in: no server answers on its socket (tmux may leave the file).
  const serverUp = () => { try { execFileSync(REAL_TMUX, ['-u', '-L', 'ghost-login', 'list-sessions'], { env: { ...process.env, TMUX_TMPDIR: s0.tmuxDir }, stdio: 'ignore' }); return true; } catch { return false; } };
  assert.equal(await wait(() => !serverUp(), 5000), true, 'the login tmux server is gone');

  // Someone else's session never saw any of it.
  const other = await s.call('GET', '/api/space/login/status', undefined, admin);
  assert.deepEqual(other.body, { state: 'idle' });
});

test('a pane that offers any other address is "unexpected", and nothing is typed into it', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l } = login(t, s, { STUB_CLAUDE_URL: `https://claude.ai.evil.example/oauth/authorize?z-${'b'.repeat(43)}` });
  const r = await l.start();
  assert.equal(r.state, 'failed');
  assert.match(r.error, /unexpected/);
  assert.equal(r.url, undefined);
  const after = await l.code(sentinel());
  assert.equal(after.state, 'failed');
  assert.deepEqual(s.received(), []);
  assert.ok(!s.tmuxCalls().some(c => c.includes('send-keys')), 'nothing was typed');
});

test('the long form: a code for another sign-in is refused before it is typed; the right one connects', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l, home } = login(t, s, { STUB_CLAUDE_FORM: 'long' });
  const r = await l.start();
  assert.equal(r.state, 'waiting-code');
  const state = new URL(r.url).searchParams.get('state');
  assert.ok(state);
  const wrong = await l.code(`abc#${'z'.repeat(state.length)}`);
  assert.equal(wrong.state, 'waiting-code');
  assert.match(wrong.error, /another sign-in/);
  assert.equal((await l.code('no-hash-in-it')).state, 'waiting-code');
  assert.deepEqual(s.received(), [], 'nothing reached Claude');
  const CODE = `${crypto.randomBytes(16).toString('hex')}#${state}`;
  assert.equal((await l.code(CODE)).state, 'checking');
  const done = await wait(async () => { const v = await l.status(); return v.state !== 'checking' && v; });
  assert.deepEqual(done, { state: 'connected', account: 'sam@acme.example' });
  assert.deepEqual(s.received().map(x => x.sha256), [sha(CODE)]);
  typedThenCleared(s.tmuxCalls());
  assert.ok(fs.existsSync(path.join(home, '.claude', '.credentials.json')));
});

test('a code Claude refuses ends in failed, with a way forward', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l } = login(t, s, { STUB_CLAUDE_REJECT: '1' });
  assert.equal((await l.start()).state, 'waiting-code');
  assert.equal((await l.code(sentinel())).state, 'checking');
  const done = await wait(async () => { const v = await l.status(); return v.state !== 'checking' && v; });
  assert.equal(done.state, 'failed');
  assert.match(done.error, /did not accept that code/);
  assert.equal(s.received().length, 1);
  // And it can start over.
  assert.equal((await l.start()).state, 'waiting-code');
});

// tmux can miss that its program ended. The pane is dead then and has no exit status, however long one waits,
// and a right code read as refused: 5 of 36 sign-ins at once on a busy machine.
function missedEnd(t, s, stubEnv = {}, onKick = () => {}) {
  const missed = path.join(s.root, 'no-status'), kicks = [];
  fs.writeFileSync(missed, '');
  const { l, home } = login(t, s, { TEST_TMUX_NO_STATUS: missed, ...stubEnv }, { kill: (pid, sig) => { kicks.push([pid, sig]); process.kill(pid, sig); onKick(missed); } });
  return { l, home, missed, kicks };
}

test('a right code whose end tmux missed: tmux is told to look again, and it is connected', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l, kicks } = missedEnd(t, s, {}, (missed) => fs.rmSync(missed, { force: true }));
  assert.equal((await l.start()).state, 'waiting-code');
  assert.equal((await l.code(sentinel())).state, 'checking');
  assert.deepEqual(await settled(l), { state: 'connected', account: 'sam@acme.example' });
  assert.equal(kicks.length, 1, 'once was enough');
});

test('...a refused one is still refused', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l } = missedEnd(t, s, { STUB_CLAUDE_REJECT: '1' }, (missed) => fs.rmSync(missed, { force: true }));
  assert.equal((await l.start()).state, 'waiting-code');
  await l.code(sentinel());
  assert.match((await settled(l)).error, /did not accept that code/);
});

test('...and an end that is never told is not a refusal', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l, missed, kicks } = missedEnd(t, s);
  assert.equal((await l.start()).state, 'waiting-code');
  await l.code(sentinel());
  const v = await settled(l);
  assert.equal(v.state, 'failed'); assert.equal(v.error, 'Claude did not finish signing in. Start again.');
  assert.ok(kicks.length >= 1);
  // A pid that cannot be a tmux server's gets no signal: 0 is this whole process group, 1 the machine's first.
  for (const pid of ['0', '1', '-7', 'x']) {
    fs.writeFileSync(missed, pid); kicks.length = 0;
    assert.equal((await l.start()).state, 'waiting-code');
    await l.code(sentinel());
    assert.match((await settled(l)).error, /did not finish signing in/);
    assert.deepEqual(kicks, [], `a signal to ${pid}`);
  }
});

test('the signal goes to the tmux server of this sign-in, and to no other', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t), env = { ...process.env, TMUX_TMPDIR: s.tmuxDir };
  const tmux = (...a) => execFileSync(REAL_TMUX, ['-u', ...a], { env, encoding: 'utf8' }).trim();
  tmux('-L', 'somebody-else', '-f', '/dev/null', 'new-session', '-d', '-s', 'work', 'sleep', '60');
  const other = Number(tmux('-L', 'somebody-else', 'display-message', '-p', '#{pid}'));
  const { l, kicks } = missedEnd(t, s);
  assert.equal((await l.start()).state, 'waiting-code');
  const own = Number(tmux('-L', 'ghost-login', 'display-message', '-p', '#{pid}'));
  assert.ok(own > 1 && other > 1 && own !== other);
  await l.code(sentinel());
  await settled(l);
  assert.ok(kicks.length >= 1);
  assert.deepEqual([...new Set(kicks.map(String))], [`${own},SIGCHLD`]);
});

// Somebody signed in before: a session ended on Anthropic's side, or another account wanted now.
function signedInAs(home, account) {
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: account } }));
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{"old":true}');
}
const settled = (l) => wait(async () => { const v = await l.status(); return v.state !== 'checking' && v; });

test('connecting again: a refused code is a failure, whoever was signed in before, and the older sign-in is said', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l, home } = login(t, s, { STUB_CLAUDE_REJECT: '1' }, { failedMs: 2500 });
  signedInAs(home, 'old@acme.example');
  assert.deepEqual(await l.status(), { state: 'connected', account: 'old@acme.example' });
  assert.equal((await l.start()).state, 'waiting-code');
  assert.equal((await l.code(sentinel())).state, 'checking');
  const v = await settled(l);
  assert.equal(v.state, 'failed'); assert.match(v.error, /did not accept that code/);
  assert.equal(v.signedIn, true, 'the older sign-in still stands, and is said beside the failure');
  assert.equal((await l.status()).state, 'failed', 'and the next to ask hears it too');
  assert.equal(fs.readFileSync(path.join(home, '.claude', '.credentials.json'), 'utf8'), '{"old":true}');
  assert.equal(await wait(async () => (await l.status()).state === 'connected', 6000), true, 'later it says again what is on disk');
});

test('connecting again: a right code is not cut off while Claude exchanges it', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l, home } = login(t, s, { STUB_CLAUDE_SLOW: '1500', STUB_CLAUDE_ACCOUNT: 'new@acme.example' });
  signedInAs(home, 'old@acme.example');
  assert.equal((await l.start()).state, 'waiting-code');
  assert.equal((await l.code(sentinel())).state, 'checking');
  assert.deepEqual(await settled(l), { state: 'connected', account: 'new@acme.example' });
  assert.doesNotMatch(fs.readFileSync(path.join(home, '.claude', '.credentials.json'), 'utf8'), /old/);
  typedThenCleared(s.tmuxCalls());
});

test('a status asked while a new sign-in starts does not answer for it', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l, home } = login(t, s, { STUB_CLAUDE_STATUS_SLOW: '600' });
  signedInAs(home, 'old@acme.example');
  const [, started] = await Promise.all([l.status(), l.start()]);
  assert.equal(started.state, 'waiting-code');
  assert.equal((await l.status()).state, 'waiting-code');
});

test('a sign-in nobody brings a code to ends by itself, and its tmux server with it', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l } = login(t, s, {}, { codeWaitMs: 400 });
  assert.equal((await l.start()).state, 'waiting-code');
  const up = () => { try { execFileSync(REAL_TMUX, ['-u', '-L', 'ghost-login', 'list-sessions'], { env: { ...process.env, TMUX_TMPDIR: s.tmuxDir }, stdio: 'ignore' }); return true; } catch { return false; } };
  assert.equal(up(), true, 'the pane is there while it waits');
  assert.equal(await wait(() => !up(), 5000), true, 'the login tmux server is gone');
  const v = await l.status();
  assert.equal(v.state, 'failed');
  assert.match(v.error, /No code arrived in time/);
});

test('closed while tmux was still starting: no server is left', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s = scratch(t);
  const { l } = login(t, s);
  const starting = l.start();
  await wait(() => s.tmuxCalls().some(c => c.includes('new-session')), 5000);
  await l.close();
  await starting;
  assert.throws(() => execFileSync(REAL_TMUX, ['-u', '-L', 'ghost-login', 'list-sessions'], { env: { ...process.env, TMUX_TMPDIR: s.tmuxDir }, stdio: 'ignore' }));
});

test('the Settings sheet still connects, and connects again: one flow, the one the first run uses too', { skip: !REAL_TMUX && 'no tmux' }, async (t) => {
  const s0 = scratch(t);
  const s = await spacesServer(t, { env: { TEST_STUB_CLAUDE: STUB, TEST_SPACE_HOMES: path.join(s0.root, 'spaces'), TEST_TMUX_TMPDIR: s0.tmuxDir,
    STUB_CLAUDE_RECORD: s0.record, TEST_LOGIN_TMUX: SHIM, TEST_TMUX_LOG: s0.tmuxLog, TEST_REAL_TMUX: REAL_TMUX } });
  const admin = (await s.firstAdmin()).login;
  const sam = (await s.join((await s.invite(admin, 'Sam Rivera')).token, 'Sam Rivera')).login;
  // The browser's api.js for these three: an answer over 399 is thrown with the server's words.
  const ok = (r) => { if (r.status >= 400) throw Object.assign(new Error(r.body?.text || `HTTP ${r.status}`), { body: r.body }); return r.body; };
  const api = {
    claudeStart: async () => ok(await s.call('POST', '/api/space/login/start', {}, sam)),
    claudeStatus: async () => ok(await s.call('GET', '/api/space/login/status', undefined, sam)),
    claudeCode: async (code) => ok(await s.call('POST', '/api/space/login/code', { code }, sam)),
  };
  const claudeLogin = new Function(`${lift('../web/src/connect-claude.jsx', 'claudeLogin')}\nreturn claudeLogin;`)();
  // One sheet opened from Settings: start, the address, the code, connected.
  async function sheet() {
    const views = [];
    const flow = claudeLogin(api, (v) => views.push(v), { every: 50, checkEvery: 50 });
    t.after(() => flow.stop());
    await flow.start();
    const open = flow.get();
    assert.equal(open.state, 'waiting-code', open.error);
    assert.match(open.url, /^https:\/\/claude\.ai\/oauth\/authorize\?z-[A-Za-z0-9_-]{43}$/);
    const CODE = sentinel();
    await flow.send(CODE);
    const end = await wait(() => ['connected', 'failed'].includes(flow.get().state) && flow.get());
    assert.equal(end.state, 'connected', end.error);
    assert.equal(end.account, 'sam@acme.example');
    assert.equal(end.codeError, '');
    assert.deepEqual([...new Set(views.map(v => v.state))], ['starting', 'waiting-code', 'checking', 'connected']);
    return { url: open.url, sha: sha(CODE) };
  }
  const first = await sheet();
  const me = await s.call('GET', '/api/me/space', undefined, sam);
  assert.equal(typeof me.body.onboarded, 'number', 'the first connect marks the account, so the stepper does not open by itself again');

  // Connect again, from the same sheet: a new sign-in, a new address, and connected again.
  const again = await sheet();
  assert.notEqual(again.url, first.url, 'a fresh sign-in, not the last one\'s address');
  assert.deepEqual(s0.received().map(r => r.sha256), [first.sha, again.sha], 'each code reached Claude once, in order');
  assert.deepEqual((await s.call('GET', '/api/space/login/status', undefined, sam)).body, { state: 'connected', account: 'sam@acme.example' });

  // And it is one flow: both screens draw it with the same component, and nothing else starts one.
  const web = here('../web/src');
  const jsx = (f) => fs.readFileSync(path.join(web, f), 'utf8');
  assert.match(jsx('connect-claude.jsx'), /export function ConnectClaude\([^]*?<ClaudeSteps /, 'the Settings sheet draws ClaudeSteps');
  assert.match(jsx('first-run.jsx'), /<ClaudeSteps /, 'the first run draws ClaudeSteps');
  const starters = fs.readdirSync(web, { recursive: true }).filter(f => /\.jsx?$/.test(f) && f !== 'api.js')
    .filter(f => /\bapi\.claude(Start|Code)\b|\bclaudeLogin\(/.test(jsx(f)));
  assert.deepEqual(starters, ['connect-claude.jsx'], 'a second copy of the sign-in flow');
});
