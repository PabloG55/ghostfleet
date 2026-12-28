#!/usr/bin/env node
// lib/mod-target.mjs — can this fleet session take a prompt from its mod?
//
//   node lib/mod-target.mjs <fleet dir> <socket> <session> [<tmux server pid>]
//     prints "<session_id>\t<state>\t<now ms>" and exits 0 when it can, 1 when it cannot.
//   node lib/mod-target.mjs --handoff <spool dir> <id> [<reply sock> <reply sess> <reply dir>]
//     writes the prompt on stdin as <spool dir>/<id>.json, atomically (the mod lists the
//     directory every half second and must never read half an entry).
//   node lib/mod-target.mjs --sender <fleet dir> <socket> <session> [<tmux server pid>]
//     the other direction: can this session's OWN mod send a message for it? Prints
//     "<session_id>" and exits 0 when it can, 1 when it cannot. The same record test, with
//     `.says` in place of `.ready` (mods/ghostfleet/hooks/handoff.js has the spool).
//   node lib/mod-target.mjs --say <spool dir> <id> <peer name>
//     writes the message on stdin as <spool dir>/<id>.say, atomically.
//   node lib/mod-target.mjs --hears <fleet dir> <socket> <session> [<tmux server pid>]
//     can this session's mod take a MESSAGE for it, one its sender's mod could not send? The
//     same record test, with `.tells` in place of `.ready`. Prints "<session_id>", exits 0/1.
//   node lib/mod-target.mjs --tell <spool dir> <id> <sender peer name>
//     writes the message on stdin as <spool dir>/<id>.tell, atomically.
//
// bin/fleet-send asks this before it pastes. "Can" is three things at once, and each one
// missing means the paste, exactly as before the mod existed:
//   - a status record for that socket and slot whose mod state is to be believed
//     (lib/mod-status.mjs: the writing process alive, its heartbeat fresh);
//   - a mod that DELIVERS, not just one that reports. A phase-one mod writes a perfectly
//     fresh record and never reads a handoff, so a send to it would wait out its revoke
//     window for nothing. mods/ghostfleet/hooks/deliver.js leaves `<id>.handoff/.ready`
//     naming its process, and only a .ready naming the SAME pid as the record counts —
//     a file left by an earlier process of a resumed conversation proves nothing;
//   - a record on the server being addressed. A socket NAME is not a server: a fixture
//     server under its own $TMUX_TMPDIR can carry the name of a live session elsewhere,
//     and when its fleet dir is the other one's (inherited, or the fallback below), that
//     session's record matches by name and slot alone — so the prompt went to a mod on a
//     server nobody addressed, as the owner's own words. The record's pane names its
//     server (`%N@<server pid>`, from $TMUX); given the pid of the one being addressed, a
//     record naming any other is not a target. A record naming none (no tmux) is judged
//     as before;
//   - node itself, which the caller handles: no node, no answer, the paste.
//
// Several records can name one slot (a resumed conversation, a stale file a crash left);
// the believable one with the freshest heartbeat wins.
import { isMain } from './is-main.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { modState } from './mod-status.mjs';

const serverOf = (pane) => { const m = /@(\d+)$/.exec(String(pane || '')); return m ? m[1] : ''; };

export function modTarget(dir, sock, slot, nowMs = Date.now(), alive, serverPid, advert = '.ready') {
  let best = null;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  for (const n of names) {
    if (!n.endsWith('.json') || n.startsWith('.')) continue;
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
    if (!rec || rec.sock !== sock || rec.slot !== slot || !rec.session_id) continue;
    if (serverPid !== undefined && serverOf(rec.pane) && serverOf(rec.pane) !== String(serverPid)) continue;
    const state = alive ? modState(rec, nowMs, alive) : modState(rec, nowMs);
    if (!state) continue;
    let ready = '';
    try { ready = fs.readFileSync(path.join(dir, `${rec.session_id}.handoff`, advert), 'utf8').trim(); } catch {}
    if (!ready || Number(ready) !== Number(rec.mod.pid)) continue;
    if (!best || Number(rec.mod.hb) > Number(best.rec.mod.hb)) best = { rec, state };
  }
  return best ? { sessionId: best.rec.session_id, state: best.state } : null;
}

