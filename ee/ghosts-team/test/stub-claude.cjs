// stub-claude.cjs: stands in for `claude` in the Connect Claude rows, so they run with no account and
// no network. It answers the two commands space/login.mjs runs, and a session's first screen:
//
//   auth login --claudeai   prints the screen Claude Code 2.1.336 prints (measured, with the
//                           sign-in id made up), reads the code from the terminal, and signs in
//   auth status --json      {"loggedIn": …} from the files `auth login` wrote
//
// It ECHOES the code as it is typed, on purpose: the real prompt shows what was pasted, and a
// stub that hid it would let a capture after the Enter pass the sentinel row by luck. What it
// keeps of the code is its sha256 (STUB_CLAUDE_RECORD), which is how a row proves the code
// arrived without the code being anywhere a scan would find it.
//
//   STUB_CLAUDE_FORM=long   the long address of the interactive /login, with state and
//                           code_challenge, and a code is accepted only with that state
//   STUB_CLAUDE_URL=<addr>  print this address instead (a host the relay must refuse)
//   STUB_CLAUDE_REJECT=1    refuse every code, as Claude does an expired one
//   STUB_CLAUDE_SLOW=<ms>   take this long over an accepted code before the sign-in is on disk
//   STUB_CLAUDE_STATUS_SLOW=<ms>  take this long to say whether somebody is signed in
//   STUB_CLAUDE_ACCOUNT     the email it signs in as (sam@acme.example)
// .cjs so it loads the same whatever package.json ends up beside it; `stub-claude` runs it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const [cmd, sub] = process.argv.slice(2);
const env = process.env;
const home = env.HOME;
const cfg = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
const accountFile = env.CLAUDE_CONFIG_DIR ? path.join(cfg, '.claude.json') : path.join(home, '.claude.json');
const b64 = (n) => crypto.randomBytes(n).toString('base64url');

if (cmd === 'auth' && sub === 'status') {
  let a = null;
  try { a = JSON.parse(fs.readFileSync(accountFile, 'utf8')).oauthAccount?.emailAddress || null; } catch {}
  if (Number(env.STUB_CLAUDE_STATUS_SLOW)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(env.STUB_CLAUDE_STATUS_SLOW));
  process.stdout.write(JSON.stringify(a ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' }
    : { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }, null, 2) + '\n');
  process.exit(0);
}
// A session (`claude` with no command, as fleet-companion starts one): Claude Code's first-run theme
// picker while the config has no hasCompletedOnboarding, logged in or not, and its prompt after.
// The picker's last line is the one a space's screen showed when a ghost's session never started.
// STUB_CLAUDE_ONCE=1 prints the screen and exits, for a row that reads it without a pane.
if (cmd === undefined) {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(accountFile, 'utf8')); } catch {}
  process.stdout.write(j.hasCompletedOnboarding === true
    ? '╭───────────────────────────────╮\r\n│ ✻ Welcome to Claude Code!     │\r\n╰───────────────────────────────╯\r\n\r\n❯ \r\n'
    : "Let's get started.\r\n\r\nChoose the text style that looks best with your terminal\r\nTo change this later, run /theme\r\n\r\n❯ 1. Dark mode ✔\r\n  2. Light mode\r\n\r\nSyntax theme: Monokai Extended (ctrl+t to disable)\r\n");
  if (env.STUB_CLAUDE_ONCE === '1') process.exit(0);
  process.stdin.resume();
  return;
}
if (!(cmd === 'auth' && sub === 'login')) { process.stderr.write(`stub-claude: not stubbed: ${process.argv.slice(2).join(' ')}\n`); process.exit(2); }

const state = b64(32);
const url = env.STUB_CLAUDE_URL || (env.STUB_CLAUDE_FORM === 'long'
  ? `https://claude.com/cai/oauth/authorize?code=true&client_id=00000000-0000-4000-8000-000000000000&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=${b64(32)}&code_challenge_method=S256&state=${state}`
  : `https://claude.ai/oauth/authorize?z-${b64(32)}`);

setTimeout(() => {
  process.stdout.write(`Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n${url}\r\nPaste code here if prompted > `);
  let typed = '';
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    for (const ch of chunk) {
      if (ch === '\u0003') process.exit(130);
      if (ch === '\u0015') { process.stdout.write('\b \b'.repeat(typed.length)); typed = ''; continue; }
      if (ch !== '\r' && ch !== '\n') { typed += ch; process.stdout.write(ch); continue; }
      finish(typed); typed = ''; return;
    }
  });
}, 150);

function finish(code) {
  process.stdin.pause();
  if (env.STUB_CLAUDE_RECORD) fs.appendFileSync(env.STUB_CLAUDE_RECORD, JSON.stringify({ sha256: crypto.createHash('sha256').update(code).digest('hex'), length: code.length }) + '\n');
  const shape = /^[A-Za-z0-9_-]+#[A-Za-z0-9_-]+$/.test(code);
  const mine = env.STUB_CLAUDE_FORM !== 'long' || code.slice(code.indexOf('#') + 1) === state;
  if (!shape || !mine || env.STUB_CLAUDE_REJECT === '1') {
    process.stdout.write('\r\nOAuth error: Invalid code. Please make sure the full code was copied.\r\n');
    setTimeout(() => process.exit(1), 200);
    return;
  }
  setTimeout(signIn, Number(env.STUB_CLAUDE_SLOW) || 0);
}
function signIn() {
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `stub-${b64(16)}`, refreshToken: `stub-${b64(16)}`, expiresAt: Date.now() + 3600e3, scopes: ['user:inference'] } }), { mode: 0o600 });
  let j = {};
  try { j = JSON.parse(fs.readFileSync(accountFile, 'utf8')); } catch {}
  j.oauthAccount = { emailAddress: env.STUB_CLAUDE_ACCOUNT || 'sam@acme.example', accountUuid: crypto.randomUUID() };
  fs.writeFileSync(accountFile, JSON.stringify(j, null, 2), { mode: 0o600 });
  process.stdout.write('\r\nLogin successful.\r\n');
  setTimeout(() => process.exit(0), 300);
}
