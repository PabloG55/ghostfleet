#!/usr/bin/env node
// test/helpers/stores.mjs — every place ghostfleet keeps state under a HOME, the variable that
// moves each one, and the checks that a test can reach none of the owner's.
//
//     node test/helpers/stores.mjs env <home>          NAME=<path>, one per store: what the suite
//                                                      exports for a command it hands the real HOME
//     node test/helpers/stores.mjs resolve             kind<TAB>NAME<TAB>path<TAB>how, asked in THIS process
//     node test/helpers/stores.mjs scan [<root>]       rows: name<US>want<US>got
//     node test/helpers/stores.mjs importers [<root>]  rows: name<US>want<US>got
//     node test/helpers/stores.mjs copies <script> [<root>]  rows: name<US>want<US>got
//     node test/helpers/stores.mjs vars                every variable on the list but HOME, one per line
//     node test/helpers/stores.mjs ids <dir>           the connect store's client and token ids
//     node test/helpers/stores.mjs new <before> <dir>  the ids in <dir> that <before> did not have
//
// HOME IS THE ISOLATION, NOT A VARIABLE PER STORE. test/run.sh gives every run a HOME of its own
// and drops every CLAUDE_FLEET_/GHOSTFLEET_ variable the caller had, so a store that falls back to
// the home directory lands in the run folder with nothing else said. Exporting each store's own
// override as well looks like a second wall and is a hole instead: hundreds of commands in the
// suite give ONE command a HOME of its own and expect its stores to follow it, and an exported
// override beats that HOME. Measured: one export of GHOSTFLEET_SERVE_CONFIG, pointed at the run's
// own HOME, took a 27-row group to 12 red — its command read the run's config instead of the one
// its own HOME held. A shared store across groups is also how a red becomes a green.
//   So the overrides are set only where nothing below sets a HOME of its own and the HOME is the
// owner's: the one call that hands the real HOME back (eng(), the real claude), through `env`.
//
// WHAT HOME DOES NOT COVER, and what each check here is for:
//   - a helper run BY HAND, outside the suite. It has the owner's HOME, and a library it calls
//     in-process writes there: a test client and its token landed in the owner's real connect
//     store that way. test/helpers/isolated.mjs, imported first, moves HOME before any library
//     loads; `importers` is the row that says every helper which can reach a store does that.
//   - a store whose resolver does not ask HOME (the passwd entry, an XDG variable the machine
//     set): `resolve` asks every resolver the code exports, in-process, under the caller's env,
//     and the suite asserts each answer is in the run folder.
//   - the next store: `scan` finds every override in the code whose fallback derives from a home
//     directory and asserts it is on the list below, so a new one cannot be missed by the rest.
//   - whatever still gets through: the run ends by comparing the ids in the owner's real connect
//     store with the ones it had at the start (`ids`, `new`). Ids only — a token's value is never
//     in the store, and the hash of it that is never leaves this process.
import { isMain } from '../../lib/is-main.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const US = '\x1f';

