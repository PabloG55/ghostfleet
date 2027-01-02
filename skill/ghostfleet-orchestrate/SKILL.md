---
name: ghostfleet-orchestrate
description: >-
  Coordinate, spawn, observe, unblock, and budget sibling Claude Code sessions in the same ghostfleet (parallel git worktrees). Use when you are a "lead"/master session dividing work across siblings — see which worktrees are free and reuse the FOLDER (never a finished worker's session) before creating another, give every new task a NEW session, retire finished workers, dispatch a prompt to a worker, list the fleet, read a worker's output, check who needs you, unblock a worker stuck on a prompt, or park/resume workers to control cost. USE THIS FOR ANY MENTION OF A WORKTREE IN A FLEET SESSION — "start a worktree", "make/create a worktree", "spin up a worktree", "worktree this", "start a wrotree" and every other typo of it. In a ghostfleet session that ALWAYS means a ghostfleet worktree (a sibling of the repo, run by a NEW session), never Claude Code's built-in EnterWorktree tool, which would move THIS session into <repo>/.claude/worktrees/ and abandon the thread the user is talking to. Other triggers: "spin up a worker for X", "work on a worktree to fix Y", "which worktrees are free / reuse a worktree", "create a new session/worktree on branch Z", "parallelize this into workers", "kick off the workers", "send this to <session>", "have <session> do X", "check what <session> said", "who needs me / check the inbox", "unblock/answer <session>", "pause/park <session>", "resume <session>". Runs the fleet-* commands (or the fleet_* MCP tools).
---

# Orchestrating sibling fleet sessions

You are running inside a **ghostfleet** session (usually the **master**/lead). The
env var `CLAUDE_FLEET_SOCK` identifies your fleet — every session shares one hidden
tmux server. Sibling sessions are other worktrees/tasks in the same fleet (e.g. an
`api` lead alongside `api-1`, `api-2` workers). You drive them from your Bash tool
(or the `fleet_*` MCP tools — **prefer the MCP tools when available**). A tool call with
no `project` acts on your own fleet; if one answers `no socket`, the agent you run in
started the server without your session's environment — pass `project` (a name from
`fleet_projects`), and re-running `install.sh` fixes it for codex.

## Read the state BEFORE you act

You cannot see the fleet; you have to *look*. Your context drifts and a restarted
lead starts blank, so **do not act from memory — read the real state first:**

- **`fleet-worktrees`** — every git worktree of this repo: its branch, whether a
  session is live on it, git state (clean/dirty, ahead/behind), **ASKED** (the task it
  was spun up for) beside **UNDERSTOOD** (what its worker said it heard, and which of
  your decisions it is building from), and a **"Free to reuse"** line. This is your map.
  A blank UNDERSTOOD means the worker has not acknowledged yet; `(no decisions)` means
  it acknowledged while naming none — worth a `fleet-read` before it gets far.
- **`fleet-inbox`** — what has needed you since you last looked (see below).
- **`fleet-list`** — the live sessions and their status.
- **`fleet-digest`** (MCP `fleet_digest`) — every fleet on every profile at once, read
  from files: who needs the owner, what is working, what finished since the last look.
  For a question about *everything*; `--peek` looks without moving the "since" stamp.
- **`fleet-know`** (MCP `fleet_know`) — the fleet's memory: what a project is, where it
  stands and why, across every profile and paired machine (docs/MEMORY.md).

## "Where does X stand?" — ask the memory before reading files

