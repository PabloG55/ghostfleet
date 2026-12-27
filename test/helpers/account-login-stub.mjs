// Scratch-only terminal. It keeps input in memory and exposes only equality/counts.
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
const [controlFile, expectedHash] = process.argv.slice(2);
if (!controlFile || !expectedHash || !process.env.TMUX_TMPDIR) process.exit(2);
let mode = 'expired', input = '', count = 0, exact = true, cleared = 0, commands = 0, enters = 0, stray = 0;
// A Claude that has never run, and one signed out at its prompt, as 2.1.336 drew them
// (test/fixtures/claude-first-run-theme-*, claude-logged-out-start-*). The login method chooser
// that Enter on the first leads to, as it drew that too.
const capture = (name) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8').replace(/\n+$/, '');
const firstRun = capture('claude-first-run-theme-120col.txt'), loggedOut = capture('claude-logged-out-start-120col.txt');
// 2.1.350's sign-in screen, as a fresh install drew it: the paste prompt over two lines, and a
// short link with no state (claude-account-login-short-link-*).
const shortLink = capture('claude-account-login-short-link-120col.txt');
// 2.1.354 on a code it does not take: the prompt still there for one copied in part, and a screen with
// no prompt at all for any other, after which Enter leads back to the chooser.
const partial = capture('claude-account-login-partial-120col.txt'), refused = capture('claude-code-refused-120col.txt');
const chooser = ' Select login method:\n\n ❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise\n\n   2. Anthropic Console account · API usage billing\n\n   3. 3rd-party platform · Amazon Bedrock, Microsoft Foundry, or Vertex AI\n';
const authorize = 'https://claude.com/cai/oauth/authorize?code=true&state=placeholder-state&code_challenge=placeholder-challenge';
function draw() {
  process.stdout.write('\x1b[2J\x1b[H' + (mode === 'expired' ? 'Not logged in · Please run /login\n❯ '
    : mode === 'firstrun' ? firstRun.replace(/\n/g, '\r\n') : mode === 'loggedout' ? loggedOut.replace(/\n/g, '\r\n')
    : mode === 'chooser' ? chooser.replace(/\n/g, '\r\n')
    : mode === 'refused' ? refused.replace(/\n/g, '\r\n') : mode === 'partial' ? partial.replace(/\n/g, '\r\n')
    : mode === 'finishing' ? '  Login\r\n\r\n  ✻ Finishing sign-in…\r\n\r\n  esc to cancel'
    : /^short/.test(mode) ? shortLink.replace(/\n/g, '\r\n')
    : mode === 'busy' ? '✻ Working… (12s · ↓ 2k tokens)\n'
    : mode === 'prompt' ? `Browser didn't open? Use the url below to sign in\n${authorize}\n\n Paste code here if prompted > ` : '❯ '));
}
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname === '/mode') { mode = u.searchParams.get('value'); input = ''; draw(); }
  res.end(JSON.stringify({ mode, count, exact, cleared, commands, enters, stray }));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
fs.writeFileSync(controlFile, String(server.address().port));
process.stdin.setRawMode(true); process.stdin.resume(); draw();
process.stdin.on('data', chunk => {
  for (const char of chunk.toString()) {
    if (char === '\x15') { input = ''; cleared++; continue; }
    if (char === '\r') {
      // A list takes Enter as its choice; anything typed before it is typed into the list.
      if (mode === 'firstrun' || mode === 'chooser' || mode === 'refused') {
        enters++; if (input) stray++; input = '';
        mode = mode === 'chooser' ? 'prompt' : 'chooser'; draw(); continue;
      }
      if (input === '/login') { commands++; mode = 'prompt'; input = ''; draw(); continue; }
      count++;
      exact &&= crypto.createHash('sha256').update(input + '\r').digest('hex') === expectedHash;
      const answer = { 'short-refuses': 'refused', 'short-partial': 'partial', 'short-slow': 'finishing' }[mode];
      if (answer) { input = ''; mode = answer; draw(); if (answer === 'finishing') setTimeout(() => { mode = 'refused'; draw(); }, 2500); continue; }
      // Deliberately echo, including into history. The production finish must erase it.
      process.stdout.write(input + '\n'.repeat(60) + '\x1b[2J\x1b[HLogin successful\n❯ ');
      input = ''; mode = 'done';
    } else input += char;
  }
});
