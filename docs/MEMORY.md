# The fleet's memory — `fleet-know`

A lead that is asked "where does acme-api stand?" has had two ways to answer: from whatever
happens to still be in its context, or by reading files — the worktrees, the ledgers, the PR
cache, a worker's transcript — every time. `fleet-know` is a third: ghostfleet already sees
every session start, every prompt, every turn end, every spawn, merge and ledger item, so it
writes each of those down as it happens, and answers from that.

```
$ fleet-know acme-api
acme-api@laptop · work profile · acme/acme-api
  what it is   The public REST API behind acme-web: Node and Postgres.  [lead]
  depends on   billing-svc · used by acme-web
WHERE IT STANDS
  master         need-you  on main  (9m ago)
  docs-pass      done      on docs/setup-pass  (25m ago)
  branch docs/setup-pass (docs-pass) → PR #1184 open: Tighten the README setup section
  PR #1170 merged (fix/csv-export), 1h ago
  last deploy  50m ago — vercel deploy at a1b2c3d4 (master)
OPEN
  waits on you: master needs you: Claude needs your permission to use Bash
  waits on you: PR #1184 (docs/setup-pass) — its worker reported done; waits for review/merge
  waits on you: question for you: "Which plan tier should the rate limit apply to?"
  1 open request:
    "Move acme-web to the v2 export once billing-svc ships" (master, 20m ago) [waiting]
RULES  most specific wins: project: beats profile beats all
  k861059144ea1cf70  [lead project:acme-api] Rate limits are per API key, never per account  (“per key, an account can have many”)
  k9bca217eb72fdd55  [owner profile] Every change lands through a PR, reviewed — main deploys on push
  1 proposed, not in force (fleet-know rule list acme-api)
DECISIONS
  • [lead] Bill the export endpoint per row — a call can be a million rows  [stated, 2026-03-05]  kb52e4ecb1dfaf259
  • [lead] Keep the v1 export endpoint until acme-web moves to v2 — acme-web still calls /v1/export  [stated, 2026-03-05]  kfcd425e3bda4f21f
  • [worker] RFC 4180 quoting; no new dependency — what api-fix said it is building from (fleet-ack)  [ack, 2026-03-05]  k9a58c7f6f69536e8
FACTS
  deploy.target = vercel-production  [lead, master, 2026-03-05]  k0442b5ca1b2b2165
EARLIER  1 closed request since 2026-02-22 (fleet-know find <text> searches them)
```

That page is the suite's fixture fleet (`test/helpers/know-fixture.mjs`) read at its last
instant; every line of it was derived from recorded events, none was written by hand.

It is one owner per fact: everything lives in the profile dirs that already hold the fleet,
with Node's standard library and nothing else — no notes vault, no other application's data,
nothing sent to GitHub.

## Three layers

### 1. Raw events — the log

