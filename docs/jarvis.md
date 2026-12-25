# Jarvis — one session above one profile's projects

> **Experimental, and off on every install until you turn it on for one profile:**
> `fleet-jarvis enable --profile personal`. `fleet-jarvis disable` turns it off again.

Every project in ghostfleet has a lead: its `master` session, which dispatches workers,
merges and unblocks. Jarvis is one level above the leads of **one profile**. You ask it how
things are, or tell it what you want done, and it finds the project and passes your words to
that project's lead.

```
            you  ── desk (tmux) ── phone or browser (its chat, text or voice)
             │
          Jarvis   held to one profile
             │  reads state, open requests and decisions · writes to a lead
   ┌─────────┼──────────────┐
acme-api   acme-web      toolbox        ← that profile's projects, each with its own lead
 master     master        master
```

## What it can do, and what it cannot

| it can | it cannot |
|---|---|
| read how its projects are: `fleet_digest`, `fleet_projects`, `fleet_list`, `fleet_inbox` | open a terminal, or read, edit or write a file |
| read a project's open requests (`fleet_ledger`) and its recorded decisions (`fleet_know`) | read a conversation |
| pass your words to a project's **lead**: `fleet_tell_lead` | write to a worker, start one, stop, pause, resume or rename one |
| | answer a question or a permission, merge, deploy, delete, or change a setting |
| | reach a project on any other profile, on this machine or a paired one |

**This is held in code, where its calls run**, because everything Jarvis reads was written by
some other session and any of it can look like an instruction:

- Its session is started with none of Claude Code's own tools and with one MCP server, its
  own (`mcp/fleet-mcp.mjs --jarvis <profile>`). That server lists seven tools and refuses every
  other by name, and refuses an argument that is not on the list. The list is of what is
  allowed, so a tool added to ghostfleet later is refused until somebody adds it
  (`lib/jarvis-scope.mjs`).
- Every project it names is looked up and its profile checked, whether it is given by name, by
  socket or as `<name>@<machine>`. A profile that cannot be read, a paired machine that does not
  answer, and a socket two profiles share are all refused. The digest, the project list, the
  memory and what wakes it are held to the same profile. The memory stays held to it even where
  you let one profile read another's (`fleet-know privacy … share-with`).
- Its home holds a file, `.ghostfleet-jarvis`. `claude-here` and `agent-here` start a locked
  Claude session in that folder or start nothing, whatever flags they are given.
- A second lock sits in its own project settings: `hooks/jarvis-guard.sh --locked`, on every
  tool, which refuses anything it cannot check.
- An ordinary ghostfleet server called from Jarvis's fleet refuses everything, so a session
  opened there some other way does not have the full set.
- What counts as yours is what was submitted into Jarvis and not delivered there by the fleet. Every
  ghostfleet command that types into its pane, and the mod when it submits a prompt, leaves a mark
  first, and the hook that records your words skips what a mark accounts for, for a day.

These hold against Jarvis acting on something it read. They are not a sandbox: the files are
yours, and any other program you run can write them.

## Passing a request on

1. It reads that project's open requests and its decisions first. `fleet_tell_lead` refuses
   until both have been read.
2. **If your request clashes with one of them, it asks you and sends nothing.** Noticing the
   clash is Jarvis's judgement; the reading before it is enforced.
3. Otherwise it sends your **own words**, with what done means. Words you did not say to it in
   the last day are refused, so a line in a ledger or a lead's answer cannot become a request.
   When it passes a part of what you said, the lead gets your **whole message** too, each marked as
   what it is, and is told that the whole one wins: "do not delete the old jobs" holds the words
   "delete the old jobs". Both are quoted from what you typed, not from Jarvis's copy. A very long
   message is cut around the part, and says where.
   The same words go to a project once for each time you say them.
4. The lead sees that the message comes from another agent, that it approves nothing, and that
   what you told the lead directly wins.
5. The answer comes back to Jarvis by itself when the lead's turn ends. If none has come, Jarvis
   says that.

**It never carries your yes.** A bare yes or no is refused as a message. When a project waits on
you, Jarvis names the project and the question, and you answer there.

A lead that is asleep is woken by the message; a project with no lead running is an error Jarvis
reports. A project on a paired machine is written to under that machine's own switch for paired
sessions, and only its session list can be read first: its requests and decisions do not cross.

## Turning it on

```bash
fleet-jarvis enable --profile personal   # makes its home, registers it, switches it on
ghostfleet jarvis                        # opens it
```

There is one Jarvis per machine, and there is no default profile. Its home is a small git repo
outside every checkout, `~/.local/share/ghostfleet/jarvis-<profile>`, registered as the project
`jarvis` on that profile. The marker at `~/.config/ghostfleet/jarvis` says where it is and which
profile it is held to (`scope=`), and what it was told is kept beside it in
`jarvis-<profile>.*`. This repo ships only the template of its contract
(`lib/jarvis-contract.md`), copied in as its `CLAUDE.md`. Delete the tag comment at the top of
that file and it becomes yours; `enable` will not overwrite it again. What Jarvis is able to do is
not in that file. Its settings are written again each time it starts.

**If you had Jarvis before it had a profile**, it is off after the upgrade, even if you were using
it: that one reached every profile, and nothing assumes which one you would keep. Enabling makes a
new home with empty logs, and takes the old project off the list. The old home and the old logs
are not opened, moved or deleted.

