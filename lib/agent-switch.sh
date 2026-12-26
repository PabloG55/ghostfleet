#!/usr/bin/env bash
# agent-switch.sh — move a RUNNING session (a project's master, or one sub-master) onto
# another agent, and back again without losing either conversation.
#
#   agent-switch.sh request <fleet-dir> <sock> <slot> <agent>[:<model>] [<project>]
#                                    what `fleet-project agent` and `fleet-model` run: record
#                                    the wish, start the watcher, return at once.
#                                    CLAUDE_FLEET_SWITCH_MESSAGE rides along, sent after the
#                                    handoff exactly as given
#   agent-switch.sh watch   <fleet-dir> <sock> <slot> [<project>]
#                                    the watcher: waits for the turn to end, then switches
#   agent-switch.sh state   <fleet-dir> <sock> <slot>
#                                    one line for a UI: `switching <agent>`, `rotating`,
#                                    `failed <msg>`, or nothing
#   agent-switch.sh request <fleet-dir> <sock> <slot> rotate [<project>]
#                                    ROTATION (bin/fleet-rotate, lib/rotate.mjs): the same agent
#                                    on a FRESH conversation, seeded with a handoff of the fleet's
#                                    state. Same wish file, same watcher, same wait for idle, same
#                                    hold on the server and the same way back if the new one never
#                                    comes up — a rotation is a switch to the agent already running
#
# ── WHY A SETTING HAD TO REACH A RUNNING PROCESS ─────────────────────────────
# CLAUDE_FLEET_AGENT is read once, by agent-here, when the tmux session is created. So the
# AGENT setting only ever applied to the NEXT master, and a project set to codex went on
# answering as claude with the setting reading as broken. Changing the agent now replaces
# the agent process under the same session name — card, socket, worktree and markers are
# all derived from the name, so nothing else moves (same reasoning as fleet-restart).
#
# ── WHY IT WAITS, AND WHY IN THE BACKGROUND ──────────────────────────────────
# Killing a pane mid-turn throws the turn away, and for codex the whole conversation with
# it. So a switch asked for while the session works is PENDING until its pane has read
# idle for IDLE_N consecutive samples, and only then fires. It always fires from this
# detached watcher, even when the session is already idle: the settings screen runs
# `fleet-project` synchronously, and a switch that waits on an agent booting would freeze
# the TUI for as long as the boot takes.
#   The pending marker holds only the LATEST wish. Changing it again before it fires
# rewrites the marker; changing it back to what is running deletes it, and the watcher,
# which re-reads the marker every sample, exits without touching anything.
#
# ── FILES, all in the profile's fleet dir, all keyed <sock>.<slot> ───────────
#   .switch          the pending wish, `<agent>` or `<agent>:<model>`. Present = "switching
#                    to <agent>…". A model with the same agent is a relaunch on the same
#                    conversation under the new model (codex has no in-place switch here)
#   .switch.msg      the owner's message to deliver with the switch, verbatim, if one came
#                    with it (CLAUDE_FLEET_SWITCH_MESSAGE): sent after the handoff, never
#                    trimmed, and to the old agent if the new one does not come up
#   .switch.pid      the watcher's pid, so a second request does not start a second one
#   .switch-failed   one line: why the last switch did not happen (cleared by the next
#                    request and by a switch that succeeds)
#   .switch.log      the watcher's own trail, appended
#   .convs.json      THE CONVERSATIONS THIS SLOT HAS HAD, ONE PER AGENT:
#                      { "claude":   {"id": "<session id>", "model": "haiku", "ts": 1790000000},
#                        "codex":    {"id": "",             "model": "",      "ts": 1790000600} }
#                    Written for the OUTGOING agent before its pane is killed, merged, never
#                    pruned. Keyed by agent rather than "the newest record for this slot"
#                    because every agent's hooks write records under the same (sock, slot):
#                    after a stint on another agent, the newest record is not claude's, and
#                    `--resume` of it would open the wrong conversation or none. `model` is
#                    kept because CLAUDE_FLEET_MODEL is vendor-specific — `haiku` passed to
#                    codex is an error — so it is dropped on the way out and restored on the
#                    way back. An empty `id` still records that the agent was here, which is
#                    what lets the settings screen warn that codex will start fresh.
#
# ── THE THREAD GOES OVER (lib/handoff.mjs) ───────────────────────────────────
# The incoming agent used to start from nothing but a one-line "you are now the master". Now
# it gets the session's conversation itself, budgeted and without a model call: in full when
# it has never been here, and when it has (its own conversation resumed, below) only what
# happened since it was left. Codex takes it as native history where its CLI can
# (`codex app-server` thread/inject_items, then `codex resume` of that thread); everything
# else takes it as the first prompt. Each handoff is kept under <fleet-dir>/handoffs/ and
# written to the fleet's memory as a `handoff` event. The fleet's memory blocks (briefing,
# recall, ledger) are never in it: the readers do not take hook context, and the incoming
# agent gets its own briefing from its own SessionStart.
#
# ── NEVER --continue ─────────────────────────────────────────────────────────
# The incoming agent resumes ONLY by its own recorded id (CLAUDE_FLEET_RESUME, the path
# fleet-restart uses — read its header for why --continue reaches the wrong conversation in
# a checkout with several). With no id, or an agent whose `resume` field is not yes, it
# starts with CLAUDE_FLEET_FRESH=1 —
# not the launcher's "newest in this cwd" discovery, which is --continue by another name.
#
# ── NEVER NO MASTER ──────────────────────────────────────────────────────────
# A missing binary is caught BEFORE the kill and the running agent is left alone. A new
# agent that dies or never reaches its prompt is killed and the OLD one relaunched on its
# own recorded id; the setting is put back to match what is running, and the reason is left
# in .switch-failed for the settings screen to show.
set -uo pipefail

