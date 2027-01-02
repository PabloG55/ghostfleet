# Orchestration: a lead session driving workers

Split out of the README, which had grown to the point where the three reference sections
were 78% of it. This is one of them, unchanged apart from its links.

The keys and screens are in [SHORTCUTS.md](SHORTCUTS.md); the operational edges — adopting
hand-run sessions, the phone, notifications, profiles — are in
[OPERATIONS.md](OPERATIONS.md).

Because every session lives on the same tmux socket, a "lead"/**master** session can dispatch
work to siblings, watch them, unblock them, and manage cost — turning a fleet into
lead-and-workers (e.g. an `api` lead handing briefs to `api-1` / `api-2` worktrees). All of it
is callable from a session's Bash (or the `fleet_*` MCP tools).

**The lead's loop — look before you act.** Fleet state lives on disk (worktrees + a manifest of
what each was spun up for), not in the lead's head, so it *reads* the state instead of guessing —
which is what keeps a long-running or restarted lead from getting lost:

1. **`fleet-worktrees`** + **`fleet-inbox`** — what exists / what's free, and who needs you.
2. **A new task is a new session.** A worker that finished a task is retired —
   `fleet-stop --reclaim <session>` — and never handed the next one: its context is full of the
   last task, and an unrelated brief gets worked through all of it. `fleet-send` refuses a brief
   to a worker whose task shipped (PR merged, or clean and even with the integration branch after
   a `DONE`) unless you pass `--anyway`; a follow-up on the same, still-OPEN PR is never refused.
3. **Reuse a free worktree's folder** before creating one — `fleet-spawn` refuses to proliferate
   (it lists the free ones) unless you `--reuse <wt>` or `--new`. `--reuse` always starts a NEW
   conversation there, and refuses a worktree a session is still standing in.
4. **`fleet-answer`** to unblock a stuck worker; **`fleet-pause`** to shed cost.

| goal | command |
|------|---------|
| every worktree + which are **FREE** | `fleet-worktrees` — ASKED beside UNDERSTOOD |
| record what you heard (as a worker) | `fleet-ack "<one line>" --from "<decisions>"` |
| **where a project stands**, what it is, what was decided — any profile, any paired machine | `fleet-know <project>` (MCP `fleet_know`) — read it before reading files; `fleet-know waiting` for everything on the owner |
| **standing rules**, and closing what stopped being true | `fleet-know rule add\|list\|close\|accept`, `fleet-know decide … --supersedes <id>`, `fleet-know fact <project> <key> <value>` (MCP `fleet_know`: `rules`, `fact`) — a worker's rule is a proposal until a lead accepts it |
| **something said in other words**: the memory, or a folder of notes, by meaning | `fleet-know find <words>` falls back to meaning when the words are thin; `fleet-know find --semantic <words>` (MCP `fleet_know`: `find`, `semantic: true`); `fleet-find <folder> <query>` for markdown. Local and optional: `fleet-find --install` |
| **what happened to a project**, in order, with who said what | `fleet-know history <project> [--since <date>] [--until <date>]` (MCP `fleet_know`: `history`, `since`, `until`) |
| live sessions + status | `fleet-list` |
| who needs you / what **finished** (drains since last look) | `fleet-inbox` — also names finished workers to `fleet-stop --reclaim` |
| a queued prompt a dead drain left **stranded** (listed by `fleet-inbox`) | `fleet-send --requeue <session> <id>` or `--discard <session> <id>` — the owner's call |
| a **new task** — always a new session | `fleet-spawn <name> [--reuse <wt>] --prompt "…"` |
| a follow-up on the **same PR** (red CI, a review note) | `fleet-send <session> "…"` — refused for a worker whose task shipped; `--anyway` for same-work follow-ups only |
| **ask** one and get the answer back | `fleet-send --reply-to me <session> "…"` |
| read a worker's last N messages | `fleet-read <session> [n]` |
| a new session in a free worktree's folder | `fleet-spawn <name> --reuse <wt> --prompt "…"` |
| **recycle** a worktree onto a fresh branch | `fleet-spawn <name> --reuse <wt> --branch <new> --from main` |
| new worktree (only if none free) | `fleet-spawn <name> [--branch b] [--from ref] --new --prompt "…"` |
| unblock a worker stuck on a dialog | `fleet-answer <session> "2"` |
| park / resume a worker (cost) | `fleet-pause <session>` · `fleet-resume <session>` |
| what a session **runs on**, and where that came from | `fleet-model <session>` |
| start a worker on a higher **thinking level** | `fleet-spawn <name> --effort high` (MCP `effort`), never `/effort` in a session, which changes the default for all; [details](OPERATIONS.md#a-thinking-level-for-one-session) |
| move a **running** session to another model, keeping its conversation | `fleet-model <session> sonnet` (MCP `fleet_model`) — say which model and why; [details](#moving-a-running-session-to-another-model) |
| move a **running** session to another **agent** (claude ⇄ codex), with its thread | `fleet-model <session> codex[:<model>] [--message "…"]` (MCP `fleet_model`) — back with `claude`; [details](#moving-a-running-session-to-another-agent-with-its-thread) |
| read what a handoff **left out** | `fleet-handoff read <session> [--agent a] --from N --to M` (MCP `fleet_history`) · `fleet-handoff list <session>` |
| **rename** a worker + move its worktree | `fleet-rename <session> <new-name>` |
| **retire** a finished worker and its worktree | `fleet-stop --reclaim <session>` — removes the tree when safe (a squash-merged PR on a clean tree is), else keeps it and says why |
| **stop** a worker for good (or a dead orphan) | `fleet-stop <session>` |
| what a stopped worker still **owed** | `fleet-ledger` — both stops hand its open, waiting and not-done ledger items to you, labelled `[<worker>]`; finish, re-dispatch or drop each |
| the checkout's **dev-stack slot** | `fleet-slot of <path>` · `fleet-slot list` |
| the **next migration** (or any numbered sequence), one per worktree | `fleet-seq claim <seq>` · `fleet-seq show`; [details](#sequence-numbers--the-next-migration-to-exactly-one-worktree) |
| what a session **left running** (ports, containers, simulators), and how each was tied to it | `fleet-ports` · `fleet-ports -s <socket> <session>` — read only; `--cached` prints the governor's last scan (every 5 minutes) without starting one. A session's **Details** on the web client shows the same, and a done or asleep session that still holds something is flagged there ("Ready — still listening on :5173", in its header chip's word) and nowhere on a card |
| **stop one thing** a session left | `fleet-ports stop :5173` · `fleet-ports stop <pid>` · `fleet-ports stop <container>` · `fleet-ports stop <simulator UDID or name>` — one item, never a pattern: TERM to the pid the scan captured after re-reading its start time and command, `docker stop <id>`, or `xcrun simctl shutdown <udid>`. Exit 0 stopped, 1 still running, 3 refused. `fleet-ports stop --kill <pid>` only after a TERM from here left that same process running. Refused: another profile's, the work profile's, an agent's own socket, and anything not tied to a session or project of this profile. Nothing is restarted. Details on the desktop at localhost offers the same per row, behind a modal; the phone and a paired host never can |
| run a **heavy job** (a suite, a gate, a dev server) without overloading the machine | `fleet-lease suite -- ./test/run.sh` · kinds `suite` (or `gate`), `dev`, `port`, `db` — waits its turn and says why on stderr; [details](#leases--a-heavy-job-waits-its-turn) |
| who **holds** a lease, who **waits**, and the machine's load | `fleet-lease list` |
| test **several reviewed PRs in one CI run** and merge them when it is green | `fleet-batch <pr> <pr> …` (a dry run) · `--go` · `fleet-batch step <id>`; [details](#batched-prs--several-reviewed-prs-through-one-ci-run) |
| put reviewed PRs **in a line** that tests and merges them together | `fleet-batch add <pr>` · `fleet-batch line` · `fleet-batch out <pr>` · `fleet-batch tick`; [details](#the-merge-line--reviewed-prs-wait-and-go-in-together) |

### Nested leads — a worker can run its own workers

A worker whose task wants a team is a **sub-lead**: a lead for its children and a worker to
its master. `fleet-spawn` run from a worker's worktree makes a **child of that session** —
before, it refused there, so a worker that wanted helpers either used subagents the fleet
cannot see or spawned from the main checkout, which made its children flat siblings of the
top lead: their events went to a master that had not asked for them, and nothing tied them
to the lead they belonged to.

```
master (main checkout)
├── docs-pass              a plain worker
└── api-fix                a sub-lead, branch feat/api-fix
    ├── api-fix-tests      branched from feat/api-fix, PR → feat/api-fix
    └── api-fix-docs       branched from feat/api-fix, PR → feat/api-fix
```

- **Branches.** A child is cut from the sub-lead's branch and PRs into it. The sub-lead
  merges its children's PRs and opens the one PR to the integration branch. That merge is
  allowed with *workers can merge* off — the guard checks that the PR's base is the
  sub-lead's own branch and its head is one of its children's branches — while the
  sub-lead's own PR upward is merged by its master like any worker's. A session-level
  `workers-merge-off` still vetoes it.
- **Same fleet, tagged.** Children are ordinary sessions on the same socket;
  `<fleet dir>/<sock>.<child>.parent` names the sub-lead. `fleet-rename` carries the tag
  both ways (a renamed child keeps its parent, a renamed sub-lead keeps its children) and
  `fleet-stop` clears it.
- **Events.** A child's `done` / `need-you` go to `<sock>.<sub-lead>.inbox` — what
  `fleet-inbox` shows when the sub-lead runs it — and wake the sub-lead. Whether it wakes
  is decided most-specific-first: the child's own setting, then the sub-lead's, then the
  project's off switch, and with none of them set it wakes (a sub-lead spawned its workers
  to wait for them). So a project switched off still wakes a sub-lead whose sessions are
  switched on; the project switch keeps silencing master exactly as before. The one
  statement of the table is the PRECEDENCE comment in `hooks/fleet-event.sh`. The
  top master sees only the rollup on the sub-lead's card, and `fleet-digest` lists children
  as `project/sub-lead/child`. A tag whose sub-lead is gone hands the child back to master.
- **Screens.** The sub-lead's card wears its **team's** state: the busiest of itself and
  everything under it, need-you over working over the lead's own status, so a lead idle at
  its prompt with a worker mid-turn draws `◆ working` and not a green `✓ ready`. The age slot
  keeps the lead's own state (`lead ✓ 2m ago`), and the third line counts the team —
  `1 of 2 working · 0 need you` on the desk, `2 workers · 1 working · 0 need you` on the
  phone (the rollup takes the message line; 28 columns cannot hold both). ⏎ opens its **sub-grid** — the
  sub-lead first, then only its children; `` ` `` goes back up. The phone is the same: a tap
  on the card opens the sub-grid, back comes up (`/api/grid?sub=`, `fleet-grid.mjs --json --sub`).
- **Two levels, exactly.** A child cannot spawn (`fleet-spawn` refuses and says
  "sub-worker"). The subagent guard follows the same line: a sub-worker's subagents are its
  own business, while a top-level worker is redirected to `fleet-spawn` like a lead.
- **Stopping a sub-lead asks.** `fleet-stop <sub-lead>` refuses and names its children;
  `fleet-stop --children [--reclaim] <sub-lead>` stops and reclaims each child through
  fleet-clean's squash-aware gates, then the sub-lead. The grid's `x` and the phone's
  long-press ask the same question with the worker count in it.

### Moving a running session to another model

Every session starts on the profile default, and that is the most expensive model. A new worker
can be started on another one (`fleet-spawn --model`, or `--kind` with the project's map), but a
session that is already running could only be moved by hand, with `fleet-send <s> "/model
sonnet"`. That keeps the conversation. It also does two things nobody asked for: Claude Code saves
the model as the **profile's** default, so every later session of that profile starts on it, and
the choice is lost the next time the session sleeps or restarts.

`fleet-model` does the same switch and undoes both side effects:

```bash
fleet-model docs-pass                # what it runs on now, and what it starts on next
fleet-model docs-pass haiku          # move it, keep the conversation, pin it there
fleet-model docs-pass --unpin        # the next start goes back to the project / profile default
fleet-project set acme-api model sonnet   # the project's default (never master's)
fleet-project set acme-api model default  # drop it
```

What a switch does, in order:

1. **A bare model is Claude only.** A model name means nothing to another CLI, so a session on
   any other agent is refused. To move a session to another agent, name the agent:
   `fleet-model <session> codex[:<model>]` ([below](#moving-a-running-session-to-another-agent-with-its-thread)).
2. **It waits until the session is free.** That means not busy, not on a dialog, idle three
   samples in a row (the same check `lib/agent-switch.sh` uses), *and* nothing in its
   `fleet-send` queue. An idle session with a backlog takes the backlog first, so a `/model`
   sent then would land behind work nobody connected it to. An idle session is moved while you
   wait, for up to a minute. A busy one is moved when its turn ends: `fleet-model` returns at
   once and `fleet-model <session>` shows the result later. `--wait` blocks until it is done.
3. **It sends `/model <m>` through `fleet-send`.** That is the mod's command channel when the mod
   is current, and a pane paste when it is not. With a warm prompt cache, Claude Code asks
   *"Switch model? … 1. Yes, switch to …"*. The request was the answer, so `fleet-model` presses
   `1` on that exact dialog and nothing else.
4. **It reads the result back from the transcript.** Success is `Set model to …`. A decline
   (`Kept model as …`) or a bad name (`Unable to validate model …`) is a failure, and nothing is
   pinned.
5. **It puts the profile's `settings.json` back, but only when its own switch is the whole
   change.** It takes a snapshot before the switch. If only the `model` key moved, and it moved to
   the model this switch asked for, the snapshot's exact bytes are written back in place, so a
   symlink stays a symlink. Anything else is left as it is, with a warning that names what
   changed: another key edited in the same window, or the key now holding a model this switch did
   not set. The version it replaced is kept as `<fleet dir>/<sock>.<session>.settings-backup.json`.
   A running session does not follow that key, so the restore never moves the session back.
6. **It pins the session** at `<fleet dir>/<sock>.<session>.model`. `agent-here` reads the pin at
   every start: a new session, `fleet-restart`, a hibernate wake and a reopen. A session that is
   not running (asleep, or exited) is only pinned, and wakes on that model.

**What a session starts on**, highest first:

| source | set by |
|--------|--------|
| the session's pin | `fleet-model <session> <m>` — the only way master moves — and `fleet-spawn --model` / `--kind`, which writes one so a worker wakes on the model it was given |
| `CLAUDE_FLEET_MODEL` in its environment | a session started before pins existed |
| the project's default — **never master's** | `fleet-project set <project> model <m>`, or the MODEL column on the grid's `,` page and the phone's project settings |
| the profile default | Claude Code's own `settings.json` |

There is no all-projects default, for the same reason the kind map has none. `fleet-list`
shows a MODEL column: what the session's last reply came from, or what it was started on when it
has not replied since, or what an asleep session will start on. It shows `?` when the two
sources disagree or neither is there.

**When to move one.** Move a session **down** when what is left is lists, lookups and
formatting: a summary, a table, a changelog, a status read-out. Move it **up** for anything
graded, sworn or high-stakes: an exam answer, a legal form, an irreversible migration, a review
whose verdict others will act on. A switch re-reads the whole conversation on the new model, so
it is worth doing at a change of phase, not every turn. A lead says which model and why, in the
same message that moves it.

### Moving a running session to another agent, with its thread

`fleet-model <session> codex` moves a running session to codex, and `fleet-model <session>
claude` moves it back. Add `:<model>` to choose the model (`codex:gpt-6.2-sol`); `fleet-model
--models` lists what each agent offers. The session keeps its name, slot, worktree and branch:
only the agent process is replaced. A master's project keeps its AGENT setting for the next
master (`fleet-project agent` changes that).

```bash
fleet-model master codex --message "Carry on with the invoice export"
fleet-model master                                    # its agent, its conversation per agent, the last handoff
fleet-handoff list master                             # every handoff it was given, and where each is kept
fleet-handoff read master --agent claude --from 2 --to 14   # items a handoff left out
```

The same switch is the session page's **Switch agent** sheet on the web client, and the MCP tool
`fleet_model` (`model: "codex"`, with an optional `message`).

What the incoming agent is handed:

- **The thread, not a summary.** No model call is made. A conversation that fits the budget goes
  over intact. A longer one keeps whole items in this order until the budget is spent: the latest
  request, the latest reply, the first request, then the rest newest first. An item is a request,
  a reply, a command with its exit code and output, or a set of file changes, which go over as
  paths. An interrupted turn keeps its partial reply.
- **A budget.** It is 16,000 tokens by default, and `CLAUDE_FLEET_HANDOFF_TOKENS` sets it
  (1,024–64,000). A token is counted as 4 bytes, and the slice is never more than 64 KB.
- **What was left out, by number.** The preamble names the ranges (`claude#2–14, #17`) and says
  how to read them. That is the `fleet_history` MCP tool, or `fleet-handoff read`, by item range,
  across every agent the session ran.
- **Never copied:** reasoning, raw tool-call state (call ids and inputs), and attachments. An
  attachment is named where it was: `[attachment not copied: image (image/png)]`. The fleet's
  memory blocks stay behind too: the SessionStart briefing, recall lines and ledger lines. The
  incoming agent gets its own briefing from its own SessionStart.
- **The owner's message, verbatim.** It comes after the thread, outside the budget, and is never
  trimmed.

**How it is delivered.** Codex 0.170 and later takes the thread as native history: a
short-lived `codex app-server` injects the items into a thread (`thread/inject_items`), codex is
resumed on that thread, and only the end-of-thread line and the message are typed. Every other
agent, claude included, is given the thread as its first prompt. `--append-system-prompt` was
measured and is ignored on `--resume`, which is the path every switch back takes.

**Coming back.** An agent the session already ran is resumed on its own conversation, by the id
recorded when it was left, and is handed only what happened since. Items it handed over itself
are never sliced a second time.

Every handoff is kept as a record under `<fleet dir>/handoffs/<sock>.<session>/` and written to
the fleet's memory as a `handoff` event (from, to, bytes, items kept and left out). A switch asked
mid-turn waits for the turn to end, like any agent switch. Nothing switches agents on its own, a
usage limit included. A switch does not check the incoming agent's usage either: a codex at its
limit takes the thread and answers with its limit message, which a switch back hands to Claude as
an error item.

### The review gate — no merge without an independent review

`fleet-project set <project> review-gate on` (or the grid's `,` page) makes every PR in that
project pass a code review by another model before **anyone** may merge it, the lead
included. OFF by default, and off means nothing changes: no clause, no `gh` call from the
guard, no new wording anywhere. It is the third boundary of the `workers-merge` /
`agents-approve` family — the same markers, the same `--session` override, most specific
wins — with the polarity reversed: it draws a line rather than lifting one, so a lead may
switch it **on**, and no session may switch it off or to `inherit`. Only a human does that,
at the terminal or on the grid.

```
worker                                   lead
──────                                   ────
push; open the PR
Agent(Explore, model sonnet):
  Skill code-review "medium <PR>"
  → FINDING <file>:<line> <summary>
    or NO FINDINGS
Write the answer to a file
fleet-review round <PR> --findings <f>
  CONTINUE → fix, push, review again
  PASS     → report READY ──────────────▶ inbox: "READY to merge — review passed at <sha>"
  STUCK    → stop; a need-you is filed ─▶ inbox: "review gate STUCK on PR #N …"
                                         fleet-review status <PR>    (exit 0 = passed at head)
                                         gh pr merge <PR> --match-head-commit <sha>
```

- **The reviewer** is an Explore subagent — read-only, and already allowed past the
  subagent guard — on the project's `review-model` (default `sonnet`), running the
  `code-review` skill at `review-level` (default `medium`; `ultra` is a billed cloud review
  and is refused as a value). It is given the PR number and nothing else: no summary of the
  change, no hint of what to look for, so its read is not anchored on the author's.
- **The record** is `<fleet dir>/<sock>.reviews/<owner>~<repo>~<n>.tsv`, one row per round:
  head sha, findings count and fingerprints, whether the round stalled, the verdict, the
  reviewer model and level. Only `fleet-review` writes it; a hand-written row is refused by
  the guard like any marker. An answer with neither a `FINDING` nor a `NO FINDINGS` line is
  refused rather than read as clean — a reviewer that could not run is no review.
- **The caps.** A round is **stalled** when the head did not move since the last round, or
  when every finding repeats the last round's (compared without line numbers, case,
  digits or punctuation, so a reworded repeat at a moved line still counts). After
  `review-stalled` stalled rounds (default 3) or `review-rounds` rounds in all (default 8)
  the series is **STUCK**: the worker stops and a `need-you` naming the open findings goes
  to its lead. A pass or a STUCK ends a series; the next round starts at 1.
- **The guard** (`hooks/fleet-guard.sh`) refuses a merge unless the LAST verdict recorded
  at the PR's **current** head is a pass — so a push after the review voids it. It catches
  `gh pr merge` in every spelling (`-R`, a quoted `--subject`, `--match-head-commit`, which
  must name that same head), the REST `pulls/N/merge`, and the GitHub MCP merge tool; it
  refuses `--auto` (it would land whatever head is there later) and a GraphQL merge (it
  cannot tell which PR). If GitHub cannot be asked for the head, it refuses rather than
  guess. **Whose setting:** the PR author's — the session whose branch is the PR's head in
  the manifest — so `--session docs-pass review-gate off` exempts that worker's PRs whoever
  merges them; a PR no session owns falls back to the merging session.
- **Every pass is pinned, gate or no gate.** The setting decides whether a review is
  *required*; it never makes an old one count. With it off, a PR with no pass on record
  merges exactly as before (the guard reads one glob and asks GitHub nothing), but a PR
  whose recorded pass is not at its current head is refused, and the refusal names both:
  `PR #12's review PASS saw <sha>, but the PR's head is now <sha>`. `--auto` is refused
  for such a PR too. And a round can say which commit the reviewer read: `--sha <sha>`, or
  a `HEAD <sha>` first line in the reviewer's answer (the contract asks the subagent for
  it). A round naming any other head is refused, with nothing recorded, so a push between
  the review and the record cannot pin a pass to commits nobody read.
- **READY is not DONE.** With the gate on, a worker's `done` row in the inbox says which it
  is: `READY to merge — review passed at <sha7> (PR #N)` when this session's newest record
  passed at its local head, `review STUCK on PR #N — needs you`, or `unreviewed — not ready
  to merge`. The gathered wake lists them the same way. The Stop hook reads only the local
  record — it never goes to the network — so the lead's `fleet-review status` is the check
  before a merge, and the guard is what holds it.
- **What it is not:** a sandbox. A merge from the GitHub web UI, a script outside a fleet
  session, or a token used by hand is not seen. Branch protection is the server's half.

### Batched PRs — several reviewed PRs through one CI run

Merging a queue of small PRs one at a time costs a CI round each, and two PRs that are green
apart can still break the base together. `fleet-batch` tests them as one: it merges them on a
throwaway branch, lets the project's own CI run on that, and merges each PR when it is green.

```
fleet-batch 11 12 13            a dry run: who qualifies, who does not and why, do they merge together
fleet-batch 11 12 13 --go       push batch/<id>, open a DRAFT PR for the CI, return
gh pr checks <draft> --watch    in the background: one wake when it ends
fleet-batch step <id>           the next move: merge, re-run, split, or "still running"
fleet-batch status [<id>]       read the checks once and say where it is; changes nothing
fleet-batch stop <id>           give it up for good: close what it opened, delete what it pushed
```

**Use it** when two or more reviewed PRs wait for the same branch, above all when they touch the
same area. **Not** for one PR (it has a CI run of its own, and the command says so), nor for one
that has to go in now: a red batch takes several rounds to name who broke it.

- **Who qualifies.** Open, not a draft, the same base as the first, no conflict, no failed check of
  its own, not held, and,
  where the [review gate](#the-review-gate--no-merge-without-an-independent-review) is on, a PASS
  at its present head. The rest are left out and named, and so is one that conflicts with an
  earlier one, with the files. It works in a temporary worktree, never in your checkout.
- **Who may run it.** Whoever may merge those PRs, by asking the same guard and not by a copy of
  its rules: for each PR, `hooks/fleet-guard.sh` is given the merge it would have judged, before
  anything is pushed and again before each merge. So a worker is refused unless "workers can
  merge" is on for it, a sub-lead gets its own children's PRs into its own branch, and a hold
  placed while the CI ran stops it. No answer from the guard is a refusal. A person at their own
  terminal is no worker; holds and the review gate count for them too.
- **`step`** does one thing and returns. It is safe to run twice, and after a crash: what is about
  to happen is written down first, in `<fleet dir>/batches/<id>.json`, and GitHub is asked whether
  it did.
- **Green** is every check the base requires, found by name, since a job that waits for others is
  not on GitHub until they end; where none is required, every check, with every workflow run
  ended. Then every head and the base are asked for again. A PR whose head moved was not tested:
  the whole batch is refused and nothing merged. A base that moved: the batch is tested again on
  the new tip. Otherwise each PR is squashed at the head that was tested, with its own title and
  body as the message. A refusal halfway stops there and says which are in; `step` goes on from
  it. At the end the base's tree is compared with the one that was tested.
- **Red**: the failed jobs are re-run once, and one that then passes is said to be flaky and blames
  nobody. Still red, the batch is split in halves until one PR is named. Two halves that are green
  apart are named as a clash: the pair, or both halves when they are bigger, without a guess at
  which. A base that is red on the same check is said instead, and nobody is blamed. Nothing of a
  red batch is merged by itself: a half that came out green has its own
  `fleet-batch step <id>-a`, which checks everything again.
- **Over is for good.** After `stop`, or after a head that moved refused the whole batch, no `step`
  merges any of it: not the batch, not a half that was green, not with `--admin`, and not if the head
  is put back. It says what had gone in before and how to start a new one.
- **What it leaves.** Nothing: the draft PRs are closed and their branches deleted, only those named
  `batch/<id>` and only while they are at what it pushed.

**What it does not do.**

- **It does not replace a check your branch protection wants on each PR.** GitHub looks at the PR's
  own head, so a PR whose own checks are red or still going reads `BLOCKED`, and `step` says so before
  the first merge instead of halfway. The batch saves those rounds only where your rights let you
  pass them: `fleet-batch step <id> --admin`, typed by you and never added by itself. It lifts
  GitHub's block and none of the checks above, **nor a check of the PR's own that has failed**: the
  batch proves the merged code, not the PR's title and body, which become the message on the base.
  Such a PR is left out at the start and refused before its merge, by name, until the check is mended
  or re-run. What `--admin` does go past is a check still going or never reported, and `step` says
  which, for each PR. A cancelled check counts as failed, so do not cancel a PR's own run to make
  room for the batch. Where a branch must also be up to date before it merges, only the first goes in
  without `--admin`.
- It needs a CI that runs on **draft** pull requests. One that skips them never reports, and
  `step` says that too.
- It does not review, and it does not tell you that nobody did where the gate is off, beyond one line.
- It does not see a clash the CI has no test for.

### The merge line — reviewed PRs wait, and go in together

A batch is named and stepped by somebody, and for an agent each step and each wait is a turn that reads
its whole conversation again. The moves need no judgment. So reviewed PRs can wait in a line instead, one
for each repository and base branch, and one command makes the line's next move.

```
fleet-project set <project> merge-line on     a setting of the project, OFF by default (or the grid's , page)
fleet-batch add 11 12                         into the line of their base branch, each at its head now
fleet-batch line                              what waits and since when, what is being tested, what was sent back and why
fleet-batch out 12                            take one out
fleet-batch tick                              one move for every line of this computer
```

**Nothing calls `tick` by itself yet.** It waits for no CI, so a timer may call it every minute. Two at
once make one move, and one that is killed is finished by the next.

- **The setting.** `merge-line on|off`, `merge-line-size` (4) and `merge-line-minutes` (30). A lead or a
  person sets them, never a session in a linked worktree. Off, `add` says how to turn it on and `tick`
  does nothing, also with a batch that was running.
- **Who adds.** `add` asks what the dry run of a batch asks and refuses in the same words. With the
  review gate on, a worker may add its own PR: a PASS at that head is asked for, and adding merges
  nothing. With the gate off, only the lead or a person adds.
- **When a batch starts.** When the line holds 4, or its oldest has waited 30 minutes. One batch at a
  time. A PR that is held, has lost its PASS, or that GitHub would block stays where it is and the
  others go without it. It counts for one start and then no more until that is settled.
- **Alone when its time is up**, a PR goes in by its own checks: merged at the head that was added, when
  every check the base requires is green there and it merges cleanly. Where nothing is required, every
  check it has must have passed and every run ended. With no check at all it waits, and `line` says so.
- **Merged** is asked of the same guard as any merge, as the lead of the project the line belongs to,
  before the first merge and again before each. What stops one PR stops that one. The others were not
  tested without it, so they go back to the front and are tested again. So do those of a batch in which
  a head moved. `--admin` is never used.
- **Sent back**, with the failed checks and the link to the run: the PR a red batch names, one that
  conflicts, one whose head moved after it was added, one that was closed, made a draft or pointed at
  another base. The others of a red batch keep their place in front, and the time they have waited.
  **Two that fail only together are both sent back**, each told about the other, and the line looks for
  them across the halves of a batch.
- **Waits for a person**: one that came back twice for a red check (a clash does not count), one that
  GitHub refused to merge twice, and any PR from a fork, which the line never fetches, tests or merges.
  No session adds the first of these again; a person does, from their own terminal.
- **The base is red on the same check**: nobody is sent back, the line waits until the base is mended, and
  says so once.
- **What comes out of `tick`** is one line of JSON on stdout for each PR that left: `what` is `merged`
  (with `commit`), `returned` or `person`, with `why`, `checks`, `runs`, `with` (the other of a clash) and
  `by` (who added it). A base that turned red is one more line, `base-red`, with no `pr`. What it says of
  its own work goes to stderr. A tick killed before it printed a record leaves it to the next.
- **It stands in a clone of its own**, `~/.local/share/ghostfleet/lines/<line>/clone`, made from the remote,
  with its worktrees beside it. `tick` never reads or writes the project's folder, which a background
  program may not be allowed to open (macOS, `~/Documents`). `add` runs in the checkout and takes the
  remote's address, the git identity and the credential helper from there. The push of the throwaway
  branch runs no hook: every head in it was already pushed by its owner.

### Dev-stack slots — one integer per checkout

Several checkouts of one repo each need their own local stack: an API port, a web port,
a database, a bucket. Picking those by hand per worktree is how two of them end up sharing
a database for a fortnight with nothing to notice.

`fleet-spawn` now hands every checkout one integer that **nothing else in the fleet
holds** — across every project *and* every profile — and puts it in the session's
environment as `CLAUDE_FLEET_SLOT`. Your repo derives the rest:

```bash
N=$(fleet-slot of "$PWD")       # 0 for the project's primary checkout
API_PORT=$((4000 + N))          # …and whatever else your stack needs
```

**ghostfleet allocates the number and nothing else.** It doesn't know what a port is,
which database you run, or what your stack is called — those formulas belong to the repo
that owns those names. That's what lets one allocator serve repos sharing no conventions.

**Slot 0 is the project's primary checkout** and is never allocated, so the checkout you
already work in keeps the ports it always had — adopting this changes nothing about a
machine that's already set up. "Primary" means the checkout the project is *registered*
at (the one `master` runs in), not "the first entry of `git worktree list`" — sibling
clones are each their own repo's first entry, and that test would hand `0` to all of them.

Claims are **idempotent by path**, so `--reuse` keeps its slot and therefore its
already-migrated database — which is what makes reuse cheaper than a fresh worktree
rather than merely tidier. `fleet-stop` releases; `fleet-clean` reclaims slots whose
checkout is gone by any route. `fleet-worktrees` shows the column.

**An empty answer is not zero.** `N=$(fleet-slot of "$PWD")` then `$((4000 + N))` yields
`4000` for a checkout nothing ever claimed — the primary's port, i.e. the exact silent
collision this removes, reintroduced at the commonest ad-hoc entry point (a plain `git
worktree add`). Boot scripts should call **`claim`**: it's idempotent, and it answers `0`
only for a registered primary.

**Pin the primary when the guess would be wrong.** `<root>/<name>`, else the first child
repo, else the root — fine for a project registered at its repo or at a container named
after it. It is wrong for a container holding several clones *and* unrelated products,
where the child-scan can hand slot 0 to a different product. Name it explicitly, one
`<project><TAB><path>` per line:

```
~/.config/ghostfleet/primaries
myrepo	/Users/me/work/myrepo
```

### Leases — a heavy job waits its turn

A machine shared by a fleet runs out before anyone decides it should. Leads took to writing
"only start if load < 15 and 25 GB free" into briefs, and each worker enforced it with its own
`ps | awk` loop. Wrap the job instead:

```bash
fleet-lease suite -- ./test/run.sh             # a suite or gate run: 2 at once by default
fleet-lease dev -- pnpm dev                    # a dev server: 6 at once
fleet-lease port -- ./serve.sh                 # $FLEET_LEASE_PORT is a port nothing else holds
fleet-lease db -- ./migrate.sh                 # $FLEET_LEASE_SLOT names the database
```

**One queue per kind, for the whole machine, first come first served.** A job at the front
starts when a slot is free and, for `suite` and `dev`, when the 1-minute load is under the
limit and enough memory is free. `port` and `db` are allocations and never wait on load.
Until then the job says on stderr what it is waiting for and its place in line:

```
fleet-lease: waiting for a suite lease — 2nd in line, behind `./test/run.sh` (worker-3 in acme-api, 4m)
fleet-lease: waiting for a suite lease — first in line; load 17.2 ≥ 15 (the machine's limit)
```

**The lease is the kernel's.** It is a `flock` held by a small sidecar tied to the job's
runner by a pipe, so it is freed however the runner exits, `kill -9` included. Nothing
checks liveness by reading the process table. If the runner is killed under its job, the
job's process group is stopped too, so it cannot keep loading the machine without a lease.

**The limits belong to the machine, not to the brief.** They live in
`~/.config/ghostfleet/leases.conf` and are read on every check, so an edit also applies to
jobs that are already waiting:

```
load-max 15      # default: the number of CPUs
free-gb 25       # default: a tenth of memory, at least 2
suite.max 2      # per kind; also dev.max, port.max, db.max
port.base 4700
hang-after 10m   # the watchdog's default
```

`--max`, `--load-max`, `--free-gb` and `--no-gate` change one job's limits. With `--no-wait`,
a job that cannot start at once exits 75 instead of queueing.

**The watchdog.** A leased job that prints nothing and uses less than one CPU-second for
`--hang-after` (default 10m) is reported in its lead's inbox as `HUNG`, with its command and
how long it has been idle. A sub-lead's worker reports to that sub-lead, the same way its
`done` does. Both signals are needed: a compile can be silent for minutes and still be
working, and a bare `wait` on a stuck child prints nothing and uses no CPU. The job is
killed only when it was started with `--kill-on-hang`, which exits 124, as `timeout(1)`
does.

The job runs in its own process group, and the interrupts and terminations sent to
`fleet-lease` are forwarded to that group. When the terminal is its stdin, the job gets
`/dev/null` instead, because a leased job is a batch job.

**A retired worktree takes its own jobs with it.** `fleet-clean`, and `fleet-stop --reclaim`
through it, stops what the worktree's leases still run before it removes the directory: TERM to
the job's process group, KILL after ten seconds (`CLAUDE_FLEET_REAP_GRACE`), then the lease is
free. A compose stack is stopped as well, by container id, when it was brought up from the
worktree after the lease was taken; its containers and volumes are kept. Each thing stopped or
left is printed with the reason, and a dry run lists what would stop.

What it will not signal keeps the worktree, and its lease: a recorded process it cannot confirm
is still the same one (its number may have been handed to another), another fleet's job, a job
the caller itself is running under. Nothing at all is stopped when the worktree is staying
anyway, because of unfinished work, somebody else standing in it, or another of its jobs still
waiting in line. Something running there with no lease is reported and left.

### Sequence numbers — the next migration, to exactly one worktree

Two workers that each need "the next migration" both take N+1. Each branch is green on its
own, and the second one to land collides. When the file names differ it doesn't even
conflict: only the number does. `fleet-seq` hands out a project's sequence numbers once,
fleet-wide:

```bash
N=$(fleet-seq claim migration)       # e.g. 0043; the same answer every time from this checkout
N2=$(fleet-seq next migration)       # a second one for the same branch
fleet-seq show                       # what the project declares, the base's highest, who holds what
```

**The project declares its sequences**, in a tracked `.ghostfleet/sequences`. Each line
gives a name, plus a pattern for where that sequence's numbers already live in the repo:

```
migration  db/migrations/{n}_*.sql
req-row    docs/requirements.md:REQ-{n}
```

A path with `{n}` reads file names; `<file>:<line pattern>` reads numbered rows out of a
file's contents. Optional `width=N start=N`. Without `width`, zero-padding follows what is
already there (`0042` gives `0043`). ghostfleet hardcodes no sequence. The file is read
from the integration branch, so every worktree agrees on it.

- **The next number** is the lowest one above everything the integration branch already
  uses (fetched first) that no worktree holds. A number released by a branch that never
  landed is free again. A number below the base is never handed out, so a merge can't be
  followed by an out-of-order migration.
- **One pool per repository**, keyed by the `origin` remote: linked worktrees and sibling
  clones of one repo share it. Claims are per checkout path, in `~/.config/ghostfleet/seq/`.
  The claim is `fleet-slot`'s atom: an exclusive create of `<n>`, so of two racers exactly
  one gets the number.
- **Released when the checkout is gone.** `fleet-clean` sweeps claims whose checkout no
  longer exists, and every removal goes through it (`fleet-stop --reclaim`, the grid's `x`,
  `fleet_worktree_remove`). A stop that keeps the worktree keeps its numbers, because its
  branch still uses them. `fleet-seq release <seq> <n>` gives one back early. A worktree
  can't release another's.

### `.ghostfleet/post-create` — the repo sets its own worktree up

A fresh worktree inherits no dependencies. ghostfleet symlinks the main checkout's
`node_modules` in, which is right for a single-package repo and **wrong for a pnpm
workspace**: the root `node_modules` links workspace packages by *relative* path, so a
symlinked tree resolves every workspace import from the symlink's real location — the
main checkout's source. Silent cross-tree contamination, and an install afterwards writes
straight through the symlink into that checkout.

So if a repo ships an executable `.ghostfleet/post-create`, `fleet-spawn` runs it in the
new worktree **instead of** symlinking (force it back with `CLAUDE_FLEET_LINK_NM=1`). It
runs after the slot is claimed, with `CLAUDE_FLEET_SLOT` and `CLAUDE_FLEET_WORKTREE` set,
so a hook can provision per-slot state as well as install. It is synchronous — the lead
waits — because the alternative is a worker whose first test run fails for a reason that
has nothing to do with its task. A failure is loud, not fatal.

The allocation is a directory of marker files (`~/.config/ghostfleet/slots/`) rather than
a table, because leads spawn concurrently and a read-modify-write over a shared free list
has nothing serialising it — two spawns would both take the lowest free number, which is
the collision this removes. There's no lock to reach for either (`flock(1)` isn't on
macOS), so creating the marker under `set -C` *is* the atom: it succeeds for exactly one
racer, and the directory listing is the free list.

```bash
fleet-worktrees                 # → "Free to reuse: api-3"
fleet-inbox                     # → api-1 DONE (feat/x) · api-2 NEEDS YOU: run tests?
fleet-answer api-2 "2"          # unblock the one waiting on a dialog — not a permission dialog:
                                # that one is refused and printed, for the human to approve
fleet-stop --reclaim api-1      # api-1's PR merged: retire it, never send it the next task
fleet-spawn fix-auth --reuse api-3 --branch feat/auth --from main \
  --prompt "Fix token refresh in src/auth/*. Done when auth tests pass."
fleet-read fix-auth 3           # check progress
```

The **inbox carries completion too**: a worker's turn ending shows as `DONE`, so
you learn when a brief is ready to review/merge without polling — and with
`CLAUDE_FLEET_NOTIFY_LEAD=1` the lead is **woken**, so it acts hands-off instead of polling at
all (see [Config](../README.md#config)): a `need-you` at once, and finished workers in one wake
once the fleet has been quiet for ten minutes ([When the lead is woken](OPERATIONS.md#when-the-lead-is-woken-and-when-it-waits)).

**`DONE` means nothing of its own is still running.** A worker never holds a turn open, so it
starts the suite in a background shell and ends its turn, then is re-invoked when the shell
exits, pushes, and ends a second one. Each turn end used to be a `DONE` and a wake: one worker
filed four in six minutes, and the lead was woken for each while no PR existed yet. Now a turn
that ends while a background job the worker started for this task is still running is filed
**`WAITING`** — `toolbox  WAITING  on its background job (Run the full suite) · …` — and wakes
nobody. The turn that ends with nothing left running is the `DONE`, and it wakes as before.
The hook reads it from two places, because neither is enough alone: the transcript says which
jobs the session started since the last prompt somebody sent it, and has not yet recorded the
end of, and `lsof`, or `/proc` on a Linux without it, says whether anything still holds a
job's output file open for writing (a job killed with its session never gets its end written).
With no transcript to read, the turn is a `DONE`, exactly as before; where neither `lsof` nor
`/proc` can say, it is a `DONE` whose row and wake name the job that may still be running. A job that never exits (a dev server) or dies with its session
still ends in a `DONE`: a watcher files it after 30 minutes (`CLAUDE_FLEET_WAIT_MAX`), or 90
seconds after the job is gone with no turn following it (`CLAUDE_FLEET_WAIT_GRACE`), and the
row says which. `fleet-inbox` hides a `WAITING` once its worker has a later row.

**A repeat `DONE` is not a second one.** A worker can still end two turns in a row with
nothing between them. A `DONE` is folded into the previous one (no row, no wake) when nobody
has sent the worker a prompt since, its words are the same, nothing was produced since (no
commit, no moved pushed branch, no PR command, no ledger item closed), and it falls inside the
fleet's wake window (`notify-quiet`, or the debounce when that is `0`). A review-gate change,
`unreviewed` to `READY to merge`, is different words, so it is always a row of its own.

A fresh worktree
gets the main checkout's `node_modules` symlinked in (workers can run
lint/typecheck/tests; opt out with `CLAUDE_FLEET_LINK_NM=0`), and `--from` bases a
branch on your **local** ref — falling back to the remote tip only when local is
*behind* — so a worker never misses just-committed, unpushed work.

**Asking, not just dispatching.** A plain send is one-way: the target works, its turn ends, and
that `done` goes to **its own** fleet's master — so a question sent to another project looked
ignored no matter how long you waited. A session that sends to another project's master without it
is told on stderr (and in `fleet_send`'s answer) that no answer will come back. `--reply-to me`
(MCP: `reply_to: true`) makes it a conversation, and the answer comes back two ways:

```bash
fleet-send -s cf-acme-api --reply-to me master "Does your /invoices endpoint dedupe by externalId?"
# → arrives in your session as a message from acme-api/master, even mid-turn
# …or, if it couldn't reach you, without polling:
fleet-inbox        # → 14:05  acme-api/master  ANSWERED  yes — same externalId returns deduped:true…
fleet-read -s cf-acme-api master 3      # the full reply
```

Every fleet session is **named `<project>/<session>`** for Claude Code's cross-session messaging
(`claude-here` passes `--name`; the derived default was the bare directory name, which nothing could
address), so the target is asked to answer you *directly* with `SendMessage`. That lands in your
session whatever you are doing — the case the relay below is worst at.

The **turn-end relay is the fallback**, and it's the reason `--reply-to` still leaves an address
next to the target: it covers an asker that isn't an addressable peer (a session started before
this, or renamed since), a **codex/opencode** target that has no such tool, and a turn that dies
before it gets there. The target is told to do both, so ending its turn is still an answer. Only
the turn your prompt actually starts answers (a prompt that queued behind a running turn doesn't
answer with that turn's work), a mid-request permission block reaches you too as `ASKS`, and one
request gets exactly one answer — a delivery the fleet can *prove* landed suppresses the row, so
you never read the same answer twice.

These are also exposed as **MCP tools** (`fleet_list` / `_send` / `_read` / `_spawn` /
`_worktrees` / `_inbox` / `_answer` / `_pause` / `_resume` / `_rename` / `_stop`) via a
dependency-free server (`mcp/fleet-mcp.mjs`), which `install.sh` serves to each profile's sessions
from one shared daemon (`fleet-mcp`, docs/OPERATIONS.md) and registers as stdio for the other CLIs.
The installed **`ghostfleet-orchestrate` skill** teaches a lead the loop above — a new task is a new
session, reuse a folder before spawning, pull the inbox instead of polling every sibling, unblock with `fleet-answer`, mind the
shared budget — so you can just say *"work on a worktree to fix X"* and it reuses a free one. Each
session knows its fleet via `CLAUDE_FLEET_SOCK`; prompts must be self-contained (siblings don't
share your context). Another **project's** fleet is reachable too — `-s <socket>` from a shell, or
`project: "<name>"` on any of the MCP tools (`fleet_projects` lists the names). That includes
**starting a worker in another project**: `fleet_spawn` and `fleet_worktrees` are the two that
find the repo from the directory they run in rather than from a socket, so `project` puts them in
that project's checkout — the new worker lands on its fleet, on its branch, with its default
agent, without the lead needing to know where any of that lives.

**Budget.** One account funds the whole fleet, so wide fan-out drains it N× faster and everyone
stalls at the ceiling together. A **governor** (a dumb non-Claude loop, auto-started per fleet)
parks the newest workers as usage nears the ceiling and resumes them when the window resets; those
events show up in `fleet-inbox`. Opt out with `CLAUDE_FLEET_GOVERNOR=off`, watch-only with `=dry`.

### The other machine — `<project>@<machine>`

With two machines paired (`fleet-serve pair`, [mobile.md](mobile.md#several-machines-one-app-fleet-serve-pair)),
a lead on one can work the other. Eight MCP tools take an address in `project`, the same
`<name>@<machine>` the phone's screens use. A bare name always means this machine, so every call
that worked before pairing means exactly what it did.

**This is the only way to the other machine.** Claude Code's own `SendMessage` and `ListAgents`
see the Claude sessions on the machine they run on and nothing else, so a session that looks for
the other machine's sessions there finds none and concludes they are unreachable. On a paired
machine the fleet's PreToolUse guard puts a line beside each of those calls naming the address and
the tools below. It never refuses them: `SendMessage` is how a local asker gets its answer. A tool
call that finds no such project, or no such session, on this machine says the same thing when the
machine is paired.

| tool | across | needs the switch |
|---|---|---|
| `fleet_projects` | one merged list, a `MACHINE` column, the other machine's rows as `<name>@<machine>` | no |
| `fleet_list`, `fleet_read` | that machine's fleet and conversations | no |
| `fleet_inbox` | that machine's new items, **read without marking them seen**, so its own lead still gets them | no |
| `fleet_send`, `fleet_interrupt` | to a session there; with `reply_to`, its answer comes back to the session that asked | yes |
| `fleet_send_file` | a file from this machine, stored there, and the session told its path; with `open`, also opened on that machine's screen (below) | yes |
| `fleet_spawn` | a new worker in a project that machine registers and shares, in a new worktree of its own checkout | yes |

A worked example. A lead in `acme-api` on the laptop needs the `toolbox` fleet on the vm:

```
fleet_projects                                                  # … toolbox@vm  vm  work  cf-toolbox  2 …
fleet_read  { project: "toolbox@vm", session: "search-index" }  # on vm (toolbox@vm): …its last message
fleet_send  { project: "toolbox@vm", session: "search-index",
              prompt: "rebuild the index with the new tokenizer", why: "acme-api search ranks stale docs" }
# → error: vm has sessions from this machine switched off: they may read there, not act. Nothing
#   ran. To allow it, type this ON vm (the other machine, not here): fleet-serve pair --agents on laptop
```

The refusal used to end "run on 'vm' (this machine)": written on the vm and read on the laptop,
where "this machine" is the one place the command does nothing. It now names the machine to type
it on and says it is not the reader's.

and once the owner has run that line **on the vm**:

```
fleet_send  { project: "toolbox@vm", session: "search-index", prompt: "…", why: "…" }   # on vm (toolbox@vm): …
fleet_spawn { project: "toolbox@vm", name: "cli-flags", prompt: "…", why: "…" }          # a worker on the vm
fleet_inbox { project: "toolbox@vm" }                                                    # its done, when it lands
```

**The switch is off until the machine being acted on says otherwise.** `fleet-serve pair --agents
on|off [<machine>]`, run on that machine, names the pairing whose sessions may act there (the
machine can be left out when there is only one pairing). It is one switch per direction: the vm
letting the laptop's sessions act says nothing about the laptop letting the vm's. `fleet-serve
pairs` shows it as `act` or `read`. Reads never need it. A refusal names the switch, the machine
and the command, never a bare 403. The same switch lets the laptop's sessions have a
file that is on the vm when the person names it to them (below), and the laptop's Settings turn on a
connected app's sign-in switch on the vm, with a passkey touched for it on the laptop
(docs/CONNECT.md §11); no session's tools can reach that one.

**A file crosses too, up to 6 MB.** `fleet_send_file { project: "toolbox@vm", session:
"search-index", path: "/abs/path/report.xlsx", prompt: "check the totals in this" }`, or from a
shell `fleet-send-file toolbox@vm search-index ./report.xlsx check the totals in this`. The file is
read on this machine and goes over the same signed hop, to the route the phone's photos take
(`/api/attach`, as a file rather than a photo: stored as sent, never converted). The vm keeps it in
that session's file store, `<fleet dir>/attach/cf-toolbox.search-index/files/<random>.<ext>`, under
the same per-session quota the Telegram channel's files have, and then sends the session your
prompt with a line naming that path. The name it had here is quoted in the message and never used
as a path there. The cap is a photo's because the file rides a photo's hop: one signed request,
read whole on the receiving side before its signature can be checked, with base64 adding a
third. Raising it for files would raise it for every photo a phone sends. Over 6 MB is refused
before a byte is read, with what to do instead (compress, split, or git). It needs the same switch
as a send. If the file lands and the send that names it is refused, the error gives the path, so
the file is not lost: a `fleet_send` naming it is all that is left. Both machines audit it: this
one the `fleet_send_file` and the send, the vm an `attach` naming the session that asked. For a
session on this machine there is nothing to copy, and the tool says to `fleet_send` it the path.

**Open it there.** "Send me that PDF and open it on my Mac": `open: true` on `fleet_send_file`, `--open` on
`fleet-send-file`. Once the file is stored, the machine it landed on opens that copy on its own screen, in
the app its owner uses for that kind of file. It is off unless asked for, and the answer says the two
things apart: where the file is, then `opened on <machine>: yes` or `NO` with the reason. The file is
delivered either way. Both audits say which it was.

- *What opens.* Documents: pdf, png, jpg, gif, webp, heic, txt, csv, docx, xlsx, pptx. The list is on the
  machine that opens and the asker cannot add to it. The name and the contents have to agree, so a script
  renamed to `.pdf` is refused. An Office file is refused when it carries a macro or a control, loads a
  template from outside the file (as one made from a company template does), or has an OLE object in it. A
  chart is fine: Office keeps its numbers as a workbook inside the file, and that workbook is held to the
  same check, one level deep. A chart that is *linked* to a workbook somewhere else is refused, because
  Office writes that link as an OLE object. What is refused is delivered, to be opened by hand.
- *Where.* On a Mac somebody is signed in at, as the user ghostfleet runs as. It opens behind the window in
  use (`open -g`), marked as downloaded, so macOS and Office treat it as they treat a download. **On Linux,
  with a desktop or without one, and on Windows through WSL, nothing is opened**: no opener there can
  promise to leave the screen alone. The answer says so.
- *What "yes" means.* The system's opener took the file. Nobody looked at the screen, and an app that brings
  itself to the front when it is handed a file still can.
- *Once.* The same file from the same session within ten minutes of an open that worked is stored again and
  not opened again. One that did not open is tried again on the next send.
- *The switch* is the send's own: `pair --agents on` on a machine now also lets the other one's sessions open
  documents on its screen.
- *An older ghostfleet* there stores the file and does not know the word; the answer says it is too old.

**A file you name comes over by itself.** Type "look at ~/Downloads/quote.pdf" to a session, in its
terminal or from the phone, and if that file is not on the session's machine but is on the paired one,
it is copied over before the turn starts and the session is told where the copy is. Both ways round,
with nothing to turn on beyond the switch above (`pair --agents on`, on the machine that has the file).
Nothing is said when the file is already here, and nothing when neither machine has it.

- *What counts as naming it.* A whole path or one from `~`, which is the home of the machine that has
  the file: plain, quoted, with escaped spaces as a dragged-in file has, or a `file://` link. Exactly
  that file: no patterns, no folders, nothing similar. Three to a message; the rest are named as not
  looked for. A copy is held to the same 6 MB and kept in the same place as a file sent over, and both
  machines audit it.
- *Only your own words.* A message from a lead, a worker, a schedule, Telegram or a connected app
  fetches nothing, and neither does a slash command or text inside a long paste (the part Claude Code
  folds away; a short paste reads as typing). A send and a person's typing land in the same box, so
  "nothing says it was sent" is not enough: a key has to have come from a terminal attached to that
  session as the message went in, and everything the fleet pasted there has to be accounted for. When
  that cannot be shown, nothing is fetched. So the terminal view in the web client, whose keys do not
  come from a terminal, a message typed in the grid's send box, and a draft put back after a sleep do
  not fetch; nor does a terminal session on codex or opencode, or a Claude session without the
  ghostfleet mod. A message from the phone does reach a codex session.
- *What it cannot tell apart.* Text put in the pane by a bare `tmux send-keys`, with no `fleet-send`,
  leaves no mark. If somebody is pressing keys in that same session within the same two seconds, it
  reads as theirs, and a file it names is fetched under the rules below.
- *What is never handed over*, whoever asks, decided on the machine that has the file: a dotfile or
  anything in a dot-folder, keys and credentials by name or type, browser profiles, a Mac's
  `~/Library` folders where apps keep their sign-ins, and Claude's and the fleet's own folders. That is
  decided from the path alone, before the disk is looked at, so the answer is the same whether or not
  there is such a file. A link that leads to one is answered as a file that is not there. Names are read
  strictly, so a Keynote file (`.key`) is refused as the key it could be: send that one with
  `fleet_send_file`. A file of a project kept from paired machines is not there either.
- *When it cannot be had*, the session is told which: the other machine did not answer (given up on
  after 3 seconds, and after 10 in all if the file is slow to cross), it is over the limit, it is a
  folder, or that machine's system does not let fleet-serve read the folder. On a Mac that last one is
  Desktop, Documents and Downloads until they are allowed in System Settings > Privacy & Security >
  Files and Folders, and it is not the same as the file not being there.
- *Once.* The same message again in the same conversation, after a resume or a resend, is given the
  first copy and fetches nothing. Name the file in a new message to have it as it is now.

**What does not cross, by name.** Every other tool given an address is refused before anything is
signed, and the other machine refuses it again if something else asks: stopping, renaming,
pausing, waking, the queue, answering a dialog, adding a project, choosing a folder (`reuse`), and
anything that needs a passkey. The
`fleet-*` shell commands stay on this machine. A project the other machine keeps from paired
machines (`fleet-project set <name> pair hide` there) does not exist for these tools: it is not in
the list, and a read, send or spawn aimed at it gets the answer a project it never had gets.

**An answer comes back by ticket.** `fleet_send` with `reply_to: true` to an address on the other
machine gets its answer back into the session that asked, the way a local one does: an `ANSWERED`
row in that session's `fleet_inbox` from `toolbox@vm/search-index`, and a line in the session saying
where the whole reply is. What crosses is not the asker's address. This machine keeps a one-use
ticket (in `reply-tickets/` beside `serve.json`, 0600, a day to live) holding the asking session,
the address it asked and the pairing it asked over, and the ask carries only the ticket's id; the
vm notes beside it the session the ask's signature named. The target is told that `SendMessage`
cannot reach another machine, so its final message is the answer. When that turn ends, the vm's
Stop hook hands the message to `fleet-paired-reply.mjs` and returns; that signs it back over the
same pairing to `/api/pair/reply`, and this machine delivers it only if the ticket is one it issued,
for an ask to that machine, naming the session that asked, unused and unexpired, burning it as it
does. So a second delivery, a ticket it never issued and a reply naming any other session are each
refused and reach no one. A late one is refused too, and the asker's inbox gets a row saying an
answer came back after its ticket expired, and where to read it. The text is cut where a local
relay cuts it (one line, 220 characters), on both sides; the whole reply stays on the vm, readable
with `fleet_read` on the address. Delivering is not an act and needs no `--agents` switch: all a
ticket can do is put one answer in front of the one session that asked for it. If this machine is
down when the turn ends, the vm tries again with backoff for ten minutes
(`CLAUDE_FLEET_PAIRED_REPLY_WINDOW`, in seconds) and then gives up quietly; the answer is still
there to read. Both audit logs carry it by its ticket and never its text: the vm that it was
`delivered`, `refused` or `gave up`, this machine that it was `delivered` or `refused`, and why. A
vm whose `fleet-serve` predates this refuses `reply_to` by name, and the error says to update it
there.

**Who did it, on the record twice.** Every call goes over the pairing's signed hop, never SSH, and
carries the calling session (`agent:cf-acme-api/master`) inside the signature. Both machines write
it into their audit logs: this one that the session sent it (`via: tool`), the other that it ran
(`via: pair`, `origin_host`, `origin_session`). A read is recorded by its size, not its content. A
send from another machine is never marked as the owner's own words, and each act lands in the
other machine's inbox as a `REMOTE` row, so its own lead sees what was done to its fleet. A worker
spawned across reports `done` to **its own** machine's lead, so read it with `fleet_inbox` on the
address.

**The secret stays in the pairing file.** The tool process reads the pairing secret from
`serve-peers.json` (0600, beside `serve.json`) and puts it into an HMAC, nowhere else: not an
argument, the environment, a log line or an error. It is read here rather than by asking this
machine's `fleet-serve` to sign, so a call does not depend on a daemon running on the calling side.

**The switch is a policy, not a sandbox.** It decides what a session's tools may do on the other
machine. Any process running as the owner on the calling machine can read the same pairing file,
and the pairing already lets the phone's proxy send. It does not keep a hostile local process in.

**A session started before this keeps the old tools.** A stdio MCP server lives as long as its
session, so a session that predates the update answers `toolbox@vm` with "unknown project". Start
a new session, or move it to the shared server (`bin/fleet-mcp`, [OPERATIONS.md](OPERATIONS.md)),
which reloads its code itself. The other machine needs this version too; an older one refuses a
session's calls, and the error says to update it.
