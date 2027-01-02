#!/usr/bin/env node
// test/helpers/affected.mjs — which groups of test/run.sh a change can break.
//
//     affected.mjs select [<base>]         the group numbers to run, one per line
//     affected.mjs explain [<base>]        the same plan, with every reason in it
//     affected.mjs smoke                   the smoke set's group numbers
//     affected.mjs map [<group>]           every group (or the ones matching) and the files it exercises
//     affected.mjs fanin                   every file, and how many groups reach it
//     affected.mjs check                   the map and the tables cover the suite
//     affected.mjs ci                      the plan job: writes the plan to $GITHUB_OUTPUT
//     affected.mjs passed                  on a push: the pull request's run that passed, whole, on
//                                          these files; exit 1 and the reason when none is certain
//     affected.mjs replay <base> <head>    the plan a commit got, read from git, not the tree
//
// <base> defaults to origin/staging, and the change is everything from where this branch left
// it to the working tree, committed or not. That is what a pull request's CI runs, so a worker
// who runs `./test/run.sh --affected` runs the groups CI will.
//
// WHY A PR DOES NOT RUN THE WHOLE SUITE. Every round of CI was all 437 groups as eight shards,
// 25 to 70 minutes of wall time with macOS runners queued five at a time, and most changes touch
// a few files a few groups exercise. A push to staging or main runs everything, unless the very
// files it holds have already passed everything in their pull request (passedRun, below).
//
// THE MAP IS READ FROM THE SUITE, NOT KEPT BESIDE IT. A table of "group → files" written by hand
// is right on the day it is written and wrong the first time a group starts calling a new
// helper, and nothing says so: the group just stops being selected for the change that breaks
// it. So every run reads run.sh and the tree and works it out again:
//   - a group exercises the files its body names — `$ROOT/bin/fleet-send`, `node
//     test/helpers/x.mjs`, `$FIX/pane.txt`, a bare `fleet-send` on a PATH that holds bin/ —
//     including every file it sed-lifts a function out of, because the lift names the file;
//   - and the files those files reach: from a test helper, every file it names (the daemon a
//     check spawns, `'web'` served as a directory), and from a product file only what runs as
//     that file itself — an import, a `source`, the program an `exec` wrapper becomes, a script
//     it hands node — never another command it calls (see Index.closure for why and the measure);
//   - and everything its `# needs:` providers exercise, and everything the groups it shares a
//     parse run with exercise (an `if` that opens in one and closes in the next);
//   - and the files the preamble functions it calls name (`profile_stub` names its stub).
// Comments are not references: this repo's comments name a great many files, and a code path
// that reads one in a comment does not run it.
//
// WHEN IN DOUBT, EVERYTHING. A selection that leaves out a group a change breaks is the failure
// this must not have; one that runs too much only costs minutes. So the whole suite runs when
//   - a changed file is one the map cannot place: no group reaches it, and it is not prose
//     (markdown, a licence, a picture), whose only readers are the sweeps in the smoke set;
//   - the change touches the machinery every group stands on: run.sh's preamble or epilogue, a
//     file the preamble or epilogue runs, the workflows, this selector, the shard planner or the
//     verdict, the timing tables, the package's dependencies, the client's build config;
//   - a changed file is reached by WIDE_FRACTION of the groups or more. Past that the selection
//     is most of the suite anyway, and a file that wide is shared machinery by another name.
//
// THE SMOKE SET ALWAYS RUNS: the sweeps that read the whole tree or the whole suite, and the few
// seconds-long groups that catch a broad break. It is a table, so `check` holds it to the file:
// every name in it must be a group, and the set must stay seconds long.
import { isMain } from '../../lib/is-main.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { segmentText, parseRuns, providersOf, readTimes, weigh, plan as packShards } from './shard-plan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SUITE = 'test/run.sh';
const die = (msg, code = 2) => { process.stderr.write(msg.replace(/\n?$/, '\n')); process.exit(code); };

// ── the tables, and the only ones ────────────────────────────────────────────
// Groups that run on every pull request. Exact names, held to the file by `check`.
export const SMOKE = [
  'wire format (split_choice)',                                     // the record parser every reader uses
  'no assertion pipes into a short-circuiting reader',              // the pipe sweep, over the suite
  'no wait in the suite waits on a job it did not start',          // the bare-wait sweep, over the suite
  "the suite's counters are assigned by the suite alone",          // the counter sweep, over the suite
  "a group's helpers are in its own text, not the group's above it", // the cut sweep, over the suite
  "a tmux read does not depend on the caller's locale",            // the tmux-read sweep, over the product
  'no real project name in the tree',                               // the name sweep, over every tracked file
  'no withheld name in a PR title or body',                         // the same names, in what a PR says
  'phone client: web/ ships, parses, and is what its source builds',
  'syntax',                                                         // every script parses
  "no tracked file carries this machine's home path",              // a sweep over every tracked file
  'nothing a checkout makes for itself is tracked',                 // the same
  'no file asks whether it is the script being run by itself',      // the isMain sweep, over every tracked script
];
// The smoke set's budget on the slower platform's table: it runs on every PR, twice.
const SMOKE_BUDGET_S = 60;

// Paths whose change runs everything. A prefix ends in '/'.
export const FULL = [
  ['.github/', 'the workflows decide what runs'],
  ['test/helpers/affected.mjs', 'the selector itself'],
  ['test/helpers/shard-plan.mjs', 'the shard planner'],
  ['test/helpers/shard-verdict.sh', 'the verdict'],
  ['test/shard-times.tsv', 'the timing table the shards are packed by'],
  ['test/shard-times.macos.tsv', 'the timing table the shards are packed by'],
  ['package.json', "the package's dependencies"],
  ['pnpm-lock.yaml', "the package's dependencies"],
  ['vite.config.mjs', "the client's build, which every browser group loads"],
  ['scripts/build-client.mjs', "the client's build, which every browser group loads"],
];
// THE BUILT CLIENT: what lib/client-build.mjs writes and git does not hold. A group that serves,
// loads or precaches web/phone.js reads it all the same, so each output stands in the map as what
// it is made of (see withBuilt). When the build was committed, every client change brought a
// rebuilt phone.js and a re-pinned sw.js into its diff, and those two were what reached the groups
// that load the page; without them a change to web/src/adapter.js reached none.
//   READ FROM THE TREE'S lib/client-build.mjs, NEVER SPELLED HERE. run.sh's preamble runs this
// file, and a path it names is one every group runs: a table of the client's sources written
// here made every client change the whole suite. `check` holds the reading to the module's own
// exports, so a rename there cannot leave this reading nothing.
export function builtOf(files) {
  const src = files.get('lib/client-build.mjs');
  if (src == null) return [];                                // a revision from before the build left git
  const str = (n) => (new RegExp(`^export const ${n} = '([^']+)';`, 'm').exec(src) || [])[1];
  const arr = (n) => { const m = new RegExp(`^export const ${n} = \\[([^\\]]*)\\];`, 'm').exec(src); return m && [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]); };
  const entry = str('ENTRY'), worker = str('SW_SOURCE'), bundles = arr('VITE_OUTPUTS');
  if (!entry || !worker || !bundles) return null;
  const at = (f) => `web/${f}`;
  const served = path.posix.basename(worker);
  // What the bundle names when it runs is what its entry names as a sibling output ('./sw.js').
  const named = [...bundles, served].filter((o) => new RegExp(`['"]\\./${o.replace(/\./g, '\\.')}['"]`).test(files.get(at(entry)) || ''));
  return [
    ...bundles.map((o) => [at(o), [at(entry), ...named.filter((n) => n !== o).map(at)]]),
    [at(served), [at(worker)], at(worker)],                  // the worker: its source, read from web/
  ];
}
// A changed file reached by this share of the groups or more runs everything.
export const WIDE_FRACTION = 0.5;
// Prose: when nothing but the sweeps reads it, the smoke set is its whole test.
const PROSE = /(^|\/)(LICENSE[^/]*|NOTICE[^/]*|CHANGELOG[^/]*)$|\.(md|txt|png|jpe?g|gif|webp|ico)$/i;

