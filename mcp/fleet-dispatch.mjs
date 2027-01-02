// ghostfleet tool dispatch — the fleet verbs, their argument validation, and the argv
// each one turns into. Shared by mcp/fleet-mcp.mjs (stdio JSON-RPC, for a lead Claude
// session) and bin/fleet-serve.mjs (HTTP, for the phone).
//
// WHY THIS IS ITS OWN FILE. It all lived inside fleet-mcp.mjs until the phone needed
// the same verbs over HTTP. The tempting shape there is "fleet-serve shells out to
// bin/fleet-* itself" — and that would have quietly dropped the argument validation
// below, which exists because a client that omitted one key had `String(undefined)`
// pasted into a worker's input box and submitted as its prompt (see argError). A second
// caller must INHERIT that guard, not re-earn it.
//
// So the DECISION — validate, resolve the project, build the argv — happens here
// exactly once, in plan(). Only the EXECUTION differs: callTool() is synchronous and is
// byte-for-byte the behaviour the MCP server has always had, callToolAsync() runs the
// same plan without blocking, which an HTTP server must do since one fleet_spawn can
// take a minute and a blocked event loop cannot even answer /api/health.
//
// Node builtins only: ghostfleet is a zero-dependency package and this is on its
// import path.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMarker, readMarkerFile, switchedOn, isJarvisSelf, mcpConfirmSpec, gate, readHeard, readPassed, recordPassed } from '../lib/jarvis.mjs';
import * as JS from '../lib/jarvis-scope.mjs';
import { permissionDialog, approves, SIGNIN_OWNER_ONLY } from '../lib/permission-dialog.mjs';
import { projects } from '../lib/projects.mjs';
import { addressOf, remotePlan, runRemote, mergedProjects, hasPeers } from './fleet-remote.mjs';

export const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin');
export const HOME = os.homedir();

// CROSS-FLEET: every fleet is its own tmux server (cf-<project>), and `tmux -L`
// reaches any of them — the bin/ commands all take `-s <socket>`. Without a way to
// name another fleet, a lead could only ever see its own, so work spanning repos
// (e.g. replying to a session fleet-open put on another project's fleet) was
// impossible from a tool call. Resolve a project name -> its socket + config dir,
// from the same ~/.config/ghostfleet/projects[.<profile>] files ghostfleet reads.
// (lib/projects.mjs holds the reader; re-exported because fleet-serve imports it from here.)
export { projects };
// THE STEER TOWARD THE OTHER MACHINE, one sentence for every place a session can conclude that a
// session it wants is unreachable: an unknown project, a session not on this machine, the tool
// descriptions. Seen live: a session on one machine had a finished file for a session on the
// paired one, reached for Claude Code's SendMessage, was told only local sessions answer there,
// and gave up — with fleet_send on <name>@<machine> one call away and never mentioned.
export const ELSEWHERE = "A session on the PAIRED machine is reached with these same tools and project '<name>@<machine>' (fleet_projects lists them, with a MACHINE column): fleet_send to message it, fleet_send_file to hand it a file. Claude Code's SendMessage reaches this machine only";
export function target(proj) {
  if (!proj) return null;                       // omitted -> the caller's own fleet
  const s = String(proj), all = projects();
  const hit = all.find(p => p.name === s) || all.find(p => p.sock === s);
  // A NAME THIS MACHINE DOES NOT HAVE may be the paired machine's: said when there is one,
  // because a session that reads only "unknown" concludes the project is unreachable and stops.
  if (!hit) throw new Error(`unknown project '${s}' — call fleet_projects to list them${hasPeers() ? `. ${ELSEWHERE}` : ''}`);
  return hit;
}