// The entry the mod's DELIVERY section claims (mods/ghostfleet/hooks/handoff.js). Written
// beside and renamed in; the dot keeps the half-written file out of the mod's listing.
// `kind: "nudge"` (fleet-send --nudge, CLAUDE_FLEET_HANDOFF_KIND): the fleet's own wake-up,
// which the mod's ledger never records as a request. `kind: "owner"` (fleet-send --owner): the
// owner's own words from a sender that authenticated them, which it records as the person's.
// `kind: "explain"` (fleet-send --explain, from fleet-ledger explain): a request to explain one
// ledger item to the person, which makes no item and whose answer the ledger keeps.
// `kind: "readonly"` / `"changes"` (fleet-send --read-only / --changes, or a session spawned
// --read-only): a brief all the same, marked as asking for no change or for one.
// `sentAt` (CLAUDE_FLEET_HANDOFF_SENT, epoch ms): when the words were sent, which for a prompt that
// waited in fleet-send's queue is long before this file is written. The mod's ledger measures by it
// which questions they can answer.
export function writeHandoff(spool, id, text, reply, kind, sentAt) {
  if (!/^[0-9]+[0-9A-Za-z._-]*$/.test(id) || !text) return false;
  const entry = { id, text, ...(reply ? { reply } : {}), ...(['nudge', 'owner', 'explain', 'readonly', 'changes'].includes(kind) ? { kind } : {}), ...(Number(sentAt) > 0 ? { sentAt: Number(sentAt) } : {}) };
  const tmp = path.join(spool, `.${id}.tmp`);
  try {
    fs.mkdirSync(spool, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(entry));
    fs.renameSync(tmp, path.join(spool, `${id}.json`));
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}

// A message the session's own mod sends for it (fleet-send, "a message, not a dispatch"). The
// recipient is a peer name, `<project>/<slot>`, checked here in the charset the mod checks it in
// again (handoff.js sayOf), so a name that could not resolve is refused before anything waits.
export function writeSay(spool, id, to, text) {
  if (!/^[0-9]+[0-9A-Za-z._-]*$/.test(id) || !text || !/^[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+$/.test(String(to || ''))) return false;
  const tmp = path.join(spool, `.${id}.say.tmp`);
  try {
    fs.mkdirSync(spool, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ id, to, text }));
    fs.renameSync(tmp, path.join(spool, `${id}.say`));
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}

// A message for the TARGET's mod to hand to its own conversation, from a sender whose mod could
// not send it (fleet-send, "a message, not a dispatch"). `from` is the sender's peer name, in the
// charset the mod checks it in again (handoff.js tellOf).
export function writeTell(spool, id, from, text) {
  if (!/^[0-9]+[0-9A-Za-z._-]*$/.test(id) || !text || !/^[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+$/.test(String(from || ''))) return false;
  const tmp = path.join(spool, `.${id}.tell.tmp`);
  try {
    fs.mkdirSync(spool, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ id, from, text }));
    fs.renameSync(tmp, path.join(spool, `${id}.tell`));
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--handoff') {
    const [, spool, id, sock, sess, dir] = args;
    const reply = sock && sess && dir ? { sock, sess, dir } : null;
    const text = fs.readFileSync(0, 'utf8');
    process.exit(spool && id && writeHandoff(spool, id, text, reply, process.env.CLAUDE_FLEET_HANDOFF_KIND, process.env.CLAUDE_FLEET_HANDOFF_SENT) ? 0 : 1);
  }
  if (args[0] === '--say') {
    const [, spool, id, to] = args;
    process.exit(spool && id && writeSay(spool, id, to, fs.readFileSync(0, 'utf8')) ? 0 : 1);
  }
  if (args[0] === '--tell') {
    const [, spool, id, from] = args;
    process.exit(spool && id && writeTell(spool, id, from, fs.readFileSync(0, 'utf8')) ? 0 : 1);
  }
  if (args[0] === '--hears') {
    const [, tdir, tsock, tslot, tserver] = args;
    const t = tdir && tsock && tslot ? modTarget(tdir, tsock, tslot, Date.now(), undefined, tserver, '.tells') : null;
    if (!t) process.exit(1);
    process.stdout.write(`${t.sessionId}\n`);
    process.exit(0);
  }
  if (args[0] === '--sender') {
    const [, sdir, ssock, sslot, sserver] = args;
    const t = sdir && ssock && sslot ? modTarget(sdir, ssock, sslot, Date.now(), undefined, sserver, '.says') : null;
    if (!t) process.exit(1);
    process.stdout.write(`${t.sessionId}\n`);
    process.exit(0);
  }
  const [dir, sock, slot, server] = args;
  const t = dir && sock && slot ? modTarget(dir, sock, slot, Date.now(), undefined, server) : null;
  if (!t) process.exit(1);
  process.stdout.write(`${t.sessionId}\t${t.state}\t${Date.now()}\n`);
}
