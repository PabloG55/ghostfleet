// Claude's consent to run without asking first, as it was measured to take keys: drawn from a real capture,
// Up and Down move the selection, a digit and a paste do nothing, and Enter takes the highlighted answer.
// "No, exit" ends it with its screen left standing, as Claude's stays; "Yes, I accept" clears it and ends
// with 42, for the caller to go on as the Claude that was let in.
//     node claude-consent-stub.mjs <capture>
// A capture of the question about the default mode works too: neither of its answers ends it.
import fs from 'node:fs';
const lines = fs.readFileSync(process.argv[2], 'utf8').trimEnd().split('\n');
const at = lines.findIndex(l => /^\s*❯\s+\S/.test(l)), pad = lines[at].indexOf('❯'), rows = [at, at + 1];
const label = (i) => lines[i].replace(/^\s*❯?\s*/, '');
let sel = 0;
const draw = () => { const said = rows.map(label); rows.forEach((i, k) => { lines[i] = ' '.repeat(pad) + (k === sel ? '❯ ' : '  ') + said[k]; }); process.stdout.write('\x1b[2J\x1b[H' + lines.join('\r\n')); };
process.stdin.setRawMode(true);
process.stdout.write('\x1b[?2004h');
draw();
process.stdin.on('data', (b) => {
  for (const k of String(b).match(/\x1b\[200~[\s\S]*?\x1b\[201~|\x1b[[O][AB]|[\s\S]/g) || []) {
    if (/^\x1b[[O]B$/.test(k)) { sel = 1; draw(); }
    else if (/^\x1b[[O]A$/.test(k)) { sel = 0; draw(); }
    else if (k === '\r' || k === '\n') {
      if (label(rows[sel]) === 'No, exit') { process.stdout.write('\x1b[?2004l\r\n'); process.exit(1); }
      process.stdout.write('\x1b[?2004l\x1b[2J\x1b[H'); process.exit(42);
    }
  }
});