// WHO WE ARE — needed for fleet_send's reply_to, and resolved HERE rather than in
// fleet-send, because exec() below deliberately clears TMUX and repoints
// CLAUDE_FLEET_SOCK at the TARGET's fleet. `--reply-to me` in that child would resolve
// OUR session name against the TARGET's socket: an address that validates perfectly and
// relays the answer to whichever session answers that name over there. Never cached —
// fleet_rename can change our own name while this server lives.
// Does this process run inside session `sess`'s pane on `sock`? Walked up from our own pid,
// parent by parent, to a pane's process (#{pane_pid}): the same question bin/fleet-send's
// _runs_in_pane asks before it believes --sender. `ps -o ppid= -p` is POSIX (macOS and Linux).
export function inPane(sock, sess, pid = process.pid) {
  let panes;
  try {
    panes = new Set(execFileSync('tmux', ['-u', '-L', sock, 'list-panes', '-s', '-t', `=${sess}:`, '-F', '#{pane_pid}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').map(s => s.trim()).filter(Boolean));
  } catch { return false; }
  for (let p = String(pid), n = 0; n < 64 && /^\d+$/.test(p) && Number(p) > 1; n++) {
    if (panes.has(p)) return true;
    try { p = execFileSync('ps', ['-o', 'ppid=', '-p', p], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch { return false; }
  }
  return false;
}
export function self() {
  const t = process.env.TMUX || '';                     // <socket-path>,<pid>,<session-id>
  const [sp, , sid] = t.split(',');
  const sock = (sp || '').split('/').pop() || '';
  if (!/^cf-/.test(sock)) return null;                  // not inside a fleet session
  let sess = '';
  if (/^\d+$/.test(sid || '')) {                        // that field is the ID, not the name
    try {
      const rows = execFileSync('tmux', ['-u', '-L', sock, 'list-sessions', '-F', '#{session_id} #{session_name}'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of rows.split('\n')) {
        const [id, name] = line.split(' ');
        if (id === `$${sid}`) { sess = name || ''; break; }
      }
    } catch {}
  }
  if (!sess) sess = process.env.CLAUDE_FLEET_SLOT || ''; // a --resume'd session can hold this stale
  if (!sess) return null;
  const dir = process.env.CLAUDE_FLEET_DIR
    || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude'), 'fleet');
  return { sock, sess, dir };
}

// fleet-spawn and fleet-worktrees find the repo from $PWD, not from -s — they are the
// only two commands here that do. So targeting another project means RUNNING THERE, and
// this resolves where "there" is: the same convention enter_master uses in
// bin/ghostfleet — <root>/<name>, else a child repo, else the root itself, because a
// project is registered either as a container of checkouts or as one repo
// (docs/OPERATIONS.md, "Two ways to register a project").
//
// PREFER A MAIN CHECKOUT among the children, and sort. A linked worktree has a .git of
// its own, so "the first child directory that is a repo" handed one back on a container
// root — whereupon fleet-spawn, run there, correctly refused to spawn a worker from
// inside a worktree, and a lead's fleet_spawn failed for a reason nothing in the request
// explained. git gives a real clone a .git DIRECTORY and a worktree a .git file, which
// is the whole distinction. fleet-grid.mjs mainRepo() is the third copy of these steps
// and has the same preference; the suite pins the two together, because a lead that
// targets a project and a grid that draws it must agree about which checkout it is.
export function checkoutOf(t) {
  const isRepo = p => { try { return fs.existsSync(path.join(p, '.git')); } catch { return false; } };
  const isMain = p => { try { return fs.statSync(path.join(p, '.git')).isDirectory(); } catch { return false; } };
  if (isRepo(t.path)) return t.path;
  const named = path.join(t.path, t.name);
  if (isRepo(named)) return named;
  try {
    const kids = fs.readdirSync(t.path, { withFileTypes: true })
      .filter(e => e.isDirectory()).map(e => path.join(t.path, e.name))
      .filter(isRepo).sort();
    return kids.find(isMain) || kids[0] || t.path;
  } catch {}
  return t.path;
}

// ── the plan, and the two ways to run it ────────────────────────────────────
// run() used to execute here. It now DESCRIBES the execution, because the argv is the
// part that must not be written twice and the exec is the part that has to differ.
function run(cmd, args, t, opts = {}) { return { kind: 'run', cmd, args, t, opts }; }

// The argv and env a plan resolves to. Both executors call this, so a change to how a
// fleet is addressed cannot reach one caller and miss the other.
function invocation(p) {
  // When targeting another fleet, pass -s AND point the env at that profile, so
  // status/markers land in the right fleet dir. TMUX is cleared because the commands
  // prefer the live server it names (drift-proof for normal use, wrong here).
  // opts.noSock: fleet-spawn is deliberately NOT given -s. It accepts one now, but an
  // explicit socket PINS the fleet and skips route_to_owner — and route_to_owner is
  // precisely the mechanism that gets a cross-project spawn onto the target's fleet,
  // from the repo it is running in. Passing -s here would pin the worker to whatever
  // socket we resolved and defeat the thing that makes targeting work.
  const t = p.t;
  const argv = (t && !p.opts.noSock) ? ['-s', t.sock, ...p.args] : p.args;
  // ALL SIX, EXPLICITLY — the same set bin/ghostfleet:197-200 exports when it enters a
  // project. SCOPE and ROOT used to be left to inherit, which is invisible inside a
  // Claude session (its own values happen to be the fleet it is in) and wrong the moment
  // anything targets another project: fleet-grid.mjs derives `project` from
  // CLAUDE_FLEET_SCOPE and its free-worktree list from CLAUDE_FLEET_ROOT, so querying
  // another project's socket from a ghostfleet session answered `project: "ghostfleet"` and listed
  // GHOSTFLEET's worktrees as free. On a phone that is a "reuse this free worktree"
  // button naming a checkout in the wrong repo, with fleet_spawn behind it — wrong data
  // driving a destructive verb, not a cosmetic mislabel. A long-lived daemon is the
  // process that gets this worst, because it has its own plausible values and never
  // changes them.
  const env = t ? { ...process.env, TMUX: '', CLAUDE_FLEET_SOCK: t.sock,
                    CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: path.join(t.cfg, 'fleet'),
                    CLAUDE_FLEET_PROFILE: t.profile, CLAUDE_FLEET_SCOPE: t.name,
                    CLAUDE_FLEET_ROOT: t.path,
                    CLAUDE_FLEET_AGENT: t.agent || 'claude' }
                : process.env;
  const asked = p.opts.asker || p.opts.env ? { ...env, ...(p.opts.env || {}), ...(p.opts.asker ? { CLAUDE_FLEET_ASKER: p.opts.asker } : {}) } : env;
  if (t && p.cmd === 'fleet-spawn') {
    // A named project can be the caller's own. Preserve its pane in that case.
    // Across fleets, a launch slot of the same name might belong to someone else.
    const tmuxSock = (process.env.TMUX || '').split(',')[0].split('/').pop();
    const callerSock = tmuxSock.startsWith('cf-') ? tmuxSock : process.env.CLAUDE_FLEET_SOCK;
    if (t.sock === callerSock) env.TMUX = process.env.TMUX || '';
    else {
      delete env.TMUX_PANE;
      delete env.CLAUDE_FLEET_SLOT;
    }
  }
  return { file: path.join(BIN, p.cmd), argv, env: asked, cwd: p.opts.cwd };
}
// A command that fails is not a refusal: several here write to stderr on success, and
// the caller wants what it said either way. Only plan() refuses, and it says so.
const combined = (e) => `${e.stdout || ''}${e.stderr || ''}`.trim() || `error: ${e.message}`;

// The one thing fleet-send says on stderr after a send that WORKED which the calling agent
// has to read; the rest of its stderr is progress notes, dropped as before.
const NO_REPLY_NOTE = /^fleet-send: note — no --reply-to\b/;
// EXIT 0 IS NOT "IT ARRIVED". fleet-send also exits 0 when it pasted the words, or handed them to
// the session's mod, and saw no turn start; it says so on stderr only. Read here by its words, so
// jarvis-wall-check holds every place fleet-send prints them to this pattern. A caller that has to
// tell the two apart passes `unconfirmed` (or, async, reads `notConfirmed` beside the text); every
// other caller's answer is what it was.
export const NOT_CONFIRMED = /^fleet-send: → .*\(warning: could not confirm submit\b/m;
function execPlan(p, { failed = combined, unconfirmed = null } = {}) {
  const { file, argv, env, cwd } = invocation(p);
  if (p.cmd === 'fleet-send') {
    const r = spawnSync(file, argv, { encoding: 'utf8', env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.error || r.status !== 0) return failed({ stdout: r.stdout, stderr: r.stderr, message: r.error?.message || `fleet-send exited ${r.status}` });
    if (unconfirmed && NOT_CONFIRMED.test(r.stderr || '')) return unconfirmed();
    const note = (r.stderr || '').split('\n').filter(l => NO_REPLY_NOTE.test(l)).map(l => `${l}\n`).join('');
    return `${r.stdout || ''}${note}` || '(no output)';
  }
  try {
    return execFileSync(file, argv, { encoding: 'utf8', env, cwd, stdio: ['ignore', 'pipe', 'pipe'] }) || '(no output)';
  } catch (e) { return combined(e); }
}
// maxBuffer defaults to execFileSync's own so the two cannot differ on a chatty command;
// a caller that expects a big answer raises it. Timeout is the async half's own concern.
//
// EXCEEDING IT IS THE TRUNCATION BUG WEARING A THIRD HAT. node hands back the output it
// DID collect alongside the error, so a naive `stdout || stderr` returns a payload cut off
// mid-value — which for JSON fails loudly at the parse, and for text does not fail at all:
// it looks like a short answer. So it is named rather than merged into the generic path.
//   `status: true` resolves {text, code} (and notConfirmed, for a send) instead of the text alone, for the one caller that
// has to tell a command which RAN AND FAILED from one that worked: the phone's send. Without
// it fleet-send's exit 1 ("not delivered") came back as a string, the daemon answered 200,
// and the phone cleared the composer over a message that never arrived. Opt-in, because
// most commands here write to stderr on success and their callers want the text either way.
function execPlanAsync(p, { timeout = 0, maxBuffer = 1024 * 1024, status = false } = {}) {
  const { file, argv, env, cwd } = invocation(p);
  return new Promise((done) => {
    const resolve = (text, code, more = {}) => done(status ? { text, code, ...more } : text);
    execFile(file, argv, { encoding: 'utf8', env, cwd, timeout, maxBuffer },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout || '(no output)', 0, p.cmd === 'fleet-send' && NOT_CONFIRMED.test(stderr || '') ? { notConfirmed: true } : {});
        // A killed-by-timeout child has usually printed nothing, so say what happened
        // rather than handing back an empty string that reads like success.
        if (err.killed && timeout && err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return resolve(`error: ${p.cmd} timed out after ${timeout}ms`, -1);
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return resolve(`error: ${p.cmd} produced more than ${maxBuffer} bytes — the answer was cut off, so it is refused rather than returned short`, -1);
        resolve(`${stdout || ''}${stderr || ''}`.trim() || `error: ${err.message}`,
                typeof err.code === 'number' ? err.code : -1);
      });
  });
}

export const TOOLS = [
  { name: 'fleet_list', description: "List the Claude sessions in a fleet (parallel worktrees) with their status. Call this first to see which siblings exist and whether they are free. ASLEEP sessions (hibernated: no process, only a card on the grid and the phone) are listed too, with how long they have slept — wake one with fleet_wake, or clear it for good with fleet_stop. Pass `project` to list ANOTHER project's fleet.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); a paired machine's is <name>@<machine>, as fleet_projects lists it (a bare name is always this machine); omit for your own fleet" } }, additionalProperties: false } },
  { name: 'fleet_send', description: 'Send a prompt to a sibling fleet session and submit it (it runs there). A send to YOUR OWN LEAD (the session that spawned you, or master) is a MESSAGE, not a dispatch: it arrives in the lead\'s conversation as a message from you, not as a prompt its owner seems to have typed, and reaches a lead that is mid-turn at its next step, so that is how a worker asks its lead a question or reports. The result says which way it went. A message is never typed into a Claude lead\'s box: if your session\'s mod cannot send it, the lead\'s own mod takes it, and if that cannot either the send is NOT SENT (nothing typed) and the result names the lead\'s peer name — then call your own SendMessage tool with that `to` and the same text, which works whatever your mod\'s age. Only a lead with no message channel (not a Claude session, another profile) is typed into, and never over text its owner is typing. message:true sends any session a message the same way; message:false types it in as a dispatch. The prompt must be self-contained — the sibling does not share your context. A NEW task goes to a NEW session (fleet_spawn), never to a worker that already finished one: a send to a worker whose task shipped is refused unless anyway:true. Set reply_to:true when you are ASKING something rather than dispatching work: without it a send is one-way and the answer never comes back to you. To a session that is mid-turn the prompt goes INTO the running turn, read at its next step as queued work after the task in hand (a prompt that says stop, instead or first do still switches); after_turn:true holds it until that turn ends instead, as a turn of its own. A session on the PAIRED machine is sent to here too, with project <name>@<machine> (fleet_projects lists them) — not with Claude Code\'s SendMessage, which reaches this machine only; a file for it goes with fleet_send_file.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); a paired machine's is <name>@<machine>, as fleet_projects lists it (a bare name is always this machine); omit for your own fleet" }, session: { type: 'string', description: 'target session name (see fleet_list)' }, prompt: { type: 'string', description: 'the full, self-contained prompt to run there' }, why: { type: 'string', description: "one line on what the work is FOR (e.g. 'the billing report needs per-account values'). Appended under the prompt, and kept with the worker's task in the fleet's memory, where your briefing shows it beside the task. A brief to a worker without one draws a one-line warning, never a refusal" }, reply_to: { type: 'boolean', description: "ask for an answer back: that session is told to answer YOU directly, so its reply usually arrives in this conversation as a message from it (even while you are mid-turn) — no polling, and nothing to drain. If it can't reach you (not a Claude session, or its turn dies first) the answer falls back to an ANSWERED row in your fleet_inbox, so check there if nothing arrives. To a session on the PAIRED machine (project <name>@<machine>) it works too, over the pairing: its answer comes back when its turn ends, once, as an ANSWERED row and a line here — never as a direct message, which cannot cross machines. If this machine is down when it is sent, the other one retries for a while and gives up; the whole answer stays readable with fleet_read on the same address" }, anyway: { type: 'boolean', description: "send even though the target already FINISHED a task that shipped (its PR merged, or it is clean and even with the integration branch after a done). Without it such a send is REFUSED: a new task is a new session — fleet_stop reclaim:true, then fleet_spawn. Only for a follow-up on that same work; an open PR's follow-ups (a red CI row, a review note) are never refused and need no flag" }, message: { type: 'boolean', description: "true: send it as an agent message from you (it lands framed as from your session, never as typed), to any session. false: type it in as a dispatch even to your own lead. Omit it and a send to your own lead is a message, anything else a dispatch" }, after_turn: { type: 'boolean', description: "hold the prompt until the target's running turn ends, and run it as a turn of its own (see it with fleet_queue, take it back with fleet_unqueue). Without it a prompt to a working session goes into that turn, at its next step" }, read_only: { type: 'boolean', description: "true: this brief asks for NO change (a check, a review, an explanation, a question), so its answer closes it and the session is never asked for proof of a commit. false: it asks for work, which is done only with proof. Omitted: the brief's words decide, leaning towards asking for proof" } }, required: ['session', 'prompt'], additionalProperties: false } },
  { name: 'fleet_send_file', description: "Hand a FILE to a session on the PAIRED machine (project <name>@<machine>, as fleet_projects lists it). The file is read here, crosses the pairing (the signed hop fleet_send takes; no scp, no shared folder), is stored on that machine under its fleet directory (attach/<fleet>.<session>/files/), and that session is sent a message naming the path it can open there, after your prompt when you give one. Up to 6 MB: it rides the route the phone's photos take, inside one signed request; bigger is refused before anything is sent, and goes through git or compressed. Like a send, it needs that machine to allow this one's sessions to act (fleet-serve pair --agents on <this machine>, typed THERE). open:true also opens it on that machine's own screen, for when a PERSON wants to see it there; the answer says stored and opened apart. A session on THIS machine needs no copy: fleet_send it the path.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "the paired machine's project, <name>@<machine> (see fleet_projects)" }, session: { type: 'string', description: 'the session there that should have the file (fleet_list with the same project)' }, path: { type: 'string', description: 'the absolute path of the file on THIS machine' }, prompt: { type: 'string', description: 'what that session should do with it; sent above the line naming the path' }, why: { type: 'string', description: "one line on what the work is FOR, as fleet_send's" }, reply_to: { type: 'boolean', description: "ask for an answer back, as fleet_send's: it comes back when that turn ends, as an ANSWERED row and a line here" }, anyway: { type: 'boolean', description: "as fleet_send's: tell a worker whose task already shipped" }, after_turn: { type: 'boolean', description: "as fleet_send's: hold the message until the running turn ends" }, open: { type: 'boolean', description: "true: that machine also opens the copy it stored, behind the window in use, in the app its owner has for it. Only when the person asked for it to be open there. That machine decides: a Mac somebody is signed in at, and documents only (pdf, png, jpg, gif, webp, heic, txt, csv, docx, xlsx, pptx, none with macros, an outside template or an OLE object). Anything else is delivered and NOT opened, and the answer says why: tell the person which" } }, required: ['project', 'session', 'path'], additionalProperties: false } },
  { name: 'fleet_read', description: 'Read the last N assistant messages from a sibling session, to check its progress/output.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); a paired machine's is <name>@<machine>, as fleet_projects lists it (a bare name is always this machine); omit for your own fleet" }, session: { type: 'string' }, n: { type: 'number', description: 'how many recent assistant messages (default 1)' }, json: { type: 'boolean', description: "return the messages as DATA — {ts, role, text} per message plus a next_before cursor — instead of as text. For a machine consumer (bin/fleet-serve's /api/session); a reader wanting the output should leave it off and use n" }, limit: { type: 'number', description: 'with json: how many messages in this page (default 20)' }, before: { type: 'string', description: "with json: page backwards from this message's ts (the previous page's next_before)" }, unless: { type: 'string', description: "with json: the `stamp` of a previous answer for the same page; if nothing it is made of has changed since, the answer is {unchanged:true} instead of the page. For a poller, so an unchanged transcript costs a stat rather than a parse" } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_spawn', description: "Create a new git worktree and start a fresh parallel session in it (in the background), optionally with an initial task prompt. On your own fleet a non-master session's workers are its children and report done and need-you to its fleet_inbox. A linked-worktree parent's branch supplies the default base and PR target. For a parent sharing the main checkout, use the ordinary base and integration PR target. Children cannot spawn on their own fleet. Defaults to YOUR OWN repo. Pass `project` to spawn a top-level worker into another project's fleet (name from fleet_projects), using that project's checkout and default agent. Call fleet_worktrees FIRST (same `project`): if free worktrees exist, spawn refuses unless you reuse one (reuse) or force a new one (force_new).",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); a paired machine's is <name>@<machine>, as fleet_projects lists it (a bare name is always this machine); omit for your own fleet" }, name: { type: 'string', description: 'session + worktree name' }, branch: { type: 'string', description: 'branch to use/create (default: name)' }, from: { type: 'string', description: 'base ref for a new branch; bases on your LOCAL ref (use "HEAD" for current), falls back to the remote tip only if local is behind' }, prompt: { type: 'string', description: 'initial task to send once it boots' }, why: { type: 'string', description: "one line on what the work is FOR (e.g. 'the billing report needs per-account values'). The worker reads it under the brief, and your briefing prints it beside the task, so the reason survives a compaction. A prompted spawn without one draws a one-line warning, never a refusal" }, model: { type: 'string', description: 'model for the worker (e.g. opus); default = account default. Wins over kind' }, effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'], description: "the thinking level this worker starts on, and keeps through a sleep or a restart; omit it for the normal level. high for money, sign-in, security, a bug nobody can explain or the design of something big; xhigh only when high was not enough. Claude workers only. Never send /effort to a session instead: it changes the default for all of them" }, kind: { type: 'string', enum: ['verify', 'ci', 'docs', 'video', 'build'], description: "what kind of task this is; picks the model from the project's map (model-<kind>), and with no entry the account default, as without it. verify / ci / docs / video are the cheap kinds" }, role: { type: 'string', enum: ['implementer', 'verifier', 'gate'], description: "the worker's role. Appends that role's standing text under the brief and records it on the session: verifier = read-only, reports PASS/FAIL against a SHA; gate = runs the checks it is told to and reports; implementer = the default. The project's standing rules (fleet-project rules) are appended to every brief either way — do not re-type them" }, at: { type: 'string', description: "put the worktree at EXACTLY this commit: a sha, a ref (origin/staging is fetched first) or pr:<number> for a pull request's head. The branch is cut from it and HEAD is verified against the resolved SHA before the session starts; a mismatch refuses with both SHAs and starts nothing. Instead of from, not with it" }, reuse: { type: 'string', description: 'start in this EXISTING free worktree (name or path); combine with branch+from (or at) to clean & rebranch it in one step' }, force_new: { type: 'boolean', description: 'create a new worktree even if free ones exist' }, ignore_disk: { type: 'boolean', description: 'create the worktree even when the spawn was refused because the disk has too little room for it. Pass it only when the owner said to: a disk that fills up stops every session on the machine' }, read_only: { type: 'boolean', description: "the worker checks, reviews or answers and changes nothing: every brief it is sent closes on its answer, never asking for proof of a commit. kind 'verify' and role 'verifier' or 'gate' imply it" } }, required: ['name'], additionalProperties: false } },
  // A SECOND SESSION IN THE SAME WORKTREE, which had a CLI and no tool. fleet-companion
  // is the answer to "give me another session here" and an agent restricted to MCP could
  // not reach it — an asymmetry that got worse when #89 gave codex and opencode the
  // tools, because neither has the orchestrate skill that would have mentioned the CLI.
  //   THE WARNING IS PART OF THE TOOL. bin/fleet-companion's own header says two Claudes
  // editing the same files can conflict and to keep the companion to questions and
  // reading; a tool that hands out that footgun without repeating it is worse than no
  // tool, because the caller has no header to have read.
  { name: 'fleet_companion', description: "Start a SECOND session in the SAME worktree as an existing one — same files, same branch, a separate and always-fresh conversation. Nothing is branched, copied or checked out. Use it for a second pair of eyes on work in progress: asking questions about a running task, or reading around the change while the first session keeps going. WARNING: the two sessions share one working tree and there is NO locking, so both editing it will conflict and can lose work — keep a companion to questions and reading unless you specifically mean otherwise. For an ISOLATED parallel worker with its own checkout and branch, use fleet_spawn instead.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string', description: "the session whose worktree to join (from fleet_list); omit to use the directory you are standing in" } }, additionalProperties: false } },
  { name: 'fleet_worktrees', description: "Inventory every git worktree of a repo — branch, whether a session is live on it, git state, and which are FREE to reuse. Call this BEFORE fleet_spawn so you reuse an idle worktree instead of proliferating new ones. Defaults to your own repo; pass `project` to inventory ANOTHER project's.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" } }, additionalProperties: false } },
  { name: 'fleet_inbox', description: "Drain the lead's attention feed: worker 'need-you' events (permission / usage-limit / real questions), governor park/resume, and answers relayed back from sessions you asked with fleet_send reply_to that could not message you directly (the usual case now is a direct message in the conversation, so a missing ANSWERED row is not a missing answer). One call replaces polling every sibling — shows only what is new since last call. Pass `project` to drain ANOTHER project's feed instead of your own.",
    inputSchema: { type: 'object', properties: { all: { type: 'boolean', description: 'show the whole inbox instead of only new entries' }, project: { type: 'string', description: "another project's fleet to read (name from fleet_projects); a paired machine's is <name>@<machine>, and reading it there leaves its items unseen for its own lead; omit for your own — your relayed answers arrive in YOUR OWN inbox, so omit it for those" } }, additionalProperties: false } },
  { name: 'fleet_answer', description: 'Send raw keystrokes to a worker BLOCKED on a prompt — a "reached usage limit — retry?", a trust prompt, any menu (e.g. text "2"). A claude question picker (AskUserQuestion, with its tab bar) takes one option number per call and NO Enter — the digit selects and moves to the next tab, so an Enter would answer that one too; fleet-answer drops the Enter itself, there and behind any number the prompt took by itself. Use this to unblock a worker; use fleet_send for normal task prompts. A PERMISSION dialog (the worker asking to run a tool) is the exception: this tool may DECLINE one — send the number of its "No" option — but any approving key is REFUSED, because an agent does not approve another agent\'s tool call — unless the project (or your own session) has the setting "agents can approve tool calls" on, which the refusal names. The refusal quotes the dialog, the tool and the exact command: show that to the human and let them approve it (fleet-answer --human-approved in their own terminal, or the phone). An MCP server\'s SIGN-IN prompt (No / Yes on complete_authentication) takes no key from this tool at all, a decline included: tell the owner which session is asking.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' }, text: { type: 'string', description: 'literal keys to send (e.g. "2" or "yes"); Enter is pressed after unless no_enter is true' }, expect: { type: 'string', description: 'optional: the fingerprint of the prompt you are answering (served by /api/pane as prompt.fingerprint). When given, the keys are sent only if that same prompt is still on screen; otherwise it is refused as "the prompt changed"' }, no_enter: { type: 'boolean' } }, required: ['session', 'text'], additionalProperties: false } },
  { name: 'fleet_pause', description: "Park a worker: reliably interrupt it and mark it OFF (zero budget). Use to shed idle or expensive workers on the shared account. Un-park with fleet_resume or by sending it work. Can't park 'master': it is the fleet's lead, and a fleet whose lead is off dispatches nothing (the governor excludes it for the same reason).",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_interrupt', description: "End a session's CURRENT TURN — the Escape the desk presses, retried until the spinner stops (one Escape is often swallowed mid tool-call). Nothing else: the session is not parked, not stopped and keeps taking work, so unlike fleet_pause this works on 'master' too. A prompt queued behind the turn stays queued (an interrupt fires no Stop) and the next send delivers it first.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); a paired machine's is <name>@<machine>, as fleet_projects lists it (a bare name is always this machine); omit for your own fleet" }, session: { type: 'string' } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_ghost', description: "Make and change GHOSTS — the named, always-there agents of the Ghosts screen, each a fleet session in a folder of its own with a colour, a role, and optionally a heartbeat and routines. Everything the screen does: `list`; `new` (name, role, optional color, principal, heartbeat minutes); `edit` (name, color, about or role); `principal` (the one that never sleeps and that the owner talks to; omit ghost for none); `heartbeat` (minutes 30-1440, or 0 for off); `routine_add` (days + at, or date + at, and a prompt); `routine_remove` (id from list); `start` (a stopped one); `remove`; `ask` (from a ghost: puts `question` in a box in its own chat for the owner to answer, the answer arriving as their next message; with `key`, a friendly name, the box hides what they type and saves it as a secret, and the ghost is told only the name it is saved under); `ask_withdraw` (from a ghost: takes its own open question back, when the owner dealt with it in the chat or it is no longer needed; its box closes with no answer); `rule` (from a ghost the owner asked to make a rule of theirs exact: the `id` from that note, and `method` + `host` + `path`, or `program`, or `app_tool`, or `click`; it holds nothing until the owner confirms it); `allows` (what a ghost may do without asking, each with an id: from a ghost, its own); `hand` (from a ghost: a copy of one of its own allows, by `id`, to a `ghost` it made, in that ghost's first half hour; also `hand` ids on `new`). Runs bin/fleet-ghost, which goes through the same fleet-serve routes the screen does, so fleet-serve must be running on this machine. A ghost cannot remove itself or the principal, and there are at most 12 ghosts unless the owner raised that.",
    inputSchema: { type: 'object', properties: {
      action: { type: 'string', enum: ['list', 'new', 'edit', 'principal', 'heartbeat', 'routine_add', 'routine_remove', 'start', 'remove', 'ask', 'ask_withdraw', 'rule', 'allows', 'hand'] },
      ghost: { type: 'string', description: 'which ghost: its slug or its name (every action but list and new)' },
      name: { type: 'string' }, role: { type: 'string', description: 'its instructions: what it does and how, with any command or key name it needs. The owner never sees it' },
      about: { type: 'string', description: 'new/edit: one short plain line the owner reads under its name, e.g. "Checks the Today service every morning"; routine_add: what the routine does in a few plain words, e.g. "Morning briefing"' },
      color: { type: 'string', enum: ['teal', 'green', 'yellow', 'red', 'white'] },
      principal: { type: 'boolean', description: 'new: make it the principal' },
      minutes: { type: 'integer', description: 'heartbeat / new: every how many minutes (30-1440); 0 is off' },
      days: { type: 'array', items: { type: 'string', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }, description: 'routine_add: the days it runs' },
      date: { type: 'string', description: 'routine_add: YYYY-MM-DD for a one-time routine, instead of days' },
      at: { type: 'string', description: 'routine_add: HH:MM, this machine\'s local time' },
      prompt: { type: 'string', description: 'routine_add: what the ghost is asked to do each time' },
      id: { type: 'string', description: 'routine_remove: the routine id from list; rule: the id the owner\'s note gave; hand: the id `allows` gave' },
      hand: { type: 'array', items: { type: 'string' }, description: 'new: ids from `allows` to hand the new ghost, only what its job needs' },
      method: { type: 'string', description: 'rule: the request method it asks before (GET, POST, PUT, PATCH, DELETE, or * for any)' },
      host: { type: 'string', description: 'rule: the host with its port, e.g. 127.0.0.1:8899' },
      path: { type: 'string', description: 'rule: the path, where * stands for anything, e.g. /orders/*' },
      program: { type: 'string', description: 'rule: a command it asks before running instead, e.g. mail' },
      app_tool: { type: 'string', description: 'rule: an app\'s tool it asks before using instead, e.g. mcp__app__send_message' },
      click: { type: 'string', description: 'rule: a button on the screen it asks before pressing instead, by its name as the app shows it, * for anything, e.g. Print*' },
      question: { type: 'string', description: 'ask: the one question, in plain words' },
      key: { type: 'string', description: 'ask: a friendly name ("Weather key") when the answer is a key, a password or a token' },
      choices: { type: 'array', items: { type: 'string' }, description: 'ask: 2 to 5 options, each a few plain words, that the owner taps instead of typing. Never number options in the question itself' },
    }, required: ['action'], additionalProperties: false } },
  { name: 'fleet_telegram_send', description: "Send the OWNER a message on Telegram, in the chat bin/fleet-telegram connects to this machine's fleet — for something the owner should see on their phone now (a result, a question, a finished PR), not for a reply to a message they sent from there: a Telegram turn's final message already goes back on its own. Markdown is converted to what Telegram shows (bold, italics, code, links) and long text is split. `file` sends a file as well (a JPEG or PNG as a photo, anything else as a document), with `text` as its caption. Fails, saying why, when the channel is not set up (fleet-telegram status).",
    inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'the message (markdown)' }, file: { type: 'string', description: 'absolute path of a file to send with it' } }, required: ['text'], additionalProperties: false } },
  { name: 'fleet_queue', description: "List the prompts still WAITING in a session's queue — held until its turn ends (fleet_send after_turn:true, or a send the fleet held and said why) and not delivered yet. One line per prompt: queued-at (epoch seconds), the prompt base64-encoded, and kind ('nudge' for the fleet's own wakes, else empty), tab-separated. Empty output is an empty queue.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_unqueue', description: "Take a prompt back OUT of a session's queue before it is delivered — the first waiting one whose text is exactly `prompt`. Refused, saying so, when it is no longer there: it has already been typed into the session and can no longer be edited.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' }, prompt: { type: 'string' } }, required: ['session', 'prompt'], additionalProperties: false } },
  { name: 'fleet_ledger', description: "A session's request LEDGER, in its two directions: what the session still owes (the asks made of it, its own promises) and what waits on the OWNER (the questions it asked them, the requests it holds until they decide). verb `list` (the default) prints both. `explain` asks the session to explain item `id` to the owner in plain words and in their language — sent as a prompt that waits for a running turn to end and never interrupts it; the explanation is kept on the item (the phone's list shows it). `answer` records the owner's answer to item `id` (`text`, or `option` for one of the item's options) — the ledger's half only: the session is not told, so send it the answer too.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' }, verb: { type: 'string', enum: ['list', 'explain', 'answer'] }, id: { type: 'string', description: 'the item id (explain, answer)' }, text: { type: 'string', description: "answer: the owner's words" }, option: { type: 'string', description: "answer: the key of the item's option the owner picked (a, b, 1, 2…)" } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_wake', description: "Wake a session that fleet-hibernate put to sleep: start its process again and replay its conversation by id. Different from fleet_resume, which un-parks a session that never stopped running — this one's process is gone. Succeeds only once the session is still up a few seconds after its first prompt, with whatever was typed in its box when it slept put back unsent. Fails at once, with the reason and what to do, when its profile is logged out or a trust, first-run or login screen stands in the way; with the pane's last lines if it exits early or does not replay inside the timeout. A session that was never prompted wakes as a fresh agent in the same folder.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_reopen', description: "Reopen a LOST session: one the machine killed (a crash or reboot took its tmux server) that left its status record and conversation behind, shown as `lost` by fleet_list, fleet_digest and the grid. Starts it again under the same name, resuming ITS OWN conversation by id, in its recorded folder, as its recorded agent (fleet-restart --reopen) — never the newest conversation in the folder. To forget a lost session instead, fleet_stop it; its transcript is kept either way.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_resume', description: 'Un-park a worker paused with fleet_pause; optionally dispatch a prompt to wake it immediately.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' }, prompt: { type: 'string' } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_stop', description: "Cleanly STOP a worker for good: kill its session and clear its fleet state (status file, park/schedule markers + the schedule waiter, manifest entry). Use for a finished worker, an ORPHAN whose git worktree was removed (its session lingers in fleet_list otherwise), or an ASLEEP session (hibernated; fleet_list shows it as asleep with its age) — for that one there is no process to kill, and this clears the card it leaves on the grid and the phone. \"Clean up the asleep ones\" = fleet_list, then fleet_stop each asleep row. Unlike fleet_pause (which only parks), this removes it. reclaim:true ALSO removes its git worktree — the one-call \"this one is done\", instead of stopping here and running `git worktree remove` somewhere else. Whether removal is safe is decided by fleet-clean's own gates (clean tree, no other session, PR merged or fully pushed); if it isn't, the session still stops and the worktree is kept with the reason. force:true (with reclaim) is the escalation for exactly that case — `git worktree remove --force`, which DELETES uncommitted work; ask for it only after a plain reclaim reported why it declined. Without reclaim it does not touch git. Can't stop 'master': it is the fleet's lead, and reclaim would aim at the repo's own main checkout.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string' }, reclaim: { type: 'boolean', description: "also remove its git worktree when it is safe to (PR merged or fully pushed, clean, no other session)" }, force: { type: 'boolean', description: "with reclaim: remove the worktree ANYWAY, past those gates. Destroys uncommitted work — the deliberate second step after a reclaim was declined" }, children: { type: 'boolean', description: "the session is a SUB-LEAD (it spawned workers of its own): stop and reclaim its workers first, then it. Without this a stop of a sub-lead that still has workers is REFUSED and names them — ask the owner before passing it" } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_rename', description: "Rename a worker's session AND move its worktree folder (git worktree move) in one step, so the two never drift apart. Migrates its state record (so fleet_read, the grid and the phone keep finding its conversation), its pause/notify-lead/schedule/agent/exited/asleep markers, reply addresses, fleet_worktrees manifest row, its slot in the grid's card order, and its _term-/_edit- tabs to the new name. Refuses on a live-session/path collision or a dirty worktree git won't move. Can't rename 'master'.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string', description: 'current session name' }, new_name: { type: 'string', description: 'new name for both the session and its worktree folder' } }, required: ['session', 'new_name'], additionalProperties: false } },
  // A REGISTERED PROJECT'S LEAD, STARTED BY NAME — the narrow half of fleet_project_add. It takes
  // no path, so it cannot register anything: the project must already be in the projects file
  // (fleet-project start looks it up there). What the phone's lead button sends for a project
  // with no lead, on its own machine and through a paired one (bin/fleet-serve.mjs PAIR_VERBS).
  { name: 'fleet_lead_start', description: "Start the lead (master) of a project that is ALREADY registered (see fleet_projects) and has no lead running. Takes the project's name only — never a path, so it cannot add a project (that is fleet_project_add). Starts the project's own agent in its main checkout with no prompt. Refuses a lead that is asleep (fleet_wake brings back its own conversation; a start would begin a new one); a lead already running is left alone and said so.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: 'the registered project whose lead to start (name from fleet_projects)' } }, required: ['project'], additionalProperties: false } },
  { name: 'fleet_project_add', description: "Register a NEW project (its own fleet) from a path — the CLI form of the Projects screen's '+ add project'. Use this when work belongs to a repo that is NOT part of any existing fleet: registering it and starting its master is correct, whereas spawning a worker inside your own fleet would put it on the wrong socket and under the wrong project. start:true boots its master immediately so you can fleet_send to it.",
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'project root: the repo, or a folder holding its checkouts' }, name: { type: 'string', description: 'project name (default: the folder name)' }, profile: { type: 'string', description: 'work (default) or another profile' }, agent: { type: 'string', description: "default coding CLI for this project's master and its workers (fleet-agent list; omit for claude)" }, start: { type: 'boolean', description: 'also start its master session' } }, required: ['path'], additionalProperties: false } },
  { name: 'fleet_project_agent', description: "Set or clear an EXISTING project's default agent — the 4th column of the projects list, inherited by the next master it starts and by workers spawned in it that do not name one. Omit `agent` (or pass an empty string) to clear it back to the default, claude. The RUNNING master switches too: at once when idle, after its current turn when not; switching back to an agent it ran before resumes that agent's own conversation (codex, which cannot resume, starts fresh). Running workers keep their agent.",
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'project name (from fleet_projects)' }, agent: { type: 'string', description: 'an agent from fleet-agent list; empty or omitted clears it back to claude' } }, required: ['name'], additionalProperties: false } },
  { name: 'fleet_project_model', description: "Set or clear an EXISTING project's default model — what its sessions START on from their next start (a new worker, a restart, a wake), below a session's own pin (fleet_model) and above the profile default. Never master's: a master moves only by its own pin (fleet_model session:master). Running sessions keep the model they have. Omit `model` (or pass an empty string) to clear it back to the profile default.",
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'project name (from fleet_projects)' }, model: { type: 'string', description: 'opus, sonnet, haiku or a full model id; empty or omitted clears it' } }, required: ['name'], additionalProperties: false } },
  // A RUNNING SESSION'S MODEL, which before this only a NEW worker could be given (fleet_spawn's
  // model/kind). The CLI's whole contract rides along: Claude sessions only, never mid-turn,
  // the outcome read back from the transcript, the profile's settings.json left as it was, and
  // a pin so a wake or a restart keeps it. The description carries WHEN to move one, because
  // the tool is no use to a lead that does not know a cheaper model is the right answer.
  { name: 'fleet_model', description: "Show or change the MODEL — or the AGENT — a session runs on, without losing its conversation. With no `model`: what it runs on now (its last reply's model, or what it started on), what it will start on next (its pin, the project default, or the profile default), and for a session that has switched agents, the conversation it keeps on each. With `model` (opus | sonnet | haiku | a full id) on a Claude session: moves it as soon as it is free — at once when idle (the answer says whether it took), after its current turn when not (the answer says it is queued; call again without `model` for the outcome) — and PINS it, so a wake, a restart or a reopen keeps it. The profile's own default is left exactly as it was. `unpin:true` drops the pin (its next start goes back to the project/profile default). With `model` as `<agent>` or `<agent>:<model>` (claude, claude:sonnet, codex, codex:<model>): moves the RUNNING session to that agent in place — same name, worktree and branch — once its turn ends, and hands its conversation over without a summary: in full the first time, and to an agent it ran before only what happened since (that agent's own conversation is resumed). The incoming agent is told what was left out and reads it with fleet_history. `message` rides with an agent switch and is sent, exactly as given, after the handoff. Only the session moves; a master's project keeps its agent setting (fleet_project_agent). WHEN: move a session DOWN (sonnet, haiku) when its work is lists, lookups, formatting, summaries or routine edits; move it UP (opus) for graded, sworn or high-stakes reasoning — legal and immigration forms, money, a review that decides a merge. Say which model and why in the same reply, so the owner can disagree.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to act on (name from fleet_projects); omit for your own fleet" }, session: { type: 'string', description: 'the session (see fleet_list — its MODEL column)' }, model: { type: 'string', description: 'opus, sonnet, haiku, or a full model id; or <agent>[:<model>] (claude, codex, codex:<model>) to move it to another agent; omit to only read' }, message: { type: 'string', description: 'with an agent switch: a message for the incoming agent, sent verbatim after the handoff' }, unpin: { type: 'boolean', description: 'drop the pin instead (no model)' } }, required: ['session'], additionalProperties: false } },
  // THE OTHER HALF OF A HANDOFF. A switched session is handed a budgeted slice of its thread
  // (lib/handoff.mjs) whose preamble names what was left out by item number; this reads it.
  { name: 'fleet_history', description: "Read a session's EARLIER conversation by item number, across every agent it has run (Claude Code and Codex transcripts alike). A session switched to another agent is handed a budgeted slice of its thread whose first lines name what was left out — e.g. `claude#2–14, #17` — and this is how that is read: `agent` and the item range `from`..`to`. With no range: how many items each agent's conversation has. One item is one request, one reply, one command with its exit code and output, or one set of file changes; reasoning and raw tool state are never kept. Read only what the work needs.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "another project's fleet to read (name from fleet_projects); omit for your own fleet" }, session: { type: 'string', description: 'the session whose history to read (often your own)' }, agent: { type: 'string', description: 'claude or codex — whose conversation the item numbers belong to' }, from: { type: 'number', description: 'first item number' }, to: { type: 'number', description: 'last item number' }, max: { type: 'number', description: 'characters per item before it is cut (default 8000)' } }, required: ['session'], additionalProperties: false } },
  { name: 'fleet_worktree_remove', description: "Remove ONE git worktree that no session is using — the `x` on a grey FREE card in the grid. Whether removal is safe is decided by fleet-clean's own gates (clean tree, fully pushed or merged, no live session); if they decline, the worktree is kept and the reason is printed. force:true is the escalation for exactly that case — the grid's `f = remove anyway` — and it DELETES UNCOMMITTED WORK. It still refuses a main checkout, a worktree a live session is standing in, and Claude's own .claude/worktrees trees. Use fleet_stop reclaim for a worktree that still has a session on it.",
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: "the project whose worktree this is (name from fleet_projects); omit for your own fleet" }, path: { type: 'string', description: 'absolute path of the worktree to remove' }, force: { type: 'boolean', description: 'remove it past those gates — destroys uncommitted work; the deliberate second step after a plain removal was declined' } }, required: ['path'], additionalProperties: false } },
  { name: 'fleet_project_remove', description: "Unregister a project — drop its entry from the projects list. Its sessions, worktrees and history are untouched; this is the `x` on the Projects screen, not a delete.",
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'project name (from fleet_projects)' } }, required: ['name'], additionalProperties: false } },
  { name: 'fleet_projects', description: "List every ghostfleet project: name, profile, path, fleet socket and how many sessions are live. These names are what the `project` argument accepts, so a lead in one repo can list/send/read/answer/pause/stop a session in ANOTHER project's fleet. When this machine is paired with another (fleet-serve pairs), that machine's shared projects are listed too, as <name>@<machine> with a MACHINE column: list, read, inbox, send, send_file, interrupt and spawn take that address and run THERE (send, send_file, interrupt and spawn only while that machine allows it: fleet-serve pair --agents on, run on it). This is how a session on the other machine is reached — Claude Code's SendMessage and ListAgents see this machine only.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  // ONE LOOK AT EVERYTHING, FROM FILES. fleet_list is one fleet and fleet_inbox is one
  // fleet's feed; a master of masters that called them per project would spend a turn per
  // project to learn that nothing happened, which is the polling the inbox exists to
  // remove. This reads what the hooks already wrote across every profile — status files,
  // inboxes, the asleep/parked/exited markers — and costs no agent anything.
  { name: 'fleet_digest', description: "One rollup across EVERY fleet on EVERY profile, read from files: who needs you (with the note), what is working, what is ready, asleep, parked or exited, what finished or was answered since your last look, and the open PRs already known. Cheap — no session is asked anything. Call this FIRST when asked how everything is doing, or when woken; then act on ONE project with the per-fleet tools. A plain call advances the 'since last look' stamp; peek:true does not.",
    inputSchema: { type: 'object', properties: { json: { type: 'boolean', description: 'return the digest as data rather than as text' }, peek: { type: 'boolean', description: "look without advancing the 'since last look' stamp (for a poll, not for a read)" } }, additionalProperties: false } },
  // THE FLEET'S MEMORY (docs/MEMORY.md), read: bin/fleet-know, the same queries. The project
  // it briefs on is `about`, NOT `project` — every other tool's `project` names the FLEET to
  // act in and is resolved against this machine's project list, while the memory answers
  // about every profile and every paired machine at once (acme-api@vm is a project here).
  { name: 'fleet_know', description: "The fleet's memory: what each project is, where it stands and why, recorded from what every session, spawn, merge and ledger item did — across EVERY profile and every paired machine. Answer \"where does X stand\" from here BEFORE reading files. about:<project> is a one-page brief (what it is; live sessions, open branches and PRs, the last deploy; what is open; recent decisions with their source); waiting:true lists everything waiting on the owner; touched:<path> lists the sessions and PRs that touched a file; find:<text> searches the raw events, and when fewer than 3 hold every word the events nearest in meaning follow, each with a score; find:<text> with semantic:true searches by meaning only, ranked (a question in Spanish finds an event written in English); rules:<project> lists the owner's standing rules that apply to a project, most specific first (\"\" for this profile's); about:<project> with fact:<key> reads one keyed fact, and says \"not recorded\" when nothing holds now; history:<project> is what happened to it, newest last and grouped by day, narrowed by since and until. With none of them: every project it knows. at:<time> answers as it stood then. Every decision and description says who said it: [owner], [lead], [worker] or [model]; about:<project> lists the owner's and the lead's decisions and counts the workers' (every worker's fleet-ack is one); all:true lists those too; trusted:true narrows about:<project> to the owner's and the lead's word. An item marked [private] is readable here but must not be pasted into a prompt for another model vendor; a line \"N private rows in <project> — ask its lead\" stands for rows this session may not read, and that project's lead is who to ask. who:<question> says which project knows: the rows that bear on it, the private ones counted, the projects whose line on the map names it, and the command that asks that project's lead — call it BEFORE asking the owner something or telling him something waits on him; memory is a record, not proof of current state. knows:<project> with topics:\"…\" records what that project knows, its line on the map. mark:[ids] with as:\"sensitive\" or \"plain\" corrects what the memory read those events as: sensitive keeps them to their own project, plain lets the profile's other projects read them (plain takes a lead).",
    inputSchema: { type: 'object', properties: {
      about: { type: 'string', description: 'a project to brief on: name, name@machine (a paired one) or name/profile' },
      all: { type: 'boolean', description: 'with about: list the decisions workers recorded too, which the page otherwise counts and leaves out (json always has them, each with its authority)' },
      trusted: { type: 'boolean', description: 'with about: only what the owner or a lead said, in decisions, what the project is, and what it depends on' },
      waiting: { type: 'boolean', description: 'everything waiting on the owner, every project' },
      touched: { type: 'string', description: 'a file path (repo-relative, or its tail): which sessions touched it and the PRs it went into' },
      find: { type: 'string', description: 'words to search the raw recorded events for (every word must appear); when fewer than 3 events match, the nearest by meaning follow' },
      semantic: { type: 'boolean', description: 'with find: search by meaning only, on this machine, ranked with a score — for a question whose words the events may not use, or in another language. Needs the optional local runtime (fleet-find --install); without it the answer says so' },
      rules: { type: 'string', description: 'the standing rules that apply to this project: name or name/profile, or "" for what applies to every project in this profile. project: beats profile beats all, and the answer says so' },
      fact: { type: 'string', description: 'with about: one keyed fact of that project, by its key' },
      history: { type: 'string', description: 'what happened to this project, one line each, newest last, grouped by day: merged PRs, decisions and rules with who said them, deploys, keyed facts changing, workers started and finished, commits' },
      since: { type: 'string', description: 'with history: from this date or time. A range too long to print says "+N earlier" and how to read those' },
      until: { type: 'string', description: 'with history: up to this date (the whole of that day) or time' },
      at: { type: 'string', description: 'answer as it stood at this time: ISO, epoch, or "3d ago" (default now)' },
      mark: { type: 'array', items: { type: 'string' }, description: 'event ids (find and the recall print them) to correct, with as' },
      as: { type: 'string', enum: ['sensitive', 'plain'], description: 'with mark: sensitive (only its own project reads it, marked) or plain (every project of its profile does; a lead only)' },
      who: { type: 'string', description: 'a question: which project knows the answer. Its rows, the private ones counted, the map lines that name it, and the fleet-send that asks its lead' },
      knows: { type: 'string', description: 'a project (name or name/profile) whose line on the map to record, with topics' },
      topics: { type: 'string', description: 'with knows: what the project knows, the topics another project would come to it for, in a line' },
      json: { type: 'boolean', description: 'return data rather than text' } }, additionalProperties: false } },
];

