// lib/hold-guard.mjs — what hooks/fleet-guard.sh asks about holds (bin/fleet-hold). Reads the
// PreToolUse payload on stdin; exit 0 lets the call through, exit 2 refuses it, with the reason
// and the owner's words on stderr.
//
// IT READS COMMANDS, NOT TEXT. The command line is split into simple commands, quotes respected,
// and only the command word and its arguments are judged. So a commit message, a PR body or a
// fleet-send that QUOTES `gh pr merge 12` is one argument of something else and passes. The
// strings a shell will run (`zsh -ic '…'`, `eval`, `$( … )`, a heredoc fed to a shell) are read
// again as commands.
//
// A SEATBELT, NOT A SANDBOX. A script file, an alias, a command assembled from variables or a
// tool this does not know gets past it. It is the line that makes the ordinary way of merging a
// held PR a refused call with the owner's sentence in the reason.
//
// WHERE IT CANNOT TELL, IT REFUSES, but only for a repo that has a hold: a PR number it cannot
// resolve, or a holds file it cannot read. An ordinary push of a branch to itself stays allowed
// even then, because refusing every push would stop the whole fleet over one bad file.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { holdLine, readHolds, sameRepo, slugOf } from './hold.mjs';

const TARGETS = ['staging', 'main'];

