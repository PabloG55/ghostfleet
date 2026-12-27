#!/usr/bin/env node
// lib/ghost-pays.mjs — WHAT PAYS ALWAYS ASKS, for a session that is a ghost (lib/ghost-links.mjs).
//
// A ghost's calls pass its own guard, which asks its owner before anything that pays, whatever else they let
// it do. A session that became a ghost has no such guard: that is a hook in a ghost's own folder, and nothing
// is written in this session's project. Its permissions stay as they were, and most sessions of a fleet
// have none to ask with. So this one question is asked from the hook every session of the profile runs already
// (hooks/fleet-telegram-guard.sh), for a call of a session that is in the ghosts' file, from the moment it is
// put there and until it is taken out.
//
// THE ANSWER IS CLAUDE CODE'S OWN DIALOG (permissionDecision `ask`), not a box of the ghosts': the session's
// chat and the grid both show one already, and it waits when nobody is there. Telegram cannot answer one: a turn that
// came from there is told that the session waits, and no more. Measured on 2.1.354, in
// a session started with --dangerously-skip-permissions: it asks, with Yes and No and nothing to say
// "always" with, which is what paying asks for.
//
// WHAT PAYS IS READ BY lib/ghost-guard.mjs, the same words for a ghost and for this: a request to an address that
// takes money, an app's tool that spends. One thing more is read here, a browser tool told in words what it
// presses ("Pay now"): a ghost's own browser asks about that itself, and this session's is somebody else's.
//   WHAT CANNOT BE READ IS NOT ASKED ABOUT: a script, and a press given by its place or its number on the page.
// Every script would be a question otherwise, to a session that never asked one. docs/ghosts.md says so.
//
//   node lib/ghost-pays.mjs <sessions file> <socket>      a tool call on stdin; the hook's answer, or nothing
//
// Node builtins only, like the rest of lib/.
import fs from 'node:fs';
import path from 'node:path';
import { classify, contextOf, screenPays, LANG_FILE } from './ghost-guard.mjs';
import { readLinks } from './ghost-links.mjs';
import { isMain } from './is-main.mjs';

// A shell command written out in an AppleScript is read as the command it is.
const SHELL_IN = /\bdo\s+shell\s+script\s+"((?:[^"\\]|\\.)*)"/gi;
const PRESSES = /(^|_)(click|dblclick|doubleclick|tap|press|submit|activate)(_|$)/;
const toolName = (tool) => tool.split('__').at(-1).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
// Every text the call gives, however deep: which field names the button is the tool's own business.
const texts = (v, n = 0) => (typeof v === 'string' ? [v] : v && typeof v === 'object' && n < 4 ? Object.values(v).flatMap(x => texts(x, n + 1)) : []);
// A model names a button as a person would, "the Order now button": the name begins after that.
const named = (s) => s.replace(/^\s*(?:(?:the|el|la|button|bot[oó]n)\s+)+/i, '');

export function pays(tool, input, ctx, depth = 0) {
  const acts = classify(tool, input, ctx);
  if (acts.some(a => a.effects?.includes('money'))) return true;
  if (tool === 'Bash' && depth < 2 && [String(input?.command || ''), ...acts.flatMap(a => a.seen || [])].flatMap(t => [...t.matchAll(SHELL_IN)])
    .some(m => pays('Bash', { command: m[1].replace(/\\(.)/g, '$1') }, ctx, depth + 1))) return true;
  return /^mcp__/.test(tool) && PRESSES.test(toolName(tool)) && texts(input).some(t => t.length <= 200 && screenPays(named(t)));
}

// The words of the dialog, in the language the owner's app is in when that is known.
const SAY = {
  en: (n) => `This spends money. ${n} is a ghost, so you are asked every time.`,
  es: (n) => `Esto gasta dinero. ${n} es un ghost, así que se te pregunta cada vez.`,
};
export const askFor = (name, lang = 'en') => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: (SAY[lang] || SAY.en)(name) } });

if (isMain(import.meta.url)) {
  const [file, sock] = process.argv.slice(2);
  const home = path.dirname(file);
  const link = readLinks(home).find(e => e.sock === sock);
  if (link) {
    const call = JSON.parse(fs.readFileSync(0, 'utf8'));
    const cwd = typeof call.cwd === 'string' && path.isAbsolute(call.cwd) ? call.cwd : process.cwd();
    if (pays(String(call.tool_name || ''), call.tool_input, contextOf({ dir: cwd, home, cwd }))) {
      let lang = 'en';
      try { lang = fs.readFileSync(path.join(home, LANG_FILE), 'utf8').trim().split(/\s+/)[0]; } catch {}
      process.stdout.write(`${JSON.stringify(askFor(link.name, lang))}\n`);
    }
  }
}
