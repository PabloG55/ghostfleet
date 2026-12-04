# Connected apps

A connected app is a phone app you use that signs in to ghostfleet once and can then send one
of your agent sessions messages and read its replies. When it signs in you pick the session and
consent to a **scope**: the MCP tools, the files and the skills a turn it starts may use.

## What a turn an app started may use

A message from an app runs as a turn in the session you picked, and that session usually has
a shell and your files. So the turn the app starts is held to the scope you agreed to, and
everything outside it is refused **for that turn**. The turns you start at the desk are
unchanged.

**How a turn is known to be an app's.** The connect dispatcher delivers the app's message with
the prefix `[app:<client> <turn id>] `. The prompt hook sees that and writes a mark,
`<fleet dir>/<socket>.<session>.app`. It is one JSON line:

```json
{"client":"acme-web","turn":"t_…","allow":{"tools":["mcp__acme_docs__*","mcp__claude_ai_Acme_Docs__*"],"deny":["*__complete_authentication"],"read":["/Users/you/notes/acme.md","/Users/you/skills/acme-docs"],"skills":["acme-docs"]}}
```

The turn's `Stop` removes the mark. The next turn that is not the app's also removes it, because
an Esc ends a turn without a `Stop`.

**The guard.** `hooks/fleet-telegram-guard.sh` is the PreToolUse hook that already holds a
Telegram turn to its allowlist. It runs on every tool call in every session and looks for a
mark on the session's socket. When this session has an app mark, it hands the call to
`lib/connect-guard.mjs`, which decides. A refusal is exit 2 with the reason on stderr. The model
reads that reason, which says what the turn may use, and answers in words. A refused tool is
not an error for the app.

A call is allowed when one of these holds:

- **`ToolSearch`.** It always runs. It only loads tool schemas, and a deferred MCP tool cannot
  be called until it has.
- **An MCP tool that matches a `tools` glob and no `deny` glob.** `*` matches any run of
  characters and `?` matches one. Every other character, `[` included, is itself. A `deny`
  glob refuses a name whatever else would allow it. The fleet's own tools (`mcp__ghostfleet__*`)
  never run in an app turn, even under `mcp__*`. A `fleet_send` to the same session would run
  later as an ordinary turn with every tool. `tools` grants MCP tools only, so a scope that
  says `Bash` or `*` still opens no built-in tool.
- **`Read`, `Glob`, `Grep` or `LS` inside a `read` root.** Every path the call touches must
  resolve inside a root.
- **`Skill`, for a name on `skills`.**

Everything else is refused: the shell, file writes and edits, notebooks, subagents, web fetch
and search, the todo list, questions to the desk, and every other MCP.

**How paths are checked.**

- Each root is resolved once, after symlinks. A path is inside it when its real path is the
  root or under it. A root that is a file covers that file alone. A root written as
  `<folder>/**` means the folder.
- A root at your home directory or above covers nothing. Such a scope would hand the app
  `~/.ssh` under the name of reading your notes.
- Refused before anything is resolved:
  - A relative path.
  - A path with a control character in it.
  - A path with `..` anywhere in it, even one that stays inside a root.

  **Why every `..` is refused.** Take `a/link/../b`. A tool that tidies the path before
  opening it reads `a/b`. The kernel follows `link` first, then goes up from wherever that
  landed. One of those readings can stay inside a root while the other leaves it. So a path
  the two could read differently is refused instead of guessed at. Give the path without the
  `..`.
- The path must then resolve, by the kernel's own answer (`realpath`). A file that does not
  exist, or a link that points nowhere, is refused.
- A symlink is followed:
  - one inside a root that leads outside is refused;
  - one outside that leads into a root is allowed.
- `Grep` and `Glob` with no `path` search the working directory, so that directory must be
  inside a root too.
- A folder that `Grep`, `Glob` or `LS` searches is walked first. Every symlink under it must
  land inside a root, and the walk follows a link into its target folder. Claude Code's `Glob`
  follows links in some modes, so a link to `~/.ssh` inside a root would otherwise put
  `~/.ssh` in the search. A folder of more than 20,000 entries is refused as too large to
  check.
- A `Glob` pattern, or `Grep`'s `glob`, may not start with `/` or `~` or contain `..`. Claude
  Code rebases an absolute pattern onto another folder. Give the folder as `path` and a
  relative pattern.

**It fails closed.** A mark the guard cannot trust refuses everything except `ToolSearch`.
That covers a mark that:

- does not parse;
- holds more than one record;
- is empty or a dangling link;
- has no `allow` object;
- has a field that is not a list of plain strings.

A `deny` the guard cannot read must not turn into "deny nothing". So one bad field makes the
whole mark bad, not just that field empty. An empty list grants nothing. A machine with no
`node` refuses every call in an app turn, and so does a runtime missing
`lib/connect-guard.mjs` or a check that crashes. The only way a call gets through is a check
that ran and allowed it.

**One turn with two marks.** If a turn carries a Telegram mark as well, a call must pass both.
So two marks never add up to more than either one allows.

**What it costs.** A tool call in a session with no mark pays one pass over the fleet
directory in the C locale, about 1 ms. It does not start a process. That pass replaced the two
per-kind globs the Telegram guard had, which cost 4 to 5 ms under a UTF-8 locale on bash 3.2.
The whole hook, measured on a 2100-entry fleet dir, went from 12.2 ms to 8.5 ms per call. A
call in an app turn also pays one `node` start.

**What it is not: a sandbox.** An MCP tool the scope names runs with that MCP's own authority,
its write tools included. The guard decides which tools the turn may call. It does not decide
what those tools do.

To see what an app's turn may use, in the words the refusal uses:

```bash
node lib/connect-guard.mjs --may <fleet dir>/<socket>.<session>.app
```

### Under codex

codex runs the same guard: `hooks/codex-fleet-event.sh` hands it every PreToolUse, and codex
blocks a call when the guard exits 2. Three things differ:

- **`write_stdin` is not checked.** It types into a process an earlier turn left running, and
  codex sends no PreToolUse for it. An app turn cannot start a shell, but it could type into
  one a desk turn left open. This is the same gap
  [the Telegram guard has](TELEGRAM.md#3-link-a-session-and-wire-the-guard).
- **Reading files and skills give a codex session nothing.** codex reads files with its shell
  and has no `Read`, `Glob`, `Grep`, `LS` or `Skill` tool. Its shell is refused, so under
  codex an app turn can use only the scope's MCP tools.
- **The model calls tools from a script.** Each tool a script calls goes through the guard on
  its own, and a refused one fails the script with the guard's reason.
