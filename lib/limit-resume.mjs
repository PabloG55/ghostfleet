// A worker that stopped on a usage limit is sent `continue` once the reset has passed — once per
// limit, and never one the governor already has.
//
// Before this, a worker that hit "You've hit your session limit · resets 3pm" sat at its prompt
// until the owner looked, often hours after the window had rolled over. The fleet already knew
// the reset (the card says "@3pm"), and nothing acted on it.
//
// WHAT COUNTS AS STOPPED ON A LIMIT is the agent's OWN last word, read off the pane's shape: the
// block directly above an empty composer, with a finished-turn line ("✻ Sautéed for 11m 4s")
// allowed between them, ends in a top-level `  ⎿  You've hit your …` result. Two things that
// look alike are left out by that shape:
//   - a session that QUOTES the sentence (it grepped for it, or pasted it in an answer) carries
//     it nested inside its own output, at a deeper indent, with its own words after it;
//   - a limit from an EARLIER turn sits above that turn's prompt, not above the composer.
// The pane reader the grid uses (lib/pane-limit.mjs) needs the status line's own figure, which a
// narrow pane drops: at 30 columns it reads a real limit as no limit. That is right for a card,
// where a miss only hides a label, and wrong here, where a miss leaves a worker stopped for the
// night. The shape holds at every width the captures have (test/fixtures/claude-limit-*).
//
// THE RESET is lib/accounts.mjs limitHit, the reader the accounts engine already trusts, given
// the time the limit was SAID. A bare "10:20pm" means the next 10:20pm after that moment; read
// against the time of THIS tick instead, a limit first seen at 10:30pm would resume tomorrow
// night. So the reference is the session's own record of the turn ending (its hook stamp), or the
// first tick that saw it, whichever is earlier.
//
// NOT DOUBLED with the governor: a session with a `.parked` marker is the governor's (its
// accounts tick un-parks those with a resume prompt of its own) or the owner's (a hand pause), so
// it is skipped. So is one the owner scheduled a message for (lib/sched-marker.mjs), and the
// lead: the owner talks there. The send is claimed with an exclusive create, keyed by the reset,
// so two runners, or one run twice, send once.
//
// ROOM: past the reset, the login that refused the turn has its window back. With accounts on,
// the engine is asked as well: a profile it calls exhausted is one it parks and resumes itself,
// and an active account that is out or over the line would only refuse the turn again.
//
// NOR A SESSION ON THE OTHER-ORGANIZATION DIALOG, even one whose limit line is still in view: a login
// that changed organization is how a limit is got round, so the two are often on one pane.
//
// An expired login ("Login reached its time limit · Please run /login") is not a limit and does
// not match: it needs a person at /login, and fleet-serve pushes it once per profile.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import * as A from './accounts.mjs';
import { accountPane } from './account-logins.mjs';
import { onOrgDialog, opensOnAsk } from './org-dialog.mjs';
import { plainBorders } from './titled-border.mjs';
import { readSched, schedPending } from './sched-marker.mjs';
import { aboveLimitMenu, onLimitMenu } from './limit-menu.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = /^[A-Za-z0-9._~-]+$/;
export const PROMPT = 'continue';

