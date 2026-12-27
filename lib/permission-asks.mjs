// lib/permission-asks.mjs — every permission dialog the fleet is showing, for the owner's phone.
//
// A worker that stops on "Do you want to proceed?" waits for a HUMAN: bin/fleet-answer refuses an
// approving key from any agent, its lead included, by design. The phone could already answer one,
// but only from inside that session's chat, so a worker that stalled there waited until the owner
// happened to open it — about 45 messages over four months of the owner's transcripts were exactly
// that wait. This module is the fleet-wide list, and the one-push-per-dialog rule beside it.
//
// It decides nothing about WHETHER a pane shows a permission dialog: that is
// lib/permission-dialog.mjs's promptSummary(), the one detector fleet-answer re-checks with. A
// second reader here would disagree with it the first time an agent redraws its dialog, and the
// disagreement would be a card whose Approve fleet-answer then refuses, or worse, the reverse.
//
// WHICH PANES ARE READ. Only a session whose status record says `need-you`: Claude's Notification
// hook files one with the dialog already drawn (hooks/fleet-event.sh reads the ask off the same
// pane), and a capture per session per scan would put back the process storm #192 took out. A
// need-you pane is read again when its record changes, or after REREAD seconds, so a dialog that
// was replaced without a new Notification is still seen, at most that late.
//
// WHAT IS NOT AN ASK HERE. An MCP server's sign-in prompt is answered only at the desk (fleet-answer
// exit 13 refuses every key to it), so a card with buttons for it would be a card that cannot work.
// A question picker, a usage-limit notice and a trust prompt are not tool calls: they are the lead's
// to answer and already reach it as a need-you.
import fs from 'node:fs';
import path from 'node:path';
import { promptSummary, askLine } from './permission-dialog.mjs';

export const REREAD = 20;

// The tool, as ONE WORD from an enum, for the push payload: the payload carries no prose (web/src/sw.js
// composes every word a lock screen shows), and a tool's label is Claude's sentence, which can name an
// MCP server or a file. The card, read over the authenticated API, shows the label and the command whole.
export function toolKind(tool) {
  const t = String(tool || '').toLowerCase();
  if (/\bmcp\b|\(mcp\)/.test(t)) return 'mcp';
  if (/bash|command|shell|exec/.test(t)) return 'command';
  if (/edit|write|create|file|notebook|patch/.test(t)) return 'edit';
  if (/fetch|web|url|search/.test(t)) return 'fetch';
  return 'tool';
}

// A promptSummary() that is a tool call a human can answer from here, or null.
export function askOf(summary) {
  const s = summary;
  if (!s || s.kind !== 'permission' || s.signin || !s.fingerprint) return null;
  if (!Array.isArray(s.options) || !s.options.length) return null;
  return s;
}

// The asks on the panes of `rows` (lib/fleet-scan.mjs scanStatus: {sock, slot, status, ts}), for the
// sockets in `projectOf` (sock -> project name; a socket it does not name is not shown to this caller).
// `capture(sock, slot)` resolves to the pane's text or null. `cache` (a Map) carries each pane's last
// reading between calls, so a scan every three seconds captures a need-you pane once per record change.
//   `reread` may be a function of the row: how long its last reading is good for. `keep` is for a caller
// that must not take a pane it could not read for a dialog that closed: the last reading stands until the
// record changes.
const shape = (project, r, c) => ({ project, sock: r.sock, session: r.slot, since: c.since, prompt: c.ask, line: c.line });
export async function collectAsks(rows, { projectOf, capture, cache = new Map(), now = Math.floor(Date.now() / 1000), reread = REREAD, keep = false }) {
  const out = [], live = new Set();
  for (const r of rows || []) {
    if (!r || r.status !== 'need-you') continue;
    const project = projectOf.get(r.sock);
    if (!project) continue;
    const key = `${r.sock}/${r.slot}`;
    live.add(key);
    let c = cache.get(key);
    if (!c || c.ts !== r.ts || now - c.at >= (typeof reread === 'function' ? reread(r) : reread)) {
      let pane = null;
      try { pane = await capture(r.sock, r.slot); } catch { pane = null; }
      if (pane == null && keep && c && c.ts === r.ts) { c.at = now; if (c.ask) out.push(shape(project, r, c)); continue; }
      let ask = null, line = '';
      try { ask = pane == null ? null : askOf(promptSummary(pane)); } catch { ask = null; }
      // The same dialog as the hook words it to a lead (its --ask): what leadWake() matches on.
      if (ask) try { line = askLine(pane, { home: process.env.HOME || '' }).ask; } catch { line = ''; }
      // `since` is when THIS dialog was first seen, kept across rereads of the same fingerprint.
      const since = c && c.ask && ask && c.ask.fingerprint === ask.fingerprint ? c.since : now;
      c = { ts: r.ts, at: now, ask, line, since };
      cache.set(key, c);
    }
    if (c.ask) out.push(shape(project, r, c));
  }
  for (const k of [...cache.keys()]) if (!live.has(k)) cache.delete(k);
  // Oldest first: the one that has waited longest is the one to answer first.
  out.sort((a, b) => a.since - b.since || a.project.localeCompare(b.project) || a.session.localeCompare(b.session));
  return out;
}