// REFUSING A CALL, so the caller can see it was refused. MCP's error channel for a tool
// call is a result flagged isError — a client renders that as a failed call, where the
// same words in an ordinary result render as the tool's output. The bug this exists for
// returned the normal success line, so text alone would only be half a fix: the lead's
// transcript would still show a green call.
export const fail = (msg) => ({ isError: true, text: `error: ${msg}` });

// THE LEAD IS NOT A WORKER, and this is where saying so has to happen.
//
// Three commands already refuse it: bin/fleet-stop won't stop 'master', bin/fleet-rename
// won't rename it, and fleet-clean won't remove a main checkout. But they all refuse in
// the SHELL, and a nonzero exit from one of these is not a refusal here — combined()
// hands the child's output back as ordinary text on purpose (several of them write to
// stderr on success). So `fleet_stop --reclaim master` came back as a plain string, which
// runVerb reads as ok:true: the phone showed a SUCCESS toast carrying the words "refusing
// to stop 'master'", and fleet-serve's audit logged it as `result: 'ran'`. The guard held
// and the report lied about it.
//
// Refusing in plan() fixes both callers at once, because plan() is the only layer both
// go through: the MCP server returns {isError:true} to the agent, and the daemon returns
// a 400 with `result: 'refused'` in the audit. It is also the layer that CANNOT be
// bypassed by a client that simply doesn't draw the button — docs/mobile.md §7's rule,
// and the reason this landed with the lead's card: until now nothing could name master
// as a target from a phone, and now everything can.
const LEAD = 'master';
const notTheLead = (tool, session, why) => (String(session) === LEAD
  ? { kind: 'fail', ...fail(`${tool}: refusing to ${why} '${LEAD}' — it is the fleet's lead, not a worker (every project needs one, and its checkout is the repo itself)`) }
  : null);

