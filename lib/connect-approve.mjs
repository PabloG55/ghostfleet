// lib/connect-approve.mjs — the one permission prompt a connected app's re-auth step may have
// answered for it (docs/CONNECT.md §11, "The sign-in prompt").
//
// THE FAILURE. A turn an app started can need an MCP server to sign in again. The app runs the
// sign-in on the phone and posts the callback, and the agent is handed ONE step that may call
// `mcp__<server>__complete_authentication` with it (lib/connect-reauth.mjs). Claude Code then
// asks the desk "Do you want to proceed?" before that tool runs, default No, and nothing a hook
// or an allow rule says answers it. Nobody is at the desk in an app turn, so the one-tap re-auth
// waited on a person until the step ran out.
//
// WHAT THIS ANSWERS, and only when every one of these holds; anything else is left alone, and a
// dialog left alone raises need-you exactly as it did before this file existed:
//   1. the switch is on for this connection (lib/connect-auth.mjs, setSigninSwitch), and the
//      connection is still the live token this turn came from, talking to this agent;
//   2. the dialog on the agent's pane is complete_authentication for the server THIS step is
//      finishing (the step record, written when the owner's login capture arrived), read by
//      lib/permission-dialog.mjs's signinDialog, and it carries the very callback the app posted;
//   3. the step is in flight: its prompt was submitted and armed as this turn's step for this
//      sign-in (the hook's mark and its armed line), it has not ended, and the sign-in's own
//      ten-minute window (Claude Code's pending login, <turn>.auth.json) has not closed;
//   4. no answer was given in this step yet: the claim is a file created O_EXCL per sign-in, so
//      a second dialog in the same step, or a second server process, finds it and stops.
// Every answer is logged three times: the turn store's log, the serve audit chain, and the
// agent's fleet memory, and the token row keeps the last one for the app's row in Settings.
//
// NEVER BLIND. The keys go the way fleet-answer sends them, to the session's own pane, and only
// after reading that pane: Down, then a second read that must show the same dialog with the
// highlight on Yes, then Enter. A pane that changed in between gets no Enter. The fleet-wide
// "agents can approve tool calls" setting is not read here: this is not an agent answering an
// agent, it is the owner's own standing answer to one question, scoped to one connection.
//
// Node builtins only.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { signinDialog } from './permission-dialog.mjs';
import { signinSwitch, noteSigninApproved, tokenById } from './connect-auth.mjs';
import { AUTH_RE, completeTool } from './connect-reauth.mjs';

const SERVER_RE = /^[A-Za-z0-9_-]{1,160}$/;
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const agentKey = (a) => `${a?.sock}/${a?.session}`;
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

function tmux(args) {
  return new Promise((done) => {
    execFile('tmux', args, { encoding: 'utf8', timeout: 5000, maxBuffer: 1 << 20, env: { ...process.env, TMUX: '' } },
      (e, stdout) => done(e ? null : String(stdout)));
  });
}
// A bare `-t <session>`, as every status reader and fleet-answer target it: the name passed the
// dispatcher's session check, which keeps out a `+`-name and a tab (CLAUDE.md). -u on both:
// capture-pane does not need it and send-keys prints nothing, but a helper that takes its
// arguments open-ended reads as a read to the suite's sweep, and costs nothing to give.
const capture = (t) => tmux(['-u', '-L', t.sock, 'capture-pane', '-p', '-t', t.session]);
const keys = (t, ...k) => tmux(['-u', '-L', t.sock, 'send-keys', '-t', t.session, ...k]);
const pause = (ms) => new Promise(r => setTimeout(r, ms));

