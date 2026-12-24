#!/usr/bin/env node
// lib/named-files.mjs — a file the person names that is on the other machine, brought over.
//
//   node lib/named-files.mjs terminal|phone fleet=<fleet dir> sock=<socket> slot=<session> \
//                            session=<conversation id> at=<epoch ms>
//     the message on stdin; prints what the session is told about it, or nothing. Always exits 0.
//
// THE FAILURE THIS IS FOR. "Look at ~/Downloads/quote.pdf", typed to a session on one machine about
// a file on the other, paired one. The session looks, says there is no such file, and the person
// copies it over by hand. So the words are read here before the turn starts: a path that is not on
// this machine is asked for on the paired one, over the signed hop its sessions already use, and the
// turn is told where the copy is. lib/hand-over.mjs is the machine that has the file, and decides.
//
// ONLY WHAT THE PERSON TYPED, AND THAT IS PROVED, NOT ASSUMED. A worker's message, a lead's brief and
// a schedule land in the same box, and "no mark says it was sent" is what a lost mark looks like too.
// Two hooks call this, each with a proof of its own, and either one failing means nothing is fetched:
//   terminal  the mod's prompt.submit, for a prompt Claude Code says came from the box. A key came
//             from a terminal attached to this session as it was submitted (tmux keeps the time; a
//             paste and `send-keys` do not move it), AND every paste the fleet made into this box is
//             accounted for (lib/sent-marks.mjs). One that is not, whatever became of its words
//             (re-wrapped, collapsed, joined to somebody's), is taken to be in this prompt.
//   phone     the UserPromptSubmit hook, for the phone's message, which reaches the session the way
//             any send does. Its mark says `owner` and carries these exact words, and no other
//             sender's does.
// What is left: text put in the pane by a bare `tmux send-keys`, which leaves no mark, while the
// person is pressing keys in that same session. Nothing here can tell that from typing.
//
// ONCE FOR A MESSAGE. Both hooks run for one prompt, and a prompt can come back (a resume, a resend).
// The first to take a message leaves a claim beside the copies; after that the same words in the same
// conversation get the first answer again and nothing crosses, for as long as the copy is there.
//
// IT MUST NOT HOLD THE PROMPT. ANSWER_MS without the first of an answer is a machine that is asleep or
// gone: a paired one answers its reads in well under a second, and 3 s also covers the 2.5 s it gives
// its own disk. ALL_MS is for the whole of it: 6 MB crosses in that at 7 Mbit/s, and fleet-send stops
// waiting for a turn to start at 20 s, so a phone's message is never reported undelivered over this.
//
// Node builtins only.
import { isMain } from './is-main.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as P from './peers.mjs';
import { appendAudit, auditFile } from './audit.mjs';
import { attachDir, storeFile, PAIR_FILE_MAX_BYTES } from './attach.mjs';
import { digest12, normalized } from './know-recall.mjs';
import { couldName, peersHere, readSession, takeMarks } from './sent-marks.mjs';

export const ANSWER_MS = 3000;
export const ALL_MS = 10000;
export const MOST = 3;                  // files for one message
const KEY_MS = 2000;                    // tmux keeps a key's time in whole seconds
const SETTLED_MS = 60e3;                // a paste this old was in the box that was just submitted, or never will be
const MARK_KEEP_MS = 3600e3;
const CLAIM_MS = 60e3;                  // two hooks of one prompt run within seconds; an asker lives ALL_MS

