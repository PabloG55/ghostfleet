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
//   ONLY WHAT WAS ASKED FOR CROSSES: list, projects, read, send, inbox, interrupt, spawn. Every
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
import * as P from '../lib/peers.mjs';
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
  fleet_inbox:     { carry: ['all'] },
  fleet_interrupt: { carry: ['session'], write: true },
  fleet_spawn:     { carry: ['name', 'branch', 'from', 'prompt', 'why', 'model', 'kind', 'role', 'at', 'force_new'], write: true, slow: true,
                     no: { reuse: 'a worker started from another machine gets a new worktree of its project\'s own checkout there; naming a folder on that machine stays with that machine' } },
};
export const CROSSING = Object.keys(CROSS);
const WORDS = 'list, projects, read, send, inbox, interrupt and spawn';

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
  for (const k of ['anyway', 'after_turn', 'all', 'force_new', 'reply_to']) {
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
  return `${peer.label} refused ${tool}: ${said(r)}`;
}

// ONE TOOL CALL ON THE PEER. `me` is the calling session (fleet-dispatch self()), resolved by the
// caller from the live $TMUX, never from an argument.
export async function runRemote(p, me, env = process.env) {
  const who = P.agentId(me);
  const pv = pairings(env);
  if (pv.error) return fail(pv.error);
  const peer = pv.v.peers.find(x => x.key === p.addr.key);
  if (!peer) return fail(`'${p.addr.key}' is not a machine paired with this one (fleet-serve pairs lists them; a bare project name is this machine)`);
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
  // LABELLED: the answer says which machine it came from, so a lead reading two `w1`s — one per
  // machine — can tell whose it is.
  const back = ticket ? `\nits answer comes back to this session when that turn ends, once: an ANSWERED row in your fleet_inbox and a line here, as a local reply does. The whole reply stays on ${peer.label}: fleet_read on ${p.address}` : '';
  return `on ${peer.label} (${p.address}):\n${said(r)}${back}`;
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