// ── the tree ─────────────────────────────────────────────────────────────────
const git = (args, opts = {}) => {
  const r = spawnSync('git', args, { cwd: ROOT, timeout: opts.timeout, encoding: opts.encoding ?? 'utf8', maxBuffer: 1 << 30, input: opts.input == null ? undefined : Buffer.from(opts.input) });
  if (r.status !== 0 && !opts.ok) die(`git ${args.join(' ')}: ${String(r.stderr || '').trim()}`);
  return r.status === 0 ? r.stdout : null;
};
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|wav|mp3|mp4|webm|pdf|zip|gz|tgz)$/i;
// The cap is for the tree's other files, which only need reading when they are the kind a group
// can reach. The suite is never one of those: it IS the map, and every plan starts by reading it.
// Capped like the rest, the commit that took test/run.sh past 3 MiB made analyse() die "not in
// this tree", so CI's plan job exited 2 before any shard ran and every PR and staging went red.
const TEXT_MAX = 3 << 20;
const capped = (f, size) => f !== SUITE && !(size <= TEXT_MAX);

// The files of a tree and their text: the working tree (tracked, plus new files git does not
// ignore, so an uncommitted helper counts), or a commit, read through one cat-file.
export function readTree(rev = null) {
  const files = new Map();
  if (rev === null) {
    const list = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
    for (const f of new Set(list)) {
      let text = null;
      try {
        const st = fs.statSync(path.join(ROOT, f));
        if (!st.isFile()) continue;
        if (!BINARY.test(f) && !capped(f, st.size)) text = fs.readFileSync(path.join(ROOT, f), 'utf8');
      } catch { continue; }                     // deleted in the working tree, not yet staged
      files.set(f, text && text.includes('\0') ? null : text);
    }
    return files;
  }
  const list = git(['ls-tree', '-r', '-z', '--name-only', rev]).split('\0').filter(Boolean);
  const want = list.filter((f) => !BINARY.test(f));
  for (const f of list) files.set(f, null);
  const out = git(['cat-file', '--batch'], { input: want.map((f) => `${rev}:${f}`).join('\n') + '\n', encoding: 'buffer' });
  let at = 0;
  for (const f of want) {
    const nl = out.indexOf(10, at);
    const head = out.slice(at, nl).toString();
    const size = Number(head.split(' ')[2]);
    const body = out.slice(nl + 1, nl + 1 + size);
    at = nl + 1 + size + 1;
    if (/ missing$/.test(head) || capped(f, size) || body.includes(0)) continue;
    files.set(f, body.toString('utf8'));
  }
  return files;
}

// ── references ───────────────────────────────────────────────────────────────
// What a code path can run is in its code, not its comments. A shell comment is a line whose
// first word starts with #; a JS/CSS one is /* */ or a // that follows nothing but space. Only
// whole comments come out: anything that might be a string stays in, because a reference
// wrongly kept only widens a selection and one wrongly dropped is a miss.
const JS = /\.(mjs|cjs|js|jsx|ts|tsx|css)$/;
function stripComments(file, text) {
  if (JS.test(file)) {
    return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;{}(])\/\/[^\n]*/g, '$1');
  }
  if (/\.(html|svg|xml)$/.test(file)) return text.replace(/<!--[\s\S]*?-->/g, ' ');
  if (/\.(md|json|tsv|txt|ya?ml|webmanifest)$/.test(file)) return text;
  return text.replace(/^[ \t]*#(?!!)[^\n]*$/gm, '');
}

// Which files a file's references reach out to. Fixtures and prose are what code READS, not
// code that runs something else, so their own words lead nowhere.
const LEAF = /^(test\/fixtures|web\/fixtures|docs)\/|(^|\/)package\.json$|\.(md|txt|tsv|png|jpe?g|gif|webp|ico|woff2?)$/i;

// A leading slash is kept: `$(dirname "$0")/fleet-slot` is a path being built, not a word.
const TOKEN = /\/?[A-Za-z0-9_.@+~-]+(?:\/[A-Za-z0-9_.@+~-]*)*/g;

// HOW A FILE RUNS ANOTHER decides what a bare word in it can mean.
//   shell (the suite, bin/ scripts, hooks, tmux): a command word is a command, run by PATH.
//   node: a command is a quoted string handed to spawn/exec ('fleet-send'); an unquoted word
//     is an identifier.
//   client (the browser's code): runs no command at all. 'fleet-spawn' in web/api.js is the
//     name of a tool it asks the server for, and reading it as bin/fleet-spawn tied every
//     screen to every command.
// Test code: the suite's helpers, and the test folders and *.test.* files of the parts that
// carry their own.
const isTest = (f) => f === SUITE || /(^|\/)tests?\//.test(f) || /\.test\.[cm]?[jt]sx?$/.test(f);
const CLIENT = /^(web|ee\/team\/web)\/|\.(jsx|tsx|css|html|svg)$/;
const kindOf = (f) => (!f || f === SUITE ? 'shell' : CLIENT.test(f) ? 'client' : JS.test(f) ? 'node' : 'shell');
// The product's own name, which is also bin/ghostfleet. It is the name of the config directory,
// the plugin, the MCP server and the tmux sockets as well, so as a word it is nearly never a
// call to the launcher. A path to it (`$ROOT/bin/ghostfleet`, `"$HERE/ghostfleet"`) still is.
const STOPWORDS = new Set(['ghostfleet']);

