// The handoff spool's vocabulary, as plain functions: no `$`, no I/O. The DELIVERY section
// of register.js uses them; bin/fleet-send and lib/mod-target.mjs write and read the same
// names, and test/run.sh imports this file with node to hold the three to each other.
//
// <fleet dir>/<session_id>.handoff/
//   <id>.json     a prompt fleet-send left for this session: { id, text, reply?, kind?, sentAt? }
//   <id>.taken    claimed by the mod, not submitted yet: a restart puts it back as .json
//   <id>.sent     submitted, its turn not seen to start: a restart waits for it, never
//                 submits it again (register.js, DELIVERY, says why the two are apart)
//   <id>.done     the receipt: { id, turnId } once its turn started, { id, ran } for a slash
//                 command that ran without starting one, or { dropped | error }; an error
//                 the host raised BEFORE anything was submitted, because this process has no
//                 session to submit into, also carries `submitted: false` (hostRefusal), and
//                 fleet-send pastes that prompt at once
//   <id>.failed   a { dropped | error } receipt nobody read within the hour, kept for
//                 fleet-inbox to report (lib/handoff-sweep.mjs) rather than cleared
//   <id>.revoked  fleet-send took it back unclaimed and pasted it instead
//   .ready        the pid of the mod process that delivers from here: never written by one
//                 whose host has no session to submit into, and taken back by one that finds
//                 out it has none (hostRefusal)
//
// THE DRAFT, beside the prompts and never mistaken for one (`waiting` takes only .json), for
// bin/fleet-hibernate through lib/draft-relay.mjs: a session put to sleep with something typed
// keeps it exactly, and gets it back in the box on wake.
//   <id>.draftq   a request to read the prompt box (empty)
//   <id>.draft    the answer: { text, cursor } exactly as `$.prompt.read` gave them, or { error }
//   <id>.fillq    a request to put a draft back: { text, cursor }
//   <id>.filled   the answer: { isFilled, text, cursor, refusal?, why? }, the box read back after
//   .drafts       the pid of a mod process that answers those, as .ready is for prompts: an
//                 older mod delivers and never answers, and a request to it would only time out
// A MESSAGE THIS SESSION SENDS, the other way round from a prompt: bin/fleet-send, run by this
// session's own agent, leaves it here for THIS session's mod to send to another session with
// `$.session.send`, so it lands there framed as a message from this session, not typed by its
// owner (register.js, MESSAGES).
//   <id>.say      { id, to, text }: `to` a peer name as ListAgents spells it (<project>/<slot>)
//   <id>.saying   claimed by the mod; the sender can no longer take it back
//   <id>.said     the receipt: { id, isDelivered, reason? }, which the sender reads and removes
//   <id>.unsaid   the sender took it back unclaimed and pasted it instead
//   .says         the pid of a mod process that sends these, as .ready is for prompts: an older
//                 mod never reads a .say, and a sender would only wait out its window
// A MESSAGE FOR THIS SESSION, from one whose own mod could not send it (absent, older than
// messages, or silent). A message to a lead is never typed into the lead's box, so the lead's
// mod takes it instead and hands it to its own conversation framed as the plugin's, with the
// sender named, not as words its owner typed (register.js, MESSAGES).
//   <id>.tell     { id, from, text }: `from` the sender's peer name (<project>/<slot>)
//   <id>.telling  claimed by the mod; the sender can no longer take it back
//   <id>.told     the receipt: { id, isDelivered, reason? }, which the sender reads and removes
//   <id>.untold   the sender took it back unclaimed
//   .tells        the pid of a mod process that takes these: an older mod never reads a .tell
// <id> starts with the epoch milliseconds it was written at, so names sort in send order.

export const spoolOf = (dir, sessionId) => `${dir}/${sessionId}.handoff`

const ID = /^[0-9]+[0-9A-Za-z._-]*$/
export const entryId = (name, ext) =>
  typeof name === 'string' && name.endsWith(ext) && ID.test(name.slice(0, -ext.length))
    ? name.slice(0, -ext.length) : null

// The prompts waiting, oldest first.
export const waiting = entries => entries
  .filter(e => e && e.kind === 'file').map(e => entryId(e.name, '.json')).filter(Boolean).sort()

// The messages waiting to be sent, oldest first.
export const sayings = entries => entries
  .filter(e => e && e.kind === 'file').map(e => entryId(e.name, '.say')).filter(Boolean).sort()

// A message's recipient as fleet-send writes it: a peer name, `<project>/<slot>`, in the
// charset fleet-send's own names keep. Read back through a file, so it is checked again: a
// name outside it is refused rather than handed to the host to resolve.
const PEER = /^[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+$/
export function sayOf(entry) {
  if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) return null
  const to = String(entry.to || '')
  return PEER.test(to) ? { to, text: entry.text } : null
}

// The messages left for this session by a sender that could not send them, oldest first.
export const tellings = entries => entries
  .filter(e => e && e.kind === 'file').map(e => entryId(e.name, '.tell')).filter(Boolean).sort()

// A message for this session as fleet-send writes it, and the words the conversation reads.
// The head is written HERE, from a sender name checked in the fleet's charset, so whatever
// the text says it cannot pass for the owner or for the fleet itself.
export function tellOf(entry) {
  if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) return null
  const from = String(entry.from || '')
  if (!PEER.test(from)) return null
  return {
    from,
    text: `A message from ${from}, another agent in this fleet, not typed by the owner. Its own session could not send it, so the ghostfleet mod brings it here instead of typing it into the box:\n\n${entry.text}`,
  }
}

