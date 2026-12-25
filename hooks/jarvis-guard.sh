#!/usr/bin/env bash
# ghostfleet — Jarvis has no terminal and edits no files: the second lock on that.
#
# Wired by `fleet-jarvis enable` into JARVIS'S OWN project settings (.claude/settings.json in its
# home), for every tool, as `jarvis-guard.sh --locked`. The first lock is how its session is
# started (bin/claude-here): no built-in tools, and one MCP server that holds its own list. This
# one is for the day a flag is renamed, a plugin adds a tool, or somebody opens a claude in that
# folder by hand: only the tools on Jarvis's list get past it.
#
# Blocking contract: exit 2 with the reason on stderr, which Claude Code hands back to the
# session. FAILS CLOSED, unlike the guards of ordinary sessions: a payload it cannot read, or a
# list it cannot load, is refused. A Jarvis that can do nothing is an inconvenience.
#
# Without --locked it is the old wiring, in the home of a Jarvis from before it had a profile.
# That one keeps its tools while the switch is off, when it is an ordinary project; with the
# switch on it is refused everything, because nothing says which profile it may touch.
HOOK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)"
if [ "${1:-}" != --locked ]; then
  MARK="${CLAUDE_FLEET_JARVIS_DIR:-$HOME/.config/ghostfleet}/jarvis"
  [ -f "$MARK" ] && grep -qsx on "$MARK.enabled" || exit 0
  jsock="$(grep -m1 '^sock=' "$MARK" 2>/dev/null | cut -d= -f2-)"
  _t="${TMUX:-}"; sock="${_t%%,*}"; sock="${sock##*/}"
  [ -n "$jsock" ] && [ "$sock" = "$jsock" ] || exit 0
  echo "jarvis: refused. Jarvis has no terminal, and it only runs from its own home: ghostfleet jarvis" >&2
  exit 2
fi
command -v node >/dev/null 2>&1 || { echo "jarvis: refused. node is missing, so which tool this is cannot be checked." >&2; exit 2; }
node --input-type=module -e '
  import fs from "node:fs";
  import { pathToFileURL } from "node:url";
  const { TOOL_NAMES } = await import(pathToFileURL(process.argv[1]).href);
  const tool = String(JSON.parse(fs.readFileSync(0, "utf8")).tool_name || "");
  const m = /^mcp__ghostfleet__([a-z_]+)$/.exec(tool);
  if (m && TOOL_NAMES.includes(m[1])) process.exit(0);
  console.error(`jarvis: refused. Jarvis cannot use ${tool.slice(0, 80) || "a tool with no name"}: it reads the state of its projects and writes to their leads.`);
  process.exit(2);
' "$HOOK_DIR/../lib/jarvis-scope.mjs" || { rc=$?; [ "$rc" = 2 ] || echo "jarvis: refused. The tool could not be checked." >&2; exit 2; }