When the owner (or a bot relaying the owner's messages) asks where a project stands, what
was decided, what is waiting on them, or who touched a file, answer from **`fleet_know`
first** (`about: "<project>"`, `waiting: true`, `touched: "<path>"`, `find: "<words>"`,
`rules: "<project>"` for the owner's standing rules there, `about` with `fact: "<key>"` for one keyed fact;
`find` with `semantic: true` when the question is in other words than the record)
and read worktrees, ledgers or transcripts only for what it does not hold. It is recorded
as things happen — every session, spawn, merge and ledger item — so it knows about other
profiles and paired machines that no file in this checkout does, and it costs no agent a
turn. Its answer names its sources; quote them rather than re-deriving them.

- `about` takes `acme-api`, `acme-api@vm` (a paired machine) or `acme-api/personal`.
- `at: "3d ago"` answers as things stood then.
- An item marked **`[private]`** is readable by you on this machine and must **not** be
  pasted into a prompt for another model vendor.
- A paired machine marked **stale** is its last fetched state — say so when you use it.

## "Start a worktree" means fleet-spawn — never EnterWorktree

Claude Code ships its own worktree tool, **`EnterWorktree`**, and in here it is always
the wrong one. It creates the tree at `<repo>/.claude/worktrees/<name>` and then
**relocates the calling session into it**. So a lead told *"start a worktree and open a
PR"* that reaches for it gets a worktree — and silently walks off its own checkout. No
new session, no new pane, and the thread the user was talking to is now somewhere else.
It looks half-right, which is exactly why it slipped through twice before anyone noticed.

| | ghostfleet | built-in `EnterWorktree` |
|---|---|---|
| where | sibling of the repo | `<repo>/.claude/worktrees/<name>` |
| who works it | a **new** session; you keep yours | **this** session, moved |
| gets | node_modules, dev-stack slot, manifest entry | none of it |

A `PreToolUse` hook refuses `EnterWorktree` in a fleet session and points back here, so
if you see that refusal it is not an obstacle to route around — reach for `fleet-spawn`
(or just `git checkout -b` and do the work yourself, which needs no worktree at all).

`ExitWorktree` is never blocked: a session that already got moved needs its way back.

## First: are you the lead, a sub-lead, or a worker?

**The master** is the project's top lead. It spawns top-level workers from the main checkout.

**A non-master session sharing the main checkout** is a sub-lead for the workers it spawns on
its fleet. `fleet-spawn` announces the child and where it reports. Wait for its `done` or
`need-you` in your `fleet-inbox`. Its branch starts at the ordinary spawn base and its PR
targets the integration branch. Report the PR to the top lead for review and merge.

**A worker** is in a linked worktree. When you finish a PR and are asked to start fresh
work, re-branch where you stand — no new worktree, no new session:

```bash
git fetch origin && git checkout -B <new-branch> origin/staging
```

That is the whole operation: same worktree, same session, same dev-stack slot, and the
dependencies you already installed. That re-branch is for the human in THIS pane who asked
for it. It is not how a lead hands a worker its next task — a lead gives a new task a new
session (below), and when you finish one, say so and end your turn rather than asking for more.

**A worker whose task needs a team of its own is a SUB-LEAD** — a lead for its children and
a worker to its master. `fleet-spawn` (or `fleet_spawn`) run from your worktree makes a
**child of this session**, never a sibling of the top lead:

- the child branches from **your** branch and its PR targets **your** branch
  (`gh pr create --base <your-branch>`); its brief is told so automatically
- its `done` / `need-you` land in **your** `fleet-inbox` and wake you, not master; master
  sees only the rollup on your card (`◆ working` · `4 workers · 1 needs you`)
- **you integrate**: merge each child's PR into your branch (`gh pr merge <n>` — the guard
  allows exactly this: base = your branch, head = one of your children's branches, even
  with "workers can merge" off), then open ONE PR from your branch to the integration
  branch and report that to your master, who merges it
- **exactly two levels**: a child cannot spawn. If you are a child (the spawn refuses and
  says "sub-worker"), do the work yourself or ask your sub-lead to split it
- retire a finished child with `fleet-stop --reclaim <child>`; stopping a sub-lead that
  still has children is refused until you pass `--children` — ask the human first, it stops
  and reclaims every one of them

Everything else in this skill applies to a sub-lead as to a master — look before you spawn,
a new task is a new session, resolve the brief's decisions before you dispatch — scoped to
its own children. The two-level limit and `fleet-stop --children` also apply to children of
a topic session in the main checkout.

If the human asks for a **subagent** in any language (for example, “subagente”) and you use
a fleet worker, say so in one line and say who gets its report. For example, “I’m starting
a fleet worker for your subagent request because dispatch goes through the fleet here.
Codex and other non-Claude agents run as workers, and this worker will report back to me.”

## A new task is a new SESSION — reuse the folder, never the worker

**A worker is disposable.** When it finishes a task its context is full of that task —
the files it read, the approach it settled on, the dead ends it half-remembers — and a
second, unrelated brief gets worked *through* all of it. It is also the expensive way: on
one busy fleet, re-briefed sessions carried 300–900k tokens of an old task into new work,
and every call re-reads all of it. So a finished worker is retired, and the next task goes
to a fresh session. What you may reuse is the **folder**:

1. A worker finished and its PR merged → **`fleet-stop --reclaim <session>`**. It stops
   the session and removes the worktree when that is safe (a squash-merged PR on a clean
   tree is), or keeps it and says why. `fleet-inbox` lists these for you, with the command.
   Whatever its ledger still held open lands in YOURS as `[<worker>] <ask>`: finish it,
   re-dispatch it to a new session, or drop it with a reason.
2. New task → run **`fleet-worktrees`**. If a **FREE** worktree fits, start a NEW session
   in it: **`fleet-spawn <name> --reuse <worktree>`** — `--reuse` always opens a new
   conversation there (it never resumes the old one), and it refuses a worktree somebody
   is still standing in. To **recycle** it onto a fresh branch in one step, add
   `--branch <new> --from <base>`: e.g.
   `fleet-spawn fix --reuse api-3 --branch feat/x --from origin/staging` cleans it
   (`reset --hard`) and checks out the new branch off the base.
3. Only create a new worktree when none are free — and `fleet-spawn` enforces this:
   **if free worktrees exist it will refuse and list them** rather than silently
   make another. Add **`--new`** only when you genuinely want a fresh worktree.