// ── the words ───────────────────────────────────────────────────────────────
// WHAT A PASTED BLOCK HOLDS IS NOT WHAT THE PERSON SAID. Claude Code wraps a long paste in
// <pasted_content id="N"> … </pasted_content id="N">, and the block ends at the closing tag with ITS
// id: a paste that contains a closing tag of its own would otherwise end early, and the rest of it
// would read as typed. A block with no end runs to the end of the message.
const OPEN = /<pasted_content\b([^>]*)>/;
function blocks(prompt) {
  const typed = [], pasted = [];
  let s = String(prompt ?? '');
  for (let m; (m = OPEN.exec(s));) {
    typed.push(s.slice(0, m.index));
    const rest = s.slice(m.index + m[0].length), id = /\bid="([^"]*)"/.exec(m[1])?.[1];
    // With no id there is nothing to tell its own closing tag from one inside it: the last one.
    const end = id === undefined ? rest.lastIndexOf('</pasted_content') : rest.indexOf(`</pasted_content id="${id}">`);
    const shut = end < 0 ? -1 : rest.indexOf('>', end);
    pasted.push(end < 0 ? rest : rest.slice(0, end));
    s = shut < 0 ? '' : rest.slice(shut + 1);
  }
  typed.push(s);
  return { typed: typed.join('\n'), whole: typed.map((t, i) => t + (pasted[i] ?? '')).join('') };
}
// Not a message at all, or not the person's: a slash command (one word after the slash; a path has
// more), what Claude Code or the fleet injects, Telegram (a channel), a connected app, a ghost's note.
const NOT_TYPED = /^\s*(?:\/[\w:.-]+(?:\s|$)|<(?!pasted_content\b)|\[fleet\]|\[telegram\]|\[app(?:-auth)?:|\[ghostfleet:)/i;
// An answer to a ledger item opens by quoting the item, which the agent wrote (ledger.js replyFor).
const REPLY = /^\s*Re your ledger item \d+: "[^\n]*"[^\S\n]*(?:\n|$)/;
export function typedText(prompt) {
  if (NOT_TYPED.test(String(prompt ?? ''))) return '';
  const { typed } = blocks(prompt);
  return NOT_TYPED.test(typed) ? '' : typed.replace(REPLY, '');
}

// ── the paths in them ───────────────────────────────────────────────────────
// Absolute or `~` only. An absolute one starts at a folder a disk really has at its top, here or on
// the other system, so `/api/users/1` in a sentence about a server is not a file to go and ask for.
const TOPS = new Set(['Users', 'home', 'root', 'tmp', 'private', 'var', 'opt', 'etc', 'usr', 'mnt', 'media', 'srv', 'data',
  'Volumes', 'Library', 'Applications', 'workspace', 'workspaces']);
const isPath = (p) => /^~\/[^/]/.test(p) || (/^\/[^/]+\/+[^/]/.test(p) && TOPS.has(p.split('/')[1]));
const GLOB = /[*?]|\{[^}]*,[^}]*\}/;
const CLOSES = { '"': '"', "'": "'", '`': '`', '“': '”', '‘': '’', '«': '»' };
const PAIRS = { ')': '(', ']': '[', '}': '{', '>': '<' };
const hasExt = (p) => /[^/.]\.[A-Za-z0-9]{1,8}$/.test(p);

