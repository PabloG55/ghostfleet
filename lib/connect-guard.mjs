#!/usr/bin/env node
// lib/connect-guard.mjs — what a turn a connected app started may use (docs/CONNECT.md).
//
// A CONNECTED APP IS A DOOR INTO ONE OF THE OWNER'S SESSIONS FROM A PHONE APP, and that
// session usually has a shell and the owner's files. The owner granted the app a scope when
// it signed in, and a turn the app starts may use that scope and nothing else: the MCP tools
// it names, reading under the roots it names, the skills it names. Everything else is refused
// for that turn, with the reason handed to the model, which then answers in words.
//
// WHICH TURN: the UserPromptSubmit of a prompt the connect dispatcher delivered writes
// <fleet dir>/<sock>.<slot>.app, one JSON line, and that turn's Stop removes it:
//     {"client":"<id>","turn":"t_…","allow":{"tools":[…],"deny":[…],"read":[…],"skills":[…]}}
// hooks/fleet-telegram-guard.sh, which runs on every tool call in every session, finds the mark
// without starting a process and hands the call here only when this session has one. So this
// file costs a node start per tool call in an app turn and nothing anywhere else.
//
// THE RULES, in the order they are applied:
//   - ToolSearch always runs. It only loads tool schemas, and a deferred MCP tool cannot be
//     called until it has. It runs even when the mark cannot be read.
//   - A mark that does not parse, has no `allow` object, or has a field that is not a list of
//     plain strings refuses everything else. A `deny` that cannot be read must not become "deny
//     nothing", so one bad field makes the whole mark bad rather than that field empty. An empty
//     list grants nothing: connect-turns marks a forged or stale [app:…] prompt with four of them.
//   - A name that matches a `deny` glob is refused, whatever else would allow it.
//   - An MCP tool (mcp__<server>__<tool>, the same spelling under codex) runs when it matches a
//     `tools` glob. The fleet's own tools never do, even under `mcp__*`: a fleet_send to this
//     same session would run later as an ordinary turn with every tool. `tools` grants MCP tools
//     only, so a scope that says `Bash` or `*` opens no built-in tool.
//   - Read, Glob, Grep and LS run when every path they will touch resolves inside a `read` root.
//   - Skill runs for a name on `skills`.
//   - Nothing else runs: no shell, no file writes, no web, no subagents.
//
// THE PATHS. A root is resolved once, physically, and a path is inside it when its physical
// path is the root or under it (a root that is a file covers that file alone). Three things
// are refused before anything is resolved:
//   - a relative path, because which directory it is relative to is the tool's business;
//   - a `..` anywhere in it. A tool that tidies `a/link/../b` to `a/b` before it opens it reads
//     a different file from the kernel, which follows `link` first and then goes up from where
//     it landed. Either reading can be the one that stays inside a root while the other leaves
//     it, so a path the two read differently is refused rather than guessed at;
//   - a control character, which the tool and this check could each read differently.
// Then the path must resolve (fs.realpathSync.native, the kernel's own answer: the JS
// realpathSync tidies a link's target lexically and gets `sym/..` wrong the same way). A path
// that does not resolve is refused, so a file that does not exist yet is refused too.
// Grep and Glob with no path search the payload's `cwd`, which must then be inside a root as
// well. A directory they search is walked, and every symlink under it must resolve inside a
// root, followed into its target when that is a directory: Claude Code's Glob follows links in
// some modes, and a link to ~/.ssh inside a root would otherwise put ~/.ssh in the search.
// A Glob pattern or Grep `glob` may not start with / or ~ or contain `..`, because Claude
// Code rebases an absolute pattern onto a folder of its own.
//
// A root at $HOME or above covers nothing. A scope that names the home directory would hand
// a phone app ~/.ssh under the name of reading the owner's notes.
//
//   node lib/connect-guard.mjs <mark>          the check: payload on stdin, exit 0 to allow,
//                                              exit 2 with the reason on stderr to refuse
//   node lib/connect-guard.mjs --may <mark>    what that turn may use, one line

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const READERS = new Set(['Read', 'Glob', 'Grep', 'LS']);
const FLEET_TOOLS = 'mcp__ghostfleet__';
// A directory search walks at most this many entries before it is refused as too large to
// check. A scope's roots are a handful of notes and a skill; a root this big is a mistake.
const WALK_MAX = 20000;
const FIELDS = ['tools', 'deny', 'read', 'skills'];

const plain = (s) => typeof s === 'string' && s.length > 0 && !/[\u0000-\u001f\u007f]/.test(s);
const hasDotDot = (p) => p.split('/').includes('..');