// ── the list ────────────────────────────────────────────────────────────────
// A STORE: state ghostfleet writes under a home directory. `rel` is where it falls back to under
// HOME, and `ask` is the resolver the code exports — module, export, arguments — when it has one.
// A store with no `ask` is read by a shell script or a script's own constant; `scan` is what says
// its fallback is the home directory, and `resolve` reports what HOME and the variable give it.
export const STORES = [
  { env: 'GHOSTFLEET_CONNECT_DIR', rel: '.config/ghostfleet/connect', ask: ['lib/connect-auth.mjs', 'connectDir'] },
  { env: 'GHOSTFLEET_SERVE_CONFIG', rel: '.config/ghostfleet/serve.json', ask: ['lib/peers.mjs', 'serveConfig'] },
  { env: 'GHOSTFLEET_SERVE_AUDIT', rel: '.config/ghostfleet/serve-audit.jsonl', ask: ['lib/audit.mjs', 'auditFile'] },
  { env: 'GHOSTFLEET_TELEGRAM_DIR', rel: '.config/ghostfleet/telegram', ask: ['lib/voice.mjs', 'telegramDir'] },
  { env: 'GHOSTFLEET_SENSITIVE_FILE', rel: '.config/ghostfleet/sensitive.json', ask: ['lib/know-sensitive.mjs', 'localFile'] },
  { env: 'GHOSTFLEET_SCREEN_APP', rel: 'Library/Application Support/ghostfleet/Ghostfleet Screen.app', ask: ['lib/ghost-screen.mjs', 'macApp'] },
  { env: 'GHOSTFLEET_LAUNCH_AGENTS', rel: 'Library/LaunchAgents' },
  // Read, not written, and the owner's all the same: this Mac's Messages, which a ghost's codes by
  // text are read from (lib/otp-sms.mjs). Anything that reached it under the owner's HOME would read
  // every text on this Mac, so it is moved with HOME like the rest, and asked where it resolves.
  { env: 'GHOSTFLEET_MESSAGES_DB', rel: 'Library/Messages/chat.db', ask: ['lib/otp-sms.mjs', 'messagesDb'] },
  { env: 'GHOSTFLEET_HOME', rel: '.local/libexec/ghostfleet', ask: ['ee/team/server/paths.mjs', 'GF_HOME'] },
  { env: 'CLAUDE_FLEET_DIR', rel: '.claude/fleet', ask: ['lib/attach.mjs', 'defaultFleetDir'] },
  { env: 'CLAUDE_FLEET_EXPERIMENTAL_DIR', rel: '.config/ghostfleet', ask: ['lib/experimental.mjs', 'cfgDir'] },
  { env: 'CLAUDE_FLEET_JARVIS_DIR', rel: '.config/ghostfleet', ask: ['lib/experimental.mjs', 'jarvisDir'] },
  { env: 'CLAUDE_FLEET_AUTOMATIONS_DIR', rel: '.config/ghostfleet/automations', ask: ['lib/automations.mjs', 'dir'] },
  { env: 'CLAUDE_FLEET_GHOSTS_HOME', rel: 'ghosts', ask: ['lib/ghosts.mjs', 'ghostsHome'] },
  { env: 'CLAUDE_FLEET_MCP_DIR', rel: '.config/ghostfleet/mcp', ask: ['mcp/fleet-mcp-shared.mjs', 'profDir', 'acme-api'] },
  { env: 'CLAUDE_FLEET_KOKORO_DIR', rel: '.local/share/kokoro', ask: ['lib/speech.mjs', 'kokoroDir'] },
  { env: 'CLAUDE_FLEET_SPEECH_CACHE', rel: '.cache/ghostfleet/speech' },
  { env: 'CLAUDE_FLEET_SEMANTIC_HOME', rel: '.local/share/ghostfleet/semantic', ask: ['lib/semantic.mjs', 'semanticHome'] },
  { env: 'CLAUDE_FLEET_SEMANTIC_CACHE', rel: '.cache/ghostfleet/semantic', ask: ['lib/semantic.mjs', 'cacheDir'] },
  { env: 'CLAUDE_FLEET_PROJECTS', rel: '.config/ghostfleet/projects' },
  { env: 'CLAUDE_FLEET_SLOTS', rel: '.config/ghostfleet/slots' },
  // fleet-seq's claims (bin/fleet-seq.mjs). No resolver to ask: a bin runs its command on import.
  { env: 'CLAUDE_FLEET_SEQS', rel: '.config/ghostfleet/seq' },
  { env: 'CLAUDE_FLEET_DEMO_ROOT', rel: 'gf-demo' },
  // The runtime and the commands an install puts on PATH: the owner's live ghostfleet.
  { env: 'CLAUDE_FLEET_HOME', rel: '.local/libexec/ghostfleet' },
  { env: 'CLAUDE_FLEET_BIN', rel: '.local/bin' },
  // The paid tier's server.
  { env: 'GFW_DATA', rel: '.config/ghostfleet-web', ask: ['ee/team/server/users.mjs', 'dataDir', 'acme'] },
  { env: 'GFW_PIPER_DIR', rel: '.local/share/piper' },
  { env: 'GFW_PIPER_CACHE', rel: '.cache/ghostfleet-web/speech' },
  // The suite's own choice since before this list: no holds, and nowhere a write could make one.
  { env: 'FLEET_HOLDS_FILE', rel: '.config/ghostfleet/holds.json', ask: ['lib/hold.mjs', 'holdsFile'] },
  // When the owner last typed, on the web and in the grid (since you left).
  { env: 'FLEET_PRESENCE_FILE', rel: '.config/ghostfleet/presence.json', ask: ['lib/since-you-left.mjs', 'presenceFile'] },
  // Machine leases (fleet-lease): the lock files every heavy job queues on, and the limits read on
  // each check. A run that reached the owner's would queue behind, or hold a slot from, a real job.
  { env: 'CLAUDE_FLEET_LEASES', rel: '.config/ghostfleet/leases', ask: ['lib/lease.mjs', 'leasesDir'] },
  { env: 'CLAUDE_FLEET_LEASES_CONF', rel: '.config/ghostfleet/leases.conf', ask: ['lib/lease.mjs', 'confPath'] },
  // Who is reading a ghost's messages for corrections, one at a time on a machine: a run that took the
  // owner's would put off their ghosts' reading of the day.
  { env: 'CLAUDE_FLEET_LEARN_LOCK', rel: '.config/ghostfleet/ghost-learn.lock', ask: ['lib/ghost-learn.mjs', 'lockFile'] },
];
// AN AGENT'S OWN PROFILE: not ghostfleet's, written by it all the same. Moved by HOME like the
// rest; NOT pointed into the run for eng(), which needs the caller's own to be logged in.
export const AGENTS = [
  { env: 'CLAUDE_CONFIG_DIR', rel: '.claude' },
  { env: 'CODEX_HOME', rel: '.codex' },
  { env: 'AGY_STATE_DIR', rel: '.gemini/antigravity-cli' },
  { env: 'AGY_CONFIG_DIR', rel: '.gemini/config' },
  { env: 'CURSOR_FLEET_CONFIG_DIR', rel: '.cursor' },
];
// WHAT THE STORES DERIVE FROM. The suite moves HOME and unsets the XDG ones, so each follows
// whatever HOME a command is given; isolated.mjs does the same for a helper run by hand.
export const BASES = ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME'];
// Stores with no variable of their own, asked all the same: they are what an XDG variable the
// machine set, or a resolver that stopped asking HOME, would carry out of the run.
export const DERIVED = [
  { name: 'semantic.json (know-semantic configFile)', ask: ['lib/know-semantic.mjs', 'configFile'] },
  // A Claude profile, which is an agent's own: the engine's login lives there, so a command handed
  // the real HOME keeps it, as it keeps CLAUDE_CONFIG_DIR.
  { name: 'a profile config dir (projects cfgFor)', ask: ['lib/projects.mjs', 'cfgFor', 'acme'], kind: 'agent' },
];
// The one product use of the passwd entry, which no HOME moves. It is a comparison, not a path:
// a scratch install under a fake HOME must not register a real launchd or systemd service.
const PASSWD_OK = new Set(['mcp/fleet-mcp-shared.mjs']);