// ── the lexer ───────────────────────────────────────────────────────────────
// -> [{ words, docs }]; a word is { v, dyn } where dyn marks one the shell would still expand.
export function commands(src, out = [], depth = 0) {
  if (depth > 4) return out;
  let words = [], v = '', has = false, dyn = false, skipNext = false;
  const docs = [], pending = [];
  const endWord = () => {
    if (has) { if (skipNext) skipNext = false; else words.push({ v, dyn }); }
    v = ''; has = false; dyn = false;
  };
  const endCommand = () => {
    endWord(); skipNext = false;
    if (words.length || docs.length) out.push({ words, docs: docs.splice(0) });
    words = [];
  };
  const n = src.length;
  // The index past the `)` or backtick that closes a substitution opened just before `from`.
  const closing = (from, end) => {
    let level = 1;
    for (let j = from; j < n; j++) {
      const c = src[j];
      if (c === '\\') { j++; continue; }
      if (end === ')' && (c === "'" || c === '"')) { const k = src.indexOf(c, j + 1); if (k > 0) j = k; continue; }
      if (end === ')' && c === '(') level++;
      if (c === end && --level === 0) return j;
    }
    return n;
  };
  const substitution = (i) => {
    const tick = src[i] === '`';
    const from = i + (tick ? 1 : 2);
    const to = closing(from, tick ? '`' : ')');
    commands(src.slice(from, to), out, depth + 1);
    v += src.slice(i, to + 1); has = true; dyn = true;
    return to;
  };
  for (let i = 0; i < n; i++) {
    const c = src[i], d = src[i + 1];
    if (c === '\\') {
      if (d !== '\n' && d !== undefined) { v += d; has = true; }
      i++; continue;
    }
    if (c === "'") {
      const k = src.indexOf("'", i + 1), to = k < 0 ? n : k;
      v += src.slice(i + 1, to); has = true; i = to; continue;
    }
    if (c === '"') {
      let j = i + 1;
      has = true;
      for (; j < n && src[j] !== '"'; j++) {
        if (src[j] === '\\' && '"\\$`\n'.includes(src[j + 1])) { v += src[++j]; continue; }
        if (src[j] === '`' || (src[j] === '$' && src[j + 1] === '(')) { j = substitution(j); continue; }
        if (src[j] === '$') dyn = true;
        v += src[j];
      }
      i = j; continue;
    }
    if (c === '`' || ((c === '$' || c === '<' || c === '>') && d === '(')) { i = substitution(i); continue; }
    if (c === '#' && !has) { const k = src.indexOf('\n', i); i = (k < 0 ? n : k) - 1; continue; }
    if (c === '<' && d === '<' && src[i + 2] !== '<') {
      const m = /^<<-?[ \t]*(['"]?)([\w.-]+)\1/.exec(src.slice(i));
      if (m) { endWord(); pending.push(m[2]); i += m[0].length - 1; continue; }
    }
    if (c === '<' || c === '>') {
      // `2>&1`: the digit belongs to the redirect, and the redirect's target is not an argument.
      if (/^\d+$/.test(v)) { v = ''; has = false; }
      endWord();
      while ('<>&|'.includes(src[i + 1] || 'x')) i++;
      skipNext = true; continue;
    }
    if (c === '\n') {
      endCommand();
      // A heredoc's body is data; it is kept with the command, for the one that is a shell.
      while (pending.length) {
        const tag = pending.shift(), body = [];
        let at = i + 1;
        while (at < n) {
          let e = src.indexOf('\n', at); if (e < 0) e = n;
          const line = src.slice(at, e);
          at = e + 1;
          if (line.replace(/^\t+/, '') === tag) break;
          body.push(line);
        }
        const owner = out[out.length - 1];
        if (owner) owner.docs.push(body.join('\n'));
        i = at - 1;
      }
      continue;
    }
    if (';&|()'.includes(c)) { endCommand(); continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === '$') dyn = true;
    v += c; has = true;
  }
  endCommand();
  return out;
}

// ── the checkout a command runs in ──────────────────────────────────────────
const git = (dir, args) => {
  try { return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim(); }
  catch { return ''; }
};
const reposOf = (dir) => [...new Set(git(dir, ['remote', '-v']).split('\n').map(l => slugOf(l.split(/\s+/)[1])).filter(Boolean))];
const branchOf = (dir) => git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
// The holds that could be about this checkout. One with no GitHub remote is no held repo.
const holdsHere = (holds, dir) => { const r = reposOf(dir); return holds.filter(h => r.some(x => sameRepo(x, h.repo))); };
const tipsOf = (dir, branch) => [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]
  .map(ref => git(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])).filter(Boolean);

function expand(p, dir, env) {
  const home = env.HOME || '';
  const s = p.replace(/^~(?=\/|$)/, home).replace(/^\$(\{HOME\}|HOME)(?=\/|$)/, home);
  return path.resolve(dir, s);
}

// ── the rules ───────────────────────────────────────────────────────────────
class Refusal { constructor(what, holds) { this.what = what; this.holds = holds; } }
const refuse = (what, holds = []) => { throw new Refusal(what, holds); };

function flagsAndArgs(words, valued) {
  const flags = {}, args = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i], s = w.v;
    if (s === '--') { args.push(...words.slice(i + 1)); break; }
    if (!s.startsWith('-') || s === '-') { args.push(w); continue; }
    const eq = s.indexOf('=');
    if (s.startsWith('--') && eq > 0) { flags[s.slice(0, eq)] = s.slice(eq + 1); continue; }
    if (valued.includes(s)) { flags[s] = words[++i] ? words[i].v : ''; continue; }
    // -Rowner/name, the attached spelling.
    if (!s.startsWith('--') && s.length > 2 && valued.includes(s.slice(0, 2))) { flags[s.slice(0, 2)] = s.slice(2); continue; }
    flags[s] = true;
  }
  return { flags, args };
}

