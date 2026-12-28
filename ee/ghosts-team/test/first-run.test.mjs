// A space completes Claude Code's first run itself (space/claude-first-run.mjs, run by entry.sh on
// every start). Without it, every `claude` in a fresh space stopped at the theme picker, logged in or
// not, and a ghost's session never reached its prompt: the screen showed fleet-companion's 30-second
// timeout with the picker's last line in it.
//
// THE REAL entry.sh RUNS HERE, its fixed paths (the volume, the image's home, the runtime) moved
// into a scratch folder, and with no gate token, so it stops where it refuses to start without one:
// after the home and the config, before fleet-serve and the gate. The stub claude reads the config
// the way Claude Code does and shows the picker or its prompt, so each row watches what a session
// would have met.
//   Watched red: the entry.sh line removed (the picker stays, both rows), the merge writing a fresh
// object instead of a merged one (the login, the MCP server and the theme go), and a JSON error
// written over (the unreadable file is replaced).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { completeFirstRun, signinFolder } from '../space/claude-first-run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const STUB = path.join(ROOT, 'ee/ghosts-team/test/stub-claude');
const ENTRY = fs.readFileSync(path.join(ROOT, 'ee/ghosts-team/space/entry.sh'), 'utf8');

function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-first-run-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), src = path.join(root, 'image-home');
  // The image's home as install.sh leaves it: the MCP server registered in the sessions' config.
  fs.mkdirSync(path.join(src, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(src, '.local/libexec/ghostfleet'), { recursive: true });
  fs.writeFileSync(path.join(src, '.claude/.claude.json'), JSON.stringify({
    mcpServers: { ghostfleet: { type: 'stdio', command: 'node', args: ['/home/ghost/.local/libexec/ghostfleet/mcp/fleet-mcp.mjs'] } },
    firstStartTime: '2026-12-01T00:00:00.000Z' }, null, 2));
  fs.mkdirSync(home, { mode: 0o755 });
  // entry.sh with its fixed paths moved here. Each must be found, or this row would run some
  // other script than the one that ships.
  let sh = ENTRY;
  for (const [from, to] of [[/^H=\/home\/ghost$/m, `H=${home}`], [/^SRC=\/opt\/ghostfleet-home$/m, `SRC=${src}`], [/\/opt\/ghostfleet\//g, `${ROOT}/`]]) {
    assert.match(sh, from, `entry.sh still has ${from}`);
    sh = sh.replace(from, to);
  }
  const code = sh.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
  assert.doesNotMatch(code, /\/opt\/|\/home\/ghost\b/, 'entry.sh reaches a path this row did not move');
  const script = path.join(root, 'entry.sh');
  fs.writeFileSync(script, sh, { mode: 0o755 });
  const cfg = path.join(home, '.claude/.claude.json');
  const env = { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8' };
  return {
    root, home, src, cfg,
    start: (extra = {}) => spawnSync('sh', [script], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 20000 }),
    claude: (...args) => spawnSync(STUB, args, { env: { ...env, STUB_CLAUDE_ONCE: '1', CLAUDE_CONFIG_DIR: path.join(home, '.claude') }, encoding: 'utf8', timeout: 10000 }).stdout,
    read: () => JSON.parse(fs.readFileSync(cfg, 'utf8')),
  };
}
const PICKER = /Syntax theme: Monokai Extended/;
const PROMPT = /^❯ $/m;

test("a fresh space's sessions reach their prompt: entry.sh completes Claude's first run and keeps what install.sh wrote", (t) => {
  const s = scratch(t);
  // What the image hands a new volume, read by a session as it stands: the picker.
  fs.cpSync(path.join(s.src, '.claude'), path.join(s.home, '.claude'), { recursive: true });
  assert.match(s.claude(), PICKER, 'the stub stops at the picker on the config the image ships');
  fs.rmSync(path.join(s.home, '.claude'), { recursive: true, force: true });

  const r = s.start();
  assert.equal(r.status, 1, 'it stops at the missing gate token, after the config');
  assert.match(r.stderr, /no GHOST_GATE_TOKEN/);
  assert.match(r.stdout, /space: home prepared/);
  const j = s.read();
  assert.equal(j.hasCompletedOnboarding, true);
  assert.equal(j.theme, 'dark');
  assert.deepEqual(j.projects, { [signinFolder(s.home)]: { hasTrustDialogAccepted: true } }, 'the folder of the sign-in screen, and no other, is trusted');
  assert.deepEqual(j.mcpServers, JSON.parse(fs.readFileSync(path.join(s.src, '.claude/.claude.json'), 'utf8')).mcpServers, 'the MCP server install.sh registered is kept');
  assert.equal(j.firstStartTime, '2026-12-01T00:00:00.000Z');
  assert.equal(fs.statSync(s.cfg).mode & 0o777, 0o600);
  const screen = s.claude();
  assert.doesNotMatch(screen, PICKER, 'no picker');
  assert.match(screen, PROMPT, 'a session reaches its prompt');
});

test('a later start keeps the login, a theme the person chose and every other key', (t) => {
  const s = scratch(t);
  assert.equal(s.start().status, 1);
  // Since then: signed in (as login.mjs's `claude auth login` leaves it, the stub's own files), a
  // theme picked in a session, a key of Claude's own; and the flag gone, as a space an older image
  // made has it, which is how the live space that stopped at the picker had it.
  const login = { emailAddress: 'sam@acme.example', accountUuid: '00000000-0000-4000-8000-000000000001' };
  fs.writeFileSync(path.join(s.home, '.claude/.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'stub-a', refreshToken: 'stub-r' } }), { mode: 0o600 });
  const before = { ...s.read(), oauthAccount: login, theme: 'light', numStartups: 7 };
  before.projects = { ...before.projects, '/home/ghost/ghosts/ana': { x: 1 } };
  delete before.hasCompletedOnboarding;
  fs.writeFileSync(s.cfg, JSON.stringify(before, null, 2), { mode: 0o600 });
  assert.match(s.claude(), PICKER, 'logged in, and still stopped at the picker');
  assert.equal(JSON.parse(s.claude('auth', 'status', '--json')).loggedIn, true);

  const r = s.start();
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /home prepared|runtime updated/, 'a later start of the same image prepares nothing');
  assert.deepEqual(s.read(), { ...before, hasCompletedOnboarding: true, projects: { ...before.projects, '/home/ghost/ghosts/ana': { x: 1 }, [signinFolder(s.home)]: { hasTrustDialogAccepted: true } } }, 'every key as it was, the flag added, the theme kept');
  assert.equal(JSON.parse(s.claude('auth', 'status', '--json')).loggedIn, true, 'still signed in');
  assert.match(s.claude(), PROMPT);
  // And a start after that changes nothing at all.
  const bytes = fs.readFileSync(s.cfg);
  s.start();
  assert.deepEqual(fs.readFileSync(s.cfg), bytes);
});

test('a config that is not JSON is left byte for byte, and the space still starts', (t) => {
  const s = scratch(t);
  assert.equal(s.start().status, 1);
  fs.writeFileSync(s.cfg, '{"oauthAccount": {"emailAddress": "sam@acme.example"', { mode: 0o600 });
  const r = s.start();
  assert.match(r.stderr, /not completed/);
  assert.match(r.stderr, /no GHOST_GATE_TOKEN/, 'it went on to the next step');
  assert.equal(fs.readFileSync(s.cfg, 'utf8'), '{"oauthAccount": {"emailAddress": "sam@acme.example"');
  fs.writeFileSync(s.cfg, '[]');
  assert.deepEqual(completeFirstRun(s.cfg), { changed: false, why: 'not a JSON object; left as it is' });
  assert.equal(fs.readFileSync(s.cfg, 'utf8'), '[]');
});

test('CLAUDE_CONFIG_DIR, when the space sets one, is the config that is completed', (t) => {
  const s = scratch(t);
  const other = path.join(s.home, 'cfg');
  assert.equal(s.start({ CLAUDE_CONFIG_DIR: other }).status, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(other, '.claude.json'), 'utf8')).hasCompletedOnboarding, true);
});
