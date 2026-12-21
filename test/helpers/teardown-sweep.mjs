// test/helpers/teardown-sweep.mjs — two rules every check helper keeps, read off its source.
//
//     node test/helpers/teardown-sweep.mjs wall <dir>    a helper that runs fleet-serve walls claude off
//     node test/helpers/teardown-sweep.mjs rm   <dir>    a folder holding tmux servers is removed by rmDir
//
// Prints one "<file> <why>" line per helper that breaks the rule, and nothing when none does. The
// directory is an argument so the suite can aim it at a decoy and watch each rule catch one.
//
// WALL: a helper that runs bin/fleet-serve.mjs imports './no-real-claude.mjs', or './isolated.mjs'
// (which imports it), as its FIRST import. Run by hand, such a helper's daemon asked the machine's
// claude whether it was signed in, from a HOME with no account; the answer raised the Claude
// sign-in, and its pane ran that claude. First, because every import after it runs with whatever
// PATH it found.
// RM: a folder the helper registered with reapTmux(), or put its own TMUX_TMPDIR in, is removed with
// rmDir() from reap.mjs, which kills the servers under it first. A bare fs.rmSync took the sockets
// and left the servers running, out of reach of every reap that comes after it.
import fs from 'node:fs';
import path from 'node:path';

const [rule, dir] = process.argv.slice(2);
if (!['wall', 'rm'].includes(rule) || !dir) { console.error('usage: teardown-sweep.mjs wall|rm <dir>'); process.exit(2); }

for (const f of fs.readdirSync(dir).filter((e) => e.endsWith('.mjs')).sort()) {
  if (['reap.mjs', 'no-real-claude.mjs', 'isolated.mjs', 'teardown-sweep.mjs'].includes(f)) continue;
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  // Comment lines name fleet-serve.mjs and fs.rmSync in prose; only code counts.
  const code = src.split('\n').map((l) => (/^\s*(\/\/|\*)/.test(l) ? '' : l)).join('\n');
  const line = (i) => code.slice(0, i).split('\n').length;
  if (rule === 'wall') {
    if (!/fleet-serve\.mjs/.test(code) || !/\b(spawn|spawnSync|execFile|execFileSync|fork)\(/.test(code)) continue;
    const first = (code.match(/^import [^\n]*/m) || [''])[0];
    if (!/^import '\.\/(no-real-claude|isolated)\.mjs';/.test(first)) console.log(`${f} runs fleet-serve, and its first import is not the wall: ${first.slice(0, 60) || 'none'}`);
  } else {
    const held = new Set();
    for (const m of code.matchAll(/\breapTmux\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) held.add(m[1]);
    for (const m of code.matchAll(/TMUX_TMPDIR\s*[:=]\s*(?:path\.join\(\s*)?([A-Za-z_$][\w$]*)\b/g)) if (!['process', 'path'].includes(m[1])) held.add(m[1]);
    for (const v of held) for (const m of code.matchAll(new RegExp(`fs\\.rmSync\\(\\s*${v.replace(/\$/g, '\\$')}\\s*[,)]`, 'g'))) {
      console.log(`${f}:${line(m.index)} removes ${v}, which holds tmux servers, with a bare fs.rmSync`);
    }
  }
}
