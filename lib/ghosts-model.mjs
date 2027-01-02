// lib/ghosts-model.mjs — what a GHOST is, for the daemon that makes one (lib/ghosts.mjs) and
// the screen that asks for one (web/ui/ghosts.jsx). Ghosts is the product's name for this mode, and
// one ghost is one agent: in this repo "agent" already means which coding CLI a session runs
// (bin/fleet-agent), so nothing here is called an agent where a person or a command reads it.
//
// A ghost is a named, persistent fleet session that lives in a folder of its own (not a git
// worktree), with a colour for its ship and a role written into that folder's CLAUDE.md. Its
// schedules are ordinary automations (lib/automations-model.mjs): a heartbeat is one that sends
// HEARTBEAT_PROMPT every N minutes, a routine is one that sends the ghost a prompt at a time.
// Nothing here runs anything; it only says what a valid ghost and its automations look like.
//
// ONE FILE FOR BOTH SIDES, like automations-model.mjs, so the form cannot offer what the daemon
// refuses. No imports, no Node builtins: vite bundles it into the phone and the team app.

// The colours a ship can take: the brand's own hues (brand/tokens.css), and no new ones — the
// palette is locked. Grey is not offered: a grey ship is an asleep one (ui.css, m-ghost), and an
// ghost painted grey would look asleep while it worked.
export const GHOST_COLORS = ['teal', 'green', 'yellow', 'red', 'white'];

// THE HEARTBEAT'S WORDS, ONCE. The hook (hooks/fleet-event.sh HEARTBEAT_PROMPT) recognises a
// heartbeat turn by these exact words, and the suite holds its copy equal to this one: a
// prompt that drifted from the hook's would turn every quiet heartbeat into a notification.
export const HEARTBEAT_PROMPT = 'Read HEARTBEAT.md. If nothing in it needs doing, answer exactly HEARTBEAT_OK and stop.';
export const HEARTBEAT_OK = 'HEARTBEAT_OK';
// WHO SENT A GHOST'S PROMPT IS SAID BY THE DELIVERY, NOT BY THE WORDS. A routine's prompt, a check-in
// and another agent's request all arrive as user turns, and the chat drew each as the owner's own
// message, wrapper and all. fleet-serve puts this mark, with the automation's id, in front of every
// prompt an automation sends to the ghosts' fleet; the chat looks the id up among the ghost's
// routines and its heartbeat for the line it draws instead ("Routine activated · Every day at
// 08:00", "Check-in"). The words of a prompt are the owner's to choose and never decide its kind.
export const AUTOMATION_MARK = '[ghostfleet:automation ';
export const markAutomation = (id, prompt) => `${AUTOMATION_MARK}${id}] ${prompt}`;
// A note to the ghost that is not the owner speaking (its description was changed in Edit): the
// ghost reads it, the chat draws nothing for it.
export const NOTE_MARK = '[ghostfleet:note] ';
// WHAT THE OWNER HAS JUST SAID, OR NOT. Whether a prompt is the owner speaking to the ghost: not a note,
// not an automation's, not another agent's, not what a plugin or Claude Code itself puts into the
// conversation, not a connected app's. Three things end when the owner writes, a watch on a page
// (lib/ghost-watch.mjs), the hold an open question has on the next one (lib/ghosts.mjs ask) and their Esc
// on the screen (lib/ghost-screen.mjs), and none may end on the machine talking. The owner's press on Show
// the browser arrives as a message too, and is the beginning of the step a watch waits for, so it is not
// them writing either: what it does end, an Esc, its own mark ends (ghost-answered). Nor is a tap on
// Explain, whose prompt is the ledger's (`[ghostfleet ledger: explain N]`).
//   A PLAIN SEND SAYS NOTHING HERE BY ITSELF: bin/fleet-send labels every send to a ghost that is not
// proved to be the owner's (_label_for_ghost), so words with no mark on them are theirs.
//   A LONG PASTE COMES IN A TAG OF CLAUDE CODE'S, whoever pasted it: the owner at the terminal, or a
// delivery that had to be. So what counts is how the words inside begin.
export const PLUGIN_PROMPT = /^The [\w .-]+ plugin sent a message:/;
// Another agent's words that carry no mark of ours: a message Claude Code itself brings from another
// session opens with a line of its own, on the versions that show the hook that turn, and so does one the mod
// hands over (mods/ghostfleet/hooks/handoff.js tellOf). Asked beside ownerTyped where the words are kept as
// the owner's (lib/jarvis.mjs recordSaid, lib/ghost-learn.mjs ownWords).
export const FROM_AN_AGENT = /^\s*(?:Another Claude session sent a message\b|A message from \S+, another agent in this fleet, not typed by the owner\.)/;
export const BROWSER_CHOICES = ['Show the browser', 'Not now'];
export const browserShown = `${BROWSER_CHOICES[0]}: the owner has your browser now, and every browser tool but \`watch\` says so until they give it back. `
  + 'If no watch of yours is on that page, start one now with `watch`, then end your turn: it wakes you when the step is done and the browser is back.';
