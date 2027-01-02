// The request ledger's vocabulary, as plain functions: no `$`, no I/O. The LEDGER section
// of register.js uses them; bin/fleet-ledger reads and writes the same file through them,
// and test/run.sh imports this file with node.
//
// <fleet dir>/<session_id>.ledger   (JSON, but deliberately NOT named *.json: eight readers
//                                    glob <fleet dir>/*.json as status records)
//   { v: 1, seq, prompt, window, items: [ { id, text, at, turnId, state, source, ... } ], judge?, judged? }
//
//   judge    the LAST judged turn: what it cost and whether it failed (ledgerSummary reads it)
//   judged   every judged turn since `since`, summed (countJudge): what the judge costs, which
//            the last result alone could never say. fleet-meter --ledger adds these up
//
//   state    open | done | not-done | stale (a promise no judged turn addressed, see STALE_TURNS)
//            | dropped (the agent said it was not a real ask, or the person cancelled it)
//            | waiting (a judged turn said it waits on the PERSON: off the open list and the
//            gate until they speak to it, see waitsOnPersonNote)
//            | expired (stale and untouched for EXPIRE_DAYS, or waiting and untouched for
//              WAITING_EXPIRE_MS when it is not for the person: retired, not open, still
//              listed by `all` and still closable. What is for the person never expires)
//            | carried (its session was stopped and the item went to its lead, see carryItems)
//            | moved (its session went on under another profile's fleet dir, and the item with
//              it: this file is the copy left behind, see adoptLedger)
//            stale and waiting are DORMANT: not open, but a turn that mentions one has it
//            judged again (revisit), so work that finished later still closes it
//   source   user     typed at the prompt (or the phone's bridge), idle or mid-turn; or the
//                     owner's own words a sender that authenticated them handed over
//                     (fleet-send --owner, a handoff `kind: "owner"`: the phone, see deliverySource)
//            fleet    a prompt fleet-send handed to the mod (DELIVERY): a lead's brief
//            promise  a commitment the agent made in a final message ("I'll merge when green")
//            question a question the agent put to the PERSON at the end of a turn, one item per
//                     numbered question (turnQuestions): `n` its number there, `options` its
//                     choices, `answer` { text, at, option? } once they gave one. FOR YOU, below
//   for you  what waits on the person, kept apart from what the agent owes (forYou): an open
//            question, and a request the agent is holding for their pick, files or OK (waiting).
//            Never a `fleet` item, which is owed to the session that sent it, and never a
//            promise, which is the agent's own word. It never expires: it stays until the
//            person answers it or it is dropped (see FOR YOU)
//   plain    { text, at, by? }: what the item is ABOUT, for a person reading it out of the message it
//            came from (WHAT AN ITEM IS ABOUT, below). `by` is who said so: 'judge', 'turn' (quoted
//            from the turn, no model), and absent when the session that asked wrote it
//   explain  { askedAt, at?, text?, lang } on a for-you item: the person asked the session that
//            raised it to explain it in plain words, and what it said (explainPrompt)
//   gated    true once the gate has re-prompted about it: at most once per item, ever
//   answered { at, turnId, reason }: a `fleet` item the judge read as done. It stays OPEN:
//            a brief from the lead is done only with proof (needsProof); the gate asks for
//            that proof once (proofAskedAt, see proofTargets)
//   raised   { at, turnId?, answeredAt? } on a promise over PROMISE_CAP: when the agent was told, in
//            the note a prompt carries, that it is the one to go (raiseTargets). Once per item
//   progress { at, turnId, reason }: a judged turn reported the item's state and said the
//            work goes on elsewhere (a worker, a build, CI) or waits on the person. It stays
//            open, listed and judged, and the gate never names it (gateTargets)
//   queued   typed over a running turn; interrupted: its turn was stopped (Esc). Either may
//            never have reached the model, and the gate asks the transcript first. A resend
//            within RESEND_MS of the stop is folded into the interrupted item (resendOf)
//   repeated how many more times the same words were sent while it was open, each within
//            REPEAT_MS of the last (`repeatedAt`): one ask, not one item per send (repeatOf)
//   replies  [{ at, text, source, asked }]: bare answers to a numbered question the agent asked
//            about it, who sent each and what was asked. A reply from before those two has neither
//   asked    on a `user` item: the numbered question the turn before it ended on, so this whole
//            message is the person's answer to it (ownerAnswers)
//   prompt   the number of the prompt that made it (ledger.prompt counts them); `window` is
//            the first prompt of the latest one, and only items from `window` on are gated.
//            An item from before this field existed has none, and is never gated again
//   carried  { from, sessionId, id, state, source, at, note, branch?, pr? }: on a LEAD's item,
//            the worker it came from when that worker was stopped, what the item was there,
//            and the worker's branch and open PR, when the stop knew them. Its source is
//            `fleet`, so it too is done only with proof (needsProof); the PR merging is that
//            proof (closeLanded)
//   closedBy agent (fleet-ledger close / drop, or ledger_close / ledger_drop, with `proof` or
//            `reason`) | judge (never `done` on a fleet item) | person (/ledger close,
//            fleet-ledger close <id>; `hand` in a file written before) | fleet-stop (its worker's
//            PR had merged, closeMerged) | fleet (a carried item's PR merged, closeLanded)
//   inTurn   true on a `user` item until the end of the turn that answers it (settleTurn): it
//            is judged as any open item, but owed (on the band, the record, the note, the
//            held list) only once it outlives that turn, or TURN_SCOPE_MS (see owed)

// From this folder, never from lib/: a hooks module that imports a file outside the mod's folder
// does not load, and then none of the mod runs (secret-shape.js says how that went).
import { scrubDeep } from './secret-shape.js'
export const LEDGER_VERSION = 1
export const KEEP_ITEMS = 200                 // past this the file drops what is finished (kept)
export const BAND_DAYS = 7                    // older than this drops off the band and the gate
export const EXCERPT = 240                    // a request's text as kept
const DAY_MS = 86_400_000

// WHAT THE LEDGER KEEPS OF A PASTE. The owner's ask is stored verbatim and the prompt hook replays
// it into every later turn as an open item, so a pasted sign-in callback, connect token or key
// outlived the turn it was pasted into, in a file and in every prompt after. Scrubbed on every
// write and again on every read (parseLedger), as lib/audit.mjs does for its log: scrubbing is
// idempotent, so a file written before this existed reads clean without being rewritten.
export const scrubLedger = ledger => scrubDeep(ledger, { marker: 'plain' })

export const ledgerFile = (dir, sessionId) => `${dir}/${sessionId}.ledger`

export const emptyLedger = () => ({ v: LEDGER_VERSION, seq: 0, items: [] })

// A file that is missing, torn or someone else's shape reads as empty, never as a throw. Each
// item is read through `reclassified`, so a file written before FOR YOU says what it holds by
// today's rule, whoever reads it and whether or not it is ever written again.
export function parseLedger(text) {
  try {
    const l = JSON.parse(text)
    if (l && typeof l === 'object' && Array.isArray(l.items)) return scrubLedger({ ...emptyLedger(), ...l, items: awaitsHeld(l.items.filter(i => i && i.id).map(reclassified)) })
  } catch {}
  return emptyLedger()
}

// The switches, from the environment (a settings file's `env` block lands there too).
//   CLAUDE_FLEET_LEDGER=off               the whole feature
//   CLAUDE_FLEET_LEDGER_GATE=off          record and show, never re-prompt
//   CLAUDE_FLEET_LEDGER_PROMISES=show|gate|off   (default show)
export function ledgerConfig(get) {
  const off = v => /^(off|0|false|no)$/i.test(String(v || '').trim())
  const p = String(get('CLAUDE_FLEET_LEDGER_PROMISES') || 'show').trim().toLowerCase()
  return {
    on: !off(get('CLAUDE_FLEET_LEDGER')),
    gate: !off(get('CLAUDE_FLEET_LEDGER_GATE')),
    promises: p === 'gate' || p === 'off' ? p : 'show',
    model: String(get('CLAUDE_FLEET_LEDGER_MODEL') || 'haiku').trim() || 'haiku',
  }
}

const oneLine = s => String(s || '').replace(/\s+/g, ' ').trim()
export const excerpt = (s, n = EXCERPT) => {
  const t = oneLine(s)
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

// What a message asks, in the person's own words. A message is often mostly material: a
// pasted transcript or log with a line of the person's around it. Kept as typed, the item's
// excerpt was the paste's first lines, the person's words were cut off past the excerpt,
// and the judge, shown a pasted draft and a pasted ledger reminder, judged THOSE: measured
// live, "u see what it just did <a pasted turn> its like reminding literally the last
// response" was re-prompted as an open request. So the pastes are set aside (marked, so the
// judge knows something was pasted) and so is any ledger reminder quoted in the text: it is
// this mod's own words, never the person's request. A message that is nothing but a quoted
// reminder is no request at all ('').
//   Each reminder pattern ends on words every form of that reminder has ended on, so a note or
// re-prompt quoted back from before the wording changed is stripped as surely as today's: the
// open-items note on "for an ask this list missed.", the re-prompts on "it will not be asked
// again.)". Change one of those endings and the pattern has to keep the old one too.
const PASTE = /<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content\b[^>]*>|$)/g
const PASTE_TAG = /<\/?pasted_content\b[^>]*>/g
const REMINDER = [
  /(?:The ghostfleet plugin sent a message:\s*)?\[ghostfleet ledger\][\s\S]*?(?:it will not be asked again\.\)|$)/g,
  /This is how Claude Code surfaces a prompt a plugin submits between turns[^\n]*/g,
  /\[ghostfleet ledger: open items\][\s\S]*?(?:for an ask this list missed\.|$)/g,
  /\[ghostfleet ledger: waiting on the person\][\s\S]*?(?:into a summary line\.|$)/g,
  /\[ghostfleet ledger: answered from \/ledger\][\s\S]*?(?:by that list\.|$)/g,
  /\[ghostfleet ledger: from the earlier conversation\][\s\S]*?(?:was closed for you\.|$)/g,
]
const unquote = t => REMINDER.reduce((a, re) => a.replace(re, ' '), t)
// WORDS THAT SAY NOTHING OF THE ANSWER: whom they talk to, a please, a laugh. "1 bro", "dale bro" and
// "yes please" were read as no answer while "1", "dale" and "yes" were. Every reading of an answer
// starts here and nowhere else drops one; what is RECORDED is always their own words, filler and all,
// since "2. call it Buddy" is a name. "thanks" is not here: "ok thanks" only acknowledges.
const FILLER = /(?:,\s*)?(?<![\wáéíóúñ./-])(?:bro|bruh|brother|man(?!\s+pages?\b)|dude|buddy|mate|boss|hermano|amig[oa]|parce|pana|compa|loco|ñaño|mijo|jefe|please|pls|plz|plis|porfa|porfis|por\s?favor|pues|oye|hey|lol|(?:ja){2,}|(?:ha){2,})(?![\wáéíóúñ-]|[./]\w)/gi
const plain = text => String(text || '').replace(FILLER, ' ').replace(/[ \t]+/g, ' ').replace(/^[\s,]+/, '').trim()
export function requestText(text) {
  const pastes = []
  const own = oneLine(unquote(String(text || '').replace(PASTE, m => { pastes.push(m.replace(PASTE_TAG, ' ')); return ' ' })))
  if (!pastes.length) return own
  if (own) return `${own} [+ pasted text]`
  const pasted = oneLine(unquote(pastes.join(' ')))
  return pasted ? `[pasted] ${pasted}` : ''
}

// A request as an item keeps its start AND its end. A paste the composer shows inline carries
// no marker, and the person's own words come after it: measured live, a three-line draft and
// "what do u think" was kept as the draft's opening lines, the judge read the request as
// "write the draft", and an answered question was re-prompted. The start stays the longer
// part (the withdrawn check matches on an item's opening words).
const ITEM_HEAD = 140
export function requestItem(text) {
  const t = requestText(text)
  return t.length > EXCERPT ? `${t.slice(0, ITEM_HEAD - 1)}… ${t.slice(-(EXCERPT - ITEM_HEAD - 1))}` : t
}

// Which submitted prompts are requests, and whose. Only the person's: composer, the phone's
// bridge, and what the engine cannot attest (`unclassified`). This mod's own submits are
// never read here: a fleet-send handoff is recorded by DELIVERY at the turn it started (it
// knows the turn exactly), and the gate's re-prompt must never become an item of its own,
// which would be a loop with extra steps. Everything else (a background task's
// notification, a /loop firing, a peer's message) is not a request somebody is waiting on.
// A slash command is an instruction to the harness, not work for the agent.
export function sourceOf(e) {
  const text = String(e && e.text || '')
  if (!requestText(text) || text.trimStart().startsWith('/') || isNudge(text) || isAppTurn(text) || isGhostNote(text)) return null
  const o = (e && e.origin) || { kind: 'composer' }
  return o.kind === 'composer' || o.kind === 'bridge' || o.kind === 'unclassified' ? 'user' : null
}

// The fleet's own wake-ups, by their words. fleet-send --nudge marks one on the handoff
// (`kind: "nudge"`), and that marker is the first test; this one catches the nudge that came
// without it: one that fell back to the paste and arrived as typed text, and one an older
// fleet-send handed over unmarked. Measured on one lead's week: ten of its fourteen fleet items
// were the same "a worker finished, run fleet-inbox ... no need to reply to it" line, each
// judged, each listed. A message that says it needs no reply is not a request. Both halves,
// so a [fleet] message that relays a question still is one.
// A CONNECTED APP'S TURN IS NOT AN ASK OF THE OWNER'S. The app's server delivers its messages
// with fleet-send --owner, so they read as the owner's own words, and each one became an item:
// the owner's list filled with app traffic, and the step that finishes an MCP sign-in stored its
// callback, one-time code and all, in <session>.ledger (docs/CONNECT.md, "When an MCP server
// needs a sign-in"). Known by the prefix the prompt hook arms the turn on (hooks/fleet-event.sh,
// `[app:<client> <turn>] ` or `[app-auth:<client> <turn>] ` on the first line), spelled the same
// way here, and never by its words: an owner who writes "[app:" in a sentence is still asking.
const APP_TURN = /^\[(app|app-auth):[a-z0-9][a-z0-9_-]{0,63} t_[0-9a-z]{9}[0-9a-f]{16}\] /
export const isAppTurn = text => APP_TURN.test(String(text || ''))

export const isNudge = text => /^\s*\[fleet\]/.test(String(text || '')) && /\bno need to reply\b/i.test(String(text || ''))

// A GHOST'S NOTE IS NOT AN ASK OF THE OWNER'S. When the owner answers a ghost's box, writes it a
// rule or removes a skill in the Ghosts screen, fleet-serve tells the ghost with the owner's own
// fleet_send, so the note arrives marked as the owner's words (`owner`) and each became an item.
// Measured on one ghost in one sitting: every Allow once, Don't and rule request was an ask on
// its list, the ghost spent its turns closing its own instructions, and the gate's re-prompt for
// the one it left open was drawn in its chat as the owner's message. A note is the machine's
// instruction about what the owner already did, and its every word comes from fleet-serve. Known
// by the mark lib/ghosts-model.mjs NOTE_MARK puts first, however it arrived.
export const isGhostNote = text => /^\s*\[ghostfleet:note\] /.test(String(text || ''))

// WHOSE WORDS A DELIVERY CARRIES. A prompt fleet-send handed over is a lead's brief (`fleet`,
// done only with proof, needsProof) unless the sender that wrote the handoff authenticated the
// OWNER and said so (`kind: "owner"`): today the phone's server, whose request carried a token
// a passkey minted (bin/fleet-serve.mjs, through mcp/fleet-dispatch.mjs asOwner). Those are the
// person's own words typed on another keyboard, and under the proof rule each one the agent
// answered in prose stayed open and woke it to prove it had answered: measured, 82 proof
// prompts in 14 days. So they are `user`: split into asks and judged like a typed message.
// The mark is the test, never the wording, and nothing a caller passes can set it: the MCP
// tool has no field for it, and a worker's own fleet-send has to spell out --owner. A nudge
// is no item at all (null), and so is a request to explain an item (EXPLÍCAME below) and a
// ghost's note, whichever mark it was delivered under (isGhostNote).
export const deliverySource = (kind, text = '') => (isGhostNote(text) || kind === 'nudge' || kind === 'explain' || kind === 'app' ? null : kind === 'owner' ? 'user' : 'fleet')

// The asks in one message, each an item of its own, so each can be closed on its own proof.
// A message of three asks kept as one item could only close when all three were done, and
// the agent closing it had to vouch for the two it did not mention. Split only where the
// split is plain: two or more sentences or list lines that each read as an ask (a list line,
// a question, a sentence that opens with a verb of work or a "can you"). A message with
// fewer is one item, exactly as it always was, and so is one with a paste in it (the paste's
// sentences are not the person's asks) or one long enough to be a pasted brief. The cheap
// side of the trade is deliberate: a miss is an ask the agent adds with ledger_add, while a
// false split is an item nobody asked for, which the gate would then re-prompt.
const ASK_VERB = /^(please\b|pls\b|can you|could you|would you|will you|can we|could we|let'?s|make sure|i need you|i want you|we need to|add|fix|build|write|rewrite|update|remove|delete|rename|run|rerun|re-run|test|check|review|merge|push|pull|open|close|create|make|send|show|tell|explain|find|look (at|into)|move|bump|change|refactor|document|deploy|publish|release|draft|summari[sz]e|list|compare|measure|verify|install|set up|clean|revert|commit|ship|wire|port|split|reply|answer|investigate|debug|profile|benchmark|translate|describe|generate|implement|try|shorten|trim|cut|edit|polish|format|lint|simplify|tighten|extend|convert|replace|swap|post|upload|share|save|schedule|plan|design|outline|research|read|search|fetch|download|start|stop|restart|retry|resend|confirm|count)\b/i
const ASK_ANYWHERE = /\b(please|can you|could you|need you to|want you to)\b/i
const LEAD_IN = /^(and|also|then|plus|so|oh and|and also)[, ]+/i
const RULE = /^(do not|don'?t|never|avoid|without|no need)\b/i
const STILL_ASKS = /^(do not|don'?t|never) forget\b/i
const LISTED = /^\s*(\d+[.)]|[-*•])\s+/
const SPLIT_MAX = 4000
const ASKS_MAX = 8
// "1. make the header smaller 2. add a dark theme" typed on ONE line is two lines. Cut only where
// the numbers count up from the one the line opens with, and the next one carries a mark ("2.") or
// goes straight into an answer ("1 yes 2 no"): "1. wait 2 days" is one line. Read here and by
// answerRefs, so the message is the same lines to both.
const RUN_ON = /(?<=\s)\(?(\d{1,3})(?:[.):=]{1,2}(?=\s+\S)|(?=\s+(\S+)))/g
function numberedLines(text) {
  return String(text || '').split('\n').flatMap(line => {
    const head = /^\s*(?:q|#)?\(?(\d{1,3})(?!\d)/i.exec(line)
    if (!head) return [line]
    let n = Number(head[1]), from = 0
    const out = []
    for (const m of line.matchAll(RUN_ON)) {
      if (Number(m[1]) !== n + 1 || (m[2] && !ANSWER_WORD.test(m[2]) && !/^(?:[a-h]|tambi[eé]n|tampoco|too|never|nunca)[.,;)]?$/i.test(m[2]))) continue
      out.push(line.slice(from, m.index).replace(/\s+(?:y|e|and|&)\s*$/i, ''))
      from = m.index
      n++
    }
    return [...out, line.slice(from)]
  })
}
export function requestAsks(text) {
  const raw = String(text || '')
  const whole = requestItem(raw)
  if (!whole) return []
  if (PASTE.test(raw) || raw.length > SPLIT_MAX) { PASTE.lastIndex = 0; return [whole] }
  PASTE.lastIndex = 0
  const own = REMINDER.reduce((a, re) => a.replace(re, ' '), raw)
  let short = 0          // list lines that are an answer and nothing else ("1. yes"): never an ask
  const parts = numberedLines(own).flatMap(line => {
    const listed = LISTED.test(line)
    const answer = listed ? plain(line.replace(LISTED, '')) : ''
    if (answer && answer.length < 6 && saysAnswer(answer)) { short++; return [] }
    return line.replace(LISTED, '').split(/(?<=[.?!])\s+/).map((t, k) => ({ t: oneLine(t), listed: listed && k === 0 }))
  }).filter(x => x.t)
  const asks = []
  for (const { t, listed } of parts) {
    if (t.length < 6 || t.length > 300) continue
    const bare = t.replace(LEAD_IN, '')
    if (RULE.test(bare) && !STILL_ASKS.test(bare)) continue
    if (listed || t.endsWith('?') || STILL_ASKS.test(bare) || ASK_VERB.test(bare) || ASK_ANYWHERE.test(t)) asks.push(excerpt(t))
    if (asks.length >= ASKS_MAX) break
  }
  return asks.length >= 2 || (asks.length && short) ? asks : [whole]
}

// A message, as items: one per ask (requestAsks), all carrying the message's prompt number.
// A message typed idle starts a new window, the one the gate may re-prompt about; one typed
// over a running turn joins the window that turn belongs to, since that turn's end is not
// gated (a queued message has started the next) and the next turn answers both.
// `ids`, when given, is filled with the new items' ids.
// The person's own items (`user`) are made turn-scoped (`inTurn`, see owed), and so is one a
// resend folds into: the stopped turn settled it, and the resend is the same instruction
// handed to a new turn. A brief from the lead is never turn-scoped.
//
// Before any item is made: a bare answer to the agent's own numbered question (`choiceTurn`,
// the turn that asked) is folded into the item that turn was about (foldReply); a resend of a
// message stopped moments ago updates the item the stop left (resendOf); and a waiting item
// the message speaks to is the agent's to act on again (wakeWaiting).
// `made`, when given, is filled with only the items it created (a resend or a reply touches
// one that was there before, and undoing the prompt must not delete it).
export function addPrompt(ledger, { text, at, turnId, source, queued, whole = false, choiceTurn = '', asked = '', about = '', readOnly }, ids = [], made = []) {
  if (isNudge(text) || isAppTurn(text) || isGhostNote(text)) return null
  // A turn whose questions are items of their own (QUESTION) has its answers on record THERE, by the
  // question each one closes (settleQuestions, settleByPerson). The whole list quoted beside a message
  // that closed none of them was an answer nobody gave: "all the acme-web tests are failing", typed
  // next, went to the fleet's memory as the owner's decision on three questions still open.
  if (asked && ledger.items.some(i => i.source === QUESTION && i.turnId === choiceTurn)) asked = ''
  const folded = !queued && choiceTurn ? foldReply(ledger, text, { at, choiceTurn, source, asked }) : null
  if (folded) { ids.push(folded.id); return folded.ledger }
  // A message that is not bare but still the next thing the person said after a numbered question
  // answers it too. Once, on the first of its asks that reads as the answer: the rest of the message
  // is more asks. Past a paragraph it is a new brief that happens to come next, and an owner's
  // decision never decays.
  let answers = !queued && choiceTurn && source === 'user' && requestText(text).length <= ANSWER_MAX ? asked : ''
  const asks = whole ? [requestItem(text)].filter(Boolean) : requestAsks(text)
  if (!asks.length) return null
  const prompt = (Number(ledger.prompt) || 0) + 1
  const window = queued && ledger.window ? ledger.window : prompt
  let next = { ...ledger, prompt, window }
  const inTurn = source === 'user'
  // A lead's brief that asks for no change needs no proof (readOnlyBrief): decided on the whole
  // message, as sent, before any work.
  const ro = source === 'fleet' ? readOnlyOf(text, readOnly) : undefined
  for (const ask of asks) {
    const again = resendOf(next, ask, { at, source })
    if (again) {
      next = {
        ...next,
        items: next.items.map(i => {
          if (i !== again) return i
          const { interrupted, interruptedAt, turnId: _t, queued: _q, inTurn: _m, ...rest } = i
          return {
            ...rest, text: ask, at, ...(turnId ? { turnId } : {}), ...(queued ? { queued: true } : {}), ...(inTurn ? { inTurn } : {}),
            prompt, resent: (Number(i.resent) || 0) + 1,
          }
        }),
      }
      ids.push(again.id)
      continue
    }
    // The same words again while the first copy is open: that item, handed to this turn as a
    // resend is (its `at` stays: the ask is as old as its first send).
    const same = repeatOf(next, ask, { at, source })
    if (same) {
      next = {
        ...next,
        items: next.items.map(i => {
          if (i !== same) return i
          const { interrupted, interruptedAt, turnId: _t, queued: _q, inTurn: _m, ...rest } = i
          return {
            ...rest, ...(turnId ? { turnId } : {}), ...(queued ? { queued: true } : {}), ...(inTurn ? { inTurn } : {}),
            prompt, repeated: (Number(i.repeated) || 0) + 1, repeatedAt: at,
          }
        }),
      }
      ids.push(same.id)
      continue
    }
    const answer = answers && answersQuestion(ask, answers) ? answers : ''
    next = addItem(next, { text: ask, at, turnId, source, queued, prompt, asIs: true, inTurn, asked: answer, about, readOnly: ro })
    if (answer) answers = ''
    ids.push(next.items[next.items.length - 1].id)
    made.push(next.items[next.items.length - 1].id)
  }
  return wakeWaiting(next, text, at, source) || next
}

// THE RESEND OF A STOPPED MESSAGE. The person sends, stops the turn (Esc), and sends the same
// words again, or the same words edited at the end, or extended, seconds later: one message to
// their mind, and it was two items. Measured on one lead's week: three such pairs, 3 to 13
// seconds apart, one identical, one sharing 154 of 159 characters, one the first message with
// a sentence added. `withdrawn` drops the rewound copy, but only at a gate, and only when the
// transcript holds one copy; most of the time both stayed open and both were judged. So a new
// ask within RESEND_MS of an interrupted, still-open item of the same source, whose words are
// the same or nearly (sameWords), IS that item.
export const RESEND_MS = 60_000
export function resendOf(ledger, ask, { at, source }) {
  const near = ledger.items.filter(i => i.state === 'open' && i.interrupted && i.source === source
    && Number(at) - (Number(i.interruptedAt) || Number(i.at) || 0) <= RESEND_MS && sameWords(i.text, ask))
  return near.length ? near[near.length - 1] : null
}
// THE SAME WORDS, SENT AGAIN. Measured over fourteen days of real ledgers in two profiles: 101
// items repeated an earlier item's exact text in the same session, 52 of them a lead's brief,
// in 43 sessions and up to 12 in one. 31 came within ten minutes of the first copy, and each
// was an item of its own: two rows on the band for one ask, each judged, and a proof that
// closed one left the other open. So a new ask whose normalized text EQUALS an open item of
// the same source, within REPEAT_MS of that item's last send, is that item: `repeated` counts
// the extra sends, `repeatedAt` is the last, and the item joins the new prompt's window.
// Exact text, not sameWords: an edited resend is a stopped message (resendOf), and a near
// match from a lead is as likely a second, different brief. Only an OPEN item: words that
// repeat a closed one are asking again. And only inside the window: 54 of the 101 came more
// than an hour apart, a new ask about the same thing, and those stay two items.
export const REPEAT_MS = 10 * 60_000
const normAsk = t => oneLine(t).toLowerCase().replace(/…/g, ' ').replace(/\s+/g, ' ').replace(/[\s.!?]+$/, '').trim()
export function repeatOf(ledger, ask, { at, source }) {
  const want = normAsk(ask)
  if (!want) return null
  const hit = ledger.items.filter(i => i.state === 'open' && i.source === source && normAsk(i.text) === want
    && Number(at) - (Number(i.repeatedAt) || Number(i.at) || 0) <= REPEAT_MS)
  return hit.length ? hit[hit.length - 1] : null
}

// Equal; one the start of the other; or sharing most of their opening; or most of their
// words. An item's text is an excerpt ("head… tail"), so the cut is set aside first.
export function sameWords(a, b) {
  const n = t => oneLine(t).toLowerCase().replace(/…/g, ' ').replace(/\s+/g, ' ').trim()
  const x = n(a), y = n(b)
  if (!x || !y) return false
  if (x === y) return true
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  if (short.length >= 12 && long.startsWith(short)) return true
  let k = 0
  while (k < short.length && short[k] === long[k]) k++
  if (short.length >= 20 && k >= 0.8 * short.length) return true
  const wx = new Set(x.split(/\W+/).filter(Boolean)), wy = new Set(y.split(/\W+/).filter(Boolean))
  const shared = [...wx].filter(w => wy.has(w)).length
  return wx.size + wy.size > 0 && shared >= 4 && shared / new Set([...wx, ...wy]).size >= 0.8
}

// A BARE ANSWER TO THE AGENT'S OWN QUESTION. The agent ends a turn on "1. … 2. … which one?"
// and the person answers "2", "yes 1", "ok go with 2", a version number. Measured: eight such
// replies in one week, each its own item, each judged on its own and read as an ask with no
// subject. It is the item the question was about, answered: folded in as a reply (`replies`,
// which the judge is shown), and a waiting item is the agent's again. Only when the asking
// turn ended on a numbered choice (endsOnChoice, read where the turn is known) and only into
// an item that is still owed: one already closed leaves the reply to be an ask of its own.
const CHOICE_WORD = new Set('yes yeah yep y si sí dale no n ok okay sure go do pick option opt the with both all none first second third one that this'.split(' '))
const CHOICE = /^(?:[#(]?\d+(?:\.\d+)*[).,]?|[a-e][).]?|both|all|none|first|second|third|yes|yeah|yep|y|s[ií]|dale|no|n)$/
export function isBareChoice(text) {
  if (PASTE.test(String(text || ''))) { PASTE.lastIndex = 0; return false }
  PASTE.lastIndex = 0
  const t = plain(requestText(text)).toLowerCase().replace(/[.!]+$/, '')
  if (!t || t.length > 24) return false
  const words = t.split(/[\s,]+/).filter(Boolean)
  return words.length <= 4 && words.some(w => CHOICE.test(w)) && words.every(w => CHOICE.test(w) || CHOICE_WORD.has(w))
}
export function endsOnChoice(answer) {
  const tail = String(answer || '').slice(-800)
  return (tail.match(/^\s*\(?\d+[.)]\s+\S/gm) || []).length >= 2 && tail.includes('?')
}
const OWED = new Set(['open', 'waiting', 'stale'])
const ANSWER_MAX = 500
// Is this message the answer to the question the turn before it ended on? Only then is it recorded as
// the owner's, which never decays, rides every briefing, and which no lead can take back. For a turn
// whose question is no item of its own (addPrompt). It counts when:
//   - it is a bare choice: a number, no, both (isBareChoice), or a yes to what a yes answers (yesTo):
//     "Want me to open the PR?", and never "Which next? 1. … 2. …", which says nothing of which;
//   - its first clause reads as an answer (answerTo): "do it", "yes, and why is it off?", "keep v1";
//   - it picks what the question offered (picksFrom): "ship the migration first", "vamos con la 2".
// OPENING with an answer's word is not enough, and neither is sharing two words with the question.
// Both were, and each of these went on record as the owner's decision on whatever list came before
// it: "all pages need a footer", "si el login falla muestra el error", "ok now add a dark theme", "3
// tests fail in the suite", "no the header is still too big". "ok," before something else is an
// acknowledgement, and a message that does not say which it is stays what it is: a request.
export function answersQuestion(text, asked) {
  const said = plain(requestText(text).replace(/\s*\[\+ pasted text\]$/, ''))
  if (!said || !asked) return false
  // the sentences that ask, not the list over them; a list UNDER the last one is what it offers
  const all = oneLine(asked), end = Math.max(all.lastIndexOf('?'), all.lastIndexOf('？'))
  const q = { text: (all.match(/[^.?!]*[?？]/g) || [all]).join(' '), options: end < 0 ? [] : optionsIn(all.slice(end + 1)).map(o => ({ key: String(o.n), text: o.text })) }
  const onlyYes = t => { while (YES_WORD.test(t)) t = t.replace(YES_WORD, ''); return !t.replace(/^[.!\s]+/, '') }
  const yes = yesSaid(said)
  if ((yes && !yes.all) || onlyYes(said)) return Boolean(yesTo(q))
  if (isBareChoice(text) || yes) return true
  if (picksFrom(said, asked)) return true
  const first = said.split(/[,;](?:\s|$)/).find(c => !ackOnly(c))     // "ok, open it" is its "open it"
  if (!first) return false
  // picksFrom read the numbers: one it turned down ("lo 7 primero", a list's own "1.") names no option
  const a = (!/(?<![\w.])\d{1,2}(?!\w)/.test(first) && answerTo(q, first)) || (!onlyYes(first) && answerTo({ text: q.text }, first))
  return Boolean(a && !a.weak)
}

// A PICK THAT DOES NOT OPEN THE MESSAGE. The rule above missed every real pick in a sample of an
// owner's answers that were not a bare number: they say "vamos con la 2", "make it responsive and
// change it to ToolBox" (the option was "Tool Box"), "not to <A>, to <B> and <C>" (the question
// asked who, and offered <A>), "I think 20 minutes, do a normal half split" (it asked how long, in
// minutes). Each is read off the question itself, so a message about something else has nothing
// to match. Three readings, and only what comes before the message's first question mark, since a
// pick that is followed by a question of its own is still a pick:
//   - an option NUMBER in a short message with no question in it, standing as a pick and not as a
//     count or a list's own mark (pickedNumbers), when the question lists that option or a later one
//     (a question quoted from its tail can lose its first options, and "3." still says there was a 2);
//   - an option NAMED by a word only that option's title uses, spelled loosely: a typo
//     ("rerport"), a Spanish ending ("prendelo" for "Prenderlo"), a dropped space ("ToolBox"), in a
//     clause with nothing else in it: "the exporter page is slow" names one and picks none;
//   - for a who / which / how-long question, a NAME the question offered, or a QUANTITY in the
//     unit it asked in.
// Measured on the owner answers a lead had already sorted by hand: ten of the twelve real
// picks pass, none of the ninety-two that were questions or new asks.
const PICK_SHORT = 80
// What the owner writes when they are asking rather than picking: an opening "q"/"do u"/"cuales",
// a question word anywhere, or the word "question" itself ("una pregunta: ..."). Every message in
// the measured sample that echoed an option's words and was no pick ("cuales son los 4 chats de
// prueba?", "q paso", "do u think <name> will be cheaper?") is one of these.
const ASKING_OPEN = new Set('q que qué what whats wtf how why do does did is are can could should would will crees puedes podemos hay cual cuales cuál cuáles como cómo porque por donde dónde cuando cuándo quien quién tell any has have'.split(' '))
const ASKING = new Set('what whats why how which who when where qué cómo cuál cuáles cuánto cuánta cuántos cuántas dónde cuándo quién quiénes pregunta preguntas question questions'.split(' '))
const OPTION_AT = /(?:^|\s)\(?(\d{1,2})[.)]\s+(?=\S)/g
const PICK_STOP = new Set(('about after again also because before being could every first from have here just keep like make more most much need only other over same should since some still than that their them then there these they this those through until very want what when where which while will with would your yours ' +
  'ahora antes aquí aqui como cómo cuando desde donde dónde este esta está esto estos estas hacer hago para pero porque puede quiero sobre solo sólo también tambien tiene todo todos toda todas tus una unos unas mismo otra otro otros cada entre hasta menos mucho nada nunca poco sigue siempre sería seria cuál cual cuáles cuales quién quien eso esa ese algo algún alguna nuevo nueva recomiendo recomendado recomendada recommend recommended').split(' '))
const pickWords = t => String(t || '').toLowerCase().normalize('NFC').split(/[^a-z0-9áéíóúüñ]+/).filter(Boolean)
const prefixLen = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i }
const oneEdit = (a, b) => {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0, j = 0, d = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++d > 1) return false
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++ }
  }
  return d + (a.length - i) + (b.length - j) <= 1
}
// One word for another, loosely: the same word, the same first five letters, or one letter off.
const sameWord = (w, d) => w === d || (w.length >= 5 && d.length >= 5 && prefixLen(w, d) >= 5) || (w.length >= 6 && d.length >= 6 && oneEdit(w, d))
// The options, as a run that counts up: "arregla los 7. Apenas lo prenda" inside option 1 is not
// an option 7.
function optionsIn(asked) {
  const s = oneLine(asked)
  const at = []
  for (const m of s.matchAll(OPTION_AT)) { const n = Number(m[1]); if (!at.length || n === at[at.length - 1].n + 1) at.push({ n, from: m.index + m[0].length }) }
  return at.map((o, k) => ({ n: o.n, text: s.slice(o.from, k + 1 < at.length ? at[k + 1].from : s.length).replace(/\s*\(?\d{1,2}[.)]\s*$/, '') }))
}
// An option's title: its bold lead when it has one, else its words up to the first stop.
const optionTitle = t => { const b = /^\*\*([^*]+)\*\*/.exec(t); return (b ? b[1] : t.split(/[:.,;(?—]|\s-\s/)[0]).trim() }
const UNIT = [/^(?:min|mins|minute|minutes|minuto|minutos)$/, /^(?:h|hr|hrs|hour|hours|hora|horas)$/, /^(?:day|days|d[ií]a|d[ií]as)$/, /^(?:week|weeks|semana|semanas)$/, /^(?:slide|slides|diapositivas?)$/]
const unitOf = w => UNIT.findIndex(re => re.test(w))
const quantities = t => { const w = pickWords(t), out = new Set(); w.forEach((x, k) => { if (/^\d+$/.test(x) && k + 1 < w.length && unitOf(w[k + 1]) >= 0) out.add(unitOf(w[k + 1])) }); return out }
export function picksFrom(said, asked) {
  const own = oneLine(String(said || '').replace(/^\[pasted\][\s\S]*$/, '').replace(/\s*\[\+ pasted text\]$/, ''))
  if (!own) return ''
  const head = own.split('?')[0].trim()
  if (!head) return ''
  const words = pickWords(head)
  if (ASKING_OPEN.has(words[0]) || words.some(w => ASKING.has(w))) return ''
  const opts = optionsIn(asked)
  // the number: short, asking nothing back, within the options the question listed
  if (opts.length && own.length <= PICK_SHORT && !own.includes('?')) {
    const last = Math.max(...opts.map(o => o.n))
    if (pickedNumbers(own).some(n => n >= 1 && n <= last)) return 'number'
  }
  // the option's own word
  if (opts.length >= 2) {
    const titles = opts.map(o => optionTitle(o.text))
    const tw = titles.map(t => pickWords(t).filter(w => w.length >= 4 && !/^\d+$/.test(w) && !PICK_STOP.has(w)))
    const known = pickWords(asked)
    // The clause with the name in it says nothing else: every other word is the question's, or one a
    // pick is made with. "change it to ToolBox" is about the thing asked ("it"), whatever its verb.
    const clauses = head.split(/[,;.!:](?:\s|$)|\s(?:and|but|y|pero)\s/i).map(c => c.replace(IT_VERB, ' '))
    const only = (c, hit) => pickWords(c).every(w => hit(w) || PICK_STOP.has(w) || saidWith(w) || known.some(d => sameWord(w, d)))
    for (let k = 0; k < tw.length; k++) {
      const own = tw[k].filter(d => !tw.some((other, j) => j !== k && other.some(o => sameWord(o, d))))
      const whole = pickWords(titles[k]).join('')
      const run = pickWords(titles[k]).length >= 2 && whole.length >= 6
      for (const c of clauses) {
        const cw = pickWords(c)
        const hit = own.find(d => cw.some(w => sameWord(w, d)))
        if (hit && only(c, w => sameWord(w, hit))) return `option ${opts[k].n}: ${hit}`
        if (run && cw.includes(whole) && only(c, w => w === whole)) return `option ${opts[k].n}: ${whole}`
      }
    }
  }
  // who / which: a name it offered; how long / how much: a quantity in its unit
  const q = oneLine(asked)
  if (/\b(?:who|whom|which)\b|(?:^|[\s¿])(?:a\s+)?(?:qui[eé]n(?:es)?|cu[aá]l(?:es)?)\b/i.test(q)) {
    const names = new Set()
    for (const m of q.matchAll(/(?<=(^|[^\s])?(\s*))\b([A-ZÁÉÍÓÚÑ][a-záéíóúñ]{2,})\b/g)) {
      const before = q.slice(0, m.index).trimEnd()
      if (!before || /[.?!¿¡*]$/.test(before) || /(?:^|\s)\(?\d{1,2}[.)]$/.test(before)) continue
      const n = m[3].toLowerCase()
      if (!PICK_STOP.has(n)) names.add(n)
    }
    const name = [...names].find(n => words.some(w => sameWord(w, n)))
    if (name) return `name: ${name}`
  }
  if (/\bhow (?:long|much|many)\b|(?:^|[\s¿])cu[aá]nt[oa]s?\b/i.test(q)) {
    const asks = quantities(q)
    if ([...quantities(head)].some(u => asks.has(u))) return 'quantity'
  }
  return ''
}
// The question a numbered choice put, as a reply will need it quoted: the options and the line that
// leads into them, because "2" says nothing without them. From the window endsOnChoice read.
export function askedIn(answer, n = 400) {
  const lines = String(answer || '').slice(-800).split('\n').map(l => l.trim()).filter(Boolean)
  const first = lines.findIndex(l => /^\(?\d+[.)]\s+\S/.test(l))
  if (first < 0) return ''
  return excerpt(lines.slice(Math.max(0, first - 1)).join(' '), n)
}
export function foldReply(ledger, text, { at, choiceTurn, source = '', asked = '' }) {
  if (!choiceTurn || !isBareChoice(text)) return null
  const of = ledger.items.filter(i => i.turnId === choiceTurn && OWED.has(i.state))
  const it = of.filter(i => i.source !== 'promise' && i.source !== QUESTION).pop() || of.filter(i => i.source !== QUESTION).pop()
  // Another agent's "1" is no answer to what the person was asked: that request stays held.
  if (!it || (source === 'fleet' && asksOn(it))) return null
  const reply = { at, text: excerpt(requestText(text), 40), ...(source ? { source } : {}), ...(asked ? { asked } : {}) }
  const items = ledger.items.map(i => (i === it ? { ...answeredBy(reopened(i)), replies: [...(i.replies || []).filter(r => r.at !== at), reply].slice(-3) } : i))
  return { id: it.id, ledger: { ...ledger, items } }
}

// A dormant item back to open, its closing fields cleared. A waiting item loses its progress
// note too: the person has moved, and the note said the move was theirs.
function reopened(i) {
  if (i.state === 'open') return i
  const { closedAt, closedBy, reason, keptOpen, ...rest } = i
  const { progress, ...bare } = rest
  return { ...(i.state === 'waiting' ? bare : rest), state: 'open' }
}

// The person speaks to a waiting item (their message mentions it): it is open again. Two
// shared words are no answer, so a question it was held on stays open and still its own (`awaits`).
// Another agent's message (`source`) does not wake a request held on a question of the person's.
export function wakeWaiting(ledger, text, at, source = 'user') {
  const said = requestText(text)
  const woke = ledger.items.filter(i => i.state === 'waiting' && (source === 'user' || !awaiting(i)) && mentions(i.text, said, { loose: true }))
  if (!woke.length) return null
  return { ...ledger, items: ledger.items.map(i => (woke.includes(i) ? { ...reopened(i), woke: at } : i)) }
}

// A request submitted idle names its turn at that turn's start, which carries its text: every
// item of the newest message with those words that has no turn yet.
export function stampTurn(ledger, text, turnId) {
  const t = String(text || '').trim()
  if (!t) return null
  const asks = new Set([requestItem(t), ...requestAsks(t)])
  const fits = ledger.items.filter(x => x.state === 'open' && !x.turnId && x.source !== 'promise' && asks.has(x.text))
  if (!fits.length) return null
  // An item from before prompts were numbered has none: the first match, as it always was.
  const newest = Math.max(...fits.map(x => Number(x.prompt) || 0))
  const pick = new Set(newest ? fits.filter(x => Number(x.prompt) === newest).map(x => x.id) : [fits[0].id])
  return { ...ledger, items: ledger.items.map(x => (pick.has(x.id) ? { ...x, turnId } : x)) }
}

// `queued`: typed over a running turn. Such a message can still be pulled back out of the
// queue (Up edits it) and never reach the model; see `withdrawn` below.
// `prompt`: the message it came from (addPrompt). `asIs`: the text is already an item's.
export function addItem(ledger, { text, at, turnId, source, queued, prompt, by, asIs, inTurn, asked, about, readOnly }) {
  const seq = (Number(ledger.seq) || 0) + 1
  const words = asIs ? String(text) : source === 'promise' ? excerpt(text) : requestItem(text)
  const item = {
    id: String(seq), text: words, at, ...(turnId ? { turnId } : {}), state: 'open', source,
    ...(queued ? { queued: true } : {}), ...(prompt ? { prompt } : {}), ...(by ? { addedBy: by } : {}),
    ...(inTurn ? { inTurn: true } : {}), ...(asked ? { asked } : {}), ...(about ? { about } : {}), ...(readOnly ? { readOnly } : {}),
  }
  return { ...ledger, seq, items: kept([...ledger.items, item]) }
}
// PAST KEEP_ITEMS THE FILE DROPS WHAT IS OVER, NEVER WHAT IS OWED. The trim took the oldest items
// whatever their state, sparing only what waits on the person, so an ask still open left the file
// with no state change and no reason. A busy lead closes over a hundred items a day: finished
// history alone filled the file in two, and on one ledger 63 ids in a row were gone, at least one
// of them still owed. How many others were open cannot be known, which is the failure.
//   So each group below goes only once the one before it is used up, the oldest first in each:
//   finished   done, dropped, expired; carried and moved, which live on in another ledger
//   stale      a promise nobody took up. After the finished, because a turn that mentions one has
//              it judged again (revisit) and a reply can reopen it (foldReply)
//   not-done   last. Nothing here reopens one, but it is still read as owed: a stopped worker's
//              goes to its lead (carryItems), a moved session's goes with it (adoptLedger)
// Anything else stays, however many: open, waiting (whoever it waits on), and a state this list
// does not know, which counts as unfinished. When those alone pass KEEP_ITEMS, so does the file.
const TRIMMED = [['done', 'dropped', 'expired', 'carried', 'moved'], ['stale'], ['not-done']]
function kept(items) {
  const over = items.length - KEEP_ITEMS
  if (over <= 0) return items
  const gone = new Set(TRIMMED.flatMap(states => items.filter(i => states.includes(i.state))).slice(0, over))
  return items.filter(i => !gone.has(i))
}

const fresh = (i, nowMs) => nowMs - (Number(i.at) || 0) <= BAND_DAYS * DAY_MS
// Every open item, owed or not: what the judge reads and the gate picks from. Never a question
// to the person: that is for them to answer, not work the agent owes (see FOR YOU).
export const openItems = (ledger, nowMs) => ledger.items.filter(i => i.state === 'open' && i.source !== QUESTION && fresh(i, nowMs))

// A PERSON'S REQUEST IS OWED ONLY ONCE IT OUTLIVES ITS TURN. A plain instruction the session
// just carries out is not an open loop, and it was treated as one. Measured over fourteen days
// of real ledgers: of 1,607 items made from the person's own messages, 1,204 (75%) were closed
// before their next message. Each was still counted on the band ("ledger · 1 open"), listed in
// the note every prompt carries, and closed by the agent with `fleet-ledger close` from Bash:
// 3,305 such calls, each a main-model round trip of ~190 output tokens, for work the judge
// would have read as done at the turn's end anyway. The note was injected ~15,800 times.
//   So a `user` item is born `inTurn` (addPrompt) and, while the mark holds, is off the band
// and the record (ledgerSummary), the note (contextNote) and the held list (heldItems). The
// judge still reads it at its turn's end (openItems) and /ledger all still lists it. The end of
// the turn that answers it settles it (settleTurn): done or not-done closes it as always; any
// other verdict, a failed or skipped judge, or a stopped turn drops the mark, and from then on
// it is owed exactly as before, gate included. A mark nothing settled (a crash, a reload, a
// turn that never ended) stops counting after TURN_SCOPE_MS: it fails OPEN, never shut.
export const TURN_SCOPE_MS = 30 * 60_000
export const owed = (i, nowMs) => !i.inTurn || nowMs - (Number(i.at) || 0) >= TURN_SCOPE_MS
const owedItems = (ledger, nowMs) => openItems(ledger, nowMs).filter(i => owed(i, nowMs))

// The marks the end of turn `turnId` settles. `startedAt`: when it started (0 when not known,
// a reload mid-turn: every mark settles, failing open). `movedOn`: a turn has started since
// this one ended.
//   A message typed over a running turn carries THAT turn's id (`queued`). When a turn started
// since, the message is what started it, and it is answered there: its mark waits for that
// turn's end. When none did, the turn folded the message in, and it settles here.
//   Any other mark from before this turn started settles here, so a turn whose own end was
// never judged (a judge busy with an older turn, a reload) leaves nothing marked behind it.
// One made after it started belongs to a turn that has not ended yet.
export function settleTurn(ledger, { turnId, startedAt = 0, movedOn = false }) {
  const due = i => i.inTurn && (i.queued && i.turnId === turnId ? !movedOn : !startedAt || (Number(i.at) || 0) <= startedAt)
  if (!ledger.items.some(due)) return null
  return { ...ledger, items: ledger.items.map(i => { if (!due(i)) return i; const { inTurn, ...rest } = i; return rest }) }
}

// Did the agent close an item of its own in this turn? `closedTurn` says so for the tools,
// which run inside the mod and know the turn. `fleet-ledger close` runs from Bash, outside it,
// and writes no turn: measured, 3,305 closes that way in fourteen days against none through
// the tools, so the turn's own closes were never seen and the judge was called on turns it
// was built to skip. A close with no turn on it counts by its time: at or after the turn began.
export function closedInTurn(ledger, { turnId, startedAt = 0 }) {
  return ledger.items.some(i => i.closedBy === 'agent'
    && (i.closedTurn ? i.closedTurn === turnId : startedAt > 0 && (Number(i.closedAt) || 0) >= startedAt))
}

// What the record and the band say: open requests, open promises, the oldest open of each,
// owed ones only (see owed); and, apart from them, what is for the person (forYouItems).
export function ledgerSummary(ledger, nowMs) {
  const open = owedItems(ledger, nowMs)
  const req = open.filter(i => i.source !== 'promise')
  const prom = open.filter(i => i.source === 'promise')
  const yours = forYouItems(ledger, nowMs)
  const oldest = list => list.length ? { id: list[0].id, text: excerpt(list[0].text, 80), at: list[0].at } : null
  // A failure is shown while something is open: with nothing open it has cost nothing, and
  // a hand-cleared ledger would otherwise go on saying so until the next judged turn.
  const j = req.length || prom.length ? ledger.judge : null
  return {
    open: req.length, promises: prom.length, oldest: oldest(req), oldestPromise: oldest(prom),
    forYou: yours.length, oldestForYou: oldest(yours),
    judgeFailing: j && j.ok === false ? excerpt(j.why, 80) : null,
  }
}

// Is there anything for the judge? Open items, or an answer that sounds like a commitment.
// The regex is only a cheap door in front of the model call, never the decision: it lets a
// turn that promises nothing go by without one.
const PROMISE_WORDS = /\b(I'll|I will|I'm going to|I am going to|next,? I|then I|once .{1,60}(I'll|I will)|when .{1,60}(I'll|I will)|later|after (that|this|CI|the))\b/i
export const soundsLikeAPromise = answer => PROMISE_WORDS.test(String(answer || ''))

// What a turn said: every text block it wrote, in order, one per model step that wrote any.
// `turn.complete`'s `answer` is only the LAST of them, and judged alone it lost the work:
// a turn wrote a post in its first block, ran two commands, and ended "the draft is above",
// and the judge, shown that line with nothing above it, kept the request open and the gate
// re-prompted for a reply the person had just read. `steps` are the texts the turn's steps
// returned; `answer` is the turn's final text, the whole record when the steps were missed
// (the module reloaded mid-turn) and appended when the last step did not end on it.
export function turnBlocks(steps, answer) {
  const blocks = (steps || []).map(s => String(s || '')).filter(s => s.trim())
  const last = String(answer || '')
  if (last.trim() && (!blocks.length || blocks[blocks.length - 1].trim() !== last.trim())) blocks.push(last)
  return blocks
}

// The turn as the judge reads it: each block labelled with its place, and a long turn cut
// from the MIDDLE. The start is where the work tends to be (the draft, the answer) and the
// end is where the turn reports; a tail-only cut drops exactly the half the report points at.
const HEAD_SHARE = 0.4
export function middleCut(s, n) {
  const a = String(s || '')
  if (a.length <= n) return a
  const head = Math.floor(n * HEAD_SHARE)
  const tail = n - head
  return `${a.slice(0, head)}\n[… ${a.length - head - tail} characters from the middle of the turn left out …]\n${a.slice(-tail)}`
}
export function turnText(blocks, n) {
  const list = typeof blocks === 'string' ? [blocks] : blocks || []
  const text = list.length > 1 ? list.map((b, k) => `[block ${k + 1} of ${list.length}]\n${b}`).join('\n\n') : String(list[0] || '')
  return middleCut(text, n)
}

// WHOSE TASK A LINE IS. "by" had two answers, the agent or the person, so a task the turn gave to
// anyone else had to be one of them. Run against the judge's own model on a turn that listed "Sam to
// call Lee today about the renewal", another like it and a bare `suite-hang` beside the one thing it
// did ask of the person, four readings in six put all four in front of them, three of which no
// answer of theirs could close. "other" is the third answer, and parseVerdict keeps nothing of it:
// the same turn then gave the one ask, six in six. The doubt goes the person's way, on purpose: a
// line too many on their list costs a glance, and an ask they never see costs the work.
const OTHERS_RULE = [
  'Something for SOMEONE ELSE is neither: a task whose doer is a named third person ("Sam to call Lee today", "Lee fills in section 2", "Que Sam revise el anexo"), a bare name out of a list (a worker, a branch, a file), or an instruction the agent wrote for another reader (a worker\'s brief, a message to a third person). Mark those "by":"other".',
  'A line that asks the PERSON to do something about someone else ("ask Sam for the signed form", "tell me what Lee said") is "by":"person", and so is one that calls them "the owner", "the user" or by their own name. When you cannot tell who has to act, it is "by":"person".',
  'One thing asked of the PERSON is one line: "I need your approval to go on", under a list that names what to approve, is that line again and not a second one. Keep the line that says what.',
  'A "by":"person" line is one they can ANSWER or a step only THEY can do. A report is neither, so leave it out: how work stands ("CI is running on #12"), what the agent or a worker leans toward ("leans toward not building the export; waits on the docs review"), a name or a title out of a list ("2. Header fix"). A report that ends in a question for them ("leaning toward sqlite, unless you object") is that question.',
]

// The one judge call: which open items the turn addressed, and what it promised. Inputs are
// truncated: item texts to EXCERPT, the turn to ANSWER_CHARS, an earlier turn to EARLIER_CHARS.
// `turn` is the turn's blocks (turnBlocks), or one string for a turn of one block.
export const ANSWER_CHARS = 6000
export const EARLIER_CHARS = 1500
// `forPerson`: what is already open for the person, so a line the turn asks of them again is named
// (`same`) rather than added twice. `relist`: lines asked this turn, for pairing (captureForYou),
// { items: [{ text }], old: [{ id, text }] }. `person`: on a turn the person's own message started,
// that message and what is still open for them (personView), to say which it answers; so are the ones
// taken into it while it ran. `context`: on a
// turn that asks the person something, what to say each ask is about (contextWanted).
export function judgePrompt(items, turn, { promises, earlier = [], openPromises = [], forPerson = [], relist = null, person = null, context = null }) {
  const blocks = typeof turn === 'string' ? [turn] : turn || []
  const tail = turnText(blocks, ANSWER_CHARS)
  const final = blocks.length > 1 ? `the LAST block (${blocks.length} of ${blocks.length})` : 'the message'
  const before = earlier.slice(-2).map(t => turnText(t, EARLIER_CHARS))
  const list = items.length
    ? items.map(i => `${i.id} [${i.source === 'promise' ? 'promise the agent made' : 'request to the agent'}]: ${excerpt(i.text)}${
      i.about ? ` (their answer, by number, to ${excerpt(i.about, 300)})` : ''}${(i.replies || []).map(r => ` (the person answered: "${r.text}")`).join('')}`).join('\n')
    : '(none)'
  return [
    'You audit an AI coding agent. Below are items it owes, and everything it wrote in the turn it just ended.',
    '',
    'ITEMS:',
    list,
    '',
    ...(before.length ? ['EARLIER TURNS (oldest first; an item answered here is answered):', ...before.map(t => `<<<\n${t}\n>>>`), ''] : []),
    `THIS TURN (every text block the agent wrote, in order; its tool calls and their output ran between blocks and are left out; ${final} is how it ended):`,
    '<<<',
    tail,
    '>>>',
    '',
    'For EACH item decide:',
    '- "done": the turn (any block of it) or an earlier turn did it, answered it, or reports it completed. Work written in an earlier block counts: "the draft is above" in the last block refers to a draft in an earlier one.',
    '- "done" also, with reason "reported: waiting on <what>", when the agent did everything the item asks of it and says plainly that only something outside its control remains (a registry or deploy propagating, a review by someone else) with nothing more for the agent to do. Never when what remains is the PERSON\'s answer, pick, files or OK: that is "in-progress" with "waits on the person: <what>", and it stays in front of them until they give it.',
    '- "in-progress": the turn reports THIS item\'s current state and says the work is still going on elsewhere or waits on something, with a step still owed after it. E.g. "dry run done; the build is running in a worker, I\'ll ship it when it lands", "CI is running on the PR", "waiting on your pick between A and B". Work the agent could do now and simply did not is not this: it is "open". When what it waits on is the PERSON (their pick, their files, their action), the reason says so: "waits on the person: <what>".',
    '- "not-done": the agent explicitly says THIS item was not or cannot be done AND gives a reason. A refusal with no reason, or one that does not say which request it means, is "open".',
    '- "open": the turn did not address the item: not mentioned, or only acknowledged ("on it"), or partly done with no word on the rest. E.g. two requests, and the turn only answers the first: the second is "open".',
    'Judge an item by what it asked for NOW: a part it explicitly put off ("not in this reply", "later", "after X") is not owed yet.',
    'An item may open with material the person pasted with no marker (a draft, a log, a transcript) and end with their own words: judge what THOSE words ask. A question ("what do you think?") is "done" once the agent answers it; an answer that ends by offering more or asking something back does not reopen it.',
    'An item is the person\'s own words. "[+ pasted text]" means they also pasted material (a transcript, a log, an earlier reply) as context for those words: the material is not a request of its own, and a "[ghostfleet ledger]" reminder quoted in it is this tool talking, never a request. Judge what the person\'s own words ask; a remark about the paste ("see what it did") asks for the agent to look at it, and is done once the agent has.',
    'An item that only approves, confirms or thanks ("go ahead", "yes", "thanks") asks for no work of its own: it is "done" once the agent acts on what it approved, or if there is nothing to act on. An item that confirms AND asks ("done, now draft the post") is judged by what it asks.',
    ...(promises === 'off'
      ? ['Return "promises": [] always.']
      : [
        `Also list "promises", from ${final} only: things the AGENT says IT WILL DO LATER in this session ("I'll merge once CI is green", "next I'll add the tests"), each as a short imperative phrase of at most 12 words. Only a firm commitment to a specific action: not work it already did, not suggestions for the user, not questions, not offers that wait on the user ("I can do X if you'd like"), not statements about how it will behave in general ("I'll keep responding normally").`,
        'A promise is something the AGENT will do. What it asks the PERSON to do is never a promise: "you run X", "type X", "waiting on you", and every line of a list under "still waiting on you" or "for you to do". List each of those too, as the agent worded what it asks of the person, marked "by":"person".',
        ...OTHERS_RULE,
        ...(forPerson.length
          ? ['ALREADY WAITING ON THE PERSON (one thing asked of them is one item, however it is worded):',
            ...forPerson.map(i => `${i.id}: ${excerpt(i.text, 120)}`),
            'A "by":"person" line that asks one of these again is that item: give its id as "same". So is what an item you judged "in-progress" waits on the person for: give that id as the item\'s "same".',
            'Another PR, project, environment or date is another ask, however alike the words. When unsure, "same" is "".']
          : []),
        'Waiting is never a promise: "I\'ll wait for your reply", "awaiting your answer", "once you decide I\'ll proceed" are the agent waiting on the person. Nor is the follow-through of an item you judged "in-progress" ("I\'ll ship it when the worker lands" for that item): give that item\'s id as "same".',
        ...(openPromises.length
          ? ['ALREADY OPEN PROMISES (one commitment is one promise, however it is worded):',
            ...openPromises.map(i => `${i.id}: ${excerpt(i.text, 120)}`),
            'A promise in this turn that restates one of these (the same follow-up in other words, or narrower or wider) is that promise: give its id as "same". Only a different commitment has "same":"".']
          : []),
        '[] if none.',
      ]),
    '',
    'Also say "waitingOnPerson": true when the turn ENDS by asking the person a question or waiting on their decision or action ("which do you want?", "pick one of A, B, C", "tell me when it is deployed"); false otherwise, and false for an answer that merely closes with an offer ("want me to do more?").',
    ...(relist && relist.items.length && relist.old.length
      ? ['',
        'THE AGENT LISTED AGAIN WHAT WAITS ON THE PERSON. These lines of its newest list match nothing still open word for word:',
        ...relist.items.map((a, k) => `N${k + 1}: ${excerpt(a.text, 160)}`),
        'Still open from its earlier lists:',
        ...relist.old.map(i => `${i.id}: ${excerpt(i.text, 160)}`),
        'Pair each N line with the earlier item it restates (the same thing asked of the person, in other words) in "relisted". A line that asks something different, or the same of another PR, project or environment, is left unpaired; [] if none. The N lines are on their list already: none of them is a promise.']
      : []),
    ...(context ? ['', ...contextSection(context, { promises, held: relist && relist.old.length ? relist.held || 0 : 0 })] : []),
    ...(person && person.items.length ? ['', ...personSection(person)] : []),
    '',
    'Reply with ONLY this JSON, no prose, no code fence:',
    `{"items":[{"id":"<id>","status":"done|in-progress|not-done|open","reason":"<at most 12 words>"${promises !== 'off' && forPerson.length ? ',"same":"<the waiting-on-the-person id it waits on, or empty>"' : ''}${context ? ',"context":"<only when it waits on the person>"' : ''}}],"waitingOnPerson":false,"promises":[${promises === 'off' ? '' : `{"text":"<at most 12 words>","by":"agent|person|other","same":"<open promise, in-progress item or waiting-on-the-person id, or empty>"${context ? ',"context":"<only when by is person>"' : ''}}`}]${
      relist && relist.items.length && relist.old.length ? ',"relisted":[{"new":"N1","old":"<id>"}]' : ''}${
      person && person.items.length ? ',"answered":[{"id":"Q<id>","words":"<the part of the person\'s message that answers it, copied exactly>","option":"<the key of the option those words pick, or empty>"}]' : ''}${
      context && (context.items.length || (relist && relist.held && relist.old.length)) ? ',"contexts":[{"id":"<C or N id>","text":"<its context, or empty>"}]' : ''}}`,
  ].join('\n')
}

// WHAT EACH ASK IS ABOUT, in the judge's own call (see WHAT AN ITEM IS ABOUT): the lines this turn
// asked are `C<id>`, so none reads as an item to judge. Only the turn's words count, and "" is an
// answer: an ask nobody explained falls back to what stands over it and what the person had asked.
export const CONTEXT_WORDS = 45
function contextSection({ items, lang }, { promises, held }) {
  return [
    `CONTEXT. The person reads each thing asked of them on its own, later, without this turn in front of them. For each one listed here write, in ${lang === 'es' ? 'SPANISH' : 'ENGLISH'} and in plain words, at most ${CONTEXT_WORDS} words saying what work it comes from, what is being decided, and what each answer causes:`,
    ...(items.length ? ['- each of these lines, which this turn asked them, in "contexts" by its id:',
      ...items.map(i => `  C${i.id}: ${excerpt(i.text, 200)}${i.options && i.options.length ? ` [options: ${i.options.map(o => `${o.key}) ${excerpt(o.text, 60)}`).join('; ')}]` : ''}`)] : []),
    ...(held ? [`- each line N1${held > 1 ? ` to N${held}` : ''} above, in "contexts" by its N id`] : []),
    ...(promises === 'off' ? [] : ['- each "by":"person" line you put in "promises", as its "context"']),
    '- each item you judge as waiting on the person, as its "context"',
    'Take it ONLY from what THIS TURN says. Never add a reason, an effect, a name or a number it does not state, and never guess one: give only the parts it states, and "" for a line it says nothing about beyond the line itself. Do not repeat the question, and name no commit.',
  ]
}

// WHAT THE PERSON ANSWERED IN THEIR OWN WORDS. A question the agent asked them closed only when
// they answered it by its number, from the queue's buttons, or through `fleet-ledger answer`; the
// same answer written as a sentence in the chat ("use postgres", "ya está, la rotamos") closed
// nothing, and the item sat in their queue for weeks beside the conversation that had settled
// it. So on a turn their own message started, the judge that already reads the turn is also
// shown that message, what the agent had said just before it, and what is still open for them,
// and says which of those the message answers (`answered`). Lines are `Q<id>`, never the
// `<id> [` of the items it judges: an answer is the person's, never a verdict on the agent.
// Only an answer closes one (settleByPerson): never time, never the turn's own work.
function personSection(person) {
  // One message, as it was; several are numbered in the one block, and a question asked between two of
  // them says so.
  const msgs = (person.messages || []).filter(m => person.items.some(i => m.ids.includes(i.id)))
  const many = msgs.length > 1
  const late = i => { const n = msgs.flatMap((m, k) => (m.ids.includes(i.id) ? [] : [k + 1])); return many && n.length ? ` (asked after message ${n.join(', ')}, which cannot answer it)` : '' }
  const befores = many ? msgs.map((m, k) => [k + 1, m.before]).filter(([, b]) => b) : []
  const line = i => `Q${i.id}${i.via === 'step' ? ' [a step for them to do]' : i.via === 'ask' ? ' [a decision card]' : ''}: ${excerpt(i.text, 200)}${
    i.options && i.options.length ? ` [options: ${i.options.map(o => `${o.key}) ${excerpt(o.text, 60)}`).join('; ')}]` : ''}${late(i)}`
  return [
    many ? "THE PERSON'S OWN MESSAGES, which started this turn or came while it ran, oldest first and numbered here:" : "THE PERSON'S OWN MESSAGE, which started this turn or came while it ran:",
    '<<<', many ? msgs.map((m, k) => `(${k + 1}) ${m.said}`).join('\n') : msgs.length ? msgs[0].said : person.said, '>>>',
    ...befores.flatMap(([k, b]) => [`What the agent had said just before message ${k}:`, '<<<', b, '>>>']),
    ...(!many && (msgs.length ? msgs[0].before : person.before) ? ['What the agent had said just before that message (the end of its previous turn, or its last words in this one):', '<<<', msgs.length ? msgs[0].before : person.before, '>>>'] : []),
    'STILL OPEN FOR THE PERSON, asked of them before that message, newest first:',
    ...person.items.map(line),
    'List in "answered" each of these that THE PERSON\'S MESSAGE itself answers, decides, refuses or reports done. Judge by their message alone, never by what the agent did or wrote in this turn.',
    '- A question or a decision is answered when the message gives its answer, in any words or language: the pick, the yes or the no, the go-ahead, or a different instruction in its place ("neither, keep the current store").',
    '- A step for them to do is answered when the message says they did it or that it is done ("done", "ya está", "rotated it", "works now"), or that they will not do it.',
    '- An answer about another pull request, project, environment or date than the question names is not its answer, however alike the words.',
    '- A message about something else answers none of them, and neither does a bare "ok" or "thanks". When unsure, leave the item out: it stays in front of the person, which is the safe side.',
    '- Text they pasted from an agent (its list of options, a report, a summary) is not their answer: only what they wrote themselves is.',
    '- "words" is the part of the message that answers that item, copied exactly as they wrote it. "option" is the key of the option those words pick, only when they name one; "" otherwise.',
    '[] when the message answers none of them.',
  ]
}

// The judge's reply, held to the shape asked for. null when nothing in it has that shape: the
// gate fails OPEN on null (nothing closes, nothing is re-prompted).
//
// A reply cut off by its token budget still carries every item object it finished. Measured
// live: a ledger of 46 open items asked for 46 verdicts in 700 tokens, the reply stopped
// partway through, and dropping the whole reply on its missing brace closed nothing, so the
// backlog only grew and every later turn failed the same way. So the finished objects are
// kept, `partial` says the reply was cut, and an item it never reached is simply not judged.
const ITEM_OBJ = /\{[^{}]*"id"[^{}]*\}/g
const STATUSES = ['done', 'in-progress', 'not-done', 'open']
// THE JUDGE'S "by":"person" LINES, HELD TO ASKING SOMETHING. It filed reports as asks: "leans toward
// not building the export; waits on the docs review", and "2. Header fix", the title of a line that
// said it was running. No answer closes either, so they stayed on the person's list for good. Two
// shapes ask nothing, and only those two are dropped: an ask lost costs more than a line too many.
//   a report   no question, nobody addressed, and every part of it opens by saying how work stands,
//              at least one of them that it is done, going on or leaning. "Blocked: rotate the staging
//              key" asks in its second part, and "waits on the approval" alone may be theirs to give
//   a title    word for word the start of a list line of the turn, before the dash or colon that
//              says how that work stands, when the whole line neither asks nor speaks to them
const TO_THEM = /[?？¿]|\b(?:you|your|yours|the (?:owner|person|user)|t[uú]s?|te|ti|usted|tuy[oa]s?)\b/i
const THEIR_ACT = /\b(?:approv\w+|ok|go-ahead|sign-?off|decisions?|decid\w+|pick|choice|answers?|repl(?:y|ies)|confirm\w*|permission|aprob\w+|aprueb\w+|decisi[oó]n|respuesta|visto bueno|permiso)\b/i
const SUBJECT = String.raw`(?:(?!(?:and|or|if|to|y|o|si|que)\s)[\w#.\x60/'’áéíóúñ-]+\s+){0,6}?`
const STILL = String.raw`(?:(?:still|now|already|currently|todav[ií]a|a[uú]n|ya)\s+)?`
const LEANS = new RegExp(String.raw`^${SUBJECT}${STILL}(?:(?:is|are|was)\s+)?${STILL}(?:leans?|leaning|(?:se\s+)?inclina(?:do|da|n)?)(?![\w-])`, 'i')
const STATE = 'running|in progress|under way|ongoing|building|passing|green|merged|deployed|shipped|landed|finished|done|live|idle|corriendo|en curso|en marcha|en verde|mergead[oa]|desplegad[oa]|terminad[oa]|hech[oa]'
// "live on staging" says how it stands, and "live demo for acme-web" is a thing
const STANDS = new RegExp(String.raw`^(?:${SUBJECT}(?:is|are|was|were|has been|est[aá]n?|qued[oó]|sigue)\s+${STILL}(?:${STATE}|list[oa])(?![\w-])|(?:#\d+\s+)?${STILL}(?:${STATE})(?=\s*$|\s+(?:#?\d+|and|y|on|in|at|by|since|with|now|en|por|desde|con)(?!\w)))`, 'i')
const TO_CHECK = /\b(?:review\w*|revis\w+|merge|mergear|test|try|prob\w+)\b/i
const HOLDS = /^(?:(?:still|and|y)\s+)?(?:waits?|waiting|awaits?|awaiting|blocked|pending|depends?|on hold|paused|espera(?:ndo)?|bloquead[oa]|pendiente|en pausa)(?![\w-])/i
const LIST_HEAD = /^\s*(?:[-*•+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/
export function asksNothing(text, turn = '') {
  const t = oneLine(text).replace(/\*\*|__/g, '').replace(/^\(?\d{1,3}[.)]\s+/, '')
  if (!t || TO_THEM.test(t)) return false
  if (NAMES_ONLY.test(t)) return true
  const parts = t.split(/[;:,.]\s+|\s+[–—-]\s+|\s+(?:and|y)\s+(?=(?:waits?|waiting|espera))/i).map(p => p.trim()).filter(Boolean)
  const says = p => LEANS.test(p) || (STANDS.test(p) && !TO_CHECK.test(p))
  if (parts.some(says) && parts.every(p => says(p) || (HOLDS.test(p) && !THEIR_ACT.test(p)))) return true
  const same = x => normAsk(x) === normAsk(t)
  const lines = String(turn || '').split('\n').map(l => LIST_HEAD.exec(l.replace(/\*\*|__/g, ''))).filter(Boolean).map(m => /^(.*?)(?:\s+[–—-]+\s+|:\s+)(\S.*)$/.exec(m[1])).filter(m => m && same(m[1]))
  return lines.length > 0 && !RULE.test(t) && !ownWork({ text: '' }, t) && lines.every(([line, , rest]) => !TO_THEM.test(line) && !THEIR_ACT.test(line) && (STANDS.test(rest) || LEANS.test(rest) || HOLDS.test(rest)))
}
// `asked`: the ids the person section showed (`Q<id>` there). A cut-off reply answers none of
// them: what the judge never finished saying closes nothing of the person's.
// `turn`: the text the judge read. A context holding a figure that is not in it is dropped (grounded).
export function parseVerdict(text, ids, asked = [], turn = null) {
  const s = String(text || '')
  const a = s.indexOf('{'), b = s.lastIndexOf('}')
  if (a < 0) return null
  let v = null
  if (b > a) try { v = JSON.parse(s.slice(a, b + 1)) } catch {}
  let partial = false
  if (!v || typeof v !== 'object' || !Array.isArray(v.items)) {
    const list = s.indexOf('"items"', a)
    if (list < 0) return null
    const found = []
    for (const m of s.slice(list).matchAll(ITEM_OBJ)) { try { found.push(JSON.parse(m[0])) } catch {} }
    if (!found.length) return null
    // the promises list, when the reply got as far as closing it
    const pm = s.match(/"promises"\s*:\s*(\[[^\]]*\])/)
    let promises = []
    if (pm) try { promises = JSON.parse(pm[1]) } catch {}
    v = { items: found, promises, waitingOnPerson: /"waitingOnPerson"\s*:\s*true/.test(s), contexts: found }
    partial = true
  }
  const known = new Set(ids)
  const about = t => {
    const c = typeof t === 'string' ? excerpt(t, CONTEXT_CHARS) : ''
    return c && (turn === null || grounded(c, turn)) ? { context: c } : {}
  }
  const items = []
  for (const it of v.items) {
    if (!it || !known.has(String(it.id))) continue
    const status = String(it.status || '')
    if (!STATUSES.includes(status)) continue
    items.push({ id: String(it.id), status, reason: excerpt(it.reason, 120), ...(it.same ? { same: String(it.same) } : {}), ...about(it.context) })
  }
  if (partial && !items.length) return null
  // Each promise as { text, same? }: a plain string (the shape before `same`) is a new one, and
  // one the judge says is the PERSON's to do is not a promise at all: it is what the turn asks of
  // them (`forPerson`, FOR YOU), unless it is only the agent waiting for their reply.
  const said = (Array.isArray(v.promises) ? v.promises : []).map(p => (p && typeof p === 'object' ? p : { text: p }))
  // One the judge says is SOMEONE ELSE's (OTHERS_RULE) is neither, and is not kept at all.
  const doer = p => String(p.by || 'agent').toLowerCase()
  const theirs = p => doer(p) === 'person'
  const promises = said.filter(p => !theirs(p) && doer(p) !== 'other')
    .map(p => ({ text: excerpt(p.text, 120), ...(p.same ? { same: String(p.same) } : {}) }))
    .filter(p => p.text && !addressedToPerson(p.text) && !waitsOnPerson(p.text)).slice(0, 3)
  const forPerson = said.filter(theirs)
    .map(p => ({ text: excerpt(p.text, 160), ...(p.same ? { same: String(p.same) } : {}), ...about(p.context) }))
    .filter(p => p.text && !waitsOnPerson(p.text) && !asksNothing(p.text, turn)).slice(0, 8)
  const contexts = (Array.isArray(v.contexts) ? v.contexts : []).filter(p => p && /^[CN]\d+$/i.test(String(p.id ?? '').trim()))
    .map(p => ({ id: String(p.id).trim().toUpperCase(), ...about(p.text) })).filter(p => p.context)
  const relisted = (Array.isArray(v.relisted) ? v.relisted : []).filter(p => p && typeof p === 'object')
    .map(p => ({ new: String(p.new ?? ''), old: String(p.old ?? '') })).filter(p => p.new && p.old)
  const shown = new Set(asked.map(String))
  const answered = partial ? [] : (Array.isArray(v.answered) ? v.answered : []).filter(p => p && typeof p === 'object')
    .map(p => ({ id: String(p.id ?? '').trim().replace(/^Q/i, ''), words: String(p.words ?? '').slice(0, 600), option: String(p.option ?? '').trim().toLowerCase() }))
    .filter(p => shown.has(p.id))
  return { items, promises, forPerson, relisted, answered, waitingOnPerson: v.waitingOnPerson === true, ...(contexts.length ? { contexts } : {}), ...(partial ? { partial: true } : {}) }
}

// The judge asks about at most JUDGE_BATCH items per call, the newest first. One verdict is
// one {"id","status","reason"} object per item. Measured on haiku: 46 items in one call took
// 1,737 output tokens (38 an item) against the 700 the call allowed, so it was cut off.
// Batches of ten took 325-343, and the first batch, the one that also reads promises, 589:
// 84% of 700, too close. So ten a call, and 1,500 tokens each, over twice the worst measured.
// The budget is a ceiling, not a cost: a call is billed for what it writes.
export const JUDGE_BATCH = 10
export const JUDGE_TOKENS = 1500
// ...and room for the contexts, on a turn that asks the person something: CONTEXT_ITEMS lines of
// CONTEXT_WORDS words, over what the verdicts take.
export const CONTEXT_ITEMS = 8
export const CONTEXT_TOKENS = 1200
// Of the newest KEEP_ITEMS, so twenty calls a turn at most. The file's size used to be that bound,
// and unfinished items can pass it (kept); an older one stays open, for the agent or the person.
export function judgeBatches(items, n = JUDGE_BATCH) {
  const newest = [...items].sort((x, y) => (Number(y.at) || 0) - (Number(x.at) || 0) || Number(y.id) - Number(x.id)).slice(0, KEEP_ITEMS)
  const out = []
  for (let k = 0; k < newest.length; k += n) out.push(newest.slice(k, k + n))
  return out
}

// WHAT THE JUDGE COSTS, KEPT AS IT GOES. `judge` holds the last judged turn and nothing else,
// so a fleet's judge spend could not be counted at all: every turn wrote over the one before.
// `judged` adds each turn's calls to running totals in the same file: turns judged, model
// calls, calls that failed open, items judged, and tokens, counted only from calls whose
// result reported `usage` (`reported`), so a host that reports none reads as "not reported"
// rather than as a free judge. Counts only: no text, no item ids. `since` is the first turn
// counted; a ledger from before this field starts at zero, never at a guess.
export function countJudge(totals, { at, calls = 0, failedCalls = 0, items = 0, usage = [] }) {
  const t = totals && typeof totals === 'object' ? totals : {}
  const n = v => Number(v) || 0
  const rep = usage.filter(u => u && typeof u === 'object')
  return {
    since: n(t.since) || at,
    at,
    turns: n(t.turns) + 1,
    calls: n(t.calls) + calls,
    failedCalls: n(t.failedCalls) + failedCalls,
    items: n(t.items) + items,
    reported: n(t.reported) + rep.length,
    inputTokens: n(t.inputTokens) + rep.reduce((k, u) => k + n(u.input_tokens), 0),
    outputTokens: n(t.outputTokens) + rep.reduce((k, u) => k + n(u.output_tokens), 0),
  }
}

// A promise is not gated by default, it is only shown, and one no turn ever addresses would
// stay on the band for the full BAND_DAYS. So a promise the judge was shown and kept open in
// STALE_TURNS judged turns closes as `stale`. Five: a "once CI is green" spans a turn or two
// of other work; five turns that never mention it is a commitment the session has dropped.
export const STALE_TURNS = 5

// One commitment is one promise. Measured live: four open promises were one follow-up in
// four phrasings, added on three consecutive turns ("read the ledgers after the next turns",
// "watch for re-prompt closure in acme-api and acme-web", "check acme-api, acme-web, toolbox
// ledgers after next turns", "read acme-api, acme-web, toolbox ledgers ..."): the judge was
// never told which promises were open, kept the old one open (correctly) and extracted the
// same commitment again in new words, and the only check was exact text. The judge now sees
// the open promises and names the one a phrase restates (`same`); this is the backstop for
// when it does not. Two phrasings are one promise when they share at least two content
// words and those are at least SAME_SHARE of the shorter one's. Verbs of looking are one
// verb, and a plural is its singular. On the four above, any two linked through a third:
// the first and second share only the verb (1 of 4). So a promise keeps the phrasings folded
// into it (`said`, the last SAID_KEPT) and a new one is matched against all of them; and when
// a new phrasing matches two open promises, they were one all along and fold into the older.
export const SAME_SHARE = 0.6
const SAID_KEPT = 4
const STOP = new Set('a an the to of in on at for and or then once when after before with by from it its is be this that these those any all i ill will we me my our up out as so just again'.split(' '))
const LOOK = new Set(['read', 'check', 'watch', 'look', 'review', 'verify', 'inspect', 'monitor', 'confirm', 'see'])
export function promiseWords(text) {
  return new Set(String(text || '').toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9.\-/]+/)
    .map(w => w.replace(/^[.\-/]+|[.\-/]+$/g, ''))
    .filter(w => w && !STOP.has(w))
    .map(w => (LOOK.has(w) ? 'check' : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)))
}
export function samePromise(a, b) {
  const x = promiseWords(a), y = promiseWords(b)
  const shared = [...x].filter(w => y.has(w)).length
  return shared >= 2 && shared / Math.min(x.size, y.size) >= SAME_SHARE
}

// What the agent asks the PERSON to do is not its promise. Measured live: "Run npm login &&
// npm publish" and "Type /reload-plugins between turns" became promises, read off a closing
// "Still waiting on you:" list. The prompt says so; this catches a phrase that names the
// person outright.
export const addressedToPerson = text => /\b(you|your|yourself)\b/i.test(String(text || ''))

// Waiting on the person is not a promise either: "wait for the user's reply" kept on the band
// as something the agent owes is the person's move dressed as the agent's, and it would stay
// open until it went stale. The prompt says so; this catches the phrasings that name no
// "you" for the test above to find ("await the user's answer", "once they decide").
const WAITS = /\b(wait(?:ing)?|await(?:ing)?|hear(?:ing)? back|stand(?:ing)? by)\b(?:(?![.;]).)*\b(user|person|owner|reply|replies|answer|answers|decision|decides?|response|confirm\w*|go-?ahead|approv\w*|input|pick|choice)\b/i
const UPON = /^(once|when|after|if|until) (the )?(user|person|owner|they) (decides?|repl(y|ies)|answers?|confirms?|picks?|chooses?|approves?|responds?)\b/i
export const waitsOnPerson = text => WAITS.test(String(text || '')) || UPON.test(String(text || '').trim())

// At most PROMISE_CAP open promises: past it the oldest goes. Promises are shown, not gated, and
// five is already more than a band row or a person can keep in view.
//   IT IS RAISED BEFORE IT GOES. The sixth closed the oldest on the spot, and nobody was told: on
// one ledger 3 of 14 stale items went that way, one of them still owed. So the promise the cap
// would take is first named to the agent, in the note its prompt carries (contextNote), and marked
// `raised` when that note was delivered (register.js). It goes at the end of a turn that had the
// note and that the judge read as saying nothing of it. Until then it stays open, over the cap.
//   ONCE, and the mark is in the file, so a reload neither forgets it nor raises it again. A turn
// that reports on it or says it again has answered: it stays, out of the cap's count, or each new
// promise would have the agent answer for it again. STALE_TURNS still ends one nobody mentions,
// raised or not, which is what bounds how many can be open past the cap.
//   Counted among the items still fresh, the ones the note can name and the judge reads.
export const PROMISE_CAP = 5
export const RAISE_MAX = 3
const raiseAnswered = i => Math.max(Number(i.raised.answeredAt) || 0, Number(i.progress && i.progress.at) || 0) >= i.raised.at
function overCap(ledger, nowMs) {
  const counted = openItems(ledger, nowMs).filter(i => i.source === 'promise' && !(i.raised && raiseAnswered(i)))
  return counted.slice(0, Math.max(0, counted.length - PROMISE_CAP))
}
export const raiseTargets = (ledger, nowMs) => overCap(ledger, nowMs).filter(i => !i.raised).slice(0, RAISE_MAX)
// `turnId`: the turn the note reached, when it is known to have started. A note on a message typed
// over a running turn has none: it is the next turn's, or is folded into this one, and only a turn
// that starts after it counts.
export function markRaised(ledger, ids, { at, turnId = '' }) {
  const due = i => ids.includes(i.id) && i.state === 'open' && !i.raised
  if (!ledger.items.some(due)) return null
  return { ...ledger, items: ledger.items.map(i => (due(i) ? { ...i, raised: { at, ...(turnId ? { turnId } : {}) } } : i)) }
}

// A BRIEF FROM THE LEAD IS DONE ONLY WITH PROOF. The judge reads a turn's prose and never its
// work, so "done" from it is a reading of what the agent said. For the person's own messages
// and the agent's promises that reading is the backup it was built to be. For a `fleet` item
// it was the fleet's record of work: measured on one fleet, 670 of 1,676 closed items (40%)
// were closed by the judge with no proof, and in one weekend stretch all 33 "done" items
// across 23 workers were, while the lead's own transcript shows nothing merged or spawned in
// that time. It read as days of autonomous work that did not happen. So a fleet item the
// judge reads as done stays OPEN with `answered` on it, and the gate asks the agent once for
// the proof (proofTargets); ledger_close with proof, or the person by hand, closes it. The
// judge may still keep it open, report it in progress, or hold it waiting. Not retroactive:
// an item the judge closed before this keeps its state. An item carried to a lead from a
// stopped worker is `fleet` too, and needs proof the same way (proofTargets says why it is
// never nudged for it).
export const needsProof = i => i.source === 'fleet' && !i.readOnly

// A BRIEF THAT ASKS FOR NO CHANGE IS DONE WHEN IT IS ANSWERED. The proof rule above is right for
// a brief that asks for work, and wrong for one whose whole deliverable is the answer: a
// verifier's PASS, a reviewer's findings, an explanation, a reply to a question, an FYI. Those
// have no commit or PR to cite, so the nudge could only be answered by inventing one or by
// repeating the answer, and the item then sat "[answered, no proof]" for good. Measured on the
// owners' fleets: 535 proof nudges over four months, many of them to verifiers, explainers and
// reviewers; of the 74 nudged briefs still in the current ledgers, a third were a hold, an FYI,
// "stay idle" or a question.
//   `readOnly` on a `fleet` item takes it out of needsProof, so the judge's "done" closes it as
// it closes the person's own words. It is set when the item is made (addPrompt), from:
//   'flag'   the sender said so: fleet-send --read-only, or a session spawned --read-only, whose
//            every brief carries it (bin/fleet-send). A role that cannot change code (a verifier,
//            a gate) sets the same mark. The sender knows; nothing else does as well
//   'brief'  readOnlyBrief below read the brief's own words as asking for no change
// A sender that says the opposite (`--changes`) sets readOnly false, and the words are not read.
// Not retroactive: an item made before this has no mark and needs proof as it always did.
//
// WHY A RULE ON THE WORDS AND NOT THE JUDGE. The judge's "done" is exactly the reading the proof
// rule exists to distrust; letting the same call also decide that no proof is owed hands the
// decision back to it. A rule on the brief is decided before any work, is the same on every
// run, and is measured below on a replayed set. And it leans one way on purpose: a read-only
// brief it misses gets one nudge, as every brief did before, while an implementer brief it took
// for read-only would close on prose with nothing landed, which is the 40% the rule above was
// built against. So a brief is read-only only when it carries a sign that it is (a check, a
// review, an explanation, a question, an FYI or hold) AND no sign of work: no branch or PR to
// open, nothing to commit, push or merge, no work verb in command position. A negated one
// ("never merge", "do not push") is not a sign of work: it is how a verifier's brief is written.
const RO_PASTE = /<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content\b[^>]*>|$)|```[\s\S]*?(?:```|$)/g
const RO_NEGATED = /\b(?:never|not|don'?t|do not|doesn'?t|without|no(?:thing)?(?: need)? to|no)\s+(?:\w+\s+){0,3}?(?:merge|push|commit|change|edit|modify|touch|fix|write|open|create|deploy|release|ship|rebase|install|build|implement|add|remove|delete|run cf-sync)\w*/gi
// Deliverables, wherever they stand: a branch to cut, a PR to open or edit, a commit to make, and
// the go-ahead words a lead uses to set work moving again ("proceed", "go ahead", "carry on":
// that is a brief's continuation, and owes the brief's proof).
const RO_WORK = [
  /\b(?:open|opens|raise|create|file|send|mark)\s+(?:(?:a|the|an|one|another|your|its|their|separate|new|draft|follow-up)\s+){0,3}(?:PR|pull request)s?\b/i,
  /\bPRs?\s+(?:against|onto|into|to)\s+\S+/i,
  /\b(?:draft PR|PR (?:body|description|title)|pr:ready)\b/i,
  /\bbranch\s+(?:off|from)\b/i,
  /\b(?:on|in|cut)\s+(?:a\s+)?(?:new\s+)?branch\b/i,
  /\bBranch:?\s+[\w.-]+\/[\w./-]+/,
  /\b(?:commit|push|merge|rebase|cherry-pick|deploy|ship|publish)\b(?!\w)/i,
  /\b(?:proceed|go ahead|carry on|continue with|keep going|get it done)\b/i,
]
// A work verb in command position: the first word of a sentence, a list line or a clause after
// a colon or dash, or after "please", "then", "and", "also", "now", "to" ("I need you to fix").
// As a noun ("the fix in #12", "review the change") it is not one.
const RO_VERBS = 'fix|implement|build|add|write|rewrite|refactor|rename|remove|delete|change|update|edit|bump|migrate|port|wire|patch|replace|create|make|move|split|land|install|set up|clean up|revert|convert|extend|redo|rework|restore|bring|put|log|prove|start|do|apply|use|drop|rerun|re-run|retry|finish|accept|restart|stop|reseed|seed|configure|set|send|open|close|merge|push|commit|reply to'
const LEAD = '(?:^|[.!?:;,\\n]\\s*|\\s[—–-]\\s*|^\\s*(?:\\d+[.)]|[-*•])\\s+|\\(\\d+\\)\\s*|\\b(?:please|pls|then|and|also|now|so|to|must|should|can you|could you|will you|would you)\\s+)'
const RO_COMMAND = new RegExp(`${LEAD}(?:${RO_VERBS})\\b(?!\\s+not\\b)`, 'im')
// Signs a brief asks for no change. A check or review counts only in command position ("Verify
// #12 ...", "You are the reviewer"): "prove it to the verifier" is an implementer's brief.
const RO_CHECK = new RegExp(`${LEAD}(?:verify|review|audit|double-check|check whether|check if|confirm whether|find out|investigate|look into|measure|explain|describe|summari[sz]e|walk me through|tell me)\\b|\\byou(?: are|'re)\\s+(?:a|an|the)\\s+(?:independent\\s+|read-only\\s+)?(?:verifier|reviewer|auditor|gate)\\b`, 'im')
const RO_SIGNS = [
  RO_CHECK,
  /^\s*read[- ]only\b|\bread[- ]only\s+(?:brief|task|ask|job|review|check|pass|audit|question|session)\b|\b(?:brief|task|ask|job|session) is read[- ]only\b/i,
  /\b(?:no|without)\s+code\s+changes?\b|\bdo not (?:change|edit|modify) (?:any )?(?:code|files|anything)\b/i,
  /^\s*(?:FYI|for your information|heads[- ]up|thanks|thank you|acknowledged|noted)\b/i,
  /\b(?:do no work|run no tools|(?:do not|don'?t|without) (?:run(?:ning)?|us(?:e|ing)|call(?:ing)?) (?:any )?tools|no code\b(?! change)|no (?:new )?task|stay idle|no need to reply|nothing (?:else |more )?(?:for you )?to do|(?:you(?:'re| are)) done for (?:today|now)|don'?t start|do not start|hold off)\b/i,
]
export function readOnlyBrief(text) {
  // The fleet's own words around a question from another agent (bin/fleet-send --reply-to) say how
  // to answer, not what is asked; what is asked is the paragraph after them.
  const t = String(text || '').replace(/^\s*\[fleet\] This request comes from another agent[\s\S]*?\n\s*\n/, '')
    .replace(RO_PASTE, ' ').replace(/\[ghostfleet ledger[\s\S]*$/, ' ').trim()
  if (!t) return false
  // "Nothing for you to do" says no work in words that hold a work verb (`to do`).
  const left = t.replace(RO_NEGATED, ' ').replace(/\bnothing (?:else |more )?(?:for you )?to do\b/gi, ' ')
  if (RO_WORK.some(re => re.test(left)) || RO_COMMAND.test(left)) return false
  // A question: short, and ending on its question mark. A long brief that happens to end on one
  // ("…, ok?") is a brief.
  const question = t.length <= 400 && /\?\s*$/.test(t)
  return question || RO_SIGNS.some(re => re.test(t))
}
// The mark an item is made with: the sender's word first, either way, then the words.
export const readOnlyOf = (text, flag) => (flag === true ? 'flag' : flag === false ? undefined : readOnlyBrief(text) ? 'brief' : undefined)
function answeredOnly(i, v, nowMs, turnId) {
  const { progress, ...rest } = i
  return { ...rest, answered: { at: nowMs, ...(turnId ? { turnId } : {}), ...(v.reason ? { reason: v.reason } : {}) } }
}

// The verdict applied: judged items close, promises join as items of their own. A promise
// the judge says restates an open one (`same`), or that reads as one (samePromise), is that
// promise, never a second; its newer words replace the older ones only when the judge said so.
// An item judged in-progress stays open and carries `progress`, which the gate reads: it is
// being worked, and naming it again only gets the same report back. A promise whose words
// are the follow-through of such an item ("ship it when the worker lands") is that item.
// `relist`: this call was shown the turn's held list (the first batch); `forPerson`: the turn was
// the person's, not a lead's brief, whose asks are the lead's to answer. `person`: this call was
// shown the person's message (personView); what it answered is settled FIRST, so a request the
// answer hands back (wakeAwaiting) is the one this verdict then judges, and never one it closed.
// `startedAt`: when the turn started, 0 when not known: which promises it was told of (PROMISE_CAP).
export function applyVerdict(ledger, verdict, { nowMs, turnId, startedAt = 0, promises, relist = false, forPerson = true, person = null }) {
  const by = new Map(verdict.items.map(i => [i.id, i]))
  // Each message against the questions asked before it, the newest first: a quote out of an older one
  // cannot close what was asked after it.
  const answers = (person && verdict.answered) || []
  const messages = !answers.length ? [] : person.messages || [{ said: person.said, ids: person.items.map(i => i.id) }]
  const base = [...messages].reverse().reduce((l, m) => settleByPerson(l, answers, { nowMs, said: m.said, shown: m.ids, projects: person.projects }).ledger, ledger)
  const asked = new Set(base.items.filter(forYou).map(i => i.id))
  let next = {
    ...base,
    items: base.items.map(i => {
      const v = by.get(i.id)
      if (!v) return i
      if ((i.state === 'waiting' || i.state === 'open') && asksOn(i) && i.awaits.some(id => asked.has(String(id)))) return stillHeld(i, v, nowMs, turnId)
      if (DORMANT.has(i.state)) return revisited(i, v, nowMs, turnId)
      if (i.state !== 'open') return i
      // Not a turn that ignored it: its count towards going stale starts again. Measured: a
      // promise reported on ("#12 merged; #13 awaiting") went stale five turns later on the
      // count it had before the report, and from stale nothing could close it.
      if (v.status === 'in-progress') {
        const { keptOpen, answered, ...rest } = i
        const progress = { at: nowMs, ...(turnId ? { turnId } : {}), ...(v.reason ? { reason: v.reason } : {}) }
        return waitsOnPersonNote(v.reason) ? { ...rest, state: 'waiting', progress } : { ...rest, progress }
      }
      if (v.status === 'open') {
        if (i.source !== 'promise') return i
        const kept = (Number(i.keptOpen) || 0) + 1
        return kept < STALE_TURNS ? { ...i, keptOpen: kept }
          : { ...i, keptOpen: kept, state: 'stale', closedAt: nowMs, closedBy: 'judge', reason: `no turn addressed it in ${kept} judged turns` }
      }
      if (v.status === 'done' && waitsOnPersonNote(v.reason)) return heldForPerson(i, v, nowMs, turnId)
      if (v.status === 'done' && answerMissing(v.reason)) return notAnswered(i, v, nowMs, turnId)
      if (v.status === 'done' && needsProof(i)) return answeredOnly(i, v, nowMs, turnId)
      return { ...i, state: v.status, closedAt: nowMs, closedBy: 'judge', ...(v.reason ? { reason: v.reason } : {}) }
    }),
  }
  // The judge's half of FOR YOU (captureForYou): what each ask is about, then the list it was shown to
  // pair, then what it read as asked of the person, then each held request's step, maybe one of those.
  if (forPerson) next = giveContexts(next, verdict.contexts, { at: nowMs, turnId })
  if (relist && next.relist && next.relist.turnId === turnId) next = resolveRelist(next, verdict.relisted, { at: nowMs })
  if (forPerson && promises !== 'off') next = personAsks(next, verdict.forPerson, { at: nowMs, turnId })
  next = linkSteps(next, turnId, nowMs, new Map(verdict.items.filter(i => i.context).map(i => [i.id, i.context])), new Map(verdict.items.filter(i => i.same).map(i => [i.id, i.same])))
  const openP = () => next.items.filter(i => i.source === 'promise' && i.state === 'open')
  const close = (ids, reason) => {
    next = { ...next, items: next.items.map(i => (ids.includes(i.id) ? { ...i, state: 'stale', closedAt: nowMs, closedBy: 'judge', reason } : i)) }
  }
  // Only what THIS call was shown and read as not addressed: with more than one batch, the oldest
  // promise is in a later one, and the first must not close what nobody has judged yet.
  const told = r => (turnId && r.turnId === turnId) || startedAt >= r.at
  const closeRaised = () => {
    const due = overCap(next, nowMs).filter(i => i.raised && told(i.raised) && (by.get(i.id) || {}).status === 'open')
    if (due.length) close(due.map(i => i.id), `over the cap of ${PROMISE_CAP} open promises: raised to the agent, and a turn ended without an answer`)
    return next
  }
  if (promises === 'off') return closeRaised()
  const saidAgain = i => (i.raised ? { raised: { ...i.raised, answeredAt: nowMs } } : {})
  const working = next.items.filter(i => i.state === 'open' && i.source !== 'promise' && i.progress)
  for (const p of verdict.promises) {
    if (p.same && working.some(i => i.id === p.same)) continue
    if (working.some(i => samePromise(i.text, p.text))) continue
    const named = p.same && openP().find(i => i.id === p.same)
    if (named) {
      next = { ...next, items: next.items.map(i => (i === named ? { ...i, text: excerpt(p.text), ...saidAgain(i) } : i)) }
      continue
    }
    const said = i => [i.text, ...(i.said || [])]
    const like = openP().filter(i => said(i).some(t => t.toLowerCase() === p.text.toLowerCase() || samePromise(t, p.text)))
    if (like.length) {
      // The oldest keeps the commitment, and every phrasing of it; the others it bridges were
      // the same one all along.
      const keep = like[0]
      const words = [...new Set([...(keep.said || []), ...like.slice(1).flatMap(said), p.text])].filter(t => t !== keep.text).slice(-SAID_KEPT)
      next = { ...next, items: next.items.map(i => (i.id === keep.id ? { ...i, said: words, ...saidAgain(i) } : i)) }
      if (like.length > 1) close(like.slice(1).map(i => i.id), `same as promise ${keep.id}`)
      continue
    }
    next = addItem(next, { text: p.text, at: nowMs, turnId, source: 'promise', prompt: Number(next.prompt) || 0 })
  }
  return closeRaised()
}

// DORMANT ITEMS STAY JUDGEABLE. `stale` was a dead end: the judge reads only open items, so a
// promise that went stale was never judged again, and work that visibly finished later left it
// stale for good. Measured on one lead's week: 23 stale promises, among them a "merge and
// deploy #12 and #13 when CI passes" whose last note was "#12 merged; #13 awaiting", with both
// merged a few turns on. Twenty of the 23 had gone stale over PROMISE_CAP, not over a count of
// turns. So a stale or waiting item a turn MENTIONS (mentions) is shown to the judge with the
// open ones, at most JUDGE_BATCH of them, newest first; one nobody mentions costs nothing.
// A stale item untouched for EXPIRE_DAYS is retired (expireDormant): `expired`, never open,
// never revisited.
//
// A WAITING ITEM EXPIRED TOO, after WAITING_EXPIRE_MS untouched; today only one the person does
// not hold up does (a lead's brief held on its sender: see FOR YOU, heldOnPerson). It was the person's and waited
// as long as the band kept it, a week, and the person's queue filled with what they had already
// moved past. Measured: of 35 waiting items within 7 days, 34 were over a day old and 27 had
// three or more messages from the person since, among them a question a later PR had settled,
// "open the app to load the new version", and promises tied to a clock time long gone. They
// stayed because a reply like "1 a" or "yes" shares too few words to wake one (mentions). One
// day: a question put to the person at night is still in front of them the next morning, and
// one they have not answered in a day of talking to the session is one they have moved past.
// Off heldItems (the phone's queue, the status note) the moment it is a day old, and written
// as `expired` at the next judged turn; still in `/ledger all`, still closable. That retired
// decisions nobody had made: a question unanswered for a day is not a question answered, and
// the person's queue cannot drop what they were asked. So what is for the person stays until
// they answer it (by number now, answerRefs) or drop it, and the queue shows each with its own
// answer controls instead of a day's worth of guesses. And a turn the
// person's own message started shows the judge their waiting items, word match or not
// (revisitTurn), so the reply the words could not tie to its item still closes it.
//
// WAITING ON THE PERSON. A turn that reports an item in progress because it waits on the
// person ("the assembly waits on the user taking the screenshots") left it open, listed, in the prompt's
// note, and named in reminders the agent could only answer with the same report. Such an item
// is `waiting`: off every open count and the gate, until the person's message mentions it
// (wakeWaiting) or answers the question about it (foldReply).
export const DORMANT = new Set(['stale', 'waiting'])
export const EXPIRE_DAYS = 3
export const WAITING_EXPIRE_MS = 24 * 3_600_000
const PERSON = String.raw`(?:you\b|your\b|the\s+(?:user|person|owner|human)\b|(?:user|person|owner|human)\b)`
const WAITS_NOTE = [
  new RegExp(String.raw`\b(?:wait(?:s|ing|ed)?|await(?:s|ing|ed)?|blocked|depend(?:s|ing|ent)?|pending)\s+(?:on|for|upon)\s+${PERSON}`, 'i'),
  new RegExp(String.raw`\bawait(?:s|ing)?\s+${PERSON}`, 'i'),
  /\b(?:the\s+)?(?:user|person|owner)\s+(?:must|has to|needs to)\b/i,
]
export const waitsOnPersonNote = reason => WAITS_NOTE.some(re => re.test(String(reason || '')))

// A "DONE" THAT SAYS THE ANSWER IS STILL MISSING. "Owner answer still needed" closed, twelve seconds
// after it was asked, the item that said what the owner had been asked: WAITS_NOTE knows "waits on the
// person" and not that. Here the thing missing is named (an answer, an approval, an OK) as theirs, or
// as nobody's in particular. Somebody else's ("App Store approval", "approval from the registry") is
// what a done may still wait on, and "no approval needed" is missing nothing.
//   Asked of a "done" only. An open item in progress that "waits for approval" closes on nothing.
const GIVEN = String.raw`(?:answers?|approvals?|ok(?:ay)?|go[-\s]?ahead|sign-?off|decisions?|confirmation|permission|reply|response)`
const PERSONS = String.raw`(?:your|their|you|them|(?:the\s+)?(?:user|person|owner|human)(?:['’]s)?)`
// "the person's written approval": a word or two after the possessive, which has already said whose it is
const OWN = String.raw`(?:(?:user|person|owner|human)['’]s|your)\s+(?!(?:no|not)\b)[\w-]+(?:\s+[\w-]+)?`
// "the" is a word of its own here, not PERSONS' "the owner": read both ways, each one doubles the work
const WHOSE = String.raw`(?:(?:the|an?|any|final|explicit|written|your|their|you|them|(?:user|person|owner|human)(?:['’]s)?)\s+){0,6}(?:${OWN}\s+)??`
// what may follow it: the end of the clause, what it is for, or the person it is to come from
const REST = String.raw`(?=\s*(?:$|[;:,.()]|(?:before|to|and|but|or|on|for|of|still|yet|now)\b|(?:from|by)\s+${PERSONS}\b))`
// whose it is or what it is about, said after it: "from the owner", "for the restart"; never "from the
// registry", which makes it somebody else's
const FROM = String.raw`(?:from|of|by)\s+${PERSONS}(?![\w-])`
const ABOUT = String.raw`(?:to|for|on|about)(?:\s+(?!(?:from|of|by|is|are|was|were|has|have|not|no|still)\b)[\w#/'’-]+){1,6}?`
const SAID = String.raw`(?:\s+(?:${FROM}|${ABOUT})){0,2}`
const CLAUSE = String.raw`(?:^|[;:,.]\s*|\b(?:but|and|with|only)\s+)`
const DADO = String.raw`(?:respuesta|aprobaci[oó]n|visto bueno|ok|decisi[oó]n|confirmaci[oó]n|permiso)(?!\s+del?\s+(?!(?:dueñ|usuari|la persona|ti\b)))(?![\wáéíóúñ])`
// "not", "was never", "still hasn't"
const AUX = String.raw`(?:is|are|was|were|has|have|had|did)`
const UNDONE = String.raw`(?:still\s+)?(?:(?:${AUX}\s+)?(?:still\s+)?(?:not|never)|${AUX}n['’]t)(?:\s+(?:yet|still))?`
const CAME = String.raw`(?:(?:come|came|arrived?)(?:\s+(?:in|back))?|(?:been\s+)?(?:given|received|granted|obtained))`
const WHO = String.raw`(?<!\b(?:when|whenever|if|while|unless)\s+(?:the\s+)?)\b(?:you|user|person|owner|human)`
// what they have not done; "cards the user never approved are hidden" is what was built
const ANSWERS = String.raw`(?:(?:(?:answer|approv|repl[iy]|confirm|decid|respond)\w*|signed\s+off)|(?:giv(?:e|en)|gave)\s+${WHOSE}${GIVEN})(?![\w-])(?!\s+(?:is|are|was|were|now|stays?)\b)`
const SETTLED = String.raw`(?:approved|answered|confirmed|decided)`
const MISSING = [
  // "owner answer still needed", "asked; approval is pending", "approval from the owner is still missing",
  // "approval not yet given", "the answer has not come"
  String.raw`${CLAUSE}${WHOSE}${GIVEN}${SAID}\s+(?:(?:is|are)\s+)?(?:(?:still\s+)?(?:needed|missing|required|pending|outstanding|awaited|owed))${REST}`,
  String.raw`${CLAUSE}${WHOSE}${GIVEN}${SAID}\s+remains\s+(?:needed|missing|required|pending|outstanding)${REST}`,
  // "owner answer not received", "approval was never given", "the answer has not come", "is not there yet", "is yet to come"
  String.raw`${CLAUSE}${WHOSE}${GIVEN}${SAID}\s+(?:${UNDONE}\s+${CAME}|(?:${AUX}\s+)?(?:yet|still)\s+to\s+(?:come|arrive|be\s+(?:given|received)))${REST}`,
  String.raw`${CLAUSE}${WHOSE}${GIVEN}${SAID}\s+(?=(?:\S+\s+){0,4}(?:yet|still)\b)${UNDONE}\s+(?:in|there|here)${REST}`,
  // "not approved yet by the owner", "not yet answered"; not "not yet approved by the registry"
  String.raw`\b(?:not\s+yet\s+${SETTLED}|(?:not|n['’]t)\s+(?:been\s+)?${SETTLED}\s+yet|still\s+(?:not\s+${SETTLED}|unanswered|unapproved))(?=\s*(?:$|[;:,.()]|(?:and|but|so)\b|by\s+${PERSONS}(?![\w-])))`,
  String.raw`\bnot\s+(?:been\s+)?${SETTLED}\s+by\s+${PERSONS}(?![\w-])`,
  // "waiting on approval", "pending approval"
  String.raw`(?<!\b(?:not|never|no longer)\s+)\b(?:(?:waits?|waiting|pending|blocked)\s+(?:(?:on|for|upon)\s+)?|await(?:s|ing)\s+)${WHOSE}${GIVEN}${REST}`,
  // "needs the owner's OK", "still needs approval"; not "delete now requires confirmation", which is what was built
  String.raw`(?:${CLAUSE}(?:still\s+)?|\bstill\s+)(?:needs?|requires?|lacks?|missing):?\s+${WHOSE}${GIVEN}${REST}`,
  // "still no approval"; "no answer yet", "no answer from the owner"
  String.raw`\bstill\s+no\s+${WHOSE}${GIVEN}${REST}`,
  String.raw`\bno\s+${WHOSE}${GIVEN}\s+(?:yet|so far|(?:(?:was|has\s+been)\s+)?(?:given|received)|(?:has\s+)?(?:came|come|arrived)|from\s+${PERSONS})(?![\w-])`,
  // "the person has not answered", "never answered", "has yet to answer"
  String.raw`${WHO}\s+(?:${UNDONE}|(?:${AUX}\s+)?yet\s+to)\s+${ANSWERS}`,
  String.raw`${WHO}\s+(?:gave|has\s+given)\s+no\s+${GIVEN}(?![\w-])`,
  // "the owner still needs to approve", whatever it is they still have to do, as WAITS_NOTE reads "needs to"
  String.raw`${WHO}\s+(?:still\s+(?:must|(?:has|have|needs?)\s+to)|must\s+still|(?:has|have|needs?)\s+(?:still\s+to|to\s+still))(?![\w-])`,
  // "falta la aprobación", "esperando respuesta"
  String.raw`(?<![\wáéíóúñ])(?:falta|(?:espera(?:ndo)?|pendiente)(?:\s+(?:de|por))?)\s+(?:(?:la|el|tu|su|una?)\s+)?${DADO}`,
  // "el dueño no ha respondido", "la persona todavía tiene que aprobar"
  String.raw`(?<![\wáéíóúñ])(?:dueñ[oa]|usuari[oa]|persona)\s+(?:(?:a[uú]n|todav[ií]a)\s+)?(?:(?:no|nunca)\s+(?:(?:ha|dio)\s+)?|tiene\s+que\s+|debe\s+)(?:(?:respond|contest|aprob|aprueb|confirm|decid)|(?:dado\s+)?(?:la|el|su)\s+${DADO})`,
].map(re => new RegExp(re, 'i'))
export const answerMissing = reason => MISSING.some(re => re.test(oneLine(reason)))

// Does `text` speak to the item? Content words, with plural and tense set aside ("merged" is
// "merge"). Loose (the person's own message): two shared words. Strict (a whole turn, which
// shares two words with nearly anything): a shared number such as a PR's, or half the item.
const stem = w => (w.length > 4 ? w.replace(/(?:ing|ed|es|e|s)$/, '') : w)
const mentionWords = t => new Set([...promiseWords(t)].map(stem).filter(w => w.length >= 2))
export function mentions(itemText, text, { loose = false } = {}) {
  const x = mentionWords(itemText)
  if (!x.size) return false
  const y = mentionWords(text)
  const shared = [...x].filter(w => y.has(w))
  if (shared.length < 2) return false
  return loose || shared.some(w => /\d/.test(w)) || shared.length >= 0.5 * x.size
}
const lastTouch = i => {
  const t = [i.at, i.progress && i.progress.at, i.woke].filter(x => typeof x === 'number')
  return t.length ? Math.max(...t) : 0
}
const waitedOut = (i, nowMs) => i.state === 'waiting' && !heldOnPerson(i) && nowMs - lastTouch(i) > WAITING_EXPIRE_MS
const pastDue = (i, nowMs) => (i.state === 'stale' && nowMs - lastTouch(i) > EXPIRE_DAYS * DAY_MS) || waitedOut(i, nowMs)
export function revisit(ledger, nowMs, text, n = JUDGE_BATCH) {
  const t = String(text || '')
  if (!t.trim()) return []
  return ledger.items.filter(i => DORMANT.has(i.state) && fresh(i, nowMs) && !pastDue(i, nowMs) && mentions(i.text, t))
    .sort((a, b) => Number(b.id) - Number(a.id)).slice(0, n)
}
// What a turn's judge is shown beside the open items: the dormant ones its text mentions
// (revisit), and on a turn the PERSON's own message started (`person`: typed, or delivered as
// the owner's, never a nudge, a gate's re-prompt or a lead's brief) every waiting item not past
// due (one waiting on the person never is; one waiting on anyone else is after a day), newest
// first, at most JUDGE_BATCH, mentioned or not. The person moved; the
// judge reads whether the turn did what they waited for (done closes it, in progress reopens
// it: revisited), and one it did not address stays waiting.
export function revisitTurn(ledger, nowMs, text, { person = false } = {}) {
  const back = revisit(ledger, nowMs, text)
  if (!person) return back
  const waiting = ledger.items.filter(i => i.state === 'waiting' && fresh(i, nowMs) && !pastDue(i, nowMs) && !back.includes(i))
    .sort((a, b) => Number(b.id) - Number(a.id)).slice(0, JUDGE_BATCH)
  return [...back, ...waiting]
}
export function expireDormant(ledger, nowMs) {
  const old = ledger.items.filter(i => pastDue(i, nowMs))
  if (!old.length) return null
  const why = i => (i.state === 'waiting' ? `waiting on the person, untouched for ${WAITING_EXPIRE_MS / 3_600_000} hours` : `stale, untouched for ${EXPIRE_DAYS} days`)
  return {
    ...ledger,
    items: ledger.items.map(i => (old.includes(i) ? { ...i, state: 'expired', expiredAt: nowMs, reason: why(i) } : i)),
  }
}
// A verdict on a dormant item: done and not-done close it; in progress reopens it, or keeps it
// waiting when what it waits on is still the person; "open" leaves it where it was.
function revisited(i, v, nowMs, turnId) {
  if (v.status === 'done' && waitsOnPersonNote(v.reason)) return heldForPerson(i, v, nowMs, turnId)
  if (v.status === 'done' && answerMissing(v.reason)) return notAnswered(i, v, nowMs, turnId)
  if (v.status === 'done' && needsProof(i)) return answeredOnly(reopened(i), v, nowMs, turnId)
  if (v.status === 'done' || v.status === 'not-done') return { ...i, state: v.status, closedAt: nowMs, closedBy: 'judge', ...(v.reason ? { reason: v.reason } : {}) }
  if (v.status !== 'in-progress') return i
  const progress = { at: nowMs, ...(turnId ? { turnId } : {}), ...(v.reason ? { reason: v.reason } : {}) }
  return waitsOnPersonNote(v.reason) ? { ...i, state: 'waiting', progress } : { ...reopened(i), progress }
}

// A "done" whose reason is that it waits on the person is not done: the missing piece is their
// answer, and closing it took the question out of their sight. It is held for them (waiting),
// with what the judge said it waits on as its note.
function heldForPerson(i, v, nowMs, turnId) {
  const { closedAt, closedBy, reason, keptOpen, answered, ...rest } = i
  return { ...rest, state: 'waiting', progress: { at: nowMs, ...(turnId ? { turnId } : {}), reason: v.reason } }
}

// The same, in words that name what is missing (answerMissing). The person's request is held for them,
// and what is missing becomes its step (linkSteps). A brief or a promise is not held on them, and one
// left `waiting` is retired in a day: it stays open, in progress.
function notAnswered(i, v, nowMs, turnId) {
  if (owes(i)) return heldForPerson(i, v, nowMs, turnId)
  return { ...reopened(i), progress: { at: nowMs, ...(turnId ? { turnId } : {}), reason: v.reason } }
}
// A REQUEST HELD ON A QUESTION STILL OPEN STAYS HELD, whatever the turn says of it. The judge reads the
// agent's prose: "proposes the restart and waits for approval" did not say whose, so the request went
// back to open and its question was dropped six seconds later (settleSteps); "agent answered: go ahead"
// was another agent's word about another restart, and closed the request. Only the person's answer hands
// it back (wakeAwaiting, settled before this is asked), or a close or drop by hand. What the turn
// reported is kept as its note; a close it does not get leaves none. One the person spoke to without
// answering (wakeWaiting) is held again once a turn has read it.
function stillHeld(i, v, nowMs, turnId) {
  if (v.status === 'open') return i
  if (v.status !== 'in-progress') return { ...i, state: 'waiting' }
  return { ...i, state: 'waiting', progress: { at: nowMs, ...(turnId ? { turnId } : {}), ...(v.reason ? { reason: v.reason } : {}) } }
}

// ── FOR YOU: what waits on the person, kept apart from what the agent owes ────────
//
// ONE LEDGER, TWO DIRECTIONS. The ledger kept what the person asked and what the agent
// promised, and what the agent asked the PERSON had no place of its own: at best a request the
// judge read as "in progress, waits on the person" (waiting), counted nowhere and retired a day
// later; at worst "done, reported: waiting on your pick", closed. Measured on one lead: a turn
// ended on 20 numbered questions to the owner while its band read "3 open", and those three were
// the agent's own work. So every item has a direction:
//   owed by the agent  the person's asks, a lead's briefs, the agent's promises: the band's
//                      "N open", the note, the judge and the gate, exactly as before. One the
//                      judge holds `waiting` on the person is STILL owed: blocked, not handed over
//   for you            forYou(): an open `question`, the one source of what is asked OF the
//                      person: a numbered question, a line of a waiting-on-you list, a closing
//                      choice, what the judge read as asked of them, and the step an owed item
//                      waits on (linkSteps). The band's "M for you", the phone's list and the
//                      briefing's WAITING ON THE OWNER all read this one rule (forYouItems,
//                      ledgerChanges)
// A held request was for-you too, until the owner's queue filled with the agent's own work: "merge
// the PR once you have looked" is the person's ask echoed back, and what they had to DO about it
// ("your OK on #31") was nowhere on its card. So the request stays in the agent's list, waiting,
// and what it waits on is a for-you item of its own that it `awaits`: answered, it hands the
// request back (wakeAwaiting). A file from before reads the same way; nothing is deleted.
// A for-you item never expires, is never handed to the judge as work the agent owes, and leaves
// when the person answers it (settleQuestions, answerItem), when the agent closes it with their
// answer, or when it is dropped with a reason. NOT A `fleet` ITEM: a prompt one session sent another is owed to the sender,
// and it is the sender's to answer, never the owner's. NOR A PROMISE: that is the agent's own word.
export const QUESTION = 'question'
export function forYou(i) {
  return Boolean(i) && i.source === QUESTION && i.state === 'open'
}
// Held for questions of the person's still open (awaitsHeld keeps only those): not counted for
// them a second time, but still waiting on their answer, so neither the day's expiry nor the
// trim may take it. Taking it left the question with nothing to hand back when it was answered.
const asksOn = i => Boolean(i) && Array.isArray(i.awaits) && i.awaits.length > 0
const awaiting = i => asksOn(i) && i.state === 'waiting'
// The person answered the request itself: it waits on nothing more, and its step goes (settleSteps).
const answeredBy = ({ awaits, ...rest }) => rest
// What the person holds up, whose day of waiting never runs out and whom the file's trim never
// takes: a for-you item, a request held for one, and a request the judge held waiting on the
// person before any step said what to do (a file from before, or one whose step closed some way
// other than their answer). That last is the agent's still (see FOR YOU), but it is blocked on
// them, and retiring it after a day would close work nobody had unblocked.
export const heldOnPerson = i => forYou(i) || awaiting(i) || (i.state === 'waiting' && owes(i))
// ONE DECISION, ONE ITEM. A turn that ends on its questions, about a request the judge then holds
// for the person, is one thing for them to answer, not two: the request `awaits` those questions
// and is not listed itself while any is open, and the questions answered hand it back to the
// session (wakeAwaiting). A request whose questions all closed some other way (dropped, closed by
// the agent) is listed again on read, so nothing waits on the person unseen.
function awaitsHeld(items) {
  if (!items.some(i => Array.isArray(i.awaits))) return items
  const open = new Set(items.filter(i => i.source === QUESTION && i.state === 'open').map(i => i.id))
  return items.map(i => {
    if (!Array.isArray(i.awaits)) return i
    const left = i.awaits.filter(id => open.has(String(id)))
    if (left.length === i.awaits.length) return i
    const { awaits, ...rest } = i
    return left.length ? { ...rest, awaits: left } : rest
  })
}
// WHAT THE PERSON MUST DO, ITS OWN ITEM. Each owed request the judge held waiting on the person in
// turn `turnId` awaits the for-you items that say what it waits on: the open one the judge names or
// the words do (sameAsk, against its text and the judge's note), else every one that turn asked (a turn that ends on its
// questions about the request is one decision for the person, not two), else a STEP made from the
// judge's note, so the person sees what to do and never the request itself. A lead's brief is not
// held on the owner (see FOR YOU), and a promise is the agent's own word: neither gets one.
const owes = i => i.source !== 'fleet' && i.source !== 'promise' && i.source !== QUESTION
export function linkSteps(ledger, turnId, nowMs, contexts = new Map(), sames = new Map()) {
  if (!turnId) return ledger
  const held = ledger.items.filter(i => i.state === 'waiting' && owes(i) && i.progress && i.progress.turnId === turnId && !awaiting(i))
  let next = ledger
  for (const h of held) next = stepFor(next, h, { turnId, at: nowMs, context: contexts.get(h.id), same: sames.get(h.id) })
  return next
}
function stepFor(ledger, h, { turnId, at, context = '', same = '' }) {
  const open = ledger.items.filter(forYou)
  const note = personNote(h.progress && h.progress.reason)
  // `same`: the judge names the item already asked for this. The note is its own twelve words, and
  // matched by words alone it became a step beside the question it was about.
  const told = same && standsFor(ledger, same)
  const named = forYou(told) && !apart(told.text, note) ? [told]
    : open.filter(q => itemScore(q, `${h.text} ${note}`) > 0 || (note && itemScore(q, note) > 0))
  const mine = turnId ? open.filter(q => q.turnId === turnId) : []
  let ids = (named.length ? named : mine).map(q => q.id)
  let next = ledger
  if (!ids.length) {
    if (!note) return ledger
    // As old as the wait it names: a request held a day has asked the person for a day.
    const since = Number(h.progress && h.progress.at) || at
    next = addAsk(next, { text: excerpt(note), via: 'step', plain: (saysAbout(h) && h.plain) || judged(context, since) || stepPlain(ledger, h, since) }, { at: since, turnId }, ids)
  }
  return { ...next, items: next.items.map(i => (i.id === h.id ? { ...i, awaits: ids } : i)) }
}
// The judge's note, as the person's to-do: "waits on the person: their pick of region" is "Your
// pick of region". Only the framing changes; what it names is the judge's reading of the turn.
function personNote(reason) {
  let t = oneLine(reason)
    .replace(/^(?:reported:\s*)?(?:it\s+|still\s+)*(?:waits?|waiting|awaits?|awaiting|blocked|depends?|depending|pending)\s+(?:on|for|upon)\s+(?:you|the\s+(?:user|person|owner|human)|(?:user|person|owner|human))(?:'s)?\s*[:,;—–-]?\s*/i, '')
    .replace(/^(?:the\s+)?(?:user|person|owner)\s+(?:must|has to|needs to)\s+/i, '')
    .replace(/^to\s+/i, '')
    .replace(/^(?:the\s+)?(?:user|person|owner)(?=\s+(?:answer|approval|ok|decision|go-?ahead|reply|response)\b)/i, 'your')
  t = t.replace(/\btheir\b/gi, 'your').replace(/\bthe (?:user|person|owner)'s\b/gi, 'your').replace(/\bthey\b/gi, 'you')
  return t ? t[0].toUpperCase() + t.slice(1) : ''
}
// A step whose request moved on (closed or answered by hand, answered by the person's bare number:
// never by a verdict, stillHeld, nor by a message that only names it, wakeWaiting)
// asks for nothing any more, and left open it would be the person's to clear. It closes at the
// next write (the mod's applyLedger, fleet-ledger), and forYouItems never lists one meanwhile.
const holdersOf = items => {
  const m = new Map()
  // `open` too: the person spoke to the request and has not answered its question (wakeWaiting)
  for (const i of items) if ((i.state === 'waiting' || i.state === 'open') && Array.isArray(i.awaits)) for (const id of i.awaits) if (!m.has(String(id))) m.set(String(id), i)
  return m
}
// ...and a step is the person's only while the request it unblocks is listed: not before that
// request's turn settles (owed: a request done in its turn was never anyone's), nor after it
// moved on. `held` is holdersOf's map.
const stepLive = (i, held, nowMs) => i.via !== 'step' || (held.has(i.id) && owed(held.get(i.id), nowMs))
export function settleSteps(ledger, nowMs) {
  if (!ledger || !Array.isArray(ledger.items) || !ledger.items.some(i => i.via === 'step' && forYou(i))) return ledger
  const held = holdersOf(ledger.items)
  const orphan = i => i.via === 'step' && forYou(i) && !held.has(i.id)
  if (!ledger.items.some(orphan)) return ledger
  return { ...ledger, items: ledger.items.map(i => (orphan(i) ? { ...i, state: 'dropped', closedAt: nowMs, closedBy: 'ledger', reason: 'what it waited for moved on' } : i)) }
}
// Questions answered: a request that awaited them is the session's move again once none of its
// questions is open, carrying the answer as the person's reply.
function wakeAwaiting(ledger, ids, text, at) {
  const done = new Set(ids.map(String))
  if (!ledger.items.some(i => Array.isArray(i.awaits) && i.awaits.some(id => done.has(String(id))))) return ledger
  const open = new Set(ledger.items.filter(i => i.source === QUESTION && i.state === 'open').map(i => i.id))
  return {
    ...ledger,
    items: ledger.items.map(i => {
      if (!Array.isArray(i.awaits) || !i.awaits.some(id => done.has(String(id)))) return i
      const left = i.awaits.filter(id => open.has(String(id)))
      if (left.length) return { ...i, awaits: left }
      const { awaits, ...rest } = i
      // No `asked`: the answer is on record once, as the question's (ownerAnswers).
      const reply = { at, text: excerpt(requestText(text), 200), source: 'user' }
      return { ...reopened(rest), woke: at, replies: [...(i.replies || []).filter(r => r.at !== at), reply].slice(-3) }
    }),
  }
}
// A file from before the split, read by today's rule. One shape changes: an open request whose
// last report said it waits on the person, written before such a report made an item `waiting`,
// is waiting now. Read, not rewritten: the next write keeps it, and nothing is deleted.
function reclassified(i) {
  if (i.state === 'open' && !['fleet', 'promise', QUESTION].includes(i.source) && !i.woke
      && i.progress && waitsOnPersonNote(i.progress.reason)) return { ...i, state: 'waiting' }
  return i
}

// THE QUESTIONS A TURN ENDED ON, one per numbered question. The last numbered list in the
// final text, with at most TAIL_LINES lines of closing prose after it:
//   each numbered line that asks (a "?" in it, or in the lines indented under it) is a question
//   of its own, and its lettered lines ((a) …, b) …) are its options;
//   a list with no "?" in it, under a line that asks ("Which do you want?") or above a closing
//   line that asks for a pick ("which one?", "¿cuál?"), is ONE question, its lines the options.
// Anything else ended on no question: a list of what was done with "want me to open the PR?"
// under it is an offer, and the lines above it are not its choices. Code blocks are set aside.
const NUM_LINE = /^(\s*)(?:[-*]\s+)?(?:\*\*|__)?\(?(\d{1,3})[.)](?:\*\*|__)?\s+(\S.*)$/
const SUB_LINE = /^\s*(?:[-*]\s+)?\(?([a-h])[.)]\s+(\S.*)$/i
const ASKS = /[?？]/
const PICK = /\b(which|pick|choose|prefer|option|cu[aá]l|elige|escoge|prefieres|opci[oó]n)\b/i
// The line over a numbered list that says it was written to someone else: "Message to Sam:", "I told
// the worker:". What it asks, it asks them. A name has to follow, so "Message to send:" is not one,
// and neither is "Ask Sam:", which is the person's own step.
const TO_OTHER = /(?:\b(?:[Mm]essage|[Ee]mail|DM|[Bb]rief|[Rr]eply|[Mm]ensaje|[Cc]orreo) (?:to|a)|\bI(?:'ve| have)? (?:sent|told|asked|wrote to|messaged)) (?:(?:the|el|la) )?(?:[A-Z][\w-]+|worker|reviewer)(?: [^.?!:]{1,40})?:$/
export const QUESTIONS_MAX = 40
const TAIL_LINES = 3
const TAIL_CHARS = 400
const tidy = s => oneLine(String(s || '').replace(/\*\*|__/g, ''))
export function turnQuestions(answer) {
  const lines = String(answer || '').replace(/\r/g, '').replace(/^\s*```[\s\S]*?^\s*```[^\n]*$/gm, '').split('\n')
  const segs = []
  let seg = null
  const leadAt = k => { for (let j = k - 1; j >= 0 && j >= k - 2; j--) if (lines[j].trim()) return NUM_LINE.test(lines[j]) ? '' : tidy(lines[j]); return '' }
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k]
    const open = seg && !seg.closed
    const m = NUM_LINE.exec(line)
    if (m) {
      const ind = m[1].length, n = Number(m[2])
      const last = open && seg.items[seg.items.length - 1]
      if (open && ind >= seg.indent + 2) { last.more.push(tidy(line)); seg.end = k; continue }
      if (!open || n <= last.n) {
        if (open) seg.closed = true
        seg = { lead: leadAt(k), top: k, indent: ind, items: [], end: k, closed: false }
        segs.push(seg)
      }
      seg.items.push({ n, text: tidy(m[3]), subs: [], more: [] })
      seg.end = k
      continue
    }
    if (!open || !line.trim()) continue
    const it = seg.items[seg.items.length - 1]
    const s = SUB_LINE.exec(line)
    if (s) { it.subs.push({ key: s[1].toLowerCase(), text: tidy(s[2]) }); seg.end = k; continue }
    if (/^(?:\s{2,}|\t)\S/.test(line)) { it.more.push(tidy(line)); seg.end = k; continue }
    seg.closed = true
  }
  const last = segs[segs.length - 1]
  if (!last) return []
  const tail = lines.slice(last.end + 1).map(tidy).filter(Boolean)
  if (tail.length > TAIL_LINES || tail.join(' ').length > TAIL_CHARS || TO_OTHER.test(last.lead)) return []
  const asks = it => ASKS.test(it.text) || it.more.some(l => ASKS.test(l))
  const qs = last.items.filter(asks)
  if (qs.length) {
    const over = overList(lines, last.top)
    return qs.slice(0, QUESTIONS_MAX).map(it => ({
      n: it.n, text: excerpt([it.text, ...it.more].join(' ')),
      ...(it.subs.length ? { options: it.subs.slice(0, 8).map(o => ({ key: o.key, text: excerpt(o.text, 120) })) } : {}),
      ...(over ? { over } : {}),
    }))
  }
  const above = last.lead && ASKS.test(last.lead) ? last.lead : ''
  const ask = above || tail.find(t => ASKS.test(t) && PICK.test(t)) || ''
  if (!ask || last.items.length < 2 || last.items.length > 9 || last.items.some(it => it.text.length > 200)) return []
  // A pick asked under the list reads with the line that led into it: "Two ways to do it: …
  // Which do you prefer?" says what is being picked; "Which do you prefer?" alone does not.
  const text = above || !last.lead ? ask : `${last.lead.replace(/[:\s]+$/, '')}: ${ask}`
  const over = overList(lines, last.top, last.lead)            // its lead line is in its text already
  return [{ text: excerpt(text), options: last.items.map(it => ({ key: String(it.n), text: excerpt(it.text, 120) })), ...(over ? { over } : {}) }]
}

// ── WHAT AN ITEM IS ABOUT ────────────────────────────────────────────────────────
// A for-you item was one line lifted out of its message, and the person reads it with that message
// gone: "Once the hold is live, can I put it on acme-web and toolbox? I recommend yes." says neither
// what the hold is nor what a yes does. So an item is made WITH what it is about, in `plain`, by the
// one who knows best among those that said anything:
//   the session that asked   `why` of fleet-ledger ask, `--context` of fleet-ledger add (ledger_add)
//   the judge                by 'judge': from the turn's own words, in the call it makes anyway
//                            (contextSection), put on the items it was shown (giveContexts)
//   the turn itself          by 'turn', no model: the heading or paragraph right over the list
//                            (overList) and the person's request that turn answered (requestOf), each
//                            quoted. This is what an item has when the judge is off, fails or says ""
// NOTHING IS MADE UP: a judge's context with a figure the turn does not hold is dropped (grounded),
// and an item nobody said anything about has none, which every reader draws as nothing at all.
//   Each only ever replaces a weaker one, and a line listed again keeps what it has: "still waiting:
// 2" explains nothing, and is the turn most likely to be re-listing it.
//   An item from before this has no `plain`. forYouItems works the third one out as it reads, from
// the request the file still holds, and writes nothing.
export const CONTEXT_CHARS = 400
const OVER_CHARS = 240
const REQUEST_CHARS = 160
const YOU_ASKED = { en: 'You asked', es: 'Pediste' }
const saysAbout = i => Boolean(i && i.plain && String(i.plain.text || '').trim())
// Still to be said by somebody who knows: nothing yet, or only what the turn itself gave.
const unexplained = i => !saysAbout(i) || i.plain.by === 'turn'
const betters = (plain, i) => Boolean(plain) && (!saysAbout(i) || (i.plain.by === 'turn' && plain.by !== 'turn'))
const judged = (context, at) => (context ? { text: context, at, by: 'judge' } : null)
// Every number of two digits or more in `text` is in `source`. All a check without a model can say
// about a sentence, and a figure nobody wrote is the invention that would be believed.
export function grounded(text, source) {
  const has = new Set(String(source || '').match(/\d{2,}/g) || [])
  return (String(text || '').match(/\d{2,}/g) || []).every(n => has.has(n))
}
// A label over a list that names the list and nothing else: "Two calls before I go on:",
// "## Questions for you", "Dos preguntas:". Every word is one of these, or it says something.
const LABEL_WORDS = new Set(('a an the my your some these those one two three four five six seven eight nine ten few several couple '
  + 'open quick last remaining more other first next still only just and or question questions decision decisions call calls thing things '
  + 'item items option options ask asks point points choice choices for from to of on before after i go we you me need needs needed left '
  + 'here is are there have waiting status summary update done now '
  + 'el la los las un una unos unas mi tu tus su dos tres cuatro cinco seis siete ocho nueve diez abiertas abiertos pendiente pendientes '
  + 'pregunta preguntas decision decisiones cosa cosas punto puntos opcion opciones duda dudas para de por ti antes seguir que necesito '
  + 'me faltan falta quedan queda estado resumen listo hecho y o').split(' '))
const saysNothing = line => {
  const h = forYouHeading(line)
  if (h && !h.inline && !h.about) return true
  const words = fold(tidy(line)).replace(/^#+\s*/, '').split(/[^a-z0-9]+/).filter(Boolean)
  return words.length <= 9 && words.every(w => LABEL_WORDS.has(w) || /^\d+$/.test(w))
}
const isHeading = line => /^\s*#{1,6}\s+\S/.test(line) || /^\s*(\*\*|__)(?:(?!\1).)+\1\s*:?\s*$/.test(line)
const overText = t => tidy(String(t).replace(/^\s*#{1,6}\s+/, '').replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')).replace(/\s*[:：]$/, '')
// The heading or the paragraph right over line `k`, word for word, and the heading over that
// paragraph. A label that only announces the list is stepped over, and so is `used`, a line already
// in the item's text. Anything else in between (another list, a table, a quote) means nothing stands
// over it: what is further up is about something else.
function overList(lines, k, used = '') {
  let j = k - 1
  const up = () => { while (j >= 0 && !lines[j].trim()) j-- }
  up()
  for (let n = 0; n < 2 && j >= 0 && !LIST_LINE.test(lines[j]) && ((used && tidy(lines[j]) === used) || saysNothing(lines[j])); n++) { j--; up() }
  if (j < 0) return ''
  if (isHeading(lines[j])) return excerpt(overText(lines[j]), OVER_CHARS)
  const block = []
  while (j >= 0 && lines[j].trim() && !LIST_LINE.test(lines[j]) && !isHeading(lines[j])) block.unshift(lines[j--])
  if (!block.length || /^(?:\s{2,}|\t|\s*[|>])/.test(block[0])) return ''
  const text = overText(block.join(' '))
  up()
  const head = j >= 0 && isHeading(lines[j]) && !saysNothing(lines[j]) ? overText(lines[j]) : ''
  return excerpt(head ? `${head}: ${text}` : text, OVER_CHARS)
}
// What the person had asked for, in their words: a request, never a "go ahead", an answer to a
// question before it, or a paste.
const ownRequest = text => {
  const t = oneLine(String(text || '').replace(/\[\+ pasted text\]/g, ' '))
  return !t || pasteOnly(t) || ackOnly(t) || wordsIn(t) < 3 || answerRefs(t).length ? '' : t
}
// ...the request turn `turnId` was answering. A message that asked several things made several items:
// the one this ask restates when there is one, else all of them. One typed over the running turn is
// that turn's only when nothing else started it.
function requestOf(ledger, turnId, about) {
  if (!turnId) return ''
  const of = ledger.items.filter(i => i.source === 'user' && i.turnId === turnId && !i.addedBy && !i.asked)
  const first = of.filter(i => !i.queued)
  const said = (first.length ? first : of).map(i => ownRequest(i.text)).filter(Boolean)
  const named = said.filter(t => sameAsk(t, about))
  return (named.length ? named : said).join('; ')
}
const quoted = (ledger, request) => (request ? `${YOU_ASKED[personLang(ledger)]}: "${excerpt(request, REQUEST_CHARS)}"` : '')
function turnPlain(ledger, a, { at, turnId }) {
  const text = [a.over, quoted(ledger, requestOf(ledger, turnId, a.text))].filter(Boolean).join('\n')
  return text ? { text, at, by: 'turn' } : null
}
// A step's is the request it holds up: a step is made of the judge's note, which no list stands over.
// Only a request they made themselves: "You asked" over a lead's brief or an item the agent added
// would put words in their mouth, and `reason` names those anyway.
function stepPlain(ledger, h, at) {
  const text = h && h.source === 'user' && !h.addedBy && !h.asked ? quoted(ledger, ownRequest(h.text)) : ''
  return text ? { text, at, by: 'turn' } : null
}
// What the judge is asked to say something about, when turn `turnId` asked the person anything: its
// own asks nobody has explained yet, the first CONTEXT_ITEMS of them. null on a turn that asks
// nothing, whose call then carries not one word of this.
export function contextWanted(ledger, turnId, { asks = false } = {}) {
  const items = ledger.items.filter(i => forYou(i) && turnId && i.turnId === turnId && i.via !== 'ask' && unexplained(i))
    .slice(0, CONTEXT_ITEMS).map(i => ({ id: i.id, text: i.text, ...(i.options ? { options: i.options } : {}) }))
  return items.length || asks ? { items, lang: personLang(ledger) } : null
}
// The judge's contexts, each on the item it was shown (`C<id>`) or on the held list's line (`N<k>`).
function giveContexts(ledger, contexts, { at, turnId }) {
  const by = new Map((contexts || []).map(c => [c.id, c.context]))
  if (!by.size) return ledger
  const on = (i, key) => (by.has(key) && unexplained(i) ? { ...i, plain: judged(by.get(key), at) } : i)
  const relist = ledger.relist && ledger.relist.turnId === turnId ? ledger.relist : null
  return {
    ...ledger, items: ledger.items.map(i => (forYou(i) && i.turnId === turnId ? on(i, `C${i.id}`) : i)),
    ...(relist ? { relist: { ...relist, items: relist.items.map((a, k) => on(a, `N${k + 1}`)) } } : {}),
  }
}

// Each question an item of its own, FOR YOU, carrying its number and options. The same question
// asked again while it is open (a turn that re-lists what it still needs) is that item, with
// this turn's number, so "1" means the list the person is looking at, and never a second copy.
export function addQuestions(ledger, questions, { at, turnId }) {
  if (!questions || !questions.length) return null
  let next = ledger
  const ids = []
  for (const q of questions) {
    const fields = { ...(turnId ? { turnId } : {}), ...(q.n ? { n: q.n } : {}), ...(q.options ? { options: q.options } : {}) }
    const again = next.items.find(i => i.source === QUESTION && i.state === 'open' && normAsk(i.text) === normAsk(q.text))
    if (again) {
      const { n: _n, options: _o, ...rest } = again
      next = { ...next, items: next.items.map(i => (i === again ? { ...rest, ...fields, askedAgain: at } : i)) }
      ids.push(again.id)
      continue
    }
    next = addItem(next, { text: q.text, at, turnId, source: QUESTION, asIs: true })
    const it = next.items[next.items.length - 1]
    next = { ...next, items: next.items.map(i => (i === it ? { ...i, ...fields } : i)) }
    ids.push(it.id)
  }
  return { ledger: next, ids }
}

// ── WHAT A TURN ASKS OF THE PERSON, ONCE ────────────────────────────────────────
//
// THREE MORE SOURCES. turnQuestions reads only the last numbered list, and only one that asks:
// measured on a lead's status turn, a "Waiting on you" heading over four dash bullets, mid-turn,
// with a "Possibly stalled" section and a paragraph after it, read as nothing at all; so did a
// Spanish "Pendiente tuyo" list closing on "¿Sigo con 1 (…), 2 (…) o 3 (…)?". And the judge was
// told to mark what the turn asks of the person "by":"person" and then dropped exactly those. So:
//   a waiting-on-you SECTION, anywhere in the final text (forYouSections): every bullet or number
//     under the heading is one item, in the agent's words
//   a CLOSING CHOICE on one line with its options inline (inlineChoice): ONE item whose options
//     are the numbers, so "2" picks the second
//   the judge's "by":"person" lines (personAsks), matched against what is already open
// ONCE. One thing asked of the person is one item per session. Two sources that find it are one
// item (turnAsks); a later turn that lists it again in other words is that item, its words
// updated and its id kept (matchAsks, askScore). Rewordings past what shared words can tell are put
// to the judge (`relist`), which pairs them by id. No turn closes one by leaving it out.
const LIST_LINE = /^(\s*)(?:[-*•+]|(\d{1,3})[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/
const HEAD_KEY = new RegExp(String.raw`^(?:(?:still|also|todav[ií]a|a[uú]n)\s+)?(?:` + [
  String.raw`waiting\s+(?:on|for)\s+(?:you|the\s+(?:person|owner|user))`,
  String.raw`needs?\s+(?:you|your\s+[\w-]+)`,
  String.raw`for\s+you(?:\s+to\s+[\w-]+)?`,
  String.raw`your\s+(?:call|move|turn|decisions?|input|actions?|answers?|side|part)`,
  String.raw`(?:what\s+)?i\s+need\s+from\s+you`,
  String.raw`pendientes?\s+(?:tuyos?|tuyas?|de\s+ti|para\s+ti|por\s+tu\s+parte)`,
  String.raw`lo\s+que\s+(?:necesito|falta)\s+de\s+ti`,
  String.raw`necesito\s+de\s+ti`,
  String.raw`para\s+ti`,
  String.raw`te\s+toca`,
  String.raw`esperando\s+(?:tu|tus|por\s+ti|que\s+t[uú])`,
].join('|') + String.raw`)(?![\w-])`, 'i')
const NONE = /^(?:nothing|none|n\/a|nada|ninguno|ninguna|no hay nada|—|–|-)(?:\b|$)/i
const turnLines = answer => String(answer || '').replace(/\r/g, '').replace(/^\s*```[\s\S]*?^\s*```[^\n]*$/gm, '').split('\n')
// A heading names the section and says nothing else: alone on its line ("**Waiting on you**",
// "## Pendiente tuyo", "Te toca:"), or a short label and a colon with one item after it
// ("**Needs you:** merge #12"). A sentence that merely starts with the words is prose.
function forYouHeading(line) {
  const raw = String(line || '').trim()
  if (!raw || raw.length > 160) return null
  const md = /^#{1,6}\s+/.test(raw)
  const t = raw.replace(/^#{1,6}\s+/, '')
  const bold = /^(\*\*|__)(.+?)\1\s*:?\s*$/.test(t)
  const plain = tidy(t).replace(/^[*_]+|[*_]+$/g, '').trim()
  const m = HEAD_KEY.exec(plain)
  if (!m) return null
  const rest = plain.slice(m[0].length)
  if (/^\s*(?:\([^)]{0,20}\))?\s*[:：]?\s*$/.test(rest)) return { inline: '' }
  // `about`: the heading whole, when it says more than whose the list is ("Needs you for the export")
  const tailed = /^([^:：.?!,]{0,40})[:：]\s*(.*)$/.exec(rest)
  if (tailed) return { inline: tidy(tailed[2]), about: /[a-z]/i.test(tailed[1]) ? `${m[0]}${tailed[1]}`.trim() : '' }
  if ((md || bold) && rest.length <= 48 && !/[.?!,]/.test(rest)) return { inline: '', about: plain }
  return null
}
// A line that is nothing but names: "merge-queue", "`acme-api-fix`, `toolbox-docs`". A lead's
// status puts the WORKERS that wait on the person under the same heading as what it asks the
// person, and a name asks nothing: each became an item whose whole text was a worker's name,
// which no answer could close because there was no question in it. A name with words around it
// ("acme-api-fix: merge #12 once CI is green") asks, and stays. A name here is a hyphenated,
// dotted or slashed token, the shape a worker, branch or file takes; one plain word is not.
const NAME = String.raw`\x60?[a-z0-9]+(?:[-_./][a-z0-9]+)+\x60?`
const NAMES_ONLY = new RegExp(String.raw`^${NAME}(?:\s*(?:,|&|\band\b|\by\b)\s*${NAME})*\s*[.;]?$`, 'i')
// null when the turn has no such heading at all; else every item under every one (maybe none).
// A heading with only names under it is not one: it lists who waits, so it replaces no list.
export function forYouSections(answer) {
  const lines = turnLines(answer)
  let found = null
  for (let k = 0; k < lines.length; k++) {
    const li = LIST_LINE.exec(lines[k])
    const h = forYouHeading(li ? li[3] : lines[k])
    if (!h) continue
    const top = k
    // A heading that is itself a bullet ("- **Needs you:** …") owns only what is indented under it.
    const own = li ? li[1].length : -1
    const got = []
    let base = null, cur = null, blank = false, j = k + 1
    for (; j < lines.length; j++) {
      const line = lines[j]
      if (!line.trim()) { blank = true; continue }
      const ind = line.match(/^\s*/)[0].length
      const m = LIST_LINE.exec(line)
      if (own >= 0 && ind <= own) break
      if (m && (base === null || ind <= base)) {
        if (forYouHeading(m[3]) && base !== null) break
        base = base === null ? ind : base
        cur = { text: m[3], n: m[2] ? Number(m[2]) : 0, more: [], subs: [] }
        got.push(cur)
        blank = false
        continue
      }
      if (cur && ind > base && (m || !blank)) {
        const s = SUB_LINE.exec(line)
        if (s) cur.subs.push({ key: s[1].toLowerCase(), text: tidy(s[2]) })
        else cur.more.push(tidy(line))
        continue
      }
      break
    }
    k = j - 1
    const lineOf = it => tidy([it.text, ...it.more].join(' '))
    const names = got.length ? got.every(it => NAMES_ONLY.test(lineOf(it))) : NAMES_ONLY.test(h.inline)
    if (names) continue
    found = found || []
    const about = h.about || (li ? '' : overList(lines, top))
    const over = about ? { over: about } : {}
    for (const it of got) {
      const text = lineOf(it)
      if (!text || (text.length <= 40 && NONE.test(text)) || NAMES_ONLY.test(text)) continue
      found.push({
        text: excerpt(text), via: 'section', ...(it.n ? { n: it.n } : {}),
        ...(it.subs.length ? { options: it.subs.slice(0, 8).map(o => ({ key: o.key, text: excerpt(o.text, 120) })) } : {}), ...over,
      })
    }
    if (!got.length && h.inline && !(h.inline.length <= 40 && NONE.test(h.inline))) found.push({ text: excerpt(h.inline), via: 'section', ...over })
  }
  return found
}
// "¿Sigo con 1 (#12), 2 (#13 y #14) o 3 (retomar los workers)?": one question, near the end, its
// options numbered from 1 in the line itself.
const CHOICE_OPT = /(?:^|[\s,;:¿(])(\d{1,2})\s*\(([^()\n]{1,120})\)/g
export function inlineChoice(answer) {
  const lines = turnLines(answer)
  for (const k of lines.map((l, at) => at).filter(at => lines[at].trim()).slice(-TAIL_LINES).reverse()) {
    const line = lines[k].trim()
    if (!ASKS.test(line)) continue
    const opts = [...line.matchAll(CHOICE_OPT)].map(m => ({ key: m[1], text: tidy(m[2]) }))
    if (opts.length < 2 || opts.some((o, k) => Number(o.key) !== k + 1)) continue
    const over = overList(lines, k)
    return { text: excerpt(tidy(line)), via: 'choice', options: opts.slice(0, 9).map(o => ({ key: o.key, text: excerpt(o.text, 120) })), ...(over ? { over } : {}) }
  }
  return null
}
// Everything a turn's final text asks of the person: `list` its waiting-on-you section (null when
// it has none: a turn with no list replaces nothing), `asks` its numbered questions and its
// closing choice. NUMBERS mean what the person is looking at: a closing choice takes a bare
// number (settleQuestions), so then the list's lines carry none; a list's own numbers are kept
// unless a numbered question list after it uses them; a bulleted list is numbered in its order
// when nothing else in the turn is.
export function turnForYou(answer) {
  let list = forYouSections(answer)
  const qs = turnQuestions(answer).map(q => ({ ...q, via: 'numbered' }))
  const choice = inlineChoice(answer)
  const asks = [...qs, ...(choice ? [choice] : [])]
  if (list) {
    const taken = new Set(qs.filter(q => q.n).map(q => q.n))
    const strip = ({ n, ...a }) => a
    if (choice) list = list.map(strip)
    else if (taken.size) list = list.map(a => (a.n && taken.has(a.n) && !qs.some(q => normAsk(q.text) === normAsk(a.text)) ? strip(a) : a))
    else if (!list.some(a => a.n)) list = list.map((a, k) => ({ ...a, n: k + 1 }))
  }
  return { list, asks }
}

// Two phrasings of one thing asked of the person. Content words (stemmed, in English and Spanish,
// accents folded) and ANCHORS, the parts a rewording keeps: a PR's #number, a code span, a path, a
// hyphenated name, a number.
const FY_STOP = new Set(('you your yours please pls need needs needed still also now here there what which whether should would '
  + 'could can do does tu tus te ti tuyo tuya tuyos tuyas usted de la el los las y o u que en un una unos unas con por para del al '
  + 'lo se es son esta este esto ese esa eso si no ya mas muy pero como cuando donde sobre entre hay').split(' '))
const fold = t => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
const ANCHOR = /#\d+|`[^`\n]+`|\b\d{2,}\b|\b[a-z0-9]+(?:[-_/.][a-z0-9]+)+\b/g
const anchorsOf = t => new Set((fold(t).match(ANCHOR) || []).map(s => s.replace(/`/g, '').replace(/[.]+$/, '')))
const askWords = t => new Set(fold(t).replace(/[’']/g, '').split(/[^a-z0-9.\-/]+/)
  .map(w => w.replace(/^[.\-/]+|[.\-/]+$/g, ''))
  .filter(w => w && !STOP.has(w) && !FY_STOP.has(w))
  .map(w => (LOOK.has(w) ? 'check' : stem(w))).filter(w => w.length >= 2))
//   ONE WORD CAN BE THE WHOLE DIFFERENCE. "Approve the staging deploy of acme-web" and "Approve the
// production deploy of acme-web" share three words of four, so the second took the first's place and
// the first was never asked again. A question lost costs more than one asked twice, so the words
// alone make two asks one only when nothing in them points at two things:
//   apart     they name different things, whoever says otherwise (the judge's pair too): two
//             #numbers, two sides of one choice (RIVALS), one sentence with a word swapped inside it,
//             or the same thing done to acme-web and to acme-api
//   not sure  only the opening word is swapped ("send", "sign"), or too much of the shorter is not in the longer.
//             Both stay, and the judge, which reads this turn anyway, may still pair them (resolveRelist)
const RIVALS = [
  ['staging', 'production', 'prod', 'produccion', 'preview', 'local', 'dev'], ['on', 'off'], ['enable', 'disable', 'activar', 'desactivar'],
  ['start', 'stop', 'restart', 'pause', 'resume'], ['keep', 'drop', 'remove', 'delete', 'mantener', 'quitar', 'borrar'],
  ['merge', 'revert', 'close', 'mergear', 'revertir', 'cerrar'], ['before', 'after', 'antes', 'despues'],
].map(g => new Set(g))
// The verbs that only say what kind of answer is wanted: "choose the store" is "pick the store".
const SAME_VERB = new Map(Object.entries({
  pick: 'choose select decide elige elegir escoge escoger decidir', approve: 'ok okay authorize aprueba aprobar autoriza autorizar',
}).flatMap(([verb, words]) => words.split(' ').map(w => [w, verb])))
const askTokens = t => fold(t).split(/[^a-z0-9#.\-/]+/).map(w => w.replace(/^[.\-/]+|[.\-/]+$/g, '')).filter(Boolean).map(w => SAME_VERB.get(w) || w)
const TARGETS = /^(?:on|off|\d+|[a-z])$/
const tells = words => words.some(w => TARGETS.test(w) || askWords(w).size > 0)
// Where the two texts stop being one sentence: { at, tells } when at most two words of it were
// swapped for others that say something, null when they differ in more, or in nothing that counts.
function swapped(a, b) {
  const x = askTokens(a), y = askTokens(b)
  let p = 0, s = 0
  while (p < x.length && p < y.length && x[p] === y[p]) p++
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++
  const u = x.slice(p, x.length - s), v = y.slice(p, y.length - s)
  return p + s >= 2 && u.length && v.length && u.length <= 2 && v.length <= 2 && tells(u) && tells(v) ? { at: p } : null
}
// Each names something (a project, a branch, an amount) that the other does not.
const rivalNames = (a, b) => { const A = anchorsOf(a), B = anchorsOf(b); return [...A].some(w => !B.has(w)) && [...B].some(w => !A.has(w)) }
const contentOf = t => askWords(askTokens(t).join(' '))
const sharedWords = (a, b) => { const y = contentOf(b); return [...contentOf(a)].filter(w => y.has(w)).length }
const numbersOf = t => [...anchorsOf(t)].filter(x => x.startsWith('#'))
export function apart(a, b) {
  const na = numbersOf(a), nb = numbersOf(b)
  if (na.length && nb.length && !na.some(x => nb.includes(x))) return true
  const x = new Set(askTokens(a)), y = new Set(askTokens(b))
  if (RIVALS.some(g => { const u = [...x].filter(w => g.has(w)), v = [...y].filter(w => g.has(w)); return u.length && v.length && !u.some(w => v.includes(w)) })) return true
  const s = swapped(a, b)
  if (s && s.at > 0) return true
  // the same thing to be done to acme-web, and to acme-api
  return !na.some(x => nb.includes(x)) && rivalNames(a, b) && sharedWords(a, b) > 1
}
export function askScore(a, b) {
  if (normAsk(a) === normAsk(b)) return 1000
  if (apart(a, b) || swapped(a, b)) return 0
  const x = contentOf(a), y = contentOf(b), shared = sharedWords(a, b)
  if (shared < 2) return 0
  const A = anchorsOf(a), B = anchorsOf(b)
  const anchored = [...A].filter(w => B.has(w)).length
  const share = shared / Math.min(x.size, y.size)
  const numbered = numbersOf(a).some(n => B.has(n))      // one PR, one ask, however it is worded
  const enough = shared > 2 || shared >= 0.6 * Math.max(x.size, y.size)      // "the webhook log" is in many asks
  return (numbered ? share >= 0.3 : enough && share >= 0.75) ? Math.round(share * 100) + anchored * 20 + shared : 0
}
export const sameAsk = (a, b) => askScore(a, b) > 0
// An item against a line, by its text or by any wording it was asked in before (`said`).
const itemScore = (i, t) => Math.max(...[i.text, ...(i.said || [])].map(w => askScore(w, t)))
const askLike = (items, t) => items.map(i => ({ i, s: itemScore(i, t) })).filter(c => c.s > 0).sort((x, y) => y.s - x.s || Number(y.i.id) - Number(x.i.id)).map(c => c.i)[0]
// Each found item to the one open item it restates, best pairs first, each used once.
function matchAsks(asks, pool) {
  const cand = []
  asks.forEach((a, k) => { for (const i of pool) { const s = itemScore(i, a.text); if (s > 0) cand.push({ k, i, s }) } })
  cand.sort((x, y) => y.s - x.s || Number(y.i.id) - Number(x.i.id))
  const out = new Map(), used = new Set()
  for (const c of cand) if (!out.has(c.k) && !used.has(c.i.id)) { out.set(c.k, c.i); used.add(c.i.id) }
  return out
}
// One turn's sources as one list: a numbered question that IS a line of the list (the same words)
// is that line, carrying its number and options. Words only, never a looser match: two lines of
// one turn are two things the agent chose to write apart.
function turnAsks(found) {
  const out = [...(found.list || [])]
  for (const q of found.asks || []) {
    const k = out.findIndex(a => normAsk(a.text) === normAsk(q.text))
    if (k < 0) { out.push(q); continue }
    out[k] = { ...out[k], ...(q.n && !out[k].n ? { n: q.n } : {}), ...(q.options && !out[k].options ? { options: q.options } : {}), ...(q.over && !out[k].over ? { over: q.over } : {}) }
  }
  return out
}
function addAsk(ledger, a, { at, turnId }, ids) {
  let next = addItem(ledger, { text: a.text, at, turnId, source: QUESTION, asIs: true })
  const it = next.items[next.items.length - 1]
  next = { ...next, items: next.items.map(i => (i === it ? { ...i, via: a.via, ...(a.n ? { n: a.n } : {}), ...(a.options ? { options: a.options } : {}), ...(a.plain ? { plain: a.plain } : {}) } : i)) }
  ids.push(it.id)
  return next
}
// Listed again: the newest words, this turn's number and options, the same id. A decision card
// (via `ask`) keeps its own: its options are what its recommendation and explanation name, and a
// chat line that repeats the question loosely would leave the recommendation pointing at an
// option that is no longer there. What it is about stays too (WHAT AN ITEM IS ABOUT).
//   A REPEAT NEVER ASKS LESS. "Should billing-svc use sqlite or postgres?", listed later as "The store
// for billing-svc", lost its two answers and read as nothing "postgres" could answer. So a question
// keeps its own words, and its options, over a line that has none, and so does one that names a PR
// the line leaves out. Every wording is kept (`said`): the next repeat may be nearer to any of them.
const asksIt = a => Boolean(a.options && a.options.length) || ASKS.test(a.text)
const asksLess = (a, i) => (asksIt(i) && !asksIt(a)) || numbersOf(i.text).some(n => !numbersOf(a.text).includes(n))
const wordings = (i, text, more) => {
  const said = [...new Set([...(i.said || []), i.text, ...more])].filter(t => normAsk(t) !== normAsk(text)).slice(-SAID_KEPT)
  return said.length ? { said } : {}
}
//   `listedAt`: when it was last on a numbered list (numberedTurn).
function relisted(i, a, { at, turnId }) {
  if (i.via === 'ask') return { ...i, ...wordings(i, i.text, [a.text]), askedAgain: at }
  const { n: _n, options, said: _s, ...rest } = i
  const text = asksLess(a, i) ? i.text : a.text
  return {
    ...rest, text, ...wordings(i, text, [a.text]), ...(turnId ? { turnId } : {}), ...(a.n ? { n: a.n } : {}), ...(a.options || options ? { options: a.options || options } : {}),
    ...(!i.via || (a.via === 'section' && FROM_LIST.has(i.via)) ? { via: a.via } : {}), ...(betters(a.plain, i) ? { plain: a.plain } : {}), askedAgain: at, ...(turnId ? { listedAt: at } : {}),
  }
}
// Asked again in words only the judge read (personAsks): its number and its turn stay, since "2"
// still means the list it was on, and so do its words, which are the agent's own.
const askedOnce = (i, text, { at, plain }) => ({ ...i, ...wordings(i, i.text, [text]), ...(betters(plain, i) ? { plain } : {}), askedAgain: at })
// The earlier items a line of a turn may be repeating: the newest ASKED_SHOWN, and up to as many
// older ones the turn's text speaks of. With nothing but the newest, an ask from the week before
// was never shown to the judge, so its repeat could only be a second item.
export const ASKED_SHOWN = 12
export function askedBefore(ledger, text, { but = [] } = {}) {
  const open = ledger.items.filter(i => forYou(i) && !but.includes(i.id))
  const newest = open.slice(-ASKED_SHOWN)
  return [...open.slice(0, -ASKED_SHOWN).filter(i => mentions(i.text, text)).slice(-ASKED_SHOWN), ...newest]
}
// The item an id stands for now: a copy folded into the one it repeats (foldAsk) stands for that one,
// so an answer given to it, from a card drawn before they were made one, is not lost.
export function standsFor(ledger, id) {
  let i = ledger.items.find(x => x.id === String(id ?? '').trim())
  for (let k = 0; k < 5 && i && i.into; k++) i = ledger.items.find(x => x.id === i.into)
  return i
}
// The judge says `copy`, asked this turn, is the earlier `old`: one item from here, the earlier one,
// with this turn's number so "2" still answers it. The copy closes saying which one it is; the one
// kept waits exactly as before. Only while both are open: an answer to either is the person's.
function foldAsk(ledger, old, copy, at) {
  return {
    ...ledger, items: ledger.items.map(i => {
      if (i.id === old.id) return relisted(i, copy, { at: Number(copy.at) || at, turnId: copy.turnId })
      if (i.id === copy.id) return { ...i, state: 'dropped', closedAt: at, closedBy: 'ledger', reason: `the same as ${old.id}`, into: old.id }
      return Array.isArray(i.awaits) && i.awaits.includes(copy.id) ? { ...i, awaits: [...new Set(i.awaits.map(id => (id === copy.id ? old.id : id)))] } : i
    }),
  }
}
// Where a waiting-on-you list's lines come back from: an earlier list, the judge's reading, a step.
const FROM_LIST = new Set(['section', 'judge', 'step'])
// The stamp: a ledger whose turns this code has read (captureForYou) or whose last turn it has
// read on its first start (upgradeForYou). A file without it is read once, never twice.
export const FOR_YOU_V = 2
export const BEFORE_UPGRADE = 'before-upgrade'
// `found` is turnForYou's. `hold`: a judge will read this turn, so what the words cannot tell is
// left to it (`relist`, settled by its pairs or by none: resolveRelist). A line of a waiting-on-you
// list, while a line of an earlier one is unmatched, is held until then (`items`), so a list said in
// other words does not ring the phone. Anything else new is added now, since "1 yes" may be typed
// before the judge is back, and named there (`added`) with what was open before it (`old`).
//   WHAT A LATER LIST LEAVES OUT STAYS. It used to close as "no longer listed", which closed a
// question nobody had answered because one message was shorter than the last. It is the person's until
// they answer it, or the agent closes or drops it and says why.
// `backfill`: the turn is one read before (upgradeForYou), so whatever matches an item already
// asked, answered or not, was asked then, and nothing is retired.
export function captureForYou(ledger, found, { at, turnId, hold = false, backfill = false }) {
  // This turn read again (a turn queued behind a judge is completed twice): its list is held already.
  if (ledger.relist && turnId && ledger.relist.turnId === turnId) return null
  let next = ledger.relist ? resolveRelist(ledger, [], { at }) : ledger
  // `over` is the turn's, never the file's: what is stored is `plain`.
  const asks = turnAsks(found).map(({ over, ...a }) => { const plain = turnPlain(ledger, { ...a, over }, { at, turnId }); return plain ? { ...a, plain } : a })
  const pool = next.items.filter(i => i.source === QUESTION && (backfill || i.state === 'open'))
  const pair = matchAsks(asks, pool)
  const ids = []
  const fresh = []
  asks.forEach((a, k) => {
    const old = pair.get(k)
    if (!old) { fresh.push(a); return }
    if (backfill) return
    ids.push(old.id)
    next = { ...next, items: next.items.map(i => (i.id === old.id ? relisted(i, a, { at, turnId }) : i)) }
  })
  const matched = new Set([...pair.values()].map(i => i.id))
  const old = hold && !backfill ? next.items.filter(i => forYou(i) && !matched.has(i.id)) : []
  const held = old.some(i => FROM_LIST.has(i.via)) ? fresh.filter(a => a.via === 'section') : []
  const added = []
  for (const a of fresh.filter(a => !held.includes(a))) {
    next = addAsk(next, a, { at, turnId }, ids)
    added.push({ id: ids[ids.length - 1], text: a.text })
  }
  if (old.length && fresh.length) {
    const relist = { turnId, at, items: held, ...(added.length ? { added } : {}), old: old.map(i => i.id) }
    return { ledger: { ...next, forYouV: FOR_YOU_V, relist }, ids, ...(held.length ? { held: true } : {}) }
  }
  if (next === ledger && ledger.forYouV === FOR_YOU_V) return null
  return { ledger: { ...next, forYouV: FOR_YOU_V }, ids }
}
// What was left to the judge, settled: each pair (`new` is the line's number in its prompt, from 1,
// the held lines and then the added ones; `old` an id still open) is one item, the earlier one. A
// line left unpaired is an item of its own, and so is one paired with what it cannot be (apart).
export const relistLines = r => [...(r.items || []), ...(r.added || [])]
export function resolveRelist(ledger, pairs, { at }) {
  const r = ledger.relist
  if (!r) return ledger
  const { relist: _r, ...rest } = ledger
  const lines = relistLines(r)
  let next = rest
  const by = new Map(), used = new Set()
  for (const p of pairs || []) {
    const k = Number(String(p.new ?? '').replace(/^n/i, '')) - 1, id = String(p.old ?? '')
    if (!lines[k] || by.has(k) || used.has(id) || !r.old.includes(id)) continue
    const old = next.items.find(i => i.id === id)
    if (!forYou(old) || apart(old.text, lines[k].text)) continue
    by.set(k, id)
    used.add(id)
  }
  lines.forEach((a, k) => {
    const old = next.items.find(i => i.id === by.get(k)), copy = a.id && next.items.find(i => i.id === a.id)
    if (a.id) { if (old && forYou(copy)) next = foldAsk(next, old, copy, at) }
    else if (old) next = { ...next, items: next.items.map(i => (i === old ? relisted(i, a, { at: r.at, turnId: r.turnId }) : i)) }
    else next = addAsk(next, a, { at: r.at, turnId: r.turnId }, [])
  })
  return next
}
// What the judge read as asked of the person (parseVerdict's forPerson): an item only when nothing
// open already is it. `same` is the judge naming the open item; failing that, the words decide. One
// that is there already was asked again, and says so (askedOnce): skipped in silence, an item asked
// about five times in a week looked as if it had been asked once and left.
// The open item's text stays the agent's own: the judge's words are its reading, not the ask.
// A line that is nothing but names asks nothing whoever read it (NAMES_ONLY): kept out of a
// waiting-on-you section, it came in here instead, a numbered list's `suite-hang` read by the judge.
export function personAsks(ledger, asks, { at, turnId }) {
  let next = ledger
  for (const p of asks || []) {
    if (NAMES_ONLY.test(tidy(p.text))) continue
    const open = next.items.filter(forYou)
    const named = p.same && standsFor(next, p.same)
    const it = forYou(named) && !apart(named.text, p.text) ? named : askLike(open, p.text)
    if (it) {
      if (it.turnId !== turnId) next = { ...next, items: next.items.map(i => (i === it ? askedOnce(i, excerpt(p.text), { at, plain: judged(p.context, at) }) : i)) }
      continue
    }
    next = addAsk(next, { text: excerpt(p.text), via: 'judge', plain: judged(p.context, at) || turnPlain(next, p, { at, turnId }) }, { at, turnId }, [])
  }
  return next
}

// WHAT IS PENDING NOW, SHOWN ON DEPLOY. A ledger from before this code holds none of what its
// session's last turn asked through a list or a closing choice, and its held requests have no step
// for the person. Read once, at the session's first start under this code (register.js
// upgradeLedger), and stamped, so it never runs twice: the last turn's text (lastTurnText) read as
// a turn would be (captureForYou, backfill), and every held request given what it waits on (stepFor).
export function upgradeForYou(ledger, lastText, { at }) {
  if (!ledger || Number(ledger.forYouV) >= FOR_YOU_V) return null
  let next = ledger
  const r = lastText ? captureForYou(next, turnForYou(lastText), { at, turnId: BEFORE_UPGRADE, backfill: true }) : null
  if (r) next = r.ledger
  for (const h of next.items.filter(i => i.state === 'waiting' && owes(i) && !awaiting(i))) next = stepFor(next, h, { turnId: '', at })
  return { ...next, forYouV: FOR_YOU_V }
}
// The final text of the session's last turn, from its messages ($.session.messages()): '' when the
// person has written since (their reply is being answered; the next turn lists what is left) or
// when that turn answered an explain request (an explanation asks nothing new).
export function lastTurnText(messages) {
  const list = Array.isArray(messages) ? messages : []
  const said = m => m && m.role === 'user' && String(m.text || '').trim() && !(m.toolResults && m.toolResults.length)
  let k = list.length - 1
  while (k >= 0 && !(list[k] && list[k].role === 'assistant' && String(list[k].text || '').trim())) {
    if (said(list[k])) return ''
    k--
  }
  if (k < 0) return ''
  for (let j = k - 1; j >= 0; j--) if (said(list[j])) { if (explainOf(list[j].text)) return ''; break }
  return String(list[k].text)
}

// THE PERSON'S ANSWER BY NUMBER: "1", "3a", "1 a", "sí al 3", "1: yes, 2: no", "2 y 4", one line
// per answer. Each answers the question of that number from the turn that asked (choiceTurn) and
// nothing older, since "1" means the list in front of them. A list that was ONE question with
// numbered choices takes the number as its choice. "all yes", "sí a todo" answers every one.
//   THE NUMBER SAYS WHICH QUESTION, AND NEVER THAT IT WAS ANSWERED. Matched by number alone, "1. make
// the header smaller 2. add a dark theme", typed after a turn that asked three things, closed
// questions 1 and 2 with a new request on record as what the owner had decided. So the line has to
// read as an answer to THAT question (answerTo). One that does not leaves it open, and the message is
// kept as what it is, a request: a question left open costs a glance, a wrong close is a decision
// nobody made, and the owner's word outranks every lead's.
// A number that only starts a sentence ("3 more things: …", "2 tests fail") is not an answer:
// after a bare space the rest must read as one (ANSWER_WORD), or be three words at most.
const REF_HEAD = /^\s*(?:q|#)?\(?(\d{1,3})([a-h])?\)?(?![\d%])(\s*[.):=\-–—]\s*|\s+|$)(.*)$/i
const ANSWER_WORD = /^(?:yes|yeah|yep|no|nope|s[ií]|ok|okay|dale|go|sure|claro|skip|later|wait|drop|keep|use|both|none|neither|ninguno|ninguna|todos|todas|all|mejor|después|despues|primero|nah|correct|right|agreed|de acuerdo|vale|perfecto|perfect|fine|good|bien|mal)\b/i
const REF_SAID = /(?:^|\s)(?:(s[ií]|yes|no|ok|okay|dale)\s+(?:al|a la|a|to|for|on|en|para el|para la)\s+|(?:punto|pregunta|question|item|option|opci[oó]n|n[uú]mero|number|#)\s*)(\d{1,3})([a-h])?\b/i
const REF_SPLIT = /\n|[;,]|\s+(?:y|e|and|&)\s+(?=(?:q|#)?\(?\d)/i
const YES = /^(?:yes|yeah|yep|y|s[ií]|ok|okay|dale|sure|claro|go ahead|de una)[.!]*$/i
// A YES AND NOTHING ELSE, however often it is said ("si dale", "yes do it") and whether or not it says
// to what: { all, of }, `all` when it names every one ("sí a todo", "yes do both", "dale a los dos"),
// `of` how many that says there are (0, not said). null for anything more: "okay ship all", "si pero
// mañana", "yes and add a dark theme". "todo ok" is a report, "ok thanks" an acknowledgement, and "a
// las dos" as often two o'clock.
const ALL_OF = /^(?!(?:a|para)\s+las\s)(?:(?:to|for|with|a|con|para)\s+)?(?:(?:all(?:\s+of)?(?:\s+the)?|the|los|las)\s+(two|dos|three|tres)|(both(?:\s+of\s+(?:them|those))?|ambos|ambas)|all(?:\s+of\s+(?:them|those|it))?|everything|todo|todos|todas)(?![\wáéíóúñ])[\s,.!]*/i
const ACT = /^(?:do|do it|go|go for it|hazlo|adelante)$/i
const TRAILS = /^(?:ya|now|thanks|thank you|gracias)[.!]*$/i
function yesSaid(said) {
  if (ackOnly(said) && !YES.test(said)) return null
  let t = oneLine(said).replace(/^ya[\s,]+/i, ''), yes = false, act = false, of = -1
  while (t) {
    const all = of < 0 && ALL_OF.exec(t), m = all || YES_WORD.exec(t)
    if (!m) break
    const w = m[0].replace(/[\s,.!]+$/, '')
    if (all) {
      if (!yes && !act && /^(?:todo|everything)$/i.test(w)) return null
      of = all[1] ? (/^(?:two|dos)$/i.test(all[1]) ? 2 : 3) : all[2] ? 2 : 0
    } else if (ACT.test(w)) act = true
    else yes = yes || (YES.test(w) && (w.toLowerCase() !== 'y' || w === t))
    t = t.slice(m[0].length).replace(/^[\s,.!]+/, '')
  }
  if (t && !TRAILS.test(t)) return null
  return yes || of >= 2 || (act && of === 0) ? { all: of >= 0, of: Math.max(of, 0) } : null
}
// "3 también", "3 too": the yes or no of the line before it. "tampoco" only ever follows a no.
const ECHO = /^(?:tambi[eé]n|(tampoco)|too|also|as well|(?:the )?same|lo mismo|igual)$/i
const NOT = /^(?:no|nope|nah|not yet|no yet|no todav[ií]a|todav[ií]a no|no a[uú]n|a[uú]n no|not now|never|nunca)[.!]*$/i
// A line's own words, or the ones it repeats: { echo, own, last }. `last` is what the next line may
// repeat: a yes or a no and nothing `more` (words that ran on after a comma).
function echoed(words, last, more) {
  const echo = ECHO.exec(words), own = echo ? (echo[1] && !NOT.test(last) ? '' : last) : words
  const yes = yesSaid(words)
  return { echo: Boolean(echo), own, last: echo || (!more && (NOT.test(words) || (yes && !yes.all))) ? own : '' }
}
// "2:30", "2.4 is out", "2-3 days": a mark with a digit against it is a figure, not a number of a list
const isFigure = m => Boolean(m[3].trim()) && /^\d/.test(m[4]) && !/\s$/.test(m[3])
// { n, opt, own, all, said, mark }: `opt` a letter against the number ("3a"), `own` the line's own words
// read plain, `all` when that leaves none of them ("1 bro", or "2. Buddy" to a question of names),
// `said` those and the number and what ran on after a comma, `mark` that it was typed as a list line.
const MONTH = /^(?:de |of )?(?:january|february|march|april|may|june|july|august|september|october|november|december|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)[.!]*$/
export function answerRefs(text) {
  const body = unquote(String(text || '').replace(PASTE, ' '))
  if (!oneLine(body) || oneLine(body).length > ANSWER_MAX) return []
  const refs = []
  for (const line of numberedLines(body)) {
    for (const [k, part] of line.split(REF_SPLIT).entries()) {
      const words = oneLine(part)
      // read without its filler, and with "la 1" as "1"; `said` keeps their words
      const seg = plain(words).replace(/^(?:la|el|the)\s+(?=\d)/i, '')
      if (!seg) continue
      const m = REF_HEAD.exec(seg)
      const mark = Boolean(m) && (Boolean(m[3].trim()) || /^\(?\d+[a-h]?\)/i.test(seg))
      // "7 days" is an amount and no question 7: "2. no, 7 days" was on record as "2. no"
      // and so is "el 2 de mayo", a day
      const amount = Boolean(m) && !mark && !m[2] && (quantities(`${m[1]} ${m[4]}`).size > 0 || MONTH.test(fold(m[4])))
      if (m && !isFigure(m) && !amount && (mark || !m[4] || ANSWER_WORD.test(m[4]) || /^\(?[a-h]\)?[.)]?(?:\s|$)/i.test(m[4]) || m[4].split(/\s+/).length <= 3)) {
        refs.push({ n: Number(m[1]), opt: (m[2] || '').toLowerCase(), own: oneLine(m[4]).replace(/^[-–—]\s+/, ''), all: m[4] ? '' : oneLine((REF_HEAD.exec(words) || [])[4]), said: words, mark })
        continue
      }
      // "sí al 3" says yes to it. "question 3" only names it: the words after it are the answer, and
      // the words before it are none, or a pick's ("go with option 2"). "ok for 2 days", "question 2
      // in the survey has a typo" and "fix question 2" are read whole, and read as no answer.
      const s = REF_SAID.exec(seg)
      if (s) {
        const before = oneLine(seg.slice(0, s.index)), after = oneLine(seg.slice(s.index + s[0].length)).replace(/^[.):=,\-–—]+\s*/, '')
        const own = s[1] ? `${s[1]} ${after}`.trim() : [...askWords(before)].every(saidWith) ? after : seg
        refs.push({ n: Number(s[2]), opt: (s[3] || '').toLowerCase(), own, said: words, mark: false })
        continue
      }
      // words that run on after a comma belong to the answer before them: "5: no, use JSON". A line
      // of its own does too, unless it asks for work: "1. yes" and under it "add a dark theme"
      if (refs.length && (k || !ownWork({ text: '' }, seg))) refs[refs.length - 1].said = `${refs[refs.length - 1].said}, ${words}`
    }
  }
  return refs
}

// ── DOES IT READ AS AN ANSWER TO THAT QUESTION? ───────────────────────────────────
// One reader, for a numbered line (settleQuestions) and for a message after a question that is no
// item (answersQuestion). `q` is { text, options?, recommended? } and `said` the words, their number
// off. { key } when they answer it (`key` the option they pick, or ''), null when they do not or it is
// not clear. What does:
//   an answer and nothing else (saysAnswer, PHRASE): "yes", "no, use JSON", "drop it", "not yet". A
//     YES only to what a yes can answer (yesTo), and the number alone to less: it picks no option
//   one of its options, by key or by its words (viewOption, saysOption): "b", "postgres"
//   words that fit what it asked: nothing in them but the question's own words ("keep v1", "sqlite" to
//     "sqlite or postgres?"), a time ("next Friday"), the amount it asked for ("7 days"), or its
//     subject as "it" ("keep it until June", and "call it Toolbox" when it asked what)
//   `weak`: up to three words, to a question that asks what, which, where… ("2. Toolbox"). So is a
//     line of a list of new work ("2. dark theme"), and nothing in the words tells the two apart, so
//     it counts only on its own or beside lines that do answer (settleQuestions).
// Only the words up to the first stop, or to a "but", "until", "because", are read: what comes after
// them is why, or when, and the record keeps all of it.
const YES_WORD = /^(?:yes|yeah|yep|y|s[ií]|ok|okay|dale|sure|claro|go ahead|go for it|do it|do(?!\s+not)|hazlo|adelante|de una|correct|right|agreed|de acuerdo|vale|perfecto?|fine|good|bien|of course|por supuesto|definitely|absolutely)(?![\wáéíóúñ])\s*/i
const PHRASE = /^(?:(?:do|do it|do that|do so|go for it|let'?s do (?:it|that)|hazlo|adelante|do not|don'?t(?: do it)?|no lo hagas|not (?:yet|now|needed)|no (?:todav[ií]a|a[uú]n|yet)|(?:already |i )?did(?: it)?|already done|ya lo hice|never|nunca|todav[ií]a no|a[uú]n no|definitely|absolutely|of course|por supuesto|ya est[aá])(?: (?:please|por favor|now|ya))?)$/i
const CLAUSE_END = /[.!;,:](?:\s|$).*$|\s[-–—]\s.*$/
const RUN_OFF = /\s+(?:but|pero|if|si|only|solo|s[oó]lo|for|para|after|before|until|hasta|once|when|cuando|because|porque|since|unless|so|luego)(?![\wáéíóúñ]).*$/i
const ONLY_IF = /^(?:but|pero|unless|only (?:on|in|for|if|after|with)|s[oó]lo (?:en|si|para|con))(?![\wáéíóúñ])/i
const upToStop = said => oneLine(said).replace(CLAUSE_END, '').replace(/\s+(?:tambi[eé]n|tampoco|too|as well)$/i, '')
const clause = said => {
  const c = upToStop(said)
  return ONLY_IF.test(c) ? '' : oneLine(c.replace(RUN_OFF, '').replace(/^(yes|yeah|yep|nope?|nah|s[ií]|ok|okay|sure|claro|dale|vale)\s+(?:and|y)\s.*$/i, '$1'))
}
// Work of its own: it opens with a verb that asks for work, and not the question's own verb ("merge
// #12" to "Should I merge #12 now?"), nor one done to what was asked about ("fix it next week").
const ASK_VERB_ES = /^(?:agrega|a[ñn]ade|arregla|corrige|haz|crea|cambia|actualiza|quita|borra|elimina|revisa|prueba|corre|sube|baja|mueve|renombra|escribe|reescribe|muestra|mu[eé]strame|manda|m[aá]ndame|env[ií]a|busca|lee|explica|expl[ií]came|dime|investiga|limpia|instala|despliega|publica|mergea|abre|cierra|termina|mejora|pon|saca|mete|necesito que|quiero que|puedes|podr[ií]as)(?![\wáéíóúñ])/i
function ownWork(q, said) {
  const t = plain(oneLine(said)).replace(LEAD_IN, '')
  const m = ASK_VERB.exec(t) || ASK_VERB_ES.exec(t)
  if (!m || /^\s+(?:it|them|this|that)(?!\w)/i.test(t.slice(m[0].length))) return false
  const verb = [...askWords(m[0])]
  return !verb.length || !askWords(q.text).has(verb[0])
}
// What a question asks for: `which`, a thing (what, which, where, when, who…); `either`, one of the
// things it names ("sqlite or postgres?"); '' a yes or a no, or a step with no question in it.
// "When the hold is live, should I ship it?" opens with "when" and asks for a yes.
const WH = /(?:^|[,;:.(!?-]\s*|\s(?:and|so|but|y|e|entonces|pero)\s)(?:(?:on|in|at|to|for|from|with|by|about|en|a|de|con|por|para|desde|hasta)\s+)?(?:what|which|who|whom|whose|when|where|why|how|que|cual|cuales|quien|quienes|cuando|donde|como|cuanto|cuanta|cuantos|cuantas)\s/
const THEN_ASKS = /,\s*(?:and\s+|then\s+)?(?:should|shall|can|could|may|do|does|did|is|are|will|would|want|ok to|okay to)\s/
function asksFor(text) {
  const asks = (oneLine(text).match(/[^.?!？]*[?？]/g) || []).map(s => fold(s.slice(s.lastIndexOf('¿') + 1)).trim())
  if (asks.some(s => WH.test(s) && !THEN_ASKS.test(s))) return 'which'
  return asks.some(s => /\s(?:or|o|u)\s+(?!not?\b)/.test(s)) ? 'either' : ''
}
// What a yes answers: a yes-or-no question, a step ("1" is done, or will do), or the option the record
// says is recommended. Never which of several things: that would be a pick nobody made.
const RECOMMENDS = /\b(?:recommend(?:ed)?|i suggest|recomiendo|recomendad[oa]|sugiero)\b/i
function yesTo(q) {
  const opts = q.options || []
  if (!opts.length) return !asksFor(q.text) || RECOMMENDS.test(q.text) ? { key: '' } : null
  const said = opts.filter(o => RECOMMENDS.test(o.text))
  const key = q.recommended || (said.length === 1 ? said[0].key : '')
  return key && optionText(q, String(key)) ? { key: String(key) } : null
}
const WHEN = askWords('today tomorrow tonight soon monday tuesday wednesday thursday friday saturday sunday weekend week month morning afternoon evening noon january february april june july august september october november december hoy mañana pronto lunes martes miercoles jueves viernes sabado domingo semana mes finde tarde noche enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre')
const UNITS = askWords('min mins minute minutes minuto minutos hr hrs hour hours hora horas day days dia dias week weeks semana semanas slide slides diapositiva diapositivas')
// Words a pick or an answer is made with, beside PICKS: they say nothing of what was picked.
const SAID_WITH = askWords('call name set leave put stay only just instead except menos excepto think guess creo better best sounds looks around about max next proximo proxima siguiente version deja ponlo llamalo solo mejor thing already')
const saidWith = w => PICKS.has(w) || SAID_WITH.has(w) || AFTER_ANSWER.has(w) || ANSWER_WORD.test(w)
// The question's subject, as "it": the verb and the pronoun, in English, or a Spanish verb's ending.
const IT_VERB = /^\s*(?:(?:just|let'?s)\s+)?([a-z]+)\s+(?:it|them)(?!\w)\s*|^\s*(?:ll[aá]ma|n[oó]mbra|pon|d[eé]ja|[uú]sa|mant[eé]n|gu[aá]rda|haz|s[uú]be|c[oó]rre|m[aá]nda|qu[ií]ta|b[oó]rra|c[aá]mbia|m[uú]eve)(?:lo|la|los|las|le|les)(?![\wáéíóúñ])\s*/i
const ASKS_NAME = /\b(?:names?|named|rename|call|called|title|label|nombre|titulo|llam\w+)\b/
function answerTo(q, said, opt = '') {
  if (opt) return optionText(q, opt) && !ownWork(q, said) ? { key: opt } : null
  const c = clause(said), options = Boolean(q.options && q.options.length)
  // the number alone, or with only a condition ("2 but only on staging"): a yes to what a yes answers.
  // Under options, or "sqlite or postgres?", it says which question and not what they chose.
  if (!c) return options || asksFor(q.text) ? null : { key: '' }
  if (ASKS.test(c)) return null
  if (options) { const key = viewOption(q, '', c); if (key && saysOption(q, key, c)) return { key } }
  const yes = YES_WORD.exec(c)
  if (PHRASE.test(c) || ALL_OF.exec(c)?.[0] === c || (saysAnswer(c) && !/^use$/i.test(c))) {
    return !yes ? { key: '' } : yesTo(q) || (c.length > yes[0].length ? answerTo(q, c.slice(yes[0].length)) : null)
  }
  if (options) return null
  const kind = asksFor(q.text), asked = askWords(q.text)
  const extra = t => [...askWords(t)].filter(w => !asked.has(w) && !saidWith(w) && !WHEN.has(w) && !UNITS.has(w) && !/^\d+$/.test(w))
  const it = IT_VERB.exec(c)
  if (it) {
    const verb = !it[1] || !ASK_VERB.test(it[1]) || asked.has([...askWords(it[1])][0])
    // "fix it" answers. "fix it so the header sticks" goes on as work, so past a verb that asks for
    // work the whole clause is read
    if (!extra((verb ? c : upToStop(said)).slice(it[0].length)).length && (kind !== 'which' || verb)) return { key: '' }
    if (verb && (kind === 'which' || (/^(?:call|name|title|label|ll|n[oó])/i.test(c) && ASKS_NAME.test(fold(q.text))))) return { key: '' }
  }
  const words = [...askWords(c)], same = words.filter(w => asked.has(w) && !saidWith(w)), own = words.filter(w => asked.has(w))
  const how = /\b(?:how (?:long|much|many)|cuant[oa]s?)\b/.test(fold(q.text)), units = quantities(q.text)
  const amount = [...quantities(c)].some(u => how || units.has(u)) || (how && /^\D{0,12}\d+\D{0,3}$/.test(c))
  if (!extra(c).length && (amount || words.some(w => WHEN.has(w)) || (kind || !ASKS.test(q.text) ? same.length > 0 : own.length > 1) || same.some(w => /\d/.test(w)))) return { key: '' }
  return kind === 'which' && !ownWork(q, c) && c.split(/\s+/).length <= 3 ? { key: '', weak: true } : null
}
// DOES A MESSAGE THAT NUMBERS NOTHING ANSWER THAT ITEM? (fleet-ledger sweep, over messages from weeks
// ago.) answerTo is told which question by the number; here nothing says it, and "ya está" answers
// any step. So one sentence of it has to read as an answer (answerTo, and not a weak one) and name
// the item too: two of its own words, or one option by that option's word. A question that offers two
// things takes one of them, and one that asks which takes a day or an amount: "keep the webhook log"
// names both and answers neither. And no other item asked of the person before it (`asked`) may be
// named as well by the same sentence. No model: the same words and the same items read the same.
//   { words, option, pick } or null; `pick` is what they chose, to tell a change of mind.
const sentencesOf = t => String(t || '').split(/\n+|(?<=[.!;])\s+/).map(oneLine).filter(Boolean)
const lastWord = t => [...askWords(t)].pop(), firstWord = t => [...askWords(t)][0]
function sidesOf(text) {
  const m = /^(.*?)[\s,]+(?:or|o|u)\s+(.*)$/.exec(fold((oneLine(text).match(/[^.?!？]*[?？]/g) || []).pop() || ''))
  return m ? [lastWord(m[1]), firstWord(m[2])] : []
}
function speaksTo(q, sentence) {
  if (ASKS.test(sentence) || REF_HEAD.test(sentence) || ownWork(q, sentence)) return null
  const a = answerTo(q, sentence)
  if (!a || a.weak) return null
  const said = askWords(sentence), asked = askWords(q.text), names = anchorsOf(q.text)
  if (names.size && [...anchorsOf(sentence)].some(w => !names.has(w) && !/^\d+$/.test(w))) return null      // about something else's
  const named = [...said].filter(w => asked.has(w) && !saidWith(w)).length
  const no = NOT.test(clause(sentence)) || /^(?:no|nope|not|don'?t|do not|never|nunca|todav[ií]a no|a[uú]n no)(?![\wáéíóúñ])/i.test(sentence)
  if (q.options && q.options.length) {
    const own = optionsNamed(q, sentence)
    return a.key && own.length === 1 && own[0] === a.key ? { named: named + 1, option: a.key, pick: a.key } : null
  }
  if (named < 2) return null
  const kind = asksFor(q.text)
  if (kind === 'which') return quantities(sentence).size || [...said].some(w => WHEN.has(w)) ? { named, option: '', pick: foldWords(sentence) } : null
  if (kind !== 'either') return { named, option: '', pick: no ? 'no' : 'yes' }
  const side = sidesOf(q.text).filter(w => w && said.has(w))
  return side.length === 1 ? { named, option: '', pick: side[0] } : null
}
export function answersItem(q, message, asked = []) {
  const text = requestText(message)
  if (!text || ackOnly(text) || pasteOnly(text) || replyOf(message)) return null
  for (const s of sentencesOf(text)) {
    const mine = speaksTo(q, s)
    if (!mine || asked.some(o => o.id !== q.id && !sameAsk(o.text, q.text) && (speaksTo(o, s) || { named: 0 }).named >= mine.named)) continue
    return { words: s.replace(/[.!;,]+$/, ''), option: mine.option, pick: mine.pick }
  }
  return null
}
// The numbers a short message picks: "vamos con la 2", "ok, 1 then", "2 but only on staging". A number
// that counts something ("add 2 more tests", "2 tests fail"), names a page or a version, or marks a
// line of the message's own list is none of them.
const NUM_BEFORE = /(?:^|[,;.!]\s*|(?:^|\s)(?:the|la|el|las|los|option|opcion|number|numero|with|con|go|do|pick|choose|take|use|prefer|want|usa|vamos|dale|yes|si|ok|okay|and|y|or|for|por|to|a|al|both|mejor|quiero|elijo|then|just|only|solo|say)\s+|#)$/
const NUM_AFTER = /^\)?(?:\s*(?:$|[,;!]|\.(?:\s*$))|\s+(?:then|first|please|pls|but|pero|and|y|or|if|si|only|solo|with|con|for|para|after|until|hasta|now|ya|because|porque|since|primero|mejor|instead|thanks|gracias|sounds|suena|looks|(?:is|es|esta) (?:fine|good|better|best|ok|mejor|bien))(?!\w))/
function pickedNumbers(said) {
  const t = fold(said)
  return [...t.matchAll(/(?<![\w.:/+$-])(\d{1,2})(?![\w:/%$])/g)]
    .filter(m => NUM_BEFORE.test(t.slice(0, m.index)) && NUM_AFTER.test(t.slice(m.index + m[0].length))).map(m => Number(m[1]))
}
const optionText = (q, key) => ((q.options || []).find(o => o.key === key) || {}).text || ''
const answered = (i, a, at) => ({ ...i, state: 'done', closedAt: at, closedBy: 'person', answer: { ...a, at } })
// A REPLY THAT NAMES ITS ITEM: the phone's and the desk's reply box (web/ui/queue.jsx replyText)
// sends `Re your ledger item <id>: "<its text>"` and then the person's words. The id is the
// ledger's, not the question's number in its turn, so read as a numbered answer it would settle
// whichever question of the latest turn happened to carry that number. It settles that item, from
// any turn, and nothing else.
const REPLY_HEAD = /^\s*Re your ledger item (\d+): "[^\n]*"\s*(?:\n([\s\S]*))?$/
export function replyOf(text) {
  const m = REPLY_HEAD.exec(String(text || ''))
  return m ? { id: m[1], said: oneLine(m[2] || '') } : null
}
function optionPicked(q, said) {
  const m = /^\(?([a-h]|\d{1,2})\)?(?:[.):]|\s|$)/i.exec(said)
  if (m && optionText(q, m[1].toLowerCase())) return m[1].toLowerCase()
  const o = (q.options || []).find(x => oneLine(x.text).toLowerCase() === said.toLowerCase())
  return o ? String(o.key) : ''
}
// `yes`: what a yes and nothing else speaks to. 'all', when the turn's questions are the last thing
// said to the person (register.js yesOf): every one of them that a yes answers (yesTo). 'one', when
// that is not known: the turn's only question. '', when something else has been asked of them since: a
// yes is as likely to that, and the judge reads it beside what was said. An "ok" is a yes to one
// question, and to several it is as often an acknowledgement (ackOnly), so it answers none.
//   `sentAt`: when the words were sent, for a message that waited in the fleet's queue. The turn it
// waited behind may have asked since, and its "2" is no answer to that turn's second question.
export function settleQuestions(ledger, text, { at, choiceTurn, yes = 'all', sentAt = 0 }) {
  const reply = replyOf(text)
  if (reply) {
    const q = standsFor(ledger, reply.id)
    if (!forYou(q) || !reply.said) return null
    const key = optionPicked(q, reply.said), o = key ? optionText(q, key) : ''
    const a = { text: excerpt(o && !reply.said.includes(o) ? `${reply.said} (${o})` : reply.said, 200), ...(key ? { option: key } : {}) }
    return { ledger: wakeAwaiting({ ...ledger, items: ledger.items.map(i => (i === q ? answered(i, a, at) : i)) }, [q.id], reply.said, at), ids: [q.id] }
  }
  if (!choiceTurn) return null
  const asked = ledger.items.filter(i => i.source === QUESTION && i.state === 'open' && i.turnId === choiceTurn && !(sentAt && sinceOf(i) >= sentAt))
  if (!asked.length) return null
  const whole = requestText(text), said = plain(whole)      // what is recorded, and what is read
  if (!said || whole.length > ANSWER_MAX) return null
  const one = asked.length === 1 ? asked[0] : null
  // The question whose options are numbers: the turn's only one, or its closing choice (a turn
  // can list what waits on the person and then ask "1 (…), 2 (…) or 3 (…)?"; "2" is the pick,
  // the last thing asked, and never the second line of the list).
  const choices = asked.filter(i => i.via === 'choice' && !i.n)
  const choice = one && !one.n ? one : choices.length === 1 ? choices[0] : null
  const picks = new Map()
  const pick = (q, key, words) => {
    const o = key ? optionText(q, key) : ''
    picks.set(q.id, { text: excerpt(o ? `${words} (${o})` : words, 200), ...(o ? { option: key } : {}) })
  }
  const sayYes = qs => { for (const q of qs) { const a = yesTo(q); if (a) pick(q, a.key, whole) } }
  const spoken = yesSaid(said)
  if (spoken && spoken.all) {
    // "both" is both questions, or both things the one question offers, and "all" its every option
    if (one && one.options && one.options.length) pick(one, '', whole)
    else if (!spoken.of || spoken.of === asked.length) sayYes(asked)
    else if (one) pick(one, '', whole)
  } else if (spoken) {
    if (one) { if (yes) sayYes([one]) }
    else if (yes === 'all' && !ackOnly(said)) sayYes(asked.filter(q => ASKS.test(q.text)))
  } else {
    const refs = answerRefs(text), weak = []
    let not = 0             // lines that name a question and do not answer it
    let last = ''           // the line before, when it was a yes or a no and nothing else
    for (const r of refs) {
      const line = echoed(r.own, last, r.said.includes(',')), { echo, own } = line
      last = line.last
      if (echo && !own) { not++; continue }
      const key = String(r.n)
      if (choice && optionText(choice, key)) {
        // "2 no" turns that option down, and says nothing of which they want
        const c = own && clause(own)
        if (c && (NOT.test(c) || (!saysAnswer(c) && !saysOption(choice, key, c)))) { not++; continue }
        // "1 and 2" to one choice is both, and not the last one named
        pick(choice, picks.has(choice.id) ? '' : key, picks.has(choice.id) ? whole : r.said)
        continue
      }
      const q = asked.find(i => Number(i.n) === r.n)
      const a = q && (answerTo(q, own, r.opt) || (r.all && answerTo(q, r.all)))
      if (!a) not++
      else if (a.weak) weak.push([q, r])
      else pick(q, a.key, echo ? `${r.said} (${own})` : r.said)     // "3 también" alone says nothing of what
    }
    // "2. Toolbox": alone, or beside lines that answer. Nobody numbers one request.
    if (!not && weak.every(([, r]) => r.mark) && (picks.size || (refs.length === 1 && REF_HEAD.test(said)))) for (const [q, r] of weak) pick(q, '', r.said)
    const letter = /^\(?([a-h])\)?[.)]?$/i.exec(said)
    // "ok go with 2" to the one question whose options are numbered: the one number it names,
    // when that number is one of the options. Short replies only: past a line it is a new ask.
    const nums = choice && !refs.length && said.length <= 60 ? [...new Set(pickedNumbers(said))] : []
    if (!picks.size && one && letter && optionText(one, letter[1].toLowerCase())) pick(one, letter[1].toLowerCase(), whole)
    else if (!picks.size && nums.length === 1 && optionText(choice, String(nums[0]))) pick(choice, String(nums[0]), whole)
    // "la primera", "the second one": the option it names and nothing else, read as a line's words are.
    // A word that answers anything ("wait") names none, though "wait a week" is one of them
    else if (!picks.size && !refs.length && one && !saysAnswer(said)) { const k = viewOption(one, '', said); if (k && saysOption(one, k, said)) pick(one, k, whole) }
  }
  if (!picks.size) return null
  return { ledger: wakeAwaiting({ ...ledger, items: ledger.items.map(i => (picks.has(i.id) ? answered(i, picks.get(i.id), at) : i)) }, [...picks.keys()], said, at), ids: [...picks.keys()] }
}

// An answer given outside the conversation: the phone's or the desk's option button, or
// `fleet-ledger answer <id> "<words>"`. A question is answered (done, the person's); a request
// held waiting on them is the agent's move again, with their words as a reply. Either way the
// session is told in a message of its own (the caller sends it), and this is the ledger's half.
//   ANSWERED ALREADY IS ANSWERED, not a failure. The phone tells the session first and marks the
// item after, and the telling is the owner's own words, which settle the question as they land
// (settleQuestions reads `Re your ledger item <id>`): by the time the mark arrives the item is
// done, and reading that as "not waiting on the person" put a red "could not mark it answered"
// under an answer that had worked. `already` says so, so a caller that would also tell the session
// (/ledger answer, fleet-ledger answer) tells it nothing a second time.
//   `words` is the answer as it is said to the session: an option alone ("b", or --option b with
// no words) is said as the option's line, "b) hold it for the next release", the line the phone's
// option button sends, so the record and the message are the same words.
export function answerItem(ledger, id, text, { nowMs, option = '' }) {
  const it = standsFor(ledger, id)
  if (!it) return { ledger: null, said: `ledger: no item ${id}` }
  if (it.source === QUESTION && it.state === 'done' && it.closedBy === 'person' && it.answer) {
    return { ledger, item: it, already: true, words: it.answer.text, said: `ledger: ${it.id} was already answered: ${excerpt(it.answer.text, 80)}` }
  }
  // A request held on the person is the agent's, but answering it by hand still hands it back.
  if (!forYou(it) && !(it.state === 'waiting' && owes(it))) return { ledger: null, said: `ledger: item ${it.id} is not waiting on the person (${it.state})` }
  const given = String(option || '').trim().toLowerCase()
  if (given && it.options && !optionText(it, given)) return { ledger: null, said: `ledger: ${it.id} has no option "${given}" (${it.options.map(o => o.key).join(', ')})` }
  const typed = oneLine(text)
  // A bare key typed as the answer ("b", "(b)", "b)") is that option, as a reply in the chat is;
  // one the item does not have is a slip of the key, never the words "z" recorded as a decision.
  const key = given || (it.options && typed ? optionPicked(it, typed) : '')
  const lone = /^\(?([a-z0-9])\)?[.):]?$/i.exec(typed)
  if (!key && lone && it.options) return { ledger: null, said: `ledger: ${it.id} has no option "${lone[1].toLowerCase()}" (${it.options.map(o => o.key).join(', ')})` }
  const bare = key && typed.replace(/[().:\s]/g, '').toLowerCase() === key
  const words = key && optionText(it, key) && (!typed || bare) ? `${key}) ${optionText(it, key)}` : typed
  if (!words) return { ledger: null, said: `ledger: ${it.id} not answered: the answer is empty` }
  const o = key ? optionText(it, key) : ''
  const next = it.source === QUESTION
    ? answered(it, { text: excerpt(o && !words.includes(o) ? `${words} (${o})` : words, 200), ...(o ? { option: key } : {}) }, nowMs)
    : { ...answeredBy(reopened(it)), woke: nowMs, replies: [...(it.replies || []), { at: nowMs, text: excerpt(words, 200), source: 'user', asked: excerpt(it.text, 400) }].slice(-3) }
  const out = { ...ledger, items: ledger.items.map(i => (i === it ? next : i)) }
  return { ledger: it.source === QUESTION ? wakeAwaiting(out, [it.id], o && !words.includes(o) ? `${words} (${o})` : words, nowMs) : out, item: it, words, said: `ledger: ${it.id} answered` }
}

// What the session is told when the person answers one of its items outside the chat: the
// phone's reply box and option buttons (web/ui/queue.jsx replyText is this shape, and must stay
// it), /ledger answer in the pane and fleet-ledger answer. replyOf reads it back on arrival, so
// the answer is bound to the item by its id and never read as "1 a" against whatever the latest
// numbered list was.
export const replyFor = (item, words) => `Re your ledger item ${item.id}: "${oneLine(item.text)}"\n\n${String(words || '').trim()}`

// ── ANSWERED FROM /ledger, BY THE NUMBERS IT PRINTED (personLedger) ───────────────
// The list /ledger prints is the one in front of the person, and it is not the last turn's: it
// holds what every turn left open, numbered from 1 in its own order. "2" typed under it used to be
// read against the last turn's numbering (settleQuestions), so it answered another question, or
// none. So the ids it printed are kept, in order (`view`: { ids, yours, chat }, register.js), and a
// number answers the row that carried it.
//   FROZEN as printed: a row answered since is not renumbered away, so "3" is row 3 after "1" is.
//   `chat` says how the list stands to the conversation. 'front': nothing has come between, so a
// "yes", a lone letter and "yes to all" speak to it too. 'later': a turn that asked nothing has
// ended since, and only a number does. '': a later turn asked something, or numbered lines of its
// own (ownNumbers), and a number means that turn's again. A number never falls through from this
// list to an older turn's.
//   WHAT COUNTS AS AN ANSWER is held tighter than under a turn's own questions. The list stays good
// for several messages, and the next one is as often work of its own, numbered: "1. fix the login
// page", "2. add a dark mode", typed right after /ledger, closed rows 1 and 2 as answered. A row
// closes only when the person answers it, so a number is never enough with words after it. What is:
//   the row alone ("2"), its option ("2 b", "2. postgres"), an answer and nothing else ("2. yes",
//   "2. drop it"), or any words after the colon the list itself tells them to type ("2: next week"),
//   unless those open as work of their own ("1: make the header smaller", ownWork).
// "1. drop the old login page" opens with an answer's word and is a request, and so is "3. a dark
// mode" on a row with an option a: the words have to BE the answer (saysAnswer, saysOption), in
// every state of the list. Anything else leaves the row open, and the session asks.
//   A row with options that is given none of them STAYS OPEN too: "2" there says which question
// and not what they chose, and recorded as the answer it would be a decision nobody made.
//   THE SESSION IS TOLD which item each number was (`note`): the list is on the person's screen and
// not in the conversation, so a bare "2" would be read against whatever list the agent wrote last.
export const VIEW_HEAD = '[ghostfleet ledger: answered from /ledger]'
const VIEW_WORD = /^(?:done|listo|hech[oa]|approved?|aprobad[oa]|merged?)\b/i
const VIEW_SAID = /^(?:(s[ií]|yes|no|ok|okay|dale)\s+(?:al|a la|a|to|for|on|en|para el|para la)|question|pregunta|punto|row|fila|number|n[uú]mero)\s+(\d{1,3})(?:\s*([a-h]))?(?=$|[\s.,:;)!])([\s.,:;)!]*)(.*)$/i
// Words an answer runs on with, and a request does not start with.
const RUNS_ON = /^\s+(?:please|por favor|thanks|gracias|but|pero|and|y|if|si|only|solo|s[oó]lo|with|con|for|para|after|until|hasta|now|ya)(?![\wáéíóúñ])/i
const AFTER_ANSWER = new Set('it that this them these those ahead do please por favor thanks thank you gracias eso esto asi hazlo de acuerdo now ya already today yesterday hoy ayer for to by me not yet need thing with'.split(' '))
const PICKS = askWords('use go with keep take pick choose want prefer let lets option opcion choice one first second third fourth primer primera primero segunda segundo tercer tercera tercero cuarta cuarto please mejor usa usemos vamos con')
// The words, up to their first full stop, are an answer and nothing else. "yes" may go on ("1. yes
// do it"); every other word an answer opens with opens requests too: "use", "drop", "merge", "all",
// "ok" ("1. OK button is cut off"), and "si", which is also "if".
function saysAnswer(said) {
  if (/^(?:yes|yeah|yep|nope|sí)(?![\wáéíóúñ])/i.test(said)) return true
  const words = fold(said.split(/[.!:](?:\s|$)|\s[-–—]\s/)[0]).split(/[^a-z0-9]+/).filter(Boolean)
  const word = w => ANSWER_WORD.test(w) || VIEW_WORD.test(w)
  return words.length > 0 && word(words[0]) && words.every(w => word(w) || AFTER_ANSWER.has(w))
}
// ...or option `key` and nothing else: its key standing alone, or no word that is not that option's.
function saysOption(q, key, said) {
  const m = /^\(?([a-z0-9]{1,3})(\)?)(.*)$/i.exec(said)
  if (m && m[1].toLowerCase() === key && (m[2] || !m[3].trim() || /^\s*[.:,;–—-](?:\s|$)/.test(m[3]) || RUNS_ON.test(m[3]) || /^[b-df-h]\s/i.test(said))) return true
  const own = askWords(optionText(q, key))
  return [...askWords(said)].every(w => own.has(w) || PICKS.has(w))
}
// A turn that ended on numbered lines, asked or not: "2" typed under it is its second line.
export const ownNumbers = text => (String(text || '').match(/^\s*(?:[-*]\s+)?\**\d{1,3}[.)]\**\s+\S/gm) || []).length > 1
// { n, key, rest, said, sure }: `said` is its own words, before what a comma or a next line added to
// `rest`; `sure`, that they answer whatever the row is.
function viewRefs(text) {
  const body = unquote(String(text || '').replace(PASTE, ' '))
  if (!oneLine(body) || oneLine(body).length > ANSWER_MAX) return []
  const refs = []
  for (const line of numberedLines(body)) {
    for (const part of line.split(REF_SPLIT)) {
      const seg = oneLine(part)
      if (!seg) continue
      const m = REF_HEAD.exec(seg) || REF_HEAD.exec(plain(seg)), mark = m ? m[3].trim() : ''
      if (m && !isFigure(m)) {
        // "2 bro" is the row alone. After the colon they were told to type, "2: Buddy" is words
        const typed = oneLine(m[4]).replace(/^[-–—]\s+/, ''), said = plain(typed), key = (m[2] || '').toLowerCase()
        const rest = said || /[:=]/.test(mark) ? typed : ''
        refs.push({ n: Number(m[1]), key, rest, said: said || rest, sure: rest ? /[:=]/.test(mark) || saysAnswer(said) : !key, told: !saysAnswer(said) })
        continue
      }
      const s = m ? null : VIEW_SAID.exec(seg)
      if (s) {
        const said = oneLine(s[5])
        refs.push({ n: Number(s[2]), key: (s[3] || '').toLowerCase(), rest: said || seg, said, sure: !said || /:/.test(s[4]) || saysAnswer(said) || Boolean(s[1] && RUNS_ON.test(` ${said}`)) })
        continue
      }
      if (refs.length) refs[refs.length - 1].rest = oneLine(`${refs[refs.length - 1].rest}, ${seg}`)
    }
  }
  return refs
}
// The option of row `q` the words pick: its key first ("b", "b) …", a card's own "yes"), else the
// one option they name (optionsNamed). "a" is a key and a word: "2 a month", under "a) this Friday"
// and "b) a month", names both, and picks neither.
function viewOption(q, key, rest) {
  if (!q.options || !q.options.length) return ''
  if (key && optionText(q, key)) return key
  const first = (/^\(?([a-z0-9]{1,3})\)?(?=$|[\s.):,;–—-])/i.exec(rest) || [])[1]
  const lead = first && optionText(q, first.toLowerCase()) ? first.toLowerCase() : ''
  const named = rest ? optionsNamed(q, rest) : []
  if (lead && !(lead === 'a' && /^a\s+\w/i.test(rest) && named.some(k => k !== 'a'))) return lead
  return named.length === 1 ? named[0] : ''
}
// { ledger, ids, note, about } for a message that speaks to the list, `ids` what it answered (none,
// when it named a row and gave no answer); null for one that does not. Held to the list's own rows:
// a session's request on the list (`/ledger all`) is closed by command, never by a number in chat.
export function answerFromView(ledger, text, { at, view }) {
  const rows = view && view.chat ? (view.ids || []).slice(0, Number(view.yours) || 0) : []
  if (!rows.length) return null
  const front = view.chat === 'front', whole = requestText(text), said = plain(whole), yes = yesSaid(said)
  const open = rows.map((id, k) => ({ row: k + 1, it: ledger.items.find(i => i.id === id) })).filter(r => forYou(r.it))
  const sole = open.length === 1 && rows.length === 1 ? open[0].it : null
  let picks = viewRefs(text).filter(r => r.n >= 1 && r.n <= rows.length || (sole && optionText(sole, String(r.n))))
  if (sole) picks = picks.map(r => (r.n === 1 && viewOption(sole, r.key, r.rest) ? r : optionText(sole, String(r.n)) ? { ...r, n: 1, key: String(r.n), byKey: true } : r))
  if (!picks.length && front && said && whole.length <= ANSWER_MAX) {
    const letter = /^\(?([a-h])\)?[.)]?$/i.exec(said)
    if (yes && yes.all && (!yes.of || open.length === yes.of)) picks = open.map(r => ({ n: r.row, key: '', rest: whole, said, sure: true }))
    else if (sole && letter && optionText(sole, letter[1].toLowerCase())) picks = [{ n: 1, key: letter[1].toLowerCase(), rest: '', said: '', sure: true }]
    else if (sole && yes && !yes.all) picks = [{ n: 1, key: '', rest: whole, said, sure: true }]
  }
  if (!picks.length) return null
  let next = ledger
  const ids = [], lines = [], about = [], seen = new Set()
  let own = 0   // lines that read as the message's own, and not as an answer
  let last = '' // the line before, when it was a yes or a no and nothing else
  for (const p of picks) {
    const line = echoed(p.said, last, p.rest.includes(','))
    last = line.last
    if (seen.has(p.n)) continue
    seen.add(p.n)
    const it = standsFor(next, rows[p.n - 1]), id = it ? it.id : rows[p.n - 1]
    const name = `${p.n} = ledger item ${id}${it ? `, "${excerpt(it.text, 160)}"` : ''}`
    // What the chat takes for an answer to that question (answerTo), this list takes: "2 not yet", "1
    // yes, 2 también". Only when it is sure (`weak`: "2. Toolbox" is as often a line of new work), and
    // never for a number that was itself the option: "2 not yet" turns that one down.
    const read = forYou(it) && !p.sure && !p.byKey && line.own ? answerTo(it, line.own, p.key) : null
    const taken = Boolean(read && !read.weak)
    const rest = taken && line.echo ? `${p.rest} (${line.own})` : p.rest
    const key = (it && viewOption(it, p.key, p.rest)) || (taken ? read.key : '')
    // "3b" is the option by its letter; a number that is itself the option has words to pass still.
    // "2: next week" is an answer because the list says to type it so. "1: make the header smaller" is
    // the same shape and a request (ownWork), and two of them closed rows 1 and 2.
    const answers = taken || (p.sure && !(p.told && it && ownWork(it, p.said))) || (key && ((p.key === key && !p.byKey) || saysOption(it, key, p.said)))
    if (!forYou(it) && !answers) continue
    if (!forYou(it)) { lines.push(`${name}: no longer open${it && it.answer ? `, answered "${excerpt(it.answer.text, 80)}"` : ''}. Nothing changed.`); continue }
    const opts = (it.options || []).map(o => `${o.key}) ${excerpt(o.text, 60)}`).join('; ')
    // Which row, and not what they chose: said to the session, and nothing recorded.
    const choice = !key && opts && (!p.rest || (yes && yes.all))
    const r = choice || !answers ? null : answerItem(next, id, rest || (key ? '' : String(p.n)), { nowMs: at, option: key })
    if (!r || !r.ledger) {
      if (!choice) own++
      lines.push(`${name}: STILL OPEN${choice ? `, they named the question and none of its options (${opts}). Ask which.` : `. What they wrote as ${p.byKey ? p.key : p.n} does not read as an answer to it: it is a request of its own, to be done as written. If it may be the answer, ask.`}`)
      continue
    }
    next = r.ledger
    ids.push(id)
    about.push(`"${excerpt(it.text, 160)}": ${r.words}`)
    // Told only "answered, 2", a session said back that the item was still open, and then that the
    // person had to close it: so the note says it is closed, and that nobody has to.
    lines.push(`${name}: ${p.rest || key ? `answered, ${excerpt(r.words, 200)}` : 'answered with its number alone, and closed on their list. Take it as a yes, or as done. If neither fits, say it is closed and ask it again.'}`)
  }
  if (!lines.length) return null
  // Told "their message answers the list" over a list of new work, the session would take each line
  // for the answer to the item beside it: said only when some of it does.
  const none = own === lines.length
  return {
    ledger: next, ids, about: about.join('; '),
    note: [
      VIEW_HEAD,
      none
        ? "The person's message has numbered lines, and so has the list /ledger printed on their own screen, which is not in this conversation. Nothing in the message was taken as an answer to that list:"
        : "The person's message answers the list /ledger printed on their own screen, which is not in this conversation. Its numbers:",
      ...lines,
      ...(ids.length ? ['What is answered is already recorded and closed: nobody has to close it. Act on it.'] : []),
      none ? 'Do what the message asks. Its numbers are its own, and are not to be read by that list.' : `Read the ${own ? 'other ' : ''}numbers in their message by that list.`,
    ].join('\n'),
  }
}
// The person's message against what is in front of them: the item it quotes (replyOf), the list
// /ledger printed, then the last turn's own questions, by number only when no list stands before
// them. { ledger, ids, note?, about? } or null, as settleQuestions answers.
export function settlePerson(ledger, text, { at, choiceTurn, view, yes = 'all', sentAt = 0 }) {
  if (view && view.chat && view.yours && !replyOf(text)) {
    const seen = answerFromView(ledger, text, { at, view })
    if (seen) return seen
    if (/\d/.test(requestText(text))) return null
    // the list is what is in front of them now, and it holds more than that turn's questions
    if (view.chat === 'front' && yes === 'all') yes = 'one'
  }
  return settleQuestions(ledger, text, { at, choiceTurn, yes, sentAt })
}

// ── ANSWERED IN THE PERSON'S OWN WORDS (judgePrompt's person section) ─────────────
// What the judge is shown on a turn that took in a message of the person's: the one that started
// it, and every one typed while it ran that it read (register.js personRow). With each, the end of
// what the agent had said before it, and what is open for them that was asked BEFORE it. Null when
// there is nothing to ask: no message, a reply the queue already bound to its item (replyOf), a
// bare acknowledgement, or nothing open.
//   BEFORE IS MEASURED BY THE MESSAGE'S OWN TIME, and not by its turn's start. A card asked in a turn
// is answered by a message typed later in that turn; what the turn asked after the message, or asked
// again, the agent itself still treats as open, so the message cannot be what answered it. For one that
// waited in the fleet's queue that is when it was sent, and not when the mod was handed it.
//   EVERY OPEN QUESTION CAN BE REACHED, IN AT MOST PERSON_BATCHES CALLS. Only the newest ten were
// shown, so with 85 open an answer to an older one could close nothing. Up to JUDGE_BATCH open, all
// are shown in the turn's first call, as they were: no call more. Past that they are put in order by
// rule (nearest) and shown ten a call, in PERSON_BATCHES calls at the most: 30 questions a turn.
// They ride on the calls the turn's own items make, so a turn costs whichever of the two is more
// and never their sum.
//   LEFT OUT, WHEN MORE THAN 30 ARE OPEN: those with the least in common with the messages (no word,
// number or option of theirs, or only words that most of the open questions have too), and of those
// the oldest. They stay open, and a later message that names one brings it to the front.
export const PERSON_BATCHES = 3
export const PERSON_CHARS = 1500
export const BEFORE_CHARS = 1200
// "ok", "thanks", "got it": an acknowledgement answers nothing, whatever a judge reads into it.
// A yes to the one question just asked is settled by number (settleQuestions), not here.
const ACK = /^(?:(?:ok(?:ay|ey|i)?|k+|thanks?|thank\s+you|thx|ty|gracias|got\s+it|entendido|cool|nice|great|genial|perfecto|bueno|vale|👍|🙏|👌)[\s,.!]*)+$/iu
export const ackOnly = text => ACK.test(plain(oneLine(text)))
const sinceOf = i => Math.max(Number(i.askedAgain) || 0, Number(i.at) || 0)
// A message that is nothing but a marked paste (requestText's `[pasted] ` form) holds no words of
// theirs. Another agent's report reaches a lead as a user turn whose whole body is one paste, and
// its words, quoted exactly, closed an item that waited on the person.
const pasteOnly = text => text.startsWith('[pasted] ')
// `messages`: [{ said, before, at }], `at` when the person sent it. A caller with one message may
// give it as `said` and `before`, with its turn's start and id in place of its time. `projects`: the
// fleet's own names, for telling an answer about another one (aboutAnother).
export function personView(ledger, { said, before = '', turnId = '', startedAt = 0, messages = null, projects = [], nowMs }) {
  const cut = (t, n) => (t.length > n ? `${t.slice(0, n - 401)} […] ${t.slice(-400)}` : t)
  const tail = t => (t.length > BEFORE_CHARS ? `…${t.slice(-(BEFORE_CHARS - 1))}` : t)
  const msgs = (messages || [{ said, before, at: startedAt, turnId }])
    .map(m => ({ ...m, text: requestText(m.said) }))
    .filter(m => m.text && !replyOf(m.said) && !ackOnly(m.text) && !pasteOnly(m.text))
    .map(m => ({ said: cut(m.text, PERSON_CHARS), before: tail(oneLine(m.before)), at: Number(m.at) || 0, turnId: m.turnId }))
  if (!msgs.length) return null
  const can = (m, i) => !(m.turnId && i.turnId === m.turnId) && !(m.at && sinceOf(i) >= m.at)
  const open = new Set(forYouItems(ledger, nowMs).map(r => r.id))
  const newest = (a, b) => sinceOf(b) - sinceOf(a) || Number(b.id) - Number(a.id)
  let found = ledger.items.filter(i => open.has(i.id) && msgs.some(m => can(m, i))).sort(newest)
  if (!found.length) return null
  if (found.length > JUDGE_BATCH) {
    const order = nearest(found, msgs, can)
    found = Array.from({ length: PERSON_BATCHES }, (_, k) => order.slice(k * JUDGE_BATCH, (k + 1) * JUDGE_BATCH).sort(newest)).flat()
  }
  const items = found.map(i => ({ id: i.id, text: i.text, ...(i.via ? { via: i.via } : {}), ...(i.options ? { options: i.options } : {}) }))
  const seen = msgs.map(m => ({ said: m.said, before: m.before, ids: found.filter(i => can(m, i)).map(i => i.id) })).filter(m => m.ids.length)
  return { said: seen.map(m => m.said).join('\n'), before: seen[0].before, items, messages: seen, projects }
}
// The view, one call's worth at a time.
export function personBatches(view) {
  const out = []
  for (let k = 0; view && k < view.items.length; k += JUDGE_BATCH) out.push({ ...view, items: view.items.slice(k, k + JUDGE_BATCH) })
  return out
}
// The questions a message is most likely to answer first: by the words and #numbers the two share, the
// question's own number, and an option of it that the message names. Each counts for less the more of
// the open questions have it, or "acme-web" in eighty of them would weigh as much as the one word that
// tells them apart. Alike in that, the newest first (`found` comes so).
function nearest(found, msgs, can) {
  const said = msgs.map(m => ({ m, words: new Set([...contentOf(m.said), ...numbersOf(m.said)]), numbers: pickedNumbers(m.said) }))
  const shares = found.map(i => {
    const texts = [i.text, ...(i.said || []), ...(i.options || []).map(o => o.text)]
    const own = new Set(texts.flatMap(t => [...contentOf(t), ...numbersOf(t)]))
    const out = new Set()
    for (const { m, words, numbers } of said) {
      if (!can(m, i)) continue
      for (const w of words) if (own.has(w)) out.add(w)
      if (i.n && numbers.includes(Number(i.n))) out.add(' number')
      if (optionsNamed(i, m.said).length) out.add(' option')
    }
    return out
  })
  const having = new Map()
  for (const s of shares) for (const w of s) having.set(w, (having.get(w) || 0) + 1)
  const score = shares.map(s => [...s].reduce((n, w) => n + 1 / having.get(w), 0))
  return found.map((i, k) => k).sort((a, b) => score[b] - score[a] || a - b).map(k => found[k])
}
// IS THE ANSWER ABOUT ANOTHER ONE? "yes, merge #172" is no answer to "Should I merge #171?", and a judge
// can pair the two on every other word. So where the sentence the quote is from names a pull request,
// a project, an environment or a date, and the question names one of that kind and none of these, the
// question stays open, said which. Not when the question asks for that very thing ("which day"), and not
// when the words answer it all the same (stillAnswers): most answers that name a second one do.
//   PROJECTS are the fleet's own (`projects`, from its projects files: register.js projectNames), one-word
// names too. A repo that is in no such file counts by its shape alone, a name with a repo's ending
// (acme-web, billing-svc), and then only beside one with the same first word, or one another item here
// has. "read-only" and "better-sqlite3" have a hyphen as well, and name no project.
//   A MONTH counts without a day ("the June report"). "may" and "march" are words of their own, so they
// count only after a word that a month follows, or with a capital inside a sentence.
const WEEKDAYS = ['monday lunes', 'tuesday martes', 'wednesday miercoles', 'thursday jueves', 'friday viernes', 'saturday sabado', 'sunday domingo'].map(d => d.split(' '))
const MONTHS = ['jan january ene enero', 'feb february febrero', 'mar march marzo', 'apr april abr abril', 'may mayo', 'jun june junio', 'jul july julio',
  'aug august ago agosto', 'sep sept september septiembre', 'oct october octubre', 'nov november noviembre', 'dec december dic diciembre'].map(m => m.split(' '))
const NO_MONTH_ALONE = new Set(['may', 'march', 'mar', 'ago'])
const names = groups => groups.flat().sort((a, b) => b.length - a.length).join('|')
const DAY_MONTH = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+|de\s+)?(${names(MONTHS)})\b|\b(${names(MONTHS)})\s+(\d{1,2})(?:st|nd|rd|th)?\b`, 'g')
const MONTH_ALONE = new RegExp(String.raw`\b(?:${names(MONTHS.map(ns => ns.filter(n => !NO_MONTH_ALONE.has(n))))})\b`, 'g')
const MONTH_OR_WORD = /\b(?:in|of|the|for|since|until|last|early|late|mid|en|de)\s+(may|march)\b/g
const MONTH_CAPITAL = /[a-z0-9,]\s+(May|March|Mar)\b(?!\s+(?:I|we|you|he|she|it|they|be)\b)/g
const WEEKDAY = new RegExp(String.raw`\b(?:${names(WEEKDAYS)})\b`, 'g')
const bare = t => oneLine(t).normalize('NFD').replace(/[̀-ͯ]/g, '')
// Each finder: [{ v, at, end }], what is named and where, in `t` as `bare` gives it.
function datesOf(t) {
  const w = t.toLowerCase(), out = []
  const month = name => MONTHS.findIndex(ns => ns.includes(name)) + 1
  const add = (m, v, len = m[0].length, at = m.index) => { if (!out.some(d => at < d.end && at + len > d.at)) out.push({ v, at, end: at + len }) }
  const word = m => add(m, { month: month(m[1].toLowerCase()) }, m[1].length, m.index + m[0].length - m[1].length)
  for (const m of w.matchAll(/\b\d{4}-(\d{2})-(\d{2})\b/g)) add(m, { month: Number(m[1]), day: Number(m[2]) })
  for (const m of w.matchAll(DAY_MONTH)) add(m, { month: month(m[2] || m[3]), day: Number(m[1] || m[4]) })
  for (const m of w.matchAll(WEEKDAY)) add(m, { weekday: WEEKDAYS.findIndex(ns => ns.includes(m[0])) + 1 })
  for (const m of w.matchAll(MONTH_ALONE)) add(m, { month: month(m[0]) })
  for (const m of w.matchAll(MONTH_OR_WORD)) word(m)
  for (const m of t.matchAll(MONTH_CAPITAL)) word(m)
  return out
}
// "May" and "14 May" can be one date; "May" and "June", or a weekday and a day of a month, are told apart.
const sameDate = (a, b) => (a.weekday || b.weekday ? a.weekday === b.weekday : a.month === b.month && (!a.day || !b.day || a.day === b.day))
const found = (t, re, v) => [...t.toLowerCase().matchAll(re)].map(m => ({ v: v(m), at: m.index, end: m.index + m[0].length }))
const prsOf = t => found(t, /#(\d+)\b|\b(?:pr|pull request)\s*#?(\d+)\b/g, m => m[1] || m[2])
const envsOf = t => found(t, /[a-z0-9]+(?:[.\-/]+[a-z0-9]+)*/g, m => m[0]).filter(e => RIVALS[0].has(e.v)).map(e => ({ ...e, v: e.v.startsWith('prod') ? 'production' : e.v }))
const REPO_NAME = /(?<![\w./-])(?!(?:web|api|app|rest|server|client)-)[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*[-_](?:web|api|svc|service|app|server|client|ui|db|infra|core|lib|sdk|cli|worker|backend|frontend|mobile|ios|android|site)(?![\w-])/g
function projectsOf(t, known) {
  const out = known.flatMap(name => {
    const n = bare(name).toLowerCase(), one = /^[a-z0-9]+$/.test(n)      // "docs/web" is a path, and no project "web"
    return found(t, new RegExp(String.raw`(?<![\w.${one ? '/' : ''}-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\w-]|\.\w${one ? '|/' : ''})`, 'g'), () => n)
  })
  return [...out, ...found(t, REPO_NAME, m => m[0]).filter(r => !out.some(k => r.at < k.end && r.end > k.at)).map(r => ({ ...r, shape: true }))]
}
// THE WORDS NAME ANOTHER ONE AND ARE THE ANSWER ALL THE SAME. `at`: where they first name it. When
//   a no comes first and what follows is itself no refusal: "no, merge #172 first" puts another in its
//     place, where "no, don't merge #172" speaks of #172 alone
//   the yes is over before the other is named: "yes, and production after that", "yes, once #172 is in"
//   the question's own subject is answered before it: "merge it and then rebase #172". Not where the
//     other belongs to the same act ("deploy it to production"), save a day, which is when to do it
//   the other comes as a second one: "yes, #172 can wait"
//   the question's date is the thing's ("the report of 14 May") and theirs the day to do it on
// Anything else is about the other one, and the question stays open: the safe side.
const NO_FIRST = /^(?:(?:no|nope|nah|neither|ninguno|ninguna|not (?:yet|now|until|before)|todavia no|aun no|wait|hold (?:on|off)|espera|don'?t(?=\s*[,;.]))(?![\w'])[\s,;:.]*)+/
const NEGATED = /\b(?:not|never|don'?t|doesn'?t|shouldn'?t|can'?t|won'?t|cannot|no|nunca)\b/
const THEN = String.raw`(?:and|then|after|before|once|when|while|until|but(?!\s+(?:only|for|in|on|to)\b)|y|luego|despues|antes|cuando|hasta|pero(?!\s+(?:solo|en|para)\b))`
const YES_OVER = new RegExp(String.raw`^${THEN}\b`)
const JUST_BEFORE = /\b(?:after|before|once|when|until|despues de|antes de|cuando|hasta)\s+(?:the\s+|el\s+|la\s+|pr\s+)?$/
const SECOND = /^\s*(?:(?:can|could|should|will|must|puede)\s+(?:wait|esperar|come (?:later|after|next))|later|next|too|also|as well|after(?:wards| that)|despues|luego|tambien)\b/
const ON_DAY = /\b(?:on|by|in|to|till|next|al|this|until|before|after|el|este|proximo|en|hasta)\s+$/
const THE_ONE = /\bones?\s+(?:on|by|in|from)\s+$/
const DO_IT = /\b([a-z]+)\s+(?:it|them)\b(?!['’]|\s+(?:is|was|has|can|should|will|would|looks|seems)\b)/g
const HAZLO = /\b(haz|publica|despliega|mergea|sube|manda|envia|deja|usa|pon|borra|quita|mueve|cambia|guarda|corre|cierra|lanza|saca|pasa)(?:lo|la|los|las)\b/g
const ANY_DO = new Set('do ship move push hold leave make take send release start run go'.split(' '))
function stillAnswers(q, said, at, kind, asked) {
  const t = said.toLowerCase(), head = t.slice(0, at)
  const no = NO_FIRST.exec(t)
  if (no && no[0].length <= at) {
    const from = Math.max(no[0].length, head.search(/[,;:][^,;:]*$/) + 1)      // the clause that names it
    return !NEGATED.test(t.slice(from).split(/[,;:]/)[0])
  }
  let rest = t, last = ''
  for (let m; (m = YES_WORD.exec(rest)); rest = rest.slice(m[0].length).replace(/^[\s,;:.]*(?:please\b|por favor\b)?[\s,;:.]*/, '')) last = m[0].trim()
  const yes = rest.length < t.length && t.length - rest.length <= at
  // "go ahead and deploy": the and goes on with the act
  if (yes && YES_OVER.test(rest) && !(/^(?:go ahead|adelante|do)$/.test(last) && /^(?:and|y)\b/.test(rest))) return true
  if (yes && (JUST_BEFORE.test(head) || SECOND.test(t.slice(at).replace(/^(?:pr |pull request )?#?[\w-]+/, '')))) return true
  const onDay = kind === 'date' && ON_DAY.test(head) && !THE_ONE.test(head)
  const verbs = askWords(q.text)
  for (const m of [...head.matchAll(DO_IT), ...head.matchAll(HAZLO)]) {
    if (m[0].includes(' ') && !ANY_DO.has(m[1]) && !verbs.has([...askWords(m[1])][0])) continue
    const between = head.slice(m.index + m[0].length)
    if (new RegExp(String.raw`(?:^|[\s,;.])${THEN}\b`).test(between) || (kind === 'date' ? onDay || !between.trim() : /[,;]/.test(between))) return true
  }
  return onDay && asked.every(d => !ON_DAY.test(d.head))
}
const IN_PLACE = /\b(?:instead|rather|en vez|en lugar|mejor)\b/
const ASKS_THAT = /\b(?:where|when|(?:which|what) (?:pr|pull request|project|repo\w*|service|app|env\w*|branch|day|date|week|month)|donde|cuando|(?:que|cual) (?:pr|proyecto|repo\w*|servicio|rama|entorno|dia|fecha|semana|mes))\b/
function aboutAnother(q, quote, msg, items, known = []) {
  if (asksFor(q.text) === 'which' && ASKS_THAT.test(fold(q.text))) return ''
  const asked = bare([q.text, ...(q.options || []).map(o => o.text)].join(' ; '))
  // The sentence of the quote, with the "No." that opened it when that stands alone.
  const all = sentencesOf(msg)
  const own = all.flatMap((s, k) => (` ${foldWords(s)} `.includes(` ${foldWords(quote)} `) ? [k && NOT.test(all[k - 1]) ? `${all[k - 1]} ${s}` : s] : []))
  const said = bare(own.length ? own.join(' ; ') : quote)
  if (IN_PLACE.test(said.toLowerCase())) return ''
  // "production", "Monday", and nothing else: put in the other's place
  const alone = !YES_WORD.test(said) && !NEGATED.test(said.toLowerCase()) && [...askWords(said)].every(w => saidWith(w) || WHEN.has(w) || RIVALS[0].has(w))
  const other = (kind, a, b, same = (x, y) => x === y) => {
    if (!a.length || !b.length || b.some(x => a.some(y => same(x.v, y.v)))) return false
    return !stillAnswers(q, said, Math.min(...b.map(x => x.at)), kind, a.map(x => ({ head: asked.toLowerCase().slice(0, x.at) })))
  }
  if (other('pull request', prsOf(asked), prsOf(said))) return 'pull request'
  const mine = projectsOf(asked, known), first = v => v.split(/[-_]/)[0]
  const here = r => !r.shape || mine.some(m => m.v === r.v || first(m.v) === first(r.v)) || items.some(i => i.id !== q.id && projectsOf(bare(i.text), []).some(x => x.v === r.v))
  if (other('project', mine, projectsOf(said, known).filter(here))) return 'project'
  if (alone) return ''
  if (other('environment', envsOf(asked), envsOf(said))) return 'environment'
  return other('date', datesOf(asked), datesOf(said), sameDate) ? 'date' : ''
}
// Which options of a card the words NAME: by key ("b", "la 2", "option b", "(b)"), by the
// option's own words, or by a word only that option has ("postgres" of sqlite/postgres). The
// judge's pick is kept only when the words name it too: an option recorded on an answer is a
// decision the fleet remembers for good (ownerAnswers), so it comes from what the person wrote.
const foldWords = t => fold(t).replace(/[^a-z0-9#]+/g, ' ').trim()
// "the second one", "la segunda": the option in that place on the card.
const ORDINALS = [/\b(?:first|primer[ao]?)\b/, /\b(?:second|segund[ao])\b/, /\b(?:third|tercer[ao]?)\b/, /\b(?:fourth|cuart[ao])\b/]
function optionsNamed(q, words) {
  const opts = (q.options || []).map(o => ({ key: String(o.key).toLowerCase(), text: o.text }))
  if (!opts.length) return []
  const named = new Set()
  const lead = optionPicked(q, oneLine(words))
  if (lead) named.add(lead)
  const w = fold(words)
  ORDINALS.forEach((re, k) => { if (opts[k] && re.test(w)) named.add(opts[k].key) })
  for (const o of opts) {
    const k = o.key.replace(/[^a-z0-9]/g, '')
    if (!k) continue
    const re = /^\d+$/.test(k)
      ? new RegExp(String.raw`(?<![\w.#$])${k}(?![\w.%:])`)
      : new RegExp(String.raw`\(${k}\)|(?<![\w'])${k}\)|\b(?:option|opcion|choice|la|el)\s+\(?${k}\b`)
    if (re.test(w)) named.add(o.key)
  }
  const sets = opts.map(o => [o.key, askWords(o.text)])
  const said = askWords(words)
  for (const [k, ws] of sets) {
    const own = [...ws].filter(x => !sets.some(([k2, ws2]) => k2 !== k && ws2.has(x)))
    if (own.some(x => said.has(x))) named.add(k)
  }
  return [...named]
}
// The judge's `answered`, held to what the person wrote. Each one closes only when: it was shown
// (`shown`) and is still open for the person; the words it quotes are not one line of a numbered list
// of new work (ownWork: a judge can pair "1. …" with question 1 as easily as the numbers did), nor
// about another pull request, project, environment or date than it names (aboutAnother); they
// are in the message (a quote
// the message does not contain is the judge's reading, not their answer, and the item stays; so
// is a pick that quotes nothing, which would close it on the whole message, held to no words);
// and the message is more than an acknowledgement. Closed as answerItem closes one, the person's
// words as the answer, `via` saying where they were read; then a request that waited on it is
// the session's move again (wakeAwaiting).
export function settleByPerson(ledger, picks, { nowMs, said, shown = [], via = 'chat', saidAt = 0, projects = [] }) {
  const msg = requestText(said)
  const out = { ledger, ids: [], refused: [] }
  if (!picks || !picks.length) return out
  if (!msg || ackOnly(msg)) return { ...out, refused: picks.map(p => ({ id: String(p.id), why: 'the message only acknowledges' })) }
  if (pasteOnly(msg)) return { ...out, refused: picks.map(p => ({ id: String(p.id), why: 'only pasted text, none of their words' })) }
  const hay = ` ${foldWords(msg)} `
  const listed = numberedLines(msg).map(l => REF_HEAD.exec(oneLine(l))).filter(m => m && !isFigure(m)).map(m => ({ own: oneLine(m[4]) }))
  let next = ledger
  for (const p of picks) {
    const id = String(p.id)
    const it = next.items.find(i => i.id === id)
    if (!shown.map(String).includes(id) || out.ids.includes(id)) { out.refused.push({ id, why: 'not one shown' }); continue }
    if (!it || !forYou(it)) { out.refused.push({ id, why: 'no longer open for the person' }); continue }
    const quote = oneLine(p.words)
    const q = foldWords(quote)
    if (!q) { out.refused.push({ id, why: 'no words quoted' }); continue }
    if (!hay.includes(` ${q} `)) { out.refused.push({ id, why: 'its words are not in the message' }); continue }
    const line = listed.length > 1 && listed.find(r => ` ${foldWords(r.own)} `.includes(` ${q} `))
    if (line && ownWork(it, line.own)) { out.refused.push({ id, why: 'its line is a request of its own' }); continue }
    // The sweep prints what a judge proposes for the person to read, and never closes on it.
    const another = via === 'chat' ? aboutAnother(it, quote, msg, next.items, projects) : ''
    if (another) { out.refused.push({ id, why: `its words are about another ${another}` }); continue }
    const words = quote
    const named = optionsNamed(it, words)
    const key = named.includes(String(p.option || '').toLowerCase()) ? String(p.option).toLowerCase() : named.length === 1 ? named[0] : ''
    const o = key ? optionText(it, key) : ''
    const text = excerpt(o && !fold(words).includes(fold(o)) ? `${words} (${o})` : words, 200)
    // closed now; answered when they said it (fleet-ledger sweep reads words from weeks ago, and
    // the memory's newest decision must not be an old one recorded late)
    const rec = answered(it, { text, ...(o ? { option: key } : {}), via }, nowMs)
    if (saidAt && saidAt < nowMs) rec.answer = { ...rec.answer, at: saidAt }
    next = { ...next, items: next.items.map(i => (i === it ? rec : i)) }
    out.ids.push(id)
  }
  if (out.ids.length) next = wakeAwaiting(next, out.ids, msg, nowMs)
  return { ...out, ledger: next }
}

// What the person sees as theirs, one row per for-you item, oldest first and a turn's questions
// in their order: the phone's list (fleet-serve /api/waiting, the team app's), the band's count
// (ledgerSummary) and the briefing (through ledgerChanges). No age limit: see FOR YOU.
//   A NUMBER NAMES ONE ITEM. Each turn numbers its questions from 1, and "1" typed in the chat answers
// the newest turn's (settleQuestions), so with two turns' questions open the list said "#1" twice and
// "answer by number" over both. `n` is given on the one that number answers, and on no other.
export function numberedTurn(ledger) {
  let turn = '', at = -1
  for (const i of ledger.items) {
    if (!forYou(i) || !i.turnId) continue
    const t = Number(i.listedAt) || Number(i.at) || 0
    if (t >= at) { turn = i.turnId; at = t }
  }
  return turn
}
export function forYouItems(ledger, nowMs) {
  const rows = [], order = new Map(), numbered = new Map()
  const last = numberedTurn(ledger)
  for (const i of ledger.items) if (forYou(i) && i.n && i.turnId === last && !numbered.has(Number(i.n))) numbered.set(Number(i.n), i.id)
  const held = holdersOf(ledger.items)
  for (const i of ledger.items) {
    // Theirs once the turn that made it is over, as everything owed is (owed).
    if (!forYou(i) || !owed(i, nowMs)) continue
    // A step says what to do for one held request: with that request moved on it asks nothing
    // (settleSteps closes it at the next write), and its card says what answering it unblocks.
    if (!stepLive(i, held, nowMs)) continue
    const h = held.get(i.id), since = Number(i.at) || 0
    // Made before items said what they are about: worked out here, from what the file still holds.
    const plain = saysAbout(i) ? i.plain : i.via === 'step' ? (saysAbout(h) && h.plain) || stepPlain(ledger, h, since) : turnPlain(ledger, i, { at: since, turnId: i.turnId })
    order.set(i.id, Number(i.n) || 0)
    rows.push({
      id: i.id, text: excerpt(i.text), source: i.source, at: Number(i.at) || 0, state: 'question',
      reason: i.via === 'step' ? excerpt(`unblocks: ${oneLine(h.text)}`, 160) : '',
      since: Number(i.askedAgain) || Number(i.at) || 0,
      ...(i.n && numbered.get(Number(i.n)) === i.id ? { n: Number(i.n) } : {}), ...(i.options ? { options: i.options } : {}), ...(i.explain ? { explain: i.explain } : {}),
      ...(plain ? { plain } : {}), ...(i.recommended ? { recommended: i.recommended } : {}),
    })
  }
  return rows.sort((a, b) => a.since - b.since || order.get(a.id) - order.get(b.id) || Number(a.id) - Number(b.id))
}

// ── EXPLÍCAME: one for-you item, explained by the session that raised it ──────────
// The person taps "explain" on an item and the SESSION THAT ASKED it says, in plain words and in
// their language, what is being decided, what each option causes and what it recommends. No other
// model: the one that asked is the one that knows. It is a prompt like any other, so it waits for
// its turn (fleet-send queues behind a running turn; /ledger explain submits once idle) and never
// interrupts one. Marked as an explain request by its delivery (`kind: "explain"`), never by its
// words; it makes no item, is not judged, and its turn's text is kept on the item (`explain`).
export const EXPLAIN_HEAD = '[ghostfleet ledger: explain'
export const explainOf = text => { const m = /^\s*\[ghostfleet ledger: explain (\d+)\]/.exec(String(text || '')); return m ? m[1] : '' }
const ES_WORDS = /\b(el|la|los|las|que|de|del|por|para|con|una?|es|esto|eso|pero|como|tambien|tenemos|puedes|hazlo|dale|porque|cuando|donde|ya|muy|ahora|hay|bien|aqui|todo|esta)\b/gi
const ES_MARKS = /[ñáéíóú¿¡]/gi
const EN_WORDS = /\b(the|and|is|are|to|of|it|that|this|with|for|you|can|please|should|what|how|why|when|we|do|does|not|just|make|fix)\b/gi
const count = (t, re) => (String(t).match(re) || []).length
export function langOf(text) {
  const t = String(text || '')
  return count(t, ES_WORDS) + count(t, ES_MARKS) > count(t, EN_WORDS) ? 'es' : 'en'
}
// The person's own words in this ledger. Not every `user` item is: one a session added itself
// (`addedBy`) is written in English whatever the person writes, and a lead that added a dozen
// read as an English writer to a Spanish one, so `ask` refused their language. A reply to a
// ledger item (replyFor) opens with an English header that quotes the item, which may be one of
// those: only what follows the quote is theirs, and a bare "a" or "2" says no language at all.
// A stored reply cut short before the quote closed gives nothing.
const theirs = text => {
  if (!/^Re your ledger item \d+: "/.test(text)) return text
  const end = text.lastIndexOf('" ')
  const said = end < 0 ? '' : text.slice(end + 2)
  return isBareChoice(said) ? '' : said
}
const ownWords = ledger => ledger.items.filter(i => i.source === 'user' && !i.addedBy).map(i => theirs(i.text)).filter(Boolean)
// The person's language is the one they write in here: their own last words in this ledger.
export function personLang(ledger, fallback = '') {
  const said = ownWords(ledger).slice(-12).join(' ')
  return said.trim() ? langOf(said) : fallback ? langOf(fallback) : 'en'
}
export function explainPrompt(item, { lang = 'en' } = {}) {
  const opts = (item.options || []).map(o => `${o.key}) ${o.text}`)
  return [
    `${EXPLAIN_HEAD} ${item.id}] The person tapped "explain" on ledger item ${item.id}, ${item.source === QUESTION ? 'a question you asked them' : 'something you are holding until they decide or act'}:`,
    `"${excerpt(item.text, 240)}"`,
    ...(opts.length ? [`Its options: ${opts.join('; ')}`] : []),
    ...(item.progress && item.progress.reason ? [`What you last said about it: ${excerpt(item.progress.reason, 160)}`] : []),
    `Explain this one item to them in plain, simple words${lang === 'es' ? ', IN SPANISH (they write in Spanish)' : ''}: what is being decided, what each option would cause, and which one you recommend and why. At most 120 words, no code and no jargon. Do not do any work or change anything, and do not answer other items: only explain. (The ledger keeps your answer for them.)`,
  ].join('\n')
}
export function markExplainAsked(ledger, id, { nowMs, lang }) {
  const it = standsFor(ledger, id)
  if (!it) return { ledger: null, said: `ledger: no item ${id}` }
  if (!forYou(it)) return { ledger: null, said: `ledger: item ${it.id} is not waiting on the person (${it.state})` }
  const explain = { askedAt: nowMs, lang: lang || 'en' }
  return { ledger: { ...ledger, items: ledger.items.map(i => (i === it ? { ...i, explain } : i)) }, item: it, said: `ledger: asked for an explanation of ${it.id}` }
}
// The send never reached the session (no such session, a dead fleet): said on the item, so the
// sheet stops waiting and says why, instead of "waiting for the session" forever.
export function explainFailed(ledger, id, why, nowMs) {
  const it = ledger.items.find(i => i.id === String(id ?? '').trim())
  if (!it || !it.explain) return { ledger: null, said: `ledger: no explanation was asked of ${id}` }
  const explain = { ...it.explain, failed: excerpt(oneLine(why) || 'the request could not be sent', 200), failedAt: nowMs }
  return { ledger: { ...ledger, items: ledger.items.map(i => (i === it ? { ...i, explain } : i)) }, said: `ledger: ${it.id} could not be explained` }
}
export const EXPLAIN_MAX = 2000
export function setExplanation(ledger, id, text, nowMs) {
  const it = ledger.items.find(i => i.id === String(id ?? '').trim())
  const t = String(text || '').trim()
  if (!it || !t) return null
  const explain = { ...(it.explain || {}), at: nowMs, text: t.length > EXPLAIN_MAX ? `${t.slice(0, EXPLAIN_MAX - 1)}…` : t }
  return { ...ledger, items: ledger.items.map(i => (i === it ? { ...i, explain } : i)) }
}

// ── DECISION CARDS: questions put to the person already explained ────────────────
// A question in a chat paragraph cost three or four round trips: the session wrote a numbered list
// dense with PR numbers and commits, the person answered "1 yes 2 explain", the session explained,
// and the answer was typed again where it belonged. And `explain` was a prompt, so it queued
// behind whatever turn was running: tapped twelve times in five minutes and still waiting.
//   So the session that asks writes the explanation AS IT ASKS (`fleet-ledger ask`): each question
// its own item, with its options, the one it recommends, and `plain`, what is being decided and
// what each option causes, in the person's language, in at most PLAIN_WORDS words. The asker
// writes it, not a second model off the turn, because the asker is the one that knows: a model
// handed the question alone would be decoding the same dense list the person could not. Checked
// here and refused back to the asker, who is still in its turn and can say it again: no words,
// too many, a commit hash, a recommendation that is not one of the options, or written in another
// language than the person writes in. `explain` stays, for more depth; it is kept beside `plain`.
//   The phone draws each as a card and answers it with one tap (web/ui/queue.jsx), the pane with
// /ledger answer <id> <key> (register.js); both say it to the session as a reply bound to the
// item (replyOf), so nobody parses "1 yes 2 a". Only new items carry it: nothing open is rewritten.
export const PLAIN_WORDS = 120
export const ASK_MAX = 9
const OPTIONS_MAX = 8
// A commit as git prints one: 7 to 40 hex digits with at least one digit and one letter in it,
// so "deadline" and "2026" are words and "87319518" (all digits) is a number.
const HASH = /\b(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i
const wordsIn = t => (oneLine(t).match(/\S+/g) || []).length
function optionsOf(raw) {
  const list = Array.isArray(raw) ? raw.map((o, k) => (o && typeof o === 'object' ? { key: o.key, text: o.text } : { key: String.fromCharCode(97 + k), text: o }))
    : raw && typeof raw === 'object' ? Object.entries(raw).map(([key, text]) => ({ key, text })) : []
  return list.map((o, k) => ({ key: String(o.key ?? String.fromCharCode(97 + k)).trim().toLowerCase(), text: oneLine(o.text) }))
}
// `questions`: [{ question, options: { a: "…", b: "…" } | ["…", "…"], recommend: "a", why: "…" }].
// All or nothing: one question refused refuses the call, so the person never sees half a set.
export function askOwner(ledger, questions, { nowMs, turnId = '' }) {
  const qs = Array.isArray(questions) ? questions : questions && typeof questions === 'object' ? [questions] : []
  const no = said => ({ ledger: null, said: `ledger: nothing asked: ${said}` })
  if (!qs.length) return no('give at least one question')
  if (qs.length > ASK_MAX) return no(`at most ${ASK_MAX} questions at once; ask the ones that block you now`)
  const lang = ownWords(ledger).length ? personLang(ledger) : ''
  const cards = []
  for (const [k, q] of qs.entries()) {
    const at = `question ${k + 1}`
    const text = oneLine(q && (q.question ?? q.text))
    const plain = String((q && (q.why ?? q.plain ?? q.explain)) || '').trim()
    const options = optionsOf(q && q.options)
    const rec = String((q && (q.recommend ?? q.recommended)) ?? '').trim().toLowerCase()
    if (!text) return no(`${at} has no question`)
    if (!plain) return no(`${at} has no "why": say in plain words what is being decided and what each option causes`)
    if (wordsIn(plain) > PLAIN_WORDS) return no(`${at}'s "why" is ${wordsIn(plain)} words; keep it to ${PLAIN_WORDS}`)
    const hash = HASH.exec(`${text} ${plain}`)
    if (hash) return no(`${at} names a commit (${hash[0]}); say what it is in plain words instead`)
    if (lang && langOf(plain) !== lang) return no(`${at}'s "why" is not in the language the person writes in (${lang === 'es' ? 'Spanish' : 'English'})`)
    if (options.length < 2) return no(`${at} needs at least two options to tap (yes and no count)`)
    if (options.length > OPTIONS_MAX) return no(`${at} has ${options.length} options; at most ${OPTIONS_MAX}`)
    if (options.some(o => !/^[a-z0-9]{1,3}$/.test(o.key) || !o.text)) return no(`${at}: each option needs a short key (a, b, 1…) and its words`)
    if (new Set(options.map(o => o.key)).size !== options.length) return no(`${at} uses an option key twice`)
    if (!options.some(o => o.key === rec)) return no(`${at} recommends "${rec}", which is not one of its options (${options.map(o => o.key).join(', ')})`)
    cards.push({ text: excerpt(text), plain: { text: plain, at: nowMs }, options: options.map(o => ({ key: o.key, text: excerpt(o.text, 120) })), recommended: rec })
  }
  let next = ledger
  const ids = []
  cards.forEach((c, k) => {
    const fields = { via: 'ask', n: k + 1, options: c.options, recommended: c.recommended, plain: c.plain, ...(turnId ? { turnId } : {}) }
    const again = askLike(next.items.filter(i => forYou(i) && !ids.includes(i.id)), c.text)
    if (again) {
      next = { ...next, items: next.items.map(i => (i === again ? { ...i, ...wordings(i, c.text, []), text: c.text, ...fields, askedAgain: nowMs } : i)) }
      ids.push(again.id)
      return
    }
    next = addItem(next, { text: c.text, at: nowMs, turnId, source: QUESTION, asIs: true })
    const it = next.items[next.items.length - 1]
    next = { ...next, items: next.items.map(i => (i === it ? { ...i, ...fields } : i)) }
    ids.push(it.id)
  })
  return { ledger: next, ids, said: `ledger: asked the person ${ids.length === 1 ? `item ${ids[0]}` : `items ${ids.join(', ')}`}; each is a card on their list with its options and your recommendation, and their answer arrives as "Re your ledger item <id>: …"` }
}
// The cards a turn asked through fleet-ledger ask, which runs outside the turn and cannot know its
// id: stamped with it when the turn ends (register.js), so the turn is known to have asked by
// cards. Its chat is then not read for questions as well (the same questions twice, once as a
// card and once as a bare line), and a "1 a" typed next answers the cards, by their numbers.
export function claimCards(ledger, turnId, sinceMs = 0) {
  const ids = ledger.items.filter(i => i.via === 'ask' && forYou(i) && !i.turnId && (Number(i.at) || 0) >= sinceMs).map(i => i.id)
  if (!ids.length || !turnId) return null
  return { ledger: { ...ledger, items: ledger.items.map(i => (ids.includes(i.id) ? { ...i, turnId } : i)) }, ids }
}

// The items the gate may re-prompt about: open, fresh, never gated before, from the latest
// prompt's window (addPrompt); promises only when promises gate. An older item stays on the
// band and in /ledger, closable by the agent, the judge or the person, and is never named
// again: a session that moved on from it was answering what it was asked next, and a gate
// that reached back made every turn's end about the backlog instead of the turn.
//
// An item a turn reported in progress (`progress`, applyVerdict) is never a target: "open"
// lumped together the item a turn ignored and the item it reported on while the work went on
// in a worker, and the gate re-prompted both. Seen live: the person picked options with a
// three-word reply, the agent dispatched a worker to build them and ended on "dry run done,
// the build is in progress in a worker, I'll ship it when it lands"; the judge kept it open
// (correctly, it was not finished), the gate said "finish it now", and all the agent could do
// was repeat the same report. Only the ignored item is owed a nudge.
export function gateTargets(ledger, nowMs, { promises }) {
  const from = Number(ledger.window) || 0
  return openItems(ledger, nowMs).filter(i => !i.gated && !i.progress && !i.answered && from && Number(i.prompt) >= from
    && (i.source !== 'promise' || promises === 'gate'))
}

// When a turn's end is not re-prompted at all, whatever is open; '' when the gate may go on.
// Each is a turn whose re-prompt could only be answered with the report it just gave:
//   gate-turn     the turn the gate's own re-prompt started. Its items are already gated, but
//                 one judged open in the same prompt window would be named in a second
//                 re-prompt straight after the first: the nag answering itself
//   waiting       the turn ended asking the person something, or waiting on their decision
//                 (the judge's `waitingOnPerson`): the next move is theirs, and a re-prompt
//                 lands on top of the question they are reading
//   cooldown      a re-prompt went out less than GATE_COOLDOWN_MS ago
//   workers       a lead whose workers are still working, or waiting on a person (the band's
//                 count): the report is the work's state, and it moves without the agent
// NOT the session's own background shells. The engine hands them to Stop hooks
// (`background_tasks`), but `classic.Stop` never reaches a user-tier mod: measured, the debug
// log reads "ghostfleet: classic.Stop bypassed by cc-plugin-sec-default (tier user)" on every
// turn, while the harness delivers it and a test of it passes. The footer's "1 shell still
// running" is a pane regex, which is the guess this mod exists to replace.
// Five minutes: a re-prompt's own turn and the one after it come well inside that, while a
// separate ask the person makes later in the session is still owed its nudge. The window is
// read from the items' `gatedAt`, so a reload does not reset it.
export const GATE_COOLDOWN_MS = 5 * 60_000
export const lastGateAt = ledger => Math.max(0, ...ledger.items.map(i => Math.max(Number(i.gatedAt) || 0, Number(i.proofAskedAt) || 0)))
export function gateHold({ gateTurn, waitingOnPerson, lastGate = 0, nowMs, workers = 0 }) {
  if (gateTurn) return 'gate-turn'
  if (waitingOnPerson) return 'waiting'
  if (lastGate && nowMs - lastGate < GATE_COOLDOWN_MS) return 'cooldown'
  if (workers > 0) return 'workers'
  return ''
}

// The turn the gate's re-prompt started, by its text: what the gate submits opens with this
// head, and a plugin's framed submit may arrive with its frame in front.
export const GATE_HEAD = '[ghostfleet ledger]'
export const isGateTurn = text => {
  const t = String(text || '').trimStart()
  return t.startsWith(GATE_HEAD) || /^The ghostfleet plugin sent a message:\s*\[ghostfleet ledger\]/.test(t)
}

// The queued items the model never received. A message typed over a running turn fires
// prompt.submit at Enter and is then queued; Up pulls it back into the composer, and nothing
// raises an event for that. Measured: the gate then re-prompted about a message the model
// had never seen, and the model rightly said it was never asked. So before a re-prompt, a
// queued item has to be found among the session's user messages; one that is not, with the
// session idle and no later turn started, was withdrawn. (Resubmitted, it is a new item.)
// Matched on the item's opening words: the item keeps an excerpt, the transcript the whole.
//
// An INTERRUPTED item is asked the same. Esc before the turn wrote anything rewinds the
// message out of the conversation and hands it back to the composer; sent again, edited or
// not, it is a second prompt.submit and so a second item. Measured live: one message the
// person sent once (to their mind) was two items with the same excerpt, and the gate named
// both. The transcript held one copy, the resend; the first was a sibling of it, off the
// conversation. So one message in the transcript accounts for one item: an item is
// withdrawn when the items from it onward that carry its words outnumber the messages that
// do, and the newest keep the messages. Two sends of the same words that both reached the
// model are two messages, and stay two items.
//   `all`: every item in the ledger, which the later items are counted from.
export function withdrawn(items, userTexts, all = items) {
  const norm = t => oneLine(t).toLowerCase()
  const texts = userTexts.map(t => norm(requestText(t)))
  const asks = all.filter(i => i.source !== 'promise')
  return items.filter(i => (i.queued || i.interrupted) && i.source !== 'promise').filter(i => {
    const head = norm(i.text).replace(/…$/, '').split('…')[0].slice(0, 80)
    if (!head) return false
    const said = texts.filter(t => t.includes(head)).length
    const from = asks.filter(x => Number(x.id) >= Number(i.id) && norm(x.text).includes(head)).length
    return said < from
  }).map(i => i.id)
}

// The person's items of a turn that was interrupted: the gate asks the transcript about
// them before naming any (see `withdrawn`). And a promise raised to that turn (PROMISE_CAP) is
// raised again: the Esc may have taken the message back, and the note with it.
export function markInterrupted(ledger, turnId, nowMs) {
  const cut = i => i.turnId === turnId && i.state === 'open' && i.source !== 'promise'
  const unheard = i => i.state === 'open' && i.raised && i.raised.turnId === turnId
  if (!turnId || !ledger.items.some(i => cut(i) || unheard(i))) return null
  return {
    ...ledger,
    items: ledger.items.map(i => {
      if (unheard(i)) { const { raised, ...rest } = i; return rest }
      return cut(i) ? { ...i, interrupted: true, ...(nowMs ? { interruptedAt: nowMs } : {}) } : i
    }),
  }
}

export const dropItems = (ledger, ids) => ({ ...ledger, items: ledger.items.filter(i => !ids.includes(i.id)) })

export function gatePrompt(items) {
  const lines = items.map(i => `${i.id}. ${i.source === 'promise' ? '(you said you would) ' : ''}"${excerpt(i.text, 160)}"`)
  return [
    `${GATE_HEAD} ${items.length === 1 ? 'One request is' : `${items.length} requests are`} still open from this session:`,
    ...lines,
    `Finish each one now and close it from Bash with ${CLI.close}, or say for each that it is not done and why (${CLI.drop} if it was not a real ask). (Asked once per item; it will not be asked again.)`,
  ].join('\n')
}

export const markGated = (ledger, ids, nowMs) => ({
  ...ledger,
  items: ledger.items.map(i => (ids.includes(i.id) ? { ...i, gated: true, gatedAt: nowMs } : i)),
})

// The briefs the judge read as answered in THIS turn and that were never asked for their proof.
// The bound is in the data, like `gated`: an item carries `proofAskedAt` once asked and is never
// asked again, across reloads too. With the holds the gate already has (gateHold: the nudge's
// own turn is a gate turn and is never re-prompted, nor is one inside the cooldown), a worker
// that ended its turn is woken at most once per brief, however many turns the judge goes on
// reading it as answered. One that answers the nudge without proof keeps the item open, listed
// "[answered, no proof]", and is not woken for it again. Not limited to the latest prompt's
// window: a brief answered now is owed its proof now, whenever it was sent.
//   Never an item CARRIED from a stopped worker (carryItems). It needs proof as any brief does,
// since a worker that stopped without proving it is exactly the judge-done this rule refuses,
// whatever it was in the worker (an ask, a brief, a promise); but it is never re-prompted at the
// lead's turn end, because the lead's turn was not asked it. The lead's note lists it with the
// close-with-proof rule, and /ledger shows it "[answered, no proof]" once the judge reads it so.
export function proofTargets(ledger, nowMs, turnId) {
  return openItems(ledger, nowMs).filter(i => needsProof(i) && i.answered && !i.proofAskedAt && !i.carried
    && (!turnId || i.answered.turnId === turnId))
}

export function proofPrompt(items) {
  const lines = items.map(i => `${i.id}. "${excerpt(i.text, 160)}"`)
  return [
    `${GATE_HEAD} ${items.length === 1 ? 'A brief from the lead reads as answered' : `${items.length} briefs from the lead read as answered`}, but a brief counts as done only with proof:`,
    ...lines,
    `Close each from Bash with ${CLI.close} and the proof that it is done (a PR number, commit or file path), or say what is still missing. (Asked once per brief; it will not be asked again.)`,
  ].join('\n')
}

export const markProofAsked = (ledger, ids, nowMs) => ({
  ...ledger,
  items: ledger.items.map(i => (ids.includes(i.id) ? { ...i, proofAskedAt: nowMs } : i)),
})

// ── the agent's own hand: the tools ledger_close, ledger_drop, ledger_add ──────
//
// The judge reads the turn's text and never its work: it cannot see that a commit landed or a
// file was written, only whether the prose said so, and it costs a model call every turn that
// leaves anything open. The agent knows what it did. So the agent closes its own items as it
// finishes them, each with the proof that it is done, and the judge reads only what is still
// open after that (register.js, judgeTurn): a turn whose agent closed everything costs no call.
export const TOOL = { close: 'mcp__ghostfleet__ledger_close', drop: 'mcp__ghostfleet__ledger_drop', add: 'mcp__ghostfleet__ledger_add' }
// The same three from Bash, and the only form the reminders name. bin/fleet-ledger edits the
// same file through the same functions. A mod's tools are registered once, at session start,
// and in practice no session had them to call: measured over 14 days, agents closed items
// 3,305 times through fleet-ledger and 0 times through the tools, while every note (~15,800 of
// them, ~740 characters each) spelled out both. The tools' handlers stay, for a session that
// does have them; the words go.
export const CLI = { close: 'fleet-ledger close <id> "<proof>"', drop: 'fleet-ledger drop <id> "<reason>"', add: 'fleet-ledger add "<ask>" --context "<about>"' }
const CLI_ANSWER = 'fleet-ledger answer <id> "<answer>"'
const CLI_EXPLAIN = 'fleet-ledger explain <id>'
const PANE_ANSWER = '/ledger answer <id> <option>'
export const PROOF = 240

// Open, and the dormant and retired states too: a stale promise whose work did land is
// closed with its proof like any other.
const CLOSABLE = new Set(['open', 'waiting', 'stale', 'expired'])
// Each answers { ledger, said }: `ledger` null when nothing changed, `said` what the agent
// reads back. A close needs proof, a drop a reason: an empty one is refused, not defaulted,
// since "closed, because I say so" is the judge's failure in the agent's hand.
function closeAs(ledger, id, state, field, why, { nowMs, turnId }) {
  const it = ledger.items.find(i => i.id === String(id ?? '').trim())
  if (!it) return { ledger: null, said: `ledger: no item ${id}` }
  if (!CLOSABLE.has(it.state)) return { ledger: null, said: `ledger: item ${it.id} is already ${it.state}` }
  // A question the agent closes is closed with its proof and nothing else. It used to take the
  // proof as the question's `answer` too, and ownerAnswers then read that as the owner's words:
  // a lead's "closed: PR #N merged" became "the owner already answered", which never decays and
  // rides every briefing. Measured on one machine's log: 15 owner decisions written that way, every
  // one by `fleet-ledger close`, of the 34 that fleet-ledger recorded.
  // The owner's own words reach a question by their message (settleQuestions), the phone's
  // option button or `fleet-ledger answer` (answerItem), never by an agent's close.
  const closed = { ...it, state, closedAt: nowMs, closedBy: 'agent', [field]: excerpt(why, PROOF), ...(turnId ? { closedTurn: turnId } : {}) }
  return { ledger: { ...ledger, items: ledger.items.map(i => (i === it ? closed : i)) }, said: `ledger: ${it.id} ${state === 'done' ? 'closed' : 'dropped'}` }
}
export function closeByAgent(ledger, id, proof, ctx) {
  if (!oneLine(proof)) return { ledger: null, said: `ledger: ${id} not closed: proof is required (a path, link, commit, PR number or command result)` }
  return closeAs(ledger, id, 'done', 'proof', proof, ctx)
}
export function dropByAgent(ledger, id, reason, ctx) {
  if (!oneLine(reason)) return { ledger: null, said: `ledger: ${id} not dropped: a reason is required` }
  return closeAs(ledger, id, 'dropped', 'reason', reason, ctx)
}
const contextWords = context => {
  const words = oneLine(context).split(' ')
  return words.length > PLAIN_WORDS ? `${words.slice(0, PLAIN_WORDS).join(' ')}…` : words.join(' ')
}
// An ask the split missed joins the latest prompt's window, so the gate covers it too. `context`:
// what it is about, in the agent's words, kept on it and given to its step if it ends up waiting on
// the person. Cut, never refused, past PLAIN_WORDS: the ask matters more than its explanation.
//   THE REQUEST ITSELF, SAID AGAIN, IS NO MISSED ASK. The person's message is an item the moment it
// lands, and the agent's own line for it stood beside it as a second one, so closing either left the
// other owed. One that says the same (restates) refreshes the item there. One part of a message
// that asks for several is not the same: tracked inside it, it would close with the rest.
const SEVERAL = /[.;!?\n]\s*\S|,|\s(?:and|plus|then|also|y|e|luego|tambi[eé]n|adem[aá]s)\s|\s\d+[.)]\s/i
function restates(i, t) {
  if (!askScore(i.text, t)) return false
  const x = askWords(i.text), y = askWords(t), shared = [...x].filter(w => y.has(w)).length
  return shared === Math.max(x.size, y.size) || !SEVERAL.test(x.size > y.size ? i.text : t)
}
export function addByAgent(ledger, text, { nowMs, turnId, context = '' }) {
  const t = excerpt(text)
  if (!t) return { ledger: null, said: 'ledger: nothing added: the text was empty' }
  const there = ledger.items.filter(i => i.source === 'user' && (i.state === 'open' || i.state === 'waiting') && restates(i, t)).pop()
  if (there) {
    const { inTurn, ...rest } = there      // asked for by name, it is owed past its own turn
    const plain = oneLine(context) && !saysAbout(there) ? { plain: { text: contextWords(context), at: nowMs } } : {}
    return {
      ledger: { ...ledger, items: ledger.items.map(i => (i === there ? { ...rest, ...plain, askedAgain: nowMs, prompt: Number(ledger.prompt) || 0 } : i)) },
      said: `ledger: already tracking it as ${there.id}`,
    }
  }
  const next = addItem(ledger, { text: t, at: nowMs, turnId, source: 'user', prompt: Number(ledger.prompt) || 0, by: 'agent', asIs: true })
  const about = contextWords(context)
  const said = `ledger: tracking ${next.seq}`
  return about ? { ledger: { ...next, items: next.items.map(i => (i.id === String(next.seq) ? { ...i, plain: { text: about, at: nowMs } } : i)) }, said } : { ledger: next, said }
}

// The note a prompt carries to the model, never shown the person: what is open, by id, and
// the rule in one line. Requests first, newest first (the message just sent is the one most
// likely to be worked on), then promises; NOTE_ITEMS at most, each cut to NOTE_TEXT, so the
// note stays under NOTE_MAX characters however long the backlog grows (the worst case: eight
// items at the cut, four-digit ids, the count line; the note that named the tools too came to
// ~1,430 there); the rest is a count and /ledger. '' when nothing is open: a session with a
// clean ledger reads nothing extra.
// Owed items only (see owed): the message this note rides on is turn-scoped, and naming it
// told the agent to spend a tool call closing an instruction it was about to carry out.
// PROMISE_CAP promises at most, among them the ones it raises, which are always listed: the line
// that says they go next takes the room of two items, so the note keeps its size.
// The rule line ends on the words it always ended on ("for an ask this list missed."), which
// is what REMINDER strips a quoted note by, old or new.
export const NOTE_ITEMS = 8
export const NOTE_TEXT = 100
export const NOTE_MAX = 1250
export const NOTE_HEAD = '[ghostfleet ledger: open items]'
export function contextNote(ledger, nowMs) {
  const open = owedItems(ledger, nowMs)
  if (!open.length) return ''
  const newest = (a, b) => Number(b.id) - Number(a.id)
  const req = open.filter(i => i.source !== 'promise').sort(newest)
  const raise = raiseTargets(ledger, nowMs)
  const prom = open.filter(i => i.source === 'promise' && !raise.includes(i)).sort(newest).slice(0, PROMISE_CAP - raise.length)
  const shown = [...[...req, ...prom].slice(0, raise.length ? NOTE_ITEMS - 2 - raise.length : NOTE_ITEMS), ...raise]
  const more = open.length - shown.length
  return [
    NOTE_HEAD,
    ...shown.map(i => `${i.id} ${i.source === 'promise' ? '(you said you would)' : '(asked)'}: ${excerpt(i.text, NOTE_TEXT)}`),
    ...(more > 0 ? [`+${more} more open (/ledger lists them)`] : []),
    ...(raise.length ? [`More than ${PROMISE_CAP} open promises, so the oldest go stale when this turn ends: ${raise.map(i => i.id).join(', ')}. To keep one, do it or say where it stands; close or drop one that is over. (Said once.)`] : []),
    `Close from Bash when done: ${CLI.close} (proof required: a commit, PR, path or command output); ${CLI.drop} if not a real ask or cancelled; ${CLI.add} for an ask this list missed.`,
  ].join('\n')
}

// ── what the session holds for the person ─────────────────────────────────────
//
// A `waiting` item is off the open list and off the note above (contextNote reads open
// items only), so nothing put it in front of the model again once the turn that asked had
// scrolled away, and nothing put it in front of the person at all outside the session:
// /ledger said "+N waiting on the person" as a count. Measured on one master: every quiet
// spell of two hours or more had nothing left it could do alone, and six of its eight
// outstanding items were waiting on the owner, each closed only after the owner wrote. The
// limit on an unattended run was how soon the owner saw those.
//
// heldItems() is what a status question asks the agent to put to the person (statusNote), one
// row per item. The phone and the briefing show only the first two kinds, the ones FOR YOU
// (forYouItems); the other two are the agent's to move, and listed there as the person's they
// were the agent's work handed back:
//   question  a question the agent asked them that they have not answered (turnQuestions)
//   waiting   a judged turn said it waits on the person (waitsOnPersonNote); `since` is when.
//             For the person, so no age limit (see FOR YOU); a lead's brief held on its
//             sender is listed within WAITING_EXPIRE_MS and BAND_DAYS, as before
//   replied   it was waiting and the person's message spoke to it (wakeWaiting): open again,
//             the agent's move now. Still listed, so a reply does not make the row vanish
//             before the agent has acted on it; it leaves when the agent closes or drops it.
//             (Not `answered`, which on an item is the judge's word for a brief it read as
//             done without proof; the person replying and the judge reading are two events)
//   open      a request (never a promise) nobody has touched in HELD_OPEN_MS: no turn
//             reported on it and nothing woke it. Four hours: a long turn, or a worker it
//             was handed to, legitimately holds a request for an hour or two with a report
//             on it, and a report restarts the clock (lastTouch). One untouched for twice
//             the two-hour quiet spell above was dropped or is blocked, and either way the
//             person is who can move it
// NOT a request the judge read as done that waits only for its proof (`answered`, needsProof).
// A brief that a lead delivered and the agent answered in prose stays open for its proof;
// listed after four hours it would hand the person something that waits on the agent, not on
// them. (The person's own messages from the phone were such briefs until they were marked as
// the owner's, deliverySource; one recorded before that is still `fleet`.)
// An item CARRIED to this session from a stopped worker (carryItems) is the session's own
// request now: it is listed by the same rules, untouched for four hours or waiting, and its
// row says where it came from (`from`, `was`, `note`) since its text is the worker's ask.
export const HELD_OPEN_MS = 4 * 3_600_000
// NOR the person's reply itself. A message that wakes a waiting item (wakeWaiting) is also an
// item of its own, made from the same prompt at the same instant (`woke` is its `at`). Listed,
// it is the same ask twice, the item as `replied` and the reply as `open` four hours on, and the
// second is the person's own words handed back to them.
// NOR an item still inside its turn (owed): nothing is held for the person mid-turn.
export function heldItems(ledger, nowMs) {
  const rows = []
  const replies = new Set(ledger.items.filter(i => i.woke).map(i => Number(i.woke)))
  const steps = holdersOf(ledger.items)
  for (const i of ledger.items) {
    // What waits on the person never ages off the list, once its turn settles: theirs, or the
    // agent's request they hold up (heldOnPerson). A step lives as long as its request (stepLive).
    const yours = forYou(i) && stepLive(i, steps, nowMs)
    if (!owed(i, nowMs) || (!yours && !(i.state === 'waiting' && owes(i)) && !fresh(i, nowMs))) continue
    if (i.state === 'open' && replies.has(Number(i.at)) && !i.woke) continue
    const step = i.via === 'step' && steps.get(i.id)
    const reason = step ? excerpt(`it unblocks ${step.id}: ${oneLine(step.text)}`, 160) : i.progress && i.progress.reason ? excerpt(i.progress.reason, 160) : ''
    const c = i.carried
    const came = c ? { from: String(c.from || ''), was: String(c.state || ''), ...(c.note ? { note: excerpt(c.note, 160) } : {}) } : {}
    const row = state => ({ id: i.id, text: excerpt(i.text), source: i.source, at: Number(i.at) || 0, state, reason, ...came })
    if (i.source === QUESTION) { if (yours) rows.push({ ...row(step ? 'waiting' : 'question'), since: Number(i.askedAgain) || Number(i.at) || 0, ...(i.n ? { n: Number(i.n) } : {}), ...(i.options ? { options: i.options } : {}) }); continue }
    if (i.state === 'waiting' && Array.isArray(i.awaits) && i.awaits.length) continue
    if (i.state === 'waiting' && !waitedOut(i, nowMs)) rows.push({ ...row('waiting'), since: Number(i.progress && i.progress.at) || Number(i.at) || 0 })
    else if (i.state === 'open' && i.woke) rows.push({ ...row('replied'), since: Number(i.woke) })
    else if (i.state === 'open' && i.source !== 'promise' && !i.answered && nowMs - lastTouch(i) >= HELD_OPEN_MS) rows.push({ ...row('open'), since: lastTouch(i) })
  }
  return rows.sort((a, b) => a.since - b.since || Number(a.id) - Number(b.id))
}

// THE PERSON ASKING FOR STATUS. Short messages only, and the status word has to be what is
// asked about: "whats the status", "status?", "any update?", "qué falta", "cómo vamos". A
// request that merely names a status ("fix the status bar", "the status file is torn") is
// work, not a status question, and must not have the agent stop to recite its ledger.
const STATUS_MAX = 120
const STATUS_ASKS = [
  /^(?:so\s+|ok\s+|and\s+|hey\s+)?(?:what'?s|whats|what\s+is|how'?s|hows)\s+(?:the\s+|our\s+|your\s+)?(?:status|state\s+of\s+(?:things|play)|progress|situation)\b/i,
  /^status\s*(?:[?!.]|$|update|report|check|pls|please|of\b|on\b)/i,
  /\b(?:what'?s|whats|what\s+is)\s+(?:left|pending|outstanding|blocking|missing)\b/i,
  /\bwhat\s+(?:remains|is\s+left)\b/i,
  /\bwhere\s+(?:are\s+we|do\s+we\s+stand|are\s+things)\b/i,
  /\bhow'?s\s+it\s+going\b|\bhow\s+is\s+it\s+going\b|\bhow\s+are\s+things\b/i,
  /^(?:any\s+)?(?:updates?|progress)\s*\?/i,
  /\bwhat\s+do\s+you\s+need\s+from\s+me\b|\banything\s+(?:for|from)\s+me\b|\bwaiting\s+on\s+me\b/i,
  /\bqu[eé]\s+(?:falta|queda|hay\s+pendiente)\b/i,
  /\bc[oó]mo\s+(?:va|vamos|vas|van)\b|\ben\s+qu[eé]\s+(?:estamos|vamos|va)\b/i,
  /^(?:y\s+)?(?:el\s+)?estado\s*(?:[?¿]|$)/i,
  /\bqu[eé]\s+necesitas\s+de\s+m[ií]\b/i,
]
export function isStatusQuestion(text) {
  const t = requestText(text).replace(/^¿\s*/, '')
  if (!t || t.length > STATUS_MAX || isNudge(text)) return false
  return STATUS_ASKS.some(re => re.test(t))
}

// The note a status question carries beside contextNote: every held item, with what the
// agent last said it needs, and the instruction to put each one to the person as a
// question. '' when nothing is held, so a status answer with nothing owed reads as before.
export const STATUS_HEAD = '[ghostfleet ledger: waiting on the person]'
export const STATUS_ITEMS = 12
export function statusNote(ledger, nowMs) {
  const held = heldItems(ledger, nowMs)
  if (!held.length) return ''
  const shown = held.slice(0, STATUS_ITEMS)
  const word = { question: 'you asked them', waiting: 'waiting on them', replied: 'they replied, yours to finish', open: 'open, untouched' }
  return [
    STATUS_HEAD,
    'The person just asked for status. These items are held for them:',
    ...shown.map(i => `${i.id} (${word[i.state]} ${ago(nowMs - i.since)}): ${excerpt(i.text, NOTE_TEXT)}${i.reason ? ` — you said: ${excerpt(i.reason, 100)}` : ''}${i.from ? ` — carried from ${i.from}, stopped while ${i.was}` : ''}`),
    ...(held.length > shown.length ? [`+${held.length - shown.length} more (/ledger all lists them)`] : []),
    'Your status answer must include every one of these, by id, and ASK the person about each one: one direct question per item, saying what you need from them to move it. For one they already replied to, say what you did with the reply, or close it. Do not fold them into a summary line.',
  ].join('\n')
}

// Everything a prompt carries to the model, in order: the open items, then (on a status
// question) what is held for the person. register.js's prompt.submit hands this over whole.
export function promptNotes(ledger, text, nowMs) {
  const notes = [contextNote(ledger, nowMs)]
  if (isStatusQuestion(text)) notes.push(statusNote(ledger, nowMs))
  return notes.filter(Boolean)
}

// By hand: `fleet-ledger close <id>` and `/ledger close <id>`. null when there is no such
// open item.
export function closeByHand(ledger, id, nowMs) {
  const it = ledger.items.find(i => i.id === String(id))
  if (!it || !CLOSABLE.has(it.state)) return null
  return {
    ...ledger,
    items: ledger.items.map(i => (i === it ? { ...i, state: 'done', closedAt: nowMs, closedBy: 'person' } : i)),
  }
}

// A RETIRED WORKER'S UNFINISHED ITEMS GO TO ITS LEAD. fleet-stop kills the session and clears
// every file the fleet keeps about it except this one, so whatever it still owed sat in a
// ledger nobody would open again: measured on one fleet, 117 unfinished items across 280
// worker ledgers, 100 of them over a day old, while the lead the person talks to saw none.
// Each open, waiting or not-done item (`stale` is a promise nobody took up, and `expired` is
// already retired) becomes an open item of the lead's, `[<worker>] <ask>`, keeping where it
// came from and its last word (`carried`); the lead finishes it, re-dispatches it or drops it
// with the ordinary tools. In the worker's file it is `carried`, with the lead's id, so a
// second stop finds nothing to carry and the measurement above stops counting it.
//   Dated NOW, not when it was asked: an item 12 days old would be past BAND_DAYS on arrival,
// off the lead's open list and its note, which is where it already was. And no `prompt`: the
// gate re-prompts only items of the lead's own latest prompt window, and a stop between two of
// its turns is not something that turn was asked.
//   `branch` and `pr`, when the stop knew them: the worker's branch and the number of its OPEN
// PR. They ride on `carried`, so that PR merging later closes the item (closeLanded) without
// anyone reading it again. A worker whose PR had ALREADY merged carries nothing (closeMerged).
export const CARRIED = new Set(['open', 'waiting', 'not-done'])
export function carryItems(worker, lead, { from, sessionId = '', to = 'master', nowMs, branch = '', pr = '' }) {
  const sid = String(sessionId)
  const already = new Set(lead.items.filter(i => i.carried && i.carried.sessionId === sid).map(i => i.carried.id))
  const owed = worker.items.filter(i => CARRIED.has(i.state) && !already.has(i.id))
  if (!owed.length) return null
  let next = lead
  const moved = new Map()
  for (const i of owed) {
    const note = (i.progress && i.progress.reason) || i.reason || ''
    // Always `fleet`, a worker's promise too: as a promise it would be the lead's own word
    // ("(you said you would)"), go stale on the lead's turns and close over PROMISE_CAP.
    // A read-only brief stays read-only on the lead: its answer was the deliverable there too.
    next = addItem(next, { text: excerpt(`[${from}] ${i.text}`), at: nowMs, source: 'fleet', asIs: true, readOnly: i.source === 'fleet' ? i.readOnly : undefined })
    const it = next.items[next.items.length - 1]
    const carried = {
      from, sessionId: sid, id: i.id, state: i.state, source: i.source, at: i.at, ...(note ? { note: excerpt(note) } : {}),
      ...(branch ? { branch: String(branch) } : {}), ...(/^\d+$/.test(String(pr)) ? { pr: Number(pr) } : {}),
    }
    next = { ...next, items: next.items.map(x => (x === it ? { ...x, carried } : x)) }
    moved.set(i.id, it.id)
  }
  return { lead: next, worker: markCarried(worker, moved, { to, nowMs }), ids: [...moved.values()] }
}
// The worker's side: each item in `moved` (its id -> the lead's) is `carried`, and says where.
export function markCarried(worker, moved, { to, nowMs }) {
  return {
    ...worker,
    items: worker.items.map(i => (moved.has(i.id) && CARRIED.has(i.state)
      ? { ...i, state: 'carried', closedAt: nowMs, closedBy: 'fleet-stop', carriedTo: { session: to, id: moved.get(i.id) }, reason: `carried to ${to} as ${moved.get(i.id)}` }
      : i)),
  }
}

// A SESSION THAT WENT ON UNDER ANOTHER PROFILE TAKES WHAT IT OWES WITH IT. A ledger is filed
// under the session's id in the fleet dir the session runs under, and a conversation can be
// resumed under another profile: its transcript copied into that profile's projects dir and
// reopened there, where the mod writes <that profile's fleet dir>/<same id>.ledger. Measured:
// 16 session ids with a ledger in two profiles' fleet dirs. In 13 the newer file began as a
// copy of the older one (the same items, by id and time; 7 of them byte-identical to the
// millisecond, a time-preserving copy taken with the transcript), and in 3 the newer one
// started empty beside it. Either way the file the session stopped writing to was never read
// again: in 9 of the 16 it still held open, waiting or not-done items, which nobody would see. The copy is made
// outside ghostfleet, so the fix is where every path meets: the mod, when the session starts
// under a fleet dir, asks every OTHER profile's fleet dir for a file of its own id.
//   Each item owed there (CARRIED's states) that this ledger does not already hold, by its
// time, source and words, is added here with its state as it was (`movedFrom`), and one this
// ledger holds as `moved` (the session went there and came back) is that item again. In the
// old file each becomes `moved`, with where it went (`movedTo`): no open item is left behind,
// and a second start finds nothing to move. Its history stays; nothing is deleted. Written
// here FIRST and there after, so a failure between the two leaves an item in both files,
// never in neither, and the next start finds it here and only marks it there.
//   Not `carried`: the item is still this session's own, so it keeps its source, its age and
// its proof rule, and is not handed to anybody.
//   `copied`: the conversation was copied under a new id in the same process (lib/rotate.mjs
// follow), and may have been going on for days before anybody looked. Its ledger is by then one
// somebody has worked through, by hand too, so an item whose words it already holds, in any
// state, is that item and is not brought back beside it. The words exactly, as normAsk folds
// them: a near match taken for the same ask would lose one. Only what is open or waiting comes,
// as it stood there, and the session is asked once to go through it (`review`, reviewNote).
const MOVE_KEY = i => `${Number(i.at) || 0}|${i.source || ''}|${normAsk(i.text)}`
const TEXT_KEY = i => normAsk(i.text) || MOVE_KEY(i)
export function adoptLedger(here, old, { from, to, nowMs, copied = false }) {
  const keyOf = copied ? TEXT_KEY : MOVE_KEY
  const owed = old.items.filter(i => CARRIED.has(i.state) && !(copied && i.state === 'not-done'))
  if (!owed.length) return null
  const mine = new Map(here.items.map(i => [keyOf(i), i]))
  let next = here
  const moved = new Map()
  const came = []
  const brought = new Set()      // added here, or back: an item that was here all along keeps its own
  let added = 0
  let back = 0
  for (const i of owed) {
    const h = mine.get(keyOf(i))
    if (h) {
      if (h.state === 'moved') {
        const { closedAt, closedBy, reason, movedTo, ...rest } = h
        next = { ...next, items: next.items.map(x => (x === h ? { ...rest, state: i.state, ...(i.progress ? { progress: i.progress } : {}) } : x)) }
        back++
        brought.add(h.id)
      }
      moved.set(i.id, h.id)
      continue
    }
    // Its old prompt number counts another file's prompts, and an inTurn mark belongs to a
    // turn of a process that is gone: both dropped, so it is owed and never re-gated.
    const { id, prompt, inTurn, ...rest } = i
    next = addItem(next, { text: i.text, at: i.at, source: i.source, asIs: true })
    const it = next.items[next.items.length - 1]
    next = { ...next, items: next.items.map(x => (x === it ? { ...rest, id: it.id, movedFrom: { dir: from, id } } : x)) }
    moved.set(i.id, it.id)
    if (copied) mine.set(keyOf(i), it)          // the same words twice over there are one here too
    came.push(it.id)
    brought.add(it.id)
    added++
  }
  // What a request waits on is named by id, and the ids here are others: unmapped, a request came held
  // on whatever had its question's old number here, and its own question was dropped as nobody's.
  const live = new Set(next.items.filter(forYou).map(i => i.id))
  for (const i of owed) {
    if (!Array.isArray(i.awaits)) continue
    const awaits = [...new Set(i.awaits.map(x => moved.get(String(x))).filter(x => live.has(x)))]
    next = { ...next, items: next.items.map(x => {
      if (x.id !== moved.get(i.id) || !brought.has(x.id)) return x
      const { awaits: _a, ...rest } = x
      return awaits.length ? { ...rest, awaits } : rest
    }) }
  }
  if (copied && added) next = { ...next, review: { at: nowMs, ids: [...(next.review && !next.review.toldAt ? next.review.ids : []), ...came] } }
  const left = {
    ...old,
    items: old.items.map(i => (moved.has(i.id) && CARRIED.has(i.state)
      ? { ...i, state: 'moved', closedAt: nowMs, closedBy: 'fleet', movedTo: { dir: to, id: moved.get(i.id) }, reason: `moved with its session to ${to}` }
      : i)),
  }
  return { here: added || back ? next : null, old: left, added, back, moved: moved.size }
}

// WHAT CAME WITH A COPY IS OFFERED FOR REVIEW, ONCE. Nobody closed anything in the ledger left
// behind while the work went on in the copy, so what it still lists is what was open THEN: of the
// 31 items of one real case, 9 were still owed and 22 were done, overtaken or tracked elsewhere.
// Only the session can tell which. So the items come as they were, none is closed here, and the
// session is told how many came and asked to check each: once, `toldAt`, however many turns follow.
const idRanges = ids => {
  const out = []
  for (const n of ids.map(Number).sort((a, b) => a - b)) {
    const last = out[out.length - 1]
    if (last && n === last[1] + 1) last[1] = n
    else out.push([n, n])
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ')
}
export function reviewNote(ledger) {
  const r = ledger.review
  if (!r || r.toldAt || !Array.isArray(r.ids)) return ''
  const left = ledger.items.filter(i => r.ids.includes(i.id) && CARRIED.has(i.state)).map(i => i.id)
  if (!left.length) return ''
  return `[ghostfleet ledger: from the earlier conversation]\n${left.length} item${left.length === 1 ? '' : 's'} (${idRanges(left)}) came from the earlier conversation, which this one is a copy of, as they stood there. Some may be done, overtaken or tracked elsewhere by now. Check each one once (fleet-ledger list shows them): ${CLI.close} for what is done, ${CLI.drop} for what is over, and leave the rest. Nothing was closed for you.`
}
export const markReviewTold = (ledger, nowMs) => (ledger.review && !ledger.review.toldAt ? { ...ledger, review: { ...ledger.review, toldAt: nowMs } } : null)

// A WORKER WHOSE PR MERGED OWES NOTHING. Carried, its items were the lead's to prove all over
// again: measured, 23 carried items sat open in one lead's ledger, many for work already
// merged or moved elsewhere, each `fleet` and so done only with proof the lead did not have to
// hand. The merge IS the proof, and fleet-stop already asks for it (the same answer fleet-clean
// and the inbox footer give). So each open or waiting item closes as `done` with proof
// "PR #N merged", by `fleet-stop`, and none is carried. A not-done item stays not-done: the
// turn said why it was not done, and a merge does not say otherwise.
export function closeMerged(worker, { pr, nowMs }) {
  const n = Number(pr)
  if (!Number.isInteger(n) || n <= 0) return null
  const owed = worker.items.filter(i => i.state === 'open' || i.state === 'waiting')
  if (!owed.length) return null
  return {
    ...worker,
    items: worker.items.map(i => (owed.includes(i)
      ? { ...i, state: 'done', closedAt: nowMs, closedBy: 'fleet-stop', proof: `PR #${n} merged` } : i)),
  }
}

// A CARRIED ITEM CLOSES WHEN ITS WORKER'S WORK LANDS. A worker stopped with its PR still open
// carried its items to the lead; the PR merging later is that proof, and nobody had to read the
// item again to see it. `prs` is fleet-merged --prs as rows { branch, number, state }. An item
// that carried its open PR's number closes when that number is MERGED; one that carried only a
// branch, when the branch has a MERGED PR and no OPEN one (an open PR is the work still in
// flight, as fleet-shipped reads it). Asked where the lead already reads merges for free
// (fleet-inbox): no model call, and a cached answer at most ten minutes old. Not retroactive:
// an item carried before `branch` was kept has none, and only a person or lead clears it
// (dropCarried).
export function closeLanded(lead, prs, { nowMs }) {
  const rows = (prs || []).filter(r => r && r.branch)
  const landed = i => {
    const c = i.carried
    if (!c || !CLOSABLE.has(i.state)) return 0
    if (c.pr) return rows.some(r => Number(r.number) === Number(c.pr) && r.state === 'MERGED') ? Number(c.pr) : 0
    if (!c.branch) return 0
    const mine = rows.filter(r => r.branch === c.branch)
    if (mine.some(r => r.state === 'OPEN')) return 0
    const m = mine.find(r => r.state === 'MERGED')
    return m ? Number(m.number) || 0 : 0
  }
  const shut = new Map(lead.items.map(i => [i.id, landed(i)]).filter(([, n]) => n))
  if (!shut.size) return null
  return {
    ...lead,
    items: lead.items.map(i => (shut.has(i.id)
      ? { ...i, state: 'done', closedAt: nowMs, closedBy: 'fleet', proof: `PR #${shut.get(i.id)} merged` } : i)),
  }
}

// A QUESTION TO THE PERSON WHOSE PR HAS MERGED. "Merge PR #N?" is spent once #N merged, and
// nothing closed it: the person merged it themselves, or told someone else to, and the lead's
// ledger went on listing it on the phone and the band. Which ones have landed is the memory's
// call (lib/know.mjs landedBy, the same rule its briefing and `fleet-know waiting` apply), made
// by lib/ledger-landed.mjs; this is the ledger's half. `shut` maps an item id to its PR number.
// Closed `done` by `fleet` with the merge as proof and no `answer`: the merge is not the person's
// word (ownerAnswers), and a question they never answered is not recorded as answered.
export function closeQuestionsMerged(lead, shut, { nowMs }) {
  const hit = lead.items.filter(i => i.source === QUESTION && i.state === 'open' && shut.has(i.id) && Number(shut.get(i.id)) > 0)
  if (!hit.length) return null
  return {
    ...lead,
    items: lead.items.map(i => (hit.includes(i)
      ? { ...i, state: 'done', closedAt: nowMs, closedBy: 'fleet', proof: `PR #${Number(shut.get(i.id))} merged` } : i)),
  }
}

// `fleet-ledger drop-carried <worker> "<reason>"`: every item still owed that was carried from
// that worker, dropped with one reason. The person's or the lead's call, never automatic: what
// a stopped worker left can be work nobody else holds, and only someone who read it knows.
export function dropCarried(ledger, from, reason, { nowMs }) {
  const who = String(from || '').trim()
  if (!who) return { ledger: null, said: 'ledger: drop-carried needs the worker\'s name' }
  if (!oneLine(reason)) return { ledger: null, said: `ledger: nothing dropped: a reason is required` }
  const hit = ledger.items.filter(i => i.carried && i.carried.from === who && CLOSABLE.has(i.state))
  if (!hit.length) return { ledger: null, said: `ledger: nothing carried from ${who} is still owed` }
  const why = excerpt(reason, PROOF)
  return {
    ledger: { ...ledger, items: ledger.items.map(i => (hit.includes(i) ? { ...i, state: 'dropped', closedAt: nowMs, closedBy: 'agent', reason: why } : i)) },
    said: `ledger: dropped ${hit.length} item${hit.length === 1 ? '' : 's'} carried from ${who} (${hit.map(i => i.id).join(', ')})`,
  }
}

// `clear` closes every open item by hand; the history stays in the file.
export const clearOpen = (ledger, nowMs) => ({
  ...ledger,
  // what the agent owes, never a question to the person, nor the request held on one: clearing the agent's list answers nothing
  items: ledger.items.map(i => (i.state === 'open' && i.source !== QUESTION && !asksOn(i) ? { ...i, state: 'done', closedAt: nowMs, closedBy: 'person' } : i)),
})
// What a clear did, counted on its result: an open request held on a question is open still, and
// said so, since "closed 2" beside a list that shows one of the two is a count nobody can trust.
export function clearedSaid(before, after) {
  const was = new Set(before.items.filter(i => i.state === 'open').map(i => i.id))
  const n = after.items.filter(i => was.has(i.id) && i.state === 'done').length
  const left = after.items.filter(i => i.state === 'open' && asksOn(i)).map(i => i.id)
  return `closed ${n} open item${n === 1 ? '' : 's'}${left.length ? `; left open until its question is answered: ${left.join(', ')}` : ''}`
}

const ago = ms => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`
}

// The listing both the CLI and /ledger print. The plain list is what the band counts (owed);
// an item still inside its turn is a count under it, and `all` lists it, marked.
// A card's plain words as lines of at most `width` characters, broken between words. The pane
// cannot tell a slash command its width, and Claude Code wraps a long line back to its own gutter,
// so one long line came out with its first row indented under the card and every other row
// flush left of it: the paragraph read as loose text. 64 under the card's indent and the gutter
// fits an 80-column pane; a narrower one wraps it again, as it wraps the item line above it.
export function paragraph(text, width) {
  const lines = []
  let line = ''
  for (const word of String(text || '').split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = '' }
    line = line ? `${line} ${word}` : word
  }
  return line ? [...lines, line] : lines
}

export function listing(ledger, nowMs, { all = false } = {}) {
  // A request held on the person is still the agent's (FOR YOU): listed here as waiting, with the
  // for-you items it waits on, and never among them.
  const owedNow = all ? [] : owedItems(ledger, nowMs)
  const rows = all ? ledger.items : [...owedNow, ...ledger.items.filter(i => i.state === 'waiting' && i.source !== QUESTION && owed(i, nowMs) && fresh(i, nowMs))]
  const yours = all ? [] : forYouItems(ledger, nowMs)
  const inTurn = all ? 0 : openItems(ledger, nowMs).length - owedNow.length
  const opts = r => (r.options ? `  [${r.options.map(o => `${o.key}) ${excerpt(o.text, 30)}${o.key === r.recommended ? ' ★' : ''}`).join(' ')}]` : '')
  // A decision card (askOwner) is the row and, under it, what is being decided in the asker's
  // plain words, then each option on its own line with the recommended one starred: the card the
  // phone draws, in the same rows. Any other item is the one row it was: this list is the agent's to
  // read, and it knows what its own question is about. The person's is personLedger.
  const card = r => (r.plain && r.recommended ? [...paragraph(excerpt(r.plain.text, 900), 64).map(l => `       ${l}`), ...r.options.map(o => `       ${o.key === r.recommended ? '★' : ' '} ${o.key}) ${excerpt(o.text, 100)}${o.key === r.recommended ? '  (recommended)' : ''}`)] : [])
  const waits = [
    ...(inTurn ? [`+${inTurn} in the turn answering ${inTurn === 1 ? 'it' : 'them'}, owed only if not done there (all lists them)`] : []),
    ...(yours.length ? [`for you (${yours.length}): answer ${yours.some(r => r.n) ? 'by its #number ' : ''}in the chat, or ${yours.some(r => r.options) ? `${PANE_ANSWER} (it tells the session too), or ` : ''}${CLI_ANSWER}; ${CLI_EXPLAIN} asks the session to explain one`,
      ...yours.flatMap(r => [`${r.id.padStart(3)}  ${r.state.padEnd(8)} ${(r.n ? `#${r.n}` : '').padEnd(7)} ${ago(nowMs - r.since).padStart(4)}  ${excerpt(r.text, 100)}${r.recommended ? '' : opts(r)}${r.reason ? `  (${excerpt(r.reason, 60)})` : ''}${r.explain && r.explain.text ? '  [explained]' : r.explain && r.explain.failed ? '  [explain failed]' : r.explain ? '  [explain asked]' : ''}`, ...card(r)])] : []),
  ]
  const j = ledger.judge
  const judged = !j ? [] : [j.ok
    ? `last judge: ok${j.items ? `, ${j.items} item${j.items === 1 ? '' : 's'} in ${j.calls || 1} call${(j.calls || 1) === 1 ? '' : 's'}` : ''} (${ago(nowMs - j.at)} ago)`
    : `last judge: FAILING, failed open: ${j.why} (${ago(nowMs - j.at)} ago)`]
  if (!rows.length) return [all ? 'ledger: empty' : 'ledger: nothing open', ...waits, ...judged].join('\n')
  const out = rows.map(i => {
    const tag = i.source === 'promise' ? 'promise' : i.source
    const by = i.state !== 'open' && i.closedBy ? `${i.closedBy === 'hand' ? 'person' : i.closedBy}: ` : ''
    const said = i.proof || i.reason
    const why = said || by ? `  (${by}${said ? excerpt(said, 80) : ''})`.replace(': )', ')') : ''
    const working = i.state === 'open' && i.progress ? `  [in progress${i.progress.reason ? `: ${excerpt(i.progress.reason, 60)}` : ''}]` : ''
    const c = i.state === 'open' && i.carried
    const came = c ? `  [${c.from} stopped; it was ${c.state}${c.note ? `: ${excerpt(c.note, 60)}` : ''}]` : ''
    const unproven = i.state === 'open' && i.answered ? '  [answered, no proof]' : ''
    const turn = i.state === 'open' && !owed(i, nowMs) ? '  [this turn]' : ''
    const held = !all && i.state === 'waiting' ? `  [waits on ${Array.isArray(i.awaits) && i.awaits.length ? `you: ${i.awaits.join(', ')}` : i.source === 'fleet' ? 'its sender' : 'you'}]` : ''
    return `${i.id.padStart(3)}  ${i.state.padEnd(8)} ${tag.padEnd(7)} ${ago(nowMs - i.at).padStart(4)}  ${excerpt(i.text, 100)}${i.gated ? '  [gated]' : ''}${working}${came}${unproven}${turn}${held}${why}`
  })
  return [...out, ...waits, ...judged].join('\n')
}

// WHAT /ledger SHOWS THE PERSON: what waits on them, and nothing else. It printed `listing`, whose
// first rows are the session's own work: eighteen of those stood above the three the person had to
// answer, and they asked why they were shown any but theirs. `listing` stays what agents, sweep and
// `fleet-ledger list` read, byte for byte; this is the person's.
//   Numbered from 1 in the order they were asked (forYouItems, the phone's order), each with its
// words whole, its options a line each, and the reply that answers it: the numbers printed are the
// ones `answerFromView` reads, from `ids`. Then one line for the rest, a count and where it is.
//   `all` lists that rest under them, numbered on, so no number in it means two things: open, open
// in this turn, or waiting. What the count says is exactly those rows, off one function.
export const VIEW_WIDTH = 76
// `first`, then the text, its next lines under it. The host draws a command's reply as markdown, which
// takes four spaces off a line indented four or more past its list item: an option's second line,
// hung under its words, came out left of its key. So an option hangs by three (`under`).
const hang = (first, text, width, under = first.length) => paragraph(text, Math.max(12, width - first.length)).map((l, k) => `${k ? ' '.repeat(under) : first}${l}`)
const orList = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} or ${l[l.length - 1]}` : l[0] || '')
const sessionRows = (ledger, nowMs) => [...openItems(ledger, nowMs), ...ledger.items.filter(i => i.state === 'waiting' && i.source !== QUESTION && fresh(i, nowMs))]
export function personLedger(ledger, nowMs, { all = false, width = VIEW_WIDTH } = {}) {
  const yours = forYouItems(ledger, nowMs), rest = sessionRows(ledger, nowMs)
  const total = yours.length + (all ? rest.length : 0), pad = String(total).length
  const lead = n => `${String(n).padStart(pad)}. `, gap = ' '.repeat(pad + 2)
  // A line of its own over the rows: the host prints the plugin's name before the first line, which
  // put row 1 out of line with the rest and past the edge of a narrow pane.
  const out = yours.length ? [`${yours.length} for you:`, ''] : []
  // What the turn itself gave is one text for every question of its list: said on the first, not
  // twenty times down a list of twenty.
  let above = ''
  yours.forEach((r, k) => {
    const n = k + 1, opts = r.options || [], keys = opts.map(o => String(o.key))
    // The one row, its options numbers: the number is the option, there being no other row to name.
    const picks = yours.length === 1 && keys.length && keys.every(x => /^\d+$/.test(x)) ? keys : keys.map(x => `${n} ${x}`)
    out.push(...hang(lead(n), r.text, width))
    const about = r.plain && r.plain.by === 'turn' && r.plain.text === above ? '' : r.plain ? r.plain.text : ''
    above = r.plain ? r.plain.text : ''
    for (const l of about.split('\n').filter(Boolean)) out.push(...hang(gap, excerpt(l, 900), width))
    // A step's own request, quoted just above, is what it unblocks: not said twice.
    if (r.reason && !(r.plain && r.plain.by === 'turn')) out.push(...hang(gap, `(${r.reason})`, width))
    for (const o of opts) out.push(...hang(`${gap}${o.key === r.recommended ? '★' : ' '} ${o.key}) `, `${o.text}${o.key === r.recommended ? ' (recommended)' : ''}`, width, gap.length + 3))
    out.push(...hang(gap, `Reply ${orList((keys.length ? picks : [`${n}: your answer`]).map(p => `"${p}"`))}`, width), '')
  })
  const mine = rest.length ? `${rest.length}${yours.length ? ' more' : ''} the session is working on` : ''
  if (!all) {
    out.push(...(yours.length ? (mine ? hang('', `${mine}: /ledger all`, width) : []) : [mine ? `Nothing waits on you. ${mine}: /ledger all` : 'Nothing waits on you, and the session has nothing open.']))
  } else {
    if (!yours.length) out.push('Nothing waits on you.', '')
    out.push(...hang('', mine ? `${mine}:` : 'The session has nothing open.', width))
    rest.forEach((i, k) => {
      const why = i.progress && i.progress.reason ? `: ${excerpt(i.progress.reason, 80)}` : ''
      const from = i.state === 'open' && i.carried ? `, from ${i.carried.from}, stopped` : ''
      const at = i.state === 'waiting' ? `waiting${why}` : !owed(i, nowMs) ? 'this turn' : i.answered ? 'answered, no proof' : i.progress ? `in progress${why}` : 'open'
      out.push(...hang(lead(yours.length + k + 1), `${excerpt(i.text)}  (${i.source === 'promise' ? 'promise' : i.source === 'fleet' ? 'from the fleet' : 'you asked'} ${ago(nowMs - i.at)} ago, item ${i.id}${from}; ${at})`, width))
    })
    const j = ledger.judge
    out.push('', ...(j && j.ok === false ? hang('', `The judge that closes items is FAILING: ${j.why} (${ago(nowMs - j.at)} ago). Nothing closes by itself until it works.`, width) : []), 'Closed ones too: /ledger history')
  }
  while (out[out.length - 1] === '') out.pop()
  return { text: out.join('\n'), ids: [...yours, ...(all ? rest : [])].map(i => String(i.id)), yours: yours.length }
}

// The band's ledger row as text runs, the longest form that fits `columns`. What is FOR the person
// comes first, with the command that lists it:
//   3 for you · /ledger · 5 open · oldest 4m "fix the login redirect…" · promise: merge when green
// It was the third thing on the row, after the session's own count, and the row named no command:
// the person it was counting for asked where to see the open items. It stays at every width.
//   With nothing for them the command leads, so the row says where its items are either way:
//   /ledger · 2 open · oldest 4m "fix the login redirect…"
// Narrower, the quote goes, then the promise's words, then the words for signs. A judge whose last
// call failed says so next, at every width: a failing judge closes nothing, and a count that only
// grows was all the band showed of it.
//   3 for you · /ledger · judge failing: reply was not the JSON asked for · 24 open · …
export const LEDGER_COLOR = { open: '#ffd75f', promise: '#87afd7', failing: '#ff5f5f', forYou: '#5fd7ff' }
export function ledgerRuns(s, nowMs, columns) {
  if (!s || (!s.open && !s.promises && !s.judgeFailing && !s.forYou)) return null
  const cols = Math.max(1, Number(columns) || 80)
  const sep = { text: ' · ', dim: true }
  const head = { text: '/ledger' }
  const open = s.open ? { text: `${s.open} open`, color: LEDGER_COLOR.open, bold: true } : null
  const yours = s.forYou ? { text: `${s.forYou} for you`, color: LEDGER_COLOR.forYou, bold: true } : null
  const fail = n => (s.judgeFailing
    ? { text: n ? `judge failing: ${excerpt(s.judgeFailing, n)}` : 'judge failing', color: LEDGER_COLOR.failing, bold: true }
    : null)
  const age = s.oldest ? ago(nowMs - s.oldest.at) : ''
  const quote = n => (s.oldest ? { text: `oldest ${age} “${excerpt(s.oldest.text, n)}”`, dim: true } : null)
  const prom = n => (s.promises
    ? { text: n && s.oldestPromise ? `promise: ${excerpt(s.oldestPromise.text, n)}${s.promises > 1 ? ` +${s.promises - 1}` : ''}`
      : `${s.promises} ${s.promises === 1 ? 'promise' : 'promises'}`, color: LEDGER_COLOR.promise }
    : null)
  const signs = [
    s.judgeFailing ? { text: '✗', color: LEDGER_COLOR.failing, bold: true } : null,
    s.open ? { ...open, text: `${s.open}○` } : null,
    s.promises ? { text: `${s.promises}◇`, color: LEDGER_COLOR.promise } : null,
  ]
  const tiny = [s.forYou ? { ...yours, text: `${s.forYou}?` } : null, ...signs]
  const forms = [
    [yours, head, fail(60), open, quote(48), prom(40)],
    [yours, head, fail(40), open, quote(24), prom(24)],
    [yours, head, fail(24), open, s.oldest ? { text: `oldest ${age}`, dim: true } : null, prom(0)],
    [yours, head, fail(0), open, prom(0)],
    [yours, head, fail(0), ...signs.slice(s.judgeFailing ? 1 : 0)],
    [yours, head, ...signs],
    ...(s.forYou ? [[yours, head, signs[0]]] : []),
    tiny,
    tiny.filter(Boolean).slice(0, 2),
    [tiny.find(Boolean)],
  ]
  let runs = null
  for (const parts of forms) {
    runs = parts.filter(Boolean).flatMap((r, i) => (i ? [sep, r] : [r]))
    if (runs.reduce((k, r) => k + [...r.text].length, 0) <= cols) return runs
  }
  return runs
}

// ── what one write changed, for the fleet's memory (docs/MEMORY.md) ─────────
// An item that was not there before (opened) and an item whose state moved (waiting, closed
// one of the ledger's ways, opened again). Made where each write is made — the mod's
// applyLedger, fleet-ledger, lib/ledger-landed.mjs, lib/ledger-carry.mjs — so the memory
// never has to watch the files, and spelled once, here, because the mod can import only
// this directory and lib/ can import it too. `t` is the ledger's own time for the change:
// when the item was asked, or closed. `for` is its direction (forYou): "you" for what waits on
// the person, "model" for what the agent owes, decided here once so that the briefing, which
// reads the memory and never a ledger file, says WAITING ON THE OWNER by the same rule as the
// band and the phone.
// WHAT THE OWNER ANSWERED, read off one ledger, so a live write and a backfill spell it the same.
// Each is an answer the ledger can show was given to a question, and nothing weaker:
//   a bare reply to a numbered question (foldReply), from the person: its `source` says so, and
//     `asked` is the question. One from before replies carried those is not an answer to anything
//     on record: "1" says nothing without what it picked, and the item's own text is the person's
//     ask, not a question put to them. Measured on one machine: every such reply was a bare digit,
//     and printed against that text they would have read as the owner's decisions on every
//     briefing and meant nothing. They are counted (unaskedReplies), not guessed at
//   a whole message, the next thing the person said after a numbered question (addPrompt), when it
//     reads as an answer to it (answersQuestion). Asked again here, of what an older ledger holds: an
//     `asked` stored by the looser reading is left where it is, and is not written out as a decision
//   a lead's QUESTION that waited on the person, woken by a message of theirs that reads as its answer
//   a question the agent asked them (QUESTION), answered by its number, by their message, by the
//     phone's option button or by `fleet-ledger answer` (settleQuestions, answerItem). NOT one the
//     agent closed: a ledger written before closeAs stopped setting `answer` still holds the
//     agent's proof there, and it is skipped by who closed it (closedBy 'agent')
// NOT ANY OTHER WAKE. A wake is two shared words (mentions, loose), which is right for "the person
// may have moved" and wrong for "the person decided". Measured on one log: 34 wakes by the person,
// none of them passing the strict reading, one with a question in it, and most of them a follow-up
// on the same subject. A decision from the owner never decays, so a wrong one stays on every
// briefing, and that is worse than one that was never recorded.
// A reply of the person's whose question the ledger never held. A lead's "2" to a worker folds the same
// way, so one with no source counts as the person's only on the person's own item.
export function unaskedReplies(ledger) {
  let n = 0
  for (const i of (ledger && ledger.items) || []) {
    for (const r of i.replies || []) if ((r.source ? r.source === 'user' : i.source === 'user') && !r.asked) n++
  }
  return n
}
export function ownerAnswers(ledger) {
  const items = (ledger && ledger.items) || []
  const out = []
  for (const i of items) {
    for (const r of i.replies || []) {
      if (r.source === 'user' && r.asked && answersQuestion(r.text, r.asked)) out.push({ id: String(i.id), t: Number(r.at) || 0, answer: r.text, question: r.asked, how: 'reply' })
    }
    if (i.asked && i.source === 'user' && answersQuestion(i.text, i.asked)) out.push({ id: String(i.id), t: Number(i.at) || 0, answer: i.text, question: i.asked, how: 'reply' })
    if (i.source === QUESTION && i.answer && i.answer.text && i.closedBy !== 'agent') out.push({ id: String(i.id), t: Number(i.answer.at) || Number(i.closedAt) || 0, answer: i.answer.text, question: i.text, how: 'question' })
    if (i.woke && i.source === 'fleet' && String(i.text || '').includes('?')) {
      const by = items.find(x => x !== i && x.source === 'user' && Number(x.at) === Number(i.woke))
      if (by && answersQuestion(by.text, i.text)) out.push({ id: String(i.id), t: Number(i.woke) || 0, answer: by.text, question: i.text, how: 'woke' })
    }
  }
  return out.filter(a => a.t && a.answer && a.question)
}
export function ledgerChanges(before, after) {
  const was = new Map(((before && before.items) || []).map(i => [String(i.id), i]))
  const out = []
  for (const i of (after && after.items) || []) {
    const o = was.get(String(i.id))
    const dir = forYou(i) ? 'you' : 'model'
    if (!o) out.push({ op: 'open', id: String(i.id), text: i.text, source: i.source, state: i.state, for: dir, t: Number(i.at) || 0 })
    else if (o.state !== i.state) {
      out.push({ op: 'state', id: String(i.id), text: i.text, state: i.state, proof: i.proof, reason: i.reason,
                 by: i.closedBy, for: dir, t: Number(i.closedAt || i.expiredAt) || 0 })
    }
  }
  const told = new Set(ownerAnswers(before).map(a => `${a.id}/${a.t}`))
  for (const a of ownerAnswers(after)) if (!told.has(`${a.id}/${a.t}`)) out.push({ op: 'answer', ...a })
  return out
}
