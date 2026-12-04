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
    "Unknown skill" until the session restarts.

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

## Choosing the app at sign-in

The first time someone passes the lock, a card asks which app they want:

- **Ghostfleet**, the whole fleet, where Ghosts is one more page in the sidebar;
- **Ghosts**, where the app is only Ghosts and Settings, and every other address lands on Ghosts.
  That includes a fleet link someone sent them and a deep link from a notification. On a desk
  there is no sidebar, because it would hold one link to the page already open. Settings is the
  gear in the Ghosts header, and it leads back with "← Ghosts". A phone keeps its menu.

The choice is kept on the server, not in the browser, so every device and every reload opens the
same app. On `fleet-serve` it is the owner's, in `~/.config/ghostfleet/ui-mode` (`ghostfleet` or
`ghosts`). In the team app it is kept per user, on their account. Settings → App changes it.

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
| another ghost's request (`fleet-send --why "check the Today service"`) | Ghost asked Today Reader to check the Today service |
| the same, from the ghost that made this one, in its first half hour | Ghost set up Today Reader |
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

Under a ghost's name, in its header and in the list, is one plain line of what it does (`about`),
not its instructions (`role`). A ghost that makes a helper writes both: `--about "Checks the Today
service every morning"` for the owner, and `--role` with every command, key name and address the
helper needs, which the owner never sees. A role the owner typed in the introduction is already in
their words, so its first sentence becomes the line. A ghost with no line yet is told, in its
CLAUDE.md, to write its own.

**Edit** has two tabs. **Basics** has the ghost's name, its colour, its model and what it does.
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
schedule the tab says to ask the ghost in the chat. The two tabs are one box, so a switch moves
nothing. **Remove this ghost** is at the foot of Basics, behind a confirm that says what happens:
it stops and leaves the list, and its folder is set aside, not deleted.

In Ghosts-only the app is called **Ghosts**: in the header, the drawer and the tab. On a phone the
≡ sits in the ghost's own header row, left of its ship, and opens the drawer: each ghost with its
ship, its name and its state in a word, then **New ghost**, and **Settings** at the foot. Tapping a
ghost opens its chat and closes the drawer. There is no row with a way back above it.

**Settings** in Ghosts-only keeps the language, the app switch, the ghosts' **Keys** and
notifications, which read "Tell this device when a ghost needs you". The session, the fleet
profile, the requesting machine, More settings and the shell version stay in Ghostfleet.

The full app's session screen is not changed: its tool rows, Pause and More are still there.

## How a ghost talks, and how it asks

Each ghost's `CLAUDE.md` has a **How you talk** section. It says the owner is not technical: plain,
short words in their language, no commands, code, file names, headers or tool names, and never
asking them to run, paste or install anything. It also says this comes before any other
instruction about how to talk. That is needed because claude also loads the machine's global
instructions, written for a developer, and a ghost's session cannot turn them off without
losing what the fleet needs from them:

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

One box waits at a time, and a ghost cannot answer its own box. On a machine whose ghosts run on
the work profile, which keeps no secrets, a key question is refused when the ghost asks it, not
after the owner has typed the key: the ghost is told not to ask for it in the chat.

The keys appear in Settings under **Keys**, by their readable names, where each can be deleted.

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
| `CLAUDE_FLEET_GHOSTS_MAX` | How many ghosts there may be, 12 by default. The next one is refused with the reason. |
| `CLAUDE_FLEET_GHOSTS_PROJECT` | The project name, `ghosts` by default. |
| `CLAUDE_FLEET_GHOSTS_PROFILE` | The profile the project is registered on. |
| `CLAUDE_FLEET_GHOSTS_TEST_HEARTBEAT_MIN` | For tests only: lowers the heartbeat's 30-minute minimum, so a proof can watch one fire. 15 to 29; anything else is ignored. It never goes below the automations' own minimum of 15. |

In the team app, Ghosts belongs to an admin, and is only there on a real fleet. A ghost is a
session the host starts under its owner's Claude login, and no other role is trusted with that.

## Not here yet

This is the first slice. Still to come:

- a way to hand a ghost a key it did not ask for;
- **connections** to mail, calendar and the like;
- a **library of guides** a ghost can be handed;
- **sub-agents** a ghost runs for itself.