src="${BASH_SOURCE[0]}"
while [ -L "$src" ]; do t="$(readlink "$src")"; case "$t" in /*) src="$t" ;; *) src="$(dirname "$src")/$t" ;; esac; done
LIB_DIR="$(cd "$(dirname "$src")" && pwd)"
BIN_DIR="$(cd "$LIB_DIR/../bin" && pwd)"
SELF="$LIB_DIR/agent-switch.sh"
# shellcheck source=lib/session-idle.sh
. "$LIB_DIR/session-idle.sh"

IDLE_N="${CLAUDE_FLEET_SWITCH_IDLE_N:-3}"          # consecutive idle samples before firing
POLL="${CLAUDE_FLEET_SWITCH_POLL:-1}"               # seconds between samples
READY_SECS="${CLAUDE_FLEET_SWITCH_READY_SECS:-90}"  # how long a new agent gets to draw a prompt
# THE WISH HAS TO HOLD STILL BEFORE IT FIRES. The settings column is a RING: from claude,
# codex is two presses away and the first one lands on opencode. Without this an idle master
# was switched to opencode by the press that was only passing through it.
SETTLE="${CLAUDE_FLEET_SWITCH_SETTLE:-4}"

cmd="${1:-}"; DIR="${2:-}"; SOCK="${3:-}"; SLOT="${4:-}"
case "$cmd" in request|watch|state) ;; *)
  echo "agent-switch: usage: agent-switch.sh request|watch|state <fleet-dir> <sock> <slot> ..." >&2; exit 2 ;; esac
# Every rm below is under $DIR; an empty one would resolve to a path at the root.
[ -n "$DIR" ] && [ "$DIR" != / ] && [ -n "$SOCK" ] && [ -n "$SLOT" ] \
  || { echo "agent-switch: need a fleet dir, a socket and a session" >&2; exit 2; }
# The session name becomes part of every marker path below.
case "$SLOT" in */*|.*|-*) echo "agent-switch: bad session name '$SLOT'" >&2; exit 2 ;; esac
# The tools below find the fleet through this, so a scratch fleet stays a scratch fleet.
export CLAUDE_FLEET_DIR="$DIR"

K="${DIR:?}/$SOCK.$SLOT"
PENDING="$K.switch"; PIDF="$K.switch.pid"; FAILED="$K.switch-failed"; LOG="$K.switch.log"; CONVS="$K.convs.json"

FA() { "$BIN_DIR/fleet-agent" "$@"; }
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$LOG" 2>/dev/null; }
alive() { tmux -L "$SOCK" has-session -t "=$SLOT" 2>/dev/null; }
# The agent the session is RUNNING, from its marker (the setting is a different thing).
live_agent() { FA of "$SLOT" -s "$SOCK" 2>/dev/null || printf claude; }
# One variable of the session's own environment (what the agent was started with), or empty.
sess_env() {
  local v; v="$(tmux -u -L "$SOCK" show-environment -t "$SLOT" "$1" 2>/dev/null)"
  case "$v" in "$1="*) printf '%s' "${v#"$1="}" ;; esac
}
live_model() { sess_env CLAUDE_FLEET_MODEL; }
# A wish is `<agent>` or `<agent>:<model>`. Tested for the separator, never for emptiness:
# ${w#*:} of a wish with no colon is the whole wish (CLAUDE.md, the leftover lands…).
wish_agent() { printf '%s' "${1%%:*}"; }
wish_model() { case "$1" in *:*) printf '%s' "${1#*:}" ;; esac; }
# The wish is already what runs: same agent, and either no model asked for or that model.
wish_met() {   # wish
  local a m; a="$(wish_agent "$1")"; m="$(wish_model "$1")"
  [ "$a" = "$(live_agent)" ] || return 1
  [ -z "$m" ] || [ "$m" = "$(live_model)" ]
}
MSGF="$K.switch.msg"
HO() { node "$LIB_DIR/handoff.mjs" "$@"; }
ROT() { node "$LIB_DIR/rotate.mjs" "$@"; }