// ── env: what a command handed the real HOME gets instead ──────────────────
function envFor(home) {
  return STORES.map(s => `${s.env}=${process.env[s.env] || path.join(home, s.rel)}`);
}

// ── resolve: ask the code, in this process ──────────────────────────────────
export async function resolve() {
  const out = [];
  const ask = async ([mod, name, ...args]) => {
    const m = await import(pathToFileURL(path.join(ROOT, mod)).href);
    const v = m[name];
    if (v === undefined) throw new Error(`${mod} exports no ${name}`);
    return String(typeof v === 'function' ? v(...args) : v);
  };
  const asked = async (kind, name, a) => {
    try { out.push([kind, name, await ask(a), `asked ${a[0]} ${a[1]}`]); }
    catch (e) { out.push([kind, name, `!${e.message}`, `asked ${a[0]} ${a[1]}`]); }
  };
  const unasked = (kind, s) => out.push([kind, s.env, process.env[s.env] || path.join(os.homedir(), s.rel),
    process.env[s.env] ? 'its variable' : 'its fallback, under HOME']);
  for (const s of STORES) if (s.ask) await asked('store', s.env, s.ask); else unasked('store', s);
  for (const s of AGENTS) unasked('agent', s);
  for (const d of DERIVED) await asked(d.kind || 'derived', d.name, d.ask);
  return out;
}

