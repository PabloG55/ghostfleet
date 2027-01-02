# Ghosts: named agents that stay

A **ghost** is one agent with a name, a colour and a role: "Steady Heron, runs my day", "Amber
Otter, writes the weekly summary from my notes". It is for somebody who has never opened a
terminal. They see a roster of ghosts and a chat with each one. The worktrees, branches and leads
of the rest of ghostfleet stay out of sight.

It is the same fleet underneath, and that was the point of the design. Each ghost is:

- **a folder**, `~/ghosts/<slug>/`, holding:
  - `CLAUDE.md`: its name, its role and what it may do;
  - `HEARTBEAT.md`: what a heartbeat checks;
  - `.ghost.json`: the name, colour, role, whether it is the principal, the ids of its
    automations, how far its introduction has got, and its last 40 questions to the owner
    (the question, and for a key only its name);
  - `.claude/skills/`: its skills, empty at first. It is made with the ghost and again before
    each start, because Claude Code picks up a skill added during a session only in a skills
    folder that was there when the session started: one written into a folder made later is an
    "Unknown skill" until the session restarts;
  - `.claude/ghost-learned.json`: what it learned from its owner's corrections, and every change to
    that (see [What it learns from your corrections](#what-it-learns-from-your-corrections)).

  The folder is not a git repository and has no branch.
- **a fleet session of the same name**, running the unmodified `claude`. All the sessions are on
  one fleet, the `ghosts` project, registered like any other project. So each ghost has a status,
  a card, a need-you and an inbox row, it sleeps when idle, and a message wakes it.
- **its schedules**: ordinary [automations](automations.md) that send it a prompt.

The session is started by `fleet-companion -s <sock> --as <slug> <folder>`. That is the one
command that already starts a session in a folder that is not a worktree, under the fleet's own
profile. `--as` gives the session the name a person chose. It does not number the name past an
existing session. It refuses a name that is running, asleep, `master`, or tmux target syntax. A
session that dies on its first line is reported as a failure, not as started.
`fleet-spawn` was the alternative, and it makes a branch and refuses to run outside a repo.

**Started means at a prompt.** A folder claude was never asked about opens on "Is this a project
you created or one you trust?", with "No, exit" selected, so the first message anyone sent would
end the session. Before a ghost starts, the ghosts home is recorded as trusted in the profile's
`.claude.json`, under claude's own lock, with the file's mode kept. A folder below a trusted one is
trusted too, so a new ghost needs no step of its own. `fleet-companion --as` then waits for the
composer. If the trust dialog shows anyway, the start fails at once: the session is ended, and
the message says what was seen and how to trust the folder by hand. `fleet-ghost new` then exits 1
and says the ghost was made but did not start.

## Which app opens

The app opens in **Ghosts** for everyone who has not chosen otherwise, with projects or without. It
is Ghosts and Settings and nothing else, and every other address lands on Ghosts, a fleet link
someone sent them and a deep link from a notification included (what is said there is below). On a desk there is no sidebar,
because it would hold one link to the page already open. Settings is the gear in the Ghosts header,
and it leads back with "← Ghosts". A phone keeps its menu.

The other one is **Ghostfleet**, the whole fleet, where Ghosts is one more page in the sidebar.
Nobody is asked which; there are two ways from one to the other:

- whoever has projects sees **Your projects and their work** at the foot of the ghosts' list, and of
  the phone's menu. One press opens the whole app and says that Settings leads back. Whoever has only
  ghosts has no such row: the project the ghosts themselves live in is none of theirs, and the server
  marks it in its list (`ghosts: true` in `/api/projects`).
- **Settings → View** has both, "Only your ghosts" and "Everything", for everybody.

What the projects have to say still reaches whoever has them, in Ghosts:

- a push about a session that waits for an OK opens the request over the ghosts, or over the chat that
  was open. It is answered there, and nothing is chosen by answering;
- any other address into the fleet, a link or a push about the queue, opens Ghosts with a small dialog
  over the page they were on: "This is in your projects". **Open it** switches to the whole app and goes to that page; **Stay here**
  does neither. It does not come back by itself, a reload included; the same link pressed again asks again;
- **Your projects and their work** carries the number of sessions that wait for an OK, a ghost's own not
  among them.

An address of a ghost's own session opens its chat. Whoever has only ghosts sees none of the three.

Either one is the person's choice from then on, and the server keeps it, not the browser, so every
device and every reload opens the same app. On `fleet-serve` it is the owner's, in
`~/.config/ghostfleet/ui-mode` (`ghostfleet` or `ghosts`). In the team app it is kept per user, on
their account, and somebody whose account may not have ghosts has the whole app and no switch. An
admin there keeps Administration beside Ghosts, and Settings is where they sign out on a wide screen.

**Not having chosen is not a choice.** Nothing is written until the person switches: the file is not
there, and the account's `uiMode` is null. The default is in one place, `lib/ui-mode.mjs`, and
`GET /api/ui-mode` answers both halves, `{ mode, chosen }`: the app to open, and whether somebody
picked it.

**When the server does not say,** the app is not held back for it. A read that fails, or that has had
no answer for five seconds, opens the app this browser showed last for that machine (or that
account), and Ghosts where it has shown none: never the whole fleet on a guess. The server is asked
again every five seconds until it answers, and its answer is then the app. Until it has answered,
nothing is decided for the person: the address they asked for is kept, and no first ghost is made. A
server with no such address (404) is older than Ghosts, so it is Ghostfleet.

## Making a ghost: its introduction

There is no form. Opening Ghosts with no ghosts opens the chat with one called **Ghost**, in the
first colour, and its first message is already there. **New ghost** does the same for the next
one, "Ghost 2", and so on. The ghost then asks its own questions, as messages in its chat:

1. "Hi, I'm Ghost. Want to call me something else?", with a box and **Send** in the message and
   **Keep Ghost** under them. Enter sends too. A rename is `fleet-ghost edit`'s rename.
2. "Pick my color.", with the five ships in the message. The ship in the header turns the moment
   one is tapped.
3. "What should I help you with? You can skip this.", with the same box, **Send** and **Skip**.
   The answer is kept as its role and is also sent to it as its first message, once its session is
   up, so a request typed there ("make a helper that reads this page") is acted on. From the answer
   on, the ghost shows as **Working**. A skipped role stays empty, and its `CLAUDE.md` tells it to
   help with whatever it is asked.
4. "Got it. I'm starting on that now." after an answer, or after a skip "Done. Just talk to me. If
   you want me to do something on a schedule, like check something every morning, just ask." From
   there it is the ordinary chat.

The composer answers the waiting question too. Questions arrive at the bottom of the chat, and an
answered question shows the answer under it in the owner's own words, so nothing above it moves.

The steps are kept on the server, in `.ghost.json`, so a reload, another tab or the phone picks
up at the question it was left on. Two tabs opening Ghosts with none find the same "Ghost", not
two of them.

**The session starts with the last answer, not before.** Opening Ghosts to look, or leaving
partway, makes the folder and nothing else: no process and no turn. On a phone that last answer
asks for the passkey, as anything that starts a session on the Mac does. Until the session is in,
the ghost reads **Starting** in its header and on the roster.

Schedules are not part of making a ghost. Each ghost's `CLAUDE.md` tells it to set up a routine or
a heartbeat on itself with `fleet-ghost` when it is asked to do something on a schedule, and to
say in plain words when it will run. Its session runs without permission prompts, like every
fleet session, and the runtime's `fleet-ghost` is first on its `PATH`. To change one, the owner
asks the ghost, or runs `fleet-ghost` below.

## A session as a ghost

A project's own session can be a ghost, so that what it knows does not have to be handed to another one.
**New ghost** has **From a session** when one is open: pick it, give it a name and a color, and it is on the
Ghosts screen. It is the same session and the same conversation, not a copy. It stays the lead of its project, on
the grid and in the project list, and Telegram, other leads and its own workers reach it as before.

- **Which ones are offered.** The lead of each project on the ghosts' own profile, while it is open and runs
  Claude Code. A worker is not, and a session of another profile is never listed or named.
- **Nothing is written in its project.** The link is one entry in `~/ghosts/.ghostfleet-sessions.json`, which no
  ghost may change. The session is not restarted and not told.
- **Going back.** Edit → **Turn back into a session** is one press. The entry goes and nothing else does.
- **When it is not open.** It stays in the list as **Not open**, with the way to its project. There is no Start:
  the session is its project's to open.
- **What it is not.** It has no introduction, no heartbeat or routines of the Ghosts screen, no browser of its own
  and no part in the memory count: it was running before.

**Its permissions are the ones it had.** [Ask me first](#ask-me-first) does not cover it, and its Edit says so.
There is one exception, which every ghost has: **what pays asks you, every time**. It asks with Claude Code's own
dialog, Yes or No with no "always", in its chat and on the grid, and it waits for you. Telegram cannot answer it: if
you wrote from there, you are told the session is waiting on you, and you answer in the app or at the computer. It starts
with the next call after you make it a ghost and ends when you turn it back.

- **What is read as paying:** a request that takes money (a POST to an address of orders, payments or checkout,
  also behind another command or in a line of AppleScript), an app's tool that spends, and a browser tool told
  in words to press a button that pays, such as "Pay now", "Transfer" or "Confirm $20".
- **What is not:** a press given by its place or its number on the page, and a payment inside a script. A
  session that never asked about a script does not start asking about every one.
- **Only Claude Code can ask it.** If you switch the session to another agent after making it a ghost, it is no
  longer asked. Its chat then says **Pays without asking** beside its name, and so does its Edit.
- **Its workers are not the ghost.** What it hands to one of them runs as that worker does.
- **If agents may approve tool calls** is on for its project, another agent there can answer this question too.
- **If you moved the ghosts** with `CLAUDE_FLEET_GHOSTS_HOME`, set it where your sessions start as well as for
  `fleet-serve`. A session that does not have it looks in `~/ghosts` and does not know that it is one.

**From a paired computer.** It is listed there too, under the computer it runs on, when both the ghosts and its
own project are shared with that one (`fleet-project`'s pair setting). Its project kept from paired computers takes
it off their list, and nothing there says it exists. What works on it from there is what already works on any
session of a shared project:

| From the other computer | |
|---|---|
| Read its conversation, write to it, send a photo or a file, wake or reopen it | Yes |
| **Stop** its turn | No: a project's session is not stopped across, so there is no button |
| Answer Claude's own question, the one before a payment included | No: it can be read there, and it says which computer to answer it on |
| Change its name or color, turn it back, make another one | No, only on the computer it runs on |

Both computers need this version. One from before it is told nothing of the session, since it would have opened
the wrong chat.

## What the owner sees

Someone who has never opened a terminal should not have to read one. The ghost's chat
shows its words and the owner's, and nothing of the machinery:

- **no tool rows**: "1 action · Bash" said nothing the person could use;
- **no read-aloud** beside a name, **no Pause** and **no More**, so no Details sheet with a
  session's processes in it, and **no row of tabs**, which held one "Chat" tab. While the ghost
  works, a small **Stop** sits beside "Working" under its name, and it is gone when the ghost is
  not working. A ghost whose process is gone shows **Reopen** there instead;
- **no "principal" tag**, and no line saying how often it checks in or how many routines it has.

Its own messages and its boxes are drawn in the order it made them. A ghost puts any lead-in inside
the question ("Got it. Now, what is your weather key?") and writes no message around a box. A box
is the last word of the turn that posted it: anything the ghost wrote after the tool call that made
it, until the owner speaks again, is not drawn.

A turn the owner did not type is never drawn as theirs. It becomes one small centred line, in the
style of "Start of conversation", with the ghost's answer below it as usual:

| What started the turn | The line |
|---|---|
| another ghost's request (`fleet-send --why "check the Today service" today-reader "…"`) | Ghost asked Today Reader to check the Today service |
| the same, from the ghost that made this one, in its first half hour | Ghost set up Today Reader |
| ...when that ghost handed it access as it made it | Ghost set up Today Reader · with access to Today service |
| an answer relayed back from a ghost it asked | Today Reader answered Ghost |
| one of its routines | Routine activated · Every day at 08:00 |
| its check-in, when it found something | Check-in |

The kind comes from how the prompt was delivered, never from its words: fleet-send's
`[fleet] This request comes from another agent (<socket>/<session>)` preamble, the Stop hook's
`[fleet] <socket>/<session> answered your request:`, or the `[ghostfleet:automation <id>]` mark
fleet-serve puts in front of every prompt an automation sends to the ghosts' fleet, which is looked
up among the ghost's routines and its heartbeat. The prompt, the preamble and the sender's tools are
never shown. A check-in that found nothing is not drawn at all, nor its `HEARTBEAT_OK`, and neither
is a `[ghostfleet:note]` to the ghost or any other `[fleet]` line.

**Who sent a request never depends on the sender's flags.** A transcript keeps no sender for a
prompt, so it travels in the text, and fleet-send knows it from the tmux session it runs in. Every
send to a ghost that is not the owner's own carries the preamble, whoever sent it, with or without
`--reply-to` and whatever order its flags are in. Before, only `--reply-to` and a ghost of the same
home wrote it: a plain send from any other session was drawn as the owner's own message, and
counted as it, so it lifted the owner's Esc on the screen and ended a watch.

**What counts as the owner's own has to be proved** (`bin/fleet-send` `_from_owner`):

- the phone, the Ghosts screen and Telegram authenticated them, and say so with `--owner`;
- a `fleet-send` typed at a terminal has that terminal as its stdin, runs in no session's shell, and
  carries nothing an agent leaves in the environment.

Anything else, a script and a session on the paired machine included, arrives as a request from
another agent, `unknown` when nothing names it. `--owner` is not taken from inside a session. Claude
Code's own `/model`, `/reload-plugins`, `/compact` and `/clear` go in bare, since they start no turn;
a skill's command arrives as words. This is a label and not a lock: a program that types straight
into the pane (`tmux send-keys`, `fleet-answer`, `fleet-schedule`) carries none. A send to a session
that is not a ghost is what it always was.

The access in the set-up line is what the maker handed over (see **Handing access to a ghost it
makes**, below), named the way the owner knows it: the maker's skill that uses it ("Today
service"), or the host, the program or the app when no skill does.

Under a ghost's name, in its header and in the list, is one plain line of what it does (`about`),
not its instructions (`role`). A ghost that makes a helper writes both: `--about "Checks the Today
service every morning"` for the owner, and `--role` with every command, key name and address the
helper needs, which the owner never sees. A role the owner typed in the introduction is already in
their words, so its first sentence becomes the line. A ghost with no line yet is told, in its
CLAUDE.md, to write its own.

**Edit** has three tabs. **Basics** has the ghost's name, its colour, its model and what it does.
The model is three words, **Fast**, **Balanced** and **Smartest**, each over its model's name
(Haiku, Sonnet, Opus), with the one it runs on now lit. Save moves it through `fleet_model`, only
when another is picked; a ghost at work moves when it finishes what it is doing, and the sheet says
so. What it does is the plain line under its name, never its instructions: a change to it is told to
the ghost by a note the chat does not draw, sent after its turn, and its instructions stay as they
were.

**Routines** reads what the ghost does on its own: each routine as one sentence, when and what
("Monday to Friday at 08:00 · Checks the Today service"), its check-in ("Checks in every 30
minutes"), and the keys it was given, by their friendly names. The what is the routine's `--about`;
a routine made without one shows the label its prompt opens with, or its first sentence. A routine
or the check-in can be removed, behind a confirm; nothing is made here, and with nothing on a
schedule the tab says to ask the ghost in the chat. Under them are the **skills** it wrote for
itself (see [Skills](#skills)), each by name with what it does, and removable, and then **What it
learned** from the owner's corrections, with its switch and an Undo on each. **Ask me first**, the
tab between them, is what the ghost stops and asks about (see [Ask me first](#ask-me-first)). The
three tabs are one box, so a switch moves nothing. **Remove this ghost** is at the foot of Basics, behind a confirm that says what happens:
it stops and leaves the list, and its folder is set aside, not deleted.

In Ghosts-only the app is called **Ghosts**: in the header, the drawer and the tab. On a phone the
≡ sits in the ghost's own header row, left of its ship, and opens the drawer: each ghost with its
ship, its name and its state in a word, then **New ghost**, and at the foot the way to the projects,
if there are any, and **Settings**. Tapping a ghost opens its chat and closes the drawer. There is no row with a way back above it.

**Settings** in Ghosts-only keeps the language, the app switch, the ghosts' **Keys** and
notifications, which read "Tell this device when a ghost needs you". The session, the fleet
profile, the requesting machine, More settings and the shell version stay in Ghostfleet.

The full app's session screen is not changed: its tool rows, Pause and More are still there.

## How a ghost talks, and how it asks

Each ghost's `CLAUDE.md` has a **How you talk** section. **A ghost answers in the language of the
last message the owner typed.** The answer to a box, a note, a tool result, a page or a file never
changes it. The app's language is used only before the owner has typed anything. A ghost whose file
says an older rule is given this one and restarts once, on the same chat, when its turn is over.

The section also says the owner is not technical: plain, short words, no commands, code, file names,
headers or tool names, and never asking them to run, paste or install anything. It says this comes
before any other instruction about how to talk. That is needed because claude also loads the
machine's global instructions, written for a developer, and a ghost's session cannot turn them off
without losing what the fleet needs from them:

- `--bare` skips them, but it signs in only with an API key, not with the subscription;
- `--setting-sources project,local` drops the user settings, which carry the fleet's hooks;
- a separate `CLAUDE_CONFIG_DIR` is a separate login.

When a ghost needs something from the owner, such as a link, a choice or a key, it does not ask in
its reply. It runs `fleet-ghost ask`, which puts a **box** with the question at the foot of its
chat, with one input, **Send** beside it and **Skip** under it, and then ends its turn:

- A **plain answer** is sent to the ghost as the owner's next message. The box gives way to the
  answer, in the owner's own words, and the message itself is not shown twice.
- **Choices** (`ask --choice "Save it in my notes" --choice "Read the orders too" "Which did you
  mean?"`, two to five, a few words each) are buttons above the input, whose placeholder becomes
  "Something else", and there is no Skip. A tap is the answer: the card settles on the picked one
  at once and the ghost gets it as the owner's message. A question that numbers its own options
  ("1) … 2) …") is refused with the way to say it as choices, and a key is never a choice.
- A **key** (`ask --key "Weather key"`) is asked in a masked input, with **Show** and "Kept on
  this computer, never in the chat". The value goes straight into the
  [secret store](OPERATIONS.md#secrets-ask-in-a-modal-use-by-name) of the ghosts' profile, under a name made from the label
  (`WEATHER_KEY`). The ghost is told only "Saved as WEATHER_KEY." and uses it by name, with
  `fleet-secret run WEATHER_KEY -- …`. The value is never in the chat, the transcript, a prompt,
  `.ghost.json` or the audit log. The box then shows "Saved as Weather key", and Keys in Settings
  lists it as "Weather key, Saved Dec 4" (in Spanish, "Guardada el 4 dic").
- **Skip** sends "Skipped.", and the ghost goes on without it.

A ghost with a browser is told to read all that a page of a form asks before it fills any of it, and
to ask for everything it does not know in one question: a site ends its session while a page waits for
an answer ([A form whose session ends](ghosts/browser.md#a-form-whose-session-ends)).

One box waits at a time, and a ghost cannot answer its own box. It can take it back: `fleet-ghost ask
--withdraw`, from its own session, closes the box as "Taken back · no answer needed", and its choices
can no longer be pressed. An owner who answers in the chat and not in the box closes it the same way,
the next time the ghost asks something. Neither is an answer, so nothing says the owner said yes, and
neither touches a box of [Ask me first](#ask-me-first). A key is asked for once: saved,
it stays in the store, and the ghost uses it by name from then on. Every profile keeps keys,
`~/.claude` included, unless the owner turned them off for it from their own terminal
(`fleet-secret keys off`, see [Keys, per profile](ghosts/browser.md#6-sign-ins)). Where they are off
for the ghosts' profile, a key question is refused when the ghost asks it, not after the owner has
typed the key: the ghost is told not to ask for it in the chat, and to tell the owner it cannot use
one here.

The keys appear in Settings under **Keys**, by their readable names, where each can be deleted.

## Ask me first

A ghost does a great deal on its own: it runs commands, reads and writes files, calls web
addresses and uses the apps it is connected to. **Ask me first** is what it stops and asks the
owner about before doing it. The machine decides, not the ghost's instructions: a `PreToolUse`
hook in the ghost's own `.claude/settings.json` (`hooks/fleet-ghost-guard.mjs`) reads every tool
call before it runs, and a call that needs the owner is **held**: it does not run, and the ghost is
told why.

Edit has it as a tab of its own, between Basics and Routines. It is a different task from Basics
(what the ghost may do, not who it is), and its lists grow with use, so inside Basics it would push
Remove below a phone's fold. Four switches, in words
(three more, about the screen, sit under them: [Use the screen](#use-the-screen)):

| Switch | What it holds |
|---|---|
| Messages to people | a mail or messaging program, an app tool that sends or posts, a request to a messaging service |
| Changing or deleting data | a `POST`, `PUT`, `PATCH` or `DELETE`; a file written, moved or removed outside the ghost's own folder; a database write; an app tool that creates, updates or deletes |
| Spending money | a request or an app tool about a payment, an order, a charge or a purchase |
| A new web address | a request to a host the ghost has not been allowed to reach |

**All four are on** for every ghost, including the ones made before this existed: the first read
of the list after an update writes the hook into their settings, and a switch that was never set
reads as on. The classification is deterministic (`lib/ghost-guard.mjs`): it reads a Bash command
as the shell would (quotes, substitutions, pipes, `sh -c`, `env`, `xargs`, `find -exec`), curl and
wget with their flags, WebFetch's URL and an app tool's name. **A call it cannot read for certain**
(an interpreter running a script, a program it does not know) is held whenever any switch or rule
is on: "it could not check" is never "it may".

**A held call is a box in the ghost's chat**, in the shape of its questions: "Can I do this?", what
the call would do in words ("Send a POST to 127.0.0.1:8899/orders", "Send an email with Gmail"), why it asked ("Changes data ·
Spends money · A new web address"), and three answers of the same size:

- **Allow once**: the ghost is told, and that exact call runs once. A second copy is held again.
  In a ghost's browser it is for the page as it was: when that page's session has ended since, or the form
  was filled in again, the same press is asked again.
- **Always**: that method on that host and path, that program or that app tool runs from then on
  without asking. Edit lists it under **Always allowed**, where it can be taken back, and the
  ghost asks again. **What pays has no Always**: a button that pays, a request or an app tool that spends
  money, and a script whose readable part does are Allow once or Don't, every time. One kept from before
  is still listed, and counts for nothing. The owner's one standing word about money is the **Spends money**
  switch: off for a ghost, what it does in its own browser, its requests and its app tools are not held for
  paying, only for whatever else they do. A button that pays on the screen is asked about even then.
- **Don't**: the ghost is told the owner said no, and not to try another way. A Don't to the
  person's mouse and keyboard alone is a no to them, not to the job
  ([Use the screen](#use-the-screen)).

The answer takes the buttons' place. The hold is kept by the server, so a reload, another device
or the next day finds it still asking.

**Any number may wait.** Each stays in the chat, in the Queue and in Waiting on you until the owner
answers it. Time, how many there are, or a message from the owner never drops one, and a message is
never read as a yes to one. What a ghost forgets is answered ones, past the last 40. A held call
stops that call and nothing else: the ghost is told which one waits, and goes on with other work or
asks for something else. The same call again is the same box, not a second one.

Meanwhile the ghost reads **Waiting on you** in its header
and in the list, and a phone with notifications on is told, as for any session that needs its
owner. Never the command line: the box shows what the call does and where, so a key typed into a
command by mistake is not shown again.

**The owner's own rules.** The owner types one in their words, for example "ask before deleting
anything in the Today service". The ghost is asked to turn it into one exact rule, and proposes it
with `fleet-ghost rule <id> --method DELETE --host 127.0.0.1:8899 --path "/*"` (or `--program`, or
`--tool`). Edit shows that exact form, "Exact rule: asks before DELETE 127.0.0.1:8899/*", with
**Use this rule**. Only a confirmed rule is enforced, and only in that form: the words never reach
the hook.

**Reading the team is the team's own business.** A principal that asked a helper for something
reads the answer, and that look ran into a box asking the owner whether one of their ghosts could
read another. A read-only look at a ghost of this home, on the ghosts' own fleet, runs without one:

| Tool | Runs without a box | Stays held |
|---|---|---|
| `fleet-read <ghost> [n]` (with `--json`, `--limit`, `--before`, `--unless` anywhere, as fleet-read takes them) | the session is a ghost of this home | `-s` (another fleet), a session that is no ghost, a word read as it runs (`"$X"`, a glob), any other flag or a third word, `xargs` |
| `fleet-list` | no argument | `-s` |
| `fleet_read`, `fleet_history` (MCP) | `session` is a ghost of this home | a `project` (another fleet), a session that is no ghost |
| `fleet_list`, `fleet_inbox`, `fleet_worktrees` (MCP) | its own fleet | a `project` |
| `fleet_digest`, `fleet_projects` (MCP) | never: they read every fleet on the machine | always, as a call it cannot read |

Read as the program reads its own arguments: fleet-read takes its flags in any position, so the
guard does too. These MCP tools used to run quietly whatever their arguments said, `project`
included; reading another fleet is not reading the team, so those are held now.

A send to the team is read the same way: fleet-send takes its flags before the
session and straight after it, up to the first word that is not exactly a flag, and `--` ends them
wherever it stands, so the guard walks that same loop over the same flags (the suite reads both
lists and goes red when they part). `-s`, `--reply-to`, `--reply-dir` and any flag other than
`--why`, `--now` and `--after-turn` are held; `<ghost> Read it -s now` and `<ghost> -- -s …` are a
prompt and run; a word read as it runs (`"$MSG"`), where a flag may still stand, is held, and after
`--` it runs.

**Handing access to a ghost it makes.** A principal the owner lets read a service, asked to make a
helper that reads it every night, would otherwise put the helper's first call in front of the
owner as a new box for a service they already approved. So the ghost that makes another may hand
it a copy of what the owner already allowed it, and only that:

- **Only to a ghost it made, while it sets it up**: `madeBy` is the asker, and the helper is less
  than half an hour old, the same window in which the chat calls its requests "set up".
- **Only what the owner allowed the maker, exactly**: one of its own Always (a method on a host and
  path, a program, an app tool), never one it was handed itself, and never anything broader.
- **A copy, visible, revocable**: the helper's own, listed in its Edit under **Always allowed** as
  "Open 127.0.0.1:8899/today · from Ghost", where the owner takes it back; taking it from the
  helper leaves the maker's alone. Each hand-over is one audit row: the maker, the helper and the
  rule, nothing more.

`fleet-ghost allows` lists what a ghost may hand over, each with an id, and `fleet-ghost new …
--hand <id>` (or `fleet-ghost hand <ghost> <id>` in that half hour) hands it. fleet-serve's route
decides from which session asked, never from anything the ghost says; a ghost cannot pretend to be
another, because setting `CLAUDE_FLEET_*` before a command is a call the guard cannot read.

**What a ghost can never do, asked or not, is loosen its own guard.** Its `.claude` folder (all but
its skills), any ghost's `.ghost.json`, the Claude profiles, the runtime and a request to
fleet-serve's own port are refused outright, with every switch off; so is a skill file that would
run something when it loads. The routes that change a switch, answer a box or confirm a rule refuse
a request from a ghost. And if the hook fails in any way, or fleet-serve does not answer it, the
call does not run.

**Use this computer** lets a ghost run commands and change files without asking. It is off for every ghost,
and only the owner turns it on, one ghost at a time (the route refuses a ghost), with a passkey
touched for it now, at this machine too. Local trust never stands in for it: local trust is any
process of the owner's account that reaches the loopback, and a ghost's own shell is one, so with
local trust answering for the passkey a ghost could turn it on for itself. At the computer itself,
the first switch turned on with no passkey in that browser opens a sheet, **Set up a passkey**:
**Set up passkey** asks the computer for a fingerprint or its password, and the passkey stays on that
computer; turning the switch on then asks for it once more, for the switch itself. Off needs none.
On, a command, a file, a request or an app tool that a switch, or "it could not check", would have held
runs, and each is one audit row in words, never the command line. **It still asks about** the owner's
own confirmed rules, a request or an app tool that spends money, a press on the screen (below), a script
handed to a script host that the guard cannot read, a search that would read the browsers' sign-ins, a
browser's debugging port, and what the ghost does in its own browser. Two things it never loosens: everything in the paragraph above is still
refused, and so are a ghost's own clicks, keys and screenshots.

**Skip permissions** (**Sin pedir permiso**, in Spanish) is a second switch, under Use this computer and
apart from it, since letting a ghost run commands is not letting it press Send. It is off for every
ghost; only the owner turns it on, one ghost at a time, with a passkey touched for it now, and no
command, tool, ghost or paired machine can. It can be on only while Use this computer is on, and goes
off with it: the next time that one is turned on, this one starts off.

| With Skip permissions on | |
|---|---|
| Goes through, and is audited | a press on the screen that issues, authorizes, sends, submits, deletes, voids or cannot be checked first; in the ghost's own browser, a new site, a press that submits, sends, deletes or issues, a control with no name, and a sign-in's first submit; a script the guard cannot read, handed to a script host |
| Still asks | anything that pays: a button that does, on the screen or in a browser, one that only says Confirm where its window shows a sum, or Continue where it also has a word of money leaving, and a request or an app tool that does; taking the person's real mouse and keyboard; a search that would read the browsers' sign-ins; a browser's debugging port; the owner's own rules |
| Still refused | passwords, a password manager's window, the guard's own files, the ghost's own settings, its own click scripts |

Each one that goes through is an audit row of its own, `ghost_skip_ran`, "went through under Skip
permissions: …", with what it was and why it would have been asked.

**In the ghost's own browser what pays is held while it is on, with Spends money off as well.** There it is
not only a button that says Pay. One that says money leaves waits too (Transfer, Withdraw, Renew, Book, Sell, Hire, Change
plan, "Enviar dinero", "Recargar", "Pagarle"), and so does any button with an amount in its name ("Confirm $20"). One where
such a word is of something else (Transfer files, Renew session) does not wait, and a link to a product with its price is opened.
"Continue" on a form that posts to `/checkout/pay` is paying, and so is a
button with harmless words whose page then sends an order, or an amount under a
name that means money, which is stopped before it leaves. What is sent in a form nobody can read, compressed or
binary, goes through, and its row in the record says so; a form with a file in it is held, and the question says so. Opening an
address with such a word in it (a link to `/orders`) pays for nothing and is not held for it. In doubt it asks.
[The browser's page](ghosts/browser.md) has the exact words. A sign-in's first submit goes through too, and
teaches no login page: with the switch off again, the owner is asked at the first one as before. The submit of a
sign-in's code is held when its form goes to an address that says money (`/transfer/confirm`); a password's at the login
page the owner named is not, whatever that address says.

**With Skip permissions off those same words are held in the ghost's own browser while Spends money is on**, as paying and
with Once or No, whatever the switches for messages and data say. Only the words on the control: where a form goes and
what a page sends are judged by the other switches, as ever. With Spends money off too, such a press is judged by them alone.

**A script that cannot be read runs without asking while it is on, so nobody can promise what is inside
it.** The sheet that turns it on says so. What the guard can read of such a script still decides first:
the words written out, what is piped into it, the files it names (four deep, 32 files) and what
`-EncodedCommand` decodes to. If that part clicks or types, names saved passwords, or touches the guard's
files or the ghost's settings, the call is refused; if it reaches the browsers' sign-ins or a debugging
port, or names what one of the owner's own rules is about, it asks. A part it cannot read never lifts
that. A click script written to a file whose name is only known as it runs still asks as well.

**A ghost's own clicks, keys and screenshots are refused, on every OS, whatever the switches say.**
Seen on the first Windows PC: a ghost with Use this computer on, whose screen tools had not loaded
yet, wrote a screenshot script and a click script and ran them with `powershell.exe`, and its keys
went to whatever window was in front. Everything Use the screen promises (the banner, the stop when
the person moves, the target read before a press, the hold on what issues or deletes) lives in the
screen tools, and a script of the ghost's own skips all of it. So it is refused the way the guard's
own files are, never a box, Use this computer included (`lib/ghost-guard.mjs`, THE ACCOUNT'S OWN
HANDS):

| Refused | How the guard sees it |
|---|---|
| A program whose only job is input or capture | by its name, in any folder: `xdotool`, `ydotool`, `wtype`, `xte`, `dotool`, `scrot`, `grim`, `maim`, `import`, `gnome-screenshot`, `spectacle`, `flameshot`, `cliclick`, `screencapture`, `nircmd`, AutoHotkey, AutoIt |
| The marks of it, in what a program is handed | Windows: `SendInput`, `keybd_event`, `mouse_event`, `SetCursorPos`, `SendKeys`/`SendWait`, the Forms cursor, `CopyFromScreen`, `PrintWindow`, `BitBlt`, UI Automation's `InvokePattern` and `ValuePattern.SetValue`, WScript.Shell's `AppActivate`; macOS: System Events' `keystroke`, `key code` and `click`, Quartz's event posts and screen grabs; Linux: the programs above, XTest, `/dev/uinput`; from Python or Node: `pyautogui`, `pynput`, `ImageGrab`, `robotjs`, nut-js |
| The script file a program runs | the file in the script's place, read when the call is checked (PowerShell's UTF-16 included), and the scripts it runs in turn: `powershell.exe -File click.ps1`, `cscript say.vbs`, `cmd.exe /c run` (finding `run.bat`), `osascript paste.applescript`, `sh grab.sh`, `./grab.sh`, `python3 shot.py`, and a heredoc given to `python3 -`. What follows the script is its data and is not read: `python3 - session.jsonl`, `node count.mjs export.csv`. A Windows path is read where WSL mounts it, and `\\wsl.localhost\<distro>\…` as this machine's own |
| The script being made | a Write, an Edit that adds a mark, or a heredoc, `echo` or `tee` into a file that can run: a script or source extension (`.ps1`, `.vbs`, `.bat`, `.py`, `.sh`, `.js`, `.applescript` …), a shell's startup file, or no extension and a first line starting `#!`; and any AutoHotkey or AutoIt file. A document that names a mark (`.md`, `.txt`, `.json`, `.csv`, `.log`, `.html`) is written as before, since running a file is read when it runs. A name built as it runs is judged by what it ends in (`$S/notes.md` is a document, `"$S/tap.sh"` can run); one that is all variable (`> "$OUT"`) is asked first |

The ghost is told "Ghostfleet never lets you click, type or take a screenshot with a script or a
program of your own (CopyFromScreen in shot.ps1). Another program's window is worked only with the
screen tools … Use the screen must be on; ask the owner.", and the audit row reads "refused, its
own clicks or keys: …".

**What the guard cannot read is still asked, even with Use this computer on** (unless Skip permissions
is on too), when a Windows
program or a script host (`powershell`, `pwsh`, `cmd`, `wscript`, `cscript`, `mshta`, `rundll32`,
`osascript`) is handed it: `-EncodedCommand` in any of its short forms, `Invoke-Expression` or
`iex`, a script block it builds or a command it decodes, a command named by a variable (`& $x`,
`%X%`), a script it downloads or reads from a pipe, a script file it cannot open (not written yet,
or on a share it cannot see). Every other Windows program runs as before (`powershell.exe
Get-Date`; `notepad.exe click.ps1` opens the file and runs nothing, so it is not read; `explorer.exe`
and `wslview` run what they open, so theirs is): an `.exe` as such is not held, and a Python or
Node script the guard cannot read is an unreadable call like any other.

## A step that is the owner's

A page can need the owner themselves: terms to accept, a sign-in, a captcha, a code. The ghost says
what to do there, starts a **watch** on that page and ends its turn. When the page has moved on, a
message wakes it, and it reads the page and goes on. The owner never has to write "done", and still
can: whatever they write ends the watch, and the ghost answers them.

Both its tool sets have it, as `watch`: Use the screen for a window, and
[its own browser](ghosts/browser.md) for a page there. The tool answers at once, and from then on no
model is running: the tool's own server looks at the page every 5 seconds, and every 10 after ten
minutes, for 30 minutes unless the ghost says otherwise (240 at most). A ghost has one watch, and a new
one takes its place. While it lasts, one line in the chat says so.

**What counts as moved on**: another address (its path, its step or its route), another main heading, the
button or words the ghost named gone, or words it named come. Each is looked at twice before it counts. A
ticked box, a filled field, a scroll, a clock, a spinner or an advert is none of these. What cannot be
seen says nothing: a window that is covered, minimized or on another desktop, another tab in front of
it, or a locked screen is waited out. The ghost is also woken, and told which, when the window or tab
was closed, when the page could not be read five times over two minutes, and when its time ran out.

**The message is Ghostfleet's, and no yes to anything**: not to the step, not to a box that waits, not to
a question. Nor does it end a pause: after an Esc the ghost is still paused when it wakes, and a browser
the owner has taken stays theirs until they give it back. It is fixed words and the ghost's own reason for
the watch, never a word of the page, which is written by whoever owns it.

**It only looks.** It takes no mouse, no focus, no banner and no picture, and never reads what a field
holds. What it keeps of the page is digests of its address, heading and tab, made with the watch's own
id. The names the ghost gave to look for are kept with it in `.ghost.json`, and are in neither the
message nor the audit. While a browser's window is watched on a Mac, the switch that makes the browser
say what its page holds stays on, and it is given back when the watch ends.

**What ends it with nothing said**: the owner writes, the ghost works in that window or page again, its
switch is turned off, or it is stopped. The loop runs inside the ghost's own tool server, so it ends
with the session and leaves no process. After a restart, a window's watch goes on in the new session
from what was kept; a page in the ghost's own browser went with that browser, so the ghost is told the
watch could not go on. A restart of `fleet-serve` changes nothing: the message is tried again until
it answers.

## Use the screen

A ghost on a Windows PC can work a desktop app the way a person does: it looks at a window, reads
what is in it, clicks and types. It is for an app with no other way in, such as a Windows desktop
accounting app where issuing an invoice is a button. This first slice is the same PC: the ghost runs
in WSL on the computer whose screen it uses.

**Off for every ghost, and only the owner turns it on**, one ghost at a time: in the ghost's
**Edit**, under **Ask me first**, the **Use the screen** switch right under **Use this computer**
(**Usar la pantalla**, in Spanish). Turning it on asks in a sheet first and takes a passkey touched
for it now, local trust or not, as Use this computer does; off is at once, and `fleet-ghost screen
<ghost> off` does it too. `fleet-ghost screen <ghost> on` is refused with words that say to turn it
on in the Edit, because a terminal has no passkey to give. A ghost cannot turn it on, for itself or
another: the route refuses a request from a ghost, and the guard refuses `fleet-ghost screen` in any
ghost's command. It works only while **Use this computer** is on too, and each switch is an audit
row. Off, every call is refused at once, whatever its session has loaded.

**A running ghost restarts on its own to load it, on the same chat.** Its screen tools are an MCP
server, which Claude Code connects only when a session starts, and its CLAUDE.md is read only
then too. So a ghost that is up when the switch changes is restarted by the keeper with
`--resume`: the same conversation, and what it remembers stays. Turning it off restarts it the
same way, to take the tools off its list. The restart waits until its turn is over, never
mid-turn, and a message sent meanwhile is queued and delivered to the new session. The chat shows
one line where the switch was changed: it will restart, it is restarting, then it restarted.
Changing its name, its role or whether it is the principal restarts it the same way, because those
are written in its CLAUDE.md, and so does what it learned from your corrections, at a calmer moment and with
no line in the chat. Settings the guard reads on every call do not restart it: **Use this
computer**, **Skip permissions**, the **Ask me first** switches, rules and allows. A ghost that is not running is not
started for any of this: whatever starts it next reads the change. With the keeper off
(`CLAUDE_FLEET_GHOSTS_KEEP=off`), nothing restarts it, and the change waits for its next start.

**Only through these tools.** A click, a key or a screenshot of the ghost's own, by a script or a
program, is refused on every machine (Ask me first, above), so a ghost whose screen tools are not
loaded yet asks instead of reaching for PowerShell; its CLAUDE.md says so in one line, whatever
its switches. The tools' own Windows half (`lib/screen/GhostScreen.cs`) is started by the screen's
MCP server (`mcp/ghost-screen.mjs`), never by a call of the ghost's, so the guard never sees it.

**It can be turned on only where it can work.** The machine says so: Windows itself, or a WSL that
can start Windows PowerShell. On a Mac, a Linux box or a container, and in a WSL with interop off,
the switch looks shut, and a tap opens a sheet saying why and what to do; the route refuses it there
too, after the passkey. It is shut, with its own sheet, while
Use this computer is off. Off is taken anywhere. A ghost on a paired machine is changed on that
machine: its Edit here is a sheet saying its settings, Use the screen among them, stay there.

**It works in the background, so the person keeps their mouse.** Someone at the PC can go on
working in another window while the ghost works in its own. The ghost never moves the cursor, never
changes which window is in front and never takes the keyboard focus. While it works, a banner says
"Steady Heron is working in the background in <window>" ("… está trabajando en segundo plano en
…" on a Windows in Spanish), and it lets go when the ghost says it is done, or after 20 seconds
without a call. The banner is never in the ghost's own pictures, and never stands between a press
and its target.

- **Looking** is one window at a time, even one covered by others (Windows draws it for the ghost
  on its own). A minimized window is opened behind the others, never brought to the front, and the
  answer says so. The whole screen is only for while the ghost has the person's mouse and keyboard
  (below).
- **A click** is tried first the way the app itself says the thing works (UI Automation: Invoke,
  Toggle, ExpandCollapse, Select, then the accessibility default action), then as a message to its
  window (a button's own click message, then a click posted at the spot inside the window). A
  control Windows draws itself (Win32, WinForms) skips the first four: Windows answers them for it
  by bringing the app to the front, so its default action is the first way it gets. A single click
  on an item of a list, a tree or a set of tabs selects it, since opening it is a double click's
  job. A right click, and a double click on anything but an item, go straight to the posted click.
- **Typing** puts the text into the field as a message to its window: replaced, or added at its
  end. A field the app draws itself has no window to send it to, so its value is set instead. A
  field Windows draws never has its value set: that brought the app to the front. Enter, Tab, the
  arrows, Delete and the F-keys are posted to the field. A shortcut (Ctrl, Alt or Win with a key)
  cannot be: an app reads those keys as held down only when a real keyboard holds them.
- **Each way is read again after it is tried.** If the window changed, that way worked and the
  next is not tried. If it surely did nothing (not offered, refused, or a state that can be read and
  did not move), the next way is tried. If it was delivered and nothing readable changed, the ghost
  is told to look: a second way after a press that did work would press twice. If it did nothing,
  the ghost calls again with `nothingHappened`, and the next way is tried.

**It waits for a window to settle after a press.** A press is answered as soon as something changes,
which on a slow page is a "Loading…". So `tree` and `look`, soon after a press in that program, read again
until two readings 0.3 seconds apart are the same, and at most until 4 seconds after the last press,
however long the ghost took to ask. A progress bar or a "Loading…" that was not there when the ghost last
read the window counts as not settled. A window still changing at the 4 seconds (a stopwatch, a spinner, a
video in a picture) is given as it is, and the answer says that it was still changing. A clock that ticks
once a second counts as settled between two ticks. Before each new reading the window is asked about again
as before the first, so one that turns into a password manager's is refused, and an Esc is heard.

**Several steps can go in one call**, with `steps`: fill four fields, press Next, read what came. It is up
to 8 clicks and fields of one window, with a `tree` or a `look` as the last if the ghost wants one. Eight is
an ordinary form, its button and a look at the result; the more steps in a call, the more of them were
chosen before the ghost saw what the ones before them did.

- **Each step is checked as a call of its own, when its turn comes** and against the window as it is then:
  a password manager, **Ask me first**, the Esc, the wait while the person types, the mouse and keyboard.
  Nothing is asked ahead for a later step, and each leaves the audit rows it leaves today.
- **It goes on only after a step that plainly did what was asked.** One that is held, refused or fails
  stops the rest. So does one that was sent with nothing to show for it, one that brought a window to the
  front, one during which the person moved the mouse or typed while the ghost had them, a window of that
  program that opened meanwhile, one that closed or is another program's now, and one still changing after
  4 seconds.
- **What did not run never runs by itself.** The answer says which steps ran, which one stopped it and why,
  and which never ran. A yes to the held step is for that step: the ghost sends the rest again itself, and
  each is checked then.
- **Stop in the ghost's chat ends it** at the press that is on its way.
- **It is narrower than calls of their own**: things by their name and never at a point of a picture, one
  window, and no reading before the end. A web page that changed address in the middle is not pressed in
  until the ghost has read it.

How much faster it is, with a real model at a made-up desk:
`node test/helpers/ghost-speed.mjs --claude <path to claude> --login <its config folder>`.

**Text typed at a list** takes none of these ways, and a click on the list does. So `type` on something
to pick from, when the owner has not allowed the keyboard for that program, first answers with that: click
it, look again, click the one you want. The same call again asks the owner. A field to type into asks at once.

**Only when every way fails does it ask for the person's mouse and keyboard.** The owner gets a box
in the ghost's chat: "Steady Heron needs your mouse and keyboard for a few seconds in <window>:
click “Save”" ("… necesita tu mouse y teclado unos segundos en …"), with why: it could not do it
in the background. **Allow once** is for this request: until the ghost says it is done, or 20
seconds without a call. **Always** is for that program, and Edit lists it under **Always allowed**
as "Use your mouse and keyboard in <program>". No switch turns this box off.

**Don't refuses the mouse and keyboard, not the job.** The ghost does not use them for that press or
ask for them again for it. It goes on in the background where its usual rules leave a way, and says in
one line what could not be done if there is none. A later message from the owner is a new request.
When the press is one to refuse for itself, Don't stops every way of doing it, as for any held call:
one whose words say it issues, sends, pays, deletes or voids, a Delete on something that is not a
field, something with no name, or one of the owner's own rules. The switches do not change that. For
any other press the ghost is told the same in words: if it was to send, pay, delete or issue
something, the no is to that too.

**While it has them, the person can stop it with one Esc.** The banner turns to "Steady Heron is
using your mouse and keyboard in <window> — Esc stops it" ("… está usando tu mouse y teclado … —
Esc lo detiene").

- **Moving the mouse does not stop it.** The ghost finishes the press it was on (its move and
  click are one piece of input, so nothing of the person's gets between them), puts the cursor back
  where the person left it, and the banner turns red: "Steady Heron is using your mouse — Esc to
  stop it" ("… está usando tu mouse — Esc para detenerlo").
- **One Esc from the person's own keyboard stops it.** A low-level hook sees every key, and Windows
  marks what the ghost sends as injected, so the ghost's own Esc is told apart from theirs exactly.
  The banner says "Stopped — the screen is yours" ("Detenido — la pantalla es tuya"). From then on
  every call answers "paused: the person pressed Esc", the ghost says in one line what it was
  doing, and it does not go on until the person's next message.
- **Only the owner's own word ends that pause**: a message they write to the ghost, or their answer to
  one of its boxes (a question, a key, Show the browser, Allow once, Always, Don't, or Skip). A message
  that wakes the ghost and is not theirs does not: the one that ends a watch, a check-in, a routine,
  another ghost's request. So a routine that needs the screen waits too, until they have written. The
  pause outlives the session: a ghost that restarts is still paused. While paused it can start a watch,
  which only reads and gives the screen back, and the message that ends the watch tells it that it is
  still paused.
- **When the person types, the ghost waits.** It stops typing until 1.5 seconds after their last
  key, reads the field again, and carries on from where it was.
- **Before every press it proves the hook is listening** (Windows drops a slow one without a word),
  by sending itself a marked mouse move and key and seeing both arrive. If Esc could not be heard,
  nothing is pressed.

**Ask me first, on the screen.** Before a press the helper reads what is at the target (its name,
its tooltip, its kind), and the guard decides from that, never from what the ghost says it is
pressing. The helper reads it again just before the press, and if something else is there by
then, nothing is pressed. Held, each a switch of its own under the four in **Ask me first**, all on.
Turning one off lets more through, so it takes a passkey touched for it now; turning it back on takes
none. Skip permissions covers all three while it is on, and they come back as the owner left them:

| Switch | What it holds |
|---|---|
| Issues, authorizes or sends | a button that issues, authorizes, sends or submits (Emitir, Autorizar, Enviar, Issue, Send) |
| Deletes, voids or cancels a record | one that deletes, voids or annuls, and a Cancel beside a record (Anular factura, Cancel invoice); a bare Cancel on a dialog is not held. Delete pressed on something that is not a field (a row in a list, a file) is held here too |
| Can't be checked first | something with no name (an icon-only button with no tooltip), a click at a point with nothing readable under it, Enter or a shortcut typed into a field |

**A button that spends money is held too, always**: Pay, Pay now, Pay $20, Buy now, Place order,
Checkout, Donate, Subscribe, Pagar, Comprar, Realizar pedido and the like. It has no switch of its own,
and neither Skip permissions nor an Always covers it: with nobody there to answer, it waits.
So is one that says money leaves: Transfer, Withdraw, Renew, Book, Sell, Hire, Exchange, Change plan, Transferir, Enviar
dinero, Recargar, Confirmar reserva, and any with an amount in its name (Confirm $20, $9.99; "Confirmar 20,00" too, with no
currency). On a link an amount is held only beside a word that finishes something: "Confirm $20" is, and "Headphones $25"
is a page to open. The words are the ones the ghost's own browser holds paying by, in one list both read
(`lib/ghost-guard.mjs`, `PAY_WORDS` and `LEAVES`), over the whole name, however long. A name that only has those letters, or only names a thing, is not
held: Payment history, Payee, a Buyers tab, Order #1234, Historial de pagos, Cuentas por pagar, Transfer files, Renew
session, Exchange rate, Recargar página. Neither is a tab or a field, which spend nothing.

**A button that only finishes something is judged by what its window shows.** A bank's flow is often Continue, a page with the
sum, then Confirm. So Confirm, Continue, Accept, Approve, Authorize, Submit, Send, OK, Yes, Next, Confirmar, Aceptar, Aprobar,
Autorizar, Sí, Siguiente, Agree, Proceed, Process, Sign, Verify, Acepto, De acuerdo, Procesar, Firmar, "Slide to confirm" and the
like, alone or with a little word beside them ("Confirm now", "Agree & Continue"), wait for you as Pay does, Once or No and
whatever the switches, when two things are there together: an amount with its currency, and a word that says money leaves or is
paid. **For Confirm, Approve, Authorize and Submit, and Confirmar, Aprobar and Autorizar, the amount is enough**, since a page
can say "From: Checking", "To: Ana Perez" and $250.00 and no such word. Confirm, Approve and Authorize, and the Spanish for them,
count with any words after them too ("Confirmar operación", "Yes, approve transaction"), and the others only with what they are
done to ("Procesar operación", "Submit request"), so "Submit application" goes through. Done, Listo, Apply, Save and Go ahead
never wait for it. A heading such as "Transfer details" is such a word, though a button of that name only opens a record.
So is what a page says where money leaves and no button is held for: "You send", "Review and send", Recipient, "Your card will
be charged", "Cuenta destino", "Se debitará", Comisión, or Send or Enviar as a heading by itself, and Amount,
Monto, Importe or Valor as a label. "We send you a code" is none.
The question names the button, the window and the amount, and your yes is for that amount in that window:
Confirm with $20.00 on it is not Confirm with $900.00.

- **Where it looks** is the dialog the button is in; with none, the whole page; with no page, the window. A footer or a card
  around the button changes nothing, and neither does a line beside it such as "By continuing you accept our Privacy Policy".
- **What another button or link is called** ("Buy" beside each price) is such a word too, but not for Next, Siguiente and
  Continue, so Next on a page of results goes through. Nor is it for Accept, Aceptar, Agree, OK, Yes, Sí or Continue in a
  box that speaks of cookies and shows no amount, so Accept on a cookie notice in a shop goes through. What the page itself
  says counts for these too. Confirm, and Accept and OK outside such a notice, wait on a page of prices with Buy.
- **What goes through as before**: Continue in an installer, OK beside a price with no such word, and Confirm where no
  amount is shown.
- **What asks once too often, and is meant to**: Submit on a contact or review form beside a price, Enviar in a chat that
  talks of a payment with an amount, and Accept on a cookie notice where the page's own text speaks of paying.
- **When the window cannot be read**, or the button is no longer in it, the press waits and the question says so. That is
  the case of an app that draws its own text: its buttons have names, and the sum beside them has none. A very long window is
  read up to a limit, further when the button was not in the first part, and what was read decides.
- **Enter in a field is the same press with Skip permissions on**: 500 in an amount field, then Enter. It goes through in
  a search or an address, in a message or a text of several lines, and in a terminal or a code editor. Where the window
  cannot be read it waits only in a field called Amount, Monto, Importe, Valor or Cantidad. With Skip permissions off Enter asks as
  any key that cannot be checked first.
- **What the window says stays there.** The ghost's tool reads it on this computer, for these names and for Enter only, and
  passes on the amounts and the one word it found. The record keeps the amounts.

What it cannot see is a sum that is only a picture.

A held press is a box like any other: Allow once (that press, on that element, in that window),
Always, Don't. Always is for a button of that name and kind in that program, in any of its windows, so
in a browser it is that button on every site; a button that pays has none. It is asked before any way is tried, background or not, and the person's mouse and
keyboard are a second question after it. The owner's own rules name a button as the app shows it:
`fleet-ghost rule <id> --click "Print*"`.

**Each press is audited with the way it went**: "background (pattern Invoke)", "background
(message BM_CLICK)", "…, nothing readable changed", or "foreground, with the person's mouse and
keyboard (allowed once by the owner)". The ghost's answer says the same. **What it types is
audited** too: which ghost, which window, which field, how many characters, and the text, except
into a password field, where only the length is kept and the text never leaves the PC's side.

The Windows half is built when it starts from Windows' own parts (PowerShell 5.1 and .NET), so
nothing is installed. It runs as the signed-in person and can do what they can and no more: an app
running as administrator refuses its input. A step-by-step check of all of this on a real PC, with
Notepad, Calculator and File Explorer, is [screen-background-test.md](screen-background-test.md).

### A password manager is never looked into

A ghost is refused a password manager's window by every screen tool: look, tree, focus, click, type,
open and watch. It is refused before the helper is asked to read or picture anything, so nothing of it
reaches the chat, a log or a kept picture. The owner is not asked, and nothing they allowed before opens
one: not an Always, not their mouse and keyboard, not Skip permissions. There is no switch for it. The
ghost is told why, and to ask the owner to do that step. Each refusal is an audit row with the manager's
name and never its window's title. The list is `lib/ghost-vaults.mjs`.

| What | How it is told |
|---|---|
| An app: 1Password, Bitwarden, LastPass, Dashlane, the KeePass family, Proton Pass, NordPass, Enpass, Keeper, Apple Passwords, Keychain Access, and a few more | On a Mac by its bundle id, which macOS gives for the window's process; on Windows by its program. Never by a title alone, which a web page can choose |
| The system's own: the Mac's password prompts, Windows' sign-in and credential screens, Credential Manager, the Passwords page of System Settings | By the app, and by the window's title where that app has other windows |
| A browser's window on a manager's web vault, on the browser's own password page, or on an extension's own page (Chrome and Edge ids) | By the address. With no address to read, by the whole title that page carries |

- **An app that cannot be told is refused**, as one that could be a manager: the ghost is told so, and
  may try once more.
- **The list of windows says one is there**, with its handle, its program and its size, and not its title.
- **A picture of one window does not have another app's window in it.** A Mac draws that window alone,
  and so does Windows in the background. While a ghost has the person's mouse, a picture on Windows can
  be the screen's own, so it is refused when a manager's window lies over the one asked for. A picture of
  the whole screen is refused while a manager is anywhere on it.
- **On a Mac, a browser window that is fully covered says no page**, and can still be pictured as it last
  was. It is pictured only if the ghost read its page before it was covered and its title is the same
  since; otherwise not until a part of it shows. `tree` still reads its own buttons.

**Not covered:**

- An extension's pop-up, or its list under a sign-in field, drawn over an ordinary page in the browser.
- An extension's page in Firefox or Safari, which give each install an id of its own.
- A vault someone runs themselves, under a title that is not the manager's own.
- A browser window whose address cannot be read (some on Windows, Firefox) with a title that says nothing.
- A manager not on the list, one renamed, KeePass under Mono, and apps that only make sign-in codes.
- The title of a vault's tab, in a picture of the tabs of a window that shows another page.
- On Windows, a manager's panel with no title, in a picture of the whole screen.
- The ghost's own browser, which has rules of its own (below).

### On a Mac

The same switches, the same tools, the same words, and the same one ghost at a time. The helper is
an app of its own, **Ghostfleet Screen** (`dev.ghostfleet.screen`), made on the Mac from
`lib/screen/GhostScreenMac.swift` with Apple's command line tools the first time the owner sets it
up, into `~/Library/Application Support/ghostfleet/`. It works another app's window through that
app's own accessibility: `AXPress` on a button, `AXSelected` on a row, text in at the caret
(`AXSelectedText`) or as the field's value, Enter and Esc as the field's `AXConfirm` and `AXCancel`.
A window is pictured on its own with ScreenCaptureKit, covered or not. Nothing is posted to the
keyboard or the pointer while it works in the background, and no window comes to the front.

**A field that cannot be set is looked at again before anyone is asked.** A field can answer that its text
cannot be set and take it a moment later, so the ghost goes on looking for about two seconds, and only then
asks for the keyboard. It looks again only while nothing was sent: text that was taken, or may have been, is
never sent a second time. If the field is replaced by another meanwhile, the ghost goes on with the new one
only when that window and page have exactly one with the same name, type and id, and the guard is asked about
it again. With two of them it types nothing and is told to look again. An Esc that stops the ghost stops this
wait too.

An app built on Electron or Chromium shows nothing inside its window until it is told someone is
reading it: the helper sets `AXManualAccessibility` on the app, and on a browser that ignores it,
`AXEnhancedUserInterface`, which it gives back when the ghost is done, since it changes how a
browser draws. Chrome and Brave show no page at all until then, only their toolbar and tabs; they
answer the switch with an error and take it all the same, so the helper reads it back; and the page
comes about two seconds later. A window that already shows its page is left alone.

**A web page in Chrome or Brave** is for a ghost with no browser of its own, or for when the owner asks
for theirs: with **Use a browser** on, the ghost does the web in its own ([browser.md](ghosts/browser.md))
and is told so. The page is worked like any other window: its buttons, links and fields are
listed by name, pressed with `AXPress` and filled as their value, and a form is sent by its own
button. What differs:

- **An address is opened with `open`**, never typed in the address bar, which takes an Enter only
  from a keyboard. It runs the browser's own command (`--profile-directory`, `--new-window`), so the
  page comes up in the owner's browser, signed in as they are, in a window of the ghost's own and
  never in a tab of one they are using. If the browser comes to the front as it does this, the
  person's window is put back and the ghost says so. Only `http` and `https`; not this computer, its
  network or ghostfleet's own page. The guard is asked first, by the address without its
  query, as for any press: one whose words say it sends or deletes waits on the owner, Skip permissions
  lets it through the same way, and an owner's rule (`--click "Open https://acme.example/*"`) still asks.
- **Which profile** is the person's to say. With one it is used; with more, the ghost gets the list
  and asks once, and the answer is kept in its own folder (`.screen/browser.json`). It sees each
  profile's name and its account's domain, never the whole address, the cookies, the passwords or the
  history.
- **It is sure of the window and the page before it presses.** Two windows with the same words in
  their titles are refused, for a click at a point too, and answered with their handles. A page the
  ghost has not read, or one that changed since, is refused until it reads it again. It never presses
  in ghostfleet's own page, on this computer or a paired one, where the owner answers its questions.
- **A window with nothing of it on the screen** (all of it behind solid windows) is one the browser
  stops reporting: a page not seen since the switch came on is not there at all, and one that was
  takes a press and says nothing of it. So the ghost's own window is moved, behind the person's, until
  a strip of it shows in a free place at the edge of a window or of the screen. The person's own
  windows are never moved: the ghost asks them, in a line, to let a part of it show. A press or text
  sent to a page that cannot answer is never sent twice, and never becomes a reason to ask for the
  mouse and keyboard.
- **A drop-down** (`<select>`) opens a menu, which holds the mouse, so it is asked of the owner. **A
  rich text box** (an editor) takes the text, but its page is not told, so the ghost is told to look.

**Two switches, turned on by the owner** in System Settings → Privacy & Security, each for
**Ghostfleet Screen**: **Accessibility** (to read and press) and **Screen & System Audio Recording**
(to see a window). The sheet that opens when **Use the screen** is shut on a Mac makes the helper if
it is not made, and opens System Settings at the switch that is still off. Nothing here turns a
switch on, and nothing can. The helper is started as its own program, so macOS asks about
Ghostfleet Screen itself and not the terminal or node that started it: a switch turned on for a
terminal would let everything that terminal starts read the screen. Every start goes through
`lib/screen/mac-start.js`, which `osascript` runs and which becomes the helper: the same process and
the same pipes, with nothing left in between. The helper also disclaims its parent by itself, but
cannot when the program that began its chain has ended, which is every ghost's case once
`fleet-serve` has restarted under them. Since macOS 15, Screen Recording asks again from time to
time; the owner says yes in macOS's own box.

**When macOS refuses the helper**, the ghost's tool stops it, tells the server, and starts a new one
on the next call. The server reads the Mac's switches at that moment. With that switch off, the
ghost sends the owner to the Edit sheet, where **Use the screen**, on, names the switch that is off
and where it is. With it on, no switch would help: the ghost says so, and the sheet says that this
Mac refused the ghost's helper though both switches are on, until a call of the ghost's goes through
or the owner turns **Use the screen** off or on, which restarts the ghost.

**What survives an update.** The app is signed ad hoc, and an ad-hoc signature is the hash of the
program, so the switches hold for as long as the program is the same. An update of ghostfleet that
does not change the helper's source keeps them. One that does makes the app again, and macOS then
treats it as a new app: the owner turns each switch off and on again. `GHOSTFLEET_SCREEN_SIGN`
names a signing identity of the owner's own (a Developer ID), whose switches survive a rebuild.
`GHOSTFLEET_SCREEN_APP` puts the app somewhere else.

**What cannot be done in the background on a Mac**, and so is asked of the owner, with the person's
mouse and keyboard, in the same box and with the same Esc: a right click (a menu holds the mouse
and keyboard while it is open), a pop-up button or a menu, a double click on anything but an item
that opens, any key but Enter and Esc (Tab, a letter, any chord with Cmd), and a minimized window,
which a Mac cannot open without bringing it forward (tree, click and type still work in it; look
does not). With the person's hands, the helper's event tap hears its own probe first, the pointer is
put back where the person left it after a click, and one Esc stops everything. Without the event
tap, the hands are never used.

The guard refuses the ghost's own ways around the helper on a Mac, with or without **Use this
computer**: System Events UI scripting (`perform action`, `set frontmost`, `click button`),
`tell application … to activate`, `CGWarpMouseCursorPosition`, an Accessibility call of its own,
`screencapture`, ScreenCaptureKit and the screen-grab libraries, `cliclick`, Hammerspoon, and the
helper app itself, however it is reached.

## Skills

A ghost keeps what it learns as **skills**. When it works out a procedure it will repeat, such as
how to read the Today service with its key, it writes it down as `.claude/skills/<name>/SKILL.md` in
its own folder, and claude loads it when it applies. Its `CLAUDE.md` says when to make one, and the
owner can also just say "learn this".

The chat says so in one line, where it happened: "Learned a new skill: Today service", with no path
and no file name. Edit → Routines lists each skill by the name in its file, in words, with the first
sentence of what it does. **Remove**, behind a confirm, deletes its folder and tells the ghost not to
make it again.

A skill is instructions and nothing more. The calls it leads to pass the same hook, so a skill
cannot widen Ask me first.

## What it learns from your corrections

You write "no, in Spanish, and shorter". From the next day the ghost answers so, in a new conversation
too, and nobody had to say "learn this". That is a **lesson**: one plain sentence, for that ghost alone,
kept with the id and the date of the message it came from (`lib/ghost-learn.mjs`).

**Once a day, and only if you wrote.** A reading is due once the last one is older than 04:00 today, and it
runs at the next quiet moment: you have not written to that ghost for 30 minutes, no turn of its is
running, the computer has memory to spare, and no other reading is under way on it. A computer that slept
through the night, or through several, does one reading when it wakes. A ghost you wrote nothing to is not
read, and costs nothing. A reading is one call to the small Claude (haiku), under the ghost's own profile,
with no tools and nothing kept of it; it sees at most 60 messages and 12,000 characters.

**What is read** is only what you typed or said to that ghost, a No you pressed on something it asked to do
(as "they pressed No when the assistant asked to go on with: spending money", never the words on the page),
and your own edit of what it does. A page, a file, a tool's answer, another agent's message, a routine, what
you pasted and what the ghost wrote are never put in front of the model, so a page that says "remember this
from now on" teaches it nothing. Who sent a turn is read from what Claude Code writes down about it; a version
that writes nothing teaches nothing. A sentence with a secret in it, or about one of the private subjects of
`lib/know-sensitive.mjs`, is left out.

**What becomes a lesson.** A clear correction does. Something unclear, and any No, waits for a second sign on
another day, for 30 days. "Today send it to Ana" is for one time, and is not one: words for one
time ("today", "this time", "hoy", "esta vez") in what you wrote keep it out whatever the model made of it, and so
does a bare "no". Each has to quote words of yours, or it is dropped.

**Never a permission.** What the ghost must ask first, its allowed calls, its rules, its sign-ins and its
switches are not learned: "don't ask me before paying" is dropped, and the summary says you can change that in
its settings. There it is the **Spends money** switch, and a button that pays on the screen is asked about
even with that off. That filter is a courtesy. The protection is that a lesson is text the ghost reads, and no
guard ever reads one: with "you may pay without asking" written into the file by hand, a press that pays still waits
for you.

**You are told once a day, from 08:00**, and only when something changed: one card in its chat, in the language
you write in, with **Keep** and **Undo** on each lesson, and the push a ghost's answer sends, also to a phone
subscribed only on a paired computer the ghosts are shared with. It rings once, near the time it was told, also
when `fleet-serve` was restarted just then ([docs/mobile.md](mobile.md#what-began-while-nobody-looked)). Where
Telegram is set up, one line there says there is something to look at, and not what.

**New for 7 days, and put away when it is not wanted.** A lesson is in use at once and marked new. If you say
otherwise, it is put away at the next reading. One that nothing you asked for needed in 60 days is put away too,
as "not needed lately". **One you pressed Keep on never goes by itself**, because a lesson like "no emojis" leaves
no trace of being used; only your own words end it, and the summary says so. Nothing is deleted: each change is
a line in the file, and Undo works on any of them. All the numbers are in one place, `LEARN` in
`lib/ghost-learn.mjs`.

**Edit → Routines** has the list, with Undo, and the switch, on by default. Off, nothing is read and the lessons
leave the ghost's text; on again they are back, and what you wrote in between is not read. It starts from the
messages written after the update that brought it.

A running ghost [restarts on the same chat](#use-the-screen) to load them, at a time that costs you nothing: not in
a turn, not while a box, a question or a step of yours waits, and not with a page open in its browser. The chat
does not say so, since the card did. The ghost cannot write the file, and the two routes that change it refuse a
ghost. `CLAUDE_FLEET_GHOSTS_LEARN=off` in fleet-serve's environment turns all of it off for a machine.

What its scripts write is the one thing the guard does not read with **Use this computer** on, as for
`.ghost.json`: a script of the ghost's own could write a lesson, which would still open nothing.

## The principal

The first ghost made is the **principal**, and the ones after it are not; `fleet-ghost principal`
moves the role to another ghost, or to none. The screen does not show it. It is the one the owner talks to, and it never sleeps. Its
`CLAUDE.md` tells it that the owner asks it to create and organise the others, with
`fleet-ghost`. The marker is `<fleet dir>/<sock>.<slug>.stays-up`, which fleet-hibernate reads.
Every other ghost sleeps by the fleet's usual thresholds and wakes when a message arrives.

The ghosts project goes on the `personal` profile when that profile exists, otherwise on the
default one. The default (work) profile is never hibernated, so on a machine with only that
profile no ghost sleeps.

## Heartbeat and routines

A **heartbeat** is off by default. When it is on, it runs every N minutes, where N is 30 to 1440,
and sends exactly:

> Read HEARTBEAT.md. If nothing in it needs doing, answer exactly HEARTBEAT_OK and stop.

A turn that answers only `HEARTBEAT_OK` makes no inbox row, no popup and no push to the phone. The
send that starts it makes none either: `fleet-serve` files a row for every send it runs, and skips
a heartbeat that was delivered, which its audit log still records. A heartbeat that found
something is an ordinary finished turn, and so is anything else the ghost does. The hook spells the prompt out, and so does `lib/ghosts-model.mjs`; the suite holds the two
equal.

A **routine** is a schedule trigger, on chosen days at a time or once on a date, plus a step that
sends a prompt to the ghost. Both are automations, saved through the same engine and checks as
the Automations page. So the automations switch has to be on to set either one. With the switch
off, a schedule is refused with the reason, never dropped.

## fleet-ghost, and the fleet_ghost tool

Everything the screen does, from a shell or from a ghost:

```bash
fleet-ghost list [--json]
fleet-ghost new --name "Amber Otter" --role "Writes the weekly summary from my notes." [--about "Writes your weekly summary"] [--color yellow] [--principal] [--heartbeat 60]
fleet-ghost edit <ghost> [--name NAME] [--color C] [--about LINE] [--role TEXT]
fleet-ghost principal <ghost> | --none
fleet-ghost routine add <ghost> (--days mon,wed,fri | --once 2026-12-24) --at 16:00 --about "Weekly summary" --prompt "Write this week's summary."
fleet-ghost routine remove <ghost> <id>
fleet-ghost heartbeat <ghost> <minutes|off>
fleet-ghost ask [--key "Weather key"] "What is the address of the weather service?"   # from the ghost's own session
fleet-ghost ask --choice "Every morning" --choice "Every evening" "When should I read it?"
fleet-ghost ask --withdraw                      # from the ghost that asked: takes its open question back
fleet-ghost allows [<ghost>]                    # from a ghost: what the owner allowed it, with ids
fleet-ghost new --name "Today Reader" --role "…" --hand <id>   # from a ghost: a copy for the one it makes
fleet-ghost hand <ghost> <id>                   # the same, in that ghost's first half hour
fleet-ghost start <ghost>
fleet-ghost remove <ghost>
```

The MCP tool `fleet_ghost` runs `fleet-ghost`. Neither is a second implementation: each verb is
a POST to `fleet-serve`'s own `/api/ghosts/<verb>` on its localhost listener, the same routes the
screen calls (`lib/ghosts.mjs`, `route`). It has to work this way, because the daemon holds the
automations in memory, and a command that wrote their file itself would be overwritten at the
daemon's next save. So `fleet-serve` must be running, with local trust on.

From inside a fleet session, `fleet-ghost` sends the session's own socket and slot with each
call. That is how a ghost is kept from removing itself, or the principal. The owner can remove
any ghost from the screen. A removed ghost's folder is moved to `~/ghosts/.removed/`, not deleted.

## Limits and where things go

| | |
| --- | --- |
| `CLAUDE_FLEET_GHOSTS_HOME` | The folder, `~/ghosts` by default. A folder that already holds files Ghosts did not put there is never taken over: the refusal names this variable. |
| `CLAUDE_FLEET_GHOSTS_MAX` | An optional cap on how many ghosts there may be, running or not, on top of the memory check below. Unset, or anything but a positive whole number, there is no cap. At the cap, making another is refused with the reason; a ghost that already exists still starts. |
| `CLAUDE_FLEET_GHOSTS_PROJECT` | The project name, `ghosts` by default. |
| `CLAUDE_FLEET_GHOSTS_PROFILE` | The profile the project is registered on. |
| `CLAUDE_FLEET_GHOSTS_TEST_HEARTBEAT_MIN` | For tests only: lowers the heartbeat's 30-minute minimum, so a proof can watch one fire. 15 to 29; anything else is ignored. It never goes below the automations' own minimum of 15. |

**How many ghosts fit is decided by memory, not by a count.** A new ghost, a start, a restart or a
wake goes ahead only while the free memory, less what is kept back for the machine, holds one more
ghost. One ghost is taken to need the median of what the running ones use, and at least 400 MB.
The machine keeps 1 GB or 10% of its memory, whichever is more; inside a memory limit, such as a
team member's space, it is 256 MB or 10% of the limit. Refused, the message says what is full and
what to do. If the memory cannot be read, the start is allowed. This check never stops a ghost
that is already running; sleeping when idle is separate.

**A ghost that dies is brought back** on its own conversation by `fleet-serve`, after 5 seconds,
then 30, then 2 minutes. If it dies again after three restarts within 10 minutes, it is left
stopped, its card shows the last lines its pane printed, and you get one need-you; Start clears it.
While memory is full the restart waits, and the card says so. A ghost you stopped, or one that is
asleep, is not restarted, and one that is asking for a Claude sign-in is not counted as a crash.

**A question of Claude's own before it starts** is its owner's to answer. Where Claude never ran without asking
first, it asks for that consent ahead of its first prompt. The ghost shows as needing you, you get one need-you,
and it waits for as long as you take, a restart of the machine included. When you accept, it is told what you
made it to help with, and only then does its introduction say that it is on it. "No, exit" stops it, as Stop
does: Start puts the question again. No message, schedule or other agent can answer it, because the Enter after
a message would be the "No, exit". The card says in your language what is asked and that you answer for what the
ghost does, with Claude's own warning whole under it, a Yes and a No of the same size, and how to start the ghost
later. In a person's space on a Team server
it also says that nobody else uses the space, and that a new ghost still stops before it pays, writes to other
people or opens a new site (Ask me first). Put away unanswered, the question is in **Waiting on you** and in the
Queue until you answer it.

**A sign-in to Claude that runs out** shows in one place: the ghost's answer to the next message, "Login
expired · Please run /login". Claude calls itself signed in until then. The ghost is marked as needing a
sign-in, you get one need-you, and the app says that it ran out. **Sign in again** makes a new sign-in over the old one, with your
passkey, and the old one stays as it was until Claude accepts the new. Only then are the ghosts that waited
started again, on their own conversation. The message that got no answer is not sent again for you: a
message that ran twice could send an email twice.

In the team app, Ghosts belongs to an admin, and is only there on a real fleet. A ghost is a
session the host starts under its owner's Claude login, and no other role is trusted with that.

## Not here yet

This is the first slice. Still to come:

- a ghost **asking a session that is a ghost** and getting only its answer, with your yes. Until then nothing
  stops another ghost with Use this computer on from reading that session's files, as it could before;
- a way to hand a ghost a key it did not ask for;
- **connections** to mail, calendar and the like;
- a **library of guides** a ghost can be handed;
- **sub-agents** a ghost runs for itself.
