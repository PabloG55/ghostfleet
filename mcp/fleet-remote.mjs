// fleet-remote — a session's fleet tools, aimed at the PAIRED machine: `project: "acme-api@vm"`.
//
// THE ASK. One owner, two machines (a laptop and an always-on VM), paired (lib/peers.mjs). The
// phone already drives both through one app. A lead session could drive only its own machine: the
// tools shelled out to bin/fleet-*, which reach a tmux server on THIS machine and nothing else.
// So the master on one machine could not work the other.
//
// THE SHAPE, AND WHY IT IS THIS ONE.
//   SAME ADDRESS. `<name>@<key>` is the address the screens already use (fleet-serve
//     mergeProjects); a bare name is this machine, exactly as before, so no call that worked
//     yesterday means anything new today.
//   SAME HOP, SAME CHECKS. Every call is the signed request the phone's proxy already makes
//     (peers.mjs peerRequest), to the peer's /api/verb or a read it already serves — so the peer
//     decides with the code it already runs: the signature, the replay table, the pairing's scope,
//     the project's sharing (`fleet-project … pair`), its own argument validation, its own audit.
//     Never SSH, never a new path: a second path would be a second set of checks to keep equal.
//   THE SESSION IS IN THE SIGNATURE. The on-behalf name, which the signature already covers,
//     carries `agent:<socket>/<session>` (peers.mjs agentId). The peer keys three things off it:
//     its `agents` switch (fleet-serve pair --agents), the owner mark a phone's send gets and an
//     agent's must not, and the audit row that says which session on which machine acted.
//   A FILE CROSSES AS A PHOTO DOES, then is SENT (fleet_send_file). Two signed calls on the hop
//     above, no third path: the bytes go to the peer's /api/attach as kind 'file' — the route the
//     phone's photos already take through the pairing, under the same body cap, so the size a
//     file may have is a photo's (lib/attach.mjs PAIR_FILE_MAX_BYTES says why) — and the path the
//     peer stored it at is handed to the session in an ordinary fleet_send, which brings every
//     check a send has (the switch, a finished worker, reply_to). Measured need: a session on one
//     machine had a finished spreadsheet for a session on the other, and scp between the two was
//     refused by the network's policy every time it was tried.
//   ONLY WHAT WAS ASKED FOR CROSSES: list, projects, read, send, a file, inbox, interrupt, spawn. Every
//     other tool given an address is refused here by name, before anything is signed, and the peer
//     refuses it again by name if something else asks — the allowlist is the peer's, this is the
//     early answer. An argument that would cross into something the pairing does not cover (a
//     folder to reuse) is refused, never dropped: an argument that silently vanishes is how a
//     caller's intent gets lost.
//   AN ANSWER COMES BACK BY TICKET. A send with reply_to records a one-use reply ticket HERE —
//     who asked: this session's socket, name and fleet dir — and carries only the ticket's id
//     (lib/reply-tickets.mjs). The peer's Stop hook sends the answer back over the same signed hop
//     with that id, and this machine delivers it as a local answer is delivered, to this session
//     and only once. The peer never learns where this session's inbox is.
//
// WHERE THE SECRET IS READ. Here, in the tool process, from the pairing file the daemon writes
// (serve-peers.json, 0600, beside serve.json) — the way fleet-know already reads it (lib/know.mjs
// pairedPeers). The alternative, asking this machine's own fleet-serve to sign, would make every
// cross-machine call depend on a daemon running on the CALLING side too, for no gain against the
// one adversary that matters here: a process running as the owner can read that file either way.
// The secret goes into an HMAC and nowhere else — not an argument, not the environment, not a log
// line, not an error (a parse error's message can quote the file, so it is not passed on).
//
// THIS MACHINE AUDITS TOO, into the same chained log its daemon writes (lib/audit.mjs), so a call
// is on record at both ends: here that this session sent it, there that it ran.
//
// Node builtins only.
import fs from 'node:fs';
import path from 'node:path';
import * as P from '../lib/peers.mjs';
import { PAIR_FILE_MAX_BYTES, overCap } from '../lib/attach.mjs';
import * as RT from '../lib/reply-tickets.mjs';
import { appendAudit, auditFile } from '../lib/audit.mjs';

