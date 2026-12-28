// lib/midturn.mjs — a message sent while a turn runs, for whoever reads a conversation for its owner's words.
//
// Claude Code does not file it as a `user` line. The turn takes it in at its next step, and it is written there as
// an `attachment` of type "queued_command", with the words in `prompt` (a string, or blocks) and who sent it in
// `origin`, the same two a user line has. A reader that picks its lines by `"type":"user"` never sees it, and that
// is most of what a person writes to a session that works for an hour: corrections, answers, a change of mind.
//
// `isMeta` is on the attachment (another agent's message has it), so it is carried over, and a reader's own rules
// about who a line is from hold as they are. A finished task and a shell line are filed the same way with another
// `commandMode`: those are nobody's words, and are null.
//   bin/fleet-read does the same in jq, and says how a message's time and its place differ.

/** Written once in the line of every such message: what to look for before parsing a line. */
export const MIDTURN = '"queued_command"';

export function asUserLine(j) {
  const a = j && j.type === 'attachment' ? j.attachment : null;
  if (!a || a.type !== 'queued_command') return j;
  if ((a.commandMode ?? 'prompt') !== 'prompt') return null;
  return { ...j, type: 'user', isMeta: j.isMeta || a.isMeta, origin: a.origin, message: { role: 'user', content: a.prompt } };
}
