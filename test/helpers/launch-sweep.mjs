#!/usr/bin/env node
// Finds a claude launch that can start without what bin/claude-here puts in its environment,
// in the files named on the command line.
//
//     node launch-sweep.mjs <file…>            prints each offender as file:line: text
//     node launch-sweep.mjs --count <file…>    prints how many conforming launches it saw
//     node launch-sweep.mjs --list <file…>     prints each conforming launch and why it passes
//
// WHY. claude-here is where every claude the fleet starts picks up MIMALLOC_PURGE_DELAY=0
// (and the context ceiling beside it). A launch that goes round it is not an error anywhere:
// the session starts, works, and is simply 35-40 MB bigger than its neighbours for as long as
// it lives, which nobody reads. So the next launch is caught here, by its spelling.
//
// TWO KINDS OF LAUNCH.
//   A PANE: tmux new-session, new-window, split-window, respawn-pane or respawn-window. Its
//   command must run agent-here (which hands a claude to claude-here) or claude-here itself.
//   The few panes that are not an agent at all are named below, each by its file.
//   A CLAUDE STARTED DIRECTLY: `exec claude`, `claude -p`, or a spawn of 'claude' from node.
//   Its statement must carry MIMALLOC_PURGE_DELAY, or an earlier line of the same file must
//   set it (claude-here's own execs). `claude mcp`, `claude auth` and the other subcommands
//   start no conversation and are not launches.
//
// LINE BY LINE, like the rest of this suite's sweeps, with a statement followed across a
// trailing backslash and across an open parenthesis (a bash array or a JS call), up to 15
// lines. It asks a question about spelling, so a command held in a variable can fool it;
// what it is for is the next ordinary `tmux new-session … "claude"` and the next spawn.
import fs from 'node:fs';

const PANE = /(?:^|[\s'"(,])(?:new-session|new-window|split-window|respawn-pane|respawn-window)(?=['"\s,)]|$)/;
const LAUNCHER = /\b(?:agent-here|claude-here)\b/;
// `claude` by name or by a path that ends in it, quoted or not: the Linux installer puts it at
// $HOME/.local/bin/claude, and a launch that spells it that way skips PATH and this sweep alike.
const BIN = String.raw`["']?(?:[^\s"'\`;&|()]*\/)?claude["']?(?![\w./-])`;
const SH_CLAUDE = new RegExp(String.raw`(?:^|[\s;&|(])exec\s+(?:env\s+(?:-\S+\s+)*)?(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*` + BIN
  + String.raw`|(?:^|[\s;&|(\`])` + BIN + String.raw`\s+(?:[^|;&\n]*\s)?(?:-p|--print)(?![\w-])`);
const JS_CLAUDE = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|execa)\(\s*['"`](?:[^'"`\s]*\/)?claude['"`]\s*(?:,\s*\[\s*(['"`])?([\w-]*))?/;
// first words that start no conversation
const SUBCOMMAND = new Set(['mcp', 'auth', 'agents', 'doctor', 'update', 'install', 'config', 'plugin',
  'setup-token', 'migrate-installer', '--version', '-v', '--help', '-h']);
const SETS_VAR = /MIMALLOC_PURGE_DELAY\s*(?:=|:)/;
const COMMENT = /^\s*(?:#|\/\/|\*)/;
const PRINTED = /^\s*(?:echo|printf)\b/;

// Panes that are not agents. Keyed by FILE, so the same spelling anywhere else is still caught.
const NOT_AN_AGENT = {
  'bin/fleet-tab': [/"\$CMD"/, 'a terminal or an editor tab'],
  'bin/fleet-stack': [/\battach\b/, 'a view onto panes that already exist'],
  'lib/agent-switch.sh': [/"sleep 600"/, 'holds the server up while the switch swaps the agent'],
  'ee/ghosts-team/space/login.mjs': [/'auth',\s*'login'/, '`claude auth login`, a sign-in and not a conversation'],
  // This one is the whole program, on its sign-in menu, so it passes only with the variable.
  'ee/ghosts-team/space/screen.mjs': [/'MIMALLOC_PURGE_DELAY=0'[^]*'\/login'/, 'the sign-in menu, with the variable of its own'],
};

function statement(lines, i) {
  let s = lines[i], depth = 0, j = i;
  const count = (l) => { for (const ch of l) { if (ch === '(') depth++; else if (ch === ')') depth--; } };
  count(lines[i]);
  // A comment inside the statement is not part of it: one that names the variable would pass it.
  while (j + 1 < lines.length && j - i < 15 && (depth > 0 || /\\\s*$/.test(lines[j]))) {
    j++;
    if (COMMENT.test(lines[j])) continue;
    s += '\n' + lines[j]; count(lines[j]);
  }
  return s;
}

const args = process.argv.slice(2);
const mode = /^--(?:count|list)$/.test(args[0] || '') ? args[0] : '';
const files = mode ? args.slice(1) : args;
let ok = 0;
const bad = [], good = [];
for (const f of files) {
  let text;
  try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
  if (text.includes('\0')) continue;
  const lines = text.split('\n');
  const rel = f.replace(/^\.\//, '');
  let setBefore = false;
  lines.forEach((line, i) => {
    if (COMMENT.test(line) || PRINTED.test(line)) return;
    const st = statement(lines, i);
    if (PANE.test(line)) {
      const allow = NOT_AN_AGENT[rel];
      if (LAUNCHER.test(st)) { ok++; good.push(`${rel}:${i + 1}: pane -> ${st.match(LAUNCHER)[0]}`); }
      else if (allow && allow[0].test(st)) { ok++; good.push(`${rel}:${i + 1}: pane, not an agent: ${allow[1]}`); }
      else bad.push(`${rel}:${i + 1}: ${line.trim()}`);
    } else {
      const js = line.match(JS_CLAUDE);
      // a quoted first argument that is a subcommand is the only spawn that is not a launch
      const launch = js ? !(js[1] !== undefined && SUBCOMMAND.has(js[2])) : SH_CLAUDE.test(line);
      if (launch) {
        if (setBefore || SETS_VAR.test(st)) {
          ok++; good.push(`${rel}:${i + 1}: claude -> ${SETS_VAR.test(st) ? 'sets it on the call' : 'set earlier in the file'}`);
        } else bad.push(`${rel}:${i + 1}: ${line.trim()}`);
      }
    }
    if (SETS_VAR.test(line)) setBefore = true;
  });
}
if (mode === '--count') console.log(ok);
else if (mode === '--list') console.log(good.join('\n'));
else if (bad.length) console.log(bad.join('\n'));
