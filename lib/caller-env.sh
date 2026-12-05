# lib/caller-env.sh — what a NEW session must never take from whoever started it.
#
# A tmux server's global environment is its first client's, and a client is often a session of
# another fleet: a lead that started a scratch fleet handed the new master its own
# CLAUDE_FLEET_RESUME. The new master tried to resume the lead's live conversation, claude
# refused because it was open in another process, and the pane closed as soon as it opened.
#
# Account and config are NOT here and stay inherited: CLAUDE_CONFIG_DIR, the profile
# (CLAUDE_FLEET_PROFILE), credentials (ANTHROPIC_*, CLAUDE_CODE_OAUTH_TOKEN), CODEX_HOME and the
# tuning knobs. The socket and fleet dir are not here either: agent-here derives them from $TMUX
# and the project that owns it.

# The fleet's per-session values. A launch that means one passes it explicitly with -e.
CALLER_FLEET_VARS="CLAUDE_FLEET_RESUME CLAUDE_FLEET_FRESH CLAUDE_FLEET_WAKING CLAUDE_FLEET_SLOT
  CLAUDE_FLEET_SESSION CLAUDE_FLEET_AGENT CLAUDE_FLEET_EVENT_AGENT CLAUDE_FLEET_MODEL
  CLAUDE_FLEET_MODEL_LAUNCH CLAUDE_FLEET_SEND_REPORT CLAUDE_FLEET_WORKTREE"
# What Claude Code sets in the shell of a running conversation. No launch ever means these.
CALLER_AGENT_VARS="CLAUDECODE CLAUDE_PID CLAUDE_EFFORT CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION
  CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_MESSAGING_SOCKET
  CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_CHILD_NOTES_DIR"

# For the process about to become an agent (bin/agent-here). In a tmux pane a fleet value is
# dropped when it is the SERVER's global one and the session does not set it itself: that is
# the inherited case, whichever launch path made the pane and however long ago the server was
# started. A `-e`, or a value put on the command line that differs from the global one, stays.
scrub_inherited_env() {
  local v waking=""
  for v in $CALLER_AGENT_VARS; do unset "$v"; done
  [ -n "${TMUX:-}" ] && [ -n "${TMUX_PANE:-}" ] || return 0
  # A wake says FRESH on its command line, where it can equal a leftover global one.
  tmux -u show-environment -t "$TMUX_PANE" CLAUDE_FLEET_WAKING >/dev/null 2>&1 && waking=1
  for v in $CALLER_FLEET_VARS; do
    [ -n "${!v:-}" ] || continue
    [ "$v" = CLAUDE_FLEET_FRESH ] && [ -n "$waking" ] && continue
    tmux -u show-environment -t "$TMUX_PANE" "$v" >/dev/null 2>&1 && continue
    [ "$(tmux -u show-environment -g "$v" 2>/dev/null)" = "$v=${!v}" ] && unset "$v"
  done
}

# For the tmux CLIENT that may start a new server, so the server is not born with them (its
# shell tabs would read them too). Sets CALLER_UNSET to `env`'s -u arguments.
caller_unset_args() {
  local v
  CALLER_UNSET=()
  for v in $CALLER_FLEET_VARS $CALLER_AGENT_VARS; do CALLER_UNSET+=(-u "$v"); done
}