The switch is `~/.config/ghostfleet/jarvis.enabled` (`on` or `off`; no file is off). It is also a
row in the Experimental section of the settings page (`,` on the Projects screen) and
`fleet-experimental enable|disable jarvis`, once a profile has been named. `fleet-jarvis status`
says whether it is on, which profile it reaches, whether it is locked and whether it is running.

Off means **gone, not hidden**:

- its session is stopped, by its exact target, and its conversation is kept: enabling again
  resumes that one, by its recorded id;
- nothing starts in its home, nothing wakes it, and what is typed into its fleet is not recorded;
- `fleet-serve` answers every `/api/jarvis*` route with a 404 that says so, and its project is off
  the lists. The play button and **talk** in every other session keep working: they never needed
  Jarvis.

## What it reads: the digest

`fleet-digest` (and the MCP tool `fleet_digest`) is one pass over the files the hooks already
write: the status records, each fleet's inbox, and the asleep / parked / exited markers. It prints
one summary: who needs you (with the note), what is working, ready, idle, parked, asleep or
exited, what finished or was answered since the last look, and the open PRs the grid's cache
already knows. It asks nobody, so no agent spends a token. Liveness is checked against each
fleet's tmux server, so a status file left behind by a killed session is not reported as a live
one. A plain run advances the "since last look" stamp; `--peek` (the phone's poll) does not.

`fleet-digest --profile <p>` reads that profile's files and opens no other's; Jarvis's is always
run that way. Projects on a paired machine are not in it.

## When it wakes: only for a need-you on its profile

Jarvis polls nothing, and an idle Jarvis costs zero turns. One thing wakes it: a session on **its
own profile**, a worker or a lead, that is blocked on you (a permission prompt, a question, a
usage limit). The event hook compares the profile directory of the blocked session with Jarvis's
own. If they differ there is no wake and no row in its inbox.

The wake is one `[fleet] need-you: <project>/<session> — …` line, debounced like every other wake
and deferred (never pasted) while the input box holds something you are typing. Jarvis tells you in
one line what is blocked and where. Finished work does not wake it; it is in the digest when you
next ask.

## Fresh after an hour of quiet

A long conversation costs more on every turn, and one picked up after an hour is paid for again in
full. So its fleet's governor replaces Jarvis's conversation with a new one after **an hour with
nothing said**, or once it has grown past `restart_tokens` context tokens (default 200000, in the
marker). It is only done while Jarvis is idle, never twice for the same conversation, and never to
one that has not been used.

The new one starts with a `HANDOFF.md`, built from what was recorded and not asked of the model:
the last things you said, what was passed to which lead in the last day, and its own last answer.
No other session's words go into it, because the new conversation reads that file as part of its
instructions. `fleet-jarvis status` shows the threshold and the current size;
`fleet-jarvis restart --dry-run` prints the handoff without restarting anything.

## Talking to it: conversation mode

On the phone, open Jarvis's chat (the project `jarvis`, on its profile) and tap **talk** once:

1. the mic opens, and a voice-activity detector on the phone ends what you said after
   **3.5 seconds of quiet** from your last word (a setting) — the band counts it down, and a
   tap on the band sends at once;
2. the audio goes to `fleet-serve` as a WAV and is transcribed by **whisper.cpp on the Mac**
   — it never leaves your machine, and nothing is kept once it has been turned into text;
3. the words are shown and sent to Jarvis as `(spoken) …`, and the phone says "checking";
4. Jarvis's answer is read aloud with the same voice as the read-aloud button, to the end
   however long it is. The mic stays **open** while it speaks, so you can cut in: talk over
   it (or tap the band) and it stops and listens, and what you say goes as a follow-up. Its
   own voice does not count as yours — only a voice well above what is playing, held for a
   quarter of a second;
5. the mic opens again. Tap **stop**, or say nothing for twenty seconds, to end it.

It only works **with the screen on and the app open**: an installed web app gets no
microphone in the background, and the screen says so. Text always works.

Voice needs whisper.cpp and a model on the Mac — the same transcriber every session's talk
uses, so it is offered whether or not Jarvis is on. The installer offers them (never by
`--yes`: it is a ~550 MB download); later, `fleet-jarvis voice --install` does the same —
Homebrew's `whisper-cpp` and `ggml-large-v3-turbo-q5_0.bin` into `~/.local/share/whisper`, and
the Silero VAD model (~1 MB) beside them, which skips the silences in what you say. Without the
VAD model voice still works, and a long utterance's silences are not skipped. The phone, the
desk, Telegram's voice notes and `fleet-transcribe <file>` all hear the same way (see
"Voice" in [TELEGRAM.md](TELEGRAM.md)). Without whisper.cpp and a model, the talk button says
how to enable voice.

The same **talk** button is in every session's composer, not only Jarvis's — the same
loop, aimed at that session instead (see `docs/mobile.md`, *Conversation mode, in every
session*). That one is not Jarvis's: it stays with Jarvis switched off.

## Reaching you: notifications

Jarvis's answers reach the phone through the existing Web Push, like any lead's. After an unlock in
the installed app, a **Turn on notifications** band offers the subscription with one tap (iOS only
asks in answer to a tap), and `fleet-phone` reports `notifications: not set up` until a
subscription exists.

## The confirm-list

An earlier Jarvis had a terminal and could merge, stop and answer, each held until you said yes
(`lib/jarvis.mjs`, `gate`). Those rules are still there, unchanged, and nothing Jarvis can call now
reaches them: the actions they held are refused before they are asked about.