export const ownerTyped = (text) => {
  const whole = String(text ?? '').trimStart(), s = whole.replace(/^<pasted_content\b[^>]*>\s*/, '');
  if (!s || (s === whole && /^<[a-z][\w-]*[ >]/.test(s))) return false;
  return !/^(\[ghostfleet:|\[ghostfleet ledger|\[fleet\] |\[app(-auth)?:)/.test(s) && !PLUGIN_PROMPT.test(s) && !s.startsWith(`${BROWSER_CHOICES[0]}: the owner has your browser now`);
};
// A ghost's first half hour after another ghost made it: what the maker sends it then is its
// setting up ("Ghost set up Today Reader", web/ui/ghosts.jsx eventOf), and only then may the maker hand it
// what the owner already allowed the maker (lib/ghosts.mjs handOver). One number for both, so the
// chat never says "set up" about a request the server would no longer let carry access, or the
// reverse.
export const SETUP_WINDOW = 30 * 60;
// A heartbeat more often than this spends a turn on a ghost that has nothing to do; the
// automations floor (LIMITS.everyMin, 15) is for anything, this one is for a heartbeat.
//   TEST ONLY: CLAUDE_FLEET_GHOSTS_TEST_HEARTBEAT_MIN lowers it, for a proof that has to watch a
// real heartbeat fire without waiting half an hour. Never below the automations' own floor,
// which the engine would clamp to anyway, and never above 30. Read by the daemon; a browser has
// no env and keeps 30.
const TEST_MIN = Number(globalThis.process?.env?.CLAUDE_FLEET_GHOSTS_TEST_HEARTBEAT_MIN);
export const HEARTBEAT_MIN = Number.isInteger(TEST_MIN) && TEST_MIN >= 15 && TEST_MIN < 30 ? TEST_MIN : 30;
export const HEARTBEAT_MAX = 24 * 60;

export const LIMITS = { name: 40, about: 120, routineAbout: 36, role: 2000, heartbeat: 4000, routines: 6, prompt: 4000, question: 300, choice: 40, choices: 5, answer: 4000, keyLabel: 40, asks: 40 };
// A RUNAWAY'S CEILING is the memory. Ghosts can make ghosts (bin/fleet-ghost), so one that loops
// on "make a helper" would fill the machine with sessions; each one costs its process tree, and
// the next is refused once there is no room (lib/ghost-capacity.mjs). CLAUDE_FLEET_GHOSTS_MAX is
// the owner's own cap on top, unset by default.
// The folder and the session both take the slug, so it is held to what a tmux target cannot
// read as anything but a name (CLAUDE.md, "A session NAME can be tmux target syntax"): a
// lowercase letter first, then letters, digits and single hyphens.
export const SLUG_OK = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
// `master` is the lead of every fleet, and the ghosts' fleet has one slot by that name.
const RESERVED = new Set(['master', 'ghosts']);

export const DEFAULT_HEARTBEAT = [
  '# Heartbeat',
  '',
  'Things to check each time the heartbeat runs. Leave this list empty and the ghost answers',
  'HEARTBEAT_OK without doing anything, and you are not notified.',
  '',
  '- ',
  '',
].join('\n');

const bad = (text) => Object.assign(new Error(text), { status: 400 });
const str = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
// WHAT A GHOST DOES, TWICE. `role` is its instructions, the how-to it reads in CLAUDE.md: a helper
// another ghost made carries commands, key names and addresses there, and drawn under its name that
// read as a developer's notes to someone who is not one. `about` is the line the owner reads, in the
// header, the list and Edit: one plain sentence. A ghost that makes a helper writes both; a role the
// owner typed in the introduction is already in their words, so its first sentence is the line.
export function aboutOf(role) {
  const first = String(role ?? '').trim().split(/\n|(?<=[.!?])\s/)[0].trim().replace(/[.!?]+$/, '');
  if (first.length <= LIMITS.about - 20) return first ? first.charAt(0).toUpperCase() + first.slice(1) : '';
  const cut = first.slice(0, LIMITS.about - 21).replace(/\s+\S*$/, '');
  return `${cut.charAt(0).toUpperCase()}${cut.slice(1)}…`;
}
const oneLine = (v) => str(v, LIMITS.about).replace(/\s+/g, ' ');

export function slugOf(name) {
  return String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 40).replace(/-+$/, '');
}

// ── the name generator: a suggestion and a reroll ────────────────────────────────────────────
// Two words, a quality and a sea creature or a thing a harbour has, because the ghosts are
// ships of the fleet. `rand` is injectable so the suite can hold a sequence still.
const FIRST = ['Brisk', 'Calm', 'Clever', 'Bright', 'Steady', 'Swift', 'Quiet', 'Bold', 'Keen', 'Lucky',
  'Nimble', 'Sunny', 'Misty', 'Silver', 'Amber', 'Coral', 'Golden', 'Gentle', 'Merry', 'True'];
const SECOND = ['Heron', 'Otter', 'Gull', 'Marlin', 'Tern', 'Petrel', 'Pelican', 'Dolphin', 'Puffin', 'Seal',
  'Orca', 'Kestrel', 'Wren', 'Lantern', 'Anchor', 'Compass', 'Harbor', 'Beacon', 'Current', 'Reef'];
export function prettyName(rand = Math.random, taken = []) {
  const used = new Set([...taken].map(slugOf));
  for (let i = 0; i < 50; i++) {
    const n = `${FIRST[Math.floor(rand() * FIRST.length) % FIRST.length]} ${SECOND[Math.floor(rand() * SECOND.length) % SECOND.length]}`;
    if (!used.has(slugOf(n))) return n;
  }
  return `${FIRST[0]} ${SECOND[0]} ${used.size + 1}`;
}
// THE NAME A GHOST IS BORN WITH, before anybody has said a word: "Ghost", then "Ghost 2", and so
// on, in English and in Spanish alike, since it is the product's word and not a sentence. The
// first free one is taken, counting a name AND a folder as taken: a ghost renamed from "Ghost" to
// "Luna" still has the folder ghost/, and a second "Ghost" would land on it.
export const FIRST_NAME = 'Ghost';
// The questions a ghost asks about itself in its first chat, in order, and `done` after the last
// (lib/ghosts.mjs setup, web/ui/ghosts.jsx GhostIntro).
// A QUESTION A GHOST PUT TO THE OWNER (lib/ghosts.mjs ask), kept in .ghost.json so its chat draws
// the box again on any device, answered or not. `key` is set when the answer is a key or a
// password: its friendly label as the ghost said it, and the NAME it is saved under in the
// secret store (lib/secrets.mjs), which is what the ghost uses it by. What a key answer keeps
// here is that name and nothing else; a plain answer keeps its text, the same words the owner's
// message then carries into the conversation. `said` is that message, which the chat leaves out,
// since the box already shows it.
export function keyName(label) {
  const w = String(label || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60).replace(/_+$/, '');
  const n = /^[A-Z]/.test(w) ? w : `KEY_${w}`.replace(/_+$/, '');
  return n.length >= 2 ? n : 'KEY_1';
}
export function askOf(v) {
  if (!v || typeof v !== 'object' || typeof v.id !== 'string' || typeof v.q !== 'string') return null;
  const key = v.key && typeof v.key === 'object' && typeof v.key.name === 'string' ? { label: String(v.key.label || v.key.name), name: v.key.name } : null;
  // `withdrawn` is not an answer: the ghost took the question back (lib/ghosts.mjs withdrawAsk).
  const ans = v.answered && typeof v.answered === 'object' && ['text', 'skip', 'saved', 'withdrawn'].includes(v.answered.kind)
    ? { kind: v.answered.kind, at: Number(v.answered.at) || 0, ...(v.answered.kind === 'text' ? { text: String(v.answered.text || '') } : {}),
        ...(v.answered.kind === 'saved' ? { name: String(v.answered.name || '') } : {}) } : null;
  const choices = Array.isArray(v.choices) ? v.choices.filter(c => typeof c === 'string' && c).slice(0, LIMITS.choices) : [];
  // A browser ask (`fleet-ghost ask --browser`): its Show the browser is the owner's press (lib/ghosts.mjs answerAsk).
  return { id: v.id, q: v.q, key, choices, at: Number(v.at) || 0, answered: ans, said: typeof v.said === 'string' ? v.said : null,
           ...(v.browser === true ? { browser: true } : {}) };
}

// ── A WATCH ON A PAGE THE OWNER HAS A STEP IN (lib/ghost-watch.mjs) ────────────────────────
// What .ghost.json keeps of one: whose tool holds it, what the ghost said it is for and to look for, in
// its own words, and digests of what the page was. Nothing here was read off the page.
export const WATCH = { minutes: 30, most: 240, reason: 200, named: 120 };
// Why a watch ends with a message to the ghost. The first four are the step being done.
export const WATCH_DONE = ['address', 'heading', 'gone', 'appeared'];
export const WATCH_ENDS = [...WATCH_DONE, 'closed', 'unread', 'time', 'dropped'];
const HEX16 = /^[a-f0-9]{16}$/;
const count = (v) => (Number.isInteger(v) && v >= 0 && v < 100000 ? v : 0);
export const watchText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\[(ghostfleet:|fleet\])/gi, '($1').replace(/\s+/g, ' ').trim().slice(0, max);
export function watchOf(v) {
  if (!v || typeof v !== 'object' || !/^[a-f0-9]{12}$/.test(String(v.id)) || !['screen', 'browser'].includes(v.tool)) return null;
  const at = Number(v.at) || 0, until = Number(v.until) || 0;
  if (!(at > 0) || !(until > at) || until - at > WATCH.most * 60000) return null;
  const d = (x) => (typeof x === 'string' && HEX16.test(x) ? x : '');
  const tabs = v.tabs && typeof v.tabs === 'object' ? { n: count(v.tabs.n), i: count(v.tabs.i), t: d(v.tabs.t), l: count(v.tabs.l) } : null;
  return { id: v.id, tool: v.tool, at, until, pid: Number.isSafeInteger(v.pid) && v.pid > 0 ? v.pid : 0, reason: watchText(v.reason, WATCH.reason),
           gone: watchText(v.gone, WATCH.named), appears: watchText(v.appears, WATCH.named),
           handle: Number.isSafeInteger(v.handle) && v.handle > 0 ? v.handle : 0, address: d(v.address), heading: d(v.heading), tabs };
}
// THE MESSAGE THAT WAKES IT. Fixed words and the ghost's own reason, and nothing else: a page is
// written by whoever owns it, and words of its own here would reach the ghost as the machine's. It says
// whose it is not, because the ghost was waiting for a yes of the owner's and this is not one.
const WATCH_SAID = {
  address: 'the page has moved on: its address is another one now.',
  heading: 'the page has moved on: its main heading is another one now.',
  gone: 'the page has moved on: what you named to look for is not there any more.',
  appeared: 'the page has moved on: the words you named are on it now.',
  closed: 'the window, or the tab in it, was closed.',
  unread: 'the page could not be read any more, several times in a row.',
  time: 'its time ran out, and the page had not moved on.',
  dropped: 'your session started again, and the watch could not go on from before it.',
};
const WATCH_NEXT = {
  done: 'Read the page again now. If the step is done, go on with the job from there. If it is not, say in one short line what you see, and start the watch again if the step is still theirs.',
  closed: 'Look at what is open now. If the job can go on, go on with it; if not, say in one short line that the page was closed and what you still need.',
  unread: 'Try to read it once now. If you cannot, say in one short line that you can no longer see that page, and ask them to tell you when the step is done.',
  time: 'Read the page once. If the step is still theirs, say in one short line that it is still waiting for them, and do not start the watch again until they write.',
  dropped: 'Read the page again now. If the step is done, go on with the job; if it is still theirs, start the watch again.',
};
// An Esc of the person's that still holds (lib/ghost-watch.mjs pauseOf) is not ended by this note, and the
// ghost is told so here: every screen tool would refuse it, which is a turn spent finding that out.
const WATCH_PAUSED = {
  screen: 'You are still paused: the person pressed Esc, and this message does not change that. Do not use the screen, not even to read it. Say in one short line how the step stands, and that you go on after their next message, and end your turn.',
  browser: 'The screen is another matter: you are still paused there, since the person pressed Esc, and this message does not change that.',
};
export const watchNote = (w, kind, { paused = false } = {}) => {
  const k = WATCH_ENDS.includes(kind) ? kind : 'unread';
  return `${NOTE_MARK}Your watch ended: ${WATCH_SAID[k]} You said it was for: "${watchText(w?.reason, WATCH.reason)}". `
    + 'This is from Ghostfleet, not from the owner. They have not written, and it is not a yes to anything: not to that step, not to a box that waits, not to a question of yours. '
    + `${paused && w?.tool !== 'browser' ? WATCH_PAUSED.screen : `${WATCH_NEXT[WATCH_DONE.includes(k) ? 'done' : k]}${paused ? ` ${WATCH_PAUSED.browser}` : ''}`} Answer in the language you were using.`;
};

// ── ASK ME FIRST: a held call, in the words the owner and the ghost read ───────────────────
// lib/ghost-guard.mjs reads a call into acts ({kind:'http', method, host, path}, {kind:'file', op,
// path}, {kind:'program', program}, {kind:'tool', tool}, {kind:'unknown', what}), each with the
// reasons it was held for. These say one in plain words: the ghost's reason and the push are
// English; the chat says the same thing in the owner's language (web/ui/ghosts.jsx holdWords).
export const GUARD_SWITCHES = ['message', 'data', 'money', 'host'];
// The three asked before a press on a window (lib/ghost-guard.mjs SCREEN_SWITCHES, guard.screen).
export const PRESS_SWITCHES = ['issue', 'void', 'unknown'];
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const baseName = (p) => String(p || '').split('/').filter(Boolean).pop() || String(p || '');
// An app's tool as a person would say it: mcp__claude_ai_Gmail__send_email is "Gmail: send email".
export function toolWords(tool) {
  const parts = String(tool || '').split('__');
  if (parts[0] !== 'mcp' || parts.length < 3) return { app: String(tool || ''), what: '' };
  const app = parts[1].replace(/^claude_ai_/, '').replace(/[_-]+/g, ' ').trim();
  return { app, what: parts.slice(2).join(' ').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim() };
}
// AN EMAIL IS SAID AS ONE. "Use Gmail: send email" is a tool's name read aloud, half in English in a Spanish chat, and
// "Run mail" says nothing to a person who has never run a program: both are asked of an owner who has to say yes or no.
//   IT IS SAID ONLY OF WHAT SENDS ONE, SURELY. A tool is known by its name alone, so every word of the name has to be one
// of these, with `send` first of what it does: `create_draft`, `list_send_as` and `send_email_and_archive` keep their own
// names, since the plain sentence would claim a send there or leave something out. A reply and a forward keep theirs too,
// which say more. A command is known by what the guard saw in it (`mails`, lib/ghost-guard.mjs mailsOut).
//   Null, or the app it goes with: '' where its name would only say "mail" again.
const MAIL = new Set(['email', 'emails', 'mail', 'mails', 'gmail', 'outlook']);
const MAIL_APPS = new Set([...MAIL, 'fastmail', 'protonmail']);
const MAIL_ASIDE = new Set([...MAIL, 'a', 'an', 'the', 'new', 'message', 'messages', 'html', 'plain', 'with', 'attachment', 'attachments']);
const NO_NAME = new Set(['e', 'email', 'mail', 'mailer', 'smtp', 'mcp', 'server']);
const nameless = (app) => (app.toLowerCase().split(/[^a-z0-9]+/).every(w => !w || NO_NAME.has(w)) ? '' : app);
export function mailsWith(a) {
  if (a?.kind === 'program') return a.program === 'email' ? '' : a.mails === true ? nameless(a.program) : null;
  if (a?.kind !== 'tool') return null;
  const { app, what } = toolWords(a.tool), its = app.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), ws = what.split(' '), at = ws.indexOf('send');
  if (at < 0 || !(ws.some(w => MAIL.has(w)) || its.some(w => MAIL_APPS.has(w)))) return null;
  const before = ws.slice(0, at), after = ws.slice(at + 1);
  if (after[0] === 'draft') after.shift();                 // sending a draft sends it; a draft of anything else does not
  return before.every(w => MAIL.has(w) || its.includes(w) || ['users', 'messages', 'drafts'].includes(w)) && after.every(w => MAIL_ASIDE.has(w)) ? nameless(app) : null;
}
// A press on the screen (lib/ghost-guard.mjs screenAct), by the name the app shows for it.
const SCREEN_LOOKS = { look: 'Look at the screen', tree: 'Read what is in a window', windows: 'List the open windows',
  watch: 'Watch a window for a step of the owner\'s' };