# ── the per-agent conversation map ───────────────────────────────────────────
conv_get() {   # agent field -> value or empty
  [ -f "$CONVS" ] || return 0
  jq -r --arg a "$1" --arg f "$2" '.[$a][$f] // "" | tostring' "$CONVS" 2>/dev/null
}
conv_has() { [ -f "$CONVS" ] && jq -e --arg a "$1" 'has($a)' "$CONVS" >/dev/null 2>&1; }
conv_put() {   # agent id model [transcript] — merged into the map, atomically
  local tmp="$CONVS.$$.tmp" base=''
  [ -f "$CONVS" ] && base="$(cat "$CONVS" 2>/dev/null)"
  [ -n "$base" ] || base='{}'
  # An unreadable map fails --argjson, so the write fails and the caller kills nothing.
  # `file` is the transcript the id lives in, so a handoff later (lib/handoff.mjs) reads the
  # conversation it names without searching two agents' stores for it.
  jq -n --argjson m "$base" --arg a "$1" --arg i "$2" --arg mo "$3" --arg fi "${4:-}" --argjson ts "$(date +%s)" \
     '$m + {($a): ({id: $i, model: $mo, ts: $ts} + (if $fi != "" then {file: $fi} else {} end))}' > "$tmp" 2>/dev/null && mv -f "$tmp" "$CONVS"
  local rc=$?; rm -f "$tmp" 2>/dev/null; return $rc
}

# ── which conversation the OUTGOING agent is in ──────────────────────────────
# claude: ask fleet-hibernate, which reads it off the PROCESS (the recorded id can be stale —
# fleet-restart's header has the measured case), and accept it only with a transcript
# behind it. Prints `<id>\x1f<transcript>` (either may be empty).
# Anything else, or claude when that cannot be established: the newest hook record
# for this (sock, slot) that is not already some OTHER agent's conversation in the map —
# after a stint on another agent the records interleave, and this is what keeps them apart.
outgoing_id() {
  local agent="$1" out lid ltr others
  if [ "$agent" = claude ]; then
    if out="$("$BIN_DIR/fleet-hibernate" --resolve "$SOCK" "$SLOT" 2>/dev/null)" && [ -n "$out" ]; then
      IFS=$'\x1f' read -r lid ltr _ <<< "$out"
      [ -n "$ltr" ] && [ -f "$ltr" ] && { printf '%s\x1f%s' "$lid" "$ltr"; return 0; }
      # Resolved, and it never took a turn: there is nothing to come back to. Falling
      # through to the records would pick this slot's PREVIOUS conversation instead — one
      # the master had already left — and "switching back" would reopen that.
      return 0
    fi
  fi
  # codex: the same question, asked of the rollout its process holds open
  # (lib/codex-rollout.mjs). A codex that never took a turn holds none, and like claude's
  # unresolved case that is "nothing to come back to", not "fall back to an older record".
  if [ "$agent" = codex ]; then
    local ppid_; ppid_="$(tmux -u -L "$SOCK" display-message -p -t "$SLOT" '#{pane_pid}' 2>/dev/null)"
    if [ -n "$ppid_" ] && out="$(node "$LIB_DIR/codex-rollout.mjs" resolve --pid "$ppid_" 2>/dev/null)" && [ -n "$out" ]; then
      printf '%s' "$out"; return 0      # already <id>\x1f<rollout>
    fi
  fi
  others=""
  [ -f "$CONVS" ] && others="$(jq -r --arg a "$agent" 'to_entries[] | select(.key != $a) | .value.id // empty' "$CONVS" 2>/dev/null)"
  # A codex record says so (`agent`), and a record that does not is some other agent's:
  # without this, the newest record for the slot after a stint on codex is codex's, and a
  # switch back to claude would `--resume` a codex id.
  jq -r --arg s "$SOCK" --arg l "$SLOT" --arg a "$agent" \
     'select(.sock == $s and .slot == $l and (.session_id // "") != "")
      | select(if $a == "codex" then .agent == "codex" else (.agent // "") != "codex" end)
      | "\(.ts // 0)\u001f\(.session_id)\u001f\(.transcript // "")"' \
     "$DIR"/*.json 2>/dev/null | sort -t$'\x1f' -k1,1rn | while IFS=$'\x1f' read -r _ id tr; do
       grep -qxF -- "$id" <<< "$others" && continue
       printf '%s\x1f%s' "$id" "$tr"; break
     done
}

# ── launch <agent> in the slot, resumed on <id> or fresh ─────────────────────
# The session's own environment is carried over (CLAUDE_CONFIG_DIR, CLAUDE_FLEET_DIR and the
# rest of what the master was created with), with the four switch variables overridden. A
# per-session -e outranks the server's global value — the reason CLAUDE_FLEET_FRESH is always
# written, never left to whatever the server inherited (fleet-restart's relaunch has the case).
ENV_ARGS=()
capture_env() {
  local line
  ENV_ARGS=()
  while IFS= read -r line; do
    case "$line" in -*|'') continue ;; esac
    case "${line%%=*}" in
      CLAUDE_FLEET_AGENT|CLAUDE_FLEET_RESUME|CLAUDE_FLEET_FRESH|CLAUDE_FLEET_MODEL|CLAUDE_FLEET_SOCK) continue ;;
    esac
    ENV_ARGS+=(-e "$line")
  done < <(tmux -u -L "$SOCK" show-environment -t "$SLOT" 2>/dev/null)
}
launch() {   # agent id model cwd
  local agent="$1" id="$2" model="$3" cwd="$4" fresh=0
  [ -n "$id" ] || fresh=1
  tmux -L "$SOCK" new-session -d -s "$SLOT" -c "$cwd" \
    ${ENV_ARGS[@]+"${ENV_ARGS[@]}"} \
    -e "CLAUDE_FLEET_SOCK=$SOCK" -e "CLAUDE_FLEET_AGENT=$agent" \
    -e "CLAUDE_FLEET_RESUME=$id" -e "CLAUDE_FLEET_FRESH=$fresh" -e "CLAUDE_FLEET_MODEL=$model" \
    "exec agent-here \"$SLOT\"" 2>/dev/null
}
# Up to READY_SECS for the agent's own ready pattern. A session that disappears is a launcher
# that came straight back (agent-here takes the pane down when the agent never got going).
# STOPPED ON A DIALOG IS NOT FAILED TO START. Seen live: codex 0.160.1 came up on "Background
# server has incompatible feature settings", which a human answers in a second, and the
# switch killed it at 90s and rolled back as though it had crashed. While the pane matches the
# agent's blocked_re the clock is paused — up to BLOCKED_SECS — the pending marker stays (the
# row keeps saying "switching to <agent>…") and the grid reads the pane as need-you, so the
# person who asked is shown where to answer. The hold stays on the server throughout.
BLOCKED_SECS="${CLAUDE_FLEET_SWITCH_BLOCKED_SECS:-600}"
WHY_NOT=""
wait_ready() {
  local agent="$1" re bre pane i=0 b=0 max bmax noted=0
  re="$(FA field "$agent" ready_re 2>/dev/null)"
  bre="$(FA field "$agent" blocked_re 2>/dev/null)"
  max=$((READY_SECS * 2)); bmax=$((BLOCKED_SECS * 2)); WHY_NOT="did not reach a prompt in ${READY_SECS}s"
  while [ "$i" -lt "$max" ]; do
    alive || { WHY_NOT="exited before it reached a prompt"; return 1; }
    pane="$(tmux -L "$SOCK" capture-pane -p -t "$SLOT" 2>/dev/null)"
    if [ -n "$bre" ] && grep -qE -- "$bre" <<< "$pane"; then
      [ "$noted" = 1 ] || { log "$agent is waiting on a dialog in $SLOT's pane — the switch finishes once it is answered"; noted=1; }
      b=$((b+1))
      [ "$b" -lt "$bmax" ] || { WHY_NOT="sat on a dialog nobody answered for ${BLOCKED_SECS}s"; return 1; }
      sleep 0.5; continue
    fi
    if [ -n "$re" ] && grep -qE -- "$re" <<< "$pane"; then
      # Held a moment: a launcher that draws a prompt and dies straight after is a failed
      # start too, and the old agent is already gone.
      sleep "${CLAUDE_FLEET_SWITCH_READY_HOLD:-1}"; alive && return 0
      WHY_NOT="exited right after its prompt appeared"; return 1
    fi
    sleep 0.5; i=$((i+1))
  done
  return 1
}
# ── THE SERVER MUST OUTLIVE THE SWAP ─────────────────────────────────────────
# A master is often the ONLY session on its fleet's server, and tmux exits with its last
# session. Killing it took the server down, and the new-session after it started a FRESH
# one: no fleet tmux config, and a global environment copied from whoever ran this — seen
# live when a master switched itself through its MCP server, whose environment differed, and
# codex came up on its sign-in screen under the wrong HOME. A placeholder session holds the
# server across the gap. `_hold-` is hidden like a tab; its sleep ends it on its own if this
# process dies before it can.
HOLD="_hold-$SLOT"
hold_on()  { tmux -L "$SOCK" new-session -d -s "$HOLD" "sleep 600" 2>/dev/null || true; }
hold_off() { tmux -L "$SOCK" kill-session -t "=$HOLD" 2>/dev/null || true; }
kill_slot() {
  local i=0
  : > "$K.asked" 2>/dev/null       # asked for, not a shutdown (hooks/fleet-event.sh, SessionEnd)
  tmux -L "$SOCK" kill-session -t "=$SLOT" 2>/dev/null
  while alive && [ "$i" -lt 20 ]; do sleep 0.1; i=$((i+1)); done
}