// ── scan: every override in the code whose fallback is a home directory ─────
// The fallback is read up to the end of its own expression — the first comma, semicolon or
// newline outside brackets — so `env.X || ''` followed by a home path elsewhere on the line does
// not count, and `env.X\n  || path.join(os.homedir(), …)` does.
const HOMEISH = /homedir\(|\bHOME\b|\bhome\(\)|CFG_HOME|['"`]\.(config|local|cache|claude)|\.(config|local|cache)\/|XDG_[A-Z]+_HOME|CLAUDE_CONFIG_DIR/;
function fallback(s) {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if ('([{'.includes(c)) d++;
    else if (')]}'.includes(c)) { if (d === 0) return s.slice(0, i); d--; }
    else if (d === 0 && (c === ',' || c === ';' || c === '\n')) return s.slice(0, i);
  }
  return s;
}
function productFiles(root) {
  return execFileSync('git', ['-C', root, 'ls-files', 'lib', 'bin', 'mcp', 'hooks', 'ee', 'install.sh'], { encoding: 'utf8' })
    .split('\n').filter(f => f && !/(^|\/)test\/|\.test\.|\.(md|json|png|jpg|css|py|ps1|swift|ya?ml|svg|txt|plist|wav)$/.test(f));
}
function read(root, f) { try { const t = fs.readFileSync(path.join(root, f), 'utf8'); return t.includes('\0') ? '' : t; } catch { return ''; } }
export function scan(root = ROOT) {
  const found = new Map(), passwd = [];
  const add = (name, where) => (found.get(name) || found.set(name, []).get(name)).push(where);
  for (const f of productFiles(root)) {
    const t = read(root, f);
    if (!t) continue;
    const lineOf = (i) => t.slice(0, i).split('\n').length;
    for (const m of t.matchAll(/\benv\.([A-Z][A-Z0-9_]*)\s*(?:\|\||\?\?)\s*/g)) {
      const at = m.index + m[0].length;
      if (HOMEISH.test(fallback(t.slice(at, at + 240)))) add(m[1], `${f}:${lineOf(m.index)}`);
    }
    for (const m of t.matchAll(/\$\{([A-Z][A-Z0-9_]*):-([^}\n]*)/g)) if (HOMEISH.test(m[2])) add(m[1], `${f}:${lineOf(m.index)}`);
    if (!PASSWD_OK.has(f)) for (const m of t.matchAll(/userInfo\(\)\s*\.\s*homedir|getent passwd|NFSHomeDirectory/g)) passwd.push(`${f}:${lineOf(m.index)}`);
  }
  return { found, passwd };
}
function scanRows(root) {
  const { found, passwd } = scan(root);
  const listed = new Set([...STORES, ...AGENTS].map(s => s.env).concat(BASES));
  const unlisted = [...found].filter(([n]) => !listed.has(n)).map(([n, w]) => `${n} (${w[0]})`);
  const stale = [...listed].filter(n => !found.has(n));
  return [
    ['scan: it finds the stores it knows (connect, serve config, fleet dir)', 'yes',
      ['GHOSTFLEET_CONNECT_DIR', 'GHOSTFLEET_SERVE_CONFIG', 'CLAUDE_FLEET_DIR'].every(n => found.has(n)) ? 'yes' : 'no'],
    ['every override whose fallback is a home directory is listed in test/helpers/stores.mjs', '', unlisted.join(', ')],
    ['...and every listed one is still in the code', '', stale.join(', ')],
    ['nothing in the product takes a path from the passwd entry, which no HOME moves', '', passwd.join(', ')],
  ];
}

// ── importers: every helper that can reach a store imports isolated.mjs first ──
// A helper REACHES a store when a module it imports, directly or through others, is product code
// that resolves a path from a home directory or reads a store's variable. Imports are followed
// statically, and through import() where the argument spells the module: `'../../lib/x.mjs'`,
// `path.join(RT, 'lib', 'x.mjs')`, `${LIB}/x.mjs`. A helper that only spawns product code as a
// child is not counted: that child gets the helper's env, which isolated.mjs has already moved.
const PRODUCT = /^(lib|bin|mcp|ee)\//;
function specs(t) {
  const out = [];
  // The bindings hold no quote, so a side-effect import (`import './x.mjs'`) is read as itself and
  // not as the start of a span that ends at the NEXT line's `from`.
  for (const m of t.matchAll(/(?:^|[;\n])\s*(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"\n]+)['"]/g)) out.push({ spec: m[1] });
  for (const m of t.matchAll(/\bimport\s*\(([^\n]*)/g)) {
    let d = 1, arg = '';
    for (const c of m[1]) { if (c === '(') d++; else if (c === ')' && --d === 0) break; arg += c; }
    const parts = [...arg.matchAll(/'([^']*)'|"([^"]*)"|`((?:[^`$]|\$(?!\{))*)(?:\$\{[^}]*\})?((?:[^`])*)`/g)]
      .map(p => (p[1] ?? p[2] ?? `${p[3] || ''}${p[4] || ''}`)).filter(Boolean);
    if (parts.length) out.push({ dyn: parts.join('/').replace(/\/+/g, '/') });
  }
  return out;
}
function resolveSpec(root, from, s) {
  const ok = (p) => { const r = path.relative(root, p); return !r.startsWith('..') && fs.existsSync(p) && fs.statSync(p).isFile() ? r : null; };
  if (s.spec) return s.spec.startsWith('.') ? ok(path.resolve(path.dirname(path.join(root, from)), s.spec)) : null;
  const j = s.dyn;
  if (j.startsWith('.')) return ok(path.resolve(path.dirname(path.join(root, from)), j));
  const m = /(?:^|\/)((?:lib|bin|mcp|ee|web|test\/helpers)\/[^?#]+?\.m?js)$/.exec(j.replace(/[?#].*$/, ''));
  if (m) return ok(path.join(root, m[1]));
  const base = path.basename(j.replace(/[?#].*$/, ''));
  if (/^[\w.-]+\.m?js$/.test(base)) for (const d of ['lib', 'bin', 'mcp']) { const r = ok(path.join(root, d, base)); if (r) return r; }
  return null;
}
export function importers(root = ROOT) {
  const names = [...STORES, ...AGENTS].map(s => s.env);
  const ownsMemo = new Map(), depsMemo = new Map();
  const owns = (f) => {
    if (!ownsMemo.has(f)) { const t = read(root, f); ownsMemo.set(f, PRODUCT.test(f) && (/homedir\(|\benv\.HOME\b|\$HOME\b/.test(t) || names.some(n => t.includes(n)))); }
    return ownsMemo.get(f);
  };
  const deps = (f) => {
    if (!depsMemo.has(f)) depsMemo.set(f, [...new Set(specs(read(root, f)).map(s => resolveSpec(root, f, s)).filter(Boolean))]);
    return depsMemo.get(f);
  };
  const reaches = (f) => {
    const seen = new Set([f]), todo = [f];
    while (todo.length) {
      const g = todo.pop();
      for (const d of deps(g)) {
        if (seen.has(d)) continue;
        if (owns(d)) return d;
        seen.add(d); todo.push(d);
      }
    }
    return null;
  };
  const dir = path.join(root, 'test', 'helpers');
  const helpers = fs.readdirSync(dir).filter(f => f.endsWith('.mjs') && !['isolated.mjs', 'stores.mjs'].includes(f)).sort();
  const reach = [], missing = [];
  for (const h of helpers) {
    const f = `test/helpers/${h}`, via = reaches(f);
    if (!via) continue;
    reach.push(h);
    const first = /(?:^|\n)\s*import\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"\n]+)['"]/.exec(read(root, f));
    if (!first || first[1] !== './isolated.mjs') missing.push(`${h} (reaches ${via})`);
  }
  return { reach, missing };
}
function importerRows(root) {
  const { reach, missing } = importers(root);
  return [
    // A sweep that found nothing to check would pass for a broken import walk.
    ['importers: it finds helpers that reach a store (connect-check reaches lib/connect-auth.mjs)', 'yes', reach.includes('connect-check.mjs') ? 'yes' : 'no'],
    ['every helper that can reach a store imports ./isolated.mjs before anything else', '', missing.join(', ')],
  ];
}

// ── copies: a helper the suite copies out of test/helpers takes its imports along ──
// A group that runs a helper from a copy of the tree copies the files it needs by name, and the
// import of ./isolated.mjs made one of those lists one file short: the copied driver threw
// ERR_MODULE_NOT_FOUND before it served a request, and the row that needed it read as the product
// answering wrong (CI, both legs). So every `cp` in the script that names a helper is read with
// its continuation lines, and each helper's ./ imports, followed through, must be named on it too.
export function copies(script, root = ROOT) {
  const lines = fs.readFileSync(script, 'utf8').split('\n');
  const seen = [], missing = [];
  const local = (h) => {
    const out = new Set(), todo = [h];
    while (todo.length) {
      const f = todo.pop();
      for (const s of specs(read(root, `test/helpers/${f}`))) {
        if (!s.spec || !s.spec.startsWith('./')) continue;
        const d = path.basename(s.spec);
        if (!out.has(d) && fs.existsSync(path.join(root, 'test', 'helpers', d))) { out.add(d); todo.push(d); }
      }
    }
    return out;
  };
  for (let i = 0; i < lines.length; i++) {
    const at = i + 1;
    let cmd = lines[i];
    while (cmd.endsWith('\\') && i + 1 < lines.length) cmd = cmd.slice(0, -1) + ' ' + lines[++i];
    if (!/(?:^|[;&|(\s])cp\s/.test(cmd)) continue;
    const named = new Set([...cmd.matchAll(/test\/helpers\/([\w.-]+\.mjs)\b/g)].map(m => m[1]));
    for (const h of named) {
      seen.push(h);
      for (const d of local(h)) if (!named.has(d)) missing.push(`${h} without ${d} (line ${at})`);
    }
  }
  return { seen, missing };
}
function copyRows(script, root) {
  const { seen, missing } = copies(script, root);
  return [
    ['copies: it finds the helpers the suite copies (connect-turns-driver.mjs)', 'yes', seen.includes('connect-turns-driver.mjs') ? 'yes' : 'no'],
    ['a helper copied out of test/helpers is copied with every helper it imports', '', missing.join(', ')],
  ];
}

// Every variable the list knows that moves a store, an agent's profile or an XDG base: HOME is
// left out, because it is the one a probe sets. A row about where a resolver falls back to starts
// from a shell that has none of these; an earlier group in the same run may have exported one.
export const VARS = [...new Set([...STORES.map(s => s.env), ...AGENTS.map(s => s.env), ...BASES.filter(b => b !== 'HOME')])];

// ── ids: the connect store's client and token ids, never anything else ──────
// Two jq-shaped paths, .clients[].id and .tokens[].id, read with node because jq is not on every
// machine the suite runs on. A token row holds a sha256 of the token and never the token; even
// that hash stays in this process. Ids are printed through a character filter, so a value that
// somehow sat in an id field cannot reach a log intact.
export function ids(dir) {
  const rows = [];
  let any = false;
  for (const [file, key, kind] of [['clients.json', 'clients', 'client'], ['tokens.json', 'tokens', 'token']]) {
    let v;
    try { v = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); any = true; } catch (e) { if (e.code !== 'ENOENT') any = true; continue; }
    for (const r of Array.isArray(v?.[key]) ? v[key] : []) if (r && typeof r.id === 'string') rows.push(`${kind}\t${r.id.replace(/[^A-Za-z0-9_.:-]/g, '?').slice(0, 64)}`);
  }
  return any ? [...new Set(rows)].sort() : ['#absent'];
}

const [cmd, ...rest] = process.argv.slice(2);
if (isMain(import.meta.url)) {
  const rows = (r) => r.forEach(([n, w, g]) => process.stdout.write(`${n}${US}${w}${US}${g}\n`));
  if (cmd === 'env' && rest[0]) process.stdout.write(envFor(rest[0]).join('\n') + '\n');
  else if (cmd === 'resolve') for (const r of await resolve()) process.stdout.write(r.join('\t') + '\n');
  else if (cmd === 'scan') rows(scanRows(rest[0] || ROOT));
  else if (cmd === 'importers') rows(importerRows(rest[0] || ROOT));
  else if (cmd === 'copies' && rest[0]) rows(copyRows(rest[0], rest[1] || ROOT));
  else if (cmd === 'vars') process.stdout.write(VARS.join('\n') + '\n');
  else if (cmd === 'ids' && rest[0]) process.stdout.write(ids(rest[0]).join('\n') + '\n');
  else if (cmd === 'new' && rest[0] && rest[1]) {
    const before = new Set(fs.readFileSync(rest[0], 'utf8').split('\n').filter(Boolean));
    const now = ids(rest[1]);
    if (now[0] === '#absent') process.stdout.write('');
    else process.stdout.write(now.filter(r => !before.has(r)).map(r => r + '\n').join(''));
  } else {
    process.stderr.write('usage: stores.mjs env <home> | resolve | vars | scan [<root>] | importers [<root>] | copies <script> [<root>] | ids <dir> | new <before> <dir>\n');
    process.exit(2);
  }
}