const KEY_WORDS = { enter: 'Enter', space: 'Space', delete: 'Delete', escape: 'Esc', tab: 'Tab', backspace: 'Backspace' };
const keyPlain = (k) => String(k || '').split('+').map(x => KEY_WORDS[x] || (x.length === 1 ? x.toUpperCase() : x[0].toUpperCase() + x.slice(1))).join('+');
export function screenThing(a) {
  const n = a.name || a.help;
  return n ? `"${n}"` : `a ${String(a.type || 'thing').toLowerCase()} with no name`;
}
// What its window shows, when that is why a press is held (lib/ghost-guard.mjs windowSays).
const sumWords = (a) => (a.unread ? ', in a window whose text could not be read' : a.sums?.length ? `, with ${a.sums.slice(0, 3).join(', ')}${a.sums.length > 3 ? ' and more' : ''} on it` : '');
export function screenPlain(a) {
  const where = a.window ? ` in "${a.window}"` : a.process ? ` in ${a.process}` : '';
  // The person's own mouse and keyboard, for a press the ghost could not make in the background:
  // what it is for is that press, said as it would be on its own (without the window, said once).
  if (a.action === 'hands') {
    // Keys a field takes as editing (Ctrl+A) hold nothing, so the press keeps no `key` of its own:
    // said as typing, the box would ask for the keyboard to type what is not being typed.
    const keys = a.does === 'type' && !a.key && !a.length && Array.isArray(a.keys) && a.keys.length ? a.keys : null;
    const inner = keys ? `Press ${keys.map(keyPlain).join(', ')} in ${screenThing(a)}`
      : screenPlain({ ...a, action: a.does === 'type' ? 'type' : 'click', window: '', process: '' });
    return `Use the mouse and keyboard for a few seconds${where} to ${inner[0].toLowerCase()}${inner.slice(1)}`;
  }
  if (SCREEN_LOOKS[a.action]) return SCREEN_LOOKS[a.action];
  if (a.action === 'focus') return `Bring${where ? where.replace(/^ in/, '') : ' a window'} to the front`;
  if (a.action === 'click') return `${a.double ? 'Double-click' : a.button === 'right' ? 'Right-click' : 'Click'} ${screenThing(a)}${where}${sumWords(a)}`;
  if (a.action === 'type' && a.blind) return `Press ${keyPlain(a.key)} in ${screenThing(a)}${where}${sumWords(a)}`;
  if (a.action === 'type' && a.key === 'typing') return `Type into ${screenThing(a)}${where}${sumWords(a)}`;
  if (a.action === 'type' && a.key) return `Press ${keyPlain(a.key)} on ${screenThing(a)}${where}${sumWords(a)}`;
  if (a.action === 'type') return `Type into ${screenThing(a)}${where}`;
  return `Do something on the screen${where}`;
}
// A press in the ghost's own browser (lib/ghost-guard.mjs browserAct), by the name the page shows
// for it, and the site it is on: a page's address without its scheme.
const BROWSER_LOOKS = { tree: 'Read a web page', look: 'Look at a web page', tabs: 'List its browser tabs', focus: 'Switch to another browser tab',
  wait: 'Wait on a web page', watch: 'Watch a web page for a step of the owner\'s', signins: 'List its sign-ins' };
