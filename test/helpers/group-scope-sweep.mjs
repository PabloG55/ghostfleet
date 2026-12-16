#!/usr/bin/env node
// Finds a function that a group of test/run.sh defines for another group to call.
//
//     node group-scope-sweep.mjs <run.sh>           prints each offender as file:line: text
//     node group-scope-sweep.mjs --count <run.sh>   prints how many functions the groups define
//
// WHY. A filtered run, a pull request's plan and every shard run a group as the text from its
// own `group` line to the next one, after the preamble (cf_only in run.sh, shard-plan.mjs). A
// helper written ABOVE the `group` line it was written for is therefore the previous group's.
// The whole suite never notices, because the previous group always runs first. Any run that
// keeps the group without the one above it does: every call is `command not found` on stderr
// and an empty answer on stdout, so each row that wants an answer goes red, and a row that
// wants an EMPTY answer goes green. The sweep a group runs over the real files is that second
// kind of row, so it passed on nothing. Measured on a staging push: the macOS shard plan split
// the two groups into different shards and the Ubuntu plan kept them in one, so one platform
// went red and the other could not.
//
// WHAT IS REFUSED: a function defined at column 0 inside a group whose own text never names
// it again. Its own group is not what it is for, so the group it is for is on the far side of
// a cut. A `# needs:` provider is let through: its dependants name it, and cf_only and the
// planner keep them together by construction. Column 0 because a group's top level is all
// that outlives it; a heredoc's body is skipped, since a function there belongs to the stub
// it writes. The segments are shard-plan.mjs's own, so this cuts where a shard cuts.
//
// LINE BY LINE, like the suite's other sweeps, and narrow on purpose: it does not see a helper
// its own group calls AND a later group borrows, which is how `jsm` was once shared (it lives
// in the preamble now). What it is for is the next helper written above the wrong `group` line.
import fs from 'node:fs';
import { segmentText, providersOf } from './shard-plan.mjs';

const args = process.argv.slice(2);
const count = args[0] === '--count';
const file = count ? args[1] : args[0];
if (!file) { process.stderr.write('usage: group-scope-sweep.mjs [--count] <run.sh>\n'); process.exit(2); }
const seg = segmentText(fs.readFileSync(file, 'utf8'));
const { lines, groups } = seg;

// The heredoc a line opens, if the shell would open one: `<<EOF`, `<<'EOF'`, `<<"EOF"`, `<<-EOF`
// outside quotes, never a here-string `<<<`. Quotes are followed because the suite writes stubs
// with printf, and `printf '…cat <<EOF\n…EOF\n'` is a string the shell never reads as one: taken
// at its word, that one line hid a third of the file. `$(…)` is code again inside double quotes,
// which is where `x="$(cat <<'EOF'` opens a real one. One line at a time, so a quote that opened
// on an earlier line is not seen; the bound below is what keeps that from hiding much.
function heredocOn(line) {
  const st = ['code'];
  for (let k = 0; k < line.length; k++) {
    const c = line[k], top = st[st.length - 1];
    if (top === 'sq') { if (c === "'") st.pop(); continue; }
    if (c === '\\') { k++; continue; }
    if (top === 'dq') {
      if (c === '"') st.pop();
      else if (c === '$' && line[k + 1] === '(') { st.push('code'); k++; }
      continue;
    }
    if (c === "'") st.push('sq');
    else if (c === '"') st.push('dq');
    else if (c === '(') st.push('code');
    else if (c === ')' && st.length > 1) st.pop();
    else if (c === '#' && (k === 0 || /[\s;]/.test(line[k - 1]))) return null;
    else if (c === '<' && line.startsWith('<<<', k)) k += 2;
    else if (c === '<' && line[k + 1] === '<') {
      const m = line.slice(k).match(/^<<(-?)\s*(['"]?)([A-Za-z_]\w*)\2/);
      if (m) return { dash: m[1] === '-', word: m[3] };
    }
  }
  return null;
}
// Heredoc bodies, by line. A body never runs past its own group: a real one cannot hold a
// column-0 `group` line without cutting the suite, so a terminator not found before the next
// one means this was not a heredoc, and the worst a misreading costs is one group, not the rest
// of the file.
const inDoc = new Array(lines.length).fill(false);
const cut = new Set([...groups.map((g) => g.start), seg.epi]);
for (let i = 0; i < lines.length; i++) {
  const d = heredocOn(lines[i]);
  if (!d) continue;
  let j = i + 1;
  while (j < lines.length && !cut.has(j) && (d.dash ? lines[j].replace(/^\t+/, '') : lines[j]) !== d.word) j++;
  if (j >= lines.length || cut.has(j)) continue;
  for (let k = i + 1; k <= j; k++) inDoc[k] = true;
  i = j;
}

// A group is a provider when some group's `# needs:` names it, the way cf_only matches a need.
const provider = new Set();
groups.forEach((_, k) => { for (const p of providersOf(groups, k)) provider.add(p); });

const DEF = /^(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*(?:\{|\(|$)/;
const hits = [];
let defined = 0;
groups.forEach((g, k) => {
  for (let i = g.start; i < g.end; i++) {
    if (inDoc[i]) continue;
    const m = lines[i].match(DEF);
    if (!m) continue;
    defined++;
    if (provider.has(k)) continue;
    const name = new RegExp(`(^|[^\\w-])${m[1]}($|[^\\w-])`);
    let named = false;
    // From the line after the `group` line: a word in the group's name calls nothing.
    for (let j = g.start + 1; j < g.end && !named; j++) if (j !== i && !/^\s*#/.test(lines[j]) && name.test(lines[j])) named = true;
    if (!named) hits.push(`${file}:${i + 1}: ${m[1]}() is defined in "${g.name}", which never calls it`);
  }
});

if (count) console.log(defined);
else for (const h of hits) console.log(h);