function checkMerge(st, repoFlag, sel, dir) {
  if (!st.read.ok) refuse('a merge, while the holds cannot be read');
  let holds = st.read.holds;
  const url = sel && /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(sel.v);
  const repos = url ? [url[1]] : repoFlag ? [slugOf(repoFlag)].filter(Boolean) : reposOf(dir);
  // No repo to be had: every hold is a candidate.
  if (repos.length) holds = holds.filter(h => repos.some(r => sameRepo(r, h.repo)));
  if (!holds.length) return;
  const byNumber = (num) => { const hit = holds.filter(h => h.pr === num); if (hit.length) refuse(`a merge of PR #${num}`, hit); };
  if (url) return byNumber(Number(url[2]));
  if (sel && sel.dyn) refuse('a merge of a PR named by a variable, in a repo with a hold', holds);
  const s = sel ? sel.v.replace(/^#/, '') : '';
  if (/^\d+$/.test(s)) return byNumber(Number(s));
  const branch = s ? s.replace(/^[^:]+:/, '') : branchOf(dir);
  const hit = holds.filter(h => h.branch === branch);
  if (hit.length) refuse(`a merge of the held branch ${branch}`, hit);
  // A hold with no branch recorded cannot be ruled out by name: ask which PR this is.
  const blind = holds.filter(h => !h.branch);
  if (!blind.length) return;
  let num = 0;
  try {
    num = Number(execFileSync('gh', ['pr', 'view', ...(s ? [s] : []), ...(repoFlag ? ['-R', repoFlag] : []), '--json', 'number', '-q', '.number'],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim());
  } catch {}
  if (!num) refuse('a merge whose PR number could not be learned, in a repo with a hold', blind);
  byNumber(num);
}

function checkGh(st, words, assigns, dir) {
  const { flags, args } = flagsAndArgs(words, ['-R', '--repo', '-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '--match-head-commit', '-X', '--method', '-f', '--field', '--raw-field', '-H', '--header', '-q', '--jq', '--input', '--hostname']);
  const repoFlag = flags['-R'] || flags['--repo'] || assigns.GH_REPO || '';
  if (args[0]?.v === 'pr' && args[1]?.v === 'merge') return checkMerge(st, repoFlag, args[2], dir);
  if (args[0]?.v !== 'api') return;
  const all = words.map(w => w.v).join(' ');
  if (/mergePullRequest|enablePullRequestAutoMerge/.test(all)) {
    // GraphQL names its PR by node id, which says nothing here.
    if (!st.read.ok || st.read.holds.length) refuse('a GraphQL merge, which does not say which PR, while a hold is active', st.read.holds);
    return;
  }
  for (const a of args.slice(1)) {
    const m = /repos\/([^/]+)\/([^/]+)\/pulls\/([^/]+)\/merge/.exec(a.v);
    if (!m) continue;
    if (!st.read.ok) refuse('a merge, while the holds cannot be read');
    const named = /^[\w.-]+$/.test(m[1]) && /^[\w.-]+$/.test(m[2]);
    const repos = named ? [`${m[1]}/${m[2]}`] : repoFlag ? [slugOf(repoFlag)] : reposOf(dir);
    const holds = repos.length ? st.read.holds.filter(h => repos.some(r => sameRepo(r, h.repo))) : st.read.holds;
    const hit = /^\d+$/.test(m[3]) ? holds.filter(h => h.pr === Number(m[3])) : holds;
    if (hit.length) refuse(`a merge call on PR ${m[3]}`, hit);
  }
}

function checkGit(st, words, dir) {
  let i = 0;
  for (; i < words.length && words[i].v.startsWith('-'); i++) {
    if (words[i].v === '-C') dir = expand(words[++i]?.v || '.', dir, st.env);
    else if (words[i].v === '-c') i++;
  }
  if (words[i]?.v !== 'push') return;
  const { args } = flagsAndArgs(words.slice(i + 1), ['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
  const here = branchOf(dir);
  const strip = (r) => r.replace(/^\+/, '').replace(/^refs\/heads\//, '').replace(/^heads\//, '');
  let specs = args.slice(1);
  if (!specs.length) {
    // A bare push goes to the branch of the same name, unless push.default says upstream.
    const upstream = /^(upstream|tracking)$/.test(git(dir, ['config', 'push.default']));
    const dst = upstream ? strip(git(dir, ['config', `branch.${here}.merge`])) : here;
    specs = [{ v: `${here}:${dst || here}`, dyn: false }];
  }
  for (const spec of specs) {
    const colon = spec.v.indexOf(':');
    let src = strip(colon < 0 ? spec.v : spec.v.slice(0, colon));
    let dst = strip(colon < 0 ? spec.v : spec.v.slice(colon + 1));
    if (src === 'HEAD' || src === '@') src = here;
    if (dst === 'HEAD' || dst === '@') dst = here;
    // `:main` deletes; it carries nothing in.
    if (!src || (!TARGETS.includes(dst) && !(spec.dyn && dst.includes('$')))) continue;
    if (!st.read.ok) refuse(`a push onto ${dst}, while the holds cannot be read`);
    const holds = holdsHere(st.read.holds, dir);
    if (!holds.length) continue;
    if (spec.dyn) refuse(`a push onto ${dst} of something named by a variable, in a repo with a hold`, holds);
    const name = src.replace(/^refs\/remotes\/[^/]+\//, '').replace(/^origin\//, '');
    const sha = git(dir, ['rev-parse', '--verify', '-q', `${src}^{commit}`]);
    const hit = holds.filter(h => {
      if (!h.branch) return false;
      if (name === h.branch) return true;
      if (!sha) return false;
      // The held commits under another name: a sha, or a local staging they were merged into.
      return tipsOf(dir, h.branch).some(tip => {
        const base = `refs/remotes/origin/${dst}`;
        const has = (a, b) => { try { execFileSync('git', ['-C', dir, 'merge-base', '--is-ancestor', a, b], { stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } };
        return git(dir, ['rev-parse', '--verify', '-q', base]) !== '' && has(tip, sha) && !has(tip, base);
      });
    });
    if (hit.length) refuse(`a push of the held branch ${hit[0].branch} onto ${dst}`, hit);
  }
}

function checkDeploy(st, what, dirs) {
  if (!st.read.ok) refuse(`${what}, while the holds cannot be read`);
  for (const dir of dirs) {
    const branch = branchOf(dir);
    if (!branch) continue;
    const head = git(dir, ['rev-parse', 'HEAD']);
    const hit = holdsHere(st.read.holds, dir).filter(h => h.branch
      // Detached at the held branch's tip is the same code under no name.
      && (h.branch === branch || (branch === 'HEAD' && tipsOf(dir, h.branch).includes(head))));
    if (hit.length) refuse(`${what} from a checkout on the held branch ${hit[0].branch} (${dir})`, hit);
  }
}

// Words that run the rest of the line as a command.
const WRAPPERS = new Set(['command', 'builtin', 'exec', 'nohup', 'time', 'env', 'sudo', 'nice', 'timeout', 'gtimeout', 'caffeinate', 'xargs', 'stdbuf', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);

function checkCommand(st, cmd, depth) {
  const w = cmd.words.slice();
  const assigns = {};
  for (;;) {
    const head = w[0]?.v;
    if (head === undefined) return;
    const a = /^([A-Za-z_]\w*)=(.*)$/s.exec(head);
    if (a) { assigns[a[1]] = a[2]; w.shift(); continue; }
    if (!WRAPPERS.has(path.basename(head))) break;
    w.shift();
    // `command -v cf-sync` asks where it is and runs nothing.
    if (head === 'command' && /^-[vV]$/.test(w[0]?.v || '')) return;
    while (w[0] && (w[0].v.startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(w[0].v))) {
      if (/^-[uIP]$/.test(w.shift().v)) w.shift();      // `env -u NAME`, `xargs -I {}`
    }
  }
  let name = path.basename(w[0].v), rest = w.slice(1);
  let script = w[0].v;
  if (name === 'cd' || name === 'pushd') {
    const to = rest.find(x => !x.v.startsWith('-'));
    st.dir = expand(to ? to.v : '~', st.dir, st.env);
    return;
  }
  if (name === 'eval') return walk(st, rest.map(x => x.v).join(' '), depth + 1);
  if (SHELLS.has(name) || name === 'source' || name === '.') {
    let k = 0, inline = false, syntaxOnly = false;
    for (; k < rest.length && /^[-+]/.test(rest[k].v); k++) {
      if (/^-[a-z]*c[a-z]*$/.test(rest[k].v)) inline = true;
      if (/^-[a-z]*n[a-z]*$/.test(rest[k].v)) syntaxOnly = true;
      if (rest[k].v === '-o') k++;
    }
    if (syntaxOnly) return;
    if (inline) return rest[k] ? walk(st, rest[k].v, depth + 1) : undefined;
    if (!rest[k]) { for (const d of cmd.docs) walk(st, d, depth + 1); return; }
    script = rest[k].v; name = path.basename(script); rest = rest.slice(k + 1);
  }
  if (name === 'node' && rest[0] && path.basename(rest[0].v) === 'fleet-hold.mjs') { name = 'fleet-hold'; rest = rest.slice(1); }
  if (name === 'fleet-hold' || name === 'fleet-hold.mjs') {
    const verb = rest.find(x => !x.v.startsWith('-'));
    if (verb && (verb.v === 'release' || verb.dyn)) {
      const num = rest.map(x => Number(x.v.replace(/^#/, ''))).find(x => x > 0);
      refuse('fleet-hold release: only the owner releases a hold', st.read.holds.filter(h => !num || h.pr === num));
    }
    return;
  }
  // A message typed into another session starting with `!` would run there as the owner's own.
  if (name === 'fleet-send' && rest.some(x => /^\s*!.*fleet-hold(\.mjs)?\s+release/s.test(x.v))) refuse('typing a fleet-hold release into another session', st.read.holds);
  if (name === 'tmux' && rest.some(x => x.v === 'send-keys') && rest.some(x => /fleet-hold(\.mjs)?\s+release/.test(x.v))) refuse('typing a fleet-hold release into a pane', st.read.holds);
  // Everything below is about a hold; with none, and a file that reads, there is nothing to ask.
  if (st.read.ok && !st.read.holds.length) return;
  if (name === 'gh') return checkGh(st, rest, assigns, st.dir);
  if (name === 'git') return checkGit(st, rest, st.dir);
  if (name === 'cf-sync') {
    const arg = rest.find(x => !x.v.startsWith('-'));
    if (rest.some(x => x.v === '--pm')) return;
    // Bare, it syncs from the checkout recorded in the runtime, wherever it is typed.
    let from = '';
    try { from = fs.readFileSync(path.join(st.env.CLAUDE_FLEET_HOME || path.join(st.env.HOME || '', '.local/libexec/ghostfleet'), '.source'), 'utf8').trim(); } catch {}
    return checkDeploy(st, 'cf-sync', arg ? [expand(arg.v, st.dir, st.env)] : [st.dir, ...(from ? [from] : [])]);
  }
  if (name === 'install.sh') return checkDeploy(st, 'install.sh', [st.dir, path.dirname(expand(script, st.dir, st.env))]);
}

function walk(st, text, depth = 0) {
  if (depth > 4) return;
  for (const c of commands(text)) checkCommand(st, c, depth);
}

// -> null to let it through, or the message to refuse with.
export function judge(payload, env = process.env) {
  const st = { read: readHolds(env), env, dir: payload.cwd || process.cwd() };
  const input = payload.tool_input || {};
  try {
    if (payload.tool_name === 'Bash') walk(st, String(input.command || ''));
    else {
      // The GitHub MCP server's merge tool.
      const repo = input.owner && input.repo ? `${input.owner}/${input.repo}` : '';
      const num = input.pullNumber ?? input.pull_number;
      checkMerge(st, repo, num === undefined ? undefined : { v: String(num) }, st.dir);
    }
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    const L = [`ghostfleet: refused — ${e.what}.`];
    for (const h of e.holds) L.push(`  HELD  ${holdLine(h)}`);
    if (!st.read.ok) L.push(`  ${st.read.file} cannot be read as holds (${st.read.why}). It may hold a PR, so this is refused until the owner repairs or removes it.`);
    L.push('  Do not work around this. Tell the owner what is held and why you wanted to act; only they release it,',
      `  by typing it themselves: ! fleet-hold release <owner/name> <PR number>`);
    return L.join('\n');
  }
  return null;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  const said = judge(JSON.parse(fs.readFileSync(0, 'utf8')));
  if (said) { process.stderr.write(said + '\n'); process.exit(2); }
}