# What a session is told when it comes up. FRESH: who it is now and where the state lives,
# and nothing of the old conversation — the fleet's own commands are the state, a summary
# would be a second copy of it that is already stale. RESUMED: one line, because the
# conversation is its own and the only thing it does not know is that it was away.
handoff() {   # to from resumed [carried]
  # A --session switch moves a sub-master, not the project's master; telling it otherwise
  # would have it start acting as the lead of the whole fleet.
  local who="this project's master"
  [ "$SLOT" = master ] || who="the session $SLOT in this fleet"
  local carried=""
  [ "${4:-0}" = 1 ] && carried=" What happened while you were away is handed over above."
  if [ "$3" = 1 ]; then
    printf 'You are %s again, taking over from %s.%s Check fleet-inbox for anything that arrived while you were away.' "$who" "$2" "$carried"
  else
    [ "${4:-0}" = 1 ] && carried=" The conversation so far is handed over above."
    printf 'You are now %s, taking over from %s.%s Run fleet-worktrees and fleet-inbox to see the state of the fleet.' "$who" "$2" "$carried"
  fi
}
send_prompt() {   # text [fleet-send flags…]
  # a prompt typed before the input box is listening lands nowhere (fleet-restart)
  sleep "${CLAUDE_FLEET_SWITCH_PROMPT_DELAY:-2}"
  "$BIN_DIR/fleet-send" -s "$SOCK" "${@:2}" -- "$SLOT" "$1" >/dev/null 2>&1 \
    || log "the handoff prompt to $SLOT did not send"
}