// The tools that cross, and what each may carry. Keys not listed are refused by name; `project` is
// the address itself and is rewritten to the peer's bare name.
const CROSS = {
  fleet_list:      { carry: [] },
  fleet_read:      { carry: ['session', 'n'],
                     no: { json: 'json paging is the phone daemon\'s own read; across machines ask for the last n messages',
                           limit: 'json paging does not cross; use n', before: 'json paging does not cross; use n',
                           unless: 'json paging does not cross; use n' } },
  // reply_to crosses as a TICKET (runRemote): the peer is handed an id, never this session's address.
  fleet_send:      { carry: ['session', 'prompt', 'why', 'anyway', 'after_turn', 'reply_to'], write: true },
  // `path` is a file on THIS machine: read here, never sent as a path (sendFile).
  fleet_send_file: { carry: ['session', 'path', 'prompt', 'why', 'anyway', 'after_turn', 'reply_to', 'open'], write: true },
  fleet_inbox:     { carry: ['all'] },
  fleet_interrupt: { carry: ['session'], write: true },
  fleet_spawn:     { carry: ['name', 'branch', 'from', 'prompt', 'why', 'model', 'effort', 'kind', 'role', 'at', 'force_new', 'ignore_disk'], write: true, slow: true,
                     no: { reuse: 'a worker started from another machine gets a new worktree of its project\'s own checkout there; naming a folder on that machine stays with that machine' } },
};
export const CROSSING = Object.keys(CROSS);
const WORDS = 'list, projects, read, send, send_file, inbox, interrupt and spawn';

const fail = (msg) => ({ isError: true, text: `error: ${msg}` });
const now = () => Math.floor(Date.now() / 1000);

// This machine's pairings. A file that does not parse is reported WITHOUT its parser's message:
// that message can quote the bytes around the fault, and the bytes are the secrets.
function pairings(env = process.env) {
  const file = P.peersFile(P.serveConfig(env));
  try { return { v: P.loadPeers(file) }; }
  catch { return { error: `this machine's pairing file (${file}) could not be read as JSON — fleet-serve pairs says what this machine is paired with` }; }
}
export function hasPeers(env = process.env) { const p = pairings(env); return !p.error && p.v.peers.length > 0; }

// A `project` that names another machine, or null for a bare name (this machine, unchanged).
export const addressOf = (project) => (typeof project === 'string' ? P.splitAddr(project) : null);

// THE DECISION, made before anything is signed: is this tool one that crosses, and does every
// argument it was given cross with it? {kind:'fail'} or {kind:'remote', …}.
export function remotePlan(name, a, addr) {
  const spec = CROSS[name];
  if (!spec)
    return { kind: 'fail', ...fail(`${name} does not cross to another machine — what a session's tools do on a paired machine: ${WORDS}. Adding a project, choosing a folder and anything that needs a passkey stay on that machine`) };
  const args = { project: addr.project };
  for (const [k, v] of Object.entries(a)) {
    if (k === 'project' || v === undefined || v === null) continue;
    if (spec.no && spec.no[k]) return { kind: 'fail', ...fail(`${name}: '${k}' does not cross to ${addr.key} — ${spec.no[k]}`) };
    if (!spec.carry.includes(k)) return { kind: 'fail', ...fail(`${name}: '${k}' does not cross to ${addr.key} (what crosses with ${name}: ${spec.carry.join(', ') || 'nothing but the address'})`) };
    args[k] = v;
  }
  // The peer's own validation is strict about types (fleet-serve buildArgs): `n` is an integer, a
  // flag is a boolean. Said here in the caller's terms rather than as the peer's 400.
  if (args.n !== undefined) { const n = Number(args.n); if (!Number.isInteger(n) || n < 1 || n > 500) return { kind: 'fail', ...fail(`${name}: 'n' must be an integer 1-500`) }; args.n = n; }
  for (const k of ['anyway', 'after_turn', 'all', 'force_new', 'ignore_disk', 'reply_to', 'open']) {
    if (args[k] === undefined) continue;
    if (typeof args[k] !== 'boolean') return { kind: 'fail', ...fail(`${name}: '${k}' must be true or false`) };
    if (args[k] === false) delete args[k];
  }
  return { kind: 'remote', tool: name, addr, address: `${addr.project}@${addr.key}`, args, write: !!spec.write, slow: !!spec.slow };
}

function audit(row, env) {
  try { appendAudit(auditFile(env), { ts: now(), ip: 'local', via: 'tool', ...row }); } catch {}
}
const clip = (o) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, typeof x === 'string' ? x.slice(0, 500) : x]));
const said = (r) => String((r.json && (r.json.text || r.json.error)) || r.error || r.text || `HTTP ${r.status}`).replace(/\s+$/, '');

