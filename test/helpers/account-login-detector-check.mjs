import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const root = path.resolve(process.argv[2] || new URL('../..', import.meta.url).pathname);
const { accountLoginReason, atPrompt, loggedOutFooter, loginTaken, firstRunScreen, claudeSigninReason, accountLoginURL, accountLoginPrompt, codeRefusal, signinRanOut } = await import(pathToFileURL(path.join(root, 'lib/account-login-shape.mjs')));
let n = 0;
const fx0 = (f) => fs.readFileSync(path.join(root, 'test/fixtures', f), 'utf8');
const fail = (s) => { console.error(s); process.exitCode = 1; };
// EVERY CAPTURE, BOTH DIRECTIONS, for each reader: what it must say on its own captures, and that
// it says nothing on every other one there is (idle and busy panes of every agent, dialogs, other
// sign-ins). The sets are named by the captures' own names, so a new capture of either kind is
// asked without a change here, and one that is neither is asked to stay silent.
const SIGN = 'Claude account sign-in', FIRST = 'Claude first-run setup', RAN = 'Claude account sign-in ran out';
// THE LOGIN-METHOD CHOOSER (claude-login-method-*) is a sign-in screen with no link on it yet: what
// /login opens first, 2.1.332 and 2.1.352 alike.
//   A SIGN-IN THAT RAN OUT (2.1.354): the answer to a message says so and nothing else does (claude-login-expired-*), and
// reopened the same conversation says it again, with the signed-out footer under it (claude-login-expired-reopened-*). The
// line stays in the conversation, so it is on the screen of a Claude that is signed in again as well: reopened by then
// (claude-login-renewed-reopened-*) and under its next answer (claude-login-renewed-answered-*). Neither asks for anything, and nor
// does one that ran out and was not used since (claude-login-unused-*), which shows no sign of it anywhere.
//   What a sign-in says once it took the code (claude-login-again-*) is read by its own reader, and by no other.
const sets = { login: 0, chooser: 0, footer: 0, first: 0, ran: 0, taken: 0, other: 0 };
for (const file of fs.readdirSync(path.join(root, 'test/fixtures')).filter(f => f.endsWith('.txt'))) {
  const pane = fs.readFileSync(path.join(root, 'test/fixtures', file), 'utf8');
  const login = file.startsWith('claude-account-login-') || file.startsWith('claude-login-method-') || file.startsWith('claude-code-refused-') || file === 'claude-account-expired-synthetic.txt'
    || file === 'claude-account-time-limit-synthetic.txt';
  const chooser = file.startsWith('claude-login-method-');
  const ran = file.startsWith('claude-login-expired-'), taken = file.startsWith('claude-login-again-');
  const footer = file.startsWith('claude-logged-out-') || file.startsWith('claude-login-expired-reopened-');
  const first = file.startsWith('claude-first-run-');
  sets[chooser ? 'chooser' : login ? 'login' : ran ? 'ran' : taken ? 'taken' : footer ? 'footer' : first ? 'first' : 'other']++;
  const want = { account: login, footer, first, ran, taken, reason: ran ? RAN : login || footer ? SIGN : first ? FIRST : null };
  const got = { account: !!accountLoginReason(pane), footer: loggedOutFooter(pane), first: firstRunScreen(pane), ran: signinRanOut(pane), taken: loginTaken(pane), reason: claudeSigninReason(pane) };
  want.refusal = file.startsWith('claude-code-refused-') ? 'refused' : file.startsWith('claude-account-login-partial-') ? 'partial' : null; got.refusal = codeRefusal(pane);
  for (const k of Object.keys(want)) if (want[k] !== got[k]) fail(`${file}: ${k} expected ${want[k]}, got ${got[k]}`);
  n++;
}
// ...and there are captures of each kind, at each width they were taken at: a set that is empty
// would pass every row above.
const widths = (pre) => fs.readdirSync(path.join(root, 'test/fixtures')).filter(f => f.startsWith(pre)).map(f => f.match(/-(\d+)col\.txt$/)?.[1]).filter(Boolean).sort((a, b) => a - b).join(',');
if (widths('claude-logged-out-start-') !== '40,56,80,120,200') fail(`signed-out start captures at ${widths('claude-logged-out-start-')}`);
if (widths('claude-first-run-theme-') !== '40,56,80,120,200') fail(`first-run captures at ${widths('claude-first-run-theme-')}`);
for (const pre of ['claude-login-expired-', 'claude-login-expired-reopened-', 'claude-login-unused-', 'claude-login-renewed-reopened-', 'claude-login-renewed-answered-', 'claude-login-again-']) {
  const got = fs.readdirSync(path.join(root, 'test/fixtures')).filter(f => f.startsWith(pre) && /^\d+col\.txt$/.test(f.slice(pre.length))).map(f => parseInt(f.slice(pre.length), 10)).sort((a, b) => a - b).join(',');
  if (got !== '40,56,80,120,200') fail(`${pre}* captures at ${got}`);
}
if (!(sets.other >= 100)) fail(`only ${sets.other} other captures to stay silent on`);
if (widths('claude-account-login-short-link-') !== '56,80,120,200') fail(`short-link sign-in captures at ${widths('claude-account-login-short-link-')}`);
if (widths('claude-account-login-boxed-') !== '56,80,120,200') fail(`boxed sign-in captures at ${widths('claude-account-login-boxed-')}`);
for (const k of ['claude-code-refused-', 'claude-account-login-partial-']) if (widths(k) !== '40,56,80,120,200') fail(`${k} captures at ${widths(k)}`);
if (widths('claude-login-method-') !== '56,80,80,120,200') fail(`login-method captures at ${widths('claude-login-method-')}`);
// THE LINK, READ WHOLE, on every sign-in screen captured, in both of Claude's shapes. Claude breaks a
// link wider than the pane over lines itself, and each capture's link ends in a run of placeholder
// a's (the full link's state, the short link's handle), so a reader that stops at a break returns a
// link that does not end in that run, or none at all.
for (const file of fs.readdirSync(path.join(root, 'test/fixtures')).filter(f => f.startsWith('claude-account-login-'))) {
  const url = accountLoginURL(fs.readFileSync(path.join(root, 'test/fixtures', file), 'utf8'));
  if (!url || !url.endsWith('a'.repeat(43))) fail(`${file}: the link read is ${url ? `${url.length} characters, not the whole of it` : 'none'}`);
  n++;
}
// A BOX THAT HOLDS A PASTE is not a prompt to type a code into, as a ">" with something after it is
// not: the 2.1.332 capture with a masked code in its input, and the same with the input's frame cut.
{
  const boxed = fx0('claude-account-login-boxed-80col.txt');
  const held = boxed.replace(/^([ \t]*│)( {8})/m, '$1 ••••••');
  const rows = [['the boxed prompt, empty', boxed, true], ['...holding a paste', held, false],
    ['...with no bottom to its box', boxed.replace(/^[ \t]*╰─+╯[ \t]*$/m, ''), false]];
  for (const [name, pane, want] of rows) {
    const got = [accountLoginPrompt(pane), !!accountLoginURL(pane)];
    if (got[0] !== want || got[1] !== want) fail(`${name}: prompt and link expected ${want}, got ${got}`);
    n++;
  }
}
// Existing test/run.sh's auth-error pane is synthetic. There is no captured expired
// pane in the starting tree; keep that provenance explicit instead of inventing one.
for (const width of [56, 80, 120, 200]) {
  const pane = '  ⎿  API Error: 401 · OAuth token revoked · Please run /login';
  const wrapped = pane.match(new RegExp(`.{1,${width}}`, 'g')).join('\n');
  if (!accountLoginReason(wrapped)) fail(`${width}: expired pane missed`);
  n++;
}
// QUOTED IS NOT SAID. A session that talks about these screens is working: the footer's words above
// the composer, and both first-run lines in an answer, read as nothing. The real captures are cut
// open and the quote put in, so the frame around it is the binary's own.
const fx = (f) => fs.readFileSync(path.join(root, 'test/fixtures', f), 'utf8');
const ready = fx('claude-logged-out-start-80col.txt').replace(/Not logged in · run \/login/, '');
const quote = '⏺ The footer reads "Not logged in · run /login" when the account is gone.\n  Not logged in · run /login\n\n';
const rows = [
  ['the footer quoted above the composer', ready.replace(/^─/m, `${quote}─`), null],
  ['the first run quoted in an answer', `⏺ A new machine shows this first:\n  Let's get started.\n\n  Choose the text style that looks best with your terminal\n\n${ready}`, null],
  ['the footer with no composer above it', '  Not logged in · run /login\n', null],
  ['/theme in a running session: the question without "Let\'s get started."',
   fx('claude-first-run-theme-80col.txt').replace(/^ Let's get started\.$/m, ''), null],
  ['a refused code quoted in an answer', ready.replace(/^─/m, '⏺ It said:\n\n  ✘ OAuth error: That code wasn\'t accepted.\n\n  Press Enter to retry\n\n─'), null],
  ['Press Enter to retry under anything else', fx('claude-code-refused-80col.txt').replace('OAuth error:', 'Network error:'), null],
  ['the same pane, signed out: said', fx('claude-logged-out-start-80col.txt'), SIGN],
  ['2.1.321\'s capital Run: said', fx('claude-logged-out-resume-70col.txt'), SIGN],
  ['the footer in capitals: said', fx('claude-logged-out-start-56col.txt').replace('Not logged in · run /login', 'NOT LOGGED IN · RUN /LOGIN'), SIGN],
];
// THE LINE THAT IT RAN OUT, in words that are not Claude's own now: quoted in an answer, said about an earlier message, and over a
// message somebody is typing, where nothing on the screen says any more that it is still so.
const out = fx('claude-login-expired-80col.txt'), line = '∷ Login expired · Please run /login';
rows.push(
  ['the run-out line as an answer, and nothing else in it', out.replace(line, '● Login expired · Please run /login'), null],
  ['...answered since', out.replace(line, `${line}\n\n❯ and now\n\n● Sure.`), null],
  ['...with a message being typed under it', out.replace('Once fixed, send a message', 'is it fixed'), null],
  ['...and with that offered as text in the conversation, not in the composer', fx('claude-login-renewed-reopened-80col.txt').replace(line, `❯ Once fixed, send a message\n\n${line}`), null],
  ['the same line, last and with its offer: said', out, RAN]);
if (signinRanOut(out.replace(line, '● Claude then says:\n  Login expired · Please run /login'))) fail('the run-out line quoted under an answer: read as run out');
n++;
// READY FOR A COMMAND: at a composer, signed in or not, and never in a dialog or a list, where /login would be typed into it.
for (const [file, want] of [['claude-login-unused-80col.txt', true], ['claude-signed-in-start-2.1.332-80col.txt', true], ['claude-logged-out-start-40col.txt', true],
  ['claude-login-method-80col.txt', false], ['claude-account-login-short-link-80col.txt', false], ['claude-login-again-80col.txt', false],
  ['claude-first-run-theme-80col.txt', false], ['claude-bypass-consent-80col.txt', false]]) {
  if (atPrompt(fx(file)) !== want) fail(`${file}: at its prompt expected ${want}`);
  n++;
}
// A dialog has one rule over it. On a short pane the command that opened it is all there is above that, which is
// not a composer holding it.
if (atPrompt(`❯ /login\n\n${'─'.repeat(80)}\n  Select login method:\n\n  ❯ 1. Claude account with subscription`)) fail('a dialog under the command that opened it: read as a prompt');
n++;
// TAKEN is the sign-in's own box, or what is left of it once somebody pressed Enter, and never the words in a conversation.
for (const [name, pane, want] of [
  ['Enter pressed on it', fx('claude-login-unused-80col.txt').replace(/^─/m, '❯ /login\n  ⎿  Login successful\n\n─'), true],
  ['...and something said since', fx('claude-login-unused-80col.txt').replace(/^─/m, '❯ /login\n  ⎿  Login successful\n\n❯ hi\n\n● Hello.\n\n─'), false],
  ['quoted in another dialog', `❯ write it down\n\n${'─'.repeat(80)}\n  Create file\n  notes.md\n\n  Login\n  ✔ Login successful. Press Enter to continue`, false],
  ['quoted in an answer', fx('claude-login-unused-80col.txt').replace(/^─/m, '● It says "✔ Login successful. Press Enter to continue"\n  ✔ Login successful. Press Enter to continue\n\n─'), false],
]) { if (loginTaken(pane) !== want) fail(`${name}: taken expected ${want}`); n++; }
for (const [name, pane, want] of rows) { const got = claudeSigninReason(pane); if (got !== want) fail(`${name}: expected ${want}, got ${got}`); n++; }
if (!(sets.chooser >= 5)) fail(`only ${sets.chooser} login-method captures`);
console.log(`${n} detector assertions over ${sets.login} sign-in, ${sets.chooser} login-method, ${sets.footer} signed-out, ${sets.first} first-run, ${sets.ran} run-out, ${sets.taken} taken and ${sets.other} other captures (${process.env.LC_ALL || 'default locale'})`);