fail() {
  printf '%s\n' "$1" > "$FAILED" 2>/dev/null
  log "FAILED: $1"
}
# The setting follows what is running after a failure, or the next master would try the
# agent that just failed. Project-wide only: a --session switch's setting IS the marker.
revert_setting() {   # agent
  local proj="${PROJECT:-}"
  [ -n "$proj" ] && [ "$SLOT" = master ] || return 0
  local want="$1"; [ "$want" = claude ] && want=--none
  CLAUDE_FLEET_SWITCH_SETTING_ONLY=1 "$BIN_DIR/fleet-project" agent "$proj" "$want" >/dev/null 2>&1
}

do_switch() {
  local wish="$1" to tmodel from bin cwd oid ofile omodel rid rmodel resumed=0 fid fmodel same=0
  local rec="" since="" delivery=prompt carried=0 chome shome nid line msg=""
  to="$(wish_agent "$wish")"; tmodel="$(wish_model "$wish")"
  from="$(live_agent)"
  if [ "$to" = "$from" ]; then
    # Same agent: only a model that differs from the running one is anything to do.
    [ -n "$tmodel" ] && [ "$tmodel" != "$(live_model)" ] || return 0
    same=1
  fi
  bin="$(FA field "$to" bin 2>/dev/null)"
  if [ -z "$bin" ] || ! command -v "$bin" >/dev/null 2>&1; then
    fail "$to is not installed ('${bin:-?}' is not on PATH) — $SLOT stays on $from"
    # The wish is consumed with the refusal. Left in place, the watcher re-read it on its
    # next sample and refused again every two seconds, for as long as nobody changed it.
    rm -f "${PENDING:?}" "${MSGF:?}" 2>/dev/null
    revert_setting "$from"
    return 1
  fi
  cwd="$(tmux -u -L "$SOCK" display-message -p -t "$SLOT" '#{pane_current_path}' 2>/dev/null)"
  [ -n "$cwd" ] && [ -d "$cwd" ] || cwd="$HOME"
  capture_env
  omodel="$(live_model)"
  [ -f "$MSGF" ] && msg="$(cat "$MSGF" 2>/dev/null)"

  # THE RECORD GOES DOWN BEFORE THE KILL. If writing it fails, nothing is killed.
  IFS=$'\x1f' read -r oid ofile <<< "$(outgoing_id "$from")"
  conv_put "$from" "$oid" "$omodel" "$ofile" || { fail "could not record $from's conversation — $SLOT left on $from"; rm -f "${PENDING:?}"; return 1; }
  log "recorded $from conversation '${oid:-none}' (model '${omodel}') for $SLOT"

  rid=""; rmodel="$(conv_get "$to" model)"
  [ -n "$tmodel" ] && rmodel="$tmodel"
  if [ "$(FA field "$to" resume 2>/dev/null)" = yes ]; then rid="$(conv_get "$to" id)"; fi
  [ -n "$rid" ] && resumed=1

  # ── what the incoming agent is handed (lib/handoff.mjs) ──
  # Built while the outgoing agent is idle and still up, so its transcript is complete, and
  # before anything is killed, so a failure here costs the thread and never the session.
  if [ "$same" = 0 ]; then
    [ -n "$rid" ] && since="$(conv_get "$to" ts)"
    chome="$(sess_env CODEX_HOME)"; shome="$(sess_env HOME)"
    rec="$(HO build --dir "$DIR" --sock "$SOCK" --slot "$SLOT" --from "$from" --to "$to" \
             --conv "$oid" --file "$ofile" ${since:+--since "$since"} ${chome:+--codex-home "$chome"} 2>>"$LOG")" || rec=""
    if [ -n "$rec" ] && [ "$(jq -r '.kept | length' "$rec" 2>/dev/null)" -gt 0 ] 2>/dev/null; then
      carried=1
      log "handoff for $SLOT: $(jq -r '"\(.mode), \(.kept|length) of \(.items) items, \(.bytes) bytes"' "$rec" 2>/dev/null) — $rec"
      # Codex, natively where its CLI can: the slice becomes the thread's own history, so it
      # is context codex reads as its past rather than one very long first message.
      if [ "$to" = codex ] && HO native 2>/dev/null; then
        if nid="$(HO inject --record "$rec" --cwd "$cwd" ${rid:+--thread "$rid"} ${chome:+--codex-home "$chome"} ${shome:+--home "$shome"} 2>>"$LOG")" && [ -n "$nid" ]; then
          delivery=native; rid="$nid"
          log "handoff injected into codex thread $nid"
        else
          log "native inject failed — the handoff goes as the first prompt"
        fi
      fi
    fi
  fi
  log "switching $SLOT $from -> $to${tmodel:+ ($tmodel)} ($([ -n "$rid" ] && printf 'resume %s' "$rid" || printf fresh)) in $cwd"

  hold_on
  kill_slot
  # The marker says what the PANE runs, from the moment it runs it: a reader waiting with this
  # (the grid's need-you on a dialog, above all) must read the new agent's pane with the new
  # agent's patterns. The fallback below puts it back.
  FA set "$SLOT" "$to" -s "$SOCK" >/dev/null 2>&1
  if launch "$to" "$rid" "$rmodel" "$cwd" && wait_ready "$to"; then
    hold_off
    rm -f "${FAILED:?}" 2>/dev/null
    [ "$(cat "$PENDING" 2>/dev/null)" = "$wish" ] && rm -f "${PENDING:?}"
    log "switched $SLOT to $to${tmodel:+ ($tmodel)}"
    if [ "$same" = 1 ]; then
      # Its own conversation, resumed under another model: nothing to tell it but the message.
      [ -n "$msg" ] && send_prompt "$msg"
    else
      line="$(handoff "$to" "$from" "$resumed" "$carried")"
      local cargs=(--line "$line")
      [ -n "$rec" ] && cargs+=(--record "$rec")
      [ "$delivery" = native ] && cargs+=(--native)
      # From the file, not from $msg: a command substitution drops trailing newlines, and the
      # owner's message goes over exactly as it was sent. The same is true of the substitution
      # that carries compose's output, so it ends on a sentinel that is taken off after.
      [ -s "$MSGF" ] && cargs+=(--message-file "$MSGF")
      local prompt; prompt="$(HO compose "${cargs[@]}"; printf x)"; prompt="${prompt%x}"
      send_prompt "$prompt"
      [ -n "$rec" ] && HO done --record "$rec" --delivery "$delivery" ${nid:+--thread "$nid"} --cwd "$cwd" 2>>"$LOG"
    fi
    rm -f "${MSGF:?}" 2>/dev/null
    return 0
  fi

  # ── the new agent did not come up: put the old one back, on its own conversation ──
  local why="$WHY_NOT"     # saved: the old agent's wait below overwrites it
  log "$to $why — restoring $from"
  kill_slot
  fid=""; fmodel="$(conv_get "$from" model)"
  [ "$(FA field "$from" resume 2>/dev/null)" = yes ] && fid="$(conv_get "$from" id)"
  if launch "$from" "$fid" "$fmodel" "$cwd" && wait_ready "$from"; then
    hold_off
    FA set "$SLOT" "$from" -s "$SOCK" >/dev/null 2>&1
    fail "$to failed to start ($why) — $SLOT is back on $from${fid:+ (resumed)}"
    [ -n "$fid" ] || send_prompt "$(handoff "$from" "$to" 0)"
    # The owner's message was for whoever answers now; it is not dropped with the switch.
    [ -n "$msg" ] && send_prompt "$msg"
  else
    hold_off
    FA set "$SLOT" "$from" -s "$SOCK" >/dev/null 2>&1
    fail "$to failed to start AND $from did not come back — reopen it: fleet-restart --reopen $SLOT -s $SOCK"
  fi
  rm -f "${PENDING:?}" "${MSGF:?}" 2>/dev/null
  revert_setting "$from"
  return 1
}

