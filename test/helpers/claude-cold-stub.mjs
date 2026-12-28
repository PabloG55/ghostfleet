// A CLAUDE THAT STARTS COLD, for the sign-in sheet's pane (lib/ghosts.mjs openSignin). It draws the
// screens Claude 2.1.332 drew, captured live (test/fixtures/claude-logged-out-2.1.332-80col.txt,
// claude-login-method-80col.txt, claude-account-login-boxed-80col.txt), at the pace a machine's
// first Claude can take:
//   cold <blank> <link>  nothing at all for <blank> s, then the signed-out prompt; /login opens the
//                        login-method chooser, and Enter on it draws the sign-in link <link> s later
//                        (Claude itself waits for the browser it opened first: 4.2 s measured, warm);
//   spin                 a first screen that never stops changing (a progress line), and never asks.
//   again <taken>        one that is signed in, at its prompt and asking nothing (claude-login-unused-*): the same
//                        /login, chooser and link as 2.1.354 drew them, then the code "good#…" draws "Login
//                        successful" <taken> s later (claude-login-again-*), and any other is refused.
// Every /login and every Enter it takes is written to <log>, so a row can say what was typed into it.
// argv: <log> <mode words...>
import fs from 'node:fs';

const [log, kind = 'cold', ...rest] = process.argv.slice(2);
const fx = (name) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8').replace(/\n+$/, '');
const start = fx('claude-logged-out-2.1.332-80col.txt'), chooser = fx('claude-login-method-80col.txt'), link = fx('claude-account-login-boxed-80col.txt');
const idle = fx('claude-login-unused-80col.txt'), short = fx('claude-account-login-short-link-80col.txt'), taken = fx('claude-login-again-80col.txt');
const refused = fx('claude-code-refused-80col.txt');
const note = (s) => fs.appendFileSync(log, `${s}\n`);
let screen = '', input = '';
const draw = (s) => { screen = s; process.stdout.write(`\x1b[2J\x1b[H${s.replace(/\n/g, '\r\n')}`); };

process.stdin.setRawMode(true);
process.stdin.resume();
if (kind === 'spin') {
  let n = 0;
  setInterval(() => draw(`Claude Code is getting ready… ${'.'.repeat(1 + (n++ % 3))} ${n}`), 400);
} else if (kind === 'again') {
  draw(idle);
  process.stdin.on('data', (chunk) => {
    for (const ch of chunk.toString()) {
      if (ch !== '\r') { if (ch !== '\x15') input += ch; continue; }
      note(`enter ${JSON.stringify(input)} on ${screen === idle ? 'idle' : screen === chooser ? 'chooser' : screen === short ? 'link' : 'nothing'}`);
      if (screen === idle && input === '/login') draw(chooser);
      else if (screen === refused) draw(chooser);
      else if (screen === chooser) draw(short);
      else if (screen === short && input.startsWith('good#')) setTimeout(() => draw(taken), Number(rest[0] || 0) * 1000);
      else if (screen === short) draw(refused);
      input = '';
    }
  });
} else {
  const [blank = 0, after = 0] = rest.map(Number);
  setTimeout(() => draw(start), blank * 1000);
  process.stdin.on('data', (chunk) => {
    for (const ch of chunk.toString()) {
      if (ch !== '\r') { input += ch; continue; }
      note(`enter ${JSON.stringify(input)} on ${screen === start ? 'start' : screen === chooser ? 'chooser' : screen === link ? 'link' : 'nothing'}`);
      if (screen === start && input === '/login') draw(chooser);
      else if (screen === chooser) { screen = 'waiting'; setTimeout(() => draw(link), after * 1000); }
      input = '';
    }
  });
}
setInterval(() => {}, 1 << 30);