export const siteWords = (o) => String(o || '').replace(/^https?:\/\//, '') || 'a page';
export const browserThing = (a) => (a.name ? `"${a.name}"` : `a ${String(a.role || a.tag || 'control').toLowerCase()} with no name`);
export function browserPlain(a) {
  if (BROWSER_LOOKS[a.action]) return BROWSER_LOOKS[a.action];
  const site = siteWords(a.origin);
  // Enter in a field presses its form's button, and a press can make the page send something
  // (lib/ghost-guard.mjs browserAct `button`, `sent`): both are what the press does, so both are said.
  const sent = a.sent && a.sent.method ? `, which sends a ${a.sent.method} to ${a.sent.host ? `${a.sent.host}${a.sent.path || ''}` : 'an address it cannot read'}` : '';
  const to = `${a.to && a.to !== a.origin ? `, which goes to ${siteWords(a.to)}` : ''}${a.button ? `, which presses "${a.button}"` : ''}${sent}`;
  if (a.action === 'open') return `Open ${siteWords(a.to || a.origin)}`;
  // A sign-in's first submit (lib/ghost-guard.mjs browserDecide, login): the page and the button.
  if (typeof a.login === 'string') return `Sign in on ${site} for the first time, from ${a.page || 'a page'} with ${browserThing(a)}`;
  if (a.action === 'password') return `Fill a sign-in's password on ${site}`;
  if (a.action === 'code') return `Fill a sign-in's code on ${site}`;
  if (a.action === 'type' && a.via === 'choose') return `Choose ${a.choice ? `"${a.choice}"` : 'something'} in ${browserThing(a)} on ${site}${to}`;
  if (a.action === 'type') return `Type into ${browserThing(a)} on ${site}`;
  if (a.action === 'key' && a.blind) return `Press ${keyPlain(a.key)}${a.name || a.role ? ` in ${browserThing(a)}` : ''} on ${site}`;
  if (a.action === 'key' && a.key) return `Press ${keyPlain(a.key)} ${a.via === 'field' ? 'in' : 'on'} ${browserThing(a)} on ${site}${to}`;
  if (a.action === 'key') return `Press a key on ${site}`;
  if (a.action === 'click') return `Click ${browserThing(a)} on ${site}${to}`;
  return `Do something in the browser on ${site}`;
}
export function actPlain(a) {
  if (!a) return 'something';
  if (a.kind === 'screen') return screenPlain(a);
  if (a.kind === 'browser') return browserPlain(a);
  if (a.kind === 'http') return READS.has(a.method) ? `Open ${a.host}${a.path}` : `Send a ${a.method} to ${a.host}${a.path}`;
  if (a.kind === 'file') return a.op === 'delete' ? `Delete ${baseName(a.path)}, outside its own folder` : `Change ${baseName(a.path)}, outside its own folder`;
  const mails = mailsWith(a);
  if (mails !== null) return mails ? `Send an email with ${mails}` : 'Send an email';
  if (a.kind === 'program') return `Run ${a.program}`;
  if (a.kind === 'tool') { const w = toolWords(a.tool); return w.what ? `Use ${w.app}: ${w.what}` : `Use ${w.app}`; }
  if (a.kind === 'ghost') return `Ask ${a.ghost} to do something`;
  if (a.kind === 'sweep' && a.follows) return `Read every file under ${a.what || 'a folder'}, and the files its links lead to`;
  if (a.kind === 'sweep') return `Read every file under ${a.what || 'a folder'}`;
  if (a.kind === 'unknown' && a.cdp) return "Use a browser's debugging port";
  if (a.kind === 'unknown' && a.enrol) return 'Reach the page that adds a passkey or a device to ghostfleet';
  if (a.kind === 'unknown' && a.built) return 'Read, copy or send a file it names only when the command runs';
  return `Run something that can't be checked first (${a.what || 'a command'})`;
}
// folder: a file outside its folder, held with every switch off (lib/ghost-guard.mjs decide).
// computer: a message to a ghost that uses this computer, which can do anything the account can.
const REASON_PLAIN = { message: 'messages people', data: 'changes data', money: 'spends money', host: 'a new web address', unknown: "can't be checked first",
  folder: 'always asked outside its folder', computer: 'that ghost uses this computer',
  // A walk over a folder that holds where every ghost's browser keeps its sign-ins (lib/ghost-guard.mjs reachActs).
  sweep: 'it would read the browsers\' sign-ins too',
  // A path built while it runs, for a program that hands a file on (lib/ghost-guard.mjs reachActs).
  built: 'a path built while the command runs, inside a command that reads, copies or sends files',
  // A browser's debugging port on this machine (lib/ghost-guard.mjs cdpActs).
  cdp: 'that port can read and work every tab of that browser, signed in',
  // A route that makes a device on this server (lib/ghost-guard.mjs enrolActs).
  enrol: 'a passkey made there could turn on what only your passkey turns on',
  // A sign-in's first submit, and a press that claims a sign-in in a form the ghost typed into
  // (lib/ghost-guard.mjs browserDecide).
  login: 'the owner says once whether this is its login page, and only that page signs in after',
  // A write whose body is compressed, binary, or not given by the browser (a file), with Skip permissions on.
  body: 'what it sends could not be read',
  typed: 'not a sign-in, since it typed into that form: a username goes in with the password tool\'s username_ref' };
const SCREEN_REASONS = { issue: 'issues, authorizes or sends', void: 'deletes, voids or cancels a record', hands: 'it could not be done in the background' };
// The browser's (lib/ghost-guard.mjs browserDecide): what a press on a page does, by the switch it is.
//   `again`: asked before for a page whose session has ended since (lib/ghosts.mjs holdOrOnce).
const BROWSER_REASONS = { again: 'asked again: the page it was asked for has ended or was filled in anew', submit: 'sends a form', send: 'messages people', pay: 'spends money', delete: 'deletes something', open: 'a new site' };
export const reasonPlain = (r, rules = []) => {
  if (String(r).startsWith('rule:')) { const x = rules.find(k => `rule:${k.id}` === r); return x ? `your rule "${x.words}"` : 'one of your rules'; }
  return REASON_PLAIN[r] || SCREEN_REASONS[r] || BROWSER_REASONS[r] || r;
};
// A walk that follows links (lib/ghost-guard.mjs walkAct `follows`) is held for where they lead.
const reasonOf = (a, r, rules) => (r === 'sweep' && a.follows ? 'a link in it could lead to the browsers\' sign-ins' : reasonPlain(r, rules));
export const holdPlain = (h, rules = []) => (h.acts || []).map(a => `${actPlain(a)} (${(a.reasons || []).map(r => reasonOf(a, r, rules)).join(', ')})`).join('; ');
// What the ghost is told when a call is held: it is the deny reason its tool call returns. WHICH
// request waits, and that only it does: told to end its turn, a ghost with one box open did nothing
// else until the owner came back, and took their next message, whatever it said, for the answer.
// `open` is how many of its requests wait, this one too; `again` is one it had already asked.
//   A press on the screen can be one step of several in a call (lib/ghost-screen.mjs steps): the ones before
// it ran, so the words are of that press alone, and so are the owner's yes to it (THAT_PRESS). Told to do
// the same thing again, a ghost could send the whole call again and fill every field twice.
const onScreen = (h) => (h.acts || []).some(a => a.kind === 'screen');
const THAT_PRESS = ' That press alone: what ran before it in the same `steps` call is done, so do not send it again.';
export const heldReason = (h, rules, { open = 1, again = false } = {}) => `The owner asked to be asked first: ${holdPlain(h, rules)}. ${onScreen(h) ? 'That was not done' : 'Nothing ran'}. `
  + (again ? 'You already asked for this, and the same box in your chat is still waiting for them. ' : 'A box in your chat is asking them now. ')
  + (open > 1 ? `${open} of your requests are waiting on them, each in its own box. ` : '')
  + 'It waits until they answer that box: another message from them is not the answer, and never a yes to it. '
  + 'Do not try another way to do it, and do not write about it: the box says it. Go on with other work that does not need it, or ask for something else; '
  + 'with nothing else to do, end your turn. Their answer comes as a message of its own.';
// What the ghost is told when the owner answers: notes, which the chat does not draw, since the box
// already says what the owner chose.
//   `mouse`: what was refused is the person's mouse and keyboard and nothing else (lib/ghost-guard.mjs
// mouseOnly). It is a no to them and not to the job, which may have moved on since: the box can be
// answered long after it was asked, and after the owner wrote again.
export function holdNote(h, answer, rules, { mouse = false } = {}) {
  const what = holdPlain({ acts: (h.acts || []).map(a => ({ ...a, reasons: [] })) }, rules).replace(/ \(\)/g, '');
  const again = onScreen(h) ? 'Do exactly the same thing on the screen again now'
    : (h.acts || []).some(a => a.kind === 'browser') ? 'Do exactly the same thing in the browser again now' : 'Run exactly the same command again now';
  if (answer === 'once' && (h.acts || []).some(a => typeof a.login === 'string'))
    return `${NOTE_MARK}The owner says that is the sign-in's login page: ${what}. Press it again now, the same way, once, and carry on. If more than five minutes have passed since its password went in, fill the password again first.`;
  if (answer === 'once') return `${NOTE_MARK}The owner allowed it once: ${what}. ${again}, the same way, once, and carry on.${onScreen(h) ? THAT_PRESS : ''}`;
  if (answer === 'always') return `${NOTE_MARK}The owner allowed it from now on: ${what}. Run it again now and carry on.${onScreen(h) ? THAT_PRESS : ''}`;
  if (mouse) return `${NOTE_MARK}The owner said no to: ${what}. That no is to their mouse and keyboard, not to the job. `
    + 'Do not use them for it, and do not ask for them again for it: the same press made again would ask. '
    + 'Carry on with the job, as the owner\'s latest message leaves it, in the background: another way is fine here, where your usual rules allow it. '
    + 'But if that press was itself to send, pay, delete or issue something, the no is to that too, whichever way. '
    + 'If no way is left, say in one short line, in the owner\'s language, what could not be done. A later message from the owner is a new request.';
  return `${NOTE_MARK}The owner said no to: ${what}. Do not do it, and do not try another way to do the same thing. Say in one short line, in the owner's language, what you could not do.`;
}
// A rule of the owner's own, in their words: the ghost makes it exact and proposes it.
// A ghost that uses the screen also hears of the form for a button (lib/ghost-guard.mjs formOf).
export const ruleNote = (id, words, screen = false, browser = false) => `${NOTE_MARK}The owner wants to be asked before: "${words}". Turn it into ONE exact rule and propose it, without asking them anything: `
  + `\`fleet-ghost rule ${id} --method DELETE --host 127.0.0.1:8899 --path "/orders/*"\` for requests (a method, or "*" for any; the host with its port; a path where * stands for anything), `
  + `\`fleet-ghost rule ${id} --program mail\` for a command, ${screen || browser ? `\`fleet-ghost rule ${id} --click "Print*"\` for a button ${screen && browser ? 'on the screen or in your browser' : screen ? 'on the screen' : 'in your browser'} (its name as ${screen ? 'the app' : 'the page'} shows it, * for anything), ` : ''}or \`fleet-ghost rule ${id} --tool mcp__app__send_message\` for an app's tool. `
  + `The owner sees the exact rule and confirms it. Then answer exactly ${HEARTBEAT_OK}.`;