# ── ROTATION: the same agent, a fresh conversation, the fleet's state as its first message ──
# Why a slot rotates, where the line is and what the handoff holds: lib/rotate.mjs. Here is only
# the swap, and it is a switch's swap: the outgoing conversation recorded before anything is
# killed, a hold on the server across the gap, the new agent given READY_SECS to draw a prompt,
# and the OLD conversation relaunched on its own id if it never does. Claude only: the handoff
# carries the mod's ledger, which only claude has, and its id is read off the process.
#   The handoff goes as a NUDGE (fleet-send --nudge): the fleet's own message, never an item on
# the new ledger. What it lists as open is already there, carried by `rotate.mjs carry`, and a
# brief would be one more fleet item to prove.
#   The new id is known only once its first turn has written a transcript, so the resume target
# moves after the handoff is sent: until then the old SessionEnd's `.last` still names the old
# conversation, which is the right answer for a pane that dies in those seconds.
ROTATE_ID_SECS="${CLAUDE_FLEET_ROTATE_ID_SECS:-90}"
do_rotate() {
  local from cwd omodel oid ofile hf live nid ntr out i=0
  from="$(live_agent)"
  if [ "$from" != claude ]; then
    rm -f "${PENDING:?}" 2>/dev/null
    fail "rotation is for claude sessions — $SLOT runs $from"; return 1
  fi
  cwd="$(tmux -u -L "$SOCK" display-message -p -t "$SLOT" '#{pane_current_path}' 2>/dev/null)"
  [ -n "$cwd" ] && [ -d "$cwd" ] || cwd="$HOME"
  capture_env
  omodel="$(live_model)"
  IFS=$'\x1f' read -r oid ofile <<< "$(outgoing_id claude)"
  if [ -z "$oid" ] || [ -z "$ofile" ] || [ ! -f "$ofile" ]; then
    rm -f "${PENDING:?}" 2>/dev/null
    fail "$SLOT has no conversation to rotate from yet"; return 1
  fi
  # Built while the old conversation is idle and up, so the ledger it reads is final.
  hf="$K.rotate.handoff"
  live="$(tmux -u -L "$SOCK" list-sessions -F '#{session_name}' 2>/dev/null | grep -v '^_' | paste -sd, -)"
  if ! ROT handoff --dir "$DIR" --sock "$SOCK" --slot "$SLOT" --id "$oid" --transcript "$ofile" --live "$live" > "$hf" 2>>"$LOG" || [ ! -s "$hf" ]; then
    rm -f "${PENDING:?}" 2>/dev/null
    fail "could not build the rotation handoff — $SLOT left on its conversation"; return 1
  fi
  conv_put claude "$oid" "$omodel" "$ofile" || { rm -f "${PENDING:?}"; fail "could not record $SLOT's conversation — not rotated"; return 1; }
  log "rotating $SLOT off $oid ($(wc -c < "$hf" | tr -d ' ') bytes of handoff) in $cwd"

  hold_on
  kill_slot
  if launch claude "" "$omodel" "$cwd" && wait_ready claude; then
    hold_off
    rm -f "${FAILED:?}" 2>/dev/null
    [ "$(cat "$PENDING" 2>/dev/null)" = rotate ] && rm -f "${PENDING:?}"
    # From the file, and with a sentinel: a command substitution drops trailing newlines.
    local text; text="$(cat "$hf"; printf x)"; text="${text%x}"
    send_prompt "$text" --nudge
    while [ "$i" -lt "$((ROTATE_ID_SECS * 2))" ]; do
      out="$("$BIN_DIR/fleet-hibernate" --resolve "$SOCK" "$SLOT" 2>/dev/null)"
      IFS=$'\x1f' read -r nid ntr _ <<< "$out"
      [ -n "$nid" ] && [ "$nid" != "$oid" ] && [ -n "$ntr" ] && [ -f "$ntr" ] && break
      nid=""; sleep 0.5; i=$((i+1))
    done
    if [ -z "$nid" ]; then
      fail "$SLOT rotated, but its new conversation's id was not seen in ${ROTATE_ID_SECS}s — the next relaunch may resume $oid"
      return 0
    fi
    log "$SLOT: $(ROT carry --dir "$DIR" --slot "$SLOT" --from "$oid" --to "$nid" 2>&1)"
    log "$SLOT: $(ROT done --dir "$DIR" --sock "$SOCK" --slot "$SLOT" --from "$oid" --to "$nid" --transcript "$ntr" --cwd "$cwd" 2>&1)"
    log "rotated $SLOT: $oid -> $nid"
    return 0
  fi
  # ── the fresh one did not come up: the old conversation goes back in, resumed ──
  local why="$WHY_NOT"
  log "rotation: the fresh claude $why — resuming $oid"
  kill_slot
  if launch claude "$oid" "$omodel" "$cwd" && wait_ready claude; then
    hold_off
    fail "rotation failed ($why) — $SLOT is back on its old conversation"
  else
    hold_off
    fail "rotation failed ($why) AND the old conversation did not come back — reopen it: fleet-open ${oid:0:8} --into $SLOT --force"
  fi
  rm -f "${PENDING:?}" 2>/dev/null
  return 1
}

