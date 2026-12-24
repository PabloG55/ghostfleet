#!/usr/bin/env node
// lib/draft-relay.mjs — what is typed in a session's box, kept across a sleep.
//
//   node lib/draft-relay.mjs can  <fleet dir> <socket> <session> [<tmux server pid>]
//     exit 0 when that session's mod can read and fill its box; 1 with the reason on stderr.
//   node lib/draft-relay.mjs save <fleet dir> <socket> <session> <draft file> [<server pid>]
//     reads the box through the mod; a draft is written to <draft file> (JSON, 0600) and
//     "saved N" printed, an empty box prints "empty" and writes nothing; exit 1 with the
//     reason when it cannot be kept exactly.
//   node lib/draft-relay.mjs fill <fleet dir> <socket> <session> <draft file> [<server pid>]
//     puts the draft back in the box of a session that has just woken, and reads it back:
//     exit 0 only when the box holds exactly the saved text; 1 with the reason otherwise.
//
// WHY THROUGH THE MOD. bin/fleet-hibernate kept a session up for as long as anything sat in
// its box, because the screen is not a copy of the words: a capture trims trailing spaces,
// wraps a long line into two, and draws a paste as a placeholder. `$.prompt.read` hands back
// the draft as typed, so the mod answers here (mods/ghostfleet/hooks/register.js, THE DRAFT)
// over the spool it already polls for prompts (hooks/handoff.js has the file names).
//   A PLACEHOLDER IS REFUSED, not saved. "[Pasted text #1 +40 lines]" is what the box holds
// for a paste, and filling those words back gives the person the label, not the paste.
//   FILLED ONLY OVER AN EMPTY BOX, and judged by the box read back: the mod says what is
// there after the fill, and anything but the saved text is a failure the caller keeps the
// file for.
import { isMain } from './is-main.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { modTarget } from './mod-target.mjs';
import { markBox } from './sent-marks.mjs';

export const PLACEHOLDER = /\[(?:Pasted text|Image) #\d+/;
const SAVE_MS = Number(process.env.CLAUDE_FLEET_DRAFT_SAVE_MS) || 3000;
// A woken session's mod starts after the agent draws its prompt, and the first heartbeat
// after that is what makes it a target.
const WAKE_MS = Number(process.env.CLAUDE_FLEET_DRAFT_WAKE_MS) || 20000;
const STEP_MS = 50;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

export function draftTarget(dir, sock, slot, server) {
  const t = modTarget(dir, sock, slot, Date.now(), undefined, server);
  if (!t) return { why: 'no ghostfleet mod is delivering in that session' };
  const spool = path.join(dir, `${t.sessionId}.handoff`);
  const ready = (readText(path.join(spool, '.ready')) || '').trim();
  const drafts = (readText(path.join(spool, '.drafts')) || '').trim();
  if (!drafts || drafts !== ready) return { why: 'its ghostfleet mod predates draft saving — update it with fleet-mod' };
  return { spool };
}

function writeAtomic(file, text, mode) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

// One request and its answer. The request is written beside and renamed in (the mod lists
// the directory and must never read half of one); both files are gone when this returns.
async function ask(spool, ext, body, answerExt, ms) {
  const id = `${Date.now()}-d${process.pid}`;
  const req = path.join(spool, `${id}${ext}`);
  const ans = path.join(spool, `${id}${answerExt}`);
  try {
    writeAtomic(req, body, 0o600);
    for (let t = 0; t < ms; t += STEP_MS) {
      const a = readText(ans);
      if (a !== null) { try { return JSON.parse(a); } catch { return { error: 'an unreadable answer' }; } }
      await sleep(STEP_MS);
    }
    return { error: `the mod did not answer within ${ms / 1000}s` };
  } finally {
    try { fs.unlinkSync(req); } catch {}
    try { fs.unlinkSync(ans); } catch {}
  }
}

export async function save(dir, sock, slot, file, server) {
  const t = draftTarget(dir, sock, slot, server);
  if (!t.spool) return { ok: false, why: t.why };
  const a = await ask(t.spool, '.draftq', '', '.draft', SAVE_MS);
  if (a.error || typeof a.text !== 'string') return { ok: false, why: a.error || 'the box could not be read' };
  if (a.text === '') return { ok: true, empty: true };
  if (PLACEHOLDER.test(a.text)) return { ok: false, why: 'the draft holds a paste or an image, which the box shows only as a placeholder' };
  writeAtomic(file, JSON.stringify({ text: a.text, cursor: a.cursor, at: Date.now() }), 0o600);
  return { ok: true, chars: a.text.length };
}

export async function fill(dir, sock, slot, file, server) {
  let d;
  try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { ok: false, why: `the saved draft ${file} is unreadable` }; }
  if (!d || typeof d.text !== 'string' || !d.text) return { ok: false, why: `the saved draft ${file} is empty` };
  let t = draftTarget(dir, sock, slot, server);
  for (let w = 0; !t.spool && w < WAKE_MS; w += 200) { await sleep(200); t = draftTarget(dir, sock, slot, server); }
  if (!t.spool) return { ok: false, why: t.why };
  // Whose words these are is not known any more: a sent message whose Enter was lost is a draft too, and
  // the mark it was pasted with went with the old session. So a refilled box is marked as one.
  if (!markBox(sock, slot, d.text)) return { ok: false, why: `tmux did not answer for '${slot}'` };
  const a = await ask(t.spool, '.fillq', JSON.stringify({ text: d.text, cursor: d.cursor }), '.filled', SAVE_MS);
  if (a.error) return { ok: false, why: a.error };
  if (a.text === d.text) return { ok: true, chars: d.text.length };
  return { ok: false, why: a.why || (a.refusal === 'dialog' ? 'a dialog holds the keys' : 'the box reads back different from the saved draft') };
}

if (isMain(import.meta.url)) {
  const [cmd, dir, sock, slot, a4, a5] = process.argv.slice(2);
  const done = r => {
    if (r.ok) {
      process.stdout.write(`${cmd === 'can' ? 'yes' : r.empty ? 'empty' : `${cmd === 'fill' ? 'restored' : 'saved'} ${r.chars}`}\n`);
      process.exit(0);
    }
    process.stderr.write(`${r.why}\n`); process.exit(1);
  };
  if (!dir || !sock || !slot) { process.stderr.write('usage: draft-relay.mjs can|save|fill <fleet dir> <socket> <session> [<draft file>] [<server pid>]\n'); process.exit(2); }
  if (cmd === 'can') { const t = draftTarget(dir, sock, slot, a4 || undefined); done(t.spool ? { ok: true } : { ok: false, why: t.why }); }
  else if (cmd === 'save' && a4) save(dir, sock, slot, a4, a5 || undefined).then(done);
  else if (cmd === 'fill' && a4) fill(dir, sock, slot, a4, a5 || undefined).then(done);
  else { process.stderr.write('usage: draft-relay.mjs can|save|fill …\n'); process.exit(2); }
}
