#!/usr/bin/env node
// test/helpers/relay-agent.mjs — a stand-in for an agent in a fleet pane, for the relay's end to
// end check (relay-boot-check.mjs): a chat sent from the phone, through the relay, has to come
// back as an answer the phone shows.
//
//     node test/helpers/relay-agent.mjs <transcript.jsonl> <session-id>
//
// What it does is what fleet-send and fleet-read look at, and nothing else:
//   - It draws a composer between two rules, the shape bin/fleet-send's in_input() reads, with
//     what has been typed inside it. fleet-send pastes, sees its probe in the box, presses Enter,
//     and counts the send as submitted when the probe leaves the box.
//   - On Enter it writes the turn to the transcript as an agent does: the person's message, then
//     an answer, each a line of the transcript format bin/fleet-read --json parses.
// The answer is the prompt, said back: "Heard: <prompt>". So a row can tell this turn's answer
// from any other, and can tell it came from the machine and not from the phone's own echo.
//
// It is not an agent: no model, no tools, no spinner. What it stands in for is everything the
// relay carries, and that is the request, the session poll and the answer, all of which are real.
import fs from 'node:fs';
import crypto from 'node:crypto';

const [TR, SID] = process.argv.slice(2);
if (!TR || !SID) { console.error('usage: relay-agent.mjs <transcript.jsonl> <session-id>'); process.exit(2); }
const out = (s) => process.stdout.write(s);
const RULE = '─'.repeat(48);
const said = [];
let typed = '', parent = null;

function draw() {
  out('\x1b[H\x1b[2J');
  for (const l of said.slice(-12)) out(l + '\r\n');
  out(`${RULE}\r\n❯ ${typed.replace(/\n/g, '\r\n  ')}\r\n${RULE}\r\n  ? for shortcuts`);
}
function record(type, message) {
  const uuid = crypto.randomUUID();
  fs.appendFileSync(TR, JSON.stringify({ parentUuid: parent, isSidechain: false, type, message, uuid,
    timestamp: new Date().toISOString(), sessionId: SID, cwd: process.cwd(), userType: 'external' }) + '\n');
  parent = uuid;
}
function submit() {
  const prompt = typed.trim();
  typed = '';
  if (!prompt) return;
  const answer = `Heard: ${prompt}`;
  record('user', { role: 'user', content: prompt });
  record('assistant', { role: 'assistant', model: 'fixture', type: 'message', content: [{ type: 'text', text: answer }],
    stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
  said.push(`❯ ${prompt}`, `⏺ ${answer}`);
}

if (process.stdin.isTTY) process.stdin.setRawMode(true);
out('\x1b[?2004h');                                  // bracketed paste, as a real composer asks
draw();
process.stdin.on('data', (b) => {
  const s = b.toString('utf8').replace(/\x1b\[20[01]~/g, '');
  for (const ch of s) {
    if (ch === '\r') submit();
    else if (ch === '\x7f') typed = typed.slice(0, -1);
    else if (ch === '\x03') process.exit(0);
    else if (ch === '\n' || ch >= ' ') typed += ch;
  }
  draw();
});
