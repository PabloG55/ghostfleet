# Running Codex and OpenCode sessions in the fleet

**Status:** design, not yet implemented. Tracking branch `feat/multi-agent-sessions`.

## Is it possible

Yes, and most of the fleet doesn't care. The substrate — a tmux server per project,
worktrees, the Node grid, scheduling, pause/resume, the inbox — has nothing to do with
Claude. It moves panes around and reads their text.

What *is* Claude-specific is four things, and they're the whole job:

| # | Coupling | Where | Applies to Codex / OpenCode? |
|---|----------|-------|------------------------------|
| 1 | **Launch + resume** — `exec claude --resume <id> --dangerously-skip-permissions --model …`, transcript discovery under `$CLAUDE_CONFIG_DIR/projects/<enc-cwd>/*.jsonl`, `--fork-session`, `claude agents --json` | `bin/claude-here` | No — each CLI has its own resume model |
| 2 | **Busy detection** — a regex over Claude's spinner: `… (9m 31s · ↓ 34.4k tokens)`, `esc to interrupt` | `bin/fleet-grid.mjs` (`BUSY_RE`), `bin/fleet-send`, `bin/fleet-worktrees`, `bin/fleet-spawn` | No — different UIs, different text |
| 3 | **`need-you` / `done` events** — Claude Code hooks (`Notification`, `Stop`, `SessionStart`, `UserPromptSubmit`, `SessionEnd`) wired into each config dir by `install.sh` | `hooks/fleet-event.sh` | Not Claude's contract — opencode has a plugin bus, and codex has had its own hooks since 0.166.0 ([codex hooks](#codex-hooks)), so each needs a bridge |
| 4 | **Budget metering** — scrapes `NN%(` (the 5h usage figure) out of Claude's status bar to park workers at the ceiling | `bin/fleet-governor` (`pct_of`) | No — no equivalent signal |

The governor's OTHER ceiling is deliberately not on this list. **Machine metering** —
`kern.memorystatus_vm_pressure_level` and the process table vs `kern.maxproc` — reads
kernel counters rather than a pane, so it needs no adapter and already governs a fleet
of any agent, Claude or not. Where budget metering asks *whose account is this and what
does its status bar say*, the machine ceiling asks a question every agent answers the
same way: how much of this box is left.


Everything else — `fleet-spawn`, `fleet-worktrees`, `fleet-pause`/`resume`, `fleet-schedule`,
`fleet-cycle`, the grid, profiles — is agent-agnostic already.

## The shape

An **agent** is a new per-session axis, orthogonal to the existing *profile* axis. Profile
answers *whose account*; agent answers *which CLI*.

Each agent supplies one adapter:

```
launch      argv to start it, fresh
resume      argv to continue the conversation for this cwd (or "" = unsupported)
busy_re     regex identifying "generating" in a captured pane
hooks       does it emit need-you/done into the fleet's event file?
budget      can we read a usage percentage out of the pane?
```

That table is the entire abstraction. `claude-here` becomes the `claude` adapter rather
than the only path, and the four Claude-specific sites above consult the adapter for the
session's agent instead of assuming.

## What degrades, and it must degrade honestly

This matters more than the feature. A signal that silently never fires looks identical to
one that works — the repo has been bitten by exactly that before, which is why
`CLAUDE.md` says to check a claimed signal in *both* directions.

*(Updated after the research below. OpenCode degrades far less than this section originally
assumed; Codex degrades to nothing, because it could not be run at all.)*

- **Hooks.** OpenCode **does** push events (`permission.asked` → `need-you`, `session.idle`
  → `done`), so it does not fall back to heuristics — see Q2. Codex was unverified then, so
  it was wired for pane-only detection, and its card must not render a confident "ready" it
  hasn't earned. *(Superseded 2026-11-10: codex pushes events through its own hooks outside
  a work profile, see [codex hooks](#codex-hooks). The pane detectors stay as the fallback
  and as the only witness for the dialogs that come before its first hook.)* The grid shows the agent on the card so an unknown state is legible as "we can't
  tell for this agent" rather than "idle".
- **No budget signal.** True for both. The governor meters a shared Claude account. It must
  treat non-Claude sessions as unmeterable and skip them — never park them on a reading
  taken from a different agent's pane, and never count them toward the ceiling.
- **Resume semantics differ.** `claude-here` guarantees re-opening a session resumes its
  conversation. OpenCode matches this via cwd-scoped `--continue` (verified). Codex resumes
  by the id `codex-here` recorded, since codex-cli 0.160.1 (measured 2026-10-10, below).
- **Tools, and (for opencode) no instructions.** Since 2026-08-27 every agent has the
  `fleet_*` tools. codex stopped degrading on both counts this line used to list on
  2026-11-10, measured on codex-cli 0.166.0: `install.sh` links
  `skill/ghostfleet-orchestrate` into `$CODEX_HOME/skills/`, and lists the session's fleet
  variables in codex's MCP table as `env_vars`, so a call with no `project` finds its own
  fleet through the scrubbed environment codex starts MCP servers with. opencode still has
  the tools without the skill, and cursor must still name the project. See Q4 for the
  measurements. Hooks are unaffected by any of it — MCP is tools, hooks are push events,
  and codex's arrive separately, through its own `hooks.json` ([codex hooks](#codex-hooks)).
- **A missing busy regex is not "never busy".** An agent with no validated detector is
  reported as *unknown*, never as idle — the always-idle failure mode is the one this repo
  has been bitten by before.

## Selecting an agent

- `fleet-spawn <name> --agent opencode` — per worker
- `CLAUDE_FLEET_AGENT=opencode` — env, honoured by the session launcher
- the card shows the agent whenever it isn't claude
- default stays `claude`, so nothing changes for anyone who ignores this

`fleet-spawn` refuses an unknown agent, and refuses a known one whose binary isn't on
PATH, *before* it creates a worktree — a half-built worker whose pane dropped to a
shell is worse than a clear error. It also prints a warning when the chosen adapter is
unverified or can't resume.

## What a non-Claude master actually loses