// The mark, or null when it cannot be trusted. One JSON object, `allow` an object, and each of
// the four fields absent (nothing) or a list of plain strings.
export function readMark(text) {
  let v;
  try { v = JSON.parse(text); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const a = v.allow;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const m = { client: plain(v.client) ? v.client : '', turn: plain(v.turn) ? v.turn : '' };
  for (const k of FIELDS) {
    if (a[k] === undefined) { m[k] = []; continue; }
    if (!Array.isArray(a[k]) || !a[k].every(plain)) return null;
    m[k] = a[k];
  }
  return m;
}

// `*` is any run of characters and `?` is one; every other character is itself, so a `[` in a
// scope is a bracket and not a class. Iterative, by code point: no regex to escape, and no
// backtracking blow-up on a pattern full of stars.
export function globMatch(glob, name) {
  const g = Array.from(glob), n = Array.from(name);
  let i = 0, j = 0, star = -1, mark = 0;
  while (j < n.length) {
    if (i < g.length && (g[i] === '?' || (g[i] !== '*' && g[i] === n[j]))) { i++; j++; }
    else if (i < g.length && g[i] === '*') { star = i++; mark = j; }
    else if (star >= 0) { i = star + 1; j = ++mark; }
    else return false;
  }
  while (i < g.length && g[i] === '*') i++;
  return i === g.length;
}

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };

// The roots this turn may read under, resolved. A trailing /** is the directory itself: the
// contract writes a folder that way.
export function resolveRoots(list, home = os.homedir()) {
  const h = real(home) || home;
  const out = [];
  for (const shown of list) {
    let r = shown.endsWith('/**') ? shown.slice(0, -3) : shown;
    if (!path.isAbsolute(r)) continue;
    r = real(r);
    if (!r || r === '/') continue;
    if (h === r || h.startsWith(r + '/')) continue;
    let dir = false;
    try { dir = fs.statSync(r).isDirectory(); } catch { continue; }
    out.push({ shown, real: r, dir });
  }
  return out;
}

const inside = (p, roots) => roots.some(r => (r.dir ? p === r.real || p.startsWith(r.real + '/') : p === r.real));

// The physical path a call's path names, or a reason it has none we can vouch for.
function resolveCallPath(p, what) {
  if (!plain(p)) return { why: `${what} is missing or unreadable.` };
  if (!path.isAbsolute(p)) return { why: `${what} ${p} is relative; give the absolute path.` };
  if (hasDotDot(p)) return { why: `${what} ${p} has a '..' in it; give the path without one.` };
  const r = real(p);
  if (!r) return { why: `${what} ${p} does not exist or cannot be resolved.` };
  return { real: r };
}

// Every symlink under a directory, followed, must land inside a root.
function walk(start, roots) {
  const seen = new Set([start]), queue = [start];
  let n = 0;
  while (queue.length) {
    const d = queue.pop();
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; } // the tool cannot read it either
    for (const e of ents) {
      if (++n > WALK_MAX) return `it holds more than ${WALK_MAX} entries, too many to check; search a smaller folder or a file`;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) {
        const r = real(p);
        if (!r || !inside(r, roots)) return `the link ${p} inside it leads outside what this turn may read`;
        let st; try { st = fs.statSync(r); } catch { return `the link ${p} inside it cannot be followed`; }
        if (st.isDirectory() && !seen.has(r)) { seen.add(r); queue.push(r); }
      } else if (e.isDirectory() && !seen.has(p)) { seen.add(p); queue.push(p); }
    }
  }
  return '';
}

const badPattern = (s) => s.startsWith('/') || s.startsWith('~') || s.includes('..');

function checkReader(tool, input, payload, roots) {
  if (!roots.length) return `${tool} reads only under the app's read roots, and this turn has none.`;
  let p, what = `${tool}'s path`;
  if (tool === 'Read') { p = input.file_path; what = 'the file'; }
  else if (tool === 'LS') { p = input.path; }
  else {
    const pat = tool === 'Glob' ? input.pattern : input.glob;
    if (tool === 'Glob' && !plain(pat)) return 'the Glob call has no pattern that can be read.';
    if (pat !== undefined && pat !== null && (!plain(pat) || badPattern(pat))) {
      return `the ${tool === 'Glob' ? 'pattern' : 'glob'} ${JSON.stringify(pat)} starts with / or ~ or has '..' in it; give the folder as path and a relative pattern.`;
    }
    if (input.path === undefined || input.path === null) {
      p = payload.cwd;
      what = `${tool} with no path searches the working directory, and that directory,`;
      if (!plain(p)) return `${tool} with no path searches the working directory, and this call does not say which it is; give the path.`;
    } else p = input.path;
  }
  const r = resolveCallPath(p, what);
  if (r.why) return r.why;
  if (!inside(r.real, roots)) {
    return what.endsWith(',') ? `${what} ${p}, is outside what this turn may read; give a path under a read root.`
                              : `${p} is outside what this turn may read.`;
  }
  if (tool !== 'Read') {
    let dir = false;
    try { dir = fs.statSync(r.real).isDirectory(); } catch { return `${p} cannot be read.`; }
    if (dir) { const w = walk(r.real, roots); if (w) return `${tool} cannot search ${p}: ${w}.`; }
  }
  return '';
}

