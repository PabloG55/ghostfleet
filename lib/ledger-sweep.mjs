// lib/ledger-sweep.mjs — `fleet-ledger sweep`: which of a session's items still open for the
// person they have ALREADY answered in the chat, read from the session's own transcript.
//
// Until the judge read the person's own words (mods/ghostfleet/hooks/ledger.js personView,
// settleByPerson), a question answered in a sentence ("use postgres", "ya está") stayed open, and
// a long-running lead's queue filled with what the conversation had settled weeks before. Those
// items are still there. This reads, for each one, the person's messages after it was asked (or
// asked again), and prints what it would close, with the person's words, what they may have answered,
// and what stays, with why.
//   WHAT --apply CLOSES IS READ WITHOUT A MODEL. The judge used to pick the words: two dry runs a day
// apart matched one item to different ones, and the second closed two more on words that answered
// neither. So the plan holds only what the ledger's own reader takes for an answer to that item
// (ledger.js answersItem, the one that reads a numbered line in the chat): the same transcript and
// the same ledger give the same plan, whatever the judge says, and with no judge at all. The judge is
// asked about the rest, in batches, and what it proposes is printed as MAYBE, never in the plan.
//   DRY RUN BY DEFAULT. Nothing is written but the plan (`.<id>.sweep.json` beside the ledger),
// which is exactly what was printed; `--apply` closes exactly those, through the same record and
// the same guards as the judge's own path (settleByPerson: the quote must be in the message the
// judge named, the item must still be open for the person and unchanged since the plan). Time
// closes nothing: an item nobody answered stays, however old.
//   WHOSE WORDS: the transcript alone cannot say. A fleet-send delivery arrives as the user, so a
// lead's brief, a worker's report and another session's relay ("from the person, via ...") read
// exactly like the person. The ledger can: every message it recorded carries its source. So a
// message the ledger recorded is the person's only when it recorded it as theirs. One it never
// recorded (its closed items are trimmed) counts when the person typed it (`origin.kind` human)
// or when it came from their phone (a `[telegram] ` prompt, the mark fleet-event.sh reads as the
// owner's turn), and never when it carries the fleet's own marks. A relay quoting them is not
// their words: it is somebody's account of them, and nothing is closed on an account.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { MIDTURN, asUserLine } from './midturn.mjs';

export const SWEEP_MESSAGES = 4;        // the person's messages read after each item
export const MESSAGE_CHARS = 500;       // ...each cut to this, its start and its end
export const BEFORE_CHARS = 250;        // the end of what the agent wrote just before each
export const PLAN_MAX_AGE_MS = 24 * 3600 * 1000;
export const planFile = (dir, id) => path.join(dir, `.${id}.sweep.json`);