// What a refused or failed signed call means, in the caller's terms. The peer's own words are kept
// whole: they name the switch, the project or the argument.
function refusal(peer, tool, r, write) {
  if (!r.status) {
    if (/no answer in/.test(r.error || ''))
      return `${peer.label} did not answer in time (${r.error})${write ? ' — it may still have run there; look with fleet_read or fleet_list on the same address before sending it again' : ''}`;
    return `${peer.label} did not answer (${r.error || 'no connection'}) — nothing ran there`;
  }
  // A peer older than answers that come back: its strict argument check names the ticket.
  if (r.status === 400 && /unknown argument 'reply_ticket'/.test(said(r)))
    return `${peer.label}'s fleet-serve is older than answers that come back across machines, and refuses reply_to — update ghostfleet there (fleet-update), or send without reply_to and read the answer with fleet_read on the same address. Nothing was sent`;
  if (r.status === 401 && r.json && r.json.needs === 'pairing') {
    if (/not a client id/.test(r.json.text || ''))
      return `${peer.label}'s fleet-serve is older than calls from a session's tools, and refuses them — update ghostfleet there (fleet-update), then try again`;
    return `${peer.label} no longer accepts this machine's pairing (${r.json.text}). Unpair it here: fleet-serve unpair ${peer.key}`;
  }
  // THIS MACHINE'S SWITCH IS OFF THERE. Said from where the reader sits: the command is typed on
  // the other machine, and here is the one place it does nothing. An older peer sends the words
  // alone, and they are passed on whole.
  if (r.status === 403 && r.json && r.json.needs === 'agents' && r.json.cmd)
    return `${peer.label} has sessions from this machine switched off: they may read there, not act. Nothing ran. `
      + `To allow it, type this ON ${r.json.machine || peer.label} (the other machine, not here): ${r.json.cmd}`;
  return `${peer.label} refused ${tool}: ${said(r)}`;
}

// ONE TOOL CALL ON THE PEER. `me` is the calling session (fleet-dispatch self()), resolved by the
// caller from the live $TMUX, never from an argument.
//   `unconfirmed` is called for the answer when the peer says a send ran there and no turn was seen
// to start (`not_confirmed`, bin/fleet-serve.mjs runVerb). A peer from before that field does not
// send it, and its answer is read as it always was.
export async function runRemote(p, me, { env = process.env, unconfirmed = null } = {}) {
  const who = P.agentId(me);
  const pv = pairings(env);
  if (pv.error) return fail(pv.error);
  const peer = pv.v.peers.find(x => x.key === p.addr.key);
  if (!peer) return fail(`'${p.addr.key}' is not a machine paired with this one (fleet-serve pairs lists them; a bare project name is this machine)`);
  if (p.tool === 'fleet_send_file') return sendFile(p, me, env, peer, P.selfLabel(pv.v));
  const timeout = p.slow ? 14 * 60e3 : p.write ? 5 * 60e3 : 30e3;
  // THE REPLY TICKET, made before the ask is signed and taken back if the ask does not land.
  // Only its id crosses, as `reply_ticket`: an argument a peer older than this refuses by name
  // (buildArgs' unknown-argument check), so an old peer says no instead of dropping the return
  // address and leaving this session waiting for an answer that cannot come.
  const config = P.serveConfig(env);
  let args = p.args, ticket = null;
  if (p.tool === 'fleet_send' && args.reply_to === true) {
    try { ticket = RT.issueTicket(config, me, { peer, address: p.address, session: args.session }); }
    catch (e) { return fail(`fleet_send: ${e.message}. Send without reply_to and read the answer with fleet_read on the same address`); }
    const { reply_to, ...rest } = args;
    args = { ...rest, reply_ticket: ticket };
  }
  let r;
  try { r = await P.peerRequest(peer, { method: 'POST', pathq: '/api/verb', body: { tool: p.tool, args }, onBehalf: who, timeout }); }
  catch (e) { r = { status: 0, error: e.message }; }
  const ok = r.status === 200 && r.json && r.json.ok !== false;
  // A timeout may still have run there, so its ticket is kept: if the answer comes, it is owed.
  if (ticket && !ok && !/no answer in/.test(r.error || '')) RT.dropTicket(config, ticket);
  audit({ client: who, verb: p.tool, project: p.address, subject: args.session || args.name || p.address, host: peer.label,
          args: clip({ ...args, project: p.address }), result: !r.status ? 'unreachable' : ok ? 'ran' : 'refused', output: (ok ? said(r) : refusal(peer, p.tool, r, p.write)).slice(0, 500) }, env);
  if (!ok) return fail(refusal(peer, p.tool, r, p.write));
  if (unconfirmed && r.json.not_confirmed === true) return unconfirmed();
  // LABELLED: the answer says which machine it came from, so a lead reading two `w1`s — one per
  // machine — can tell whose it is.
  const back = ticket ? `\nits answer comes back to this session when that turn ends, once: an ANSWERED row in your fleet_inbox and a line here, as a local reply does. The whole reply stays on ${peer.label}: fleet_read on ${p.address}` : '';
  return `on ${peer.label} (${p.address}):\n${said(r)}${back}`;
}

