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
// A PANE TOO SMALL FOR THE PROMPT IS GROWN, NOT GUESSED AT. Claude Code fits the dialog to the
// pane and drops what does not fit, from the top: at tmux's detached default of 80×24 that is the
// tool's heading and the "callback_url:" label, and nothing a capture can reach still holds them
// (the alternate screen keeps no scrollback). So a fleet started with `fleet-project start`, which
// no client had opened, showed the approver a prompt it could not read, and the step waited 37 s,
// then 3 min, until somebody opened the session and the redraw at the larger size was read at
// once. When the pane shows the cut-off bottom of this prompt (permission-dialog.mjs, signinCut)
// and NO client can see the window, the window is made big enough to draw it whole (tmux
// resize-window, which sends the agent nothing but a resize), read again by signinDialog with every
// check above unchanged, and put back afterwards: its size and its automatic sizing. A window a
// client can see is left as it is, for the person looking at it. Before the resize a marker in the
// step's turn dir names the window and how it was, so a crash between the two is undone by the
// next pass (restoreGrown), not left as a window that no longer follows its clients.
//
// Node builtins only.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { signinDialog, signinCut } from './permission-dialog.mjs';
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

// ── a window grown to read the prompt, and put back ─────────────────────────────────────
// How much room: the rows Claude Code said it left out, and a margin for what it reserves under
// the dialog; at least 100 columns, and enough that the heading, " <server> — Complete
// Authentication Tool: (MCP)" with the dialog's margins (the server's length plus 48), is not
// shortened. Never smaller in
// either direction than the window already is. The caps only keep a corrupt count from asking
// tmux for a window nobody meant.
const GROW_MARGIN = 4, GROW_MIN_COLS = 100, GROW_HEAD = 48, GROW_MAX_ROWS = 300, GROW_MAX_COLS = 400;
const GROW_TRIES = 2;                // grown reads per step that may come back unreadable
const MODES = new Set(['', 'largest', 'smallest', 'latest', 'manual']);
export const grownFile = (dir, turn) => path.join(dir, `${turn.id}.grown`);
const growing = new Set();           // markers this process is between its resize and its restore
const tries = new Map();             // `${turn} ${auth}` -> grows that did not read whole
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// The window the session's pane is in, as tmux reports it. Tab-separated: the one separator every
// tmux this runs on prints verbatim (CLAUDE.md).
async function windowOf(t) {
  const out = await tmux(['-u', '-L', t.sock, 'display-message', '-p', '-t', t.session,
    '#{window_id}\t#{window_width}\t#{window_height}\t#{window_panes}\t#{session_name}\t#{session_group}\t#{session_created}']);
  const [id, w, h, panes, session, group, created] = String(out ?? '').replace(/\n$/, '').split('\t');
  if (!/^@\d+$/.test(id || '') || !(+w > 0) || !(+h > 0)) return null;
  return { id, w: +w, h: +h, panes: +panes, session, group: group || '', created: created || '' };
}
// SEEN BY ANYONE. Not only a client on this session: one on a session of the same group, or on any
// session this window is linked into, shows it too, and resizing it would resize what that person
// is looking at. A listing tmux would not give counts as seen.
async function watched(t, win) {
  const cl = await tmux(['-u', '-L', t.sock, 'list-clients', '-F', '#{session_name}\t#{session_group}\t#{window_id}']);
  const ws = await tmux(['-u', '-L', t.sock, 'list-windows', '-a', '-F', '#{session_name}\t#{window_id}']);
  if (cl == null || ws == null) return true;
  // A row that does not split into its fields is a listing this cannot read (a tab sanitised to
  // "_" by a client with no UTF-8 is one, CLAUDE.md), and a listing it cannot read is a watcher.
  const rows = (s, n) => s.split('\n').filter(Boolean).map(l => l.split('\t')).map(f => f.length === n ? f : null);
  const wr = rows(ws, 2), cr = rows(cl, 3);
  if (wr.includes(null) || cr.includes(null)) return true;
  const holders = new Set(wr.filter(([, w]) => w === win.id).map(([s]) => s));
  return cr.some(([s, g, w]) => w === win.id || s === win.session || holders.has(s) || (win.group !== '' && g === win.group));
}