// Why this step's dialog is not one to answer, or '' when every condition but the pane holds.
// Cheapest first, and the switch before anything: with it off this reads one file and stops.
export function stepProblem(turn, { tgt, dir, now = Date.now() }) {
  const sw = signinSwitch(turn.token);
  if (!sw || !sw.on) return 'off';
  const tok = tokenById(turn.token);
  if (!tok || tok.client !== turn.client || agentKey(tok.agent) !== agentKey(turn.agent)) return 'not this connection';
  const step = turn.step;
  if (!step || !AUTH_RE.test(String(step.auth)) || !SERVER_RE.test(String(step.server)) || typeof step.redirect !== 'string') return 'no step';
  const auth = read(path.join(dir, `${turn.id}.auth.json`));
  if (!auth || auth.id !== step.auth || auth.server !== step.server) return 'no step';
  if (!(now < Number(auth.expires))) return 'window closed';
  if (read(path.join(dir, `${turn.id}.authed`))?.auth === step.auth) return 'step ended';
  if (fs.existsSync(claimFile(dir, turn, step))) return 'answered once';
  if (!tgt) return 'no agent';
  const m = path.join(tgt.fleetDir, `${tgt.sock}.${tgt.session}.app`);
  const mark = read(m);
  if (!mark || mark.turn !== turn.id || mark.client !== turn.client || !same(mark.allow?.tools, [completeTool(step.server)])) return 'step not started';
  let armed = [];
  try { armed = fs.readFileSync(`${m}.armed`, 'utf8').replace(/\n$/, '').split('\x1f'); } catch {}
  if (armed[1] !== turn.id || armed[2] !== dir || armed[3] !== `auth:${step.auth}`) return 'step not started';
  return '';
}
export const claimFile = (dir, turn, step) => path.join(dir, `${turn.id}.approved-${step.auth}`);

// The pane, read: the dialog this step may answer, or why what is there is not it.
export function paneProblem(turn, d) {
  if (!d) return 'no sign-in prompt';
  if (d.tool !== completeTool(turn.step.server)) return `a prompt for ${d.tool}`;
  if (d.callback !== turn.step.redirect) return 'a prompt for another callback';
  return '';
}

// One look, and at most one answer. Returns what it did, for the dispatcher's log.
//   ctx: { tgt: the agent's target (sock, session, fleetDir, name), dir: the token's turn dir,
//          log(msg), audit(row), know(kind, fields, where) }
export async function approveStep(turn, ctx) {
  const now = Date.now();
  const why = stepProblem(turn, { ...ctx, now });
  if (why) return { done: false, why };
  const { tgt, dir } = ctx;
  const pane = await capture(tgt);
  const d = pane == null ? null : signinDialog(pane);
  const off = paneProblem(turn, d);
  if (off) return { done: false, why: off };
  // The claim, before any key: a crash after it costs this step its one answer, never a second.
  const step = turn.step;
  try { fs.writeFileSync(claimFile(dir, turn, step), JSON.stringify({ at: now, server: step.server, fingerprint: d.fingerprint }) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch { return { done: false, why: 'answered once' }; }
  if (d.choice === 'No') {
    if ((await keys(tgt, 'Down')) == null) return { done: false, why: 'the pane took no keys' };
    let yes = null;
    for (let i = 0; i < 15 && !yes; i++) {
      await pause(100);
      const p2 = await capture(tgt);
      const d2 = p2 == null ? null : signinDialog(p2);
      if (!d2 || d2.fingerprint !== d.fingerprint) return { done: false, why: 'the prompt changed before Enter' };
      if (d2.choice === 'Yes') yes = d2;
    }
    if (!yes) return { done: false, why: 'the highlight did not reach Yes' };
  }
  if ((await keys(tgt, 'Enter')) == null) return { done: false, why: 'the pane took no keys' };
  const at = Date.now();
  const tok = tokenById(turn.token);
  const label = tok?.name || turn.client;
  noteSigninApproved(turn.token, { at, server: step.server, turn: turn.id });
  ctx.log?.(`turn=${turn.id} token=${turn.token} approved ${label}'s sign-in prompt for ${step.server} (switch on)`);
  try {
    ctx.audit?.({ ts: Math.floor(at / 1000), client: `connect/${turn.client}`, ip: 'local', verb: 'connect_signin_approve',
      project: tgt.name || tgt.sock, subject: `${turn.token}:${step.server}`, result: 'ran',
      output: `approved the sign-in prompt for ${step.server} in turn ${turn.id} of ${label} (${turn.token}), switch on` });
  } catch {}
  try {
    ctx.know?.('connect.approve', { connection: turn.token, app: label, client: turn.client, server: step.server, turn: turn.id,
      at: new Date(at).toISOString() }, { fleetDir: tgt.fleetDir, sock: tgt.sock, project: tgt.name || '' });
  } catch {}
  return { done: true, why: 'approved' };
}