// One decision: '' to allow, else the reason, which starts mid-sentence.
export function decide(mark, payload, { home = os.homedir() } = {}) {
  const tool = payload && typeof payload === 'object' ? payload.tool_name : undefined;
  if (!plain(tool)) return 'the call could not be read.';
  if (tool === 'ToolSearch') return '';
  if (!mark) return "the record of what this turn may use could not be read, so nothing but ToolSearch runs in it.";
  if (mark.deny.some(g => globMatch(g, tool))) return `${tool} is denied by the app's scope.`;
  const ti = payload.tool_input;
  const input = ti && typeof ti === 'object' && !Array.isArray(ti) ? ti : {};
  if (tool.startsWith('mcp__')) {
    if (tool.startsWith(FLEET_TOOLS)) return `the fleet's own tools (${tool}) never run in a turn an app started.`;
    return mark.tools.some(g => globMatch(g, tool)) ? '' : `${tool} is not in the app's scope.`;
  }
  if (READERS.has(tool)) return checkReader(tool, input, payload, resolveRoots(mark.read, home));
  if (tool === 'Skill') {
    // The skill's name, from whichever field this Claude Code spells it in; two that disagree
    // are refused, so the one checked is the one that loads.
    const names = [...new Set([input.skill, input.command].filter(v => v !== undefined && v !== null))];
    if (names.length !== 1 || !plain(names[0])) return 'the Skill call names no skill that can be read.';
    const bare = (s) => s.replace(/^\//, '');
    return mark.skills.some(s => bare(s) === bare(names[0])) ? '' : `the skill ${names[0]} is not in the app's scope.`;
  }
  return `${tool} is not something a turn an app started can use.`;
}

const list = (xs) => xs.join(', ');

// What the turn may use, in one sentence, for the refusal and for the turn's context.
export function may(mark, { home = os.homedir() } = {}) {
  if (!mark) return 'This turn may use ToolSearch and nothing else.';
  const parts = ['ToolSearch'];
  const tools = mark.tools.filter(g => !g.startsWith(FLEET_TOOLS));
  if (tools.length) parts.push(`MCP tools matching ${list(tools)}${mark.deny.length ? ` (never ${list(mark.deny)})` : ''}`);
  const roots = resolveRoots(mark.read, home);
  if (roots.length) parts.push(`Read, Glob, Grep and LS on ${list(roots.map(r => r.shown))} (absolute paths, no '..')`);
  if (mark.skills.length) parts.push(`the skill${mark.skills.length > 1 ? 's' : ''} ${list(mark.skills)}`);
  return `This turn may use: ${parts.join('; ')}. Nothing else: no shell, no file writes, no web, no subagents, no fleet tools.`;
}

export function refusal(mark, why, opts) {
  const who = mark && mark.client ? `the connected app ${mark.client}` : 'a connected app';
  const turn = mark && mark.turn ? ` (turn ${mark.turn})` : '';
  return `[fleet] This turn was started by ${who}${turn}, and ${why} ${may(mark, opts)} Do not look for a way round it: answer in words with what you can use. Only the owner can widen an app's scope, at the desk.`;
}

const isMain = () => {
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
};

if (process.argv[1] && isMain()) {
  // Any failure past this point is a refusal: the only way to exit 0 is a decision that allows.
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--may') {
      let text = null; try { text = fs.readFileSync(args[1] || '', 'utf8'); } catch {}
      process.stdout.write(may(text === null ? null : readMark(text)) + '\n');
      process.exit(0);
    }
    let text = null; try { text = fs.readFileSync(args[0] || '', 'utf8'); } catch {}
    const mark = text === null ? null : readMark(text);
    let payload = null; try { payload = JSON.parse(fs.readFileSync(0, 'utf8')); } catch {}
    const why = decide(mark, payload);
    if (!why) process.exit(0);
    process.stderr.write(refusal(mark, why) + '\n');
    process.exit(2);
  } catch (e) {
    process.stderr.write(`[fleet] This turn was started by a connected app, and the check of this call failed (${e && e.message}), so it is refused. Answer in words.\n`);
    process.exit(2);
  }
}