**Never `fleet-send` a new brief to a worker that already finished one.** `fleet-send`
refuses it when that task has shipped (its PR merged, or it is clean and even with the
integration branch after a `done`) and points you at `fleet-spawn`. The one exception is a
**follow-up on the SAME PR** — a red CI row, a review note — and that is never refused: a
worker with an OPEN PR is still on its task. `--anyway` (MCP: `anyway: true`) is for the
same-work follow-up the check cannot recognise, not for a new task. A `--reply-to`
question is exempt too: asking a finished worker *why* wants exactly the context it has.

## Attention & completion: pull the inbox, don't poll

A worker can't interrupt you, and polling each one with `fleet-read` burns the
**shared account budget** (see below). Instead the events you act on are collected
passively into an inbox you drain in one call:

- a worker **`done`** — its turn finished with **nothing of its own still running**
  (idle). This is your **completion signal**: a dispatched brief is ready to
  review/merge. It is NOT "free for the next task" — once its PR merges, that worker is
  retired with `fleet-stop --reclaim` and the next task gets a new session. A second
  `done` from the same worker with nothing new since (no prompt sent to it, no commit,
  no push, no PR command, same words) is the same one: no row, no wake. Under the review
  gate a `done` says whether it is **READY to merge** (review passed at its head),
  **unreviewed**, or **STUCK** — DONE alone is not ready.
- a worker **`waiting`** — its turn ended while a background job it started this task
  (the suite, a build) is still running: *"toolbox WAITING on its background job (Run the
  full suite)"*. It is **not finished and does not wake you**; when the job exits the
  worker is re-invoked, and the turn that ends with nothing left running is its `done`.
  Don't act on a WAITING row — no PR exists yet, as often as not. If the job never exits
  or dies with its session, the `done` comes anyway, saying why (`still running after
  30m`, `ended and no turn followed`). `fleet-inbox` hides a WAITING once that worker has
  a later row.
- a worker **`need-you`** — permission / usage-limit / a real question. The row says
  WHAT it asks (the tool and command, the question and its options, the limit line), and
  whether it is still **`(pending)`** — the worker's pane still shows it — or
  **`(cleared HH:MM)`**. A pending one is pinned under **`NEEDS YOU NOW`** at the top of
  every `fleet-inbox`, seen or not, until it clears: being read is not being answered.
- governor **`parked`/`resumed`** — budget shedding.

- **`fleet-inbox`** — shows what's new since you last looked, then marks it seen.
  Check it at the top of an orchestration turn; `fleet-read <worker> 3` only on the
  ones it flags. A `done` → review and merge, or a same-PR follow-up; merged →
  `fleet-stop --reclaim`, and the next task to a new session; a `need-you` →
  `fleet-answer`. If the **push** is enabled for this fleet, you'll instead be
  *woken* by a nudge — *"[fleet] 2 workers finished (api-fix, docs-pass) — run
  fleet-inbox…"*. When you get it, just drain `fleet-inbox` and act; it's an automated
  note, don't reply to it. (Finishes are gathered: you are woken once the fleet has been
  quiet for ten minutes, for all of them, and a worker that went busy again in the
  meantime is left out. If the push is off, you're not woken while idle, so drain the
  inbox whenever you next act.) A need-you comes as an
  alert of its own, even mid-turn — *"[fleet] <worker> NEEDS YOU: permission · Bash
  command: …"*. Act on it: `fleet-answer <worker>` for what you may answer, and tell the
  owner what it wants in one line when it is an approval, which is theirs to give.

## Messaging your lead (you are the worker)

To ask your lead something or tell it something, **`fleet-send master "<message>"`** (or the
session that spawned you, if a sub-lead did; MCP: `fleet_send` with that session). A send
to **your own lead** is a *message*, not a dispatch. It arrives in the lead's conversation
**as a message from `<project>/<you>`**, not as a `❯` prompt its owner seems to have typed.
It reaches a lead that is mid-turn at its next step, and starts a turn in a lead that is
idle. The result line says which way it went:

- `sent to <project>/master as an agent message from <project>/<you>`: it arrived as yours.
  The lead can answer you the same way, with SendMessage to that name.
- `… handed to it by its own mod`: your session's mod could not send it, so the lead's mod
  took it and put it in the lead's conversation as a message from you. It still arrived as
  yours, and nothing was typed into the lead's box.
- **`NOT SENT, and nothing was typed`** (exit 2): neither mod could carry it. **Call your own
  SendMessage tool now**, with `to` set to the exact name the line prints
  (`"<project>/master"`) and the same text. SendMessage is Claude Code's own tool and works
  whatever your mod's age. If SendMessage cannot reach the lead either, say it in your turn's
  last message: your Stop reaches your lead's inbox. Do not retry with `--dispatch` to force
  it in: a message is never typed into a lead's box, where its owner types.
- `not an agent message (<why>) — typing it into master's box instead`: only where no message
  channel exists: a lead that is not a Claude session, or one on another profile. Even then it
  is never typed over what the lead's owner is writing: a box with text in it gets it queued
  (`queued #N — someone is typing in its box`), and it goes once the box is empty.

`--message` (MCP `message: true`) sends any session a message this way. `--dispatch` (MCP
`message: false`) types it in as a task even to your lead. A brief from a lead to a worker is
always a dispatch: it has to start a task.