const strip = (s) => String(s || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const blank = (l) => /^\s*$/.test(l);
// A line drawn right-aligned over the composer ("new task? /clear to save 287.6k tokens"): the
// composer's own furniture, not the conversation's.
const hint = (l) => /^\s{20,}\S/.test(l);
// Claude's finished-turn line, past tense, "✻ Sautéed for 11m 4s · 1 shell still running". A
// spinner is present tense with no " for <time>" ("✻ Flowing… (12s · esc to interrupt)"), so a
// working pane never gets past this.
const DONE_TURN = /^[✻✽✢✳✶*·] \S+ for \d/;
const LIMIT_SAID = /^You[’']ve hit your [^·]{1,60}?\blimit\b/;

// The composer: an empty `❯` line with its rule directly above it, or -1. Anything typed into it is the
// owner's, mid-sentence, and is never sent over.
const emptyBox = (lines) => lines.findLastIndex((l, i) => i > 0 && /^❯[\s ]*$/.test(l) && /^─/.test(lines[i - 1]));

// The limit the agent stopped on, or null. `ref` is when it was said (see the header).
//   Claude's own menu at a limit stands where the composer was, and past the reset until somebody answers
// it: a worker stopped there read as one with no limit, and was never sent anything. What is above the menu
// is read as what is above a composer is, and the menu is put away before anything is sent (tick).
export function limitStop(pane, ref) {
  const under = aboveLimitMenu(strip(pane));
  const lines = under.length ? under : plainBorders(strip(pane).split('\n'));
  const c = under.length ? lines.length + 1 : emptyBox(lines);
  if (c < 0) return null;
  let i = c - 2;
  const skipQuiet = () => { while (i >= 0 && (blank(lines[i]) || hint(lines[i]))) i--; };
  const blockStart = (e) => { let s = e; while (s > 0 && !blank(lines[s - 1])) s--; return s; };
  skipQuiet();
  if (i < 0) return null;
  let s = blockStart(i);
  if (DONE_TURN.test(lines[s])) { i = s - 1; skipQuiet(); if (i < 0) return null; s = blockStart(i); }
  // The last block's last top-level result, and nothing after it but its own wrapped lines. The
  // gap after `⎿` is two spaces at 30 columns and a space and a NO-BREAK space at full width, in
  // the same Claude: both captures are real.
  let k = -1;
  for (let j = i; j >= s; j--) if (/^ {2}⎿[ \u00a0]{2}\S/.test(lines[j])) { k = j; break; }
  if (k < 0) return null;
  for (let j = k + 1; j <= i; j++) if (!/^[ \u00a0]{5}\S/.test(lines[j])) return null;
  const said = lines.slice(k, i + 1).map(l => l.replace(/^\s*⎿\s*/, '').trim()).join(' ').replace(/\s+/g, ' ');
  if (!LIMIT_SAID.test(said)) return null;
  const hit = A.limitHit(said, ref);
  return hit ? { ...hit, said: said.slice(0, 160) } : null;
}

// What to do about one session, given what is on disk. Pure, so the suite can walk every case.
//   { act: 'send' | 'wait' | 'skip', why, resets? }
export function decide({ slot, rec, pane, parked, sched, seen, sent, room, now }) {
  if (slot === 'master') return { act: 'skip', why: 'the lead' };
  if (parked) return { act: 'skip', why: `parked (${parked})` };
  if (rec && rec.status === 'working') return { act: 'skip', why: 'working' };
  const ref = Math.min(...[seen, rec && rec.ts].map(Number).filter(n => Number.isFinite(n) && n > 0), now);
  const hit = limitStop(pane, ref);
  if (!hit) return { act: 'skip', why: 'not stopped on a limit' };
  if (!hit.resets) return { act: 'skip', why: `stopped on its ${hit.name}, with no reset time it could read`, hit };
  if (sent && sent(hit.resets)) return { act: 'skip', why: 'already sent for this limit', hit, resets: hit.resets };
  if (sched && sched > now) return { act: 'skip', why: 'the owner scheduled a message for it', hit, resets: hit.resets };
  if (hit.resets > now) return { act: 'wait', why: `resets in ${hit.resets - now}s`, hit, resets: hit.resets };
  if (room && !room.ok) return { act: 'wait', why: room.why, hit, resets: hit.resets };
  return { act: 'send', why: `its ${hit.name} reset ${now - hit.resets}s ago`, hit, resets: hit.resets };
}

// ── what is on disk ──────────────────────────────────────────────────────────
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const firstNum = (s) => { const n = Number(String(s).trim().split(/\s/)[0]); return Number.isFinite(n) && n > 0 ? n : 0; };
const seenFile = (dir, sock, slot) => path.join(dir, `${sock}.${slot}.limit.seen`);
// One file per limit, named by its reset: the exclusive create of it IS the claim, and its being
// there is what "already sent for this limit" reads.
const sentFile = (dir, sock, slot, resets) => path.join(dir, `${sock}.${slot}.limit.resumed.${resets}`);
function forget(dir, sock, slot) {
  try { fs.unlinkSync(seenFile(dir, sock, slot)); } catch { return; }        // nothing was held
  const pre = `${sock}.${slot}.limit.resumed.`;
  let names = []; try { names = fs.readdirSync(dir); } catch {}
  for (const n of names) if (n.startsWith(pre)) { try { fs.unlinkSync(path.join(dir, n)); } catch {} }
}

// The profile's own answer about room, when accounts is on and runs this profile.
export function roomFor(dir, now) {
  try {
    if (!A.enabled()) return { ok: true };
    const p = A.profiles().find(x => path.resolve(A.fleetDirFor(x)) === path.resolve(dir));
    if (!p) return { ok: true };
    const st = A.load(p);
    if (!st || !st.active || !st.accounts || !st.accounts[st.active]) return { ok: true };
    if (st.exhausted) return { ok: false, why: 'every account on this profile is out; the governor parks and resumes its workers' };
    if (!A.usable(st.accounts[st.active], A.threshold(), now)) return { ok: false, why: `account ${st.active} has no room yet` };
  } catch { /* an engine that cannot be read is no reason to keep a worker stopped */ }
  return { ok: true };
}

const defaultSend = (dir, bin = path.join(HERE, '..', 'bin')) => (sock, slot) => {
  const env = { ...process.env, CLAUDE_FLEET_DIR: dir };
  // Not as whatever session started the governor: fleet-send would log it as the sender.
  for (const k of ['TMUX', 'TMUX_PANE', 'CLAUDE_FLEET_SLOT']) delete env[k];
  const r = spawnSync(path.join(bin, 'fleet-send'), ['-s', sock, '--nudge', '--anyway', slot, PROMPT],
    { encoding: 'utf8', timeout: 60000, env });
  return r.status === 0;
};

// Claude's own menu at a limit hides the composer, and words the owner left in it with it. So it is put away
// first (lib/limit-menu.mjs) and the composer is read again: false when it is not there, or not empty.
const defaultClear = (sock, slot) => spawnSync(process.execPath, [path.join(HERE, 'limit-menu.mjs'), sock, slot], { timeout: 15000 });

// One pass over every live session this fleet dir records. Returns one line per decision that
// is not a plain skip, for the governor's log.
export function tick({ dir, now = A.nowS(), capture, send, room, clear = defaultClear, dry = false, bin } = {}) {
  capture = capture || ((sock, slot) => accountPane(sock, slot, dir, false));
  send = send || defaultSend(dir, bin);
  const out = [];
  let rm = null;
  for (const rec of A.records(dir)) {
    const sock = rec.sock, slot = rec.slot;
    if (!sock || !slot || !NAME.test(sock) || !NAME.test(slot)) continue;
    let pane = '';
    try { pane = capture(sock, slot); } catch { continue; }       // gone, or a sign-in being typed
    if (!pane) continue;
    // Stopped on the other-organization dialog, the session is the owner's, whatever the pane says
    // about a reset: `continue` and Enter there quit it (lib/org-dialog.mjs). Passed over without
    // forgetting the limit, so what was already sent for it is still known once the dialog is gone.
    // The same for its question about the default mode, which a resumed session can start on with the
    // limit still in view: the send is refused there, and the limit would have been claimed for nothing.
    if (onOrgDialog(pane) || opensOnAsk(pane)) continue;
    const parked = read(path.join(dir, `${sock}.${slot}.parked`)).trim().split(/\s/)[0];
    const mark = readSched(dir, sock, slot), sched = schedPending(mark, now) ? Math.max(Number(mark.at) || 0, now + 1) : 0;
    const seen = firstNum(read(seenFile(dir, sock, slot)));
    const sent = (resets) => fs.existsSync(sentFile(dir, sock, slot, resets));
    rm = rm || room || roomFor(dir, now);
    const d = decide({ slot, rec, pane, parked, sched, seen, sent, room: rm, now });
    // The episode's first sight is kept, so the reset is read against when it was said; and it
    // is dropped the moment the pane no longer shows a limit, so the next limit is a new one.
    if (d.hit && !seen && !dry) { try { fs.writeFileSync(seenFile(dir, sock, slot), `${now}\n`); } catch {} }
    if (!d.hit && !dry) forget(dir, sock, slot);
    if (d.act === 'skip' && !d.hit) continue;
    if (d.act !== 'send') { out.push(`${sock}/${slot}: ${d.act} — ${d.why}`); continue; }
    if (dry) { out.push(`${sock}/${slot}: would send "${PROMPT}" — ${d.why}`); continue; }
    if (onLimitMenu(pane)) {
      clear(sock, slot);
      let left = ''; try { left = capture(sock, slot) || ''; } catch {}
      if (emptyBox(plainBorders(strip(left).split('\n'))) < 0) { out.push(`${sock}/${slot}: skip — behind Claude's limit menu its input box is not empty`); continue; }
    }
    // Claimed before it is sent, by an exclusive create of the episode's own name: a second
    // runner loses here instead of typing it twice. Kept if the send fails, as the accounts
    // engine keeps its own: a worker left at its prompt is what no feature at all leaves, and a
    // send retried every tick into a pane that will not take it is not.
    try { fs.writeFileSync(sentFile(dir, sock, slot, d.resets), `${now}\n`, { flag: 'wx' }); }
    catch { out.push(`${sock}/${slot}: skip — another runner has this limit`); continue; }
    const ok = send(sock, slot);
    out.push(`${sock}/${slot}: ${ok ? 'sent' : 'tried to send'} "${PROMPT}" — ${d.why}`);
    if (ok) inbox(dir, sock, slot, now, `resumed after its ${d.hit.name} reset`);
  }
  return out;
}

// The lead hears of it the way it hears of a governor resume: one line in its inbox.
function inbox(dir, sock, slot, now, what) {
  let to = 'master';
  const p = read(path.join(dir, `${sock}.${slot}.parent`)).trim();
  if (p && NAME.test(p)) to = p;
  const f = path.join(dir, to === 'master' ? `${sock}.inbox` : `${sock}.${to}.inbox`);
  try { fs.appendFileSync(f, `${now}\t${slot}\tresumed\t${what}\n`); } catch {}
}

// CLI: `node lib/limit-resume.mjs tick --dir <fleet dir> [--dry-run]` (the governor's), and
// `node lib/limit-resume.mjs stop [--at <epoch>] < pane` (prints what the pane says, exit 1 if
// it is not stopped on a limit).
if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv[0] === 'stop') {
    let txt = ''; try { txt = fs.readFileSync(0, 'utf8'); } catch {}
    const r = limitStop(txt, Number(opt('--at')) || A.nowS());
    if (!r) process.exit(1);
    process.stdout.write(JSON.stringify(r) + '\n');
  } else if (argv[0] === 'tick') {
    const dir = opt('--dir');
    if (!dir) { console.error('usage: limit-resume.mjs tick --dir <fleet dir> [--dry-run]'); process.exit(2); }
    for (const l of tick({ dir, dry: argv.includes('--dry-run'), bin: opt('--bin') })) console.log(l);
  } else { console.error('usage: limit-resume.mjs tick --dir <fleet dir> [--dry-run] | stop [--at <epoch>] < pane'); process.exit(2); }
}