# ONE WATCHER PER SLOT, AND NEVER NONE. A request writes the wish and then starts a watcher
# only if none is alive; a watcher leaves when the wish is gone. Cancel-then-ask in quick
# succession hit the gap between the two: the watcher saw no wish and was on its way out,
# the new request saw its pid still alive and started nobody, and the wish sat there with
# nothing to fire it — the row said "switching to codex…" for as long as anyone looked.
# So the slot is CLAIMED (O_EXCL, so two watchers starting together get one), and a watcher
# gives its claim up BEFORE its last look at the wish: a request that wrote one after that
# look saw no pid and started a watcher; one that wrote it before is seen.
claim() {
  local p _
  for _ in 1 2 3; do
    ( set -o noclobber; printf '%s\n' "$$" > "$PIDF" ) 2>/dev/null && return 0
    p="$(cat "$PIDF" 2>/dev/null)"
    [ "$p" = "$$" ] && return 0
    [ -n "$p" ] && kill -0 "$p" 2>/dev/null && return 1
    rm -f "${PIDF:?}"        # a watcher that died without giving it up
  done
  return 1
}
watch_loop() {
  claim || { log "watcher $$: another watcher has $SLOT"; return 0; }
  log "watcher $$ up for $SLOT"
  while :; do
    watch_once
    [ "$(cat "$PIDF" 2>/dev/null)" = "$$" ] && rm -f "${PIDF:?}"
    [ -f "$PENDING" ] && claim || break
    log "watcher $$: a new wish for $SLOT landed as it was leaving — staying"
  done
  log "watcher $$ done"
}
watch_once() {
  local want live idle=0 seen="" since=$SECONDS
  while :; do
    [ -f "$PENDING" ] || break
    want="$(tr -d '[:space:]' < "$PENDING" 2>/dev/null)"
    if ! alive; then
      # Nothing running to switch: the setting already applies to the next start.
      rm -f "${PENDING:?}" "${MSGF:?}"; log "$SLOT is not running — nothing to switch"; break
    fi
    live="$(live_agent)"
    if [ -z "$want" ] || { [ "$want" != rotate ] && wish_met "$want"; }; then rm -f "${PENDING:?}" "${MSGF:?}"; log "cancelled: $SLOT already runs ${live}"; break; fi
    [ "$want" = "$seen" ] || { seen="$want"; since=$SECONDS; }
    # Working, blocked on a dialog, or idle: lib/session-idle.sh, shared with bin/fleet-model.
    if session_idle_sample "$SOCK" "$SLOT"; then idle=$((idle+1)); else idle=0; fi
    if [ "$idle" -ge "$IDLE_N" ] && [ $((SECONDS - since)) -ge "$SETTLE" ]; then
      if [ "$want" = rotate ]; then do_rotate; else do_switch "$want"; fi
      idle=0
      continue      # a newer wish may have landed while it ran; the loop reads it
    fi
    sleep "$POLL"
  done
}