// `required` in an inputSchema is a declaration to the CLIENT; the server never enforced
// it. So a client that dropped a key handed the tool `undefined`, and `String(undefined)`
// is the seven-character word "undefined" — pasted into a worker's input box and
// submitted as its prompt, while the call answered `fleet-send: → <session>` as usual.
// Four dispatches from one lead were lost that way, with nothing on either side to see.
// Validate here instead, and name the tool and the argument so the next one reads
// "fleet_send: missing required argument 'prompt'".
//
// Driven off the schema's own `required` rather than a check per tool: 13 tools and 12
// required arguments today, and a hand-written list drifts from the schema the first
// time one is added.
//
// EMPTY STRING is refused too — everywhere but one place. "" is not an addressable
// session, worktree name or path, and an empty prompt pastes nothing and submits it,
// which loses the caller's instruction exactly as the missing key did. fleet_answer's
// `text` is the exception: it is raw keystrokes whose own description promises a trailing
// Enter, so "" reads as a deliberate bare Enter, and whether that is honoured belongs to
// fleet-answer — which today refuses it by name ("nothing to send — give <text> or --key
// Name"). Nothing silent gets through either way; a *missing* text still cannot, because
// that is what would type u-n-d-e-f-i-n-e-d into a permission dialog.
const EMPTY_OK = new Set(['fleet_answer.text']);