// A FILE FOR A SESSION ON THE PAIRED MACHINE. Checked here before a byte is read — a path that is
// not a file, an empty one, one over the cap — so a refusal costs nothing and says what to do;
// then the bytes cross to the peer's /api/attach, and the path it answers with is SENT, through
// runRemote's own fleet_send so the send is planned, ticketed and audited exactly as one typed by
// hand. When the file lands and the send is refused, the answer says where the file is: it is
// there, and a second fleet_send naming that path is all it takes.
const mb = (n) => `${Math.round(n / 1048576 * 10) / 10} MB`;
// The name the sender gave is DATA for the prompt, never a path on either side: the peer stores the
// bytes under a name it generates (lib/attach.mjs storeFile), keeping at most a safe extension.
const shownName = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 120);
// OPENED THERE, OR WHY NOT (`open`, lib/open-there.mjs on the other machine). A fact of its own, never
// folded into "sent": the file is there whatever this says. A machine from before the option stores
// the file and answers without a word about opening, and that silence is said as what it is.
function openSaid(o, label) {
  if (!o || typeof o.opened !== 'boolean')
    return { opened: false, why: `${label}'s ghostfleet is too old to open a file sent to it — update it there (fleet-update)` };
  return o.opened ? { opened: true } : { opened: false, why: String(o.why || 'it gave no reason').replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 400) };
}
export async function sendFile(p, me, env, peer, selfLabel) {
  const who = P.agentId(me);
  const src = String(p.args.path || '');
  if (!path.isAbsolute(src)) return fail(`fleet_send_file: 'path' must be an absolute path on this machine — got '${src.slice(0, 200)}'`);
  let st;
  try { st = fs.statSync(src); } catch { return fail(`fleet_send_file: there is no file at ${src} on this machine. Nothing was sent`); }
  if (!st.isFile()) return fail(`fleet_send_file: ${src} is not a file. A folder crosses as one archive you make first (tar or zip it). Nothing was sent`);
  if (!st.size) return fail(`fleet_send_file: ${src} is empty. Nothing was sent`);
  if (st.size > PAIR_FILE_MAX_BYTES)
    return fail(`fleet_send_file: ${path.basename(src)} ${overCap(st.size, PAIR_FILE_MAX_BYTES)}: a file crosses to another machine up to ${mb(PAIR_FILE_MAX_BYTES)}. `
      + `It travels inside one signed request that the other machine reads whole before it can check it, on the route the phone's photos take, so it is held to a photo's size. `
      + `Nothing was sent. Compress it or split it, or move it through git (a branch the other machine pulls)`);
  let buf;
  try { buf = fs.readFileSync(src); } catch (e) { return fail(`fleet_send_file: could not read ${src}: ${e.code || e.message}. Nothing was sent`); }
  const name = path.basename(src);
  // The photo's budget, as the phone's proxy gives a forwarded photo: half a minute plus 256 KB/s
  // of what goes over the wire.
  // Opening it there is waited for, and has its own limit there.
  const asked = p.args.open === true;
  const timeout = (asked ? 45e3 : 30e3) + Math.ceil(buf.length * 4 / 3 / (256 * 1024)) * 1000;
  let r;
  try {
    r = await P.peerRequest(peer, { method: 'POST', pathq: '/api/attach', onBehalf: who, timeout,
      body: { project: p.addr.project, session: String(p.args.session), kind: 'file', name, data: buf.toString('base64'), ...(asked ? { open: true } : {}) } });
  } catch (e) { r = { status: 0, error: e.message }; }
  const stored = r.status === 201 && r.json && r.json.ok === true && typeof r.json.path === 'string' ? r.json.path : '';
  // A peer from before files crossed answers a session's attach with "does not cross": said as
  // what it is, and what fixes it.
  const why = stored ? '' : r.status === 403 && /does not cross for a session's tools/.test(said(r))
    ? `${peer.label}'s fleet-serve is older than files across machines — update ghostfleet there (fleet-update), then send it again. Nothing was sent`
    : refusal(peer, 'fleet_send_file', r, true);
  const open = stored && asked ? openSaid(r.json.open, peer.label) : null;
  audit({ client: who, verb: 'fleet_send_file', project: p.address, subject: String(p.args.session), host: peer.label,
          args: clip({ name, bytes: buf.length, project: p.address, ...(asked ? { open: true } : {}) }), result: !r.status ? 'unreachable' : stored ? 'ran' : 'refused',
          output: (stored ? `stored at ${stored}${!open ? '' : open.opened ? ', opened' : `, not opened: ${open.why}`}` : why).slice(0, 500) }, env);
  if (!stored) return fail(why);
  // What the session is told. Its own prompt first, when there is one, so the file reads as what
  // that prompt is about; then the path, on a line of its own, never first (a message that begins
  // with `/` is a slash command to the session that reads it).
  const ask = String(p.args.prompt || '').trim();
  // ...and that it is already on that machine's screen, or a prompt that says "open it" opens it twice.
  const line = `file from ${selfLabel} (${me ? `${me.sock}/${me.sess}` : 'a session'}): ${stored} — '${shownName(name)}', ${buf.length} bytes. It is a copy; the original stays on ${selfLabel}.${open?.opened ? ' It has already been opened on this machine\'s screen, as asked: do not open it again.' : ''}`;
  const sendArgs = { session: p.args.session, prompt: ask ? `${ask}\n\n${line}` : line };
  for (const k of ['why', 'anyway', 'after_turn', 'reply_to']) if (p.args[k] !== undefined) sendArgs[k] = p.args[k];
  const sp = remotePlan('fleet_send', { project: p.address, ...sendArgs }, p.addr);
  // "Opened" is the word of that machine's opener and is said as that: nobody here saw a window.
  const openLine = !open ? '' : open.opened
    ? `\nopened on ${peer.label}: yes. Its system's opener took the file and was told to stay in the background; nobody checked the screen`
    : `\nopened on ${peer.label}: NO. ${open.why}`;
  if (sp.kind === 'fail') return fail(`the file is on ${peer.label} at ${stored}, but telling ${p.args.session} was refused here: ${sp.text.replace(/^error: /, '')}${openLine}`);
  const sent = await runRemote(sp, me, { env });
  if (sent && sent.isError)
    return fail(`the file is on ${peer.label} at ${stored}, but telling ${p.args.session} failed: ${sent.text.replace(/^error: /, '')}. `
      + `Send that path with fleet_send on ${p.address} once it can be told${openLine}`);
  return `${sent}\nthe file: ${stored} on ${peer.label} (${buf.length} bytes, from ${src})${openLine}`;
}