// Grow the window, then read it again until the prompt reads whole. { file, d } when it does;
// { why } (and { file } once a resize was asked for, which the caller then puts back) when not.
async function grow(turn, ctx, cut) {
  const { tgt, dir, log } = ctx;
  const step = turn.step;
  const key = `${turn.id} ${step.auth}`;
  if ((tries.get(key) || 0) >= GROW_TRIES) return { why: 'the prompt did not read whole when grown' };
  const win = await windowOf(tgt);
  if (!win) return { why: 'the window could not be read' };
  if (win.panes !== 1 || await watched(tgt, win)) return { why: 'the prompt does not fit the pane' };
  const cols = Math.min(GROW_MAX_COLS, Math.max(win.w, GROW_MIN_COLS, String(step.server).length + GROW_HEAD));
  const rows = Math.min(GROW_MAX_ROWS, Math.max(win.h, win.h + cut.hidden + GROW_MARGIN));
  if (cols <= win.w && rows <= win.h) return { why: 'the prompt does not fit the pane' };
  const mode = await tmux(['-u', '-L', tgt.sock, 'show-options', '-w', '-v', '-t', win.id, 'window-size']);
  if (mode == null || !MODES.has(mode.trim())) return { why: 'the window could not be read' };
  // The marker first: whatever happens after the resize, the next pass knows how to undo it.
  const file = grownFile(dir, turn);
  try {
    fs.writeFileSync(file, JSON.stringify({ turn: turn.id, token: turn.token, sock: tgt.sock, session: win.session,
      created: win.created, window: win.id, cols: win.w, rows: win.h, mode: mode.trim(), pid: process.pid, at: Date.now() }) + '\n',
      { flag: 'wx', mode: 0o600 });
  } catch { return { why: 'the window is already grown' }; }
  growing.add(file);
  log?.(`turn=${turn.id} token=${turn.token} sign-in prompt cut off at ${win.w}x${win.h}${cut.hidden ? ` (${cut.hidden} lines out of sight)` : ' (its heading shortened)'}: window ${win.id} grown to ${cols}x${rows} to read it`);
  if ((await tmux(['-u', '-L', tgt.sock, 'resize-window', '-t', win.id, '-x', String(cols), '-y', String(rows)])) == null)
    return { file, why: 'the window could not be grown' };
  // Claude Code redraws on the resize; the prompt is read the way it always is, whole or not at all.
  for (let i = 0; i < 20; i++) {
    await pause(100);
    const p = await capture(tgt);
    const d = p == null ? null : signinDialog(p);
    if (d) return { file, d };
  }
  tries.set(key, (tries.get(key) || 0) + 1);
  if (tries.size > 256) tries.clear();
  return { file, why: 'the prompt did not read whole when grown' };
}

// Put a grown window back as its marker says it was: the size, then the window-size option, so it
// follows its clients again. A marker another live process is still using is left to it; one this
// process holds is left to its own finally. A window that is gone, or is no longer the one the
// marker names (a tmux server restarted hands its ids out again), has nothing to put back; a
// server that would not answer at all is asked again on the next pass, for an hour.
export async function restoreGrown(file, { log } = {}) {
  let m = null;
  try { m = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return false; }
  if (m && (growing.has(file) || (m.pid !== process.pid && alive(m.pid) && Date.now() - Number(m.at) < 30000))) return false;
  const drop = () => { try { fs.unlinkSync(file); } catch {} };
  if (!m || !/^cf-[A-Za-z0-9._~-]+$/.test(String(m.sock)) || !/^@\d+$/.test(String(m.window))
      || !/^t_[0-9a-z]{1,40}$/.test(String(m.turn)) || !/^tk_[0-9a-f]{16}$/.test(String(m.token))
      || !Number.isInteger(m.cols) || !Number.isInteger(m.rows) || m.cols < 1 || m.rows < 1 || !MODES.has(m.mode)) { drop(); return false; }
  const who = `turn=${m.turn} token=${m.token}`;
  const ws = await tmux(['-u', '-L', m.sock, 'list-windows', '-a', '-F', '#{window_id}\t#{session_name}\t#{session_created}']);
  if (ws == null) {
    if (Date.now() - Number(m.at) < 3600 * 1000) return false;
    drop(); log?.(`${who} window ${m.window} could not be reached for an hour; its marker is dropped`); return true;
  }
  if (!ws.split('\n').some(l => l === `${m.window}\t${m.session}\t${m.created}`)) {
    drop(); log?.(`${who} window ${m.window} is gone; nothing to put back`); return true;
  }
  if ((await tmux(['-u', '-L', m.sock, 'resize-window', '-t', m.window, '-x', String(m.cols), '-y', String(m.rows)])) == null) return false;
  const set = m.mode ? ['set-option', '-w', '-t', m.window, 'window-size', m.mode] : ['set-option', '-w', '-u', '-t', m.window, 'window-size'];
  if ((await tmux(['-u', '-L', m.sock, ...set])) == null) return false;
  drop();
  log?.(`${who} window ${m.window} put back to ${m.cols}x${m.rows}, window-size ${m.mode || 'inherited'}`);
  return true;
}

// One look, and at most one answer. Returns what it did, for the dispatcher's log.
//   ctx: { tgt: the agent's target (sock, session, fleetDir, name), dir: the token's turn dir,
//          log(msg), audit(row), know(kind, fields, where) }
export async function approveStep(turn, ctx) {
  const now = Date.now();
  const why = stepProblem(turn, { ...ctx, now });
  if (why) return { done: false, why };
  let grown = null;
  try {
    const pane = await capture(ctx.tgt);
    // ANOTHER PROCESS'S GROWN WINDOW IS NOT THIS PASS'S TO READ. Seen live with two dispatchers on
    // one connect dir: the first grew the window, the second read the prompt whole at that size,
    // claimed it and pressed Down, the first then put the window back, and the second's re-read
    // found the prompt cut again and sent no Enter. Nothing wrong was sent, but the claim was
    // spent and the step waited for a person. The marker is written before the resize and removed
    // after the restore (and by the next pass, if its process died), so one that exists AFTER this
    // capture means the pane may have been read at a size that is about to go away.
    if (fs.existsSync(grownFile(ctx.dir, turn))) return { done: false, why: 'another pass is reading the prompt' };
    let d = pane == null ? null : signinDialog(pane);
    if (!d) {
      const cut = pane == null ? null : signinCut(pane);
      if (!cut) return { done: false, why: 'no sign-in prompt' };
      grown = await grow(turn, ctx, cut);
      if (grown.why) return { done: false, why: grown.why };
      d = grown.d;
    }
    return await answer(turn, ctx, d, now);
  } finally {
    if (grown?.file) { growing.delete(grown.file); await restoreGrown(grown.file, { log: ctx.log }); }
  }
}

async function answer(turn, ctx, d, now) {
  const { tgt, dir } = ctx;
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