The plumbing to run a project's master on `codex` or `opencode` has been there for a while
and was unreachable from any screen — the answer to "make the master opencode" was *edit
`~/.config/ghostfleet/projects` by hand*. It is a picker now, on the phone's **add project**
sheet and on its **per-project settings** row, and as an `AGENT` column on the TUI's `,`
page. Only **installed** agents are offered: an option that cannot run is worse than a
missing one, because picking it leaves the next master dead at `exec agent-here` with
nothing on screen to say why.

**Probed on this machine on 2026-08-26**, and the MCP rows re-probed on the 27th when that
wiring landed, because the cost of the choice is the part that had to be established rather
than guessed:

| | claude | opencode | codex | agy | cursor |
|---|---|---|---|---|---|
| fleet event hooks | ✅ `settings.json` | ✅ `opencode-fleet-event.js` | ✅ `$CODEX_HOME/hooks.json`, trusted in `config.toml` (working + done + need-you + the phone sign-in capture; **not** in a work profile's fleet) | ✅ `~/.gemini/config/hooks.json` (done + working; no permission event) | ✅ `~/.cursor/hooks.json` (done + working + need-you on an error; no permission event) |
| ghostfleet MCP registered | ✅ per profile, in `.claude.json` | ✅ `opencode.jsonc` | ✅ `~/.codex/config.toml` | ✅ `~/.gemini/config/mcp_config.json` | ✅ `~/.cursor/mcp.json` |
| …and a call with no `project` finds its own fleet | ✅ | ✅ | ✅ through `env_vars`, since 0.166.0 | ✅ | ❌ **name it every time** |
| orchestrate skill | ✅ symlinked into `<profile>/skills/` | ❌ | ✅ symlinked into `$CODEX_HOME/skills/`, since 0.166.0 | ✅ `~/.gemini/config/skills/` | ✅ `~/.cursor/skills/` |
| a send while it is busy | ✅ queued by the fleet, its own turn | pasted, not queued | ✅ `codex queue`, its own turn, since 0.166.0 | pasted, not queued | pasted, not queued |
| `fleet-list`'s MODEL column | ✅ | `-` | ✅ model/effort from its rollout, since 0.166.0 | `-` | `-` |
| resume across a pane kill | ✅ | ✅ | ✅ by recorded id, since 0.160.1 | ✅ | ✅ |

agy was added on 2026-10-01 and cursor on 2026-10-06, both measured the same way — see
[agy](#agy-antigravity-cli) and [cursor](#cursor-cursor-agent) below.

The MCP row went green for all three on 2026-08-27, and the row under it is what that did
*not* buy. **MCP gives tools; hooks give push events**, and one is not a substitute for the
other: a codex master can now call the fleet — list it, send to it, spawn into it — and
still cannot tell it anything. No inbox row, no master woken, its status read from its pane
exactly as before. "You can see it, you will not be told." *(Superseded for codex on
2026-11-10: its own hooks now push those events outside a work profile, see the first row
and [codex hooks](#codex-hooks). The point stands: they came from hooks, not from MCP.)*

The third row was codex's own behaviour until 2026-11-10, and is now the installer's job.
codex starts an MCP server with a **scrubbed environment**, so nothing the session exported
reached the tools and `fleet_list` with no arguments could not tell which fleet it was in.
codex-cli 0.166.0 forwards each name its table lists in `env_vars` that the session has set,
and `install.sh` writes that list. A session started before the re-install keeps the server
it started with, and must still name the project. Q4 has the transcripts.

What that costs in practice is composed from the five capability fields rather than
written out per agent, so a fourth agent gets its warning by declaring them — and a clause
that stops being true is shrunk rather than left standing, which is what happened to the
"no fleet_* tools" line on the 27th, and to codex's "must name the project" and "no
orchestrate skill" on 2026-11-10 (codex-cli 0.166.0):

```
$ fleet-agent caveat claude     (empty — nothing is given up)
$ fleet-agent caveat opencode   no orchestrate skill: it has the fleet_* tools but not the
                                instructions, so it will not drain the inbox or dispatch
                                siblings unless you tell it to
$ fleet-agent caveat codex      no fleet events in a work profile's fleet, where its status
                                is read from its pane; elsewhere only once codex trusts the
                                hooks install.sh wires
```

The codex `no resume` clause was shrunk away on 2026-10-10. Re-measured on codex-cli 0.160.1
in a scratch fleet: the rollout is written as the conversation goes, not on a clean exit — a
codeword survived a kill-server between turns, a kill mid-turn kept that turn's message, and
`codex resume <id>` reopened it, appending to the same file under the same id. Since codex
0.160.1 had no hooks to say which rollout is its own, `codex-here` starts `lib/codex-rollout.mjs`
beside it, which records the rollout the codex process holds open (lsof, or `/proc` on Linux)
as `<fleet dir>/<id>.json` in the claude hook's shape — so restart, a lost-session reopen, an agent switch
and the phone all find a codex conversation by id, never by "newest in this folder".

Both pickers print that beside the option and the TUI column carries the short form.
**Shipping the option silently would be worse than not shipping it** — a fleet whose codex
master never reaches the inbox reads as broken rather than as degraded.

## What shipped

| Piece | Where |
|---|---|
| the adapter table + per-session agent marker | `bin/fleet-agent` |
| launcher dispatch (default path unchanged) | `bin/agent-here` |
| OpenCode launch/resume | `bin/opencode-here` |
| Codex launch | `bin/codex-here` |
| OpenCode → fleet events | `hooks/opencode-fleet-event.js` |
| agy launch/resume | `bin/agy-here` |
| agy → fleet events | `hooks/agy-fleet-event.sh` |
| cursor launch/resume | `bin/cursor-here` |
| cursor → fleet events | `hooks/cursor-fleet-event.sh` |

A session's agent is recorded in `<sock>.<session>.agent`, alongside the existing
`.parked` / `.sched` / `.notify-lead` markers and socket-namespaced for the same
reason: every project has a `master`. **Absent means claude**, so every session that
already exists, and every code path that has never heard of agents, stays on the
default with no migration.

The four coupling sites now ask the adapter: `bin/claude-here` (via `agent-here`),
busy detection in `fleet-grid.mjs` / `fleet-send` / `fleet-worktrees` / `fleet-spawn`,
the event bridge, and `fleet-governor`'s metering.

### Keeping the default honest

Claude's three busy regexes are transcribed **verbatim** from the pre-adapter code and
were diffed byte-for-byte against `git show HEAD` to prove it. `fleet-grid.mjs --plain`
on three live Claude fleets produces output identical to the old grid once the new
AGENT column is removed. Claude never goes through an adapter lookup at all — its
pattern is inlined and `agent-here` execs `claude-here` directly.

### Traps found while wiring it, worth not re-introducing

- **An empty busy regex must never reach `grep -E`.** `grep -qE ""` matches every
  line, so an agent with no detector would report as permanently *busy*. Every call
  site guards for it and reports *unknown* instead.
- **`-s <socket>` is mandatory when one fleet touches another.** `fleet-agent` prefers
  the live `$TMUX` server like the rest of the fleet, but `fleet-spawn` routes workers
  to their *owning* project's socket, which is often not the lead's. Resolving from
  `$TMUX` there filed the marker under the caller's fleet and the worker came back as
  plain claude. `-s` is accepted anywhere after the subcommand, because accepting it in
  only one position is the same silent-wrong-answer trap.
- **The grid resolves `fleet-agent` as its own sibling, not through PATH.** A PATH miss
  made every non-claude agent lose its detector and silently fall back to the last
  hook status — wrong, with no error anywhere.
- **OpenCode republishes a user message after `session.idle`.** Treating each copy as a
  new turn rewrote `ready` back to `working` a second after finishing, so a done worker
  looked permanently busy. The plugin de-dupes by message id.
- **`set -u` + an empty bash array kills the pane on macOS.** bash 3.2 treats
  `"${empty[@]}"` as unbound and aborts, so `CLAUDE_FLEET_YOLO=0` (or simply no model)
  made the launcher exit instead of starting the agent. The new launchers expand
  through `${a[@]+"${a[@]}"}`; `claude-here` only gets away with the bare form because
  it never sets `-u`. Found by testing the yolo switch in *both* positions — the
  default path was fine, which is exactly why the opt-out needed exercising too.

### Known rough edges

- `fleet-send`'s submit confirmation parses Claude's `╭ … ╰` input box. OpenCode's
  input box is drawn differently, so confirmation falls back to the busy check. In
  practice the turn starts and busy goes true, which confirms it; only a turn that
  finishes faster than the poll can emit a spurious "could not confirm submit"
  warning. The prompt still lands.
- `fleet-agent installed` reports an agent whenever its binary is on PATH. "On PATH" is
  not "works" — see the codex note below, where the binary was on PATH and every
  invocation died until a first-launch dialog was cleared.
- The OpenCode bridge is installed globally into `~/.config/opencode/plugin/`. It is
  inert without `CLAUDE_FLEET_SOCK`, so ordinary `opencode` use is unaffected.

## Open questions — answered

Measured 2026-08-01 against **OpenCode 1.18.11** on macOS. Every OpenCode claim below was
produced by running the real binary; the captures are quoted verbatim. **Codex could not be
run on the day these were taken** — see the codex section, which records both what that
turned out to be (a first-launch dialog, not a missing binary) and the two things about
codex that are still genuinely unverified.

### Q1. Stable, resumable session id pinned to a cwd?

**OpenCode: yes — better than expected.** Sessions get a stable `ses_*` id and are stored in
SQLite at `~/.local/share/opencode/opencode.db`, table `session`, which carries a
`directory` column — a real cwd pin, the same thing `claude-here` reconstructs by encoding
the cwd into a transcript path.

Three separate resume affordances, all real:

| Flag | Behaviour |
|------|-----------|
| `--continue` / `-c` | continue the last session **for this directory** |
| `--session <ses_…>` | continue exactly that id |
| `--fork` | branch instead of appending (pairs with either of the above) |

The load-bearing question was whether `--continue` is cwd-scoped or globally "newest", because
a global one would resume worker A's conversation inside worker B's checkout. **Verified in
both directions**: two git repos, a codeword planted in each, `repoB`'s session created last.

```
$ cd repoA && opencode run --continue "What codeword did I ask you to remember?"
ALPHA                     # NOT BRAVO — did not take the globally-newest session
$ cd repoB && opencode run --continue "What codeword did I ask you to remember?"
BRAVO
```

So `--continue` alone gives the fleet correct per-worktree resume, and `--session` gives
`fleet-open <id>` an exact pin. This is parity with `claude --resume`.

**Caveat, and it bites:** `opencode session list` is **not** cwd-scoped — run from an unrelated
directory it still lists every session in the data dir. Only the *resume* path is scoped. Do
not build "which session belongs to this worktree" on top of `session list`; read the
`directory` column, which is authoritative.

### Q2. A notification we can turn into `need-you`?

**OpenCode: yes, a real push — no heuristics needed.** Plugins are **auto-discovered** from
`.opencode/plugin/*.js` (project) — no `opencode.json` entry required, which matters because
it means the fleet can install its event bridge per-worktree without editing user config. A
plugin exports an async function and returns hook handlers; a catch-all `event` hook sees
every event on the bus.

Proven by writing a probe plugin and reading what actually fired:

```
LOADED directory=…/repoA worktree=…/repoA
EVENT session.created  {"sessionID":"ses_04175caffffe…","info":{…,"directory":"…"}}
EVENT session.idle     {"sessionID":"ses_04175caffffe…"}          # exactly once, at end of turn
EVENT permission.asked {"id":"per_fbe8ba6f9001…","sessionID":"ses_0417462e1ffe…",
                        "permission":"bash","patterns":["python3 -c \"print(6*7)\""],…}
```

That is a direct mapping onto the fleet's existing event vocabulary:

| Fleet event | OpenCode event |
|-------------|----------------|
| `need-you`  | `permission.asked` |
| `done`      | `session.idle` (fired once per completed turn) |
| session id / cwd registration | `session.created` |
| error       | `session.error` |

So OpenCode does **not** degrade to pane-only. It gets pushed blocked-detection, the same
class of signal Claude Code hooks provide.

### Q3. What a pane actually looks like — captured, not guessed

`tmux capture-pane -p` against a live OpenCode TUI, 200x50. Three states, all real:

**WORKING** (footer line, mid tool-call):
```
 ⬝⬝⬝⬝⬝⬝■■  esc interrupt                                  12.5K (6%)  ctrl+p commands    • OpenCode 1.18.11
```

**IDLE** (same line once the turn ended — the interrupt hint is replaced by the cwd):
```
 /private/tmp/…/scratchpad/repoA                          13.8K (7%)  ctrl+p commands    • OpenCode 1.18.11
```

**BLOCKED** on a permission prompt:
```
 ┃  △ Permission required
 ┃    # Shell command
 ┃  $ python3 -c "print(6*7)"
 ┃   Allow once   Allow always   Reject          ctrl+f fullscreen  ⇆ select  enter confirm
```

Findings that change the adapter design:

- The busy token is **`esc interrupt`**, *not* Claude's `esc to interrupt`. The existing
  `BUSY_RE` would never match an OpenCode pane — a silent always-idle, exactly the failure
  mode `CLAUDE.md` warns about. Each agent needs its own regex.
- Checked in both directions: `grep -c 'esc interrupt'` is **≥1 while generating** and
  **0 when idle** and **0 while blocked** on the permission prompt.
- Blocked correctly reads as *not working*, so `need-you` is not masked by the busy check —
  and `△ Permission required` / `Allow once` gives a **pane-level blocked detector** as a
  fallback for when the plugin isn't installed.
- Do **not** use elapsed time as a busy signal here. OpenCode prints `· 22.1s` on the message
  header **after** the turn completes — the opposite of Claude, where the timer means live.

**Budget:** the footer's `13.8K (7%)` is *context window* usage and `$0.00 spent` is session
cost. Neither is Claude's 5h account window. There is no equivalent signal, so OpenCode
sessions must be treated as unmeterable — never counted toward the ceiling, never parked on a
reading taken from a Claude pane.

### Codex — the "could not be executed" was a dialog, not a limitation

> **Corrected.** This section said codex was *not runnable on this machine* — every
> invocation, `codex --version` included, dying with `ENOENT` on a vendored native binary —
> and concluded that no answer for codex could be evidence-backed. **The binary was there.**
> macOS Gatekeeper was holding it at a first-launch quarantine dialog, and an unanswered
> dialog looks exactly like a missing file to anything that only reads the exit status. With
> the dialog cleared codex runs, and it has since been measured: it reads an image from a
> path (`docs/attachments.md` §2), its busy and idle panes are captured as fixtures
> (`test/fixtures/codex-*.txt`) and its detectors are asserted against them in both
> directions, and the capability matrix above was probed against a running binary.
>
> The correction is kept visible rather than edited away, because the failure mode is real
> and will recur: a first-launch dialog on a machine nobody is looking at is
> indistinguishable from a broken install, and "not runnable" was an *inference* printed
> beside measurements. What remains genuinely unverified for codex is narrower and is marked
> as such below.

What was established without executing it, and still stands:

- `~/.codex/sessions/YYYY/MM/DD/rollout-<ISO8601>-<uuid>.jsonl` exists on disk with 19 real
  rollout files, so sessions *are* persisted per-conversation with a UUID in the filename —
  suggestive of a resumable id, but whether `codex resume <id>` pins to a cwd is **untested**.
- `~/.codex/config.toml` is real TOML and already carries per-directory state
  (`[projects."/path"] trust_level`), so a `notify` key has somewhere to live.
- Codex's `notify` hook is documented as a program invoked with a JSON argument; it is the
  plausible `need-you` bridge, but **nothing here was observed firing.** *(Superseded
  2026-11-10: codex has real hooks now, measured in [codex hooks](#codex-hooks), and
  `notify` is not used.)*
- Its `notify` hook is still **not wired**, which is the `❌ fleet event hooks` row in the
  matrix above: a codex master's status is read from its pane, and a question it asks may
  never reach the inbox. *(Superseded 2026-11-10: that row is ✅ now, through codex's hooks.)*
- `codex resume <id>` pinning to a cwd remains **untested**, and the matrix records the
  consequence rather than the mechanism: recycling a codex pane loses the conversation.
  *(Superseded 2026-10-10: resume is by recorded id now, which needs no cwd pinning, and
  0.160.1 survives a pane kill — see the capability matrix.)*

Its busy and idle pane text is no longer unknown — the fixtures are in `test/fixtures/` and
the detectors run against them in both directions, which is the bar CLAUDE.md sets for
calling a signal reliable. The event bridge, the piece that was missing, landed 2026-11-10
(resume landed 2026-10-10). The matrix above states both at the point where the choice is made.

### Q4 (answered 2026-08-27). MCP registration — wired; its one asymmetry closed 2026-11-10

`install.sh` registers the fleet's MCP server for **all three** agents now:

| agent | where | how |
|---|---|---|
| claude | `<config dir>/.claude.json`, **once per profile** | `fleet-mcp wire`: one shared HTTP server per profile (docs/OPERATIONS.md), stdio as the fallback |
| codex | `~/.codex/config.toml`, **once, globally** | `codex mcp add ghostfleet -- node <server>`, then an `env_vars` line by hand (since 2026-11-10) |
| opencode | `~/.config/opencode/opencode.jsonc`, **once, globally** | jq — not `opencode mcp add`, see below |

One registration per CLI is correct rather than a compromise: for Claude a profile *is* a
config dir, while codex and opencode keep a single global config and have no per-profile
equivalent. The server does not carry a fleet — `mcp/fleet-mcp.mjs` resolves which fleet
and profile it serves from the session's `CLAUDE_FLEET_SOCK` / `CLAUDE_CONFIG_DIR` at
runtime, and `agent-here` exports both per session — so one entry serves every fleet and
every profile.

**Until 2026-11-10, `fleet_list` from a codex session needed an explicit `project`; from
opencode it did not.** That was the one asymmetry. It is codex's behaviour rather than a gap
in the wiring, and the wiring now works around it (below). As measured on 2026-08-27, by
*calling* the tool, not by reading `codex mcp list`:

```
# codex, CLAUDE_FLEET_SOCK exported, fleet_list with no arguments:
mcp: ghostfleet/fleet_list (completed)
fleet-list: no socket (run inside a fleet session, or pass -s <socket>)

# codex, same session, fleet_list(project: "ghostfleet"):
SESSION                STATUS
ci                     ready
docs-sync              working
master                 ready       …

# opencode, CLAUDE_FLEET_SOCK exported, fleet_list with NO arguments:
SESSION                STATUS
install-nonint         working    (you)          <- resolved its own fleet
```

codex launches an MCP server with a **scrubbed environment**, so nothing the session
exported reaches the server unless the table asks for it.
`-c shell_environment_policy.inherit=all` does not change it — that policy governs codex's
shell tool, not its MCP children. Measured on codex-cli 0.166.0 (2026-11-10) by a stub
server that dumped `env` from a real session: the child gets `HOME LANG LOGNAME PATH SHELL
TERM TMPDIR USER` (and `__CF_USER_TEXT_ENCODING` on macOS), then the table's static `env`,
then each name listed in `env_vars` that the session has set. `codex mcp add` writes only
`command` and `args`, its `--env` pins values rather than naming variables, and `env_vars`
has no flag, so `install.sh` adds the line itself and keeps it only once `codex mcp get
--json` reads it back. One session, one turn, the same call to two registrations of the same
server, one with the list and one without:

```
# codex 0.166.0, fleet_list with NO arguments
with env_vars:      SESSION                STATUS     MODEL
                    master                 working    ?
without:            fleet-list: no socket (run inside a fleet session, or pass -s <socket>)
```

A session started before that install, or a config an older `install.sh` wrote, still has
the scrubbed server: there, name the project on every call (`fleet_list(project: …)`,
`fleet_send(project: …, …)`), and `fleet_send`'s `reply_to`, which needs a resolvable self,
is unavailable. `mcp_self` in `bin/fleet-agent` is `yes` for codex now; cursor's is `no`.

**Why `opencode mcp add` is not used.** It exists and takes a command after `--`
(undocumented in its `--help`), but it cannot be pointed at a file: with
`XDG_CONFIG_HOME` set it created a directory literally named `undefined` in the working
directory, and with `HOME` set it ignored it and wrote the invoking user's real
`~/.config/opencode/opencode.jsonc`. Both exited 0 printing "added to <path>", one of them
naming a path it had not written. A tool that reports success while writing elsewhere
cannot be tested without editing the developer's own config, so the installer writes the
JSONC itself — the same fallback it already has for `.claude.json`. A `.jsonc` that jq
cannot parse (it may hold comments) is left untouched, with the entry printed for pasting.

**MCP is tools; hooks are push events.** Wiring MCP gives codex no hooks: it writes no
inbox row, wakes no master, its status is still read from its pane, and nothing tells the
session the fleet exists. "You can see it, you will not be told" was exactly as true for
codex after this as before, until its hooks arrived on 2026-11-10 (the matrix row above).
opencode has both halves and reaches near parity, minus the skill. The skill was
Claude-only when this was written. agy and cursor read the same `SKILL.md`, and so does
codex since 2026-11-10 (codex-cli 0.166.0: its `$` picker lists it, and
`$ghostfleet-orchestrate` puts it into the turn), so opencode is the one left with the tools
and without the instructions for using them.

**Already-running sessions do not gain the tools.** A stdio MCP server is spawned once per
session and lives as long as it, and Claude reads its MCP config only at start, so a session open when the installer ran keeps the server
it started with. `install.sh` says this in its own output, because the person who needs it
has usually just re-run the installer to fix exactly this.

## codex hooks

Measured 2026-11-10 against **codex-cli 0.166.0** on macOS, in a scratch `CODEX_HOME` with a
recording hook registered for every event, over five short real turns in a tmux pane: two under
`--dangerously-bypass-approvals-and-sandbox`, one with a hook made to hang, one sandboxed
`read-only` with `--ask-for-approval on-request` so that a command outside the workspace had
to ask, and one interrupted with Esc. The payloads are kept as `test/fixtures/codex-hook-*.json`,
re-pointed at placeholder paths and otherwise verbatim. A claim read in codex's source rather
than seen from the binary says so.

Everything above that says codex "supplies no hooks" was true of 0.160.1 and is not of 0.166.0.

**Where.** `$CODEX_HOME/hooks.json` (`~/.codex` by default), or `[hooks]` tables in
`config.toml`; codex warns when one layer has both, and merges them. `codex features list`
prints `hooks  stable  true`. The shape:

```json
{ "hooks": { "Stop": [ { "matcher": "(optional)", "hooks": [
    { "type": "command", "command": "'/path/to/hook' Stop", "timeout": 30 } ] } ] } }
```

Fourteen events: `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`,
`PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `SubagentStart`,
`SubagentStop`, `Stop`, `Interrupt`, `PreModelRequest`, `PostModelRequest`. **There is no
`Notification`**, and a name codex does not know is ignored without a word, so a handler filed
under Claude's name for it would never run and nothing would say so.

**Trust, or nothing runs.** A hook codex has not been told to trust does not run. The TUI opens
on a "Hooks need review" screen before the composer, and "Continue without trusting" starts the
session with its hooks off: no error, the session just tells the fleet nothing. Trust lives in
`config.toml`, one table per handler:

```toml
[hooks.state."/Users/you/.codex/hooks.json:stop:0:0"]
trusted_hash = "sha256:…"
```

The key is the file, the event in snake case, the group's index and the handler's index. The
hash is sha256 over the handler group as compact JSON with sorted keys: `event_name`, `matcher`
when there is one, and `hooks`, each with `type`, `command`, `timeout` and `async`. A hash
computed that way by hand was accepted: the session opened straight onto the composer and the
hook ran. It covers the **command string, not the script's bytes**, so editing the script needs
no new trust and moving it does. And it is keyed by **position**: a group inserted ahead of
another moves the other's key, and that one asks again. The `timeout` in the hash is the one
codex runs with, after its cap: raising `Interrupt` from 3 to 30 kept its record, while moving
`Stop` from 30 to 31 brought the review screen back.

The screen comes up **after** the first frame of the main one, so a check that reads the
pane as soon as the composer appears sees no dialog either way. Read it a few seconds later. A
first pass here made that mistake and passed a changed hook as trusted; the control above is
what caught it. A fleet session stopped there reads as need-you: the dialog's first option
line, `› 1. Review hooks`, is in codex's `blocked_re`, captured at 120, 56 and 30 columns
(`test/fixtures/codex-hooks-review-0166-*col.txt`), where the prose wraps and that line does not.

`install.sh` writes both halves (`lib/codex-hooks.mjs`, called from `register_codex_hooks`):
ours after the user's own groups, one record per handler computed as above, and nothing else
in either file. Seven records codex wrote from its own dialog are in
`test/fixtures/codex-hook-trust.json`, and the suite holds the computation to them. The
seventh is `PostToolUse`, registered with Claude's matcher `mcp__.*__authenticate` so that
the phone sign-in's capture (`docs/MCP-LOGIN.md`) starts no process for any other tool. It
was taken alone in a second scratch home, the same way. The hash computed with the matcher
was the one codex wrote; the same handler without it hashes differently, so a matcher is part
of the record, and changing one is a re-trust. Whether codex's matcher is a full or a partial
regex match was not measured, because no turn called an MCP tool. Either reading lets an
`…__authenticate` call through and keeps every other tool name out. The capture checks the
whole name again, anchored, before it writes anything. On a
scratch `CODEX_HOME` with a user hook already trusted, codex started with no review screen
after the install, brought it up when one record was altered, and started with none after
`node lib/codex-hooks.mjs uninstall`, which left `hooks.json` byte-identical and
`config.toml` different only by the counter codex had bumped itself. A `config.toml` that
defines a table twice stops codex from starting at all (`duplicate key`), so codex re-reads it
after every write, and a write it cannot read is undone.

**How it runs.** `$SHELL -lc '<command>'`, a login shell, with the payload as JSON on stdin.
codex ignores a broken pipe, so a hook may exit without reading it. The hook's parent is
codex. On unix the session's environment passes through: `CLAUDE_FLEET_SOCK`,
`CLAUDE_FLEET_SLOT`, `CLAUDE_CONFIG_DIR`, `$TMUX` and `$TMUX_PANE` all arrived (the source
clears it on other platforms). Handlers for one event run in order; the recording hook took
40–50 ms each. `timeout` is in seconds, 600 when unset, and `SessionEnd` and `Interrupt` are
clamped to 3 (source).

**Payloads.** Every event carries `session_id`, `transcript_path`, `cwd`, `hook_event_name`,
`model` and `permission_mode` (`bypassPermissions` under yolo, `default` otherwise).
`session_id` is the thread id, the one `codex resume` takes, and `transcript_path` is that
thread's rollout, `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`.

| event | adds |
|---|---|
| `SessionStart` | `source` (`startup`) |
| `UserPromptSubmit` | `turn_id`, `prompt` |
| `PreToolUse` | `turn_id`, `tool_name`, `tool_input`, `tool_use_id` |
| `PermissionRequest` | `turn_id`, `tool_name`, `tool_input` (`command`, `description`) |
| `PostToolUse` | what `PreToolUse` has, plus `tool_response` (a string) |
| `Stop` | `turn_id`, `stop_hook_active`, `last_assistant_message` |
| `Interrupt` | `turn_id` |
| `PreModelRequest`, `PostModelRequest` | `turn_id`; `Post` adds `status`, `error`, `token_usage` |

A shell command's `tool_name` is `Bash`, with `tool_input.command`. An edit is `apply_patch`,
with the whole patch in `tool_input.command` and no file path. An MCP tool is
`mcp__<server>__<tool>`. Typing into a command that is already running (`write_stdin`) fires no
`PreToolUse` (source).

**The model calls its tools from JavaScript.** On 0.166.0 with its default model, every shell
command in these turns arrived as a custom `exec` tool whose input is a script:
`text(await tools.exec_command({cmd: "echo probe-one"}))`. The `exec` call itself fires no
`PreToolUse`, since codex fires one only for function-shaped calls (`registry.rs`,
`pre_tool_use_payload`). Each tool the script calls fires its own `PreToolUse`, and that is
the `Bash` above. Asked to list its globals, the script had no `fetch`, `require`, `process`,
`Deno`, `XMLHttpRequest` or `WebSocket`. It had the standard library plus codex's `tools`,
`ALL_TOOLS`, `text`, `image`, `audio`, `load`, `store`, `notify`, `exit` and timers. So it reaches
outside only through `tools.*`, and every such call is checked. What `image` and `audio` will
read was not probed.

**When.** `SessionStart` is lazy: it fires at the first prompt, not at launch, so a codex pane
nobody has spoken to has fired nothing. `Stop` fires once per finished turn and never mid-turn:
22 samples of a turn running a 12-second command saw none until it ended. Esc fires
`Interrupt` and **no** `Stop`. `PermissionRequest` fires after `PreToolUse` when the sandbox
would ask; a handler that decides nothing leaves codex to draw its own dialog.

**What a hook can say back.**

- `SessionStart` and `UserPromptSubmit`: `{"hookSpecificOutput": {"hookEventName": …,
  "additionalContext": "…"}}` reaches the model. A codeword given as SessionStart context and
  another given as UserPromptSubmit context were each repeated back. The rollout files the
  context as a `developer` message.
- `PreToolUse`: `"permissionDecision": "deny"` blocks the tool, even under
  `--dangerously-bypass-approvals-and-sandbox` (observed: "The command did not run; it was
  blocked by the recording hook"). Exit 2 with a reason on stderr also blocks, observed with
  the Telegram guard. The script's `exec_command` came back as `Script failed … Command blocked
  by PreToolUse hook: [fleet] This turn came from the owner on Telegram, and Bash is not on
  the channel's allowlist…`, the command did not run, and the model told the owner so. But exit 2 with **empty** stderr, any other status, or a hook that times out is a
  *failed* hook, and **the tool runs**: a `PreToolUse` made to sleep past a 5-second timeout
  showed "hook timed out after 5s" and the command ran. A guard there fails open on a crash or
  a hang, as Claude's does.
- `Stop` can tell codex to keep the turn going, so a bridge must print nothing there.

## agy (Antigravity CLI)

Measured 2026-10-01 against **agy 1.2.14** on macOS, signed in, in tmux panes at 30, 40,
56, 80, 120, 140 and 200 columns. Everything below was observed, not read off docs; where
agy's own embedded docs disagreed with the binary, the binary won.

**One configuration root.** agy reads `~/.gemini/config/` globally: `hooks.json`,
`mcp_config.json` and `skills/<name>/SKILL.md`. So `install.sh`'s `register_agy` gives it
all three halves from one place — events, tools and the orchestrate skill — which makes it
the one non-claude agent with the skill. `fleet-agent caveat agy` is empty.

**Events.** agy has lifecycle hooks (`PreToolUse`, `PostToolUse`, `PreInvocation`,
`PostInvocation`, `Stop`), JSON on stdin, JSON expected on stdout. `hooks/agy-fleet-event.sh`
translates the two that matter into the payload `hooks/fleet-event.sh` already reads and
pipes it through, so the inbox, sub-lead routing, lead wake and reply-to relay are the same
code for every agent:

| agy event | fleet event |
|---|---|
| `PreInvocation`, `invocationNum` 0 | `UserPromptSubmit` → working, un-park |
| `PreInvocation`, later | working |
| `Stop`, `terminationReason` contains "error" | `need-you` |
| `Stop`, otherwise | `ready` + `done` |

Measured with a probe hook: one turn that called three tools fired `PreInvocation` with
`invocationNum` 0, 1, 2, 3 and then one `Stop` with `terminationReason: "NO_TOOL_CALL"` —
upper case, where the embedded docs say `model_stop`. The hook inherits the session's
environment (`CLAUDE_FLEET_SOCK`, `CLAUDE_FLEET_SLOT`, `$TMUX`, `$TMUX_PANE` all arrived).
**There is no permission-asked event**, so a tool prompt is seen only on the pane.

Two traps, both measured:

- **A `PreToolUse` handler that prints `{}` denies the tool.** `decision` is required, and
  every tool call in the probe session came back "tool call denied by pre-tool hook". The
  bridge registers no `PreToolUse`, and the suite asserts it stays that way.
- **agy's own transcript is not Claude's shape** (one step per line, the model's text in a
  `PLANNER_RESPONSE` step's `content`), so the bridge writes the turn's last response into a
  fleet-side `<sock>.<slot>.agy.jsonl` in the shape the grid reads, as the opencode bridge does.

**The pane.**

```
⣟  The system ensures safety by preventing simultaneo...      <- working: spinner at column 0
esc to cancel                    Gemini 3.8 Flash · high       <- footer while a turn runs
? for shortcuts                  Gemini 3.8 Flash · high       <- footer when idle
```

The footer is the obvious busy signal and the wrong one: it **still says `esc to cancel`
while a permission dialog waits on a human**, so it reads a blocked worker as working. The
spinner line is present in every working frame (366 of them, all eight braille glyphs,
always followed by two spaces) and absent from the dialog, so `busy_re` is the spinner at
column 0. agy indents its own prose by two, which is what keeps a model writing *about* a
spinner from matching. `blocked_re` is the dialog's `Requesting permission for:` or the
trust prompt; `ready_re` is the idle footer — not the `> ` composer, which the trust dialog
also draws.

**Resume.** `agy -c` is cwd-scoped (codeword in repoA, newer conversation in repoB, `-c`
from each answered with its own) and survives a pane kill (codeword planted in a TUI pane,
tmux server killed, `-c` recalled it). `agy --conversation <id>` with an id that does not
exist **warns and starts a fresh conversation, exit 0**, so `agy-here` checks for
`conversations/<id>.db` and refuses instead.

**Trust.** Every folder agy has not seen opens on "Do you trust the contents of this
project?", `--dangerously-skip-permissions` does not cover it, and trust is **not**
inherited — a fresh folder under an already-trusted `$HOME` still asked. Every new worktree
would therefore come up on the dialog and have its brief typed into it, so under yolo
`agy-here` appends the worktree's physical path to `trustedWorkspaces`, the same answer the
dialog records — the shape `codex-here` already uses for codex's trust table.

## cursor (`cursor-agent`)

Measured 2026-10-06 against **cursor-agent 2026.10.01-e373342** on macOS, signed in on a free
plan, in tmux panes at 30, 40, 56, 80, 120, 140 and 200 columns, and then as a real worker:
`fleet-spawn --agent cursor` into a scratch project on its own socket and its own fleet dir.
Where cursor's bundled docs and the binary disagreed, the binary won.

The installer puts it at `~/.local/bin/cursor-agent` **and** `~/.local/bin/agent`. The second
name is generic enough to be anything on another machine's PATH, so the fleet runs only
`cursor-agent`.

**One configuration root, shared with the IDE.** `~/.cursor/` holds `hooks.json`, `mcp.json`
and `skills/<name>/SKILL.md`, and `install.sh`'s `register_cursor` writes all three. The
Cursor IDE reads the same files, so every write merges into them, and the first time a file
that already existed is changed its original is copied to `<file>.pre-ghostfleet` — once,
never refreshed by a later run. `CURSOR_CONFIG_DIR` moves cursor's settings and chats but
**not** these two JSON files, whose paths it builds from the home directory; the installer
follows the binary, not the variable.

**It also runs Claude's hooks.** cursor's hook loader reads `~/.claude/settings.json`
beside its own `hooks.json` (Claude-compatibility, on by default, no switch found) and the
orchestrate skill from `~/.claude/skills/` the same way. The hooks get **cursor's** payload:
cursor's event names (`stop`, `beforeSubmitPrompt`, `sessionStart`), no `cwd`, cursor's
transcript. Before this change a cursor session in a fleet pane was therefore already writing
records through `fleet-event.sh`: measured, one landed in the live fleet dir with status
`working`, an empty cwd, and the slot of the pane that launched the session. `fleet-event.sh`
now drops any payload that carries `cursor_version`. The bridge's own payload never does, and
the check reads the key, not the bytes, so a Claude prompt that merely mentions the key is
unaffected.

**Events.** `hooks/cursor-fleet-event.sh` is registered for two of cursor's events and
translates them into the payload `fleet-event.sh` reads, like the agy bridge:

| cursor event | fleet event |
|---|---|
| `beforeSubmitPrompt` | `UserPromptSubmit` → working, un-park, arm a reply-to relay |
| `stop`, `status: "error"` | `need-you`, with the transcript's own error text |
| `stop`, otherwise | `ready` + `done` |

A probe hook on every event showed the order of one turn: `beforeSubmitPrompt`, then the tool
events, then `afterAgentResponse` and `stop` in the same second and in **either order**. So the
card's last message is read at `stop` from cursor's transcript, not taken from
`afterAgentResponse`. That transcript is almost Claude's shape, keyed on `role` where the grid
reads `type`, so the bridge appends the turn's last assistant text to a fleet-side
`<sock>.<slot>.cursor.jsonl`. The error mapping was seen for real: the free plan refuses every
named model ("Free plans can only use Auto"), and that turn ended `status: "error"`. **There is
no permission-asked event**: `beforeShellExecution` fires before cursor's own approval check,
the same for a command it will allow as for one it is about to ask about. Every event carries
the account's email (`user_email`). The bridge passes on only the named fields, and the suite
checks that the address reaches no file.

**The pane.**

```
 ⠰⠰ Working                                                <- working: two braille cells at column 1
  → Add a follow-up                       ctrl+c to stop   <- the composer, WHILE a turn runs
  → Add a follow-up                                        <- the composer when idle
```

- **busy** is the spinner line: one space, a two-cell braille spinner, a space, the phase
  (`Working`, `Running`). Across 333 frames it matched all 129 working frames and nothing else.
  The composer's `ctrl+c to stop` is never drawn without the spinner, but the spinner sometimes
  appears without it: the first frame of a turn draws the spinner a beat before the hint.
  Neither is drawn while the permission dialog waits, so cursor does not have agy's footer
  trap. Column 1 is the prose guard, because cursor indents everything it prints by two.
- **A still frame lied.** The first captures resized the pane every quarter second, and
  every one froze on `⠀⠞`, so the first regex spelled U+2800 as the spinner's first cell.
  A turn left alone at one width animated through eight frames (`⠀⠞ ⠰⠰ ⠘⠆ ⠰⠳ ⠠⠜ ⠘⠤ ⠠⠛ ⠘⠣`).
  That regex missed 21 of the turn's 25 working frames, and the grid called the worker ready
  three seconds before it finished.
- **…and "any glyph" was too loose.** Overcorrecting, the next regex took the spinner as a run
  of anything but letters and digits, and signing in leaves ` ✓ Login successful!` above the
  fresh composer: column 1, one space, a glyph, a capitalised word. Busy outranks ready, so a
  just-signed-in worker read working while it sat idle. The spinner is now the braille block
  (U+2800–U+28FF) and nothing else; `cursor-idle-after-login.txt` is that pane.
- **ready** is the placeholder alone on its line. `→ Add a follow-up` is also drawn while
  the turn runs, with the stop hint after it, so a placeholder match alone read every busy
  pane as ready.
- **blocked** is the dialog's `Run this command?` (at column 1), the trust box's live
  selector `▶ [a] Trust this`, or the prompt Escape opens (next bullet). Not the trust box's
  title: once answered, the box stays on screen, title and all, with `⏳ Trusting
  workspace...` in place of the selector, above a composer that is ready.

**The permission dialog** (with `CLAUDE_FLEET_YOLO=0` only) is keyed by **letters**: `→ Run
(once) (y)`, `Add … to allowlist? (tab)`, `Run Everything (shift+tab)`, `Skip & tell the agent
what to do instead (esc or n)`. The selected option uses the composer's own arrow.
`lib/permission-dialog.mjs` reads it at every width and fingerprints it the same at 30, 56
and 80 columns. It returns no typeable options, as for opencode: the phone sends an option and
then Enter, and Enter after `y` would land in the composer. **Escape is half a decline.**
Measured on a live worker, it opens `→ Tell the agent what to do instead (Enter to send, empty
to skip, Esc to cancel)`. A second Escape goes back to the dialog, and Enter on the empty line
completes the skip ("The shell command was blocked"). So `fleet-answer` names both keys, and
the second is answerable on its own because that line is no longer a permission dialog.
`fleet-answer --key Enter` on the dialog itself was refused.

**Resume.** `--resume <chatId>` reopens exactly that chat, and it survives a pane kill:
a codeword was planted, the pane killed, and `fleet-restart --reopen` relaunched with
`--resume <id>` and the codeword came back. The id is the hooks' `conversation_id`, so the
record carries it. **An unknown id is not refused.** cursor opens an empty chat under it, with
no warning, and creates `chats/<md5>/<id>/` while it does, so the directory existing proves
nothing. `cursor-here` requires that chat's `meta.json` to say `"hasConversation": true`.
Chats live at `<config>/chats/<md5 of the physical cwd>/<id>/`. `--continue` is cwd-scoped,
but in a checkout with no chat it **exits 1** ("No previous chats found."), which would close
the pane. So `cursor-here` uses it only when that hash directory holds a chat that took a turn,
and starts a fresh one otherwise.

**Trust and approvals.** Every folder cursor has not seen opens on the trust box, and
`--force` does not cover it. Under yolo, `cursor-here` passes `--force --trust
--approve-mcps`. None of the three is written back to `cli-config.json` (measured: no diff
after a `--force` turn). **`--model` is**: one launch with it rewrote the account's default
model, so every later cursor session, the owner's own included, came up on it. `cursor-here`
never passes `CLAUDE_FLEET_MODEL`; pick cursor's model with `/model` inside the session.

**MCP: tools, not its own fleet.** cursor starts the ghostfleet server without the session's
environment, which codex does too unless its table lists the names in `env_vars` (install.sh's
has since 2026-11-10). A real worker with `CLAUDE_FLEET_SOCK`, `$TMUX` and
`CLAUDE_FLEET_PROJECTS` exported called `fleet_list` with no arguments and got `fleet-list: no
socket`. Naming the project resolved it from the default projects file, not the one the session
had exported. So `mcp_self` is `no`, and that is the whole of `fleet-agent caveat cursor`.

**Worth knowing before pointing cursor at a repo with commit rules.** cursor's
`cli-config.json` has `attribution.attributeCommitsToAgent` and `attributePRsToAgent`, both on
in the account measured. The fleet does not change them, and what they add to a commit was
not measured.