// fleet_projects, MERGED: this machine's rows, then each paired machine's under its address, every
// row carrying its machine. The peer's list is the one it shows the phone (GET /api/projects,
// already scoped by its project sharing), so a hidden project is absent here as it is there.
export async function mergedProjects(local, me, env = process.env) {
  const pv = pairings(env);
  const self = pv.error ? 'this machine' : P.selfLabel(pv.v);
  const rows = local.map(r => ({ ...r, machine: self }));
  const notes = [];
  if (pv.error) notes.push(`(${pv.error})`);
  const who = P.agentId(me);
  const got = pv.error ? [] : await Promise.all(pv.v.peers.map(async (peer) => {
    let r;
    try { r = await P.peerRequest(peer, { method: 'GET', pathq: '/api/projects?rollup=0', onBehalf: who, timeout: 8000 }); }
    catch (e) { r = { status: 0, error: e.message }; }
    return { peer, r };
  }));
  for (const { peer, r } of got) {
    const list = r.status === 200 && r.json && Array.isArray(r.json.projects) ? r.json.projects : null;
    audit({ client: who, verb: 'fleet_projects', project: null, subject: peer.key, host: peer.label,
            result: !r.status ? 'unreachable' : list ? 'ran' : 'refused', output: list ? `${list.length} projects` : refusal(peer, 'fleet_projects', r, false).slice(0, 500) }, env);
    if (!list) { notes.push(`(${refusal(peer, 'fleet_projects', r, false)})`); continue; }
    for (const x of list) {
      if (!x || typeof x.name !== 'string') continue;
      rows.push({ name: P.joinAddr(x.name, peer.key), profile: String(x.profile || ''), sock: String(x.sock || ''),
                  live: String(Number(x.live) || 0), path: String(x.path || ''), machine: peer.label });
    }
  }
  return { rows, notes };
}