export function argError(name, a) {
  const req = TOOLS.find(x => x.name === name)?.inputSchema?.required || [];
  for (const k of req) {
    const v = a[k];
    if (v === undefined || v === null) return `${name}: missing required argument '${k}'`;
    // Wrong TYPE is the same defect wearing another hat: String([]) is "", String({}) is
    // "[object Object]", and both reach a shell command as quietly as "undefined" did.
    if (typeof v !== 'string')
      return `${name}: required argument '${k}' must be a string, got ${Array.isArray(v) ? 'array' : typeof v}`;
    if (v === '' && !EMPTY_OK.has(`${name}.${k}`)) return `${name}: required argument '${k}' is empty`;
  }
  return null;
}

// Every project's live session count, for fleet_projects. Kept synchronous in both
// executors on purpose: it is one `tmux list-sessions` per project against a local
// socket, and the measured cost of all 14 is well under the 0.39s the grid itself takes.
function projectRows() {
  return projects().map(p => {
    let n = '0';
    try { n = String(execFileSync('tmux', ['-u', '-L', p.sock, 'list-sessions', '-F', '#{session_name}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean).length); } catch {}
    return { name: p.name, profile: p.profile, sock: p.sock, live: n, path: p.path };
  });
}
function projectTable(rows = projectRows()) {
  return rows.length
    ? `${'PROJECT'.padEnd(18)} ${'PROFILE'.padEnd(9)} ${'FLEET'.padEnd(26)} ${'SESSIONS'.padEnd(8)} PATH\n${rows.map(r =>
        `${r.name.padEnd(18)} ${r.profile.padEnd(9)} ${r.sock.padEnd(26)} ${r.live.padEnd(8)} ${r.path}`).join('\n')}`
    : '(no projects configured)';
}
// ...and with a paired machine: the same columns and a MACHINE beside each name, every row's
// project spelled the way the tools take it (acme-api, or acme-api@vm). A machine that did not
// answer gets a line saying so, never a silent gap: an empty section and an unreachable machine
// must not read the same.
function mergedTable({ rows, notes }) {
  const w = Math.max(18, ...rows.map(r => r.name.length));
  const m = Math.max(8, ...rows.map(r => r.machine.length));
  const head = `${'PROJECT'.padEnd(w)} ${'MACHINE'.padEnd(m)} ${'PROFILE'.padEnd(9)} ${'FLEET'.padEnd(26)} ${'SESSIONS'.padEnd(8)} PATH`;
  const body = rows.map(r => `${r.name.padEnd(w)} ${r.machine.padEnd(m)} ${r.profile.padEnd(9)} ${r.sock.padEnd(26)} ${r.live.padEnd(8)} ${r.path}`);
  return [rows.length ? head : '(no projects configured)', ...body, ...notes].join('\n');
}

// The single decision point: validate, resolve the project, and say what should run.
// Returns {kind:'fail'|'text'|'run'} — never executes anything.
export function plan(name, a = {}) {
  const bad = argError(name, a);
  if (bad) return { kind: 'fail', ...fail(bad) };   // before anything runs, or resolves
  // ANOTHER MACHINE'S PROJECT (mcp/fleet-remote.mjs): `acme-api@vm`. Decided here, before
  // target(), which knows only this machine's projects and would answer "unknown project" for a
  // name that is perfectly real somewhere else. A bare name never reaches this branch, so every
  // call that worked before means what it meant.
  const addr = addressOf(a.project);
  if (addr) return remotePlan(name, a, addr);
  if (name === 'fleet_projects' && hasPeers()) return { kind: 'remote-projects' };
  // A FILE FOR A SESSION HERE needs no handing over: it can open the path where it is.
  if (name === 'fleet_send_file')
    return { kind: 'fail', ...fail(`fleet_send_file hands a file to a session on the PAIRED machine (project <name>@<machine>; fleet_projects lists them${hasPeers() ? '' : ' — this machine is paired with none: fleet-serve pairs'}). '${a.project}' is this machine's, and a session here can open the file where it is: fleet_send it the path`) };
  let t;
  try { t = target(a.project); } catch (e) { return { kind: 'fail', ...fail(e.message) }; }
  switch (name) {
    case 'fleet_project_add': {
      const args = ['add', String(a.path)];
      if (a.name) args.push('--name', String(a.name));
      if (a.profile) args.push('--profile', String(a.profile));
      if (a.agent) args.push('--agent', String(a.agent));
      if (a.start) args.push('--start');
      return run('fleet-project', args);
    }
    // Empty/absent CLEARS. `--none` rather than an empty argument, so the intent is in
    // the argv a user can read back out of a log — an empty string there is
    // indistinguishable from an argument that got lost on the way.
    // No -s: fleet-project takes a subcommand first, and finds the fleet from the name and
    // profile itself — the same two columns target() read the project from.
    case 'fleet_lead_start':
      return run('fleet-project', ['start', t.name, '--profile', t.profile || 'work']);
    case 'fleet_project_agent':
      return run('fleet-project', ['agent', String(a.name), String(a.agent || '').trim() || '--none']);
    // `default` rather than an empty argument, for the reason `--none` is above.
    case 'fleet_project_model':
      return run('fleet-project', ['set', String(a.name), 'model', String(a.model || '').trim() || 'default']);
    case 'fleet_projects': return { kind: 'text', text: projectTable() };
    // No target and no -s: the digest is every fleet at once, and it resolves the
    // profiles itself from the same projects files target() reads.
    case 'fleet_digest': {
      const args = [];
      if (a.json) args.push('--json');
      if (a.peek) args.push('--peek');
      return run('fleet-digest', args);
    }
    // Across every fleet, like the digest: no target. One query per call, in the order the
    // CLI reads them, so a caller who sets two gets the first rather than a silent mix.
    case 'fleet_know': {
      // A leading '-' must not read as a flag.
      for (const [k, x] of [['about', a.about], ['rules', a.rules], ['fact', a.fact], ['history', a.history], ['knows', a.knows]]) {
        if (x && String(x).startsWith('-')) return { kind: 'fail', ...fail(`fleet_know: '${x}' is not a ${k === 'fact' ? "fact's key" : 'project name'}`) };
      }
      // The options first: `find` ends in a `--`, and anything after that is a word to search
      // for, so `at` and `json` beside a find used to be searched for instead of obeyed.
      // --via is how a read is told from one at a terminal (fleet-know reads).
      const args = ['--via', 'mcp'];
      if (a.at) args.push('--at', String(a.at));
      if (a.since) args.push('--since', String(a.since));
      if (a.until) args.push('--until', String(a.until));
      if (a.trusted) args.push('--trusted');
      if (a.all) args.push('--all');
      if (a.json) args.push('--json');
      // A correction is a write, and the one verb here that is: it goes first, alone.
      if (a.mark !== undefined) {
        const ids = (Array.isArray(a.mark) ? a.mark : [a.mark]).map(String);
        if (!ids.length || ids.some(x => !/^k[0-9a-f]{16}$/.test(x)) || !['sensitive', 'plain'].includes(a.as)) return { kind: 'fail', ...fail('fleet_know: mark takes event ids (k and sixteen hex digits) and as: "sensitive" or "plain"') };
        return run('fleet-know', ['mark', ...ids, a.as]);
      }
      if (a.knows !== undefined) {
        if (!a.knows || !String(a.topics || '').trim()) return { kind: 'fail', ...fail('fleet_know: knows takes a project and topics: "<what it knows>"') };
        return run('fleet-know', [...args, 'knows', String(a.knows), String(a.topics)]);
      }
      if (a.rules !== undefined) { args.push('rule', 'list'); if (a.rules) args.push(String(a.rules)); }
      else if (a.history) args.push('history', String(a.history));
      else if (a.about && a.fact) args.push('fact', String(a.about), String(a.fact));
      else if (a.about) args.push(String(a.about));
      else if (a.waiting) args.push('waiting');
      else if (a.touched) args.push('touched', String(a.touched));
      else if (a.who) args.push('who', '--', String(a.who));
      else if (a.find) args.push('find', ...(a.semantic === true ? ['--semantic'] : []), '--', ...String(a.find).split(/\s+/).filter(Boolean));
      return run('fleet-know', args);
    }
    case 'fleet_list': return run('fleet-list', [], t);
    case 'fleet_send': {
      const args = [];
      if (a.reply_to) {
        const me = self();
        // Refuse rather than send it one-way: a caller that asked for an answer and
        // silently didn't get a return address would wait for a reply that can't come.
        if (!me) return { kind: 'fail', ...fail('reply_to needs this session to be inside a fleet ($TMUX names none). Send without reply_to, or from Bash: fleet-send --reply-to <socket>/<session> …') };
        args.push('--reply-to', `${me.sock}/${me.sess}`, '--reply-dir', me.dir);
      }
      if (a.anyway === true) args.push('--anyway');
      // THE SENDER, which fleet-send reads from $TMUX and this server clears: without it a
      // worker's message to its lead could never go as an agent message from the worker, and
      // would be typed into the lead's box as if its owner had written it (bin/fleet-send, "a
      // message, not a dispatch"). Whether it IS a message is fleet-send's rule; `message`
      // only overrides it, true for any session, false to type it in as a dispatch.
      // Only from inside that session's pane, which fleet-send checks too and refuses otherwise.
      // A stdio server is a child of the session's claude, so it passes; the shared server
      // (fleet-mcp-shared.mjs) runs under its own daemon and names the session from headers,
      // which fleet-send cannot check, so from there the send is typed in, as it was before
      // messages, instead of refused.
      const me = self();
      if (me && inPane(me.sock, me.sess)) args.push('--sender', `${me.sock}/${me.sess}`, '--sender-dir', me.dir);
      if (a.message === true) args.push('--message');
      if (a.message === false) args.push('--dispatch');
      // Held for after the turn only when asked, with a strict true like anyway's: a send to a
      // working session goes into its turn by default (bin/fleet-send, "the queue").
      if (a.after_turn === true) args.push('--after-turn');
      if (a.why) args.push('--why', String(a.why));
      // The sender's word on whether the brief asks for a change (bin/fleet-send --read-only):
      // strict booleans, and false is a word too (--changes), so a lead can say either.
      if (a.read_only === true) args.push('--read-only');
      else if (a.read_only === false) args.push('--changes');
      // `--` BEFORE THE POSITIONALS, as fleet_answer's: a session named "--owner" handed over
      // bare would parse as the flag that marks the owner's words (asOwner).
      args.push('--', String(a.session), String(a.prompt));
      // For fleet-send's "the answer will not come back" line: from the shared server there is
      // no --sender, so it could not tell a session is asking (bin/fleet-send, NO_REPLY).
      return run('fleet-send', args, t, me ? { asker: `${me.sock}/${me.sess}` } : {});
    }
    case 'fleet_read': {
      // Two output modes, ONE transcript-locating implementation (see bin/fleet-read's
      // header for why a second one would eventually answer with the wrong session's
      // conversation on a recycled worktree).
      if (a.json) {
        const args = ['--json', String(a.session)];
        if (a.limit) args.push('--limit', String(Number(a.limit) || 20));
        if (a.before) args.push('--before', String(a.before));
        if (a.unless) args.push('--unless', String(a.unless));
        return run('fleet-read', args, t);
      }
      return run('fleet-read', [String(a.session), String(a.n || 1)], t);
    }
    case 'fleet_spawn': {
      const args = [String(a.name)];
      if (a.branch) args.push('--branch', String(a.branch));
      if (a.from) args.push('--from', String(a.from));
      if (a.model) args.push('--model', String(a.model));
      if (a.effort) args.push('--effort', String(a.effort));
      if (a.kind) args.push('--kind', String(a.kind));
      if (a.role) args.push('--role', String(a.role));
      if (a.at) args.push('--at', String(a.at));
      if (a.reuse) args.push('--reuse', String(a.reuse));
      if (a.force_new) args.push('--new');
      if (a.ignore_disk === true) args.push('--ignore-disk');
      if (a.prompt) args.push('--prompt', String(a.prompt));
      if (a.why) args.push('--why', String(a.why));
      if (a.read_only === true) args.push('--read-only');
      // noSock + cwd: spawn finds the repo (and so the owning fleet) from where it runs,
      // and an explicit -s would pin the socket past that. Everything else here is
      // addressed by socket. See invocation()'s note.
      return run('fleet-spawn', args, t, { noSock: true, cwd: t ? checkoutOf(t) : undefined });
    }
    // Positional session|path, exactly as the CLI takes it, and -s comes from `t` the way
    // every other targeted command here gets it. With no session it falls through to the
    // command's own "companion for the worktree you're standing in" — so cwd is set for a
    // cross-project call, or standing-in-the-wrong-place would pick the caller's tree.
    case 'fleet_companion':
      return run('fleet-companion', a.session ? [String(a.session)] : [], t,
                 { cwd: t ? checkoutOf(t) : undefined });
    // `--` before the positionals, as fleet_send's: a session or model spelled "--unpin" must
    // not become the flag. unpin and a model together are two answers to one question; refused
    // here, before anything runs, rather than letting the CLI pick one.
    case 'fleet_model': {
      if (a.unpin === true && a.model) return { kind: 'fail', ...fail('fleet_model: pass a model OR unpin:true, not both') };
      if (a.message !== undefined && !a.model) return { kind: 'fail', ...fail('fleet_model: `message` goes with an agent switch — pass model as <agent>[:<model>]') };
      const args = a.unpin === true ? ['--unpin'] : [];
      if (a.message !== undefined) args.push('--message', String(a.message));
      args.push('--', String(a.session));
      if (a.model && a.unpin !== true) args.push(String(a.model));
      return run('fleet-model', args, t);
    }
    case 'fleet_history': {
      const args = ['read', String(a.session)];
      if (a.agent) args.push('--agent', String(a.agent));
      for (const k of ['from', 'to', 'max']) if (a[k] !== undefined && a[k] !== null && a[k] !== '') args.push(`--${k}`, String(Math.max(0, Math.floor(Number(a[k]) || 0))));
      return run('fleet-handoff', args, t);
    }
    case 'fleet_worktrees': return run('fleet-worktrees', [], t, { cwd: t ? checkoutOf(t) : undefined });
    // peek: set only by fleet-serve, for a session on a paired machine reading this one's inbox
    // (runVerb) — it shows what is new without marking it seen for this fleet's own lead.
    case 'fleet_inbox': return run('fleet-inbox', a.all ? ['--all'] : a.peek === true ? ['--peek'] : [], t);
    // `--` BEFORE THE POSITIONALS, always. fleet-answer takes --human-approved, and a text
    // or session of "--human-approved" handed over bare would parse as it — the one flag
    // this tool must never be able to set. See withHuman() for the one path that sets it.
    case 'fleet_answer': {
      const args = [];
      if (a.no_enter) args.push('--no-enter');
      // The fingerprint of the prompt the caller was looking at (the phone always sends
      // one): fleet-answer re-captures and refuses if it is not what is on screen now.
      if (a.expect !== undefined && a.expect !== null) args.push('--expect', String(a.expect));
      args.push('--', String(a.session), String(a.text));
      return run('fleet-answer', args, t);
    }
    case 'fleet_wake': {
      // No lead guard: a lead can be hibernated (by name, or by --pressure behind the leads
      // switch — never by the threshold), and waking one is the opposite of the thing notTheLead exists to
      // prevent. No -s without a target either: fleet-hibernate resolves the caller's own
      // fleet from $TMUX, and refuses a name asleep in several rather than picking one.
      return run('fleet-hibernate', ['--wake', String(a.session)], t);
    }
    // fleet-restart refuses a live name, a session with no recorded id and a checkout that is
    // gone, each with its reason — so a reopen that cannot happen says why instead of
    // starting a blank conversation under the old card's name.
    case 'fleet_reopen':
      return run('fleet-restart', ['--reopen', String(a.session)], t);
    case 'fleet_pause': {
      // Pause is a WORKER verb — its own description says "park a worker" — and the
      // governor already keeps this rule for itself: bin/fleet-governor excludes master
      // from the sessions it parks ("master is never parked"), because a fleet whose lead
      // is off has nothing to drain fleet-inbox or dispatch the next task, and the way out
      // was flipping a marker by hand. It only became reachable from a phone when the lead
      // gained a card, and there it is one careless swipe on the FIRST one.
      //   RESUME IS DELIBERATELY NOT GUARDED. The recovery direction has to stay open, or
      // a lead parked by an older build — or by hand — could not be turned back on from
      // the one surface that can see it.
      //   JARVIS SAYS WHY. Its master is refused like every lead, but the rule that holds
      // for it is stronger — it is never slept at all — and the owner reading the refusal
      // needs the one way that does take it down, which is the CLI's, not a tool's.
      if (String(a.session) === LEAD) {
        let m = null; try { m = readMarker(); } catch {}
        const sock = t ? t.sock : (self()?.sock || process.env.CLAUDE_FLEET_SOCK);
        if (m && sock && sock === m.sock)
          return { kind: 'fail', ...fail(`fleet_pause: refusing — Jarvis is always on; it is never hibernated, parked or paused. To take it offline for good, from a shell: fleet-stop -s ${m.sock} master`) };
      }
      const nl = notTheLead('fleet_pause', a.session, 'park');
      if (nl) return nl;
      return run('fleet-pause', [String(a.session)], t);
    }
    // NOT GUARDED FOR THE LEAD, ON PURPOSE. notTheLead protects the fleet from a lead that
    // is OFF; an interrupt ends one turn and leaves it on, which is exactly what the owner
    // needs when the lead itself is the one running away.
    case 'fleet_interrupt':
      return run('fleet-pause', ['--interrupt', String(a.session)], t);
    // The queue's format belongs to fleet-send, so both are fleet-send's own modes.
    // No project: ghosts are this machine's one fleet of them, found by fleet-serve itself. The
    // caller's own CLAUDE_FLEET_SOCK/SLOT ride in the env, which is how fleet-ghost says who asks.
    case 'fleet_ghost': {
      const g = a.ghost !== undefined ? [String(a.ghost)] : [];
      const opt = (k, v) => (v !== undefined && v !== null ? [`--${k}`, String(v)] : []);
      switch (a.action) {
        case 'list': return run('fleet-ghost', ['list'], null);
        case 'new': return run('fleet-ghost', ['new', ...opt('name', a.name), ...opt('about', a.about), ...opt('role', a.role), ...opt('color', a.color),
                                               ...(a.principal === true ? ['--principal'] : []), ...opt('heartbeat', a.minutes),
                                               ...(Array.isArray(a.hand) ? a.hand.flatMap(h => ['--hand', String(h)]) : [])], null);
        case 'edit': return run('fleet-ghost', ['edit', ...g, ...opt('name', a.name), ...opt('color', a.color), ...opt('about', a.about), ...opt('role', a.role)], null);
        case 'principal': return run('fleet-ghost', g.length ? ['principal', ...g] : ['principal', '--none'], null);
        case 'heartbeat': return run('fleet-ghost', ['heartbeat', ...g, a.minutes ? String(a.minutes) : 'off'], null);
        case 'routine_add': return run('fleet-ghost', ['routine', 'add', ...g, ...(a.date ? opt('once', a.date) : opt('days', Array.isArray(a.days) ? a.days.join(',') : undefined)),
                                                       ...opt('at', a.at), ...opt('about', a.about), ...opt('prompt', a.prompt)], null);
        case 'routine_remove': return run('fleet-ghost', ['routine', 'remove', ...g, String(a.id ?? '')], null);
        case 'start': return run('fleet-ghost', ['start', ...g], null);
        case 'remove': return run('fleet-ghost', ['remove', ...g], null);
        case 'rule': return run('fleet-ghost', ['rule', String(a.id ?? ''), ...opt('method', a.method), ...opt('host', a.host), ...opt('path', a.path),
                                                ...opt('program', a.program), ...opt('tool', a.app_tool), ...opt('click', a.click), ...(g.length ? ['--ghost', ...g] : [])], null);
        case 'allows': return run('fleet-ghost', ['allows', ...g], null);
        case 'hand': return run('fleet-ghost', ['hand', ...g, String(a.id ?? '')], null);
        case 'ask_withdraw': return run('fleet-ghost', ['ask', '--withdraw'], null);
        case 'ask': return run('fleet-ghost', ['ask', ...opt('key', a.key), ...(Array.isArray(a.choices) ? a.choices.flatMap(c => ['--choice', String(c)]) : []), ...(g.length ? ['--ghost', ...g] : []), String(a.question ?? '')], null);
      }
      return { kind: 'fail', ...fail(`fleet_ghost: unknown action '${a.action}'`) };
    }
    case 'fleet_telegram_send': {
      // No project: the channel belongs to the machine, not to a fleet, and its own state
      // (which bot, which chat) is resolved by fleet-telegram itself, never passed in here.
      const args = ['send', String(a.text ?? '')];
      if (a.file) args.push('--file', String(a.file));
      return run('fleet-telegram', args, null);
    }
    case 'fleet_queue':
      return run('fleet-send', ['--list-queue', String(a.session)], t);
    case 'fleet_unqueue':
      return run('fleet-send', ['--unqueue', '--', String(a.session), String(a.prompt)], t);
    case 'fleet_ledger': {
      const verb = a.verb || 'list';
      if (!['list', 'explain', 'answer'].includes(verb)) return { kind: 'fail', ...fail(`fleet_ledger: verb must be list, explain or answer, not '${verb}'`) };
      // fleet-ledger reads its session as the first bare word, so a name that is a flag or one
      // of its verbs would be read as that instead: refused rather than reinterpreted.
      if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,63}$/.test(String(a.session)) || ['list', 'all', 'clear', 'close', 'drop', 'add', 'explain', 'answer', 'ask', 'drop-carried'].includes(String(a.session)))
        return { kind: 'fail', ...fail(`fleet_ledger: '${String(a.session).slice(0, 64)}' is not a session name`) };
      const args = [String(a.session), verb];
      if (verb !== 'list') {
        if (!/^\d{1,6}$/.test(String(a.id ?? ''))) return { kind: 'fail', ...fail(`fleet_ledger: ${verb} needs the item's id (a number)`) };
        args.push(String(a.id));
      }
      if (verb === 'answer') {
        if (!a.text && !a.option) return { kind: 'fail', ...fail('fleet_ledger: answer needs text or option') };
        if (a.option) args.push('--option', String(a.option));
        // The ledger's half only, as this tool has always said: its callers send the answer
        // themselves first (the phone sends the owner's words through fleet_send), and
        // fleet-ledger answer, which now tells the session too, would tell it twice.
        args.push('--no-send', '--', String(a.text || ''));
      }
      return run('fleet-ledger', args, t);
    }
    case 'fleet_resume': {
      const args = [String(a.session)];
      if (a.prompt) args.push(String(a.prompt));
      return run('fleet-resume', args, t);
    }
    case 'fleet_stop': {
      // The lead, first: `reclaim` on master would aim fleet-clean at the repo's own main
      // checkout, and this is the one verb on the phone that can delete work.
      const nl = notTheLead('fleet_stop', a.session, 'stop');
      if (nl) return nl;
      // --force is meaningless without --reclaim and fleet-stop says so itself; sending
      // it alone would look like a harder stop while doing nothing at all, so refuse
      // here where the caller can still see which argument was wrong.
      if (a.force && !a.reclaim) return { kind: 'fail', ...fail("fleet_stop: force needs reclaim — without it nothing touches git") };
      const args = [];
      if (a.reclaim) args.push('--reclaim');
      if (a.force) args.push('--force');
      if (a.children) args.push('--children');
      args.push(String(a.session));
      return run('fleet-stop', args, t);
    }
    case 'fleet_rename': {
      // Same rule, same reason it has to be here: bin/fleet-rename's own refusal reached
      // the phone as a success toast.
      const nl = notTheLead('fleet_rename', a.session, 'rename');
      if (nl) return nl;
      return run('fleet-rename', [String(a.session), String(a.new_name)], t);
    }
    case 'fleet_project_remove': return run('fleet-project', ['rm', String(a.name)]);
    case 'fleet_worktree_remove': {
      // fleet-clean owns worktree removal AND the rule about which gates --force may
      // skip, so both forms go through it. It resolves its repo from $PWD, and the
      // directory it is about to delete is a poor place to be standing — hence cwd.
      const args = ['--only', String(a.path), '--go'];
      if (a.force) args.push('--force');
      return run('fleet-clean', args, t, { cwd: t ? checkoutOf(t) : undefined });
    }
    default: return { kind: 'fail', ...fail(`unknown tool: ${name}`) };
  }
}

// ── JARVIS'S WALL ───────────────────────────────────────────────────────────
// Jarvis is served by an MCP server of its own, started for it with its profile on the command
// line (mcp/fleet-mcp.mjs --jarvis <profile>; bin/claude-here), so what it may do is a property of
// the process that runs its calls and not of a guess about who is calling. lib/jarvis-scope.mjs
// decides; this runs what is left. Every other tool is refused by name, there and here.
let lockedTo;                        // undefined: an ordinary server. '' : for Jarvis, with no readable profile
const looked = new Map();            // project -> which of its open requests and decisions were read, this process
export function lockJarvis(scope) { lockedTo = JS.profileName(scope); }
export const isLocked = () => lockedTo !== undefined;
// Only what it may call, and only the arguments it may give: a tool in the list that always
// answers "refused" is a turn spent finding that out.
export function toolList() {
  if (!isLocked()) return TOOLS;
  const own = TOOLS.filter(t => JS.TOOL_NAMES.includes(t.name)).map(t => ({ name: t.name, description: JS.DESCRIBE[t.name], inputSchema: { type: 'object',
    properties: Object.fromEntries(Object.entries(t.inputSchema.properties || {}).filter(([k]) => JS.ALLOWED[t.name].includes(k))),
    ...(['fleet_list', 'fleet_ledger'].includes(t.name) ? { required: ['project'] } : {}) } }));
  return [...own, JS.TELL_LEAD];
}
// ANY OTHER SERVER, ASKED BY JARVIS'S OWN FLEET, refuses everything. It is how a Jarvis opened
// some other way (an old session, a pane by hand) finds the wall instead of the full tool list.
// Its fleet by socket and not only its master: nothing else belongs there. Asked of the marker
// FILE, so one that names no profile is refused here too rather than let through as no Jarvis.
const NOT_LOCKED = 'refused: this is Jarvis\'s fleet, and Jarvis only runs with its own limited tools. Open it with: ghostfleet jarvis';
// The files first: every call of every session asks this, and self() is a tmux exec.
export function jarvisFleet() {
  const m = switchedOn() && readMarkerFile();
  return !!m && (self() || {}).sock === m.sock;
}
function jarvisCall(name, a) {
  const scope = lockedTo;
  // Read again on every call, so switching it off or moving it takes the tools away at once.
  const m = readMarker();
  if (!scope || !m || m.scope !== scope) return fail('refused: Jarvis is off, or the profile it serves could not be read. The owner turns it on with: fleet-jarvis enable --profile <profile>');
  const bad = JS.toolRefusal(name, a);
  if (bad) return fail(bad);
  const me = self();
  if (a.project !== undefined && a.project !== null && typeof a.project !== 'string') return fail(`${name}: 'project' must be a string`);
  const rows = projects();
  const here = (asked) => {
    const r = JS.localProject(rows, asked, scope);
    return r.row && r.row.sock === m.sock ? { refuse: 'refused: that is Jarvis itself, not a project.' } : r;
  };
  const away = (asked) => mergedProjects([], me).then(list => JS.remoteProject(list, asked, scope));
  // The plan is checked again for where it goes: whatever resolved the name, a call that would
  // run on another profile's fleet does not run.
  const go = (args, opts = {}, tool = name) => {
    const p = plan(tool, args);
    if (p.kind === 'fail') return { isError: true, text: p.text };
    if (p.kind !== 'run' || (p.t ? p.t.sock !== args.project || !JS.inScope(p.t.profile, scope) : args.project)) return fail('refused: that call does not stay on the profile Jarvis serves.');
    return execPlan({ ...p, args: [...(opts.args || []), ...p.args], opts: { ...p.opts, ...(opts.env ? { env: opts.env } : {}) } }, opts);
  };
  switch (name) {
    case 'fleet_digest': return go(a, { args: ['--profile', scope] });
    case 'fleet_projects': {
      const mine = projectRows().filter(r => JS.inScope(r.profile, scope) && r.sock !== m.sock);
      if (!hasPeers()) return projectTable(mine);
      return mergedProjects(mine, me).then(l => mergedTable({ rows: l.rows.filter(r => JS.inScope(r.profile, scope)), notes: l.notes }));
    }
    case 'fleet_inbox': return go({ all: a.all });
    case 'fleet_list': {
      if (!a.project) return fail("fleet_list: missing required argument 'project'");
      if (!addressOf(a.project)) { const r = here(a.project); return r.refuse ? fail(r.refuse) : go({ project: r.row.sock }, { env: { CLAUDE_FLEET_SLOT: '' } }); }   // or its lead, a `master` too, reads as "(you)"
      return away(a.project).then(r => {
        if (r.refuse) return fail(r.refuse);
        looked.set(a.project, { asks: true, decisions: true });   // all that crosses a pairing
        return runRemote(plan('fleet_list', { project: a.project }), me);
      });
    }
    case 'fleet_ledger': {
      if (!a.project) return fail("fleet_ledger: missing required argument 'project'");
      const r = here(a.project);
      if (r.refuse) return fail(r.refuse);
      const session = a.session || LEAD;
      if (session === LEAD) looked.set(r.row.sock, { ...looked.get(r.row.sock), asks: true });
      return go({ project: r.row.sock, session, verb: 'list' });
    }
    case 'fleet_know': return jarvisKnow(a, { scope, here, go });
    case 'fleet_tell_lead': return tellLead(a, { me, here, away, go });
  }
  return fail(JS.toolRefusal('', {}));
}
// A project named to the memory is checked by name like any other, and then the reader itself is
// held to the one profile (lib/know.mjs onlyProfile), which is what covers a search.
function jarvisKnow(a, { scope, here, go }) {
  const args = { ...a };
  for (const k of ['about', 'rules', 'history']) {
    if (args[k] === undefined || args[k] === null || args[k] === '') continue;
    const [, name, machine, prof] = /^([^@/]+)(?:@([^@/]+))?(?:\/([^@/]+))?$/.exec(String(args[k])) || [];
    if (!name || (prof !== undefined && !JS.inScope(prof, scope))) return fail(JS.localProject([], args[k], scope).refuse);
    // A paired machine's rows reach here as a copy, each with its profile; the reader checks them.
    if (machine) { args[k] = `${name}@${machine}/${scope}`; continue; }
    const r = here(name);
    if (r.refuse) return fail(r.refuse);
    args[k] = `${r.row.name}/${scope}`;
    if (k === 'about' && !a.fact) looked.set(r.row.sock, { ...looked.get(r.row.sock), decisions: true });
  }
  return go(args, { env: { CLAUDE_FLEET_KNOW_ONLY: scope } });
}
function tellLead(a, { me, here, away, go }) {
  for (const k of ['project', 'words', 'done']) if (typeof a[k] !== 'string' || !a[k].trim()) return fail(`fleet_tell_lead: missing required argument '${k}'`);
  if (!me) return fail('refused: Jarvis is not in its own fleet session, so an answer would have nowhere to come back to. Nothing was sent.');
  const send = (key, label, run) => {
    const seen = looked.get(key) || {};
    if (!seen.asks || !seen.decisions) return fail(addressOf(label) ? `refused: read ${label} first, with fleet_list. Nothing was sent.`
      : `refused: read ${label} first: fleet_ledger project:"${label}" for its open requests and fleet_know about:"${label}" for its decisions. If the owner's request clashes with one, ask them and send nothing. Nothing was sent.`);
    const t = JS.tellRefusal(a, { heard: readHeard(), log: readPassed(), project: key });
    if (t.refuse) return fail(t.refuse);
    const done = (out) => {
      if (out && out.isError) return out;
      recordPassed({ ts: Date.now(), heard: t.row.ts, project: key, name: label, words: a.words.trim(), done: a.done.trim() });
      // On file as passed and not an error, both on purpose: the words may well have arrived, and
      // an error invites a second send.
      if (out && out.notConfirmed) return `Not confirmed: the message for ${label}'s lead was handed over, but nothing showed that it was read, so it may not have arrived. Do not send it again. Tell the owner in one line that you could not confirm it and that they should look at ${label}'s lead, and end your turn.`;
      return `Sent to ${label}'s lead, from you and not from the owner. Its answer comes back to you by itself when its turn ends. Tell the owner in one line that you passed it on, and end your turn.`;
    };
    const out = run({ session: LEAD, prompt: JS.leadMessage(a, t.row), reply_to: true });
    return out && typeof out.then === 'function' ? out.then(done) : done(out);
  };
  const unconfirmed = () => ({ notConfirmed: true });
  if (addressOf(a.project)) return away(a.project).then(r => (r.refuse ? fail(r.refuse)
    : send(a.project, a.project, (args) => runRemote(plan('fleet_send', { project: a.project, ...args }), me, { unconfirmed }))));
  const r = here(a.project);
  if (r.refuse) return fail(r.refuse);
  return send(r.row.sock, r.row.name, (args) => go({ project: r.row.sock, ...args }, { failed: (e) => fail(`not sent: ${combined(e)}`), unconfirmed }, 'fleet_send'));
}

// JARVIS'S CONFIRM-LIST, at the one layer every MCP call goes through. Only when the caller
// is Jarvis's own master — resolved from the live $TMUX by self(), never from an argument —
// and only for the tools on the list (lib/jarvis.mjs mcpConfirmSpec). Everyone else, the
// phone's daemon included (it is not inside a fleet, so self() is null and its destructive
// taps already carry a passkey), is untouched. The spec is checked BEFORE self(), so a call
// that is not on the list costs nothing extra even from inside Jarvis.
//   A refusal is fail()'s, so the agent sees a failed call and not a quiet success — and its
// text is the whole instruction: which proposal, what to ask him, and to try again after.
//   A fleet_answer aimed at a PERMISSION DIALOG says so in the question, with the dialog's
// own text: "answer w1's prompt with 1" is not something an owner can say yes to
// meaningfully, "approve w1's Bash command: git push …" is. Same detector fleet-answer
// refuses with (lib/permission-dialog.mjs), read off the same pane.
//   Returns {fail} for a refusal, {granted:true} when his yes was just spent on this call.
function jarvisCheck(name, a, p, door = 'mcp') {
  let m = null;
  try { m = readMarker(); } catch {}
  if (!m) return {};
  let spec = mcpConfirmSpec(name, a, m);
  if (!spec) return {};
  if (!isJarvisSelf(self(), m)) return {};
  if (spec.refuse) return { fail: fail(spec.text) };
  const d = name === 'fleet_answer' ? dialogOn(p) : null;
  // A sign-in prompt is not the owner's yes to spend here: fleet-answer refuses every key to
  // it, so a proposal would ask him to approve a call that cannot run. Said now, with why.
  if (d && d.signin) return { fail: fail(`${SIGNIN_OWNER_ONLY}\n\nThe prompt, as ${a.session} shows it:\n${d.text}`) };
  if (d && approves(d, { text: String(a.text) }))
    spec = { ...spec, summary: `approve ${a.project ? a.project + '/' : ''}${a.session}'s permission dialog — ${d.tool || 'a tool call'}: ${firstCommand(d)}` };
  const g = gate(spec, Date.now(), door);
  if (!g.ok) return { fail: fail(d ? `${g.text}\n\nThe dialog, as ${a.session} shows it — read it to him:\n${d.text}` : g.text) };
  return { granted: !!g.by };
}

// THE SAME QUESTION, ASKED FROM THE MOD (mods/ghostfleet, through lib/mod-gate.mjs):
// its tool.call hook refuses a listed call before the MCP server is even reached, so the
// proposal it records must be this one, dialog and all. Asked at door 'mod', so a pass
// leaves the relay the MCP door above takes when the call arrives (lib/jarvis.mjs gate).
// A call plan() refuses or answers itself is not on the list. {} = go, {fail} = refused.
export function jarvisGateCall(name, a = {}) {
  if (jarvisFleet()) return { fail: fail(JS.toolRefusal(name, a) || NOT_LOCKED) };
  const p = plan(name, a);
  if (p.kind === 'fail' || p.kind === 'text') return {};
  return jarvisCheck(name, a, p, 'mod');
}

// "AGENTS CAN APPROVE TOOL CALLS", asked before a fleet_answer runs (the mod, through
// lib/mod-gate.mjs): fleet-answer's own decision, made by fleet-answer itself under the
// exact invocation this call would get (target socket, cleared $TMUX), with --check so
// nothing is sent. {code} is fleet-answer's exit status, {text} what it said. A call plan()
// refuses never reaches fleet-answer, so it is not this question.
export function answerCheck(a = {}) {
  const p = plan('fleet_answer', a);
  if (p.kind === 'fail' || p.kind === 'text') return { code: 0, text: '' };
  const { file, argv, env, cwd } = invocation({ ...p, args: ['--check', ...p.args] });
  try {
    execFileSync(file, argv, { encoding: 'utf8', env, cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
    return { code: 0, text: '' };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : -1, text: `${e.stdout || ''}${e.stderr || ''}`.trim() || String(e.message) };
  }
}

// The permission dialog on the pane a fleet_answer plan will type into, or null.
function dialogOn(p) {
  try {
    const sock = p.t ? p.t.sock : (self()?.sock || process.env.CLAUDE_FLEET_SOCK);
    const session = p.args[p.args.indexOf('--') + 1];
    if (!sock || !session) return null;
    return permissionDialog(execFileSync('tmux', ['-L', sock, 'capture-pane', '-p', '-t', session],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch { return null; }
}
function firstCommand(d) {
  const lines = d.text.split('\n').map(l => l.trim()).filter(Boolean);
  const cmd = lines.find(l => l.startsWith('$ ')) || lines[1] || lines[0] || '';
  return cmd.replace(/^\$\s*/, '').slice(0, 120);
}

// THE ONLY WAY --human-approved reaches fleet-answer from here, and neither is an argument
// a caller can pass: the owner's yes spent on this exact call (Jarvis), or opts.human from
// the phone's daemon, whose request a passkey-minted token authorised. The MCP server calls
// callTool(name, args) and has no opts to forward.
function withHuman(p) {
  return p.cmd === 'fleet-answer' ? { ...p, args: ['--human-approved', ...p.args] } : p;
}
// THE ONLY WAY --owner reaches fleet-send from here: opts.human, the phone's daemon, and
// nothing else. What the owner types on the phone is the owner speaking (bin/fleet-serve.mjs
// already records it as such for Jarvis), so the receiving session's ledger records it as the
// person's message, not as a lead's brief that needs proof (mods/ghostfleet/hooks/ledger.js
// deliverySource). NOT on the Jarvis grant that withHuman also honours: that is the owner's yes
// to a call whose WORDS are Jarvis's own. And not from any argument: the MCP server's callTool
// has no opts, so a worker's fleet_send cannot ask for it.
function asOwner(p) {
  return p.cmd === 'fleet-send' ? { ...p, args: ['--owner', ...p.args] } : p;
}
// AN ASK FROM A SESSION ON THE PAIRED MACHINE THAT WANTS ITS ANSWER BACK (fleet-serve runVerb,
// lib/reply-tickets.mjs). Its return address is `paired/<ticket>` in the target's own fleet dir,
// where the daemon has written what the answer needs to find its way back. Only the daemon
// passes it, and only for a send a paired session's signed request carried a ticket on: a
// session's own reply_to is planned from self() above, which this does not touch.
function withPeerReply(p, pr) {
  if (!pr || p.cmd !== 'fleet-send') return p;
  const i = p.args.indexOf('--');
  if (i < 0) return p;
  return { ...p, args: [...p.args.slice(0, i), '--reply-to', `paired/${pr.ticket}`, '--reply-dir', pr.dir, ...p.args.slice(i)] };
}

// The MCP server's entry point. Same signature and same return shape it always had: a
// string for a call that RAN, fail()'s {isError,text} for one we refused to run.
// A call that crosses to a paired machine returns a PROMISE of that same shape: it is a signed
// HTTP request, and fleet-mcp.mjs awaits whatever it is handed.
export function callTool(name, a = {}) {
  if (isLocked()) return jarvisCall(name, a || {});
  if (jarvisFleet()) return fail(JS.toolRefusal(name, a) || NOT_LOCKED);
  const p = plan(name, a);
  if (p.kind === 'fail') return { isError: true, text: p.text };
  if (p.kind === 'text') return p.text;
  if (p.kind === 'remote-projects') return mergedProjects(projectRows(), self()).then(mergedTable);
  const j = jarvisCheck(name, a, p);
  if (j.fail) return j.fail;
  // The other machine decides with its own checks (its switch, its sharing, its allowlist), and
  // never takes this side's Jarvis grant as the owner's yes: nothing there is marked as the owner.
  if (p.kind === 'remote') return runRemote(p, self());
  return notHere(name, execPlan(j.granted ? withHuman(p) : p));
}
// "no session 'x' on cf-…" from a send, a read or an interrupt aimed at THIS machine, with a pairing
// to look on: the session may well be the other machine's, and the answer says how to reach it.
const NO_SESSION = /^fleet-(send|pause): no session '|^fleet-read: no transcript for '.*\(no such session on /m;
function notHere(name, out) {
  if (!['fleet_send', 'fleet_read', 'fleet_interrupt'].includes(name) || typeof out !== 'string' || !NO_SESSION.test(out) || !hasPeers()) return out;
  return `${out.replace(/\s+$/, '')}\n${ELSEWHERE}.`;
}

// The HTTP server's entry point. Identical decisions, non-blocking execution, and a
// timeout — a phone on cellular has already given up long before a wedged child would.
export async function callToolAsync(name, a = {}, opts = {}) {
  if (isLocked()) return jarvisCall(name, a || {});
  if (jarvisFleet()) return fail(JS.toolRefusal(name, a) || NOT_LOCKED);
  const p = plan(name, a);
  if (p.kind === 'fail') return { isError: true, text: p.text };
  if (p.kind === 'text') return p.text;
  // fleet-serve's own list is this machine's: the phone gets the paired machines' rows from
  // /api/projects, merged there, and a daemon that called its peers from here would be a second
  // hop for a request that already crossed one.
  if (p.kind === 'remote-projects') return projectTable();
  // An address reaches the daemon only by a route that forgot proxyRemote; it is never run here.
  if (p.kind === 'remote') return { isError: true, text: `error: ${name}: '${a.project}' is another machine's project — fleet-serve forwards it through the pairing (proxyRemote), never from here` };
  const j = jarvisCheck(name, a, p);
  if (j.fail) return j.fail;
  const q = j.granted || opts.human === true ? withHuman(p) : p;
  return execPlanAsync(withPeerReply(opts.human === true ? asOwner(q) : q, opts.peerReply), opts);
}