## Asking a session a question (not dispatching work)

A plain `fleet-send` is **one-way**. The target works and its turn ends, but that `done`
event goes to *its own* fleet's master — never to you — so a question sent to another
project's session looks ignored no matter how long you wait. Sending to another project's
master without `--reply-to` prints one line that says so. When you want an answer:

- **`fleet-send --reply-to me <session> "<question>"`** (MCP: `fleet_send` with
  `reply_to: true`) — the target is told to answer **you, by name** (every fleet session is
  named `<project>/<session>` for cross-session messaging), so its reply usually arrives
  **in this conversation** as a message from `<project>/<session>` — even while you are
  mid-turn. Nothing to poll, nothing to drain. Add `-s <socket>` (MCP: `project`) to ask
  another project's session; that is the case it exists for.
- If it **couldn't** message you — you aren't an addressable peer, it runs codex/opencode/agy/cursor,
  or its turn died first — the answer falls back to an `ANSWERED` row in `fleet-inbox`
  naming `<project>/<session>`, with the reply's first ~200 characters; pull the rest with
  `fleet-read -s <socket> <session> 3`. So a missing row is not a missing answer: check
  what arrived in the conversation first.
- The target is told it is answering an agent, so **ending its turn is also the reply** —
  it needn't run anything else. If it hits a permission prompt mid-request you get an
  `ASKS` row instead, and can unblock it with `fleet-answer`; the address survives until
  it answers.
- One request, one answer — you won't get both copies.

## A session on the OTHER machine — `<project>@<machine>`, never SendMessage

When this machine is paired with another (`fleet-serve pairs`), its sessions are reached with
the SAME fleet tools and an address in `project`: `fleet_projects` lists them as
`acme-api@vm` with a MACHINE column, and `fleet_list`, `fleet_read`, `fleet_inbox`,
`fleet_send` (with `reply_to` too), `fleet_interrupt` and `fleet_spawn` take that address.
Claude Code's own **`SendMessage` and `ListAgents` see this machine only**: finding no such
session there means nothing about the other machine, so do not give up on it.

- **A file** for a session there: `fleet_send_file { project: "toolbox@vm", session: "w1",
  path: "<absolute path here>", prompt: "what to do with it" }` (shell: `fleet-send-file
  toolbox@vm w1 ./report.xlsx what to do with it`). It lands in that session's file store on
  the vm and the session is sent its path. Up to 6 MB; bigger goes through git or compressed.
  Never scp, and never "give me a link": the pairing is the way across.
- **"...and open it on my Mac"**: add `open: true` (shell: `--open`). Only when the person asked to see
  it there. Documents only, on a Mac somebody is signed in at. The answer says stored and opened apart:
  tell the person both, and never say it is open when it says `NO`.
- **Refused as switched off**: sends, files, interrupts and spawns need that machine to allow
  this one's sessions to act. The refusal names the command and the machine it is typed ON,
  which is the other one, not yours. Tell the owner that line exactly; you cannot run it.
- What does not cross (stop, rename, the queue, adding a project) is refused by name.

## A Telegram turn is the owner talking

A prompt that starts with `[telegram] ` was sent by the owner from the Telegram chat that
`fleet-telegram` connects to your session. The fleet adds a `[fleet]` context line to that
turn. It is not another agent's brief.

- **Answer the owner.** Your final message is sent back to that chat as the reply. Keep it
  short: a sentence or a few lines, plain markdown, no tables. Telegram shows bold,
  italics, code and links, and long text arrives as several messages.
- **Delegate whatever needs more than reading.** The turn runs under a tool allowlist:
  reads, web lookups and the `fleet_*` tools. By default no shell, and writes only into this
  session's scratch folder. The owner may have added commands (`Bash(<prefix> *)`) or the
  checkout (`Write:checkout`), and the `[fleet]` line says what this turn has. Pass text to an
  allowed command in single quotes. For the rest, `fleet_send` the task to the session that should do it, or
  `fleet_spawn` a worker for new work (and set its model when that tool exists). Then tell
  the owner in one line who has it. A refused tool's message says the same. Don't try to
  route around it: a fleet tool aimed at your own session is refused too.
- A photo or voice note arrives as a file path in the prompt. Read the picture. If an audio
  file is all you got, say that you cannot listen to it and ask for it in text.
- To tell the owner something unprompted (a finished PR, a blocker), use
  `fleet_telegram_send`. Don't use it to answer a Telegram turn: the final message already
  goes back.

## Unblock a worker stuck on a prompt

`fleet-send` types a *task* into a worker and submits a turn — it can't answer a
**dialog**. When a worker is parked on a permission prompt, a "reached usage limit —
retry?", or a trust prompt, use:

- **`fleet-answer <session> "<keys>"`** — sends literal keystrokes (e.g. `"2"`), and
  an Enter only where the prompt still wants one after them: most take the number by
  itself, and an Enter behind it would answer the next one. Exit 6 says it cannot tell
  whether the answer was taken: read the pane before you send anything else.
  `--no-enter` to skip Enter; `--key <Name>` (repeatable) for special keys (Enter,
  Escape, Up, Down…). It prints the pane afterward so you see the effect.