// ONE PUSH PER DIALOG, not one per poll. `seen` (a Map: "sock/session" -> fingerprint, plus a
// `primed` flag on the map itself) is what the last call saw. The first call is a BASELINE, as every
// other push source in fleet-serve is: a daemon starting beside dialogs that are already open does not
// ring for them — they are on the card. After it, a session showing a fingerprint it did not show last
// time is one event; the same dialog on the next scan is none; a dialog answered and then a NEW one on
// the same session is news again, because its fingerprint is new.
export function askEvents(asks, seen) {
  const cur = new Map(asks.map(a => [`${a.sock}/${a.session}`, a]));
  const events = [];
  if (seen.primed) {
    for (const [k, a] of cur) {
      if (seen.get(k) === a.prompt.fingerprint) continue;
      events.push({ kind: 'permission', permission: true, project: a.project, session: a.session, sock: a.sock,
                    tool: toolKind(a.prompt.tool) });
    }
  }
  seen.clear();
  for (const [k, a] of cur) seen.set(k, a.prompt.fingerprint);
  seen.primed = true;
  return events;
}

// ── A WORKER'S DIALOG IS ITS LEAD'S FIRST ─────────────────────────────────────
// A device that said no to workers is not sent a worker's dialog when the worker's lead was woken
// for it: the lead tells the owner if it is theirs to answer. In every other case it is still sent,
// because a dialog nobody was told of is a worker stopped for hours.
//   THE HOOK DECIDES, AND WRITES DOWN WHAT CAME OF IT (hooks/fleet-event.sh, WHO WAS TOLD). The rule
// is not repeated here: part of it is an environment variable of the worker's own process, which no
// daemon can read, and a wake that was due may still have failed, or be waiting behind a half-typed
// message. So this asks one thing, whether the wake for THIS dialog landed.
//   Answers 'landed', 'none' (nobody was woken) or '' (nothing said about this dialog yet). A record
// about another ask, a directory that cannot be read and a word it does not know are all ''.
export function leadWake(dirs, ask) {
  const said = [];
  for (const dir of dirs || []) {
    let text;
    try { text = fs.readFileSync(path.join(dir, `${ask.sock}.${ask.session}.needyou.wake`), 'utf8'); } catch { continue; }
    const [word, line] = text.split('\n')[0].split('\x1f');
    if (!ask.line || line !== ask.line) continue;
    said.push(word);
  }
  if (said.includes('none')) return 'none';
  return said.length && said.every(w => w === 'landed') ? 'landed' : '';
}

// The dialogs a device with workers off is sent after all: `untold` copies of askEvents' own events,
// for that device alone (fleet-serve deviceSends). `events` are this scan's new dialogs, `asks` every
// dialog on screen, `wait` a Map the caller keeps between scans. A dialog waits up to `grace` seconds
// for its lead's wake to land: the mod files the need-you before the hook has run, and a send takes a
// few seconds to be confirmed. Longer than that and it is sent, whatever the reason. One that is
// answered meanwhile is dropped, and one replaced by a new dialog waits again as the new one.
export const LEAD_GRACE = 30;
export function untoldEvents(events, asks, wait, { worker, wake, now, grace = LEAD_GRACE }) {
  for (const ev of events) if (worker(ev.sock, ev.session)) wait.set(`${ev.sock}/${ev.session}`, { ev, at: now });
  const cur = new Map(asks.map(a => [`${a.sock}/${a.session}`, a]));
  const out = [];
  for (const [k, w] of wait) {
    const a = cur.get(k);
    if (!a) { wait.delete(k); continue; }
    const said = wake(a);
    if (said === '' && now - w.at < grace) continue;
    wait.delete(k);
    if (said !== 'landed') out.push({ ...w.ev, untold: true });
  }
  return out;
}