export class Index {
  constructor(files) {
    this.files = files;                                   // Map path -> text|null
    this.paths = new Set(files.keys());
    this.dirs = new Map();                                // dir -> [files under it]
    this.base = new Map();                                // basename -> [paths]
    for (const f of this.paths) {
      const b = f.slice(f.lastIndexOf('/') + 1);
      if (!this.base.has(b)) this.base.set(b, []);
      this.base.get(b).push(f);
      for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) {
        const d = f.slice(0, i);
        if (!this.dirs.has(d)) this.dirs.set(d, []);
        this.dirs.get(d).push(f);
      }
    }
    this.edges = new Map();
    this.strong = new Map();
  }

  // A basename that stands for one file on its own: unique in the tree, and shaped like a
  // filename (an extension, or a hyphenated command) rather than like a word of prose.
  byBasename(b) {
    const hits = this.base.get(b);
    if (!hits || hits.length !== 1) return null;
    if (b.length < 5 || !/[.\-_]/.test(b)) return /^bin\/[^/]+$/.test(hits[0]) && b.length >= 6 ? hits[0] : null;
    return hits[0];
  }

  // Resolve one token found in `from` (a file, or '' for the suite) to the files it names.
  resolve(tok, from, quoted, pathy, aliases, out, lit = false) {
    // Built onto something (`…)/x`, `${X}/x`): a path, wherever it sits on the line.
    const built = tok.startsWith('/');
    if (built) { quoted = false; lit = true; }
    const t = tok.replace(/^\/+/, '').replace(/\/+$/, '');
    if (!t) return;
    const segs = t.split('/');
    const fromDir = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
    // DIRECTORIES COUNT ONLY IN TEST CODE. A test that serves web/ or sweeps bin/ exercises what
    // is in it; product code that names a directory is nearly always building one path inside
    // it (`$(cd "$(dirname "$0")/../lib" && pwd)/fleet-env.mjs`), and reading that as "all of
    // lib" made every command reach every file. Nor does a directory the reader itself sits in:
    // `path.resolve(here, '../..')` is the repository root, a base and not a reference.
    const dirsCount = !from || isTest(from);
    const add = (p) => {
      if (this.paths.has(p)) { out.add(p); return true; }
      // A bare word only counts as a directory when it is what a join comes to
      // (`path.join(ROOT, 'web')`); `bin` in a sentence is not a reference to bin/. Nor is a
      // PATH entry: `PATH="$ROOT/bin:$PATH"` lets a group call commands by name, and each name
      // it calls is its own reference.
      if (this.dirs.has(p) && dirsCount && (segs.length > 1 || quoted) && !pathy && !(from + '/').startsWith(p + '/')) {
        for (const f of this.dirs.get(p)) out.add(f);
        return true;
      }
      return false;
    };
    // `$FIX/pane.txt`, where FIX="$ROOT/test/fixtures": the token arrives as FIX/pane.txt.
    if (aliases && aliases.has(segs[0])) {
      const p = path.posix.normalize(aliases.get(segs[0]) + (segs.length > 1 ? '/' + segs.slice(1).join('/') : ''));
      if (add(p)) return;
    }
    // The longest tail of the token that is a path, from the tree's root or from the file's own
    // directory: `ROOT/bin/x` is bin/x, `HERE/../lib/y.sh` from bin/ is lib/y.sh. A tail that
    // starts by climbing is only ever relative to the file, and only as the whole token.
    const kind = kindOf(from);
    const last = segs[segs.length - 1];
    const ext = /\.[A-Za-z0-9]+$/.test(last);
    if (segs.length === 1 && !quoted) {
      // A bare word, which can be a call only where the file's kind says so (see kindOf):
      // always in shell, quoted in node, and in client code only with an extension ('phone.js'
      // in a precache list). Never a sibling by accident: 'ghostfleet' in bin/fleet-ghost.mjs
      // is the config directory's name, not bin/ghostfleet.
      if (STOPWORDS.has(t) || (kind === 'client' && !ext) || (kind === 'node' && !ext && !lit)) return;
      if (!add(t)) { const f = this.byBasename(t); if (f) out.add(f); }
      return;
    }
    for (let i = 0; i < segs.length; i++) {
      const tail = segs.slice(i).join('/');
      if (!tail || tail === '.' || tail === '..') continue;
      const climbs = segs[i] === '.' || segs[i] === '..';
      if (climbs && i > 0 && segs[i - 1] !== '.' && segs[i - 1] !== '..') continue;
      if (!climbs && add(path.posix.normalize(tail))) return;
      if (fromDir && add(path.posix.normalize(`${fromDir}/${tail}`))) return;
    }
    // Last, `$BIN/fleet-send`: a variable's directory and the bare name of a file that stands
    // for itself (see byBasename). A longer path that the tree does not hold
    // (`.config/ghostfleet/serve.json`) is a place on some machine, not a file here.
    if (STOPWORDS.has(last)) return;
    if (segs.length > 2 || (segs.length === 2 && !/^[A-Za-z_]\w*$/.test(segs[0]))) return;
    if (kind === 'client' && !ext) return;
    const f = this.byBasename(last);
    if (f) out.add(f);
  }

  // Every file a text names. `aliases`: VAR -> repo-relative dir, from `VAR="$ROOT/dir"`.
  refs(text, from, aliases = null) {
    const out = new Set();
    // `path.join(ROOT, 'bin', 'fleet-know.mjs')` names ONE file, bin/fleet-know.mjs. Read
    // segment by segment it names the whole of bin/ — and `'test'`, the shell builtin in a list
    // of commands, named the whole of test/: 422 of 437 groups reached every file. So a join's
    // literal arguments are put back together first, and a bare directory name counts only as
    // what a join or resolve call comes to (`path.join(ROOT, 'web')`, a directory it serves).
    text = text.replace(/\b(join|resolve)\(([^()]*)\)/g, (m, fn, args) => {
      const lits = [...args.matchAll(/(['"`])([^'"`$]*)\1/g)].map((x) => x[2]).filter(Boolean);
      return lits.length ? `${fn}(\u0001${lits.join('/')}\u0001)` : m;
    });
    const local = new Map(aliases || []);
    // `FIX="$ROOT/test/fixtures"` defines a base and reads nothing; what it reads is each
    // `$FIX/<file>` after it. Left in, the preamble's one alias made every fixture "machinery"
    // that every group runs.
    text = text.replace(/(^|[\s;(&|])((?:local\s+|export\s+)?([A-Za-z_]\w*)=["']?\$\{?ROOT\}?["']?\/([A-Za-z0-9_.@+~/-]+)["']?)/gm, (m, pre, all, v, dir) => {
      const d = dir.replace(/\/+$/, '');
      if (!this.dirs.has(d)) return m;
      local.set(v, d);
      return pre;
    });
    for (const m of text.matchAll(TOKEN)) {
      const before = text[m.index - 1], after = text[m.index + m[0].length];
      const quoted = before === '\u0001' && after === before;
      // A string literal that is exactly the word. Not a backtick: in this repo's JS that is
      // markdown inside a message (`fleet-ghost`), not a command being run.
      const lit = quoted || ((before === "'" || before === '"') && after === before);
      this.resolve(m[0], from, quoted, after === ':', local, out, lit);
    }
    out.delete(from);
    return out;
  }

  // The files a file names, from its code. Cached: every group's closure walks the same graph.
  edgesOf(f) {
    if (this.edges.has(f)) return this.edges.get(f);
    const text = this.files.get(f);
    const code = text == null || LEAF.test(f) || f === SUITE ? null : stripComments(f, text);
    const e = code == null ? new Set() : this.refs(code, f);
    // Product code does not run the suite's helpers. When it names one (a git hook that runs
    // the name sweep, a message that says which helper enforces a rule) the edge would hand
    // every product file the sweep's reach, which is the whole tree.
    if (!isTest(f)) for (const g of e) if (isTest(g)) e.delete(g);
    this.edges.set(f, e);
    // WHAT IT RUNS AS ITSELF: the subset of its references that is its own code running, the
    // only edges a product file's closure follows (see closure).
    //   JS: what it imports, statically or not, and a stylesheet's @import.
    //   Shell: the whole line of a `source`/`.` (the path is usually built,
    //     `. "$(cd "$(dirname "$0")/../lib" && pwd)/model-kind.sh"`, and the capture of a literal
    //     caught only `$(cd`); the whole line of an `exec`, since a wrapper that execs
    //     `node "$BIN_DIR/fleet-serve.mjs"` IS the server; and a script handed to an interpreter
    //     (`node "$HERE/../lib/know.mjs"`), which is the command's implementation, not a peer.
    //   Client: every client file it names, which a page loads (`<script src>`, a precache list).
    const strong = new Set();
    if (code != null) {
      const take = (t) => { for (const g of this.refs(t, f)) if (e.has(g)) strong.add(g); };
      if (kindOf(f) === 'client') { for (const g of e) if (CLIENT.test(g)) strong.add(g); }
      if (JS.test(f)) {
        for (const m of code.matchAll(/\b(?:import|export)\s+(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|\b(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)|@import\s+(?:url\()?['"]([^'"]+)['"]/g)) take(`'${m[1] || m[2] || m[3]}'`);
      } else {
        for (const l of code.split('\n')) {
          if (/^[ \t]*(?:source|\.|exec)[ \t]+[^<>&0-9 \t]/.test(l)) { take(l); continue; }
          for (const m of l.matchAll(/\b(?:node|bash|sh|python3)(?:[ \t]+-[-\w=]+)*[ \t]+(["']?[^ \t;|&)]+)/g))
            if (/\.(?:m?js|cjs|sh|py)["']?$/.test(m[1])) take(m[1]);
        }
      }
    }
    this.strong.set(f, strong);
    // SERVING A FILE IS NOT RUNNING IT. The daemon names the client's files to serve them, to
    // precache them, to hash them; none of that runs the client, and through those names every
    // group that starts the daemon to call its API (111 of them name it) reached every
    // stylesheet, so a CSS change was the whole suite. Code that is not the client reaches the
    // client only by importing it; what loads the page in a browser is test code, which names it.
    if (!isTest(f) && kindOf(f) !== 'client') for (const g of e) if (CLIENT.test(g) && !strong.has(g)) e.delete(g);
    return e;
  }

  // WHAT A GROUP REACHES: everything its test code names, and from each product file only what
  // that file runs as itself (its imports, sources, execs, and the scripts it hands an
  // interpreter), to any depth. A call from one command to ANOTHER is not followed. Followed,
  // the product's commands reach one another in a chain through every one of them (fleet-send
  // can hibernate, which wakes a ghost, which reads the project map...), every group that ran
  // any command reached every file, and any change to bin/ ran the whole suite; and which link
  // of such a chain a group exercises depends on arguments no reading of the text can see.
  // Measured over the 233 failing groups of 124 red PR runs: following no product-to-product
  // call selected every group that was red because of its diff (the misses were all flaky
  // rows, red on push runs and unrelated branches too), where following one or two calls
  // sent 8 or 9 of the last 25 merged PRs to the whole suite for no further catch.
  //   A test's OWN calls are followed at no cost: the helper that spawns the daemon is the group
  // exercising the daemon. Charged as a hop, a group running pair-check.mjs did not reach the
  // server pair-check starts, and a PR that changed the policy the server sends, and so made
  // pair-check's row red on both platforms, did not select the group.
  closure(seed) {
    const seen = new Set(seed);
    const todo = [...seed];
    while (todo.length) {
      const f = todo.pop();
      const e = this.edgesOf(f);
      for (const g of isTest(f) ? e : this.strong.get(f)) if (!seen.has(g)) { seen.add(g); todo.push(g); }
    }
    seen.delete(SUITE);
    return seen;
  }
}

// ── the suite ────────────────────────────────────────────────────────────────
// run.sh as groups, each with the files it exercises. An old run.sh (replay) may predate the
// epilogue marker; its last group then runs to the end of the file.
// The tree as a group reads it: plus each built file the tree does not hold (see builtOf). Its
// text names the files it is made of, as imports, so each is a strong edge and a group that
// reaches the output reaches them and what they import. The worker is its source with one line
// stamped, so it is that source's text, read from web/ where it is served: there its precache
// list's './api.js' is web/api.js, and from web/src/ it named nothing at all.
export function withBuilt(files) {
  const built = builtOf(files) || [];
  if (!built.length) return files;
  const out = new Map(files);
  for (const [f, from, as] of built) {
    if (out.has(f)) continue;
    out.set(f, `${as ? `${files.get(as) || ''}\n` : ''}${from.map((p) => `import '${p}';`).join('\n')}\n`);
  }
  return out;
}

export function analyse(files) {
  files = withBuilt(files);
  let text = files.get(SUITE);
  if (text == null) die(`${SUITE} is not in this tree`);
  if (!/^# ── epilogue/m.test(text)) text += '\n# ── epilogue (none in this revision)\n';
  const seg = segmentText(text);
  const { lines, groups, epi } = seg;
  const idx = new Index(files);
  const strip = (s) => stripComments(SUITE, s);

  // The preamble: its aliases, its functions' references (a group that calls `profile_stub`
  // runs what profile_stub names), and what its own top level runs — which every group does.
  const pre = lines.slice(0, groups[0].start).join('\n');
  const aliases = new Map();
  for (const m of pre.matchAll(/^([A-Za-z_]\w*)="\$ROOT\/([^"$]+)"/gm)) if (idx.dirs.has(m[2])) aliases.set(m[1], m[2]);
  const fns = new Map();
  const preLines = lines.slice(0, groups[0].start);
  const topLevel = [];
  for (let i = 0; i < preLines.length; i++) {
    const m = /^([A-Za-z_][\w-]*)\(\)\s*\{/.exec(preLines[i]);
    if (!m) { topLevel.push(preLines[i]); continue; }
    let j = i;
    if (!/\}\s*$/.test(preLines[i]) || /\{\s*$/.test(preLines[i])) while (j + 1 < preLines.length && !/^\}/.test(preLines[j]) && !(j > i && /^\S/.test(preLines[j + 1]) && /\}\s*$/.test(preLines[j]))) j++;
    fns.set(m[1], idx.refs(strip(preLines.slice(i, j + 1).join('\n')), '', aliases));
    i = j;
  }
  // MACHINERY IS WHAT THE TOP LEVEL RUNS OUT OF THE CHECKOUT, not every file it names. The
  // preamble reaps orphan daemons by name (`pgrep -f 'fleet-serve'`, a `--title=` tag on a path
  // under the run's own tmp dir), and read as references those made the server and the 160
  // files it imports into something every group runs, so a change to any of them was the
  // whole suite. A line that runs a file of ours spells it from $ROOT.
  const runsOurs = (l) => /\$\{?ROOT\}?\//.test(l) || /"\$ROOT"\//.test(l);
  const machinery = idx.closure(new Set([
    ...idx.refs(strip(topLevel.filter(runsOurs).join('\n')), '', aliases),
    ...idx.refs(strip(lines.slice(epi).filter(runsOurs).join('\n')), '', aliases),
  ]));

  // Each group's own references: its text, and the preamble functions it calls.
  const own = groups.map((g) => {
    const body = strip(lines.slice(g.start, g.end).join('\n'));
    const r = idx.refs(body, '', aliases);
    for (const [fn, refs] of fns) if (new RegExp(`(^|[^\\w-])${fn.replace(/[-]/g, '\\-')}([^\\w-]|$)`, 'm').test(body)) for (const f of refs) r.add(f);
    return r;
  });
  // A group that runs the suite again (`"$ROOT/test/run.sh" "<filter>" ...`, to prove a run
  // leaves the fleet that started it alone) exercises the groups its filters keep.
  const nested = groups.map((g) => {
    const body = lines.slice(g.start, g.end).join('\n');
    const out = new Set();
    if (!/test\/run\.sh["'\s]/.test(body)) return out;
    for (const m of body.matchAll(/"([^"$`\\]{8,})"/g))
      groups.forEach((h, j) => { if (j !== groups.indexOf(g) && h.name.includes(m[1])) out.add(j); });
    return out;
  });
  // ...widened by the groups it cannot run without: its providers (transitively) and its
  // parse run, whose shared `if` can sit in either half.
  const runs = parseRuns(seg);
  const runOf = new Map();
  for (const [a, b] of runs) for (let k = a; k <= b; k++) runOf.set(k, [a, b]);
  const providers = groups.map((_, k) => providersOf(groups, k));
  const upstream = (k) => {
    const seen = new Set([k]), todo = [k];
    while (todo.length) {
      const c = todo.pop();
      const [a, b] = runOf.get(c);
      for (const m of [...providers[c], ...Array.from({ length: b - a + 1 }, (_, i) => a + i)])
        if (!seen.has(m)) { seen.add(m); todo.push(m); }
    }
    return seen;
  };
  const deps = groups.map((_, k) => {
    const seed = new Set();
    for (const m of upstream(k)) {
      for (const f of own[m]) seed.add(f);
      for (const n of nested[m]) for (const u of upstream(n)) for (const f of own[u]) seed.add(f);
    }
    return idx.closure(seed);
  });
  // Who needs a group, so a change to a provider's body reaches the groups standing on it.
  const dependents = groups.map(() => []);
  providers.forEach((ps, k) => ps.forEach((m) => dependents[m].push(k)));
  return { seg, idx, groups, lines, epi, runs, runOf, providers, dependents, deps, machinery, own };
}

// The groups a set of indexes cannot run without, added: providers and parse runs, to a fixpoint.
function closeOver(a, keep) {
  const todo = [...keep];
  while (todo.length) {
    const k = todo.pop();
    const [x, y] = a.runOf.get(k);
    for (const m of [...a.providers[k], ...Array.from({ length: y - x + 1 }, (_, i) => x + i)])
      if (!keep.has(m)) { keep.add(m); todo.push(m); }
  }
  return keep;
}

// THE SET EVERY PULL REQUEST RUNS: the named sweeps above, and every group the map reads as
// reaching nothing. Such a group tests its own body (a naming rule written out in the group, a
// property of bash or of node, the preamble's own reaper), so no diff can be traced to it; when
// in doubt it runs, and since it reaches nothing it costs seconds. `check` holds the whole set
// to SMOKE_BUDGET_S, which is what would notice a slow group whose references stopped reading.
export function smokeOf(a) {
  const named = SMOKE.map((nm) => a.groups.findIndex((g) => g.name === nm)).filter((k) => k >= 0);
  const blind = a.groups.map((_, k) => k).filter((k) => !a.deps[k].size && !named.includes(k));
  return [...named, ...blind].sort((x, y) => x - y);
}

// ── the change ───────────────────────────────────────────────────────────────
// What changed between <base> and <head> (a commit, or null for the working tree), as
// { path, status } plus the line ranges of run.sh's new side that changed.
export function changes(base, head = null) {
  const range = head ? [base, head] : [base];
  const out = [];
  const raw = git(['diff', '--name-status', '-z', '--no-renames', ...range]).split('\0').filter(Boolean);
  for (let i = 0; i < raw.length; i += 2) out.push({ status: raw[i][0], path: raw[i + 1] });
  if (!head) for (const f of git(['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(Boolean)) out.push({ status: 'A', path: f });
  const hunks = [];
  if (out.some((c) => c.path === SUITE)) {
    const d = git(['diff', '-U0', '--no-renames', ...range, '--', SUITE]);
    for (const m of d.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(m[1]), len = m[2] === undefined ? 1 : Number(m[2]);
      // A pure deletion is "after line <start>": the lines either side of the cut.
      hunks.push(len ? [start, start + len - 1] : [Math.max(1, start), start + 1]);
    }
  }
  return { files: out, hunks };
}

// THE SELECTION. Returns { full: reason|null, keep: Set<index>, why: Map<index, [reasons]>, notes }.
export function select(a, ch) {
  const why = new Map();
  const add = (k, r) => { if (!why.has(k)) why.set(k, []); if (why.get(k).length < 4) why.get(k).push(r); };
  const fulls = [];
  const notes = [];
  const reach = new Map();                                  // file -> [group indexes]
  a.deps.forEach((ds, k) => { for (const f of ds) { if (!reach.has(f)) reach.set(f, []); reach.get(f).push(k); } });
  const wide = Math.ceil(a.groups.length * WIDE_FRACTION);

  for (const { path: f, status } of ch.files) {
    if (f === SUITE) continue;
    const rule = FULL.find(([p]) => (p.endsWith('/') ? f.startsWith(p) : f === p));
    if (rule) { fulls.push(`${f}: ${rule[1]}`); continue; }
    if (a.machinery.has(f)) { fulls.push(`${f}: run.sh's preamble or epilogue runs it, so every group does`); continue; }
    const ks = reach.get(f) || [];
    if (ks.length >= wide) { fulls.push(`${f}: ${ks.length} of ${a.groups.length} groups reach it (the line is ${wide})`); continue; }
    if (!ks.length) {
      if (PROSE.test(f)) { notes.push(`${f}: prose, read by the smoke set's sweeps`); continue; }
      fulls.push(`${f}: ${status === 'D' ? 'deleted, and' : ''} no group reaches it, so nothing says what it can break`);
      continue;
    }
    for (const k of ks) add(k, f);
  }

  if (ch.files.some((c) => c.path === SUITE)) {
    const firstGroup = a.groups[0].start + 1;               // 1-based line numbers from here
    const epiLine = a.epi + 1;
    for (const [s, e] of ch.hunks) {
      if (s < firstGroup) { fulls.push(`test/run.sh:${s}: the preamble, which every group runs`); continue; }
      if (e >= epiLine) { fulls.push(`test/run.sh:${Math.max(s, epiLine)}: the epilogue, which every group runs`); continue; }
      a.groups.forEach((g, k) => {
        if (g.start + 1 <= e && g.end >= s) {
          add(k, `its body in test/run.sh changed (line ${Math.max(s, g.start + 1)})`);
          // A provider's body is its dependents' setup.
          const todo = [k];
          while (todo.length) for (const d of a.dependents[todo.pop()]) if (!why.has(d) || !why.get(d).some((r) => r.startsWith('needs'))) { add(d, `needs "${g.name}", whose body changed`); todo.push(d); }
        }
      });
    }
  }

  if (fulls.length) return { full: fulls, keep: new Set(a.groups.map((_, k) => k)), why, notes };
  const keep = new Set(why.keys());
  for (const k of smokeOf(a)) { keep.add(k); add(k, 'the smoke set'); }
  const before = new Set(keep);
  closeOver(a, keep);
  for (const k of keep) if (!before.has(k)) add(k, 'a group in the plan cannot run without it');
  return { full: null, keep, why, notes };
}

// ── commands ─────────────────────────────────────────────────────────────────
function mergeBase(base) {
  if (git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { ok: true }) === null)
    die(`no such base: ${base}. Fetch it first (git fetch origin staging), or name another.`);
  return git(['merge-base', base, 'HEAD']).trim();
}

function planFor(baseArg, headArg = null) {
  const files = readTree(headArg);
  const a = analyse(files);
  const base = headArg ? git(['merge-base', baseArg, headArg]).trim() : mergeBase(baseArg);
  const ch = changes(base, headArg);
  return { a, ch, s: select(a, ch), base, tree: files };
}

function describe({ a, ch, s }, out = console.log) {
  const total = a.groups.length;
  const ux = readTimes(path.join(ROOT, 'test', 'shard-times.tsv'));
  const mac = readTimes(path.join(ROOT, 'test', 'shard-times.macos.tsv'));
  const gs = [...s.keep].sort((x, y) => x - y).map((k) => a.groups[k]);
  out(`${ch.files.length} file(s) changed: ${ch.files.map((c) => c.path).join(' ') || '(none)'}`);
  if (s.full) {
    out(`\nTHE WHOLE SUITE (${total} groups), because:`);
    for (const r of s.full) out(`  - ${r}`);
  } else {
    out(`\n${gs.length} of ${total} groups, ~${Math.round(weigh(gs, ux) / 60)} min on Linux and ~${Math.round(weigh(gs, mac) / 60)} min on macOS of the suite's ${Math.round(weigh(a.groups, ux) / 60)} / ${Math.round(weigh(a.groups, mac) / 60)}:`);
    for (const k of [...s.keep].sort((x, y) => x - y)) out(`  ${String(k + 1).padStart(3)}  ${a.groups[k].name}\n         ${s.why.get(k).join('; ')}`);
  }
  for (const n of s.notes) out(`  (${n})`);
}

async function main([cmd, ...args]) {
  if (cmd === 'select' || cmd === 'explain') {
    const p = planFor(args[0] || 'origin/staging');
    if (cmd === 'explain') return describe(p);
    for (const k of [...p.s.keep].sort((x, y) => x - y)) console.log(k + 1);
    // The reason travels on stderr, so `select` stays a list a caller can read.
    if (p.s.full) process.stderr.write(`affected: the whole suite — ${p.s.full[0]}${p.s.full.length > 1 ? ` (and ${p.s.full.length - 1} more)` : ''}\n`);
  } else if (cmd === 'replay') {
    if (args.length < 2) die('usage: affected.mjs replay <base> <head> [--json]');
    const p = planFor(args[0], args[1]);
    if (args.includes('--json')) {
      const gs = [...p.s.keep].sort((x, y) => x - y).map((k) => p.a.groups[k]);
      const est = (t) => Math.round(weigh(gs, readTimes(path.join(ROOT, 'test', t))));
      const seg = segmentText(p.tree.get(SUITE));
      const keep = p.s.full ? null : p.s.keep;
      const all = p.s.full ? p.a.groups : gs;
      console.log(JSON.stringify({ base: p.base, total: p.a.groups.length, full: p.s.full,
        files: p.ch.files.map((c) => c.path), groups: gs.map((g) => g.name),
        seconds: { ubuntu: est('shard-times.tsv'), macos: est('shard-times.macos.tsv') },
        shards: { ubuntu: shardsFor('shard-times.tsv', seg, all, keep), macos: shardsFor('shard-times.macos.tsv', seg, all, keep) } }));
    } else describe(p);
  } else if (cmd === 'smoke') {
    const a = analyse(readTree());
    for (const k of smokeOf(a)) console.log(k + 1);
  } else if (cmd === 'map') {
    const a = analyse(readTree());
    a.groups.forEach((g, k) => {
      if (args[0] && !g.name.includes(args[0])) return;
      console.log(`${k + 1}\t${g.name}\n\t${[...a.deps[k]].sort().join(' ') || '(nothing)'}`);
    });
  } else if (cmd === 'fanin') {
    const a = analyse(readTree());
    const n = new Map();
    a.deps.forEach((ds) => { for (const f of ds) n.set(f, (n.get(f) || 0) + 1); });
    for (const f of [...a.idx.paths].sort((x, y) => (n.get(y) || 0) - (n.get(x) || 0) || x.localeCompare(y))) console.log(`${n.get(f) || 0}\t${f}`);
  } else if (cmd === 'check') {
    const a = analyse(readTree());
    const bad = [];
    for (const nm of SMOKE) {
      const c = a.groups.filter((g) => g.name === nm).length;
      if (c !== 1) bad.push(`the smoke set names "${nm}", which is ${c ? `${c} groups` : 'no group'}`);
    }
    for (const [p] of FULL) if (!(p.endsWith('/') ? [...a.idx.paths].some((f) => f.startsWith(p)) : a.idx.paths.has(p))) bad.push(`FULL names ${p}, which is not in the tree`);
    // The built client as read (builtOf) is what the build writes, all of it, and is made of
    // files the tree holds; the outputs themselves the tree must not hold.
    const tree = readTree();
    const built = builtOf(tree);
    const wrote = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./lib/client-build.mjs').then((m) => console.log(m.OUTPUTS.map((f) => 'web/' + f).join(' ')))"], { cwd: ROOT, encoding: 'utf8' });
    const outs = wrote.status === 0 ? wrote.stdout.trim().split(/\s+/).filter(Boolean) : null;
    if (built === null) bad.push('lib/client-build.mjs no longer reads as ENTRY, SW_SOURCE and VITE_OUTPUTS: builtOf reads it, and now reads nothing');
    else if (tree.has('lib/client-build.mjs')) {
      if (!outs) bad.push(`lib/client-build.mjs did not say what it writes: ${String(wrote.stderr || '').trim().split('\n')[0]}`);
      else {
        for (const f of outs) if (!built.some(([o]) => o === f)) bad.push(`the build writes ${f}, which builtOf does not read`);
        for (const [o] of built) if (!outs.includes(o)) bad.push(`builtOf reads ${o}, which the build does not write`);
      }
      for (const [o, from] of built) {
        if (tree.has(o)) bad.push(`${o} is built, and git holds it or does not ignore it: a built file is never committed`);
        for (const p of from) if (!tree.has(p) && !built.some(([x]) => x === p)) bad.push(`builtOf says ${o} is made of ${p}, which is not in the tree`);
      }
    }
    const smoke = smokeOf(a).map((k) => a.groups[k]);
    const mac = readTimes(path.join(ROOT, 'test', 'shard-times.macos.tsv'));
    const w = weigh(smoke, mac);
    if (w > SMOKE_BUDGET_S) bad.push(`the smoke set takes ~${Math.round(w)}s on macOS, past its ${SMOKE_BUDGET_S}s budget: ${smoke.filter((g) => !SMOKE.includes(g.name)).map((g) => `"${g.name}"`).join(', ') || 'the named sweeps alone'} ${smoke.length > SMOKE.length ? 'reach nothing the map can read, so they run on every PR' : ''}`);
    if (bad.length) die(`the selector does not cover the suite:\n  ${bad.join('\n  ')}`, 1);
    const blind = smoke.length - SMOKE.length;
    console.log(`${a.groups.length} groups; smoke set of ${smoke.length} (${SMOKE.length} named, ${blind} that reach nothing and so always run), ~${Math.round(w)}s on macOS`);
  } else if (cmd === 'ci') {
    await ci();
  } else if (cmd === 'passed') {
    const p = await passedRun(analyse(readTree()));
    console.log(p.run || p.why);
    if (!p.run) process.exitCode = 1;
  } else {
    die('usage: affected.mjs select|explain [<base>] | smoke | map [<group>] | fanin | check | ci | passed | replay <base> <head> [--json]');
  }
}

// ── a push of files that have already passed ─────────────────────────────────
// A push runs the whole suite because two pull requests can each be green and break the branch
// together. When the pull request was up to date with the branch, though, the merge makes exactly
// the files its own run tested, and the push run held four of the five macOS machines for an hour
// to say the same again. So a push asks GitHub one question: has a pull request's run of this
// workflow passed, whole, on exactly these files? The plan asks it, and the verdict asks it again
// by itself (`passed`).
//
// ONLY CERTAINTY COUNTS. Every `no(...)` below is a way the answer could be wrong, and so is any
// answer that does not come, or does not read: each of them is the whole suite, with the reason.
//
// WHAT THE RUN TESTED IS READ FROM THE RUN. A pull_request run checks out GitHub's merge of the
// head into the base of that moment, and neither is in the run's head_sha: a pull request
// opened against another branch and pointed at this one later keeps a green run over other files.
// The run's `referenced_workflows` names that merge commit, and it gives both things that matter:
// its tree, which has to be this push's, and its first parent, the base the run's plan was
// worked out from. The same selector over the same diff then says if that plan was everything.
export const LEGS = ['ubuntu-latest', 'macos-latest', 'ubuntu-24.04'];
const ASK_MS = Number(process.env.CF_ASK_MS) || 15000;      // one answer
const ASK_ALL_MS = 90000;                                   // all of them, inside the jobs' 5 minutes
const SHA = /^[0-9a-f]{40}$/;
class Unsure extends Error {}
const no = (why) => { throw new Unsure(why); };

// One answer of GitHub's API, as JSON. A token that may not read a thing is refused even where
// everybody may (the verdict's reads runs, and not necessarily pull requests), so a refused token
// is followed by the same question without one. A failure on the way is asked again; a refusal is not.
async function ask(route, until) {
  const url = `${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${process.env.GITHUB_REPOSITORY}/${route}`;
  const what = `GitHub's answer about ${route.split('?')[0]}`;
  let token = process.env.GH_TOKEN || '', why = 'was not asked for in time';
  for (let i = 0; i < 3 && Date.now() < until; i++) {
    let status, text;
    try {
      const r = await fetch(url, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'suite-plan', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(Math.max(1, Math.min(ASK_MS, until - Date.now()))),
      });
      status = r.status;
      text = await r.text();
    } catch (e) { why = e.name === 'TimeoutError' ? 'came too late' : 'was cut off or never came'; continue; }
    if (status >= 500) { why = `was an error (${status})`; continue; }
    if (status !== 200 && token) { token = ''; continue; }
    if (status !== 200) no(`${what} was refused (${status})`);
    try { return JSON.parse(text); } catch { no(`${what} was ${text ? 'not JSON' : 'empty'}`); }
  }
  return no(`${what} ${why}`);
}
// A list GitHub pages: the whole of it in one page, or it is not known.
async function askAll(route, key, until) {
  const r = await ask(`${route}${route.includes('?') ? '&' : '?'}per_page=100`, until);
  if (!Array.isArray(r?.[key]) || r.total_count !== r[key].length) no(`GitHub's list of ${key} did not come whole`);
  return r[key];
}

// { run: 'run <number> (<url>)' }, or { why } when there is none or it is not certain.
export async function passedRun(a) {
  try { return { run: await findRun(a) }; } catch (e) {
    return { why: e instanceof Unsure ? e.message : `what GitHub answered could not be read (${e.name})` };
  }
}
async function findRun(a) {
  const env = process.env, until = Date.now() + ASK_ALL_MS;
  const repo = env.GITHUB_REPOSITORY, sha = env.GITHUB_SHA;
  const branch = (/^refs\/heads\/(.+)$/.exec(env.GITHUB_REF || '') || [])[1];
  const workflow = (/^[^/]+\/[^/]+\/(.+?)@/.exec(env.GITHUB_WORKFLOW_REF || '') || [])[1];
  if (!repo || !branch || !workflow || !env.GITHUB_EVENT_PATH) no('this is not a push that GitHub describes');
  const before = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).before;
  if (!SHA.test(before)) no('the push does not say where the branch was before');
  if (git(['rev-parse', 'HEAD']).trim() !== sha) no('the checkout is not the pushed commit');
  const tree = git(['rev-parse', 'HEAD^{tree}']).trim();

  const pulls = (await ask(`commits/${sha}/pulls?per_page=100`, until))
    .filter((p) => p.merged_at && p.merge_commit_sha === sha && p.base.ref === branch && p.base.repo.full_name === repo);
  if (pulls.length !== 1) no('no pull request into this branch is known to have made this commit');
  const pull = pulls[0], head = pull.head.sha;
  if (pull.head.repo?.full_name !== repo) no(`pull request ${pull.number} came from a fork`);
  if (!SHA.test(head)) no(`pull request ${pull.number} does not say what its head is`);

  const runs = (await askAll(`actions/workflows/${path.posix.basename(workflow)}/runs?head_sha=${head}&event=pull_request`, 'workflow_runs', until))
    .filter((r) => r.path === workflow && r.event === 'pull_request' && r.head_sha === head && r.head_repository?.full_name === repo)
    .sort((x, y) => y.run_number - x.run_number);
  const run = runs[0];
  if (!run) no(`pull request ${pull.number} has no run of this workflow`);
  if (![run.id, run.run_number].every(Number.isInteger)) no('the run has no number');
  const name = `run ${run.run_number}`;
  if (run.status !== 'completed' || run.conclusion !== 'success') no(`${name}, the newest of pull request ${pull.number}, ${run.conclusion ? `ended with ${run.conclusion}` : `is still ${run.status}`}`);
  // An older run started again afterwards has the later word, and which of the two counts is a guess.
  if (!runs.every((r) => Date.parse(r.run_started_at) <= Date.parse(run.run_started_at))) no(`an older run was started again after ${name}`);
  if (run.head_commit.id !== head || run.head_commit.tree_id !== tree) no(`the head of pull request ${pull.number} has other files than this push`);

  // page=2: the same comparison without its list of files, which can be megabytes.
  const cmp = await ask(`compare/${before}...${head}?per_page=1&page=2`, until);
  if (cmp.base_commit.sha !== before || cmp.merge_base_commit.sha !== before) no(`pull request ${pull.number} did not hold what the branch was before`);

  const tested = new Set(run.referenced_workflows.map((w) => `${w.ref} ${w.sha}`));
  const [ref, merge] = [...tested][0]?.split(' ') || [];
  if (tested.size !== 1 || ref !== `refs/pull/${pull.number}/merge` || !SHA.test(merge)) no(`${name} does not say which merge of pull request ${pull.number} it tested`);
  const made = await ask(`git/commits/${merge}`, until);
  if (made.sha !== merge || made.tree.sha !== tree) no(`${name} tested other files than this push`);
  const [base, from, ...more] = made.parents.map((p) => p.sha);
  if (!SHA.test(base) || from !== head || more.length) no(`what ${name} tested is not a merge of the pull request's head`);

  const jobs = await askAll(`actions/runs/${run.id}/jobs`, 'jobs', until);
  for (const leg of LEGS) {
    const own = [jobs.filter((j) => j.name === `test (${leg})`), jobs.filter((j) => j.name.startsWith(`shards (${leg}) / `))];
    if (own[0].length !== 1 || !own[1].length) no(`${name} has no whole record of ${leg}`);
    const bad = own.flat().find((j) => j.status !== 'completed' || j.conclusion !== 'success');
    if (bad) no(`in ${name}, ${bad.name} is ${bad.conclusion || bad.status}`);
  }

  // The verdict's checkout is one commit deep, and the base may be older than this push's parent.
  const held = () => git(['cat-file', '-e', `${base}^{commit}`], { ok: true }) !== null;
  if (!held()) git(['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', base], { ok: true, timeout: 60000 });
  if (!held()) no(`the commit ${name} started from could not be fetched`);
  if (!select(a, changes(base, 'HEAD')).full) no(`${name} ran only a part of the suite`);
  return `${name} (${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${run.id})`;
}

// ── the plan job ─────────────────────────────────────────────────────────────
// On a pull request the checkout is GitHub's merge commit, whose first parent is the base
// branch as it is now, so HEAD^1..HEAD is exactly what the PR changes on top of it. A push runs
// the whole suite, or the smoke set when passedRun is certain. Outputs: `groups` (space-separated numbers, EMPTY for the
// whole suite) and one shard list per platform, sized to the plan.
//
// THE SHARD COUNT FOLLOWS THE PLAN. A plan of a few minutes on four macOS runners holds four of
// the five this plan's account has, for setup that is most of each job; so a platform gets
// one shard per SHARD_TARGET_S of its estimate, at least one and at most MAX_SHARDS.
const SHARD_TARGET_S = 420;
const MAX_SHARDS = 4;
// ...and never a shard with nothing in it. A plan of a few groups kept together (a provider and
// its dependents, a run that parses only together) can be fewer units than its estimate asks
// shards for, and an empty shard would hold a runner for its setup alone. `longest` is the
// estimate of the slowest shard, which is the leg's wall time less its setup.
function shardsFor(table, seg, groups, keep) {
  const times = readTimes(path.join(ROOT, 'test', table));
  const keepNs = keep ? new Set([...keep].map((k) => k + 1)) : null;
  let n = Math.min(MAX_SHARDS, Math.max(1, Math.ceil(weigh(groups, times) / SHARD_TARGET_S)));
  while (n > 1 && packShards(n, seg, times, keepNs).shards.some((x) => !x.gs.length)) n--;
  return { n, longest: Math.round(Math.max(...packShards(n, seg, times, keepNs).shards.map((x) => x.w))) };
}
async function ci() {
  const event = process.env.GITHUB_EVENT_NAME || '';
  const outFile = process.env.GITHUB_OUTPUT;
  const sum = process.env.GITHUB_STEP_SUMMARY;
  const lines = [];
  const say = (s) => { console.log(s); lines.push(s); };
  const a0 = analyse(readTree());
  let keep = null, groups = a0.groups;
  if (event === 'pull_request') {
    if (git(['rev-parse', '--verify', '--quiet', 'HEAD^1'], { ok: true }) === null) die('the merge commit has no first parent here: checkout needs fetch-depth: 2');
    const ch = changes('HEAD^1', 'HEAD');
    const s = select(a0, ch);
    describe({ a: a0, ch, s }, say);
    if (!s.full) { keep = s.keep; groups = [...keep].sort((x, y) => x - y).map((k) => a0.groups[k]); }
  } else if (event === 'push') {
    const p = await passedRun(a0);
    if (p.run) {
      keep = closeOver(a0, new Set(smokeOf(a0)));
      groups = [...keep].sort((x, y) => x - y).map((k) => a0.groups[k]);
      say(`the smoke set, because these files passed in ${p.run}: ${groups.length} of ${a0.groups.length} groups`);
    } else say(`the whole suite, because ${p.why}: ${a0.groups.length} groups`);
  } else {
    say(`a ${event || 'local'} run: the whole suite (${a0.groups.length} groups)`);
  }
  const seg = segmentText(readTree().get(SUITE));
  const nU = shardsFor('shard-times.tsv', seg, groups, keep).n, nM = shardsFor('shard-times.macos.tsv', seg, groups, keep).n;
  const range = (n) => JSON.stringify(Array.from({ length: n }, (_, i) => i + 1));
  say(`\nshards: ${nU} on ubuntu, ${nM} on macOS`);
  const out = [`groups=${keep ? [...keep].sort((x, y) => x - y).map((k) => k + 1).join(' ') : ''}`, `shards-ubuntu=${range(nU)}`, `shards-macos=${range(nM)}`];
  if (outFile) fs.appendFileSync(outFile, out.join('\n') + '\n');
  else for (const o of out) console.log(o);
  if (sum) fs.appendFileSync(sum, '### the plan\n\n```\n' + lines.join('\n') + '\n```\n');
}

if (isMain(import.meta.url)) await main(process.argv.slice(2));