PROJECT=""
case "$cmd" in
  state)
    if [ "$(tr -d '[:space:]' < "$PENDING" 2>/dev/null)" = rotate ]; then printf 'rotating\n'
    elif [ -f "$PENDING" ]; then printf 'switching %s\n' "$(tr -d '[:space:]' < "$PENDING")"
    elif [ -f "$FAILED" ]; then printf 'failed %s\n' "$(head -1 "$FAILED")"; fi ;;
  watch)
    PROJECT="${5:-}"
    watch_loop ;;
  request)
    WANT="${5:-}"; PROJECT="${6:-}"
    [ -n "$WANT" ] || WANT=claude
    mkdir -p "$DIR" 2>/dev/null
    rm -f "${FAILED:?}" 2>/dev/null
    # A message to go with the switch (fleet-model --message), kept until the switch sends it.
    # Only a wish that will be acted on keeps one; every early answer below drops it, and the
    # caller delivers it itself (an "already" is a session that can simply be sent to).
    rm -f "${MSGF:?}" 2>/dev/null
    if ! alive; then
      rm -f "${PENDING:?}" 2>/dev/null
      echo "not-running"; exit 0
    fi
    LIVE="$(live_agent)"
    # A rotation is not a wish about WHICH agent runs, so none of the answers below fit it: it
    # is for claude, and it always has something to do.
    if [ "$WANT" = rotate ]; then
      if [ "$LIVE" != claude ]; then echo "not-claude $LIVE"; exit 0; fi
      if [ -f "$PENDING" ] && [ "$(tr -d '[:space:]' < "$PENDING")" != rotate ]; then echo "switching $(tr -d '[:space:]' < "$PENDING")"; exit 0; fi
      printf 'rotate\n' > "$PENDING"
      pid="$(cat "$PIDF" 2>/dev/null)"
      if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        log "request: rotate $SLOT${CLAUDE_FLEET_ROTATE_WHY:+ (${CLAUDE_FLEET_ROTATE_WHY})} (watcher $pid already up)"
      else
        nohup bash "$SELF" watch "$DIR" "$SOCK" "$SLOT" "$PROJECT" </dev/null >>"$LOG" 2>&1 &
        log "request: rotate $SLOT${CLAUDE_FLEET_ROTATE_WHY:+ (${CLAUDE_FLEET_ROTATE_WHY})} (watcher $! started)"
      fi
      if FA busy "$SLOT" -s "$SOCK" >/dev/null 2>&1; then echo "pending-busy"; else echo "pending"; fi
      exit 0
    fi
    if wish_met "$WANT"; then
      if [ -f "$PENDING" ]; then rm -f "${PENDING:?}"; echo "cancelled $LIVE"; else echo "already $LIVE"; fi
      exit 0
    fi
    # Refused HERE as well as at the switch, so the caller hears it now rather than from a
    # row that changes a few seconds later. The switch keeps its own check: a binary can go
    # between the two.
    WAGENT="$(wish_agent "$WANT")"
    WBIN="$(FA field "$WAGENT" bin 2>/dev/null)"
    if [ -z "$WBIN" ] || ! command -v "$WBIN" >/dev/null 2>&1; then
      rm -f "${PENDING:?}" 2>/dev/null
      fail "$WAGENT is not installed ('${WBIN:-?}' is not on PATH) — $SLOT stays on $LIVE"
      revert_setting "$LIVE"
      echo "missing $WAGENT ${WBIN:-?} $LIVE"; exit 0
    fi
    [ -n "${CLAUDE_FLEET_SWITCH_MESSAGE:-}" ] && printf '%s' "$CLAUDE_FLEET_SWITCH_MESSAGE" > "$MSGF"
    printf '%s\n' "$WANT" > "$PENDING"
    pid="$(cat "$PIDF" 2>/dev/null)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      log "request: $SLOT -> $WANT (watcher $pid already up)"
    else
      # DETACHED, WITH EVERY STREAM REDIRECTED. The settings screen runs this through
      # execFileSync, which waits for its stdout to CLOSE — a child still holding the pipe
      # would freeze the TUI for as long as the master's turn runs. nohup keeps it through
      # the SIGHUP a killed pane sends, which matters when the session asking is the one
      # being switched.
      nohup bash "$SELF" watch "$DIR" "$SOCK" "$SLOT" "$PROJECT" </dev/null >>"$LOG" 2>&1 &
      log "request: $SLOT -> $WANT (watcher $! started)"
    fi
    if FA busy "$SLOT" -s "$SOCK" >/dev/null 2>&1; then echo "pending-busy $LIVE"; else echo "pending $LIVE"; fi ;;
esac