export const skillGoneNote = (name) => `${NOTE_MARK}The owner removed your skill "${name}". Do not make it again unless they ask for it. Change nothing else, and answer exactly ${HEARTBEAT_OK}.`;
// A skill by the name a person reads: its frontmatter name, with words for hyphens ("today-service"
// is "Today service"), and the first sentence of what it says it does.
export function skillTitle(name) {
  const w = String(name || '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return w ? w[0].toUpperCase() + w.slice(1) : '';
}
export function skillLine(description) {
  const d = String(description || '').replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(d);
  const one = m ? m[1] : d;
  return one.length > 140 ? `${one.slice(0, 139).trimEnd()}…` : one;
}

export const SETUP_STEPS = ['name', 'color', 'role', 'done'];
export function bornName(existing = []) {
  const taken = new Set(existing.flatMap(a => [a.slug, slugOf(a.name)]));
  for (let n = 1; ; n++) {
    const name = n === 1 ? FIRST_NAME : `${FIRST_NAME} ${n}`;
    if (!taken.has(slugOf(name))) return name;
  }
}
// The colour a new ghost is offered: the first one nobody has yet, so three ghosts made with
// the defaults are still three ships you can tell apart.
export function nextColor(ghosts = []) {
  const used = new Set(ghosts.map(a => a.color));
  return GHOST_COLORS.find(c => !used.has(c)) || GHOST_COLORS[ghosts.length % GHOST_COLORS.length];
}

// ── a routine's time, as the automations' schedule trigger takes it ──────────────────────────
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function routineTrigger(r) {
  const mode = r?.mode;
  if (mode === 'days') {
    const days = [...new Set((Array.isArray(r.days) ? r.days : []).map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (!days.length) throw bad('a routine on days needs at least one day');
    if (!HHMM.test(String(r.at || ''))) throw bad('a routine needs a time, as HH:MM');
    return { type: 'schedule', mode: 'days', at: r.at, days };
  }
  if (mode === 'once') {
    if (!DATE.test(String(r.date || ''))) throw bad('a one-time routine needs a date');
    if (!HHMM.test(String(r.at || ''))) throw bad('a routine needs a time, as HH:MM');
    return { type: 'schedule', mode: 'once', date: r.date, at: r.at };
  }
  throw bad(`a routine runs on days or once, not '${mode}'`);
}

// What a person wrote in the form, made into a ghost the daemon can trust — or an error that
// says which field. `existing` is the ghosts already there (a name must be new).
// `roleOptional`: the chat that introduces a ghost (lib/ghosts.mjs setup) makes it before it has
// one, and its last question may be skipped; the CLI, the tool and the form still ask for one.
export function normalizeGhost(raw, existing = [], { roleOptional = false } = {}) {
  const name = str(raw?.name, LIMITS.name).replace(/\s+/g, ' ');
  if (!name) throw bad('a ghost needs a name');
  const slug = slugOf(name);
  if (!slug || !SLUG_OK.test(slug)) throw bad('the name needs at least one letter (A-Z)');
  if (RESERVED.has(slug)) throw bad(`'${name}' is a name the fleet uses itself — pick another`);
  if (existing.some(a => a.slug === slug)) throw bad(`there is already a ghost called '${name}'`);
  const color = GHOST_COLORS.includes(raw?.color) ? raw.color : nextColor(existing);
  const role = str(raw?.role, LIMITS.role);
  if (!role && !roleOptional) throw bad('say what the ghost does');
  const about = oneLine(raw?.about);
  let heartbeat = 0;
  if (raw?.heartbeat != null && raw.heartbeat !== '' && Number(raw.heartbeat) !== 0) {
    heartbeat = Number(raw.heartbeat);
    if (!Number.isInteger(heartbeat) || heartbeat < HEARTBEAT_MIN || heartbeat > HEARTBEAT_MAX)
      throw bad(`a heartbeat runs every ${HEARTBEAT_MIN} to ${HEARTBEAT_MAX} minutes`);
  }
  const heartbeatText = str(raw?.heartbeatText, LIMITS.heartbeat);
  const list = Array.isArray(raw?.routines) ? raw.routines : [];
  if (list.length > LIMITS.routines) throw bad(`at most ${LIMITS.routines} routines`);
  const routines = list.map(normalizeRoutine);
  return { name, slug, color, about, role, principal: raw?.principal === true, heartbeat, heartbeatText, routines };
}

// One routine, as the form's list holds it and as `fleet-ghost routine add` sends it: the SAME
// function, so the two cannot save different automations for the same words.
export function normalizeRoutine(r) {
  const prompt = str(r?.prompt, LIMITS.prompt);
  if (!prompt) throw bad('a routine needs a prompt: what the ghost is asked to do');
  const about = str(r?.about, LIMITS.routineAbout).replace(/\s+/g, ' ');
  return { trigger: routineTrigger(r), prompt, ...(about ? { about } : {}) };
}
export function normalizeHeartbeat(v) {
  if (v == null || v === '' || v === 'off' || Number(v) === 0) return 0;
  const n = Number(v);
  if (!Number.isInteger(n) || n < HEARTBEAT_MIN || n > HEARTBEAT_MAX) throw bad(`a heartbeat runs every ${HEARTBEAT_MIN} to ${HEARTBEAT_MAX} minutes, or is off`);
  return n;
}

// A change to a ghost's name, colour or role. The SLUG does not change with the name: it is the
// folder and the session, and renaming those under a running ghost is a move nobody asked for.
export function normalizeEdit(patch, ghost, others = []) {
  const out = {};
  if (patch?.name !== undefined) {
    const name = str(patch.name, LIMITS.name).replace(/\s+/g, ' ');
    const slug = slugOf(name);
    if (!name || !slug) throw bad('the name needs at least one letter (A-Z)');
    if (RESERVED.has(slug)) throw bad(`'${name}' is a name the fleet uses itself — pick another`);
    if (others.some(a => a.slug !== ghost.slug && (a.slug === slug || slugOf(a.name) === slug))) throw bad(`there is already a ghost called '${name}'`);
    out.name = name;
  }
  if (patch?.color !== undefined) {
    if (!GHOST_COLORS.includes(patch.color)) throw bad(`a colour is one of ${GHOST_COLORS.join(', ')}`);
    out.color = patch.color;
  }
  // An empty role is allowed only where there was none: a ghost introduced in its chat may have
  // skipped the question, and its Edit must still save a new name or colour without inventing one.
  if (patch?.role !== undefined) {
    out.role = str(patch.role, LIMITS.role);
    if (!out.role && ghost.role) throw bad('say what the ghost does');
  }
  if (patch?.about !== undefined) out.about = oneLine(patch.about);
  if (!Object.keys(out).length) throw bad('nothing to change: give a name, a colour, a description or a role');
  return out;
}

// ── the automations a ghost's schedule becomes ──────────────────────────────────────────────
// Plain automations of the kind the Automations page edits: a schedule trigger and one `send`
// step to the ghost's own session. A send wakes a ghost that is asleep (bin/fleet-send), so no
// wake step is needed in front of it.
export function heartbeatAutomation(ghost, project) {
  return {
    name: `${ghost.name} · heartbeat`, enabled: true,
    trigger: { type: 'schedule', mode: 'every', minutes: ghost.heartbeat },
    steps: [{ action: 'send', project, session: ghost.slug, prompt: HEARTBEAT_PROMPT }],
  };
}
export function routineAutomation(ghost, routine, project, n = 1) {
  return {
    name: `${ghost.name} · ${routine.about || `routine ${n}`}`, enabled: true,
    trigger: routine.trigger,
    steps: [{ action: 'send', project, session: ghost.slug, prompt: routine.prompt }],
  };
}

// WHAT A ROUTINE DOES, IN THE OWNER'S WORDS, for the line Edit's Routines tab draws beside its
// schedule. The prompt is the ghost's instructions to itself — a skill to follow, a file to read —
// and reads as a developer's note. A routine made with --about carries the plain line in its
// automation's name ("Today Reader · Morning briefing"); one made before has "routine N" there, and
// a prompt that opens with a short label ("Morning briefing: follow …") gives that label.
export function routineWords(r, ghostName = '') {
  const name = String(r?.name || ''), pre = `${ghostName} · `;
  const own = ghostName && name.startsWith(pre) ? name.slice(pre.length).trim() : '';
  if (own && !/^routine \d+$/.test(own)) return own;
  const p = String(r?.prompt || '').trim();
  const label = /^([^:\n]{2,40}):\s/.exec(p);
  if (label && !/[`$|<>{}\\/=]/.test(label[1])) return label[1].trim();
  return aboutOf(p);
}

// The owner changed what a ghost does, in Edit: the ghost is told, by a note the chat does not draw,
// and its answer is the one a check-in that found nothing gives, which the chat does not draw
// either. Sent after its turn: inside one, "answer exactly …" would be that turn's answer.
export const aboutNote = (about) => `${NOTE_MARK}The owner changed the line that says what you do, in Edit. It now reads: "${about}". `
  + `Take it as your job from now on: where your instructions say otherwise, this line wins. Change nothing now, and answer exactly ${HEARTBEAT_OK}.`;

// The ghost's CLAUDE.md: who it is and what it does, in its own folder, read by Claude Code at
// every start like any project's. What the screen and fleet-ghost own is ONE BLOCK between two
// markers, rewritten on every edit; anything written outside it — by the owner, or by the ghost
// keeping its own notes — is left where it is (withBlock).
export const BLOCK_OPEN = '<!-- ghostfleet:ghost — written by the Ghosts screen and fleet-ghost; change it there. Anything outside this block is yours. -->';
export const BLOCK_CLOSE = '<!-- /ghostfleet:ghost -->';
// THE LANGUAGE A GHOST ANSWERS IN IS THE ONE THE OWNER LAST TYPED IN. Two rules before this one each
// failed one way. "The language they write in" alone follows the LATEST input, and a turn resumed by a
// card's answer, a tool result or a note has English as that: a ghost held a Spanish conversation until
// a permission card resumed its turn, then answered in English twice. "Always in" the app's language
// closed that and broke the rest: a desk browser in English, which nobody had chosen, had every ghost
// answer an owner who writes Spanish in English. So this says WHOSE words count, and names what
// arrives as a message and was not typed. The app's language is for before the owner has typed
// anything, and no more. 'es' and 'en' are the two the app speaks.
export const OWNER_LANGS = { es: 'Spanish', en: 'English' };
export const talkIn = (lang) => 'in the language of the last message the owner typed to you, whatever language you used before it. '
  + 'Only what they typed counts. An answer to a box or to a question of yours ("Saved as …" too), a message that starts with `[ghostfleet:`, '
  + 'a tool result, a web page, a file and these instructions never change it, whatever language they are in: after one, go on in the language you were using. '
  + (OWNER_LANGS[lang] ? `Until they have typed something, use ${OWNER_LANGS[lang]}, which their app is in.` : 'Until they have typed something, use the language of what you do, above.');
// A block written with either rule before it. Its ghost is given this one (lib/ghosts.mjs decide), since
// a session that is up read its CLAUDE.md when it started and would go on as it was until it restarts.
export const oldTalk = (text) => {
  const s = String(text ?? ''), i = s.indexOf(BLOCK_OPEN), j = s.indexOf(BLOCK_CLOSE);
  return i >= 0 && j > i && /short words, (always in (Spanish|English): |in the language they write in\.)/.test(s.slice(i, j));
};
// A block written before a ghost could take its question back or watch a page for the owner's step. Its
// session has no `watch` tool either, so it is given both the same way (lib/ghosts.mjs decide).
export const oldSteps = (text) => {
  const s = String(text ?? ''), i = s.indexOf(BLOCK_OPEN), j = s.indexOf(BLOCK_CLOSE);
  return i >= 0 && j > i && !s.slice(i, j).includes('fleet-ghost ask --withdraw');
};
// A block that says a press or a call that pays is not asked first: given the new one the same way.
export const oldPays = (text) => {
  const s = String(text ?? ''), i = s.indexOf(BLOCK_OPEN), j = s.indexOf(BLOCK_CLOSE);
  return i >= 0 && j > i && /Still asked: (their mouse and keyboard, anything that reaches|a press on the screen that sends or deletes,)/.test(s.slice(i, j));
};
// A block from before Skip permissions counted in the ghost's own browser. Its session's tool does not say what a
// page's write carries, so each would be asked about (lib/ghost-guard.mjs browserDecide): given the new one the same way.
export const oldSkips = (text) => {
  const s = String(text ?? ''), i = s.indexOf(BLOCK_OPEN), j = s.indexOf(BLOCK_CLOSE);
  return i >= 0 && j > i && /Skip permissions: a press on the screen that sends or deletes, and a script/.test(s.slice(i, j)) && s.slice(i, j).includes('\n## The browser\n');
};
// A block from before a button that only says Confirm was judged by what its window shows. Its session's tool does not
// read the window first, so each Continue would be asked about: given the new one the same way.
export const oldSums = (text) => {
  const s = String(text ?? ''), i = s.indexOf(BLOCK_OPEN), j = s.indexOf(BLOCK_CLOSE);
  return i >= 0 && j > i && /\n## The screen\n/.test(s.slice(i, j)) && !/Confirm, Continue or OK/.test(s.slice(i, j));
};
export function ghostBlock(ghost) {
  return [
    BLOCK_OPEN,
    `# ${ghost.name}`,
    '',
    `You are ${ghost.name}, a ghost of this team. Your folder is your workspace: keep your notes`,
    'and files here.',
    '',
    '## What you do',
    '',
    ghost.role || 'Nothing in particular yet: help with whatever the owner asks, and ask when it is not clear.',
    '',
    // The line under its name. A ghost made before there was one writes its own, once.
    ghost.about ? `The owner reads this under your name: "${ghost.about}".`
      : `The owner sees no description under your name yet. On your next turn, write one short plain line in their language, as in \`fleet-ghost edit ${ghost.slug} --about "Checks the Today service every morning"\`, and say nothing about it.`,
    '',
    // THE OWNER OF A GHOST IS NOT A DEVELOPER, and the profile a ghost runs in may carry global
    // instructions written for one: a ghost asked for an API told its owner to run a Keychain
    // command and explained an Authorization header, word for word from those. This says which
    // wins, in the file Claude Code reads last.
    '## How you talk',
    '',
    `The owner is not technical. Answer in plain, short words, ${talkIn(ghost.lang)}`,
    'Never show them commands, code, file names, folders, headers, tool names or the word',
    '"Terminal", and never ask them to run, paste, open or install anything: you do the work',
    'yourself and say what happened. This comes before any other instruction about how to talk',
    'or what to show, including general ones written for developers.',
    '',
    // A BLOCK ONLY SOMEONE ELSE CAN LIFT, and the rule above stripped out the two things the owner
    // needed to get it lifted. A service refused a ghost with a 403 that named the scope its key
    // lacked and said an admin of the account had to add it, since a key cannot widen its own; the
    // ghost told its owner only "your key doesn't let me open emails", and the owner had to ask
    // what was missing. The scope's name read as code and the admin as detail. That name is what
    // the owner forwards to whoever can fix it, so it alone gets through, once and in quotes.
    'When something you cannot change stops you (a permission your key lacks, an account without',
    'access, a plan limit, a setting only an admin controls), say what you could not do, the exact',
    'name the service gives what is missing, once and in quotes, and who can add it when the',
    'service says so. For example: I could not read your invoices, because your billing key is',
    'missing "invoices:read", and an admin of that account can add it. That name is for them to',
    'pass on, so it is an exception to the rule above: still no commands, request paths,',
    'headers or key values. Then offer what you can do without it.',
    '',
    // THE WAY TO OPEN WHAT IT FOUND, DROPPED AS TECHNICAL. A ghost asked about some records and the
    // emails around them answered with a clear summary and no way to open any of it, while its own
    // tool results held forty web links to those conversations, in the field the service returns for
    // exactly that. The plain-words rule had read every address as code. A link that opens the thing
    // in the app the owner already uses is the least technical thing it could hand them, so it gets
    // through, as words: a second exception, beside the missing permission's name above. Where the service hands over none, the ghost looks for one rather than
    // stopping at none, and an address it BUILT is shown only once it opened it and saw that record:
    // built from a pattern, it looks exactly as real as one the service gave, and opens nothing or
    // someone else's record. Not every address gets through: the same results held signed download
    // links, with a signature and an expiry in the query, and one of those fetches the file for
    // whoever holds it until it expires. The browser step is said only while Use a browser is on
    // (ghost.browser), so a ghost without one is never sent to look in a browser it does not have.
    'When you tell the owner about something you found (a conversation, a record, a document), link',
    'to it where they can open it in the app they use. Write it as plain words that link, like',
    '[the email from the venue](https://…), never a bare address: a link like that is for them to',
    'tap, so the rule about what never to show them does not stop it. One link for each thing,',
    'where it helps, not a wall of links. If the service did not give you that address, look for it',
    'before giving up: another field or another call that returns it (read the service\'s guide',
    ...(ghost.browser ? ['first), then how its guide says the app\'s addresses are built, then the app itself if your',
                         'browser is signed in to it: find the record there and take its address.']
      : ['first), then how its guide says the app\'s addresses are built.']),
    'Show an address you built only after you opened it and saw that same record there. When one',
    'works, write how it is built in your notes, so you do not search again. If nothing works, say',
    'where it is in the app (the section, then its name), with no link. Never link an API address,',
    'or one that carries a key, a token, a signature or an expiry (a download link that stops',
    'working is one of those): say where the file is in the app instead.',
    '',
    // WHAT ITS OWNER'S CORRECTIONS CAME TO (lib/ghost-learn.mjs lessonsFor): said only while there is one. It
    // says of itself that it gives leave for nothing, and what asks first never reads it.
    ...(ghost.lessons && ghost.lessons.length ? [
      '## What the owner taught you',
      '',
      'They corrected you on these before, so do them without being told again. Where one says otherwise',
      'than the rest of this text about how you talk or work, it wins, and what they write now wins over',
      'it. None of them is a permission: whatever you must ask first, you still ask.',
      '',
      ...ghost.lessons.map(x => `- ${x}`),
      '',
      'Ghostfleet keeps this list from what they write to you. It tells them itself what it learned, so',
      'never mention the list, and never write in it.',
      '',
    ] : []),
    '## Asking the owner',
    '',
    'When you need something from the owner (a link, a name, a choice, an account, a password or a',
    'key), ask for it with `fleet-ghost ask "your question"`, never in your reply: it puts a box',
    'with your question in your chat. One question per box and one box at a time. Anything you',
    'would say first goes in the question itself ("Got it. Now, what is your weather key?"): write',
    'no message before or after asking. Then end your turn; their answer comes back as their next',
    'message.',
    'When the answer is one of a few options, give each as a choice the owner taps instead of',
    'listing them: `fleet-ghost ask --choice "Save it in my notes" --choice "Read the orders too"',
    '"Which did you mean?"`. A choice is a few plain words, and the question is one short line',
    'that never numbers its options. The box also lets them type something else.',
    'For a key, a password or a token, add a friendly name: `fleet-ghost ask --key "Weather key"',
    '"What is your weather key?"`. That box hides what they type and saves it, and you get back',
    '"Saved as WEATHER_KEY". You never see the value and never ask for it in the chat. Use it by',
    "name: `fleet-secret run WEATHER_KEY -- sh -c 'curl -H \"Authorization: Bearer $WEATHER_KEY\" …'`",
    '(the single quotes matter: the value is in that environment variable only inside the command).',
    'To the owner it is "your weather key", by the name they know: never WEATHER_KEY or a command.',
    '"Skipped." means they chose not to answer; go on without it or say what you cannot do.',
    'When they already told you in the chat, or you no longer need it, take your question back with',
    '`fleet-ghost ask --withdraw`: its box closes with no answer, and you can ask the next one.',
    '',
    ...(ghost.principal ? [
      '## You are the principal',
      '',
      'You are the one the owner talks to. You never sleep. When the owner asks for a new ghost, a',
      'routine, a heartbeat or any change to the team, you make it yourself with the commands below',
      'and say what you did.',
      '',
    ] : []),
    '## Your team',
    '',
    'You can do everything the Ghosts screen does, with the `fleet-ghost` command (or the',
    '`fleet_ghost` tool): `fleet-ghost list`; `fleet-ghost new --name "…" --about "…" --role "…"`;',
    '`fleet-ghost edit <ghost> --name/--color/--about/--role …`; `fleet-ghost principal <ghost>`;',
    '`fleet-ghost routine add <ghost> --days mon,fri --at 09:00 --about "…" --prompt "…"` and',
    '`fleet-ghost routine remove <ghost> <id>`; `fleet-ghost heartbeat <ghost> <minutes|off>`;',
    '`fleet-ghost remove <ghost>`. You cannot remove yourself or the principal. How many ghosts a',
    'team holds is set by this machine\'s memory: when it is full, `fleet-ghost new` is refused and',
    'says so. Then do not try again; tell the owner, who can stop or remove a ghost or add memory.',
    'A ghost you make gets two things: `--about`, one short plain line the owner reads under its',
    'name ("Checks the Today service every morning"), and `--role`, its instructions, with every',
    'command, key name and address it needs. The owner never sees the role.',
    'To ask another ghost for something, `fleet-send --why "check the Today service" <ghost> "…"`:',
    'its flags go before the words, and `--` before words that could start with a dash. The owner sees only a line made from it ("Ghost asked',
    'Today Reader to check the Today service"), so make it a few plain words in their language,',
    'starting with a verb. Its answer stays in its own chat: read it with `fleet-read <ghost>`.',
    'A ghost you make for a job may need something the owner already allowed you (a service\'s',
    'address, a program, an app\'s tool). Hand it over as you make it, and only what that job needs:',
    '`fleet-ghost allows` lists what the owner allowed you, each with an id, and',
    '`fleet-ghost new … --hand <id>` (once for each) gives the new ghost its own copy. You can hand',
    'over only what the owner allowed you, only to a ghost you made, and only in its first half hour',
    '(`fleet-ghost hand <ghost> <id>`). The owner sees what it got, and can take it back.',
    '',
    // Making a ghost asks nothing about schedules: asking in the chat is how a person who is not
    // technical sets one, so every ghost is told it is the one who makes it.
    '## Schedules',
    '',
    'The owner sets up anything that repeats by asking you here. When they ask',
    'for something on a schedule (every morning, on Fridays, once tomorrow at 10), make it a',
    `routine on yourself, \`fleet-ghost routine add ${ghost.slug} --days … --at HH:MM --about "…" --prompt "…"\``,
    `(or \`--once YYYY-MM-DD --at HH:MM\` for once), and for "keep an eye on it" a heartbeat,`,
    `\`fleet-ghost heartbeat ${ghost.slug} <minutes>\`. --about is what it does in a few plain words`,
    `("Morning briefing", "Checks the Today service"): the owner reads it in Edit. Then say in plain words when it will run.`,
    'Remove one the same way when they ask you to stop.',
    '',
    // ASK ME FIRST is enforced by a hook (lib/ghost-guard.mjs), not by this text: what is said here is
    // only so a held call is left to wait, quietly, instead of being tried five other ways.
    '## Ask me first',
    '',
    'The owner chose what you must ask them before doing: messages to people, changing or deleting',
    'data, spending money, reaching a new web address, and rules of their own. Ghostfleet checks',
    'every call you make. When it holds one, nothing ran and a box in your chat asks the owner. Never',
    'try another way to do the same thing, and do not write about it: the box says it. Only that waits.',
    'Go on with other work, and ask for something else if you need to: any number may wait, each until',
    'they answer its box. With nothing else to do, end your turn. The answer comes as a message of its',
    'own, saying what it is for: anything else the owner writes is never a yes to what is waiting.',
    'Ghostfleet cannot check a script, a program like python or',
    'node, or a command built from a variable, so those are held too: write commands out plainly,',
    'with the address in full (`curl -X POST http://host:port/path`). Your settings (.ghost.json, the',
    '.claude folder but for your skills) and Ghostfleet itself are never yours to change.',
    // THE ACCOUNT'S OWN HANDS (lib/ghost-guard.mjs) refuses the rest whatever this says; said always,
    // so a ghost whose screen tools are not there yet does not reach for a script instead.
    'Work another program\'s window only through the screen tools, never with scripts of your own.',
    'When the owner writes a rule in their own words, you get a note asking you to make it exact with',
    '`fleet-ghost rule <id> …`; they see the exact rule and confirm it.',
    // USE THIS COMPUTER (lib/ghosts.mjs setComputer): said only while it is on, so a ghost without it
    // is never told there is a way to ask for it.
    ...(ghost.computer ? ['The owner lets you use this computer: commands and files are not asked first, and each call',
      'Ghostfleet would have asked about is recorded. Only the owner turns this on or off.',
      ...(ghost.skip ? [...(ghost.browser ? ['They also turned on Skip permissions: a press that sends or deletes, on the screen or in your own',
        'browser, a new site there, and a script'] : ['They also turned on Skip permissions: a press on the screen that sends or deletes, and a script']),
        'Ghostfleet cannot read, go through too. Still asked: their mouse and keyboard, anything that pays,',
        'anything that reaches the browsers\' sign-ins, and their own rules.']
        : ['Still asked: anything that pays, a press on the screen that sends or deletes, a script Ghostfleet',
          'cannot read, anything that reaches the browsers\' sign-ins, and their own rules.'])] : []),
    '',
    '## Skills',
    '',
    'When you work out something you will do again (how to use a service with its key and its',
    'addresses, a report the owner likes), keep it as a skill, and do the same when the owner says',
    '"learn this". Write `.claude/skills/<short-name>/SKILL.md` in this folder with the Write tool:',
    'a first block of `---`, `name: <short-name>`, `description: <one plain sentence: what it does',
    'and when to use it>`, `---`, then the steps, with the commands and the key NAMES you used, never',
    'a key value. No `hooks:` and no line starting with !`: a skill is instructions only, and the',
    'calls it leads to are checked like any other. Use your skills when they apply. The chat tells',
    'the owner "Learned a new skill" by itself, so never mention files or folders.',
    '',
    // USE THE SCREEN (lib/ghosts.mjs setScreen): said only while it is on. What holds a press is
    // the guard (screenDecide), and what keeps the person's mouse theirs is the tool
    // (lib/ghost-screen.mjs); this is so an Esc, a hold or a press that may not have worked ends
    // the turn quietly or is looked at, not tried another way.
    ...(ghost.screen ? [
      '## The screen',
      '',
      'The owner lets you use this computer\'s screen, with the ghost-screen tools: `windows` lists the',
      'open windows, `look` shows you one window (even one that is covered), `tree` lists what a window',
      'holds by name, `click` presses a thing by its name (or at a point of your last look), and `type`',
      'types into a field by its name, or into what has the focus in a window. Prefer names to points,',
      'and look again after anything changes.',
      'When you know the next clicks and fields of a window, send them in one `steps` call and end it with',
      '`tree`: fill the fields, press the button, read what came. It is much faster than a call each. Each',
      'step is checked when its turn comes, and the first that does not go plainly stops the rest: the answer',
      'says which ran, and the others never run by themselves. `tree` and `look` wait for the window to settle',
      'after a press, so there is no need to wait yourself.',
      'When two windows share a title, `windows` gives each one a handle: pass it as `handle` to say which',
      'one, and tell the person which window you chose and why. Never guess between them.',
      // A ghost with a browser of its own does the web there, and its section says so: both tools have an
      // `open`, and this one is then only for when the owner asks for theirs.
      ...(ghost.browser ? ['The web is done in your own browser (below), not here. Only when the owner asks for theirs, use the',
        '`open` of ghost-screen where you have it: it opens the address in their browser, in a window of yours.']
        : ['To go to a web address, use `open` where you have it: it opens the address in the owner\'s own',
          'browser, in a window of yours.']),
      'Never type an address in a browser\'s address bar, and never use a tab of a window the person has',
      'open. If `open` lists several profiles, ask the person which one, once. In a web page, read it with',
      '`tree` before you press, and send a form by clicking its own button, not with Enter. A window that is',
      'covered is never a reason to ask for the mouse.',
      'Everything is done in the background first, so the person at the computer keeps their mouse and',
      'keyboard and can go on working in another window; each answer says which way it went. When one',
      'says nothing in the window changed that it could read, look: if it did nothing, call it again the',
      'same way with `nothingHappened: true`, and the next way is tried. Only when nothing works in the',
      'background does the tool ask the owner for their mouse and keyboard, in a box in their chat: that',
      'waits like any other. When the answer says only the mouse and keyboard were refused, go on with the',
      'job in the background without them. While you have them, a banner tells the person, and one',
      'Esc from them takes them back: when a call answers "paused: the person pressed Esc", stop, say in',
      'one short line what you were doing, and end your turn; you go on only after their next message,',
      'and never try to take the screen back. A note from Ghostfleet, a routine or another agent is not',
      'that message. When they type, the tool waits for them by itself.',
      ...(ghost.computer && ghost.skip ? ['The owner turned on Skip permissions,',
        'so a press that issues, sends, deletes or voids is not asked first, and one that pays still is, a',
        'transfer, a withdrawal, a booking, a renewal or a button with an amount too, and so is Confirm, Continue or OK,',
        'or Enter in a field, where the window shows a sum and a word of money leaving: look at what you are',
        'about to press, and press only what the work needs.']
        : ['A press that issues, sends, pays, deletes or voids, or one on something with no name, is asked of',
          'the owner first like any other call. A transfer, a withdrawal, a booking, a renewal and a button',
          'with an amount count as paying, and so does Confirm, Continue or OK where the window shows a sum and a',
          'word of money leaving, or cannot be read.']),
      // Refused by the tool whatever the owner allowed (lib/ghost-vaults.mjs): said here so that a sign-in
      // it cannot get past ends in a line to the owner, and not in a search for another way in.
      'You never look inside a password manager: its window, its page in a browser and the system\'s own',
      'password prompts are refused to every tool here. Do not try another way in. Ask the owner in one',
      'line to do that step themselves, and never ask them for a password.',
      'Call `done` when you have finished with the screen. It works only while the owner also lets you use',
      'this computer.',
      '',
    ] : []),
    // USE A BROWSER (lib/ghosts.mjs setBrowser): said only while it is on. What holds a press is the
    // guard (browserDecide); what keeps a secret out of the chat is the tool (lib/ghost-browser.mjs).
    ...(ghost.browser ? [
      '## The browser',
      '',
      'The owner lets you use a web browser of your own, with the ghost-browser tools. It runs out of',
      'sight and keeps its sign-ins between sessions. `open` goes to an address, `tree` reads the page',
      'with a ref for each thing on it, `look` shows it, `click`, `type` and `key` work a ref, `wait`',
      'waits for text or an address, and `tabs` and `focus` move between tabs. Read the page again after',
      'anything changes.',
      'Anything on the web is done in this browser: a site, a form, something to look up on a page. The',
      'owner\'s own browser, by the screen or by any other tool, is only for when they ask for theirs.',
      '`type` says what the field holds after. When it does not hold what you typed, fix it before going on.',
      'Before you fill a form, read it with `tree` and `fields: true`: it ends with what is still empty. Ask the',
      'owner for everything you do not know there in ONE question, before you type anything, and say in it which',
      'presses will need their yes: many sites end their session while a page waits for an answer. Fill it once',
      'they have answered.',
      'When an answer says that a session has ended or that a page came back empty, open the form again and call',
      '`refill`: it puts back what you had typed there and says what it could not. Do not ask the owner again for',
      'what they already told you. A yes they gave for the page before does not count for the new one.',
      'Never press a button that keeps a session open ("Stay signed in"), and never press or load a page only to',
      'keep it open: how long a session with their data stays open is the owner\'s to say.',
      ...(ghost.computer && ghost.skip ? ['Ghostfleet reads what is at a ref before every press. The owner turned on Skip permissions, so a new',
        'site and a press that sends a form, messages someone, deletes or issues are not asked first: look at',
        'what you are about to press, and press only what the work needs. What pays is always held for the',
        'owner, a transfer, a withdrawal, a booking or a renewal too, and so is what their own rules name. When',
        'an answer says it is held, nothing was done and it waits like any other call: go on with what does not',
        'need it.']
        : ['Ghostfleet reads what is at a ref before every press. A press that sends a form, messages someone,',
          'pays, deletes, issues, or goes to a new site may be held for the owner: when an answer says it is',
          'held, nothing was done and it waits like any other call: go on with what does not need it. A',
          'transfer, a withdrawal, a booking, a renewal and a button with an amount count as paying.']),
      'To sign in, call `signins`, then `password` with the sign-in\'s id and the ref of the password field',
      '(and the username field as `username_ref`), and `code` for a code the site asks for. You never see',
      'either, and they are filled only on the sign-in\'s own site. Never ask anyone for a password or a',
      'code in the chat, and never type one.',
      'For a site with no sign-in of yours, open its sign-in page and ask with',
      '`fleet-ghost ask --browser "Sign in to …"`, start a `watch` on that page, then end your turn. The',
      'owner signs in there and gives the browser back, and the watch wakes you: read the page with',
      '`tree` and go on in it. Do not open the sign-in page again.',
      'When a page needs a person (a captcha, a check you cannot pass, something only the owner can do),',
      'ask with `fleet-ghost ask --browser "what you need"` and start a `watch` the same way: the owner can',
      'show the browser, do it, and give it back. While they have it every tool but `watch` says so: end your',
      'turn, and the watch wakes you. Call `done` when you have finished with the browser.',
      'A captcha, "access denied", or a site that says you are blocked: stop there and ask the same way.',
      'Never answer a captcha, load the page over and over, look for another way in, or try to pass for',
      'another browser.',
      '',
    ] : []),
    // A STEP THE OWNER HAS TO DO THEMSELVES. A ghost stopped at a consent in a page, rightly, and asked its
    // owner to write when they had accepted. They accepted, the page went on, and the ghost sat there:
    // nothing told it, and the person had done what was asked of them.
    ...(ghost.screen || ghost.browser ? [
      '## A step that is the owner\'s',
      '',
      'When a page or a window needs the owner themselves (accept terms, sign in, a captcha, a code), leave',
      `that step to them and start a watch: \`watch\`${ghost.screen && ghost.browser ? ', of ghost-screen for a window and of ghost-browser for your own browser' : ''}.`,
      'Then say in one or two short lines what to do there, and that you will go on by yourself when it',
      'is done, and end your turn. Never ask them to write "done" or anything else for it. Ghostfleet',
      'looks at the page while you rest, and a message wakes you when it moves on. Tell `watch` the name',
      'of the button the step ends with (`gone`), or words the next page will have (`appears`), when you know',
      'them.',
      'That message is from Ghostfleet, never from the owner: it is no yes to that step, to a box that',
      'waits or to a question of yours. Read the page first, and go on only if it shows the step done.',
      'If the owner writes before that, or you work in that window yourself, the watch has ended: start it',
      'again if the step is still theirs. You have one watch at a time.',
      '',
    ] : []),
    '## Heartbeat',
    '',
    `When a message says "${HEARTBEAT_PROMPT}", read HEARTBEAT.md in this folder. If nothing in it`,
    `needs doing now, answer with exactly ${HEARTBEAT_OK} and nothing else. Otherwise do what it`,
    'asks and report what you did.',
    BLOCK_CLOSE,
  ].join('\n');
}
export const claudeMd = (ghost) => `${ghostBlock(ghost)}\n`;
// The block put back into a CLAUDE.md that may hold more than it: replaced where the markers are,
// and put on top when they are gone (somebody deleted them), never doubled.
export function withBlock(text, ghost) {
  const s = String(text ?? '');
  const i = s.indexOf(BLOCK_OPEN), j = s.indexOf(BLOCK_CLOSE);
  if (i >= 0 && j > i) return s.slice(0, i) + ghostBlock(ghost) + s.slice(j + BLOCK_CLOSE.length);
  return s.trim() ? `${ghostBlock(ghost)}\n\n${s}` : claudeMd(ghost);
}
export function heartbeatMd(ghost) {
  return ghost.heartbeatText ? `${ghost.heartbeatText}\n` : DEFAULT_HEARTBEAT;
}

// The one verdict on a turn's last words: was it a quiet heartbeat? Blanks, and the backticks or
// bold a model sometimes wraps a token in, do not count; anything else said is news.
export const isHeartbeatOk = (text) => String(text ?? '').replace(/[\s`*]/g, '').replace(/\.$/, '') === HEARTBEAT_OK;