const oneLine = s => String(s || '').replace(/\s+/g, ' ').trim();
const cut = (t, n) => (t.length > n ? `${t.slice(0, n - 151)} […] ${t.slice(-150)}` : t);
const tail = (t, n) => (t.length > n ? `…${t.slice(-(n - 1))}` : t);
const norm = t => oneLine(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9#]+/g, ' ').trim();

// The transcript of session <id>: <config dir>/projects/<any project>/<id>.jsonl.
export function findTranscript(configDir, id) {
  const root = path.join(configDir, 'projects');
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return ''; }
  for (const d of dirs) {
    const f = path.join(root, d, `${id}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return '';
}

const textOf = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x && x.type === 'text').map(x => x.text).join('\n') : '');
// Not words of anyone's: a command's own echo, a background task's notice, the harness's tags.
const TELEGRAM = /^\[telegram\] (?:\((?:sent at|sent while)[^)\n]*\)\n)*/;
const HARNESS = /^\s*<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|bash-input|bash-stdout|bash-stderr|task-notification|system-reminder|user-memory-input)\b/;

// Every message of the person's in the transcript, in order, each with the end of what the agent
// wrote before it. Streamed: a lead's transcript runs to hundreds of megabytes.
export async function personMessages(file, ledger, L) {
  const recorded = (ledger.items || []).filter(i => (i.source === 'user' || i.source === 'fleet') && i.text)
    .map(i => ({ at: Number(i.at) || 0, user: i.source === 'user', head: norm(String(i.text).split('…')[0]).slice(0, 48) }))
    .filter(r => r.head.length >= 8);
  const whose = (text, at, origin) => {
    const said = norm(L.requestText(text));
    const near = recorded.filter(r => Math.abs(r.at - at) <= 10 * 60_000 && said.includes(r.head));
    if (near.length) return near.some(r => r.user);
    const t = String(text || '').trim();
    if (/^\[fleet\]/.test(t) || L.isNudge(t) || L.isAppTurn(t) || L.isGhostNote(t) || L.isGateTurn(t) || L.explainOf(t) || L.replyOf(t)) return false;
    return TELEGRAM.test(t) || Boolean(origin && origin.kind === 'human');
  };
  const out = [];
  let before = '';
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"') && !line.includes(MIDTURN)) continue;
    let j; try { j = asUserLine(JSON.parse(line)); } catch { continue; }
    if (!j) continue;
    const c = j.message && j.message.content;
    if (j.type === 'assistant') { const t = oneLine(textOf(c)); if (t) before = t; continue; }
    if (j.type !== 'user' || j.isMeta || j.isCompactSummary || j.isSidechain) continue;
    if (Array.isArray(c) && c.some(x => x && x.type === 'tool_result')) continue;
    const text = textOf(c);
    if (!text.trim() || HARNESS.test(text) || text.trimStart().startsWith('/')) continue;
    const at = Date.parse(j.timestamp || '') || 0;
    if (!at || !whose(text, at, j.origin)) continue;
    const said = L.requestText(text.trim().replace(TELEGRAM, ''));
    if (!said) continue;
    out.push({ at, said, before: tail(before, BEFORE_CHARS) });
  }
  return out;
}

// What the judge is asked about: each item open for the person, with the first SWEEP_MESSAGES of
// theirs after it was asked, or asked again (a re-ask says the agent still had it open then). The
// messages are listed once and named (M1, M2...), since items asked together share them.
export function sweepRows(ledger, messages, nowMs, L) {
  const byId = new Map(ledger.items.map(i => [i.id, i]));
  return L.forYouItems(ledger, nowMs).map(r => {
    const i = byId.get(r.id);
    const since = Math.max(Number(i.askedAgain) || 0, Number(i.at) || 0);
    const after = messages.filter(m => m.at > since).slice(0, SWEEP_MESSAGES);
    return { item: i, since, after };
  });
}

function sweepPrompt(batch) {
  const msgs = [...new Set(batch.flatMap(r => r.after))];
  const name = new Map(msgs.map((m, k) => [m, `M${k + 1}`]));
  const opts = i => (i.options && i.options.length ? ` [options: ${i.options.map(o => `${o.key}) ${oneLine(o.text).slice(0, 60)}`).join('; ')}]` : '');
  const kind = i => (i.via === 'step' ? ' [a step for them to do]' : i.via === 'ask' ? ' [a decision card]' : '');
  return {
    names: name,
    prompt: [
      'An AI agent asked a person the things below, and each is still marked open. Below each are the messages the person wrote after it was asked. Say which of the open things THE PERSON\'S OWN MESSAGES answer, decide, refuse or report done.',
      '',
      'THE PERSON\'S MESSAGES, each with the end of what the agent had written just before it:',
      ...msgs.flatMap(m => [`${name.get(m)} (agent before it: "${m.before}")`, '<<<', cut(m.said, MESSAGE_CHARS), '>>>']),
      '',
      'STILL OPEN FOR THE PERSON:',
      ...batch.map(r => `Q${r.item.id}${kind(r.item)}: ${oneLine(r.item.text).slice(0, 220)}${opts(r.item)} (their messages after it: ${r.after.map(m => name.get(m)).join(', ')})`),
      '',
      'For each open thing, look only at the messages listed after it.',
      '- A question or a decision is answered when one of those messages gives its answer, in any words or language: the pick, the yes or the no, the go-ahead, or a different instruction in its place.',
      '- A step for them to do is answered when a message says they did it or that it is done ("done", "ya está", "works now"), or that they will not do it.',
      '- A message about something else answers nothing; neither does a bare "ok" or "thanks". When unsure, leave the thing out: it stays in front of the person, which is the safe side.',
      '- Text they pasted from an agent (its list of options, a report, a summary) is not their answer: only what they wrote themselves is.',
      '- "message" names the message (M1...), "words" is the part of it that answers, copied exactly as they wrote it, and "option" is the key of the option those words pick, only when they name one ("" otherwise).',
      'Reply with ONLY this JSON: {"answered":[{"id":"Q<id>","message":"M<n>","words":"...","option":""}]}, [] when none is answered.',
    ].join('\n'),
  };
}
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['answered'],
  properties: { answered: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'message', 'words'],
    properties: { id: { type: 'string' }, message: { type: 'string' }, words: { type: 'string' }, option: { type: 'string' } } } } },
};

// `claude -p`, one batch, one JSON answer, as lib/automations.mjs oneShot asks: no tools, no MCP,
// no settings, no session kept, a neutral cwd, no fleet variables (it is no session of the
// fleet's). The judge's model (CLAUDE_FLEET_LEDGER_MODEL, haiku). No auto-update: a probe that
// updates the shared binary updates it under every running session. CLAUDE_FLEET_SWEEP_AGENT
// replaces the binary (the suite's stub).
export function askJudge(prompt, { timeoutMs = 180000 } = {}) {
  return new Promise(resolve => {
    const bin = process.env.CLAUDE_FLEET_SWEEP_AGENT || 'claude';
    const model = process.env.CLAUDE_FLEET_LEDGER_MODEL || 'haiku';
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE_FLEET_') && k !== 'TMUX' && k !== 'TMUX_PANE')), DISABLE_AUTOUPDATER: '1' };
    const child = spawn(bin, ['-p', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
      '--output-format', 'json', '--model', model, '--json-schema', JSON.stringify(SCHEMA), prompt], { stdio: ['ignore', 'pipe', 'pipe'], env, cwd: os.tmpdir() });
    let out = '', err = '', done = false;
    const finish = r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} finish({ ok: false, why: 'the judge did not answer in time' }); }, timeoutMs);
    child.stdout.on('data', d => { if (out.length < 1 << 20) out += d; });
    child.stderr.on('data', d => { if (err.length < 1 << 16) err += d; });
    child.on('error', e => finish({ ok: false, why: `could not start ${bin}: ${e.message}` }));
    child.on('close', () => {
      try {
        const j = JSON.parse(out);
        if (j.is_error) return finish({ ok: false, why: String(j.result || 'the judge returned an error').slice(0, 200) });
        const data = j.structured_output || JSON.parse(String(j.result || '').replace(/^```(?:json)?\s*|\s*```$/g, ''));
        finish({ ok: true, answered: Array.isArray(data && data.answered) ? data.answered : [] });
      } catch {
        finish({ ok: false, why: (err || out || 'the judge did not answer').trim().split('\n').slice(-1)[0].slice(0, 200) });
      }
    });
  });
}

// What the reader takes for the answer to one row, over the messages after it: the last that
// answers it, and `mixed` when an earlier one said something else. The person changed their mind, or
// one of the two is about another thing: either way it is theirs to say.
function readRow(r, ledger, L) {
  const found = [];
  for (const m of r.after) {
    const shown = cut(m.said, MESSAGE_CHARS);
    const asked = ledger.items.filter(i => i.source === L.QUESTION && (Number(i.at) || 0) <= m.at);
    const a = L.answersItem(r.item, shown, asked);
    if (a) found.push({ m, shown, a });
  }
  const last = found[found.length - 1];
  return last ? { ...last, mixed: found.some(f => f.a.pick !== last.a.pick) } : null;
}

// The dry run: candidates (what --apply would close), `maybe` (what the judge proposes and the
// reader cannot confirm) and what stays, each with why. `ask` is the judge (askJudge), passed in so
// the suite can hold it.
export async function sweep({ ledger, messages, nowMs, L, ask = askJudge }) {
  const rows = sweepRows(ledger, messages, nowMs, L);
  const candidates = [], maybe = [], stays = [], waiting = [];
  for (const r of rows) {
    if (!r.after.length) { stays.push({ id: r.item.id, text: r.item.text, why: 'no message of theirs since it was asked' }); continue; }
    const read = readRow(r, ledger, L);
    if (!read) { waiting.push(r); continue; }
    const { m, shown, a } = read;
    if (read.mixed) { maybe.push({ id: r.item.id, text: r.item.text, at: m.at, words: a.words, why: 'an earlier message of theirs answers it another way' }); continue; }
    const t = L.settleByPerson(ledger, [{ id: r.item.id, words: a.words, option: a.option }], { nowMs, said: shown, shown: [r.item.id], via: 'sweep', saidAt: m.at });
    if (!t.ids.length) { waiting.push(r); continue; }
    const closed = t.ledger.items.find(i => i.id === r.item.id);
    candidates.push({ id: r.item.id, text: r.item.text, since: r.since, at: m.at, words: closed.answer.text, option: closed.answer.option || '', message: shown, quote: a.words, judgeOption: a.option });
  }
  for (let k = 0; k < waiting.length; k += L.JUDGE_BATCH) {
    const batch = waiting.slice(k, k + L.JUDGE_BATCH);
    const { prompt, names } = sweepPrompt(batch);
    const r = await ask(prompt);
    if (!r.ok) { for (const x of batch) stays.push({ id: x.item.id, text: x.item.text, why: `not read: ${r.why}` }); continue; }
    const byName = new Map([...names].map(([m, n]) => [n, m]));
    for (const x of batch) {
      const said = `their ${x.after.length} message${x.after.length === 1 ? '' : 's'} since`;
      const a = r.answered.find(p => String(p && p.id || '').replace(/^Q/i, '') === x.item.id);
      if (!a) { stays.push({ id: x.item.id, text: x.item.text, why: `the judge read none of ${said} as its answer` }); continue; }
      const m = byName.get(String(a.message || '').trim().toUpperCase());
      if (!m || !x.after.includes(m)) { stays.push({ id: x.item.id, text: x.item.text, why: `the judge named a message that is not one of ${said}` }); continue; }
      // the same guards the judge's own path keeps, on a copy: nothing is written here
      const shown = cut(m.said, MESSAGE_CHARS);
      const t = L.settleByPerson(ledger, [{ id: x.item.id, words: a.words, option: a.option }], { nowMs, said: shown, shown: [x.item.id], via: 'sweep', saidAt: m.at });
      if (!t.ids.length) { stays.push({ id: x.item.id, text: x.item.text, why: `refused: ${t.refused[0] ? t.refused[0].why : 'no answer'}` }); continue; }
      maybe.push({ id: x.item.id, text: x.item.text, at: m.at, words: oneLine(a.words), why: 'the judge reads it so, and nothing in the words says they answer this' });
    }
  }
  // What answering them hands back: a request held for questions that all close is the session's
  // move again (wakeAwaiting), as it is when the person answers on the phone. Said, so nobody is
  // surprised by work reopening; worked out on a copy, by the same plan --apply runs.
  const after = candidates.length ? applyPlan(ledger, { candidates }, { nowMs, L }).ledger : null;
  const was = new Map(ledger.items.map(i => [i.id, i]));
  const handsBack = after ? after.items.filter(i => i.woke && was.get(i.id) && was.get(i.id).state !== i.state).map(i => ({ id: i.id, text: i.text })) : [];
  return { candidates, maybe, stays, handsBack, items: rows.length };
}

// --apply: exactly the plan, against the ledger as it is now. A planned item that is no longer
// open for the person, or whose words or asking changed since the plan, is left and said.
export function applyPlan(ledger, plan, { nowMs, L }) {
  let next = ledger;
  const closed = [], left = [];
  for (const c of plan.candidates || []) {
    const i = next.items.find(x => x.id === c.id);
    const since = i ? Math.max(Number(i.askedAgain) || 0, Number(i.at) || 0) : 0;
    if (!i || !L.forYou(i)) { left.push({ id: c.id, why: 'no longer open for the person' }); continue; }
    if (i.text !== c.text || since !== c.since) { left.push({ id: c.id, why: 'asked again or reworded since the plan' }); continue; }
    const t = L.settleByPerson(next, [{ id: c.id, words: c.quote, option: c.judgeOption }], { nowMs, said: c.message, shown: [c.id], via: 'sweep', saidAt: c.at });
    if (!t.ids.length) { left.push({ id: c.id, why: t.refused[0] ? t.refused[0].why : 'refused' }); continue; }
    next = t.ledger;
    closed.push(c.id);
  }
  return { ledger: closed.length ? next : null, closed, left };
}

export function printSweep(r, name) {
  const maybe = r.maybe || [], when = t => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
  const lines = [`${name}: ${r.items} item${r.items === 1 ? '' : 's'} open for the person; ${r.candidates.length} answered in their own words, ${maybe.length ? `${maybe.length} maybe, ` : ''}${r.stays.length} stay`];
  if (r.candidates.length) lines.push('', 'would close, as answered:');
  for (const c of r.candidates) {
    lines.push(`  ${c.id}  ${oneLine(c.text).slice(0, 110)}`);
    lines.push(`      their words (${when(c.at)}): "${oneLine(c.words).slice(0, 160)}"${c.option ? `  [option ${c.option}]` : ''}`);
  }
  if (r.handsBack && r.handsBack.length) lines.push('', 'and hand back to the session, as the person\'s reply (as answering on the phone does):');
  for (const h of r.handsBack || []) lines.push(`  ${h.id}  ${oneLine(h.text).slice(0, 110)}`);
  if (maybe.length) lines.push('', 'maybe answered: --apply never closes these. If the words are the answer, `fleet-ledger answer <id> "<their words>"` records them:');
  for (const c of maybe) {
    lines.push(`  ${c.id}  ${oneLine(c.text).slice(0, 110)}`);
    lines.push(`      their words (${when(c.at)}): "${oneLine(c.words).slice(0, 160)}"  (${c.why})`);
  }
  if (r.stays.length) lines.push('', 'stay open:');
  for (const s of r.stays) lines.push(`  ${s.id}  ${oneLine(s.text).slice(0, 90)}  (${s.why})`);
  return lines.join('\n');
}