- **A permission dialog is not yours to approve.** When the worker is asking to RUN
  something ("Do you want to proceed?", codex's "Would you like to run the following
  command?", opencode's "Permission required"), `fleet-answer` refuses any approving key
  and prints the dialog — the tool and the exact command. You may DECLINE it (the "No"
  option's number, or `--key Escape`). To approve, show the human that dialog and let
  them run `fleet-answer --human-approved …` themselves, or tap it on the phone. Never add
  the flag yourself: an agent approving another agent's tool call is the thing the
  dialog exists to stop. Usage-limit and trust prompts are not permission dialogs and
  answer as before.
- **You merge; your workers do not.** A worker opens its PR and reports the number; the
  lead reviews and merges it from the main checkout. `gh pr merge` from a linked worktree
  is refused by the fleet's PreToolUse guard — except a SUB-LEAD merging one of its own
  children's PRs into its own branch, which needs no setting (its own PR upward still does).
- **Both are settings, OFF by default** — for a fleet whose workers own their task:
  `fleet-project set <project> workers-merge on` / `agents-approve on` for the whole
  project (or the grid's `,` page), or add `--session <worker>` to make ONE worker the
  sub-master of its task while its siblings stay blocked. `fleet-project get <project>`
  shows them. Only you or the human set these — a worker's own attempt is refused. Jarvis
  ignores both: its confirm-list always asks the owner.
- **The review gate is the third, and it runs the other way** (`review-gate on`): every PR
  needs a pass from an independent reviewer at its CURRENT head before anyone merges it —
  you too. You may switch it on; nobody in a session may switch it off. When it is on, a
  worker's contract tells it to run the review itself and report READY; you run
  `fleet-review status <PR>` (exit 0 means passed at the head) and merge with
  `gh pr merge <PR> --match-head-commit <that sha>`. A push after the pass voids it. A
  `need-you` reading *review gate STUCK on PR #N* means the rounds stopped converging: read
  the open findings it lists and decide with the human — do not just send it back to loop.
  Full flow: docs/ORCHESTRATION.md, "The review gate".

## Budget: one shared account

Every worker AND you drink from **one usage pool**, so wide fan-out drains it N×
faster and everyone stalls at the ceiling together. A **governor** runs alongside
the fleet (a dumb non-Claude loop) and auto-parks the newest workers as usage
climbs, resuming them when the window resets — you'll see those in `fleet-inbox`.
A turn a resume prompt started is filed **RESUMED**, not DONE, unless it made a commit,
moved a pushed branch, ran a PR command or closed a ledger item. It doesn't wake you,
and every RESUMED row folds into one line (`3 workers RESUMED nothing new — …`). A DONE
after a resume means that worker produced something.
A Claude a worker starts from its own Bash tool (a probe, `claude -p`) files nothing under
the worker's name: the hook sees it nested under another agent and drops its rows. A probe
whose result you need in the inbox is a session — `fleet-spawn` it.
Help it: don't over-fan-out, and **park idle/expensive workers yourself**:

- **`fleet-pause <session>`** — reliably interrupt a worker and mark it OFF (zero
  consumption).
- **`fleet-resume <session> ["<task>"]`** — un-park it; with a task it wakes right
  away. (Sending any new prompt also un-parks a worker.)
- **`fleet-stop <session>`** — done *for good*: kills the session and clears its
  state. Pause is temporary; **stop is gone.** A finished worker gets
  `fleet-stop --reclaim <session>`, which also removes its worktree when safe. Use plain
  stop when you removed its git worktree and the session now lingers as `dead` in
  `fleet-list` (the fleet's only clean "stop"). It doesn't touch git — run
  `git worktree prune` if the dir is stale.

## The core commands

| do | command |
|----|---------|
| see all worktrees + which are free | `fleet-worktrees` |
| see live sessions + status | `fleet-list` |
| check who needs you / what finished | `fleet-inbox` — its footer also names worktrees whose PR merged and are safe to reclaim |
| a worker is done for good | `fleet-stop --reclaim <session>` — stops it AND removes its worktree when safe, or keeps it and says why. One call, not stop-then-remove: the worktree path is read from the live session, and a two-step teardown leaves a window for the session to come back |
| retire every finished worker at once | `fleet-clean --finished` — who is finished, what each frees, and why each other one stays; add `--go` to retire them one at a time. From the main checkout. A locked worktree stays, with its reason |
| a NEW task | `fleet-spawn <name> [--reuse <free worktree>] --kind <verify\|ci\|docs\|video\|build> [--role verifier\|gate] [--at <sha\|ref\|pr:N>] --prompt "<self-contained brief>"` — always a new session |
| the project's standing rules (added to every brief) | `fleet-project rules <project>` to read them; the owner changes them (`add`, `rm <n>`, `edit`). Never re-type them into a brief |
| a follow-up on the SAME PR (red CI, a review note) | `fleet-send <session> "<follow-up>"` — refused for a worker whose task already shipped; `--anyway` only for same-work follow-ups |
| **record what you heard** (you are the worker) | `fleet-ack "<one line of what you understood>" --from "<the decisions you are working from>"` |
| **ask** a session something (answer comes back) | `fleet-send --reply-to me <session> "<question>"` |
| **message your lead** (you are the worker) | `fleet-send master "<message>"` — arrives as a message FROM you, not a typed prompt |
| **ask the HUMAN to decide** (you are a lead) | `fleet-ledger ask`, the questions as JSON on stdin (a quoted heredoc, so a `why` with an apostrophe survives): `[{"question":"…","options":{"a":"…","b":"…"},"recommend":"a","why":"…"}]` — each question becomes a decision card on their list, answered with one tap on the phone or `/ledger answer #<id> <option>` in your pane, and the answer comes back to you as `Re your ledger item <id>: …`. `why` is what is being decided and what each option causes: plain words, their language, at most 120 words, no commit hashes. A bad one is refused back to you with the reason, so fix it and ask again |
| read a worker's output | `fleet-read <session> [n]` |
| **look at what was built** | `fleet-look.mjs <url \| file.html \| file.pdf>` — renders it and prints a PNG path; `Read` that path to actually see it. `--tree` for the accessibility tree |
| **have another model read your diff** | `fleet-review` — runs the reviewing CLI's own non-interactive review. Defaults to uncommitted changes, else this branch against the integration branch, and to an agent OTHER than yours. Exactly one of the three ships a review; the rest say so rather than faking one |
| **see a PR's review-gate record** | `fleet-review status <PR>` — every round, and whether a pass stands at the current head (exit 0) or not (exit 1). `fleet-review round <PR> --findings <file>` / `pass <PR>` / `stuck <PR> "<why>"` are the worker's half |
| **merge several reviewed PRs through ONE CI run** (you are the lead) | `fleet-batch <pr> <pr> …` — a dry run: who qualifies and why not. `--go` starts it and returns; watch its draft PR in the background, then `fleet-batch step <id>` merges, re-runs or splits. Holds and the review gate count as for any merge. Add `--admin` to a step only when the human said so |
| **put a reviewed PR in the merge line** (when `merge-line` is on for the project) | `fleet-batch add <pr>` — then nothing more to step: the line tests what waits together, merges it, or sends back the one that is red. `fleet-batch line` says what waits, what is tested and what came back and why; `fleet-batch out <pr>` takes one out. With the review gate on a worker adds its own; with it off, you do |
| **photograph a flow for a human to approve** *(experimental — off unless `fleet-experimental enable shots`)* | `fleet-shots --flow <f.json>` — walks the steps, shoots each one, records the REQUESTS it made, and writes a folder whose `index.html` opens with no server. A 404 behind a page that looks right is the thing this catches and a screenshot cannot |
| reuse a free worktree | `fleet-spawn <name> --reuse <worktree> [--prompt "…"]` |
| recycle a worktree onto a new branch | `fleet-spawn <name> --reuse <wt> --branch <new> --from <base>` |
| new worker (only if none free) | `fleet-spawn <name> [--branch b] [--from ref] [--new] [--prompt "…"]` |
| unblock a stuck worker | `fleet-answer <session> "<keys>"` |
| park / resume (cost) | `fleet-pause <session>` / `fleet-resume <session>` |
| what a session runs on, and where that came from | `fleet-model <session>` (MCP `fleet_model`, no model) |
| move a RUNNING session to another model, keeping its conversation | `fleet-model <session> <opus\|sonnet\|haiku>` (MCP `fleet_model`) — waits until it is free, and pins it |
| stop a worker for good (or a dead orphan) | `fleet-stop <session>` |

**Pick the model by the KIND of task.** `fleet-spawn --kind <verify|ci|docs|video|build>`
(MCP: `kind`) starts the worker on the model the project maps that kind to. Verify, CI,
docs and video are the cheap kinds: reading a diff, watching a pipeline, writing docs or
assembling a video does not need the model a build does. On one busy fleet every worker
ran on the account default, and one verifier alone was 4.6% of the spend. The map is
opt-in per project and a model choice is the owner's, so set it when they ask
(`fleet-project set <project> model-verify sonnet`; `fleet-project get <project>` shows
it). A kind with no entry starts on the
account default, the same as no `--kind`, so pass `--kind` anyway: it is recorded, and
`fleet-worktrees` shows it as `[verify]` in ASKED. An explicit `--model opus` always wins.

**Move a running session when its work changes phase.** `fleet-model <session> <model>` (MCP
`fleet_model`) switches a Claude session that is already running, keeps its conversation, and
pins the model so a wake or a restart starts on it too. Move it **down** (`sonnet`, `haiku`)
when what is left is lists, lookups and formatting: a summary, a table, a changelog, a status
read-out. Move it **up** (`opus`) for anything graded, sworn or high-stakes: an exam answer, a
legal form, an irreversible migration, a review whose verdict others will act on. **Say which
model and why** in the message that moves it, so the owner can disagree cheaply. A switch
re-reads the whole conversation on the new model, so do it at a change of phase, not every turn.
It waits until the session is free, so it never cuts a turn. It refuses a session on another
agent. `fleet-model <session>` reports what it runs on and where that came from: the session's
pin, the project's default (`fleet-project set <project> model <m>`, never master's), or the
profile default.
`fleet-spawn` records each worker's task in a manifest, so `fleet-worktrees`
shows *what each worktree is for* — that's how you rebuild your map after a restart
instead of guessing. `--from` bases the branch on your **local** ref (use
`--from HEAD` for the current one) and only falls back to the remote tip if local
is *behind* — so a worker never misses your just-committed, unpushed work. A fresh
worktree also gets the main checkout's `node_modules` symlinked in, so workers can
actually run lint/typecheck/tests.

## Asking for a visual verification

`fleet-shots` is **experimental**: off on a new install, and while it is off every subcommand
refuses and says `fleet-experimental enable shots`. Check `fleet-experimental list` before you
brief a worker with it. When it is on, `fleet-shots` is how a worker hands back something
you can LOOK at instead of a claim. The brief below is the one that works; the parts that
look fussy are each a failure that already happened once.

```
When you're done, produce a visual verification:

1. Write a flow.json for the path a REAL USER walks through what you changed — 3-6 steps,
   not a tour of the app.
   { "base": "http://localhost:<your slot's web port>",
     "viewport": { "width": 1280, "height": 900 },
     "steps": [ { "name": "<plain english>", "goto": "/path", "expect": "<text on screen>" },
                { "name": "...", "click": "<css>", "wait": 1500, "expect": "..." },
                { "name": "...", "fill": {"<css>": "value"}, "settle": 800 } ] }
2. ONLY routes and selectors you have verified in the source. Do not invent a path, a
   selector or a token. If a step needs a fixture you don't have, drop it and say so.
3. It must be YOUR worktree's stack. If another worktree's is up on a different port, do
   not point at it. If nothing is running for your slot, say so and stop.
4. Run it and let the output path DEFAULT — do not pass --out:  fleet-shots --flow flow.json
   Keep flow.json out of git.
5. Do NOT call the task done until this exits zero:  fleet-shots --check <the folder>
6. Report the folder and quote the full output. Say what you OBSERVED. If nothing was
   flagged, say so explicitly.
```

Then review it in the phone app's **Reviews** screen (on Projects, or `<origin>/#reviews`):
one card per branch, the run's video with a chapter per step, and approve / reject — or, for
a run of stills, ok / problem / skip per step. `fleet-shots serve` is retired; it prints where
the screen lives. `fleet-shots verdict <run>` still reads the verdict in a terminal.

**Why each line is there:**

- **Let `--out` default (4).** The run defaults to `$CLAUDE_FLEET_DIR/shots`, which is
  where the Reviews screen reads, so they meet with no paths passed. The first real run went to
  the worker's own scratchpad and simply did not appear in the reviewer's list.
- **Its OWN stack (3).** A worker found a sibling worktree's stack live on another port and
  refused it, unprompted — screenshots of somebody else's branch look exactly like yours,
  and the provenance header would have recorded a truthful commit and base URL while a
  different branch answered. That is the one failure a header cannot catch.
- **Verified selectors (2).** Two of the five selectors in that run did not grep literally
  (a `data-testid` built from a template literal, a placeholder with a real `…`). An invented
  selector produces a step that photographs an unchanged screen.
- **`--check` before done (5).** Unreviewed fails exactly as rejected does, so the task
  cannot close until a human has looked. On a recorded flow the owner's approve is the
  reviewer's decision and passes whatever the run flagged; each flag is still printed, as
  accepted by the approve (or with his note), so the record keeps it. On a per-step run a
  flag the RUN raised still needs a one-line reason to clear.
- **PROFILES DO NOT SHARE A SHOTS FOLDER.** `CLAUDE_FLEET_DIR` is `<config>/fleet`, so a
  `personal` worker's runs land under `~/.claude-personal` and a server started from a
  `work` session will not see them. Run `serve` from the same profile, or pass `--dir`.

## Rules

- **A new task is a new session.** Never hand a finished worker a second task; retire it
  with `fleet-stop --reclaim` and `fleet-spawn` the next one (`--reuse <worktree>` keeps
  the folder, never the conversation).
- **Don't re-type the project's rules into a brief.** `fleet-spawn` adds the project's standing
  rules (`fleet-project rules <project>`) under every brief it sends. Put only the ask in the
  brief. If a rule belongs on every brief, ask the owner to add it there.
- **Say the role and the commit.** `--role verifier` for a worker that checks and reports, and
  `--role gate` for one that runs checks: each adds its standing text and is recorded on the
  session. For a worker that must start from a particular commit (a PR under review, a fix on a
  known SHA), use `--at <sha|ref|pr:N>`. It refuses rather than starting a worker on the wrong
  tree.
- **Pick the model by kind.** `--kind verify|ci|docs|video` for the cheap work, `--kind
  build` for the code. Say which in every spawn. A running session moves with `fleet-model`:
  down for lists, lookups and formatting, up for graded, sworn or high-stakes reasoning, and
  you say which model and why.
- **Start a worker on the normal thinking level.** Give `--effort high` (MCP: `effort`) for money, sign-in, security, a bug nobody can explain or the design of something big, and `xhigh` only when high was not enough.
- **Never send `/effort` to a session**, because it changes the default for all of them.
- **Waiting on CI is one background watch, then end the turn.** Never a sleep or `until`
  loop, and never a new watch armed on each wake: every wake re-reads the whole context. On
  one fleet, workers ran 2,785 polling commands, and 25% of the spend was in turns woken by
  background-task notifications, mostly CI. If the brief's done-criterion is "PR open and
  CI triggered", the worker should not watch CI at all, so write it that way unless you
  need the result.
- **Look before you spawn.** `fleet-worktrees` first; reuse a FREE worktree's folder; only
  `--new` when none fit.
- **Stuck ≠ busy — reach for `fleet-answer`, not another `fleet-send`.** A worker
  that ignores a `fleet-send`, or shows `working` with no progress, is usually
  **blocked on a dialog** (a permission prompt, a "reached usage limit — retry?",
  a trust prompt). A prompt can't dismiss a dialog — send the keystroke:
  `fleet-answer <session> "2"` (a permission prompt is the exception: decline it, or
  take its dialog to the human — see above). (`fleet-inbox` flags these as `need-you`.) This is
  the single most common mis-step; when in doubt, `fleet-read`/`fleet-answer` to
  see and clear the dialog before sending more work.
- **A send to a busy worker is queued, not pasted in.** If it's `working`, `fleet-send`
  holds the prompt and the worker gets it as its own turn when the current one ends
  (the card shows `queued: N`); several queue in order — fine for a follow-up on its
  own PR, never for an unrelated task. `fleet-send --now` pastes it INTO the running
  turn instead — only for a deliberate interrupt ("stop", "instead"), because a prompt
  folded into a turn is read as a change of direction.
- **Prompts must be self-contained.** A sibling has its own context — paste the full
  brief (task, files/paths, done-criteria), not "the thing we discussed".
- **Give every brief its why**: `--why "<one line>"` (`why` on fleet_spawn / fleet_send) says what the work is for; the worker reads it, and your briefing keeps it beside the task after a compaction has dropped the reason.
- **A brief may start with a slash command.** `--prompt "/some-skill <the brief>"` runs that
  skill in the worker as if typed, with the rest as its arguments, so there is no need to
  reword it as "use the skill …". A brief that cannot be delivered is never silent:
  `fleet-send` exits 1 with the reason, and a deferred `fleet-spawn` brief that fails lands
  in your `fleet-inbox` as a `FAILED` row naming the worker and the error. Re-send it
  reworded. A literal leading `/` cannot be sent, `//` included.
- **Resolve the ambiguity BEFORE you dispatch, not after.** Run the ask against the eight
  axes — the UNIT (per line, per document, per policy) · PARITY with an existing surface ·
  REUSE rather than recreate · the GATE before advancing · COMPLETENESS of a list ·
  ELIGIBILITY and how a thing LEAVES · RETROACTIVITY to records that already exist · and
  for a rendered artifact, whether there is an existing one to match — and put the
  unanswered **material** ones to the human with `fleet-ledger ask` (below), not as a
  numbered list in the chat. Then put the answers in the brief. MEASURED: 36 of 163 screen-attributed corrections were requirements stated
  for the first time mid-flight, and 19 of those were already known to the human and simply
  not said. `fleet-spawn` warns when a brief has no done-criterion or reads as several
  deliverables — it never refuses, and the warning is not the point; the resolved decisions
  are.
- **You can't see a worker's screen.** Use `fleet-read` / `fleet-inbox` to observe,
  never assume.
- Only sessions in *your* fleet (same `CLAUDE_FLEET_SOCK`) are reachable.
- **A sub-lead's children report to it.** The master coordinates with the sub-lead for
  dispatch and retirement. It reviews the linked sub-lead's combined PR or each
  main-checkout sub-lead child's integration PR.

## Example

```bash
fleet-worktrees          # → "Free to reuse: api-3"
fleet-inbox              # → api-1 NEEDS YOU: reached usage limit — retry?
                         # → finished workers: api-2 (its PR #41 merged) → fleet-stop --reclaim api-2

# retire the finished worker; its next task goes to a NEW session, not to it
fleet-stop --reclaim api-2

# unblock the one that needs me
fleet-answer api-1 "2"

# a new session in the free worktree's folder, instead of making a new worktree
fleet-spawn fix-auth --reuse api-3 \
  --prompt "Fix the token refresh bug in src/auth/*. Brief: … Done when: auth tests pass."

# a genuinely new track (no free worktree fit) — off the fresh remote main
fleet-spawn notifications --from main --new \
  --prompt "Build the notification jobs. Brief: … Done when: …"

# shed an idle worker to protect the shared budget
fleet-pause api-2

# … later …
fleet-inbox              # who needs me now
fleet-read fix-auth 3    # check the one I care about
```