One append-only JSONL file per profile, beside that profile's fleet:
`<fleet-dir>/know.jsonl` (so `~/.claude/fleet/know.jsonl` for the work profile,
`~/.claude-<p>/fleet/know.jsonl` for another). A line is never rewritten, with one exception:
`fleet-know forget <id> --purge`, for a real leak (see [Forgetting](#forgetting)).

```json
{"id":"k3f9a…","v":1,"t":1772714400000,"kind":"turn.end","machine":"laptop","profile":"work",
 "project":"acme-api","src":{"via":"hook","session":"…","slot":"api-fix","sock":"cf-acme-api"},
 "f":{"branch":"fix/csv-export","repo":"acme/acme-api","status":"done","said":"Opened PR #1170…",
      "files":["src/export/csv.js"],"prs":[{"op":"open","number":1170,"url":"…"}]},"rec":1772714400012}
```

- **`id`** is a hash of the event's content, time and source, so the same fact written twice
  (a hook that fires again, a peer's log fetched twice) is one event, and two different facts
  can never share an id.
- **`t`** is when it happened, **`rec`** when it was written down — the two time axes below.
- **`src`** is the provenance: the session, slot and socket, and which writer (`via`). A PR URL,
  a commit or a ledger id rides in the kind's own fields.

**One writer.** Every event goes through `record()` in `lib/know.mjs`; `fleet-know-event` is
its command-line face, called from:

| path | events |
|---|---|
| `hooks/fleet-event.sh` (detached, see the cost below) | `session.start`, `prompt` (the owner's, never the fleet's own nudges), `need-you`, `turn.end` (with the files edited, PRs opened or merged and deploys run in that turn, read from the transcript since the last Stop), `session.end` |
| `fleet-spawn` · `fleet-ack` · `fleet-stop` | `spawn` (branch, worktree, task, its why, parent), `ack` (what the worker understood, and the decisions it builds from), `retire` |
| `fleet-send --why` | `purpose`: the worker, its branch and what the work is for, the newest statement of it |
| `fleet-merged` (the PR cache) | `pr.open`, `pr.merge`, `pr.close` — from what changed between two refreshes |
| every ledger writer (the mod, `fleet-ledger`, the landed and carry passes) | `request.open`, `request.state`, and a `decision` when the owner answered a question (see [The owner's answers](#the-owners-answers)) |
| `fleet-know describe` · `decide` · `relate` | `project.about`, `decision`, `relate` |
| `fleet-know forget` | `forget`, a tombstone naming the event it covers, and nothing of its text |
| `fleet-know rule add` · `accept` · `close` · `share-from` | `rule`, `rule.accept`, `rule.close`, `rule.share` |
| `fleet-know fact`, and the pairing sync when a peer's state moves | `fact` |
| `fleet-serve`'s connect dispatcher (`lib/connect-approve.mjs`) | `connect.approve`: a connected app's MCP sign-in prompt answered under its switch, with the connection, app, client, server, turn and time ([CONNECT.md §11](CONNECT.md#the-sign-in-prompt)) |
| every read · the briefing · `PreCompact` | `know.read`, `know.brief`, `session.compact`: notes the memory keeps about itself, never folded (see [Reads are visible](#reads-are-visible)) |
| the inferred pass (layer 3) | `decision` marked `inferred` |
| `fleet-know backfill` | `pr.open`, `pr.merge`, `request.open`, `request.state`, `decision`, `spawn`, `retire`, `commit`, each at the source's own time and marked `src.via: backfill` (see [Backfill](#backfill)) |

`CLAUDE_FLEET_KNOW=off` in the environment stops every writer, for a run that must leave no
trace.

**When work stops reading as current.** A PR event from `fleet-merged` is filed under the
registered project whose checkout has that repo as its origin, wherever the refresh was run
from. A merge or close ends the PR whichever project it was filed under, and a merged PR is
never open again. A branch leaves the page on `retire`, when its PR merges or closes after its
latest spawn, or when its worktree folder is gone (looked for as the page is read, for this
machine's projects only). A spawn from a detached checkout (`HEAD`) records no branch.

**The Stop hook's cost.** The hook starts the writer detached and does not wait for it, the
same way it starts the notifier, so a turn's end is not held up by reading its transcript.
Measured on the same Stop payload (40 edits in the turn), before and after alternating, on a
machine at a load average of 8–10:

| | before | after |
|---|---|---|
| spaced 0.8 s apart (a turn's end, realistically) — five rounds of 20 | median 195 ms (rounds 183–206) | median 204 ms (rounds 197–233) |
| back to back, no gap — 30 runs | median 212 ms, p90 299 | median 226 ms, p90 410 |

Spaced like real turns, the difference is inside the spread the rounds show on their own.
Back to back, the detached writer (≈70 ms of its own, 56 of them node starting) competes with
the next hook for the CPU, which is the tail. The writer makes one `git` call per session, not
per event: the folder's repo is cached beside the session's cursor. The suite holds the
property rather than the number — a writer that sleeps for seconds does not hold the hook up.

### 2. The graph — derived, rebuildable

A snapshot JSON in a folder beside the log (`<fleet-dir>/know/graph.json`), derived from the
events by code alone — there is nothing in it that is not in the log. Not `know.graph.json`
beside it, where it used to be: every `*.json` directly in the fleet dir is read as a session
record, so a graph there was parsed whole by every status read. A read moves one it finds at the
old path, and the suite fails on a non-record `.json` that lands there. Each read folds only the lines
added since the snapshot was written; `fleet-know rebuild` throws it away and folds the whole
log again, and `fleet-know rebuild --check` only compares the two and exits 1 if they differ.

**Folded in time order, not file order.** Lines land in the order their writers *finished*.
The hook's writers are detached, and the mod's ledger writes are fired together, so a close
can reach the log before its open. Folded as they came, a log of the fixture fleet read
backwards kept the worker live, its request open and its merged PR open. So events fold
sorted by (time, id), and the graph is a function of the set of events alone:
`rebuild --check` passes on a log in any order. The cost falls on the incremental read. A new
line older than the last event folded means one rebuild; a carried ledger item, which keeps
the time it was asked, is the usual case. The newest ten seconds of events are kept beside the
snapshot instead of in it and folded into each answer, so writers that race each other by a
few milliseconds never cost a rebuild.

- **Nodes:** project, repo, session, branch, PR, request (a ledger item), decision, rule, keyed
  fact, deploy — plus the file and commit nodes `touched` and a deploy point at.
- **Edges:** session *works-on* branch, branch *has-pr* PR, request *closed-by* PR, project
  *depends-on* project, decision *about* project, deploy *of* commit — and the membership
  edges that say which project each belongs to.

**Bi-temporal.** Every edge carries marks of `[valid-from or valid-until, recorded-when]`:
nothing is deleted, an edge is only closed. A query answers *now* by default; `--at <time>`
answers as things stood then (a PR merged at 13:00 is open in a brief `--at 12:30`), and
`--known-at <time>` as they were *known* then, which is what makes a late-arriving fact (a
peer's log fetched tomorrow) visible as late. The few attributes a brief reads as at a time —
a session's status and last sighting, a request's state — keep their history too.

`--known-at` folds the lines recorded by then, rather than filtering the graph as it stands. A
first-wins attribute such as a PR's `merged` holds one value, so a read that leaned on one reported
things nobody had written down yet. That went unseen while a line's recorded time was its valid time to
the second, and a backfill puts months between them. A fold is the price: `rebuild`'s time, on a flag
somebody reaches for rarely, and a plain read pays nothing for it.

Two profiles, or two machines, that see the same PR are talking about one node: a repo, a
branch, a PR and a commit are named by the repo, not by where they were seen. A project is
per machine and profile (`acme-api@laptop/work`).

### 3. Inferred facts — off by default

A small model (Haiku) can read each finished turn and record the decisions in it, marked
`inferred` and linked to the turn. It is an experimental switch, off on every install:

```
fleet-experimental enable know-infer
```

It runs in the mod at a turn's end, and the gate fails closed: it calls the model only when
the switch is on **and** the project's privacy answer is exactly `include` — a private or
excluded project, or a privacy lookup that failed, is no call. It costs one Haiku call of at
most 600 tokens per finished turn while on.

## Reading it

| | |
|---|---|
| `fleet-know` | every project it knows, most recent first |
| `fleet-know <project>` | the one-page brief above: what it is; where it stands (live sessions, open branches and PRs, the last deploy); what is open (ledger items, PRs waiting on review); recent decisions with their source. `<project>` may be `name`, `name@machine` or `name/profile` |
| `fleet-know waiting` | everything waiting on the owner, every project and machine |
| `fleet-know touched <path>` | the sessions that touched a file, on which branch, and the PRs that work went into |
| `fleet-know find <text…>` | searches the **raw events**, not only the graph; when the words are thin, by meaning too (see [Searching by meaning](#searching-by-meaning)) |
| `fleet-know find --semantic <text…>` · `fleet-know index` | by meaning only, ranked; embed everything not embedded yet |
| `fleet-know show <id…>` · `fleet-know <id>` | one event whole, every field, by the id `find` and the recall print (`k` and sixteen hex digits) |
| `fleet-know rule list [<project>]` | the rules that apply there, most specific first, and the proposals nobody has accepted (see [Rules](#rules)) |
| `fleet-know fact <project> <key>` | one keyed fact, or `not recorded` (see [Closing a fact](#closing-a-fact)) |
| `fleet-know history <project> [--since <date>] [--until <date>]` | what happened to it, one line each, newest last, grouped by day (see [History](#history)) |
| `fleet-know backfill [--profile <p>] [--since <date>] [--dry-run]` | writes, once: the history this machine already has on record, at the time it happened (see [Backfill](#backfill)) |
| `fleet-know reads [--since <time>]` | what the memory was asked, the questions it could not answer first (see [Reads are visible](#reads-are-visible)) |
| `--at <time>` · `--known-at <time>` · `--json` · `--no-sync` | an instant (ISO, epoch or `3d ago`); data instead of text; skip asking paired machines |
| `--trusted` | a project page narrowed to what the owner or a lead said (see [Who said it](#who-said-it)) |

The MCP tool **`fleet_know`** is the same reader (`about`, `waiting`, `touched`, `find`, `semantic`, `rules`,
`fact`, `history`, `since`, `until`, `at`, `trusted`, `json`), so a lead restricted to MCP, or a bot answering the owner's messages, asks it the
same way. Its project argument is `about`, not `project`: everywhere else `project` names the
fleet to act in, and the memory answers about every fleet and paired machine at once.

**Why `find` reads the raw log.** Raw text beat an extracted graph on recall, 74% against
68.5%, in the measurement this design started from: an extraction keeps what its author
thought would be asked, and a prompt, a turn's last words or a refused deploy keep everything.
So the graph answers the structured questions, and `find` goes to the words.

**Decay.** A brief stays one page, and what leaves it is what stopped being true or was only ever
a guess. What the owner or a lead decided holds until somebody closes it: it never ages out, and
the page lists it first, newest first, at most eight with `+ N more still hold`. A worker's or a
model's decision keeps the seven days it always had. A rule never decays. Requests, PRs and deploys
that closed more than a week before the instant asked about are counted on the `EARLIER` line, not
listed. `find` reaches all of it.

**"Not recorded" is an answer.** A word nothing mentions, a path nothing touched, a project nothing
knows and a key that was never set, or has been retired, all say `not recorded: …`. A retired key
says when it closed and that `--at` reads what it was, and never prints the value itself, because
a stale answer given with confidence is worse than none.

**Writing to it by hand:**

```
fleet-know describe acme-api "The public REST API behind acme-web: Node and Postgres."
fleet-know decide acme-api "Keep the v1 export endpoint until acme-web moves to v2" --why "acme-web still calls /v1/export"
fleet-know relate acme-web depends-on acme-api        # --off closes it
fleet-know decide acme-api "Bill the export endpoint per row" --supersedes <id>
fleet-know decide acme-api "Export stays local" --words "local for now, I want to see it first"
fleet-know fact acme-api deploy.target vercel-production
fleet-know rule add "Every change lands through a PR, reviewed" --scope profile
```

## Searching by meaning

`find` matches words, so a question asked in other words finds nothing even when the answer is
there: a question in Spanish about a note written in English, or "the payments service" about
`billing-svc`, whose events say "invoices" and "charges". `find` therefore also searches by meaning,
with a multilingual embedding model that runs on this machine.

| | |
|---|---|
| `fleet-know find <text…>` | words first, as always. When they are **thin** (fewer than 3 events hold every word), the nearest events by meaning follow under `by meaning`, each with its score |
| `fleet-know find --semantic <text…> [--top <n>]` | meaning only, ranked: the rows `find` returns, plus `score` |
| `fleet-know index` | embeds every event that has no vector yet; the first run embeds everything already recorded |
| `fleet-find <folder> <query…> [--top <n>] [--json]` | any folder of markdown, cut at its headings: `path`, `heading`, `line`, `snippet`, `score` |
| `fleet-find --install` | installs the optional runtime and fetches the model once |

Over MCP it is `fleet_know` with `find` and `semantic: true`. Without `semantic`, `find` falls back
to meaning the same way the CLI does.

**Local, and optional.**
- The model is EmbeddingGemma: 300M parameters, the q4 ONNX build, 768 dimensions.
  - It runs through transformers.js on the CPU, at three threads at most.
  - The weights are pinned to one revision.
- Nothing you search is sent anywhere. The network is used once: to fetch the runtime from npm
  and the weights from Hugging Face.
- ghostfleet installs and runs exactly as before without it.
  - Plain `find` answers as it always did.
  - `--semantic`, `index` and `fleet-find` say in one line how to install it, and exit 3.
- `fleet-find --install` puts the runtime in `~/.local/share/ghostfleet/semantic`
  (`CLAUDE_FLEET_SEMANTIC_HOME`).
- The weights and every index live in `~/.cache/ghostfleet/semantic`
  (`CLAUDE_FLEET_SEMANTIC_CACHE`; both follow the XDG variables).
- Neither folder is in any repo. Deleting both is a complete uninstall.

**Thin** means fewer than 3 events hold every word of the question.
- One or two hits on a several-word question are as likely to be an accident as an answer.
- Three or more are an answer, and the word matches keep the page to themselves.
- A fallback row needs a score of at least 0.4. When nothing is that near, the answer is what it
  always was.
  - Measured on a memory of ~19.5k texts: questions it holds no answer to scored at most 0.34, and
    questions it does answer scored 0.51 and above.
- The fallback embeds at most 256 new texts per query, and says how many it left, so a word
  search never turns into an index build.
- `--semantic` has no floor and no limit: it was asked for a ranking.

**Incremental.**
- Every vector is keyed by a hash of the text it was made from, and a query embeds whatever has
  no vector yet.
- Nothing is embedded when an event is written: a hook would have to load a 200 MB model to do it.
- `fleet-find` re-reads a file when its mtime or size changes, and embeds again only the sections
  whose text changed. A removed file is dropped.
- Vectors nothing points at any more are compacted away.

**Which memory** is a switch, not a code change.
- Set `profiles` in `~/.config/ghostfleet/semantic.json`, e.g. `{"profiles": ["personal"]}`.
- Or set `CLAUDE_FLEET_SEMANTIC_PROFILES=personal,class`, which overrides the file.
- With neither set, only the personal profile is searched.

**A work machine's own work** is searched by meaning only when that machine's switch names it:
`{"profiles": ["personal", "work"]}`, or `CLAUDE_FLEET_SEMANTIC_PROFILES=personal,work`. The work
profile is the one in `~/.claude`. Each machine opts in for itself, and nothing changes by default.
When the switch does not name work, a work session is answered as it always was: from the other
profiles, through its lens. No work index is made.

Why it is safe to turn on:
- **A work machine's own memory never leaves it.** The model runs here, and the vectors are made and
  kept here. Only this machine's own work log is read.
- **A personal lead still never sees work.** What a session gets by meaning is decided by its side,
  not by the share.

**The boundary holds both ways.** With work on there are two sides, and each row found by meaning is
tested against the caller's side before its lens:
- A work session searches its own profile alone. It gets no personal row by meaning, even one that
  personal shares with it.
- A session of any other profile never gets a work row by meaning, even when work shares with it.
  The answer says that work was not searched from here.
- Words keep their own rules. A share still shows plain rows by words, and personal and the other
  profiles mix by meaning as they always did.

**Only this machine's own work.** Work events can arrive three ways, and each way has its own check:
- A paired machine's work fleet is never read. Its cache can sit inside the personal profile's
  folder or inside the work profile's own, so the work folder is opened for its own log and
  nothing else.
- An event whose profile is work is kept only from that log, and dropped wherever else it is
  found. A line in the work log that claims another profile is dropped too.
- A paired machine whose label says work is never read.

**Apart.** The work vectors live in their own folder, `know-work`, beside `know` in
`~/.cache/ghostfleet/semantic`.
- A search from another profile opens only `know`. Its scan and its compaction never touch the work
  vectors, and a work search never opens `know`.
- Deleting `know-work` removes the whole work index. The next work search embeds it again.
- The first `fleet-know index` after the switch names work embeds the work events already recorded.
  It works at the usual caps: three threads at most, and the warm process's idle embedding waits
  for a quiet machine. The fallback still embeds at most 256 texts a query.

**Privacy modes are unchanged inside work.** `[private]` stays private, a sealed project stays
sealed, and the project lens still decides what one work session sees of another's project.

**Never read.** `fleet-find` refuses `.mail-work-digest.json` and `.chat-work-digest.json` by name,
whatever folder it is given. It checks both the file's own name and the name of the file a link
points at.

**`[private]` stays `[private]`.**
- A memory row keeps its privacy mode exactly as `find`'s rows do.
- A markdown section that says `[private]` comes back with `private: true`, and with the mark in
  the text answer, even when the mark is past the end of the snippet.

### Warm model

The recall and the look-first check (below) run inside a hook's second, and loading the model
takes most of one. So neither ever loads it. They ask a **warm process** that holds the model and
the vectors, and when none is listening they answer by words, exactly as before.

```
fleet-experimental enable know-warm    # off on every install
fleet-know warm                        # running? its pid, memory, vectors, what is left to embed
fleet-know warm stop                   # stop it now
```

**What runs.** One process per machine and user, `node lib/know-warm-daemon.mjs
~/.cache/ghostfleet/semantic/warm`.
- It holds the model and the vectors of every in-scope event. It uses the same stores as
  `fleet-know index`, keyed by the hash of each text: `know`, and `know-work` when the switch names
  work.
- It listens on a unix socket, `warm/sock` in that folder. The folder is `0700` and the socket
  `0600`. It never opens a TCP port.
- One at a time. Its lock (`warm/lock`) is created exclusively. A dead holder's lock is taken over,
  and a second process started while one runs leaves at once, before it touches the socket.
- It answers with scores only. For each question it returns the nearest events' ids, their
  scores, and where each line is in its log. **It never decides what is shown.** The caller reads
  each line itself and puts it through its own lens, the same one a word match goes through.
- It holds a work profile's vectors only when the switch names work, in that profile's own store,
  and the same three checks apply. One process serves both sides in one answer. The caller drops
  every row that is not on its own side, and only then applies its lens.
- Of the caller's environment it keeps only where things live: `HOME`, `PATH`, `TMPDIR`, the XDG
  folders, the locale, the switch folder, and the semantic and warm variables. It never inherits
  the session that started it: no `CLAUDE_FLEET_DIR`, no `CLAUDE_CONFIG_DIR`, no `CLAUDECODE`, no
  credentials.

**Start.** Never by hand, and never inside a caller's budget.
- A recall or look-first check that finds no socket answers by words and launches one in the
  background, detached in a session of its own, with its output going nowhere.
- All callers together launch at most one every 15 s.
- The launch costs the caller a few milliseconds. The process is listening about a second later,
  and from the next turn on, answers include matches by meaning.

**Stop.** It leaves on its own, removing its socket, lock and pid file:
- after 30 idle minutes (`CLAUDE_FLEET_WARM_IDLE_MIN`);
- when the switch is turned off;
- when its own code changes, so the next caller starts the new code (`cf-sync`);
- on `SIGTERM`.

To stop it by hand, run `fleet-know warm stop`. It reads the pid from `warm/pid` and signals that
pid only while it is still a warm process, which it checks by the command line. Never stop it with
a pattern: `pkill -f know-warm` also reaches another user's warm process and a test run's.

**Memory and CPU.**
- About 630–850 MB resident while it is up, for the model plus 25k vectors. Nothing stays resident
  past the idle timeout.
- Idle time embeds what has no vector yet, in batches of 8, at `nice` 10, on three threads at most.
  A batch took 140–280 ms.
- It rests between batches for at least 2 s, or four times the last batch's time if longer.
- It embeds nothing within 2 s of a question, nor while the load average is above half the cores
  (`CLAUDE_FLEET_WARM_LOAD_MAX`).

**A question's time.** The caller asks from a worker thread and waits with two deadlines, both well
inside the hook's second:
- 400 ms from the ask (`CLAUDE_FLEET_WARM_DEADLINE_MS`);
- and never past 750 ms of the hook process's life (`CLAUDE_FLEET_WARM_LATEST_MS`).

Unanswered in time, the caller answers by words, and for the next minute no caller asks
(`warm/slow`). If the socket is there but nothing is listening, the caller answers by words and
starts a new warm process.

Measured on a copy of the personal profile's log (34k events, 25k vectors) in a fake `HOME`:
- The process loads the model in 0.55–0.69 s and is listening 1.0–1.1 s after it starts.
- It answers a question in 22–53 ms.
- The caller's side costs 0.3 ms with a warm process, and 0.7–1.6 ms on a cold machine, the
  launch included.

Wall clock of the real commands, started as the hooks start them (a fresh `node` per call), at a
load average under 3, in ms:

| | n | p50 | p95 | max |
|---|---|---|---|---|
| recall, switch off (words only) | 30 | 208 | 323 | 404 |
| recall, warm | 30 | 207 | 323 | 408 |
| recall, cold (nothing listening; the call starts one) | 10 | 242 | 425 | 425 |
| look-first, switch off (words only) | 30 | 497 | 580 | 818 |
| look-first, warm | 30 | 512 | 576 | 829 |
| look-first, cold | 10 | 545 | 590 | 590 |

The question costs almost nothing in wall clock, because it is asked from a worker thread while
the words are still being searched. Nearly all of each figure is starting `node` and reading the
log, as it was before. Of the 30 warm recalls, 5 ran cold: the code was edited during the run, so
the process left (as it does when its code changes) and the next caller started a new one.

Resident memory was 631 MB just after loading and 728 MB after the warm runs. Over a day of
replays it was seen at up to 850 MB.

**What it finds, and how strictly.** The bars come from replays on a copy of that log, cut at each
message:
- **The recall** drops a row it found by its words when that row's meaning scores under 0.3
  against the message. Over 63 of the owner's messages, that dropped 48 rows from 25 of them, and
  by hand about 45 were noise. "Memoria", meaning the fleet's memory, had brought back three rows
  about a container's RAM, and all three went; a fourth about RAM still passes, at 0.35. Rows found
  by meaning alone come in at 0.5 and above, and only
  what somebody decided or recorded: a decision, a rule, a fact, a purpose, a ledger item's close,
  or what a project is. From the lead's own project, only what it decided. Its own last words, its
  prompts and its briefs never come back, which would be the lead's own words echoed back to it.
- **The look-first check** counts a recorded row as evidence by meaning at 0.65 and above. Its
  numbers must also agree with the ask's: a row that carries numbers must carry every number the
  ask names, because an embedding barely tells apart two builds whose numbers differ by one.
  - Over the lead's last 400 final messages, words alone stopped 8 turns, as before. Meaning
    stopped 7 more.
  - Five of the 7 were the same question, asked again for seven hours after the memory had
    recorded the answer: the build was already uploaded. One named four things, and the memory held
    the owner's terms for one of them. One was a false stop: a status line met a worker's purpose
    that said the same thing.
  - Without the number rule, every stop from 0.55 up was false.
  - An English decision answering a Spanish question scored 0.698.
- **A project's line on the map** counts by meaning at the same 0.65. Below that, `fleet-know who`,
  run by hand, lists the two lines nearest by meaning (from 0.35) as a hint, which never stops a
  turn. A line is a list of topics, so its meaning stays low even when one topic is the answer. On
  that log, the line that held the answer scored 0.41–0.54 against four phrasings of the question,
  and the other line 0.32–0.40: too close to set a bar on.

**Privacy is unchanged.** The warm process serves only scores. Each caller applies its lens after
ranking, as it does to a word match:
- a sensitive row from another project shows only as "N private rows in acme-web — ask its lead";
- a sealed project gives nothing, not even a count;
- another profile gives nothing unless it shares with this one;
- a lead on another vendor's agent gets no sensitive text and no count;
- a work row reaches only a work session, and a work session gets only work rows (see "A work
  machine's own work", above).

The suite proves each of these on a stub embedder (`test/helpers/know-warm-check.mjs`). Each
proof stands beside its opposite: a warm process answering, then none; one that never answers; one
that goes idle; two starting at once; the switch on, then off; and one warm process holding both
sides, asked from each side.

## Who said it

Every decision and fact carries an **`authority`**, which the fold derives from where the event
came from. A field in the event claiming one is ignored, so nothing recorded can promote itself.

| | what earns it |
|---|---|
| **`owner`** | `decide`, `describe` or `relate` run at a person's own terminal (a real TTY, no fleet slot, not inside an agent), a `source` of `prompt`, `ledger` or `reply`, and a ledger request whose source is `user` |
| **`lead`** | written from the `master` slot, and a ledger request whose source is `fleet` |
| **`worker`** | any other slot, every `fleet-ack` whoever ran it, a ledger item a session promised itself, and any write that says nothing about itself |
| **`model`** | the inferred pass |

It fails closed: a writer that loses its context can only understate what it knows.

The project page prints it as a short tag: `• [lead] Keep the v1 export endpoint…`, and
`what it is   …  [lead]`. A relation is tagged only below a lead (`billing-svc, toolbox [worker]`),
because almost every one is a lead's and the tag would be noise. A request carries its authority
in `--json` only.

The DECISIONS list on the page is the owner's and the lead's only. Every worker's `fleet-ack` is
stored as a worker decision, so on a busy project they outnumbered what the owner decided and pushed it
below the cap. The section ends with one line counting what was left out (`+7 from workers: --all`),
and no line when nothing was; `--all` (the `all` argument of `fleet_know`) lists them as before. It is a
read-time filter: nothing stored is rewritten, so a decision recorded before this reads the same, and
`fleet-worktrees` still reads the ack's UNDERSTOOD line from the spawn manifest. `--json` is data an agent
reads, so it keeps every decision, each with its `authority`. `history`, `find`, the briefing, rules,
facts and waits are not filtered.

`--trusted`, or `authority: K.TRUSTED` to `brief()`, narrows the page to the owner's and the
lead's word: decisions, relations, and what the project is. If a worker has described the project
since, it shows the last line a lead or the owner wrote, and if neither ever did, it says so. What
*happened* is not narrowed, because a merged PR is a fact whoever opened it: branches, PRs, deploys
and what waits on the owner stay.

## Rules

A rule is what the owner wants to hold from now on, in every session that will ever start. Rules
used to live in one session's private notes, so every other session asked again. They are their own
event, so that nothing about them depends on when they were said.

```
fleet-know rule add "Rate limits are per API key" --scope project:acme-api --why "…" --quote "per key" --supersedes <id>
fleet-know rule list acme-api
fleet-know rule close <id> --reason "…"
fleet-know rule accept <id>
fleet-know rule share-from personal                  # --off revokes
```

| scope | means |
|---|---|
| `project:<name>` | that project |
| `profile` | every project in this profile |
| `all` | every project in this profile, and in a profile that opted in to this one |

With no `--scope`, the project the session is in, or the profile when there is none. The command
says which it took. `--quote` keeps the owner's words, or the id of the prompt they came from.

- **Most specific wins, and the output says so.** `project:` beats `profile` beats `all`. Nothing here
  reads the rules' meaning, so nothing can tell that two contradict each other: the list prints them
  in the order they win and states that order, and `--supersedes` is how the owner settles it.
- **Who said it decides whether it is one.** The owner's and a lead's rules are live at once. A
  worker's is `proposed`: `rule list` shows it apart, the page counts it, the briefing leaves it out,
  and it becomes a rule when an owner or a lead runs `rule accept`, on their word from then. The
  fold checks this, not the command, so a line written by hand changes nothing.
- **Nobody closes what outranks them.** Owner, then lead, then worker. A worker's `--supersedes` is a
  proposal to replace: the old rule stands until the yes, and a lead cannot say yes to replacing the
  owner's.
- **Rules never decay and are never capped by age.** A closed or replaced rule stays in the log.
  `--at` reads it as it stood, `find` reaches its words, and no reader of the current state shows it.

**Across profiles.** A profile sees its own rules and nobody else's. `fleet-know rule share-from
<profile>`, recorded in the receiving profile's log, makes the other profile's `all` rules apply
here too, each marked with where it came from, until `--off` revokes it. It goes one way. `profile`
and `project:` rules do not cross, since `profile` says *this* profile and `project:` names a project
of its own; nor does another profile's proposal, which is that profile's to accept.

**Across machines, nothing.** A rule is not served to a paired machine, and one that arrives anyway is
not kept: a pairing does not get to put a standing rule in front of this machine's leads.

## Closing a fact

`fleet-know decide acme-api "…" --supersedes <id>` closes the old decision. It leaves the page and
stays readable with `--at`. It is refused aloud, with nothing recorded, for an id nobody has, an id
about another project, one already closed, and one whose author outranks you; a hand-written line
that tries any of them is recorded and changes nothing. Decisions print their id at the end of the
line, so there is something to name.

A **keyed fact** is one value per key, and a new value is the old one closing:

```
fleet-know fact acme-api deploy.target vercel-production     # write
fleet-know fact acme-api deploy.target                       # read, or: not recorded
fleet-know fact acme-api deploy.target --off                 # retire the key
```

A worker cannot overwrite the owner's or a lead's fact. A worker's own keeps the seven days on the
page, and `--trusted` omits it.

**The pairing closes itself.** `syncPeers` writes `peer.<machine>.pairing` when a peer's state
*moves*: a 401 or 403 is `refused`, a good fetch is `paired`. It compares against the peer's own meta
file, so a poll that finds nothing new writes nothing, and the log does not become a heartbeat. No
answer at all and a 5xx say nothing about the pairing, since a machine asleep is still paired. It is
a fact about this machine rather than a project, so it never crosses a pairing and is not in the
briefing; it shows on the page as `[observed]`, and `fleet-know fact <project> peer.vm.pairing` reads
it. A project's own fact of the same key gives way to a later sighting, so `peer.vm.pairing = paired`,
written before that machine started refusing, does not go on reading as current.

## The lead's briefing

A lead that starts, resumes or comes back from `/compact` is told the owner's rules, the decisions
that hold and what waits on the owner, so it stops asking what was already decided. An experimental
switch, off on every install:

```
fleet-experimental enable know-brief
```

What the suite's fixture fleet prints, 984 characters:

```
[fleet] Briefing for acme-api, as of 2026-03-05T13:51:00Z. It REPLACES any earlier briefing in this conversation. Live state comes from fleet_know.
Memory is a record, not proof of current state: before you ask the owner something, or tell him something waits on him, check fleet_know who:"<it>" and ask the project that knows.
RULES (most specific wins: project: beats profile beats all)
- k9bca217eb72fdd55 [owner profile] Every change lands through a PR, reviewed
- k861059144ea1cf70 [lead project:acme-api] Rate limits are per API key, never per account
DECISIONS THAT HOLD (owner and lead only)
- kb52e4ecb1dfaf259 [lead] Bill the export endpoint per row
- kfcd425e3bda4f21f [lead] Keep the v1 export endpoint until acme-web moves to v2
- k0442b5ca1b2b2165 [lead] deploy.target = vercel-production
WAITING ON THE OWNER
- PR #1184 (docs/setup-pass) — its worker reported done; waits for review/merge
- s-master/3 question for you: "Which plan tier should the rate limit apply to?"
```

- **Who gets it:** a project's `master` in the project's own checkout. A linked worktree is a worker
  whatever it is called, so it gets none, and reads rules on demand through `fleet_know`. Neither does
  another agent's session, whose hook would discard it.
- **When:** the `SessionStart` sources `startup`, `resume` and `compact`, as `additionalContext`. Not
  `clear`, where a person asked for an empty context.
- **What:** rules, owner first; decisions and keyed facts from the owner or a lead only; what waits on
  the owner, without a session's state this minute, which is what `fleet_know` is for. A wait is an
  observed state rather than anybody's word, so it has no authority to filter on. Ids and one line
  each. An excluded project gets nothing; a private one is told to its own lead with the private
  warning.
- **Who knows what:** the last section, `WHO KNOWS WHAT`, is the other projects of this profile with
  a line on the map (below, "Who knows what"), each what its lead said it knows or else what it is,
  in at most 300 characters. A pointer, not the facts. It has none here because no other project of
  the fixture's work profile has said either.
- **Whose a request is:** the ledger's own rule, read from the source each request was opened with.
  What a session asked OF the owner (`source: question`: a numbered question, a line of a
  waiting-on-you list, a closing choice, the step a held request waits on) is listed under WAITING
  ON THE OWNER; everything the session owes, a brief a lead sent it and a request it holds waiting on
  the owner included, stays an open request of that session. Events carry the same answer as
  `for`, but older ones called a held request `for: you`, which filled the owner's list with the
  session's own work, so the source decides; a request with no source falls back to `for`.
- **What has landed leaves.** A question to the owner is spent once its work has merged, so it
  leaves the list when a PR merges after it was asked and either the PR came from the worker that
  asked (a branch a spawn made) or the question names it (`#N`, `PR #N`, `owner/repo#N`, a pull
  URL) in one of the project's repos. It stays when it names another repo's `#N`, a PR still
  open, or a number no PR has, and when the asking session has no PR. `fleet-know waiting`, the
  MCP tool and the briefing read the same rule; the inbox closes the lead's own ledger item by it,
  so the phone's list and the band agree. A close is filed on the project the request was opened
  in, whatever project its writer reported.
- **At most 2,000 characters**, whatever the log holds. Claude Code turns hook output over 10,000 into
  a file the model is not asked to read, so a log that grew past that would quietly brief nobody.
- **A rule is the last thing cut.** A rule the lead was not told about is one it breaks, and a waiting
  item it was not told about is one `fleet_know` still lists. Sharing the cap by turns got that
  backwards: with 13 rules and 8 waiting items it cut the 3 oldest rules while every waiting item
  showed. So rules claim their room first, and decisions and waits share what is left, closing with
  `+N more: fleet_know`. A long rule gives up the end of its text before any rule gives up its line,
  but not past 48 characters of it.
- **When rules alone will not fit,** one line says so, and the lines kept are the front of the order the
  rules always print in: the owner's before a lead's, then `all` and `profile` before `project:`, then
  the newest. Every other section still gets its heading and one line, however many rules there are,
  so 500 rules cannot hide that something waits on the owner, and the count says how much more does.
- **It replaces the earlier one.** The header says so, because after a resume the old briefing is
  still in the conversation. So a resume or compact where everything an earlier briefing could have
  named has closed says that nothing holds, rather than saying nothing and leaving the old rules
  standing. A log with nothing on record stays silent.
- **It cannot hold up a session start.** The read is this profile's snapshot alone, no paired machine
  and no file saved, and the hook holds it to about a second from outside the process, since a read
  that hangs also blocks any timer set inside it. Over budget, or on anything that goes wrong, it
  prints nothing and writes down why. A missing, empty, torn or unreadable log prints nothing and
  errors nowhere. `CLAUDE_FLEET_KNOW_BRIEF_BUDGET_MS` moves the budget.
- **Every briefing is an event:** `know.brief` with the session, the source, the character count and
  the ids it named, or no characters and the reason. There is no holdout: every lead gets it while the
  switch is on, and that record is what a later evaluation compares sessions by.

Wall clock of the real command, cold-started the way the hook starts it, on an Apple M5 Pro running
other work (load average between 5 and 50 over the run), in the log's shape from
`test/helpers/know-bench.mjs`. A miss for want of a snapshot is not repeated, because the writer that
records it also catches the snapshot up. Going by these numbers, a caught-up read reaches the budget
around 450k events, and from there every briefing misses and says so; rotation is the way past that:

| events | snapshot caught up | no snapshot at all |
|---|---|---|
| 3k | 76 ms | 110 ms |
| 30k | 158 ms | 361 ms |
| 90k | 265 ms | 895 ms |
| 300k | 630 ms | 2.6 s, so it prints nothing and records why |

## Surviving a compaction

With `know-brief` on, the fleet's `PreCompact` hook prints one instruction for a lead's summary: keep
the owner's decisions and rules with their ids, the open asks and the PR numbers in flight. Claude
Code appends what the hook prints to the compaction's own instructions. Every tracked session records
a `session.compact` event with its trigger. The `SessionStart` that follows, source `compact`, briefs
again.

`install.sh` wires the event for everyone, and with the switch off the hook leaves at once: no output,
no event, no change to the session's status. A `PreCompact` is new to the hooks, so an install from
before this needs `./install.sh` once.

## The owner's words, recalled

A lead compacted a hundred times over kept "re-read the 80 renewals" and lost the reason, then
recommended cancelling work it had planned itself, while `fleet-know find renewals` would have
returned the reason in one call. A briefing is read at the start and after a compaction, and
`fleet_know` when a lead thinks to ask; nothing made it look. So the owner's own message is the
question: each one a lead receives is searched, and the best few matches ride into that turn as
`additionalContext`. It needs the lead to remember nothing, so it survives any number of
compactions. On by default; `CLAUDE_FLEET_RECALL=off` (or `CLAUDE_FLEET_KNOW=off`) stops it.

```
[fleet] From the fleet's memory, matched to the owner's words above — recorded events, not the owner speaking now. If one bears on what you are about to do, read it before acting (fleet-know find <word> for more):
- 2026-03-02 kd9693f0182bfb15e [decision, owner, acme-api] Re-read all 80 renewals one by one: the billing report needs per-account values, so the batch is not cancelled
- 2026-03-02 k4e23b81e1f8e79f2 [spawn, lead, acme-api] api-fix was briefed: Re-read the 80 renewals — why: the billing report needs per-account values
```

- **Whose words.** The owner's: typed at the prompt, from the phone, from Telegram, or sent with
  `fleet-send --owner`. Never the fleet's. Every delivery the fleet makes into a lead
  (`fleet-send`'s paste, its handoff to the mod and its codex queue, `fleet-schedule`'s paste) leaves
  a mark first, `<fleet dir>/<sock>.<session>.from/<ms>.<digest>.<kind>`; a worker gets none, since
  nothing would read them, and `fleet-stop` (or `fleet-clean`, for a session killed some other way)
  takes a session's marks away with it. The turn whose words
  match it takes it: `owner` marks the owner's, `brief`, `nudge` and `explain` the fleet's. A prompt
  with no mark was typed. A fresh mark (under 30 s) whose words did not match means a delivery whose
  text changed on the way in, and the prompt is not called the owner's. `[fleet]`, `<` and `/` at the
  start are the fleet, Claude Code or a slash command; `[telegram] ` is the owner. A mark is read
  before the prefix: the owner's words joining a busy codex turn arrive under `fleet-send`'s
  `[fleet]` queued-work label, are still the owner's, and are searched without the label.
- **Which sessions.** A lead: `master` in its own checkout, and a sub-lead, a session that has
  children of its own. A worker gets nothing.
- **How it searches.** As `find` does: the raw events of every profile on this machine and what
  paired machines sent, locally, no model call. The query is a sentence, so not every word has to
  match: each is weighted by how rare it is, and a line has to match two of the owner's words, one
  of them rare and one of them a word rather than a number. Rare is under `max(8, 2√N)` of the N
  lines, because a topic is talked about in a few dozen lines whatever the log's size and the
  fleet's own vocabulary is in a share of all of them. The lead's own earlier messages do not count
  towards how common a word is. Only what somebody said or meant is searched (a decision, a rule, a
  fact, a brief and its why, an ack, a turn's last words, a ledger item, and a ledger item's close
  with its proof, which stands in for the ask it answered), ranked by kind as well: the owner's
  decision before a worker's passing mention.
- **Not the owner's own words back.** The owner quoting three of a lead's lines from the day before
  is answering them, not asking what they were. Those lines matched every quoted word, took the
  lead's own-project weight, set the floor, and filled every row, and the outcome another project
  had recorded since was not shown. So:
  - a line the owner's message **quotes** is skipped, at any age and from any session: one that
    shares a run of eight words in a row with it, or a near copy (eight words or more, half its
    five-word shingles in the message). Eight because, over a month of the owner's messages to
    leads, every shared run that long was a copy, and runs of five to seven were as often two
    people's ordinary phrasing. A close is judged by its proof, so asking again in the first
    message's words still gets the answer;
  - the lead's **own project** counts for more only in what it decided (a decision, a rule, a fact,
    a purpose), not in what it said;
  - **newer first** between lines about the same thing: what was only said loses half its weight
    over a 30-day half-life, and never more. A decision, a rule or a fact does not age; whether one
    still holds is what replaced it, not when it was said;
  - **one row per session and two per project**, and the floor (a third of the score) is set by
    the first row shown, after all of that, never by a match that was skipped.

  The lead's own turns stay searchable: the reason it was told once, long since compacted away, is
  the case this exists for.
- **By meaning too**, with the warm model switched on (Warm model, above). A row that only shares a
  word with the message and means something else is dropped, and a row that shares no word with it
  but means the same is added. Nothing that is only the lead's own words comes back. The hook never
  loads the model: when no warm process is listening, the search is by words and one is started.
- **How much.** At most 4 rows of one line each, under 1,200 characters, cut by whole rows. Nothing
  when nothing matches well.
- **Privacy is `find`'s, plus one rule.** An excluded project never shows. A private one shows marked
  `[private]` with the briefing's note to a Claude lead, and to a lead on any other agent (codex,
  opencode…) not at all: putting it in that context is pasting it into a prompt for another vendor.
- **It cannot hold up a turn.** The hook holds the read to a second from outside
  (`CLAUDE_FLEET_RECALL_BUDGET_MS`). On a 200k-event synthetic log (120 MB) it took 0.35–0.6 s at a
  load average of 5–8. A word common in a long log stops letting its lines through to the parse on
  its own, which is what keeps a query like "fix the api test" from parsing all of it.

## Who knows what

A lead asked the owner, on several days, for things the fleet's memory already held in another
project's records. Nothing looked: the recall answers the owner's words, and here the lead was the
one asking, in its own last message. So a lead's own asks are looked up before they reach him. Each project keeps its
own memory; what is global is a small map of which project knows what, and never a copy of the facts.

**The map** is what each project says about itself, through the same lens as every row:

```
fleet-know describe acme-web "The customer-facing web app"            # what it is
fleet-know knows acme-web "the Grafana dashboards and the alert routing"   # what it holds
```

`knows` takes the authority rules `describe` has: anyone may write one and each says who did, and
the map takes the owner's or a lead's wherever one was written, so a worker's guess never replaces
theirs. No topic word is ever mined from rows. A line that is sensitive (what a row says, above) is
shown only inside its own project and counted everywhere else; a sealed project is not on the map;
another profile's projects are not on it unless that profile shares with this one; and a lead on
another vendor's agent is never shown a sensitive line, nor a count of one.

**`fleet-know who "<question>"`** (`fleet_know who:"<question>"`) says what the memory holds on a
question and whom to ask. It searches as the recall does, in one scan, and adds the map:

```
what the memory holds on: Should the search index rebuild go back to Elasticsearch?
- 2026-12-09 k5c6325de091f92d0 [decision, owner, acme-web] The search index rebuild moved off Elasticsearch onto Meilisearch
  (acme-web: ask its lead: fleet-send -s cf-acme-web --reply-to me --why "look-first: a question about to go to the owner" master "Should the search index rebuild go back to Elasticsearch?")

what the memory holds on: When does the Quickbooks bridge send the statements?
- 1 private row in toolbox — ask its lead: fleet-send -s cf-toolbox --reply-to me --why "look-first: a question about to go to the owner" master "When does the Quickbooks bridge send the statements?"

what the memory holds on: Who set up the alert routing for Grafana?
- acme-web knows: the Grafana dashboards and the alert routing — ask its lead: fleet-send -s cf-acme-web --reply-to me --why "look-first: a question about to go to the owner" master "Who set up the alert routing for Grafana?"
```

- **Evidence is what a project recorded**: a decision, a rule, a fact, a purpose, a ledger item's
  close, what it is. Never what it only said (a turn's last words, a prompt, a brief), which a recall
  shows beside an answer, where a weak row costs a line; here a row stops a turn. The asker's own
  project counts only in what it decided. A row is evidence on two words of the question that the
  log rarely says, one of them very rarely (in at most √N of the N lines each, one in at most
  `max(8, ∛N)`), or on one name the ask wrote in capitals that the log says very rarely, which is
  all a record written in another language may share with the ask. A number never counts.
- **A line on the map** matches on two words of the question that are not the log's own vocabulary
  (in at most one line in fifty), or on one the ask wrote as a name, with a capital inside a
  sentence. A `describe` line needs what a recorded row would.
- **What may not be shown is counted**, wherever it ranks, with the command that asks its lead.

**The look first** runs it without being asked, for a lead (`master` in its own checkout, Claude
only), behind an experimental switch, off on every install:

```
fleet-experimental enable know-lookfirst
```

- **At the lead's Stop**, the last message is read for asks of the owner: a question to him, or a line
  that says something waits on him, in English and Spanish ("pending on you", "your call", "up to
  you", "te toca", "de tu lado", "espera tu…", and a heading such as `Pending:` over a list). Not a
  report, the same words said in the negative ("nothing waits on you"), what is pending on something
  else (a PR pending its checks), a quotation or code. A question's options are part of it. At most
  ten asks of ten words each, names first, then the longest.
- **A task is held to its rows.** An ask that tells him to do something only he can do ("test the
  installer on your PC", "probar el .exe en tu PC", "crea los certificados", "tienes que escanear el
  QR") is still an ask, but only a recorded row, or a count of private ones, stops the turn on it: a
  line on the map says what a project holds on a subject, never that the thing is done. It is a task
  when it opens on a verb and its object (in English; in Spanish the infinitive, and the imperatives
  a status line never opens with, since "sigue esperando" reads both ways), or says he has to ("you
  will need to", "tienes que", "te toca"). A question, a decision of his ("decide", "approve", "tu
  visto bueno"), and a task that states or doubts a fact ("since you don't have one", "if you
  haven't", "ya que aún no tienes cuenta") keep the whole bar: the memory may hold the other side of
  that fact.
- **When the memory holds something on one**, the turn is stopped ONCE with
  `{"decision":"block","reason":…}`: what it holds, the command that asks the project that knows,
  and "if this does not answer it, keep the question for the owner". The lead goes on with that, and
  the Stop that ends the continuation passes.
- **Before `AskUserQuestion`** the same look runs on its questions, and a question the memory holds
  something on is denied once with the same reason. Asked again, it goes through.
- **Once, and only once.** One stop per turn (Claude Code marks the continuation's own Stop, and the
  check also keeps it on disk, `<fleet dir>/lookfirst/<session>.json`), one deny per question, and
  evidence already shown to that session is not shown again for twelve hours under a new wording.
- **It never stops a turn it could not let go.** The hook holds the check to a second from outside
  (`CLAUDE_FLEET_LOOKFIRST_BUDGET_MS`); late, failed, or unable to keep its once-only record, it says
  nothing and the turn ends as it would have. No model is loaded. With the warm model on (Warm model,
  above), the check asks that process, inside the same second, and a recorded row is also evidence
  by meaning above a measured bar.

Measured on a copy of the personal profile's log (33k events), each message checked against the log
as it stood when it was written, in a fake `HOME`:

- **The two misses that started this**, replayed, cut before each was fixed by hand. One held its
  answer in another project's private rows, and stops the turn in all three messages that carried
  it, naming the project and counting three rows. The other shares no word with its answer, which
  another project holds in another language: it stops nothing until that project has a `knows`
  line, and then stops all five messages that carried it, with the line in English or in Spanish.
- **The lead's last 400 final messages** (6 days): 116 ask the owner something (200 asks), 284 do
  not. 8 would stop. By hand: 6 pointed at what answered the ask or at the project that held it, 1
  at a related record that did not answer it, and 1 was a false stop, a shared name in a record
  about something else: 1 false stop in 400 messages, none in the 284 that ask nothing. With one
  `knows` line on the project that held the other miss, 14 would stop, the 6 new ones all
  pointing at that project. Before only recorded rows counted, 11 stopped and 3 of them over
  another project's chatter; before a single word on a `knows` line needed to be a name, a plain
  word of the line matched 5 asks about something else.
- **Ten that did not stop**, by hand: the five with asks were new decisions the memory held nothing
  on; of the five without, four ask nothing, and one told the owner to press a button on a settings
  page, an instruction with no "you" in it, which is not read as an ask.
- **Time**, wall clock of the real command started as the hook starts it (a fresh `node` per Stop),
  over the same 400 messages on the whole 33.9k-event log, at a load average under 3: with asks p50
  350 ms, p95 430 ms, at most 678 ms; without, p50 48 ms and p95 50 ms, which is node starting. None
  over the second.

## The why beside the task

A brief says what to do; its why says what it is for, and the why is the part a compaction drops.
`fleet-spawn --why "<one line>"` and `fleet-send --why` (`why` on `fleet_spawn` and `fleet_send`)
put it under the brief the worker reads, and into this memory against the worker's branch: the
spawn's `why`, and for `fleet-send` a `purpose` event, the newest of which wins. The lead's
briefing lists the work in flight that has one under IN FLIGHT, AND WHY, and a project's page shows
it on the branch's line:

```
- api-fix: Re-read the 80 renewals one by one — the billing report needs per-account values
```

A brief to a worker without one prints one line naming the flag, on stdout, where an MCP lead sees
it, and is delivered as before: never a refusal. Not for a nudge, the owner's own words, a send to
the lead, a slash command or the fleet's own messages. A task from before this has no why and shows
as it always did.

## Reads are visible

Every read command and every `fleet_know` call records a `know.read`: the verb, the query, scrubbed
like any other text, the hit count and the calling session.

```
fleet-know reads                  # questions with no answer first
fleet-know reads --since 7d
```

The zero-hit list is what the memory is missing. The same question twice is one row with a count,
and asking for the report is not itself a read. What is not a question stays off it: an event id is
`show` (a bare `fleet-know <id>` too), a word that starts like an option or comes with more words
after it is answered "did you mean find / waiting / history", and a single name that is neither a
project of this machine's nor on record is told the same after its "not recorded". None of those
leaves a line. A project this machine has, with nothing recorded for it yet, still does.

`know.read`, `know.brief` and `session.compact` are notes the memory keeps about itself, and they
stay out of everything else: never folded, so never on a page and never activity on a project; not
searched by `find`, which would otherwise start finding its own questions; never sent to a paired
machine or kept from one. A read still appends a line, so past 64 KB of them the snapshot's mark
moves on, or a log nobody else writes to would be rescanned from the same place by every read.

## Privacy — what a row says, where it was said, and whose account

Three things decide who reads an event:

- **what it says**: sensitive or plain, read from its words every time it is read;
- **the setting of the project and profile it was written in**: `include`, `private`, `sealed` or `exclude`;
- **the account**: a profile is a boundary of its own.

It used to be the setting alone, which decided two different things with one switch. A plain fact
recorded in a private project reached every other lead wrapped in a warning, as if it were a
secret. Meanwhile a line about the owner's own affairs, said in an `include` project, reached
every lead, every paired machine and the inferred pass's vendor, as if it were not.

### The setting

| | recorded | read by the other projects of its profile | read by another vendor's lead (codex…) | sent to a model vendor (layer 3) | crosses a pairing |
|---|---|---|---|---|---|
| **`include`** (the default) | yes | its plain rows, unmarked | its plain rows | its plain rows, with `know-infer` on | its plain rows, when the project is also `share` |
| **`private`** | yes | its plain rows, unmarked | **no** | **never** | **never** |
| **`sealed`** | yes | **nothing**: no row, no count, no name | **no** | **never** | **never** |
| **`exclude`** | **no** | — | — | — | — |

A project's own sessions read everything it wrote, at every level but `exclude`. For a sealed
**profile**, that means every session of the profile.

```
fleet-know privacy                                       # every project and profile, and where each value comes from
fleet-know privacy scratch private                       # one project
fleet-project set scratch know sealed                    # the same switch, beside the project's other settings
fleet-know privacy --profile personal sealed             # a whole profile
fleet-know privacy --profile personal share-with work    # personal's plain rows also reach work's projects
fleet-know privacy --profile personal share-with work --off
fleet-know privacy scratch default                       # back to the profile's value
```

The settings live in files in the fleet dir:

- a project's setting is a marker beside the fleet's others, `<fleet-dir>/<sock>.know`;
- a profile's is `<fleet-dir>/know.privacy`;
- the profiles it shares with are listed in `<fleet-dir>/know.share`;
- with none of them set, a project is `include`.

A sealed profile is a floor: every project in it reads as `sealed`, unless the project is set to
`exclude`. Every writer reads the setting as it writes, so a change applies from the next event,
with nothing restarted.

**Stricter is anybody's to set; looser is not.** A worker may make a project private or seal it.
Only two may open one again, or name a profile in `share-with`:

- the owner at his own terminal;
- a lead of that profile.

Anyone else is refused and nothing is written.

**A read applies the stricter of two answers:** the mark an event was written with, and the
setting now. Making a project private stops its rows crossing a pairing at once, and its plain
rows still reach the profile's other projects. Sealing it hides everything it wrote, from that
moment on. What was written **under** a seal carries the seal itself (the event's `seal` field),
so it stays sealed after the seal is lifted. Switching a project to `exclude` stops new events and
hides the old ones from every answer. They stay in the log, so nothing is deleted, and setting it
back shows them again. Which projects are private or sealed is the owner's call; the switch ships
set to `include` everywhere.

### What a row says: sensitive or plain

`lib/know-sensitive.mjs` reads an event's words for six categories, in English and Spanish:

- immigration and legal status;
- personal money;
- health;
- identity documents and ID numbers;
- the owner's job (employer, colleagues, work clients);
- keys and credentials.

A line the secret table already redacted counts as keys, because the `[redacted:…]` mark it left
is still in it.

The reading has these properties:

- It is deterministic and runs **at read time**, with no model call. It fits the recall's
  one-second budget.
- Nothing about it is stored. Extending the list changes every answer from the next read on,
  with no rewrite of the log.
- The repo ships only broad, generic words. Words about one particular person, such as a visa
  class, an employer or a bank, go in a file outside the repo that this machine's owner writes:
  `$GHOSTFLEET_SENSITIVE_FILE`, else `~/.config/ghostfleet/sensitive.json`, shaped
  `{ "immigration": ["word", "two words", "prefix*"], "money": […], … }`. A file that does not
  parse is ignored, and the generic words still apply.
- **When unsure, sensitive.** A false sensitive costs a lead elsewhere one row, with a line
  saying it exists. A false plain puts the owner's private life in front of every lead. Pricing a
  product is not the owner's money, and the list is narrowed so that a database `migración` or a
  bug's `symptom` is not mistaken for his affairs.

**A sensitive event, at every level:**

- It is shown only to the sessions of the project that wrote it, marked `[private]` with the
  warning beside it.
- Every other project's answer drops it: `find`, `find --semantic`, the recall, the briefing,
  `history`, `waiting` and `fleet_know`.
  - A text answer says only `N private rows in <project> — ask its lead`.
  - The JSON adds `withheld: { "<project>": N }`.
  - The recall counts only what would have been one of its rows: it runs the same pick again
    with the withheld rows put back, so the floor, a full answer's last row, one row per session,
    two per project and the quotes all apply. Counting every match put the line on four answers
    in ten, so it stopped meaning anything.
  - When the rows shown have spent the recall's cap, the lowest of them makes way for the line.
  - There is no text and no id. Neither line appears for a sealed project or for another
    profile, because those are not told the rows exist.
- It never crosses a pairing, is never sent to `know-infer`, and is never shown to another
  vendor's lead.
- A paired machine applies the same rule to what it fetched before. It refuses such a line on
  arrival, and a line already in its cache reaches no reader there and no count. Removing a copy
  already on another disk is `forget --purge` on that machine, and that is the owner's call.

**The exception is a rule scoped to the whole profile.** A sensitive rule written with `--scope
profile` is in the briefing of every project of that profile, marked. It still never reaches
another profile, a pairing or a vendor.

**A correction wins over the reading.**

```
fleet-know mark k2b7e0c4d91a6f358 sensitive              # only its own project reads it
fleet-know mark k9d04a1e7c3b5f682 plain                  # every project of its profile does
```

- `fleet_know` takes the same, as `mark:[ids], as:"sensitive"|"plain"`.
- Anyone may mark a row sensitive. Marking one plain takes the owner or a lead, and a worker's
  attempt is refused with nothing written.
- The last mark wins.
- A mark is an event (`privacy.mark`) in every log that holds the id, so a correction carries to
  every reader at once. Forgetting the event drops its marks too.

### The account is a boundary

"Every project" means every project of the **same profile**. By default nothing crosses between
profiles: no plain row, no sensitive one, and no count. One profile may let another read its plain
rows with `share-with`, which is off until it is set and is stated in `fleet-know privacy`'s
listing (`its plain rows also reach work (share-with)`). It never carries a sensitive row, and a
sealed profile shares nothing whatever its list says. A rule scoped to a profile stays in that
profile.

### Crossing a pairing takes a second switch as well

`fleet-project set <name> pair hide` keeps a project from paired machines altogether, not only
its memory ([mobile.md](mobile.md#several-machines-one-app-fleet-serve-pair)). An event crosses
only when all three of these hold:

- its project is `include` here;
- it is `share` there;
- the event is plain.

`private` and `sealed` keep meaning what the table says, whatever the pairing setting is. A
relation (`depends-on`) that names a hidden project stays on this machine too, even when the
project it belongs to is shared. An event a paired machine fetched before the project was hidden
stays in that machine's copy, as with `private`.

## Secrets

A prompt and a turn's text are stored as written, and the log crosses pairings. So
`record()` replaces token shapes with `[redacted:<kind>]` before anything reaches the disk, at
any depth of the event (a deploy's command, a PR's title, a file path), and before the text cap,
because half a token cut by the cap no longer matches its shape and is still a leak.

The shapes are one table, `SECRET_SHAPES` in `lib/secret-shape.mjs`, which `lib/know.mjs`
re-exports. The mod's ledger scrubs with it too, from a copy in the mod's own folder (the mod can
import nothing outside it) that the suite holds to the source byte for byte. The table covers
private-key blocks, JWTs, Telegram bot tokens, GitHub tokens, `sk-…` keys, AWS keys, Slack
tokens, `Bearer <long>`, and
`password=`/`token=`/`secret=` pairs with a long value. Adding a row is the whole change; the
suite goes red until the row has a sample, which also proves it matches. A value that is a
reference (`$DB_PASSWORD`, `<token>`) or short (`token=abc123`) stays, because a shape that eats
prose would cost more than it saves.

One row is not a token but a URL: an OAuth **sign-in callback**, the redirect that carries a
one-time `code` and a `state` (`scrubCallback`, in the same file). It reaches the log three
ways: in the prompt of a connected app's re-auth step, pasted at the desk for a server signed in
to by hand, and quoted back in a turn's answer. It counts when its query or fragment names `code`
or `state` on this machine's loopback address, or names both on any host. Every value of its query
and fragment becomes `<redacted>`, while the host and path stay, so the record still says a sign-in
to which server happened. A `code=` in prose, `…/search?type=code` and a code with no state on
another host are left as written. Jarvis's said-ledger and fleet-serve's audit log (each row, and
the inbox line beside it) are written with the same function.

The table does not reach back. A line written before it existed stays as it was on this
machine, until `fleet-know find` shows it and `forget --purge` removes it. It is scrubbed again on
its way across a pairing, in both directions, so a line from before the table never crosses as
it was.

## Forgetting

```
fleet-know find <text…>             # prints each event's id at the end of its row
fleet-know forget <event-id>        # the event drops out of every answer
fleet-know forget <event-id> --purge
```

**`forget`** appends a tombstone. The event leaves the graph, `find` and what a paired machine
can fetch; a line landing later under the same id stays out, and the snapshot is rebuilt without
it at once. The line itself stays in the log, so an ordinary forget can be undone by hand.

**`--purge`** is for a real leak: it also rewrites that one line, keeping its id, time and
project and dropping its text. Every other byte of the file stays as it was, torn lines included.
It writes a temp file beside the log and renames it into place, and keeps no backup. A writer
running all the while loses nothing: the copy catches up with what landed behind it, whatever
reached the old file past the rename is carried across after it, and a writer that writes after
that last look sees that its file is no longer the log and writes the line again. That last case
is a window of microseconds, and it lost a line in three purges of ten under a writer in a tight
loop before writers looked. The same line twice is one event. A session that loaded its code
before this has no such look, so it can still lose a line that way until it restarts.

**A paired machine that already fetched the event keeps its copy until it fetches the
tombstone.** A read asks a peer at most every two minutes, and a machine that is asleep asks when
it wakes, so the copy can outlive the forget by that long. A tombstone holds only the id it
covers, so it crosses whatever the project's privacy setting says. When it arrives, the cached
line is rewritten the way `--purge` rewrites one, whether or not the machine that sent it purged
its own.

**A tombstone is scoped to the file it is in**, which is the file holding its target. One that
came from a paired machine lands in that machine's cache and can only take what came from it. If
it applied everywhere, a paired machine could erase this machine's own memory by naming an id.
Forgetting a cached copy here takes it from this machine's cache only: the machine it came from
still holds it, and the next fetch does not bring it back.

`CLAUDE_FLEET_KNOW=off` refuses aloud and writes nothing: off means no writer writes.

## The owner's answers

A question the owner answered is a decision, and a lead that has to ask it again is the failure this
memory exists to prevent. So an answer becomes a `decision` with authority `owner`, carrying the answer
and the question it answered, and the page and the briefing print it as such:

```
- kb52e4ecb1dfaf259 [owner] The owner already answered "2" (Parquet) to: Which format? 1. CSV 2. Parquet
```

Four shapes count, each read off the ledger (`ownerAnswers` in the mod's `hooks/ledger.js`), live as the
ledger is written and again by a backfill:

- **A question of the ledger's own that an answer closed,** by its number, by a yes, or by the words the
  judge quoted (docs/OPERATIONS.md says when each does). Where a turn's questions are items like this, that
  is the only record: a message that closed none of them is not kept as an answer to the list.
- **A reply the owner sent to a turn that asked,** which folds into the ledger item as a `replies` row
  saying who sent it (`source`) and what it answered (`asked`, the numbered list off the end of the turn).
  A row from before those fields existed is not an answer to anything on record: "1" says nothing
  without what it picked, and the item's own text is the owner's ask, not a question put to them. A
  backfill counts those and writes nothing for them. Measured on one machine, every one was a bare digit.
- **A short message right after a numbered question,** which is a new ledger item rather than a reply.
  The question is kept on the item. Past 500 characters it is a new brief, not an answer.
- **A lead's question that a message of the owner's woke.** Only one with a question mark in it. Measured
  on one machine: of 57 wakes, 34 were by a person, and only 1 of those 34 woke an item that asked a
  question at all, so a wake alone proves nothing.

The last three also have to READ as an answer to that question (`answersQuestion`): a bare number or yes,
an answer in the first clause ("do it", "no, neither"), one of the options by its number or its word. Coming
next is not enough, and neither is opening with an answer's word. Both were, and "all pages need a footer",
"si el login falla muestra el error" and "3 tests fail in the suite" each went on record as the owner's
decision on whatever list came before, which never decays and which no lead can supersede. In doubt nothing
is written, and the message is the request it reads as. A decision already stored stays as it is; one the
ledger still holds from the looser reading is not written out again.

A lead's reply to a worker is not the owner's, whatever it says, and neither is anything a worker writes:
an `ack` stays `worker` even when its text claims otherwise. Authority follows the writer and the source,
never the words.

## History

`fleet-know history <project>` is what happened, in order: merged PRs, decisions and rules with who said
them, deploys, keyed facts changing, workers started and finished, and commits nothing else accounts for.
No model reads anything for it. What the suite's fixture fleet prints:

```
acme-api@laptop · work profile · history, newest last, times in UTC
2026-02-12
  16:00  [owner] rule (profile): Every change lands through a PR, reviewed
2026-03-02
  17:20  [lead] decision: Bill the export endpoint per call (no longer holds)
2026-03-03
  10:00  [lead] rule (project:acme-api): Rate limits are per account
2026-03-04
  02:40  [lead] deploy.target = vercel-preview
2026-03-05
  12:01  worker api-fix started on fix/csv-export: a quote-aware CSV writer, column order kept
  12:03  [worker] decision: RFC 4180 quoting; no new dependency
  13:00  PR #1170 merged (fix/csv-export)
  13:02  worker api-fix finished (fix/csv-export)
  13:10  deploy vercel deploy at a1b2c3d4 (master)
  13:12  [lead] decision: Keep the v1 export endpoint until acme-web moves to v2
  13:13  [lead] rule (project:acme-api): Rate limits are per API key, never per account
  13:13  rule closed (project:acme-api): Rate limits are per account — superseded by k861059144ea1cf70
  13:14  [worker api-fix] proposed a rule (project:acme-api): Retry a failed export three times
  13:15  [lead] decision: Bill the export endpoint per row
  13:16  [lead] deploy.target = vercel-production (was vercel-preview)
  13:20  worker docs-pass started on docs/setup-pass: Tighten the README setup section
```

- **Times are UTC, and each line is at the time it happened,** not when it was recorded.
- **`--since` and `--until` take a date or a time.** A bare `--until 2026-03-05` means the whole of that
  day. `--at` stops the list there, and `--known-at` shows only what had been recorded by then.
- **It prints the newest 200 lines of a range,** whatever the range holds, and says what it left out:
  `+60 earlier: --since 2026-01-10 --until 2026-01-12T22:00:00.000Z`, a range that reads exactly the rest.
- **A commit that names a PR already listed is not said twice.**
- **MCP:** `fleet_know` with `history`, `since` and `until`.

Private and excluded projects follow the same rules as the page: an excluded one has no history here, and
a private one says so at the top.

## Backfill

`fleet-know backfill [--profile <p>] [--since <date>] [--dry-run]` fills in history from what the machine
already has on record. It is a command the owner runs. Nothing in the install runs it, and it calls no
model.

| source | what it reads | what it writes |
|---|---|---|
| merged PRs | `gh pr list` per repo: the real merge time, head branch, title, author | `pr.open`, `pr.merge` |
| ledgers | `<fleet dir>/*.ledger`: each item's ask, state, times and proof, and any owner's answer | `request.open`, `request.state`, `decision` |
| spawn manifests | `<fleet dir>/*.manifest.tsv`: worker, branch, task | `spawn`, and `retire` when the worktree is gone |
| the default branch | `git log --first-parent`: commit time, subject, the PR number a subject names | `commit`, a line and no graph node |

- **Valid then, known now.** Each line's `t` is the source's time and its `rec` is this run, so `--at`
  before a backfilled merge says it had not merged, and `--known-at` before the run says nobody knew.
- **A source with no time gets no line.** A manifest row has no time in it, so it borrows the spawn's
  line in `<sock>.brief.tsv`, then the branch's first reflog line, then the first line of a transcript from
  that folder, and past those it is counted as skipped.
- **Once.** A second run adds nothing, and a later run adds only what is new.
- **Never beside what the live hooks saw.** A live writer saw the same merge at a different time, so its
  id differs, and an id alone would file it twice. The log is read first into one key per fact (a PR's
  merge is one key whoever wrote it), and a merge a live writer recorded keeps the live writer's time.
- **Authority does not change.** A ledger item the owner asked for is `owner`, a lead's brief is `lead`, a
  promise is `worker`, and the only `decision` it writes is an [owner's answer](#the-owners-answers). It
  never invents one.
- **A profile that does not record is not read.** Its folder is not opened unless `--profile` names it,
  because recording is turned on per profile, and history is the same data. It prints which it left and
  why. Naming one starts its log. An excluded project is not asked of `gh`, read, or written.
- **`--dry-run` writes nothing,** not a line, not a snapshot and not a read note, and prints the counts per
  source and per project, and how many of the lines would be the owner's decisions.
- **It prints what it skipped, and why:** a session with no project on the list, a row with no time, a
  repo `gh` could not list, a reply of the owner's whose question is not on record.
- **It leaves the graph built.** Every line is older than the snapshot's high-water, so the next read would
  rebuild anyway, and this puts that wait on the command that caused it, not on a session's start.

**It closes what nobody will.** A ledger item still open a week after it was asked is not a live ask: the
session that could close it is gone, and it would sit on the project's page forever. So one older than
that gets an `expired` state at the end of that week, with a reason saying the backfill wrote it. Only for
what the backfill itself opened: an item a live hook recorded is still the live hook's to close. It is the
one line a backfill writes that no source says outright, and it is marked `by: backfill`.

**What it cannot reach.** A paired machine asks a peer for the lines newer than the last one it fetched, and
a backfilled line carries the time it happened. So lines dated before that point do not reach a machine
that has already fetched past it, and its view of this machine goes on without them. This machine's own
answers are not affected.

## Scale

A read costs CPU in proportion to what it answers, not to the square of the log. A read index
over the edges, built once per graph and never saved, replaced a scan of every edge per PR and
per request; `waiting`, a page per project, was the worst of it. The fold has one of its own,
for finding a session's edges when it ends. Neither changes an answer: the index keeps the
graph's order, and a page, `waiting`, `touched` and `find` were compared byte for byte, old against
new, on a 30k-event log, apart from the authority fields this adds.

Wall clock on an Apple M5 Pro at a load average of 5–8, log of many projects
(`test/helpers/know-bench.mjs`, whose `gen` builds one in a scratch home and refuses anything else):

| events | `fleet-know <project>` | `waiting` | `touched` | `find` | `rebuild` |
|---|---|---|---|---|---|
| 3k | 61 ms | 63 ms | 60 ms | 67 ms | 71 ms |
| 30k | 130 ms | 137 ms | 127 ms | 177 ms | 273 ms |
| 90k | 239 ms | 284 ms | 276 ms | 408 ms | 696 ms |

**A backfill is the case a read pays most for,** since every line it adds is older than what the
snapshot has folded. Same machine at a load average of 5–7, a log of 40 projects with a synthetic
backfill added on top (`know-bench.mjs backfill`, which holds more PRs and workers per commit than the
one real machine measured, so it errs on the costly side):

| log | `fleet-know <project>` | `waiting` | `history` | `--known-at` | `rebuild` |
|---|---|---|---|---|---|
| 10k, before | 82 ms | 84 ms | | | 123 ms |
| 30k, after adding 20k | 134 ms | 142 ms | 175 ms | 227 ms | 231 ms |
| 30k, before | 138 ms | 144 ms | | | 294 ms |
| 90k, after adding 60k | 252 ms | 284 ms | 393 ms | 428 ms | 622 ms |

The command rebuilds before it returns, so these are what any read after it costs. Lines landing with
no rebuild, as when a backfill is killed before its last step, cost the next read one rebuild of its
own: 337 ms at 30k and 1,015 ms at 90k, once. `--known-at` folds the log again per read, on purpose,
because the earliest-wins attributes hold one value and cannot be asked what was known then.

**The log is read a line at a time**, in a bounded buffer, so a file past the 512 MB a string can
hold is only a longer read. A torn line, a foreign line, and one past 1 MB are skipped. Measured
on a 1M-event log of 600 MB: a page takes about 3 s, a rebuild about 12 s. The memory that takes
is the graph's, about 2.5 GB there, not the file's.

**The ceiling is now the snapshot.** It is about 60% of the log's size and is saved as one JSON
string, so past a log of roughly 840 MB it cannot be written, and every read rebuilds instead.
Measured on a log of 900 MB: no snapshot on disk, and a page takes about 17 s. Slower, but it
still answers. Rotation (below) is the way past it.

## Paired machines

A machine paired through `fleet-serve` (its `PAIRED HOSTS`) is read through the pairing, the
way the Reviews screen lists a paired machine's runs: `fleet-know` asks each peer's
`GET /api/know/events` over the signed request, tags what comes back with that machine, and
merges it in — so `fleet-know acme-api@vm` is a brief about the VM's acme-api, answered here.

- The peer serves only what is `include` **on the peer**, by its own settings as they are now,
  and the receiving side drops anything marked private again on arrival.
- What was fetched is kept here (`<fleet-dir>/know-peers/<machine>.jsonl`), so a peer that is
  asleep or unreachable answers with its last fetched state, marked **stale** with when it
  was fetched — an answer, never an error. A read asks a peer at most every two minutes, and
  one that did not answer is not asked again for a minute, so a dead peer never makes a brief
  wait out its timeout twice. `fleet-know sync` fetches now.
- A paired host never passes on what it fetched from a third: one hop, as every paired request.
- A forget crosses too, the next time this machine fetches: see [Forgetting](#forgetting).

## Choices made where the design was silent

- **The hook writes detached; every other path writes synchronously.** The Stop hook is on
  the turn's critical path; `fleet-spawn`, `fleet-merged` and the ledger CLI are not, and a
  synchronous write there means the event is in the log before the command returns.
- **A merge's time is when ghostfleet first saw it** — the `fleet-merged` refresh that found it
  merged, or the `gh pr merge` in a turn — not GitHub's `mergedAt`, which would need a network
  call nothing else on this path makes. Seen again later, by another refresh or another
  profile, it is the same merge with the earlier time. A [backfill](#backfill) writes GitHub's time, for
  a merge no live writer saw, and leaves one that was seen alone.
- **A deploy is either recorded by the script that did it, or a command a turn ran.** This
  repo's own `cf-sync` (and `install.sh`, through it) say so themselves, once a sync has
  succeeded: `fleet-know-event deploy target="ghostfleet runtime" commit=<the commit it
  copied>`. That is the only record that knows the commit, because the usual deploy checks a
  commit out, syncs it and re-parks `HEAD` on a tag in one call, so `HEAD` at the Stop is the
  tag. Nothing is written with `CLAUDE_FLEET_KNOW=off`, without a commit to name, or where
  `fleet-know-event` is not in the runtime. Any deploy script can do the same.
  The fallback is a command a turn ran (`vercel deploy`, `fly deploy`, `supabase functions
  deploy`, `npm publish` and their kin, not `--dry-run` or `--help`, and not one whose result
  was an error), at the commit `HEAD` was at that Stop, which is left out when the same
  command moved `HEAD` (`git checkout`, `switch`, `reset`…). When a script's own record of the
  same project landed in the half hour before, the detected `cf-sync` / `install.sh` deploy is
  not added a second time. The page names a deploy by its short target or verb
  (`ghostfleet runtime`, `npm publish`), never by the head of the command line.
- **An open request is shown by its task, not its opening line.** A brief starts with the same
  boilerplate for every worker, so the line shown is the worker's own `fleet-ack` understood
  line, else the sentence under a `## Task` heading, else the first sentence that is not a
  generic opener, else the branch name. Branch lines use the same rule.
- **A PR from outside the fleet waits on the owner.** `fleet-merged` records who opened each
  open PR (a sidecar beside its cache, so the cache's own columns are unchanged). An open PR
  whose head branch no session or spawn manifest owns, or whose author is not the repo's
  owner, is listed under what waits on you: `PR #1190 from outside-dev waits for review`. A PR
  the project's own workers opened keeps the wording of "its worker reported done".
- **The first PR cache a repo gets records only its open PRs.** Its merged ones are history
  whose merge times are unknown, and inventing them would put three hundred merges at the
  moment the cache was first built. A [backfill](#backfill) is where they come from, at GitHub's times.

## What is not built yet

- **Compaction.** The log only grows (a line is a few hundred bytes; a busy fleet writes a few
  thousand a day). Rotating it into segments, with the snapshot as the fold of the closed ones,
  is the next step when it matters, and the way past the snapshot's ceiling under
  [Scale](#scale).
- **Retroactive redaction.** The table applies from the moment it shipped. Older lines are found
  with `find` and removed with `forget --purge`, one at a time.
- **Owner-sourced decisions and rules from a conversation.** `owner` is earned today by a person's
  own terminal, by ledger items the owner asked for, and by [an answer to a question](#the-owners-answers).
  Nothing yet records a decision the owner stated unprompted, or a rule from a prompt, though the fold
  already reads those sources as the owner's, so a lead writes down what the owner said under its own
  `lead`, with `--quote` keeping the words.
- **What a project is, automatically** — from its README, via the inferred pass. Today it is
  `fleet-know describe`.
- **Inferred facts for the other agents.** The pass lives in the Claude Code mod; codex,
  opencode, agy and cursor sessions get every recorded event but no inferred decisions.
- **Private across a pairing as an option.** Today private never crosses; a "private but
  shared between my own machines" setting is a deliberate extension, not a default.
- **A session's last words at SessionEnd.** A session ended mid-turn records the end, not the
  transcript tail since its last Stop.