// The end of a sentence is not the end of a name: a trailing stop or comma goes, and a closing
// bracket goes unless its opening one is in the name.
function trimEnd(s) {
  for (;;) {
    const c = s.slice(-1);
    if (/[.,;:!?…"'`”’»]/.test(c) || (PAIRS[c] && s.split(PAIRS[c]).length < s.split(c).length)) s = s.slice(0, -1);
    else return s;
  }
}
const unescaped = (s) => s.replace(/\\(.)/gu, '$1');
// file:///Users/x/a%20b.pdf, or file://localhost/…; another host in it is another machine's file.
function fromUrl(s) {
  const m = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(s);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return ''; }
}

// Each place a path is named, as the readings it could have, the likeliest first. More than one only
// for a bare name with a space in it: `~/Downloads/my quote.pdf please` is a name of two words or a
// folder called `my`, and the words are all there is to go by.
export function pathsIn(text) {
  const out = [], seen = new Set();
  const add = (...reads) => {
    const r = [...new Set(reads)].filter(p => p && p.length <= 1024 && isPath(p) && !GLOB.test(p) && !/[\u0000-\u001f\u007f]/.test(p) && !p.endsWith('/'));
    if (r.length && !seen.has(r[0])) { r.forEach(p => seen.add(p)); out.push(r); }
  };
  for (const line of String(text ?? '').split(/\r\n|\r|\n/)) {
    for (let i = 0; i < line.length;) {
      const before = i ? line[i - 1] : ' ', rest = line.slice(i);
      if (!/[\s([{<"'`“‘«@]/.test(before) || !/^(?:@?["'`“‘«]?(?:~\/|\/|file:\/\/))/i.test(rest)) { i++; continue; }
      const at = rest[0] === '@' ? 1 : 0, close = CLOSES[rest[at]];
      if (close) {
        // Quoted: everything to the quote that ends it, one followed by a space or a stop, so the
        // apostrophe in a name does not.
        let e = at + 1;
        for (; e < rest.length; e++) if (rest[e] === close && /^(?:$|[\s.,;:!?…)\]}>])/.test(rest.slice(e + 1))) break;
        if (e < rest.length) { const q = rest.slice(at + 1, e); add(/^file:/i.test(q) ? fromUrl(q) : q); i += e + 1; continue; }
        i += at + 1; continue;                             // never closed: read on as a bare one
      }
      const bare = /^(?:\\.|[^\s\\])+/u.exec(rest.slice(at))[0];
      i += at + bare.length;
      if (/^file:/i.test(bare)) { add(fromUrl(trimEnd(bare))); continue; }
      const one = trimEnd(bare);
      let longer = '';
      // A sentence that stopped here (`~/notes, then b.pdf`) stopped the name too.
      if (!hasExt(one) && one === bare) {
        const words = line.slice(i).split(/(?<=\S)(?=\s)/).slice(0, 8);
        for (let k = 0, acc = bare; k < words.length; k++) {
          if (/^\s*(?:["'`“‘«@]?(?:~\/|\/|file:|https?:))/i.test(words[k])) break;
          acc += words[k];
          const t = trimEnd(acc);
          if (hasExt(t)) { longer = t; break; }
          if (t !== acc) break;
        }
      }
      if (longer) i = Math.max(i, line.indexOf(longer, i - bare.length) + longer.length);
      add(unescaped(longer), unescaped(one));
    }
  }
  return out;
}

// ── whose words ─────────────────────────────────────────────────────────────
// `seen` is what the session's tmux holds (readSession). Pure, so every way a mark goes missing can
// be put to it. `take` is the marks this prompt has used up.
export function whose({ route, prompt, at, seen }) {
  const digests = [digest12(prompt), digest12(blocks(prompt).whole)];
  const same = seen.marks.filter(m => digests.includes(m.digest));
  const old = seen.marks.filter(m => at - m.ms > MARK_KEEP_MS);
  const names = (...l) => [...new Set(l.flat().map(m => m.name))];
  if (route === 'phone') {
    // Every mark with these words goes at once: two senders of the same words cannot be told apart
    // by which arrives first, so neither of them is the person's.
    const take = names(same, old);
    if (!seen.ok) return { person: false, why: 'the session could not be read', take: [] };
    if (!same.length) return { person: false, why: 'no mark carries these words', take };
    if (same.some(m => m.kind !== 'owner')) return { person: false, why: 'another sender sent these words too', take };
    return { person: true, why: 'sent as the owner', take };
  }
  if (!seen.ok) return { person: false, why: 'the session could not be read', take: [] };
  const pastes = seen.marks.filter(m => m.route === 'paste');
  // The box is empty after a submit, so a paste from well before this one is settled by it. A newer one
  // may be the next prompt's, still on its way in: it stays, and stops this one all the same. The
  // owner's own is the other hook's to use.
  const take = names(same.filter(m => m.kind !== 'owner'), pastes.filter(m => at - m.ms > SETTLED_MS), old);
  if (same.length) return { person: false, why: `sent by the fleet (${same[0].kind})`, take };
  if (pastes.length) return { person: false, why: 'something the fleet pasted here is not accounted for', take };
  if (!seen.keys.some(k => k >= at - KEY_MS)) return { person: false, why: 'no key came from a terminal on this session', take };
  return { person: true, why: 'typed', take };
}

// ── once for a message ──────────────────────────────────────────────────────
// By conversation and not by session name: a resume keeps its id, and a new session that is given an old
// one's name has never been told anything.
const claimFile = (dir, id, prompt) => path.join(dir, 'named', crypto.createHash('sha256').update(`${id}\n${normalized(prompt)}`).digest('hex').slice(0, 32));
const readClaim = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
// { mine: true, end } or { mine: false, note }: the note is the first answer, for the same words again.
export function claim(dir, id, prompt, route, now = Date.now()) {
  const file = claimFile(dir, id, prompt);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const mine = { mine: true, end: (files, note) => { try { fs.writeFileSync(file, JSON.stringify({ at: Date.now(), route, state: files.length ? 'got' : 'none', files, note }), { mode: 0o600 }); } catch {} } };
  const take = () => fs.writeFileSync(file, JSON.stringify({ at: now, route, state: 'asking', note: '' }), { flag: 'wx', mode: 0o600 });
  try { take(); return mine; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const was = readClaim(file) || { at: 0, state: 'asking' };
  if (was.state === 'got' && (was.files || []).some(f => fs.existsSync(f))) return { mine: false, note: now - was.at > CLAIM_MS || was.route === route ? was.note : '' };
  // Nothing came of it. The other hook of the same prompt does not ask again; the person, sending the
  // same words once the other machine is awake, does.
  if (now - was.at < CLAIM_MS && (was.state === 'asking' || was.route !== route)) return { mine: false, note: '' };
  try { fs.unlinkSync(file); take(); return mine; } catch { return { mine: false, note: '' }; }
}

// ── the asking ──────────────────────────────────────────────────────────────
const shown = (p) => { const s = String(p).replace(/[\u0000-\u001f\u007f]/g, ' '); return `'${s.length > 200 ? `${s.slice(0, 200)}…` : s}'`; };
// Here already, or somewhere this process may not look, which is not the same as absent.
const isHere = (p, home) => {
  try { fs.lstatSync(p.startsWith('~/') ? path.join(home, p.slice(2)) : p); return true; } catch (e) { return !['ENOENT', 'ENOTDIR'].includes(e.code); }
};

async function askPeer(peer, onBehalf, p, until) {
  let first;
  const answered = new Promise(r => { first = r; });
  const left = Math.max(1, until - Date.now());
  const late = (ms, error) => { let t; const done = new Promise(r => { t = setTimeout(() => r({ status: 0, error }), ms); }); return { done, stop: () => clearTimeout(t) }; };
  const asleep = late(Math.min(ANSWER_MS, left), 'asleep'), slow = late(left, 'slow');
  const work = P.peerRequest(peer, { method: 'POST', pathq: '/api/hand-over', body: { path: p }, onBehalf, timeout: ANSWER_MS, onAnswer: () => first(null) })
    .catch(e => ({ status: 0, error: e.message }));
  try {
    const early = await Promise.race([answered, work, asleep.done]);
    return early || await Promise.race([work, slow.done]);
  } finally { asleep.stop(); slow.stop(); }
}

// What one answer means: { buf } or { why, say }. `why: missing` is said to nobody: the session finds
// that out by looking, as it always has.
function meaning(peer, r) {
  const j = r.json || {}, who = peer.label;
  if (!r.status) return r.error === 'slow'
    ? { why: 'slow', say: `${who} answered, and the file did not finish crossing in ${ALL_MS / 1000} seconds` }
    : { why: 'unreachable', say: `${who} did not answer (${r.error === 'asleep' || /no answer in/.test(r.error || '') ? `nothing in ${ANSWER_MS / 1000} seconds` : r.error || 'no connection'}), so whether the file is there is not known` };
  if (r.status === 200 && j.ok === true && typeof j.data === 'string') {
    const buf = Buffer.from(j.data, 'base64');
    return buf.length && buf.length === j.bytes ? { buf, name: String(j.name || '') } : { why: 'broken', say: `what came from ${who} was not whole, and was not kept` };
  }
  if (r.status === 200 && j.ok === false) return {
    missing: { why: 'missing' }, badpath: { why: 'missing' },
    refused: { why: 'refused', say: `${who} never hands over that kind of path (keys, sign-ins, hidden files and app folders), and says nothing about whether there is a file` },
    denied: { why: 'denied', say: `${who} is not allowed to read that folder: its system keeps fleet-serve out of it (on a Mac, System Settings > Privacy & Security > Files and Folders). That is not the same as the file not being there` },
    folder: { why: 'folder', say: `it is a folder on ${who}, and only a single file is brought over` },
    special: { why: 'special', say: `it is not an ordinary file on ${who}` },
    empty: { why: 'empty', say: `it is an empty file on ${who}` },
    big: { why: 'big', say: `it is over the ${PAIR_FILE_MAX_BYTES / 1048576} MB a file may have to cross from ${who}` },
    slow: { why: 'slow', say: `${who}'s disk did not answer in time, so whether the file is there is not known` },
  }[j.why] || { why: 'odd', say: `${who} did not hand it over` };
  if (r.status === 403 && j.needs === 'agents') return { why: 'off', say: `${who} has sessions from this machine switched off, so nothing was asked of its disk${typeof j.cmd === 'string' ? `. To allow it, the person types this ON ${j.machine || who} (the other machine, not here): ${j.cmd}` : ''}` };
  if (r.status === 403 && /does not cross for a session's tools/.test(j.text || '')) return { why: 'old', say: `${who}'s fleet-serve is older than this, and has to be updated there (fleet-update) before it can hand a file over` };
  if (r.status === 401) return { why: 'unpaired', say: `${who} no longer accepts this machine's pairing` };
  return { why: 'odd', say: `${who} did not hand it over (HTTP ${r.status})` };
}

// One path, on every paired machine at once; the first in pairing order that has it wins. `reads` are
// the readings of one name, and the next is asked for only when nobody has the one before.
async function find(peers, reads, { onBehalf, until, log }) {
  let last = null;
  for (const p of reads) {
    const got = await Promise.all(peers.map(async (peer) => ({ peer, p, m: meaning(peer, await askPeer(peer, onBehalf, p, until)) })));
    for (const g of got) log(g);
    const hit = got.find(g => g.m.buf);
    if (hit) return { hit };
    last = got.filter(g => g.m.why !== 'missing');
    if (last.length) return { no: last };
  }
  return { no: last };
}

export async function bring({ route, prompt, fleetDir, sock, slot, session = '', at = Date.now(), env = process.env, home = os.homedir() }) {
  if (!couldName(prompt)) return '';
  const { peers } = peersHere(env);
  if (!peers.length) return '';
  // Read, and its marks used up, whatever the words turn out to name: a mark left behind by a message
  // with no fetchable path in it would stand in the way of the next one that has.
  const seen = await readSession(sock, slot);
  const w = whose({ route, prompt, at, seen });
  await takeMarks(sock, slot, w.take);
  if (!w.person) return '';
  const wanted = pathsIn(typedText(prompt)).filter(r => !r.some(p => isHere(p, home)));
  if (!wanted.length) return '';
  const store = attachDir(sock, slot, fleetDir);
  const c = claim(store, session, prompt, route);
  if (!c.mine) return c.note && `${c.note}\n(That is from the first time this same message was sent. Nothing was fetched again; a file that has changed since is fetched when a new message names it.)`;
  const onBehalf = P.agentId({ sock, sess: slot }), until = Date.now() + ALL_MS;
  const row = (peer, p, result, output) => {
    try { appendAudit(auditFile(env), { ts: Math.floor(Date.now() / 1000), ip: 'local', via: 'prompt', client: onBehalf, verb: 'named-file', project: null, subject: p.slice(0, 300), host: peer.label, result, output: output.slice(0, 500) }); } catch {}
  };
  const log = ({ peer, p, m }) => { if (!m.buf) row(peer, p, m.why === 'unreachable' || m.why === 'slow' ? 'unreachable' : 'refused', m.say || 'not there'); };
  const found = await Promise.all(wanted.slice(0, MOST).map(reads => find(peers, reads, { onBehalf, until, log })));
  const lines = [], kept = [];
  for (const [i, f] of found.entries()) {
    if (f.hit) {
      const { peer, p, m } = f.hit;
      const st = storeFile({ buf: m.buf, name: m.name || path.basename(p), sock, session: slot, fleetDir, max: PAIR_FILE_MAX_BYTES });
      row(peer, p, st.ok ? 'ran' : 'refused', st.ok ? `stored at ${st.path}, ${st.bytes} bytes` : st.text);
      if (st.ok) kept.push(st.path);
      lines.push(st.ok ? `${shown(p)} is on ${peer.label}. A copy is on this machine: ${st.path} (${st.bytes} bytes). The original stays on ${peer.label}.`
        : `${shown(p)} is on ${peer.label}, and the copy could not be kept here: ${st.text}.`);
    } else if (f.no && f.no.length) lines.push(`${shown(f.no[0].p)} is not on this machine, and was not brought over: ${f.no.map(g => g.m.say).join('; ')}.`);
  }
  if (wanted.length > MOST) lines.push(`Not looked for, at most ${MOST} files for one message: ${wanted.slice(MOST).map(r => shown(r[0])).join(', ')}.`);
  const note = lines.length ? `[ghostfleet] Files this message names that are not on this machine:\n${lines.map(l => `- ${l}`).join('\n')}` : '';
  c.end(kept, note);
  return note;
}

if (isMain(import.meta.url)) {
  // Whatever goes wrong, the prompt goes on without it.
  const stop = setTimeout(() => process.exit(0), ALL_MS + 2000);
  try {
    const a = Object.fromEntries(process.argv.slice(3).map(s => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
    const route = process.argv[2];
    if ((route === 'terminal' || route === 'phone') && a.fleet && a.sock && /^[A-Za-z0-9]/.test(a.slot || '')) {
      const note = await bring({ route, prompt: fs.readFileSync(0, 'utf8'), fleetDir: a.fleet, sock: a.sock, slot: a.slot, session: a.session || '', at: Number(a.at) || Date.now() });
      if (note) fs.writeSync(1, `${note}\n`);
    }
  } catch (e) { if (process.env.CLAUDE_FLEET_HOOK_DEBUG) process.stderr.write(`named-files: ${e.stack || e}\n`); }
  clearTimeout(stop);
  process.exit(0);
}