// A receipt is kept for an hour, then cleared by the next claim.
export const KEEP_DONE_MS = 3_600_000
export const staleReceipts = (entries, nowMs) => entries
  .filter(e => e && e.kind === 'file' && entryId(e.name, '.done'))
  .filter(e => nowMs - Number(e.name.match(/^[0-9]+/)[0]) > KEEP_DONE_MS)
  .map(e => e.name)

// The reply address an entry carries, or null. fleet-send validated it; it arrives here
// through a file, so it is validated again with fleet-send's own charset.
const NAME = /^[A-Za-z0-9._~-]+$/
export function replyOf(entry) {
  const r = entry && entry.reply
  if (!r || !NAME.test(String(r.sock || '')) || !NAME.test(String(r.sess || ''))) return null
  if (typeof r.dir !== 'string' || !r.dir.startsWith('/') || /[\n\x1f]/.test(r.dir)) return null
  return { sock: r.sock, sess: r.sess, dir: r.dir }
}

// When an entry's words were sent (epoch ms), or 0 when its sender did not say (a fleet-send from
// before it did). Never later than now, whatever a clock did.
export function sentOf(entry, nowMs) {
  const at = Number(entry && entry.sentAt)
  return at > 0 && Number.isFinite(at) ? Math.min(at, nowMs) : 0
}

// hooks/fleet-event.sh's reply-to marker and its arming, as that hook reads them: the
// address as three \x1f-separated fields, and the arming as the transcript line the turn
// starts at, with `turn <id>` on a second line, which tells the hook this arming is
// exact and not to be redone by a prompt typed into the same turn.
export const replyMarker = r => `${r.sock}\x1f${r.sess}\x1f${r.dir}\n`
export const armedMarker = (lines, turnId) => `${lines}\nturn ${turnId}\n`

// A SLASH COMMAND IS RUN, NEVER SUBMITTED. The host refuses `$.prompt.submit` for any text
// whose first non-space character is `/` ("a text beginning with / would run a command as
// the user"), and the refusal used to land in a receipt nobody read: a brief that opened
// with a skill left the worker idle. Measured on the host: `//x`, ` /x` and a framed `/x`
// are all refused alike, so there is no literal-slash escape to offer. Such a text runs as
// typed, `/name args`, through `$.command.run`; a `//` or a bare `/` cannot name a command
// and is refused here with words a lead can act on.
//   null: not a command, submit it. { command, args }: run it. { refused }: neither.
export function commandOf(text) {
  const t = String(text ?? '').trimStart()
  if (!t.startsWith('/')) return null
  const m = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(t)
  if (!m) {
    const word = t.split(/\s/)[0]
    return { refused: `a prompt that starts with / runs as a slash command, and ${word === '/' ? 'a bare /' : `"${word.slice(0, 40)}"`} names none; the host refuses it as text, so reword it to start with something else` }
  }
  return { command: m[1], args: (m[2] || '').trimEnd() }
}

// Whether a turn.start is the turn a submitted prompt began: the engine hands the hook the
// user's text as the turn proceeds with it. A command's turn does not carry the typed line:
// measured, a skill run as `/probe-skill alpha beta` starts a turn whose text is
// `<command-message>probe-skill</command-message>\n<command-name>/probe-skill</command-name>
// \n<command-args>alpha beta</command-args>`, its args trimmed. So a command is matched by
// those tags, the args only when the turn carries them.
const tag = (text, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)
  return m ? m[1] : null
}
export function isTurnOf(pending, text) {
  if (!pending || typeof text !== 'string') return false
  const c = pending.command
  if (!c) return text.trim() === String(pending.text).trim()
  if (tag(text, 'command-name') !== `/${c.command}`) return false
  const args = tag(text, 'command-args')
  return args === null || args.trim() === String(c.args).trim()
}

// A HOST THAT HAS NO SESSION TO SUBMIT INTO. Claude Code can move a conversation into its
// background daemon (it does so on its own to a session that waits out a usage limit), and the
// mod then loads in a host process where the plugin API's session-bound ops are refused before
// they do anything: `$.prompt.submit`, `$.command.run`, `$.command.list`, `$.command.register`
// and others all throw the host's HooksError ("... is not available in this mode: no session is
// bound in this process"). Measured on 2.1.336: the error carries no code, and across the
// plugin boundary only its name and message survive, so the NAME is the shape there is to read.
// The message is the host's own sentence and never holds the prompt, but a name alone is
// shared by every HooksError (a bad argument, a held turn), so register.js asks the host a
// second time, through `$.command.list()`, which takes nothing and changes nothing: refused
// with the same name there too, there is no session in this process, whatever was submitted.
//   Nothing was submitted (the host's gate comes first), so the prompt is whole and the sender
// may paste it: the receipt says so as a field, never in words a prompt could carry.
export const hostRefusal = err => Boolean(err && typeof err === 'object' && err.name === 'HooksError')

// A receipt that says the prompt went nowhere: its words, or null for one that delivered.
export function failureOf(r) {
  if (!r || typeof r !== 'object') return null
  if (typeof r.error === 'string' && r.error) return r.error
  if (r.dropped !== undefined) return `dropped by a hook: ${String(r.dropped) || 'no reason given'}`
  return null
}

// The opening words of a prompt, for a failure receipt: by the time anyone reads that
// receipt the entry is gone, and "a prompt was not delivered" does not say which.
export const headOf = text => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)

// How long a failed receipt is the sender's to read. fleet-send waits CLAUDE_FLEET_MOD_CLAIM
// (3s) for the claim and CLAUDE_FLEET_MOD_START (20s) for the receipt; one still there well
// past that was read by nobody, and fleet-inbox reports it (lib/handoff-sweep.mjs).
export const UNREAD_MS = 30_000
