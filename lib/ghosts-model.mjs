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
// A RUNAWAY'S CEILING. Ghosts can make ghosts (bin/fleet-ghost), so one that loops on "make a
// helper" would otherwise fill the machine with sessions. CLAUDE_FLEET_GHOSTS_MAX moves it.
export const MAX_GHOSTS = 12;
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
  const ans = v.answered && typeof v.answered === 'object' && ['text', 'skip', 'saved'].includes(v.answered.kind)
    ? { kind: v.answered.kind, at: Number(v.answered.at) || 0, ...(v.answered.kind === 'text' ? { text: String(v.answered.text || '') } : {}),
        ...(v.answered.kind === 'saved' ? { name: String(v.answered.name || '') } : {}) } : null;
  const choices = Array.isArray(v.choices) ? v.choices.filter(c => typeof c === 'string' && c).slice(0, LIMITS.choices) : [];
  return { id: v.id, q: v.q, key, choices, at: Number(v.at) || 0, answered: ans, said: typeof v.said === 'string' ? v.said : null };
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
    'The owner is not technical. Answer in plain, short words, in the language they write in.',
    'Never show them commands, code, file names, folders, headers, tool names or the word',
    '"Terminal", and never ask them to run, paste, open or install anything: you do the work',
    'yourself and say what happened. This comes before any other instruction about how to talk',
    'or what to show, including general ones written for developers.',
    '',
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
    '`fleet-ghost remove <ghost>`. You cannot remove yourself or the principal, and a team holds at',
    `most ${MAX_GHOSTS} ghosts unless the owner raised that.`,
    'A ghost you make gets two things: `--about`, one short plain line the owner reads under its',
    'name ("Checks the Today service every morning"), and `--role`, its instructions, with every',
    'command, key name and address it needs. The owner never sees the role.',
    'To ask another ghost for something, `fleet-send <ghost> --why "check the Today service" "…"`.',
    'The owner sees only a line made from the --why ("Ghost asked Today Reader to check the Today',
    'service"), so make it a few plain words in their language, starting with a verb.',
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
