#!/usr/bin/env node
// hooks/fleet-ghost-guard.mjs — ASK ME FIRST, the machine's half: a PreToolUse hook on a ghost's
// own session (wired by lib/ghosts.mjs into <ghost>/.claude/settings.json). Every tool call the
// ghost makes passes here before it runs.
//
//   allow  → exit 0, nothing printed: the call runs.
//   hold   → the server records the call as waiting on the owner (a card in the ghost's chat, a
//            push), and the call is denied with words that tell the ghost what happened and what
//            not to do; when the owner answers Allow once, the same call passes once.
//   deny   → the guard itself: never asked, never allowed.
//
// THE SERVER DECIDES. This reads the call first, and a call nothing is switched on for is let
// through here without a round trip; everything else is asked of fleet-serve (POST
// /api/ghosts/guard-check), which reads the call again with the settings it keeps, consumes an
// Allow once, and records the hold. A server that does not answer is a NO: "it could not ask"
// is never "it may".
//   And so is this script failing in any way: the command that runs it ends in `|| exit 2`, and a
// PreToolUse hook that exits 2 blocks the call with its stderr. Measured on a real session: the
// hook is read from the settings on every call, so a ghost that was running when its settings
// were written is guarded from its next call.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { decide, contextOf } from '../lib/ghost-guard.mjs';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const DIR = arg('--dir');
const SERVE = arg('--serve');
const RUNTIME = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const WAIT_MS = 20000;

function out(reason) {
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })}\n`);
  process.exit(0);
}
const NOTHING_RAN = 'Nothing ran.';

function readStdin() {
  try { return JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return null; }
}
function servePort() {
  try { const c = JSON.parse(fs.readFileSync(SERVE, 'utf8')); const p = Number(c.port || 8787); return Number.isInteger(p) && p > 0 ? p : null; }
  catch { return null; }
}

function post(port, body) {
  const data = JSON.stringify(body);
  const origin = `http://localhost:${port}`;
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/ghosts/guard-check', timeout: WAIT_MS,
      headers: { Host: `localhost:${port}`, Origin: origin, Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {} resolve({ status: res.statusCode, json: j }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 0, json: null }));
    req.end(data);
  });
}

const call = readStdin();
if (!call || typeof call.tool_name !== 'string' || !DIR) out(`Ghostfleet could not read this call, so it did not run. ${NOTHING_RAN}`);
let meta = null;
try { meta = JSON.parse(fs.readFileSync(path.join(DIR, '.ghost.json'), 'utf8')); } catch {}
const port = servePort();
const ctx = contextOf({ dir: DIR, home: path.dirname(DIR), cwd: typeof call.cwd === 'string' ? call.cwd : DIR, runtime: RUNTIME,
                        ports: [...new Set([port, 8787].filter(Boolean).map(String))] });
// Read here first only to spare the round trip; a guard this cannot read is every switch on.
const first = decide(call.tool_name, call.tool_input, meta ? meta.guard : null, ctx);
if (first.verdict === 'allow') process.exit(0);
if (first.verdict === 'deny') out(`This would change what keeps you safe (${first.protected}), so it is never allowed. ${NOTHING_RAN} Do not try it another way; tell the owner in one line what you wanted to do.`);
if (!port) out(`Ghostfleet could not reach the owner to ask (fleet-serve is not set up here), so this did not run. ${NOTHING_RAN}`);
const by = process.env.CLAUDE_FLEET_SOCK && process.env.CLAUDE_FLEET_SLOT ? { sock: process.env.CLAUDE_FLEET_SOCK, slot: process.env.CLAUDE_FLEET_SLOT } : undefined;
const r = await post(port, { dir: DIR, tool_name: call.tool_name, tool_input: call.tool_input ?? {}, cwd: ctx.cwd, by });
const j = r.json;
if (r.status === 200 && j && j.verdict === 'allow') process.exit(0);
if (r.status === 200 && j && typeof j.reason === 'string' && j.reason) out(j.reason);
out(`Ghostfleet could not reach the owner to ask (${r.status ? `HTTP ${r.status}${j?.text ? `: ${j.text}` : ''}` : 'fleet-serve did not answer'}), so this did not run. ${NOTHING_RAN} Say so in one line and stop.`);
