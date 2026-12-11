#!/usr/bin/env node
// fleet-know-lookfirst stop|ask fleet=<dir> sock=<sock> session=<id> [agent=<agent>]   < hook payload
//
// THE LOOK BEFORE A LEAD ASKS THE OWNER (lib/know-who.mjs, docs/MEMORY.md "Who knows what"). Run by
// the hooks for a lead only, with the `know-lookfirst` switch on: hooks/fleet-event.sh at Stop, with
// the turn's last message; hooks/fleet-guard.sh before AskUserQuestion, with its questions. When
// the fleet's memory holds something on what is about to be asked, it prints the hook's answer:
//   stop  {"decision":"block","reason":…}          the turn goes on, once, with the evidence
//   ask   {"hookSpecificOutput":{…"deny"…}}         the question is held, once, with the evidence
// and prints nothing otherwise. Never a non-zero exit for "nothing found", and never for a failure:
// the caller holds it to a budget from outside, and anything that did not arrive whole is nothing.
// A model is never loaded here: with the `know-warm` switch on, the asks are also put to the warm
// process that holds one (lib/know-warm.mjs), under a deadline inside this budget.
import fs from 'node:fs';
import { lookFirst } from '../lib/know-who.mjs';
import { client } from '../lib/know-warm.mjs';

const [mode, ...kv] = process.argv.slice(2);
const opt = Object.fromEntries(kv.map(a => { const i = a.indexOf('='); return i < 0 ? [a, ''] : [a.slice(0, i), a.slice(i + 1)]; }));
const quiet = (why) => { if (process.env.CLAUDE_FLEET_LOOKFIRST_DEBUG) process.stderr.write(`lookfirst: ${why}\n`); process.exit(0); };
if (mode !== 'stop' && mode !== 'ask') quiet(`unknown mode '${mode}'`);

let p = {};
try { p = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { quiet('no payload'); }
// The continuation a block started ends in a Stop of its own, marked: that one always goes through.
if (mode === 'stop' && p.stop_hook_active === true) quiet('the continuation of a block');
const questions = mode === 'ask'
  ? ((p.tool_input && Array.isArray(p.tool_input.questions)) ? p.tool_input.questions : []).map(q => (q && typeof q.question === 'string' ? q.question : '')).filter(Boolean)
  : [];
const r = lookFirst({
  mode,
  text: mode === 'stop' ? String(p.last_assistant_message || '') : '',
  questions,
  turn: String(p.prompt_id || ''),
  fleetDir: opt.fleet || undefined,
  sock: opt.sock || '',
  session: opt.session || String(p.session_id || ''),
  agent: opt.agent || 'claude',
  warm: client({ env: process.env }),
});
if (!r.block) quiet(`${r.why || 'nothing'}${r.warm ? ` (by meaning: ${r.warm})` : ''}`);
process.stdout.write(JSON.stringify(mode === 'stop'
  ? { decision: 'block', reason: r.reason }
  : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.reason } }) + '\n');
