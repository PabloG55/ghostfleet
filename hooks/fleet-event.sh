#!/usr/bin/env bash
# ghostfleet event hook.
#
# Wired into Claude Code's hook system (see install.sh). Fires on every hooked
# event, writes a tiny per-session status file to ~/.claude/fleet/<id>.json, and
# on Stop / Notification posts an identity-rich macOS notification that names the
# checkout + branch (+ zellij slot) so you can tell which session it came from.
#
# Must stay fast and never fail the session: it always exits 0.

# Status lives under the ACTIVE config dir, so work and personal profiles
# (CLAUDE_CONFIG_DIR=~/.claude vs ~/.claude-personal) stay separate.
FLEET_DIR="${CLAUDE_FLEET_DIR:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/fleet}"
#   TRUSTED AS GIVEN, EVEN WHEN IT IS ANOTHER PROFILE'S. A session whose fleet's server was
# started from another profile's session ran four days with this pointing at that profile's
# dir (lib/fleet-env.mjs). Redirecting here was considered and declined: this variable is
# read by every writer in the process — the MCP server's inbox and queue, fleet-send, the
# mod's handoff spool, the agent's own tools — and moving only the hook's half would split
# one session across two directories, records in one and its queue and inbox in the other,
# which is a harder thing to see than a session uniformly in the wrong place. Refusing is
# worse: no record at all is the very silence being fixed. And the cure is a restart either
# way. So the fix is upstream — every launch takes the fleet's dir from its project, and
# agent-here enforces it for whatever launches it — and a session already running wrong is
# named in its fleet's inbox by the governor, never quietly re-pointed.

# Route by the LIVE tmux server ($TMUX), not a possibly-stale CLAUDE_FLEET_SOCK: a
# long-running --resume/--fork Claude can hold an env var from an earlier context,
# which would send this worker's inbox events / wake-nudge to the WRONG fleet's
# master. $TMUX reflects the server this session actually runs in and can't drift.
# Only when it names a cf-* (fleet) server; otherwise keep whatever env provided.
_t="${TMUX:-}"; case "${_t##*/}" in cf-*) CLAUDE_FLEET_SOCK="${_t%%,*}"; CLAUDE_FLEET_SOCK="${CLAUDE_FLEET_SOCK##*/}" ;; esac

# ── AN EXIT THAT WRITES NOTHING MUST STILL LEAVE A LINE ──────────────────────
# Every early exit below is an exit 0, because a hook must never fail the session — and
# from outside, a hook that exits early is indistinguishable from one that never ran: no
# record, no inbox row, hookErrors []. A conversation the fleet had lost was diagnosed as
# "the hook exits early" for exactly that reason, when the hook had run to the end and its
# record had gone missing later. One line per silent exit, per refused identity and per
# record removed, so the next diagnosis starts from what happened. Bounded: rotated at
# 256KB, one generation kept.
_dbg() {
  local f="$FLEET_DIR/hook-debug.log" sz
  [ -d "$FLEET_DIR" ] || return 0
  # -f first: a `<` on a missing file is reported by the shell before 2>/dev/null applies
  sz=""; [ -f "$f" ] && sz="$(wc -c < "$f" 2>/dev/null | tr -d ' ')"
  case "$sz" in ''|*[!0-9]*) ;; *) [ "$sz" -gt 262144 ] && mv -f "$f" "$f.1" 2>/dev/null ;; esac
  printf '%s pid=%s ppid=%s %s\n' "$(date +%Y-%m-%dT%H:%M:%S)" "$$" "$PPID" "$*" >> "$f" 2>/dev/null
  return 0
}

# jq is required to parse the payload; if it's missing, say so and do nothing else.
command -v jq >/dev/null 2>&1 || { _dbg "exit: jq not on PATH ($PATH)"; exit 0; }
mkdir -p "$FLEET_DIR" 2>/dev/null || exit 0

# --- read the hook payload (single jq pass) ----------------------------------
input="$(cat)"
# Join with the unit separator (non-whitespace), not @tsv: a whitespace IFS makes
# `read` collapse empty fields (e.g. a missing transcript_path) and shift the rest.
IFS=$'\x1f' read -r EVENT SESSION CWD TRANSCRIPT CURSOR_V NOTE < <(
  printf '%s' "$input" | jq -r '
    [ (.hook_event_name // ""),
      (.session_id // ""),
      (.cwd // .workspace.current_dir // ""),
      (.transcript_path // ""),
      (.cursor_version // ""),
      (.message // "" | gsub("[\n\r\t]"; " ")) ] | join("\u001f")' 2>/dev/null
)

[ -n "$SESSION" ] || { _dbg "exit: no session_id (event='${EVENT}', ${#input} bytes of payload)"; exit 0; }

# ── CURSOR RUNS THIS FILE TOO, AND MUST NOT ──────────────────────────────────
# cursor-agent loads Claude's hooks as well as its own — ~/.claude/settings.json, read by its
# hook loader beside ~/.cursor/hooks.json ("third-party extensibility", on by default) — and
# hands them ITS payload: cursor's event names ("beforeSubmitPrompt", "stop", "sessionStart"),
# no cwd, its own transcript. Measured: a cursor session in a fleet pane wrote a record here
# with an empty cwd and status "working", under the slot of the pane that had launched it.
# hooks/cursor-fleet-event.sh is the translation, and what it pipes in is Claude-shaped with
# no cursor_version in it — so a payload that still carries one came the compat way, and is
# dropped whole.
if [ -n "$CURSOR_V" ]; then
  _dbg "exit: a cursor payload through Claude's hooks (event='${EVENT}') — the cursor bridge reports this turn"
  exit 0
fi

# ── the fleet's memory (docs/MEMORY.md) ──────────────────────────────────────
# One DETACHED call per event into bin/fleet-know-event, with the payload on stdin as Claude
# handed it. Everything slow — reading the turn's transcript for the files it edited and the
# PRs and deploys it ran, asking git which repo — happens there, after this hook has exited;
# what a Stop pays here is the fork. Measured on a scratch fleet (a Stop whose turn made 40
# edits), five interleaved rounds of 20 spaced 0.8s apart: median of the round medians 195ms
# before, 204ms after, inside the 183-206 the rounds spread over on their own. Back to back
# with no gap it is 212 -> 226 (p90 299 -> 410): the writer, ~70ms of its own, then competes
# with the next hook for the CPU. test/run.sh holds the property rather than the number — a
# writer that sleeps does not hold the hook up. CLAUDE_FLEET_KNOW=off is the kill switch,
# and the writer itself decides privacy (an excluded project writes nothing).
_know_bin() {                         # sets _kn: the writer beside this file, through the install symlink
  local s="${BASH_SOURCE[0]}" t d
  while [ -L "$s" ]; do
    t="$(readlink "$s")"
    case "$t" in /*) s="$t" ;; *) s="${s%/*}/$t" ;; esac
  done
  case "$s" in */*) d="${s%/*}" ;; *) d=. ;; esac
  _kn="$d/../bin/fleet-know-event"
}
_know() {                             # $1 = event, rest = key=value for the writer
  [ "${CLAUDE_FLEET_KNOW:-}" = off ] && return 0
  _know_bin
  [ -x "$_kn" ] || return 0
  # Detached from the worker's cwd (see _wake_bg); the writer takes the project from the
  # payload and cwd= keys, never from its own cwd, but its path may be relative to it.
  ( case "$_kn" in /*) ;; *) _kn="$PWD/$_kn" ;; esac
    cd / 2>/dev/null
    nohup "$_kn" hook "event=$1" "fleet=$FLEET_DIR" "${@:2}" <<< "$input" >/dev/null 2>&1 & )
  return 0
}

# SessionEnd: deregister and stop here — and say who did it, since a removed record is the
# one outcome nothing else on disk records.
if [ "$EVENT" = "SessionEnd" ]; then
  # Only a session the fleet tracked, and not an agent nested inside one (see _host_agent):
  # its end is not a fleet session ending.
  [ -f "$FLEET_DIR/$SESSION.json" ] && ! jq -e '.nested_under' "$FLEET_DIR/$SESSION.json" >/dev/null 2>&1 \
    && _know SessionEnd "sock=${CLAUDE_FLEET_SOCK:-}" "slot=${CLAUDE_FLEET_SLOT:-}"
  _se_reason="$(printf '%s' "$input" | jq -r '.reason // "?"' 2>/dev/null)"
  [ -f "$FLEET_DIR/$SESSION.json" ] && _dbg "SessionEnd $SESSION reason=$_se_reason job=${CLAUDE_JOB_DIR##*/} tmux=${TMUX_PANE:-} — record removed"
  # THE ONE FACT THAT OUTLIVES THE RECORD: which conversation this slot ended on, so the
  # relaunch after an /exit resumes it (lib/slot-claim.mjs lastOf has why). From the record,
  # whose sock and slot are the pane's own. Not on `clear`: /clear is the owner moving the slot
  # on to a new conversation in the same process, whose own record is written a moment later.
  # Not for a nested agent, whose end is not the slot's. Written whole and renamed into place.
  #   AND WHETHER ANYBODY ASKED FOR IT. A machine shut down with sessions open lets some of them
  # run this hook and kills the rest: the killed ones kept their record and came back as lost
  # cards, and the ones that ended cleanly were on no screen at all. <sock>.<slot>.ended is the
  # record as it stood, kept for lib/fleet-scan.mjs lostSessions, which draws the same card from
  # it. Never .last: that one is the slot's resume target, rewritten by a rotation and a copy.
  #   THE REASON CANNOT SAY WHO. Measured on 2.1.354, idle and mid-turn: /exit, ctrl-D and ctrl-C
  # are `prompt_input_exit`, and SIGTERM, SIGHUP, kill-session, kill-pane, kill-server and a tmux
  # server that is itself killed are all `other`. So `other` is only the start of it:
  #   - .asked, written by a tool just before it ends a session, or .asleep, written by a sleep:
  #     somebody meant it, and nothing is kept
  #   - is the tmux server the pane was on still there? Gone, it took the session with it. Up is
  #     not yet an answer (a shutdown signals both at once), so it is written down as `up` and the
  #     reader settles it by what the server did next.
  # Every other end of the slot removes an older .ended: that card is answered by what came after.
  #   One jq for all of it: Claude gives every SessionEnd hook together about 1.5 seconds.
  if [ -f "$FLEET_DIR/$SESSION.json" ]; then
    _se_k=""; _se_last=""; _se_rec=""
    { IFS= read -r _se_k; IFS= read -r _se_last; IFS= read -r _se_rec; } < <(jq -r --arg ts "$(date +%s)" '
      select((.nested_under // null) == null and (.sock // "") != "" and (.slot // "") != "")
      | "\(.sock).\(.slot)\u001f\(.pane // "")",
        ({id: .session_id, ts: ($ts | tonumber), agent: (.agent // "claude"), sock, slot, cwd: (.cwd // ""), transcript: (.transcript // "")} | tojson),
        (. + {ended: ($ts | tonumber)} | tojson)' "$FLEET_DIR/$SESSION.json" 2>/dev/null)
    _se_srv="${_se_k##*@}"; _se_k="${_se_k%%$'\x1f'*}"
    case "$_se_k" in ''|*/*|.*|*[!A-Za-z0-9._~+-]*) ;; *)
      _se_f="${FLEET_DIR:?}/$_se_k"
      [ "$_se_reason" = clear ] || [ -z "$_se_last" ] || {
        printf '%s\n' "$_se_last" > "$FLEET_DIR/.last.$$" && mv -f "$FLEET_DIR/.last.$$" "$_se_f.last"; } 2>/dev/null
      case "$_se_srv" in ''|*[!0-9]*) _se_srv="" ;; esac       # no pane on record: nothing to tell it by
      if [ "$_se_reason" = other ] && [ -n "$_se_srv" ] && [ -n "$_se_rec" ] && [ ! -e "$_se_f.asked" ] && [ ! -e "$_se_f.asleep" ]; then
        if kill -0 "$_se_srv" 2>/dev/null; then _se_srv=up; else _se_srv=gone; fi
        # before the record goes: a hook cut off between the two leaves the record, which is a card too
        { printf '%s,"server":"%s"}\n' "${_se_rec%\}}" "$_se_srv" > "$FLEET_DIR/.ended.$$" && mv -f "$FLEET_DIR/.ended.$$" "$_se_f.ended"; } 2>/dev/null
        _dbg "SessionEnd $SESSION: nobody asked for it, and its tmux server is $_se_srv"
      else
        rm -f "${_se_f:?}.ended" "${_se_f:?}.asked" 2>/dev/null
      fi ;;
    esac
    rm -f "${FLEET_DIR:?}/.last.$$" "${FLEET_DIR:?}/.ended.$$" 2>/dev/null
  fi
  # .wait too: a watcher waiting on this session's background job (see _wait_watch) reads
  # the file going as "the session moved on", which an ended session has.
  rm -f "$FLEET_DIR/$SESSION.json" "$FLEET_DIR/$SESSION.task" "$FLEET_DIR/$SESSION.resume" \
        "$FLEET_DIR/$SESSION.chain" "$FLEET_DIR/$SESSION.donemark" "$FLEET_DIR/$SESSION.wait" 2>/dev/null
  exit 0
fi

# ── StopFailure: a turn that ended on an API error instead of an answer ────────
# Wired only by `fleet-accounts add` (lib/accounts.mjs wireStopFailure), and read only by
# it: an `authentication_failed` here is how a saved login that no longer works is seen
# after it was swapped in. The error is one word from the binary's own enum, kept as
# `failure` in the record until the next event rebuilds it. With the accounts switch off this
# is the hook it was before StopFailure was wired: nothing written.
#   `rate_limit` is a usage limit AND a plain 429 that ran out of retries, so for it the
# sentence goes in too (`failure.message`): "You've hit your weekly limit · resets Oct 29 at
# 1am (America/New_York)" is what says which, and until when. It is the turn's own text
# (`last_assistant_message`; the raw API error when there is none), one line, capped.
#   `model_not_found` keeps its sentence for the same reason: "There's an issue with the
# selected model (<id>)…" is the only place the refused model is named, and the account that
# refused it is then the last resort while a session runs that model.
FAILURE="" FAILURE_MSG=""
if [ "$EVENT" = "StopFailure" ]; then
  grep -qsx on "${CLAUDE_FLEET_EXPERIMENTAL_DIR:-$HOME/.config/ghostfleet}/accounts.enabled" \
    || { _dbg "exit: StopFailure with the accounts switch off"; exit 0; }
  FAILURE="$(printf '%s' "$input" | jq -r '.error // "unknown"' 2>/dev/null | tr -cd 'a-z_')"
  [ -n "$FAILURE" ] || FAILURE=unknown
  case "$FAILURE" in rate_limit|model_not_found) FAILURE_MSG="$(printf '%s' "$input" \
    | jq -r '(.last_assistant_message // .error_details // "") | tostring | gsub("[[:cntrl:]]+"; " ") | .[0:300]' 2>/dev/null)" ;; esac
fi

# --- derive identity ---------------------------------------------------------
folder="${CWD##*/}"
branch="$(git -C "${CWD:-.}" --no-optional-locks rev-parse --abbrev-ref HEAD 2>/dev/null)"
ZELL="${ZELLIJ_SESSION_NAME:-}"
SLOT="${CLAUDE_FLEET_SLOT:-}"
SOCK="${CLAUDE_FLEET_SOCK:-}"
# ── EVERY SESSION ON EVERY FLEET, not only the ones launched through the fleet ──
# sock and slot came from the launcher's environment alone, so a session started any other
# way — an agent run by hand in a pane, a fleet whose panes predate the launcher — wrote a
# record with both fields empty. It still had a session_id, so it looked recorded; it simply
# could not be found BY FLEET. Measured on a real fleet: 28 of 64 running sessions had no
# addressable record, 8.57 GB of them, and they were the oldest — exactly the ones anything
# idle-driven wants to find.
#   Derived from $TMUX when the environment is silent, the same way fleet-pause derives it
# and for the same reason: $TMUX names the server this pane is actually on, so it cannot go
# stale the way an exported variable can behind a long-running --resume.
if [ -z "$SOCK" ] && [ -n "${TMUX:-}" ]; then
  _s="${TMUX%%,*}"; _s="${_s##*/}"
  case "$_s" in cf-*) SOCK="$_s" ;; esac
fi
# ── AN AGENT STARTED BY AN AGENT IS NOT THAT AGENT ───────────────────────────
# Everything above names a session from its ENVIRONMENT — $TMUX, $TMUX_PANE, CLAUDE_FLEET_* —
# and a process inherits all of it from whoever started it. So a Claude that a worker starts
# from its own Bash tool (a probe, a `claude -p` one-off) runs in the worker's pane, on the
# worker's server, with the worker's slot, and every hook it fires reads as the worker's.
# Measured on one fleet: a worker ran nine short probe sessions, each one's Stop filed a
# `done` row under the worker's name in its lead's inbox, and each row woke the lead — nine
# DONEs in a few minutes from a worker that had finished nothing. The records did the same
# to the card: each probe wrote one claiming the worker's slot, and readers settle rival
# records by `ts`, so the card showed whichever probe had stopped last.
#   THE PROCESS TREE IS WHAT CANNOT BE INHERITED. The session's own agent is the first
# agent-named process above this hook, and above IT there is only the launcher and the
# multiplexer (agent-here's bash, then the tmux server, whose parent is init — a server
# daemonises, so a session spawned from inside another one is still the server's child).
# A probe has a second agent above it, and between the two the tool SHELL the outer one ran
# it from. That shell is the part that makes it a probe and not a wrapper: an agent whose
# launcher is itself agent-named (a shim, a native binary that re-execs) has nothing between
# the two, so it is still the session. Only the gap counts.
#   Checked here, before the pane lookups, because a cleared socket skips every one of them
# and every writer below routes on it; the record is still written, unaddressable and marked
# `nested_under`, so the mod (which falls back to the same inherited environment when a
# record names no slot) can tell it is somebody else's environment and not its own.
#   Never on the backgrounded path below: that process has no $TMUX and its parent is the
# config dir's daemon, which is a different question with its own answer.
#   Failure costs are lopsided, so the check is one-sided: no `ps`, a chain that ends early,
# a name not on the list — each answers "this is the session", which is what it answered
# before. Silence is the worse symptom here, and only a definite second agent produces it.
_host_agent() {                       # -> "<pid>:<name>" of the agent this one runs under
  local p="$PPID" pp comm inner="" gap="" n=0
  while [ -n "$p" ] && [ "$n" -lt 40 ]; do
    case "$p" in ''|*[!0-9]*|0|1) return 1 ;; esac
    read -r pp comm <<< "$(ps -o ppid=,comm= -p "$p" 2>/dev/null)"
    [ -n "$pp" ] || return 1
    comm="${comm##*/}"; comm="${comm#-}"          # /bin/zsh, -zsh (a login shell)
    case "$comm" in
      claude|claude.exe|codex|opencode|agy|cursor-agent)
        if [ -n "$inner" ] && [ -n "$gap" ]; then printf '%s:%s\n' "$p" "$comm"; return 0; fi
        [ -n "$inner" ] || inner="$p" ;;
      sh|bash|zsh|dash|ksh|fish) [ -n "$inner" ] && gap=1 ;;
      tmux*|zellij*|screen*|launchd|init|systemd) return 1 ;;
    esac
    p="$pp"; n=$((n + 1))
  done
  return 1
}
NESTED=""
if [ -n "$SOCK" ] && { [ -z "${CLAUDE_JOB_DIR:-}" ] || [ -n "${TMUX:-}" ]; } \
   && _host="$(_host_agent)"; then
  NESTED="${_host%%:*}"
  _dbg "$EVENT $SESSION: an agent started under ${_host} — the inherited $SOCK/${SLOT:-?} is not its identity; claims no slot, files no row"
  SOCK=""; SLOT=""; CLAUDE_FLEET_SOCK=""; CLAUDE_FLEET_SLOT=""
fi
# ── THE SLOT IS THE PANE'S NAME NOW, NOT THE NAME IT WAS BORN WITH ───────────
# CLAUDE_FLEET_SLOT is exported once, at launch, and a rename cannot reach into a running
# process to change it. So after `x` was renamed `y`, every event went on writing
# slot:"x" — overwriting whatever fleet-rename had patched — and every reader that looks a
# session up by name (fleet-read, the phone's chat, the grid card, hibernate's plan) found
# nothing under `y`. Measured on a live fleet: the tmux session answered to its new name,
# its record said the old one on every turn, and the phone said "No messages yet".
#   $TMUX_PANE is the pane's id (`%12`), which a rename does not change, so asking tmux
# what session that pane is in answers with the CURRENT name. Targeted with the pane id and
# nothing else: without -t, display-message answers for whichever session the server
# considers current, which is somebody else's as often as not.
#   A tab or a `+` name is never claimed (CLAUDE.md): an agent run by hand inside a tab
# keeps whatever the environment says, which is what it did before.
PANE=""
if [ -n "$SOCK" ] && [ -n "${TMUX_PANE:-}" ]; then
  case "${TMUX:-}" in *"/$SOCK,"*)
    # Qualified by the SERVER's pid ($TMUX is "<socket>,<server-pid>,<session>"): pane ids
    # restart at %0 with every server, so a bare `%3` in a record left from a server that
    # has since died would claim whichever new session got that id.
    _r="${TMUX#*,}"; PANE="$TMUX_PANE@${_r%%,*}"
    _live="$(tmux -u -L "$SOCK" display-message -p -t "$TMUX_PANE" '#{session_name}' 2>/dev/null)"
    case "$_live" in ''|_*|+*) ;; *) SLOT="$_live" ;; esac
  ;; esac
fi
if [ -z "$SLOT" ] && [ -n "$SOCK" ] && [ -z "$PANE" ]; then
  SLOT="$(tmux -u -L "$SOCK" display-message -p '#{session_name}' 2>/dev/null)"
  # A leading `_` is a tab, not an agent (CLAUDE.md), and a `+` name is a tmux expression
  # rather than a name — neither is a slot this should claim.
  case "$SLOT" in _*|+*) SLOT="" ;; esac
fi
# ── A BACKGROUNDED CONVERSATION RUNS UNDER SOMEBODY ELSE'S ENVIRONMENT ───────
# Claude Code can send a conversation to the background (`/background`, or ← into the agent
# view). It does not move the process: it writes `continued-in` into the old transcript and
# hands the conversation, under a NEW session id, to a spare process its daemon spawned
# ahead of time. The pane's process stays behind as a viewer of it and fires no more hooks.
# So every event of the live conversation comes from a process with no $TMUX and no
# $TMUX_PANE, and with the CLAUDE_FLEET_* of whichever session first started the daemon —
# one daemon per config dir, shared by every fleet on that profile. Measured: a scratch
# session on its own socket, backgrounded, fired its next hooks with another fleet's
# socket, slot and fleet dir, wrote a record claiming that fleet's slot, and posted a
# `done` row into that fleet's inbox. The env is not evidence of who this is.
#   The old transcript is. Its `continued-in` names this id, and the record that points at
# that transcript is the conversation's identity before the hand-off: same socket, same
# slot, same pane (the pane now shows this conversation). The line is written before the
# old id's SessionEnd and the new id's SessionStart (measured: 0.15s and 0.46s earlier), so
# the first event can already find it. Once found it is kept in this record as
# continued_from, and later events reuse it rather than searching again.
#   No predecessor — a spare's placeholder warming up, or `claude --bg` run from a shell —
# means no fleet identity at all: an unaddressable record, like any agent run by hand,
# rather than a borrowed one. A bg process is recognised by $CLAUDE_JOB_DIR, which only
# those carry, with no $TMUX; the session-kind variable is visible in the process's
# environment but is not passed to its hooks.
#   THE SAME CONVERSATION, MOVED, KEEPS ITS OWN NAME. Claude Code also moves a conversation
# into the daemon WITHOUT a new id: one waiting out a usage limit is moved there with its
# transcript and its id unchanged (the transcript says "this session moved to the
# background", and its later entries carry sessionKind "bg"). There is no predecessor to find
# then, so the search below found none, and every event of that conversation wrote a record
# naming no socket and no slot: the reply relay, the Telegram mark and the ledger all route on
# those, so the owner's question was answered into nothing. But this conversation's own record
# is there, under this id, written by its own process from its own pane before the move, and
# it says exactly who it is. Only a record with no `continued_from`, a socket and a slot, and
# no `nested_under` counts: a fresh spare or `claude --bg` from a shell has no record under its
# id, so it still borrows nothing, and the inherited socket and slot are still never read.
FROM=""; _OWN=""
if [ -n "${CLAUDE_JOB_DIR:-}" ] && [ -z "${TMUX:-}" ]; then
  _env="${SOCK:-}/${SLOT:-}"
  SOCK=""; SLOT=""; PANE=""
  if [ -f "$FLEET_DIR/$SESSION.json" ]; then
    IFS=$'\x1f' read -r FROM SOCK SLOT PANE _nest < <(jq -r \
      '[(.continued_from // ""), (.sock // ""), (.slot // ""), (.pane // ""), (.nested_under // "" | tostring)] | join("\u001f")' \
      "$FLEET_DIR/$SESSION.json" 2>/dev/null)
    if [ -z "$FROM" ] && [ -n "$SOCK" ] && [ -n "$SLOT" ] && [ -z "$_nest" ]; then
      _OWN=1
      _dbg "bg $EVENT $SESSION: moved under its own id, keeps $SOCK/$SLOT from its own record (env said $_env)"
    elif [ -z "$FROM" ]; then SOCK=""; SLOT=""; PANE=""
    fi
  fi
  if [ -z "$FROM" ] && [ -z "$_OWN" ] && [ -n "$CWD" ]; then
    # Candidates are the records for this checkout only; each one's transcript is asked
    # whether it was continued in THIS id. The tail, not the file: transcripts here run to
    # 100MB+, and the line is written at the hand-off with only bookkeeping lines after it.
    while IFS=$'\x1f' read -r _pid _psock _pslot _ppane _ptr; do
      [ -n "$_pid" ] && [ "$_pid" != "$SESSION" ] && [ -f "$_ptr" ] || continue
      if tail -c 65536 "$_ptr" 2>/dev/null | grep -F "\"continuedInSessionId\":\"$SESSION\"" >/dev/null 2>&1; then
        FROM="$_pid"; SOCK="$_psock"; SLOT="$_pslot"; PANE="$_ppane"; break
      fi
    done < <(jq -r --arg c "$CWD" \
      'select(.cwd == $c) | [(.session_id // ""), (.sock // ""), (.slot // ""), (.pane // ""), (.transcript // "")] | join("\u001f")' \
      "$FLEET_DIR"/*.json 2>/dev/null)
    if [ -n "$FROM" ]; then _dbg "bg $EVENT $SESSION: continued from $FROM, takes ${SOCK:-?}/${SLOT:-?} (env said $_env)"
    else _dbg "bg $EVENT $SESSION: no predecessor names this id; claims no slot (env said $_env)"; fi
  fi
  # Everything below — inbox rows, the lead's wake, reply-to, the queue — routes on the
  # variable itself, so the borrowed value has to go there too, or the record would be
  # right and every row and nudge would still land on the daemon's fleet.
  CLAUDE_FLEET_SOCK="$SOCK"; CLAUDE_FLEET_SLOT="$SLOT"
fi
now="$(date +%s)"

# ── THE LEAD'S BRIEFING (lib/know-brief.mjs), behind the `know-brief` switch ─────
# A lead is the project's master in the project's own checkout. `master` alone is not enough: a
# conversation resumed into the wrong pane can run under that name from a worker's folder (see
# the MOVED log below), and a linked worktree is a worker whatever it is called. The git test is
# the one fleet-guard uses. No repo at all is a lead too: it cannot be a linked worktree.
_know_brief_on() {
  [ "${CLAUDE_FLEET_KNOW:-}" != off ] && [ -z "$NESTED" ] \
    && grep -qsx on "${CLAUDE_FLEET_EXPERIMENTAL_DIR:-$HOME/.config/ghostfleet}/know-brief.enabled"
}
_is_lead() {
  # A bridged agent is a lead only where its bridge can hand the briefing on: codex's takes
  # SessionStart context (hooks/codex-fleet-event.sh); agy's and cursor's have nowhere to put it.
  case "${CLAUDE_FLEET_EVENT_AGENT:-}" in ""|codex) ;; *) return 1 ;; esac
  [ "$SLOT" = master ] && [ -n "$SOCK" ] || return 1
  local gd gcd
  gd="$(git -C "$CWD" rev-parse --absolute-git-dir 2>/dev/null)" || return 0
  gcd="$(git -C "$CWD" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || return 0
  [ "$gd" = "$gcd" ]
}
# COMPACTION. Exits here, ahead of the record below, whose catch-all reads any event it does not
# name as `working`: a compaction of an idle session would paint it busy, and with the switch off
# this event must not change a thing. What it prints, Claude Code appends to the compaction's own
# instructions (exit 0 stdout, checked against 2.1.x's hook docs). The SessionStart that follows,
# with source `compact`, is what briefs again.
if [ "$EVENT" = PreCompact ]; then
  if _know_brief_on; then
    _is_lead && printf '%s\n' "[fleet] In this summary keep, word for word: the owner's decisions and standing rules with their ids, every open ask of the owner, and the PR numbers in flight. A fresh briefing follows and replaces any earlier one."
    [ -n "$SOCK" ] && _know PreCompact "sock=$SOCK" "slot=$SLOT"
  fi
  exit 0
fi
# ── LOOK FIRST (lib/know-who.mjs), behind the `know-lookfirst` switch ────────────
# A lead whose last message asks the owner something, or tells him something waits on him, is held
# ONCE when the fleet's memory already holds something on it: Claude Code reads
# {"decision":"block","reason":…} on a Stop hook's stdout as "go on, with this", and marks the Stop
# that ends the continuation with stop_hook_active, which always goes through (and the writer keeps
# one block per turn on disk besides). Exits here, ahead of every record of the Stop, because a
# held Stop is not the end of the turn: the one that follows is, and it is recorded as any other.
#   Held to a budget from outside, as the briefing is (_know_briefing, below, says why): a check
# that is late, fails, or prints anything but a whole answer has said nothing, and the turn stops
# as it would have. Claude only: a bridged agent's Stop has no block to give.
_lookfirst_on() {
  [ "${CLAUDE_FLEET_KNOW:-}" != off ] && [ -z "$NESTED" ] \
    && grep -qsx on "${CLAUDE_FLEET_EXPERIMENTAL_DIR:-$HOME/.config/ghostfleet}/know-lookfirst.enabled"
}
if [ "$EVENT" = Stop ] && [ -z "${CLAUDE_FLEET_EVENT_AGENT:-}" ] && _lookfirst_on && _is_lead; then
  _know_bin
  _lf_bin="${_kn%/*}/fleet-know-lookfirst.mjs" _lf_f="$FLEET_DIR/.$SESSION.$$.look"
  _lf_ms="${CLAUDE_FLEET_LOOKFIRST_BUDGET_MS:-1000}"
  case "$_lf_ms" in ''|*[!0-9]*) _lf_ms=1000 ;; esac
  if command -v node >/dev/null 2>&1 && [ -f "$_lf_bin" ]; then
    {
      node --no-warnings "$_lf_bin" stop "fleet=$FLEET_DIR" "sock=$SOCK" "session=$SESSION" <<<"$input" >"$_lf_f" &
      _lf_p=$!
      ( sleep "$(( _lf_ms / 1000 )).$(printf '%03d' $(( _lf_ms % 1000 )))"; kill -9 "$_lf_p" ) >/dev/null 2>&1 &
      _lf_w=$!
      wait "$_lf_p"; _lf_rc=$?
      kill "$_lf_w"; wait "$_lf_w"
    } 2>/dev/null
    if [ "$_lf_rc" = 0 ] && [ -s "$_lf_f" ] && jq -e '.decision == "block" and (.reason | length > 0)' "$_lf_f" >/dev/null 2>&1; then
      cat "$_lf_f"; rm -f "$_lf_f" 2>/dev/null
      _dbg "look-first $SESSION: held the stop once"
      exit 0
    fi
    case "$_lf_rc" in 0) ;; 137) _dbg "look-first $SESSION: said nothing — over its ${_lf_ms}ms budget" ;; *) _dbg "look-first $SESSION: said nothing — failed with status $_lf_rc" ;; esac
    rm -f "$_lf_f" 2>/dev/null
  fi
fi
# THE BUDGET IS HELD FROM OUT HERE. A read that hangs is a synchronous one, which also blocks any
# timer set inside it, and macOS has no `timeout` to reach for. Output goes to a file rather than
# through $(…), because a pipe stays open for as long as anything holds its write end, and a
# capture would then wait out whatever outlived the process it was killing.
#   Nothing is printed unless the whole of it arrived, and only one thing happens after: the
# detached writer records it. So a session start cannot be failed or held up by this, whatever
# state the log is in; the worst it can do is say nothing and write down why.
_know_briefing() {                    # $1 = the SessionStart source
  local f="$FLEET_DIR/.$SESSION.$$.brief" p w rc head body
  local ms="${CLAUDE_FLEET_KNOW_BRIEF_BUDGET_MS:-1000}"
  case "$ms" in ''|*[!0-9]*) ms=1000 ;; esac
  _know_bin
  [ -x "$_kn" ] && [ -d "$FLEET_DIR" ] || return 0
  {
    "$_kn" brief "fleet=$FLEET_DIR" "sock=$SOCK" "source=$1" "agent=${CLAUDE_FLEET_EVENT_AGENT:-claude}" </dev/null >"$f" &
    p=$!
    ( sleep "$(( ms / 1000 )).$(printf '%03d' $(( ms % 1000 )))"; kill -9 "$p" ) >/dev/null 2>&1 &
    w=$!
    wait "$p"; rc=$?
    # Reaped here, inside the redirect. Left to the next command, bash prints "Terminated: 15"
    # for the watchdog on the hook's stderr, on every briefing that came in on time.
    kill "$w"; wait "$w"
  } 2>/dev/null
  if [ "$rc" != 0 ]; then
    rm -f "$f" 2>/dev/null
    case "$rc" in 137) rc="over its ${ms}ms budget" ;; *) rc="failed with status $rc" ;; esac
    _dbg "know-brief $SESSION ($1): printed nothing — $rc"
    _know KnowBrief "sock=$SOCK" "slot=$SLOT" "source=$1" "why=$rc"
    return 0
  fi
  # The first line is what to record, the rest is what the model is told.
  if IFS= read -r head < "$f" && [ -n "$head" ]; then
    body="$(sed 1d "$f" 2>/dev/null)"
    [ -n "$body" ] && jq -n --arg c "$body" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $c}}' 2>/dev/null \
      && _know KnowBrief "sock=$SOCK" "slot=$SLOT" "source=$1" "meta=$head"
  else
    _dbg "know-brief $SESSION ($1): nothing to brief"
  fi
  rm -f "$f" 2>/dev/null
  return 0
}

# ── THE OWNER'S WORDS, SEARCHED FOR A LEAD (lib/know-recall.mjs) ──────────────────
# Each message the owner sends a lead is searched against the fleet's memory, and the best few
# matches go into that turn's context. It exists for the lead that has been compacted so often it
# kept the task and lost the reason, and so it waits on nobody remembering to look. Not behind an
# experimental switch for that reason: a switch somebody has to know to turn on is a lead that has
# to know to look. CLAUDE_FLEET_RECALL=off (or CLAUDE_FLEET_KNOW=off) stops it.
#   A LEAD is the master in its own checkout (_is_lead) or a sub-lead: any session a child's
# <sock>.<child>.parent names, the tag fleet-spawn writes and fleet-stop takes away. A worker never
# gets it, and nor does a bridged agent with nowhere to put context. Decided here, before node
# starts, because every prompt into every worker passes this way.
#   Whether the words are the OWNER'S is decided by the writer, which reads the marks a delivery
# leaves (bin/fleet-send, bin/fleet-schedule) and takes the one it matches.
_recall_lead() {
  [ "${CLAUDE_FLEET_KNOW:-}" != off ] && [ "${CLAUDE_FLEET_RECALL:-}" != off ] && [ -z "$NESTED" ] || return 1
  case "${CLAUDE_FLEET_EVENT_AGENT:-}" in ""|claude|codex) ;; *) return 1 ;; esac
  [ -n "$SOCK" ] && [ -n "$SLOT" ] || return 1
  _is_lead && return 0
  local pt
  for pt in "$FLEET_DIR/$SOCK".*.parent; do
    [ -f "$pt" ] && [ "$(head -1 "$pt" 2>/dev/null)" = "$SLOT" ] && return 0
  done
  return 1
}
# Held to a budget from outside, as the briefing is (_know_briefing says why it has to be). Prints
# the context to add, or nothing. The first line of the writer's output is for the debug log.
_know_recall() {                      # $1 = the prompt
  local f="$FLEET_DIR/.$SESSION.$$.recall" p w rc head
  local ms="${CLAUDE_FLEET_RECALL_BUDGET_MS:-1000}"
  case "$ms" in ''|*[!0-9]*) ms=1000 ;; esac
  _know_bin
  [ -x "$_kn" ] && [ -d "$FLEET_DIR" ] || return 0
  {
    "$_kn" recall "fleet=$FLEET_DIR" "sock=$SOCK" "slot=$SLOT" "session=$SESSION" "agent=${CLAUDE_FLEET_EVENT_AGENT:-claude}" <<< "$1" >"$f" &
    p=$!
    ( sleep "$(( ms / 1000 )).$(printf '%03d' $(( ms % 1000 )))"; kill -9 "$p" ) >/dev/null 2>&1 &
    w=$!
    wait "$p"; rc=$?
    kill "$w"; wait "$w"
  } 2>/dev/null
  if [ "$rc" != 0 ]; then
    rm -f "$f" 2>/dev/null
    case "$rc" in 137) rc="over its ${ms}ms budget" ;; *) rc="failed with status $rc" ;; esac
    _dbg "recall $SESSION: nothing added — $rc"
    return 0
  fi
  IFS= read -r head < "$f" 2>/dev/null
  _dbg "recall $SESSION: $head"
  sed 1d "$f" 2>/dev/null
  rm -f "$f" 2>/dev/null
  return 0
}

# ── A TURN STARTED BY A RESUME IS NOT NEWS UNLESS IT MADE SOME ──────────────────
# Every park and resume ends in a turn: the resume prompt says "continue", the worker looks,
# usually finds nothing to pick up, and Stops. Each Stop was a DONE row and a lead nudge, so
# a night of budget parks left a lead reading a column of DONEs to find the three that had
# a result in them; an idle worker whose job had finished days earlier produced one per
# resume. So a resume prompt carries RESUME_TAG at its start (lib/accounts.mjs,
# bin/fleet-resume), and the submit that starts a turn with it writes a baseline beside the
# record: when, the transcript line the turn begins at, HEAD, and the remote-tracking refs of
# the branch checked out. The Stop compares. A turn that made a commit, moved a pushed
# branch, ran a PR verb, or closed a ledger item is a DONE as before; one that did none of
# those is RESUMED — its own row, no lead nudge, no phone push, folded by fleet-inbox.
#   THE TAG IS IN THE WORDS, not in a marker file beside them, because a file is consumed by
# whichever prompt arrives next — a human typing first, or a prompt the queue delivers late
# — while the words arrive with the one prompt they belong to, by every delivery path.
#   Any other prompt that reaches the session during the turn makes it an ordinary one:
# somebody asked for something, and a DONE is what they are waiting for.
RESUME_TAG='[fleet] resume:'
_resf="$FLEET_DIR/$SESSION.resume"
_resume_refs() {                      # the remote-tracking refs of the branch in $CWD, one line
  local b
  b="$(git -C "${CWD:-.}" --no-optional-locks rev-parse --abbrev-ref HEAD 2>/dev/null)"
  case "$b" in ''|HEAD) return 0 ;; esac
  git -C "$CWD" --no-optional-locks for-each-ref --format='%(objectname) %(refname)' refs/remotes 2>/dev/null \
    | awk -v b="/$b" 'length($2) > length(b) && substr($2, length($2) - length(b) + 1) == b { printf "%s ", $0 }'
}
# Both take the baseline's file, the resume one by default: a DONE that repeats the last one
# is judged against the same four facts (_done_again), and keeps its row's detail as a fifth.
_resume_mark() {                      # [$1=file $2=detail] the baseline a turn is judged against
  local f="${1:-$_resf}" tl=0
  [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] && tl="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
  case "$tl" in ''|*[!0-9]*) tl=0 ;; esac
  printf '%s\x1f%s\x1f%s\x1f%s\x1f%s\n' "$now" "$tl" \
    "$(git -C "${CWD:-.}" --no-optional-locks rev-parse -q --verify HEAD 2>/dev/null)" "$(_resume_refs)" \
    "$(printf '%s' "${2:-}" | tr '\037\n' '  ')" > "$f" 2>/dev/null
}
# 0 when the turn since the baseline made something a lead would want to look at. A baseline
# that cannot be read says yes: hiding a real result is the failure that costs, a DONE too
# many is the one this replaces.
#   `_d` is the detail column, named so it cannot land inside `refs` (CLAUDE.md, "the leftover
# lands on the last variable"): glued on, refs would never compare equal and every turn
# would read as having produced something.
_resume_produced() {
  local f="${1:-$_resf}" at="" line="" head="" refs="" _d=""
  IFS=$'\x1f' read -r at line head refs _d < "$f" 2>/dev/null || return 0
  case "$at" in ''|*[!0-9]*) return 0 ;; esac
  case "$line" in ''|*[!0-9]*) line=0 ;; esac
  [ "$(git -C "${CWD:-.}" --no-optional-locks rev-parse -q --verify HEAD 2>/dev/null)" = "$head" ] || return 0
  [ "$(_resume_refs)" = "$refs" ] || return 0
  # A PR opened or edited moves no local ref, so it is read from the turn's own tool calls.
  # awk reads the file itself: no pipe for an early match to break (CLAUDE.md, pipefail).
  if [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] && awk -v from="$(( line + 1 ))" '
       NR >= from && /"tool_use"/ && /gh pr (create|edit|ready|merge|comment|review)|(create|update|merge)_pull_request/ { f = 1; exit }
       END { exit !f }' "$TRANSCRIPT" 2>/dev/null; then
    return 0
  fi
  # An answer to a real ask: an item of the mod's ledger closed by the agent (or its judge)
  # since the turn began. A drop is not an answer; a hand close is somebody else's.
  [ -f "$FLEET_DIR/$SESSION.ledger" ] && [ "$(jq --argjson t "$(( at * 1000 ))" \
    '[.items[]? | select((.closedAt // 0) >= $t and (.closedBy == "agent" or .closedBy == "judge")
                         and (.state == "done" or .state == "not-done"))] | length' \
    "$FLEET_DIR/$SESSION.ledger" 2>/dev/null || echo 0)" != 0 ] && return 0
  return 1
}

# ── A HEARTBEAT THAT FOUND NOTHING TO DO IS NOT NEWS ────────────────────────────
# A ghost (lib/ghosts.mjs) can have a heartbeat: an automation that sends it these words every
# N minutes. Most of those turns end in HEARTBEAT_OK, and a buzz on the phone and a DONE row for
# each would bury the one turn that found something. So, like a resume: the words mark the turn
# (`heartbeat` while it runs, in the record), and a Stop whose last words are HEARTBEAT_OK files
# it as `heartbeat-ok` — no inbox row, no lead wake, no popup, and fleet-serve's push skips it
# (pushEvents). Anything else the turn says is an ordinary DONE. The words are
# lib/ghosts-model.mjs HEARTBEAT_PROMPT, and the suite holds the two copies equal.
HEARTBEAT_PROMPT='Read HEARTBEAT.md. If nothing in it needs doing, answer exactly HEARTBEAT_OK and stop.'
_hbf="$FLEET_DIR/$SESSION.heartbeat"
_heartbeat_mark() {                   # the transcript line the heartbeat turn starts at
  local tl=0
  [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] && tl="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
  case "$tl" in ''|*[!0-9]*) tl=0 ;; esac
  printf '%s\n' "$tl" > "$_hbf" 2>/dev/null
}
# 0 when the turn's last words are HEARTBEAT_OK. The Stop's own `last_assistant_message` first;
# without one, the turn's last text in the transcript, scoped to the turn and retried for the
# reason the reply relay gives (the final message can land in the same second the Stop runs).
# Blanks, backticks, bold and a closing full stop around the token are not words
# (lib/ghosts-model.mjs isHeartbeatOk).
_heartbeat_quiet() {
  local txt="" from="" _try
  txt="$(printf '%s' "$input" | jq -r '.last_assistant_message // ""' 2>/dev/null)"
  if [ -z "$txt" ] && [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ]; then
    from="$(head -1 "$_hbf" 2>/dev/null)"; case "$from" in ''|*[!0-9]*) from=0 ;; esac
    for _try in 1 2 3 4 5; do
      txt="$(tail -n "+$(( from + 1 ))" "$TRANSCRIPT" 2>/dev/null \
        | jq -r 'select(.type=="assistant") | (.message.content // []) | map(select(.type=="text")|.text) | join(" ")' 2>/dev/null \
        | grep -v '^[[:space:]]*$' | tail -1)"
      [ -n "$txt" ] && break
      sleep 0.2
    done
  fi
  txt="$(printf '%s' "$txt" | tr -d ' \t\r\n`*')"; txt="${txt%.}"
  [ "$txt" = HEARTBEAT_OK ]
}

# ── A TURN THAT ENDS WITH ITS OWN JOB STILL RUNNING IS NOT DONE ─────────────────
# A worker is told never to hold a turn open, so it starts the suite in a background shell
# and ends its turn; Claude Code re-invokes it when the shell exits, and it pushes, opens
# the PR and ends a second turn. Every turn end is a Stop, and every Stop was a DONE row and
# a "worker finished" wake. Measured on one fleet: one worker filed DONE four times in six
# minutes and another twice in the same minute, and the lead was woken for each while no PR
# existed yet. So a Stop asks first whether this session still has a background job of its
# own running; if it has, the row is WAITING and nobody is woken. The job's end starts the
# worker's next turn, and THAT turn's Stop, with nothing left running, is the DONE.
#   TWO SOURCES, BECAUSE NEITHER IS ENOUGH ALONE. The transcript says which jobs this session
# started: a Bash call run in the background comes back as a tool result whose structured
# `toolUseResult` carries `"backgroundTaskId":"<id>"`, and whose text names the job's output
# file. Its end is a `<task-notification>` carrying `<task-id><id></task-id>`, written the
# moment the job exits. But a job killed with its session (a restart, a crash) never gets
# that line, so the transcript alone would hold a dead job "running" for ever. The output
# file is the other source: while the job runs, its shell and every process it started hold
# that file open for WRITING (measured on 2.1.319: the job's zsh and its `sleep` on fd 1 and
# 2, mode w; nothing once it exited, and lsof answers 1). So a job counts only when the
# transcript has its start, has no end, and something has its file open for writing.
#   WHO ANSWERS THAT: lsof, or /proc where there is none. A slim Debian ships without lsof, and
# there every one of these Stops was a DONE that woke the lead while the job went on, for as
# long as this asked lsof alone; the suite skipped its rows on the same condition, so nothing
# was red. A Mac keeps lsof in /usr/sbin, which a session's PATH does not always carry.
#   The structured key is matched unescaped on purpose: the same words inside a command or a
# tool's output are JSON-escaped (\"backgroundTaskId\"), so a session that greps for the key
# cannot make itself look busy. A `<task-id>` quoted in prose can make a job look ENDED,
# which is today's behaviour, the safe direction.
#   SCOPED TO THE TURN CHAIN: from the line where the last prompt somebody actually sent began
# (<session>.chain, written on that submit). A dev server left running three tasks ago is not
# what this turn waits for, and would otherwise hold every later DONE back.
#   FAILS TOWARD WAKING. No transcript, nothing parseable: the Stop is a DONE, as it was before
# this existed. A missed DONE costs a lead that never looks; an extra one costs a turn. A job
# with no end on record that NOTHING here can look at (no lsof, no /proc) is a DONE as well, but
# one that says so: its row and its wake name the job that may still be running.
# CLAUDE_FLEET_LSOF names the lsof to ask and CLAUDE_FLEET_PROC the /proc, for the suite.
CF_UNSURE="may still be running: this machine cannot say"; export CF_UNSURE
_bg_writer() {                        # $1 = a file -> 0 somebody has it open for writing, 1 nobody, 2 cannot say
  local q="${CLAUDE_FLEET_LSOF:-lsof}" proc="${CLAUDE_FLEET_PROC:-/proc}" l k v rc=1
  [ -n "${CLAUDE_FLEET_LSOF:-}" ] || command -v lsof >/dev/null 2>&1 || q=/usr/sbin/lsof
  if command -v "$q" >/dev/null 2>&1; then
    grep -q '^a[wu]' <<< "$("$q" -Fa -- "$1" 2>/dev/null)"; return
  fi
  [ -d "$proc/self/fd" ] || return 2
  # `-ef` is bash's own stat of both ends, so this starts no process however many there are.
  # `flags:` is octal, and its last two bits are the access mode: 1 writes, 2 reads and writes.
  for l in "$proc"/[0-9]*/fd/*; do
    [ "$l" -ef "$1" ] || continue
    v=""; while read -r k v; do [ "$k" = flags: ] && break; v=""; done 2>/dev/null < "${l%/fd/*}/fdinfo/${l##*/}"
    case "$v" in '') rc=2 ;; *[1256]) return 0 ;; esac
  done
  return "$rc"
}
_bg_alive() {                         # stdin: output files, one per line -> 0 if one has a writer, 2 cannot say
  local o rc=1
  while IFS= read -r o; do
    [ -n "$o" ] && [ -e "$o" ] || continue
    _bg_writer "$o"; case $? in 0) return 0 ;; 2) rc=2 ;; esac
  done
  return "$rc"
}
# Prints "<output file>\x1f<tool_use id>" for each job of this turn chain still running.
# 0 = looked (the list may be empty), 2 = cannot tell, 3 = the jobs printed have no end on
# record and nothing here can say whether they still run.
_bg_running() {
  local from=1 c hits o t sure="" unsure=""
  [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] || return 2
  c="$(head -1 "$FLEET_DIR/$SESSION.chain" 2>/dev/null)"
  case "$c" in ''|*[!0-9]*) ;; *) from=$(( c + 1 )) ;; esac
  # grep first: a transcript runs to 100MB+, and grep finds the few lines this needs far
  # faster than awk reads them all. Into a variable, never a pipe (CLAUDE.md, pipefail).
  hits="$(grep -nF -e '"backgroundTaskId":"' -e '<task-id>' "$TRANSCRIPT" 2>/dev/null)"
  [ -n "$hits" ] || return 0
  while IFS=$'\x1f' read -r o t; do
    [ -n "$o" ] || continue
    _bg_alive <<< "$o"
    case $? in 0) sure="$sure$o"$'\x1f'"$t"$'\n' ;; 2) unsure="$unsure$o"$'\x1f'"$t"$'\n' ;; esac
  done < <(LC_ALL=C awk -v from="$from" '
    { n = $0; sub(/:.*/, "", n); if (n + 0 < from) next }
    index($0, "\"backgroundTaskId\":\"") {
      s = $0; sub(/.*"backgroundTaskId":"/, "", s); sub(/".*/, "", s)
      o = ""; if (match($0, /written to: [^ "]+\.output/)) o = substr($0, RSTART + 12, RLENGTH - 12)
      t = ""; if (match($0, /"tool_use_id":"[^"]+"/)) t = substr($0, RSTART + 15, RLENGTH - 16)
      if (s != "" && o != "") { k++; id[k] = s; out[k] = o; tu[k] = t }
    }
    { r = $0
      while (match(r, /<task-id>[^<]+<\/task-id>/)) {
        ended[substr(r, RSTART + 9, RLENGTH - 19)] = 1; r = substr(r, RSTART + RLENGTH) } }
    END { for (i = 1; i <= k; i++) if (!(id[i] in ended)) printf "%s\037%s\n", out[i], tu[i] }' <<< "$hits")
  if [ -n "$sure" ]; then printf '%s' "$sure"
  elif [ -n "$unsure" ]; then printf '%s' "$unsure"; return 3; fi
  return 0
}

# ── THE TURN'S FINAL MESSAGE IS THE STOP'S, NOT THE TRANSCRIPT'S ─────────────────
# Three Stops hand somebody the turn's final message: a Telegram reply and a connected app's
# reply, both whole, and a peer's relayed answer, an excerpt. They read it off the transcript,
# and the transcript is not where it reliably is at Stop time. A session that runs as a
# background job (CLAUDE_JOB_DIR set, no $TMUX, its hooks run by the daemon-hosted process)
# writes the final message to the file only AFTER the Stop hooks return. Watched at 20 ms on a
# live turn: the answer was stamped three seconds before the file moved past the line before
# it, and then it landed in one write with the Stop's hook_success, stop_hook_summary and
# turn_duration. So the scan found no text this turn, retried five times for nothing (no wait
# inside the hook can see a write that comes after it), and the phone was told the turn ended
# without a message. A turn that wrote a line of text before a tool call had THAT flushed, and
# the scan sent it: the wrong message rather than none.
#   The Stop's own `last_assistant_message` carries the final text whatever the file says, so
# when it is there it is the answer. It is only the message's FINAL TEXT BLOCK
# (hooks/fleet-observe.sh), and a message's text blocks are separate lines of the transcript,
# so the file is read ONCE, to recover the whole message, and what it gives is used only when
# the LAST LINE of its last message IS that block, whitespace aside. Equal, not a suffix of the
# whole: a phone's answer is often one word or a number, and a line written before a tool call
# that closes on the same words ("Checking the total: 12", then "12") would have gone out in its
# place. Anything else means the file has not caught up, and the block alone goes; were the
# field ever to carry every block, the match fails and what goes is still the whole message.
# With no such field (an older Claude Code; the cursor and agy
# bridges, which build the payload themselves) the transcript is all there is, retried as
# before. The codex bridge passes codex's field through and writes the same text into the
# transcript it hands this hook, so the two agree there.
#
# This turn's transcript lines: those after line $1, or the last 400 when $1 is empty
# (unknown), of the file $2 (the transcript when there is none). sed, not `tail -n +N`: BSD
# tail walks to line N a line at a time, measured at 0.7 s on a 67 MB transcript against
# sed's 0.02 s, and a Stop hook runs on the session's path.
_turn_lines() {
  local f="${2:-$TRANSCRIPT}"
  if [ -n "$1" ]; then sed -n "$(( $1 + 1 )),\$p" "$f" 2>/dev/null
  else tail -n 400 "$f" 2>/dev/null; fi
}
# The last message of this turn that has text in it: its lines grouped by message id, as a
# JSON array of each line's text (one text block a line). Nothing when the turn has none.
_turn_last_blocks() {
  _turn_lines "$1" \
    | jq -Rc 'fromjson? // empty | select(.type == "assistant")
              | { id: (.message.id // ""),
                  t: ([(.message.content // [])[] | select(.type == "text") | .text] | join("")) }
              | select(.t | test("\\S"))' 2>/dev/null \
    | jq -sc 'if length == 0 then empty
              else (last.id) as $i
                | (if $i == "" then [last] else map(select(.id == $i)) end)
                | map(.t) end' 2>/dev/null
}
# The Stop's final text block, or nothing (no field, or only blanks in it).
_stop_said() {
  local s
  s="$(printf '%s' "$input" | jq -r '.last_assistant_message // "" | strings' 2>/dev/null)"
  case "$s" in *[![:space:]]*) printf '%s' "$s" ;; esac
}
# $1 = the line this turn starts at, or empty. The turn's final message, whole.
_turn_answer() {
  local said blocks last ls ss txt _try
  said="$(_stop_said)"
  if [ -n "$said" ]; then
    blocks="$(_turn_last_blocks "$1")"
    last="$(jq -r '.[-1] // empty' <<< "$blocks" 2>/dev/null)"
    ls="$(printf '%s' "$last" | tr -d '[:space:]')"; ss="$(printf '%s' "$said" | tr -d '[:space:]')"
    if [ "$ls" = "$ss" ]; then
      jq -r 'join("\n\n")' <<< "$blocks" 2>/dev/null
    else
      printf '%s' "$said"
    fi
    return 0
  fi
  for _try in 1 2 3 4 5; do
    txt="$(_turn_last_blocks "$1" | jq -r 'join("\n\n")' 2>/dev/null)"
    [ -n "$txt" ] && break
    sleep 0.2
  done
  printf '%s' "$txt"
}

# A CONNECTED APP'S TURN IS OVER (see its mark, in the prompt block below): its answer, or
# why there is none, goes where lib/connect-turns.mjs reads it, and the mark goes with it.
# $1 is the failure to record, or empty on a Stop, when the turn's FINAL message is the
# answer: whole, not the 220-character excerpt an inbox row carries. Read the way the
# Telegram reply is read below (_turn_answer): the Stop's own final text first, and the
# transcript after this turn's own prompt only to make it whole, so neither an earlier turn's
# message nor this turn's text before a tool call can be taken for it. A turn with no
# armed record was never this app's to answer (a forged prefix): its mark goes, nothing more.
#   TWO ENDS ARE NOT ANSWERS (docs/CONNECT.md, MCP sign-in). A run that asked an MCP server to
# sign in is HELD: the PostToolUse capture left .app.held beside the mark, the app is being
# asked to sign in, and the words this run ended on ("open this link") are not the reply. And
# the re-auth step, armed with a fourth field `auth:<id>`, ends by saying which sign-in it
# finished (<turn>.authed), so the server re-runs the held turn and never takes the step's
# last message for its answer.
_app_end() {
  local m="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.app" a_start="" a_turn="" a_dir="" a_extra="" a_txt="" a_n
  if [ -f "$m.armed" ]; then
    IFS=$'\x1f' read -r a_start a_turn a_dir a_extra < "$m.armed" 2>/dev/null
    case "$a_start" in ''|*[!0-9]*) a_start="" ;; esac
    if [ -n "$a_start" ] && [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ]; then
      a_n="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
      case "$a_n" in ''|*[!0-9]*) a_n=0 ;; esac
      [ "$a_start" -gt "$a_n" ] && a_start=""
    fi
    if [[ "${a_turn:-}" =~ ^t_[0-9a-z]{9}[0-9a-f]{16}$ ]] && [[ "${a_extra:-}" =~ ^auth:a_[0-9a-f]{32}$ ]] \
       && case "${a_dir:-}" in /?*) [ -d "$a_dir" ] ;; *) false ;; esac; then
      jq -nc --arg a "${a_extra#auth:}" --argjson at "$now" '{auth: $a, at: $at}' > "$a_dir/$a_turn.authed.tmp" 2>/dev/null \
        && mv -f "$a_dir/$a_turn.authed.tmp" "$a_dir/$a_turn.authed" 2>/dev/null
      rm -f "$a_dir/$a_turn.authed.tmp" 2>/dev/null
    elif [[ "${a_turn:-}" =~ ^t_[0-9a-z]{9}[0-9a-f]{16}$ ]] && [ -z "$a_extra" ] && [ ! -f "$m.held" ] \
       && case "${a_dir:-}" in /?*) [ -d "$a_dir" ] ;; *) false ;; esac; then
      if [ -z "$1" ] && [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ]; then
        a_txt="$(_turn_answer "$a_start")"
      elif [ -z "$1" ]; then
        a_txt="$(_stop_said)"          # no transcript to make it whole: the Stop's own words
      fi
      if [ -n "$a_txt" ]; then
        jq -n --arg t "$a_txt" --argjson at "$now" '{state: "answered", text: $t, at: $at}'
      else
        jq -n --arg m "${1:-the turn ended without an answer}" --argjson at "$now" '{state: "failed", message: $m, at: $at}'
      fi > "$a_dir/$a_turn.reply.json.tmp" 2>/dev/null \
        && mv -f "$a_dir/$a_turn.reply.json.tmp" "$a_dir/$a_turn.reply.json" 2>/dev/null
      rm -f "$a_dir/$a_turn.reply.json.tmp" 2>/dev/null
    fi
  fi
  rm -f "$m" "$m.armed" "$m.held" 2>/dev/null
  return 0
}

# --- a prompt typed into a RUNNING turn is the next task, not a replacement ----
# Claude Code folds a message submitted mid-turn into the turn in progress, and the agent
# reads it as a change of direction: task A is dropped for task B and nothing says so.
# fleet-send now queues its own traffic (bin/fleet-send, "the queue"), but a prompt a
# HUMAN types into a busy session goes straight in, and the launch contract alone is one
# paragraph among many. So the prompt is labelled where the agent reads it.
#   Measured on 2.1.280 before relying on it: a mid-turn submit DOES fire UserPromptSubmit
# (two prompts, two events, one Stop), and so does a background task's completion — as a
# "prompt" of `<task-notification>…`, which is the machine talking and is skipped here.
#   "MID-TURN" IS THE STATUS THIS HOOK LAST WROTE, read before it is overwritten below:
# `working` means a turn started and has not Stopped. An Esc interrupt fires NO Stop
# (measured), so `working` alone would label the first prompt after an interrupt as queued
# behind the task the human just abandoned — so the turn's transcript is checked for the
# interrupt record too. What was asked is kept in <session_id>.task: its first line, and
# the transcript line the turn began at.
if [ "$EVENT" = "UserPromptSubmit" ]; then
  # What this prompt's turn is told, gathered and printed ONCE below: the hook may write a
  # single JSON object to stdout, and a second one makes Claude Code ignore both.
  _ctx=""
  _prompt="$(printf '%s' "$input" | jq -r '.prompt // ""' 2>/dev/null)"
  _taskf="$FLEET_DIR/$SESSION.task"
  # Any turn starting, the machine's own included (a job's <task-notification> is exactly
  # the turn a WAITING Stop is waiting for), ends the wait: that turn's Stop decides.
  rm -f "$FLEET_DIR/$SESSION.wait" 2>/dev/null
  case "$_prompt" in
    "<task-notification>"*|"<local-command"*|"") ;;
    *)
      # Somebody asked for something: a new turn chain, so the next DONE is news whatever
      # the last one said (_done_again).
      rm -f "$FLEET_DIR/$SESSION.donemark" 2>/dev/null
      _prev="$(jq -r '.status // ""' "$FLEET_DIR/$SESSION.json" 2>/dev/null)"
      _t_at=""; _t_line=""
      [ -f "$_taskf" ] && IFS=$'\x1f' read -r _t_at _t_line < "$_taskf"
      case "$_t_at" in ''|*[!0-9]*) _t_at="" ;; esac
      _mid=0
      # ── AND THE AGENT HAS TO SAY SO ITSELF, because the status above is only what this hook
      # last WROTE. A prompt that started no turn (a hook refused it, the API failed before the
      # first token) leaves `working` and its own .task behind with no Stop to clear them, and
      # the NEXT prompt into that idle session was labelled as arriving mid-task — quoting the
      # same prompt as the task in hand when it was the one re-sent. Seen twice in one day on
      # the owner's own prompts into an idle lead.
      #   The measurement is the agent's note about itself, <config>/sessions/<pid>.json, found
      # by walking up from this hook to the process whose note names this session. Measured on
      # 2.1.284 at the moment this hook runs: an idle submit already reads `busy`, with
      # statusUpdatedAt 60–230ms old — the prompt itself flipped it; a mid-turn submit reads
      # `busy` since the turn began, 5.4s earlier in the measured case. So "a turn is running"
      # is busy AND busy since before this prompt. 2s of margin: a prompt sent in a turn's
      # first two seconds goes unlabelled, which is the harmless direction. No note, no
      # measurement, no label.
      _busy_ms=""
      _p="$PPID"; _cfg="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
      for _ in 1 2 3 4 5 6; do
        case "$_p" in ''|0|1|*[!0-9]*) break ;; esac
        if [ -f "$_cfg/sessions/$_p.json" ]; then
          _busy_ms="$(jq -r --arg s "$SESSION" --arg p "$_p" \
            'select(.sessionId == $s and (.pid|tostring) == $p and .status == "busy")
             | (now * 1000 - (.statusUpdatedAt // 0)) | floor' "$_cfg/sessions/$_p.json" 2>/dev/null)"
          break
        fi
        _p="$(ps -o ppid= -p "$_p" 2>/dev/null | tr -d ' ')"
      done
      case "$_busy_ms" in ''|*[!0-9]*) _busy_ms=0 ;; esac
      # ...and never the prompt being annotated: if the task in hand IS this prompt, it was
      # re-sent, not queued behind anything.
      _this="$(printf '%s\n' "$_prompt" | awk 'NF { print; exit }' | tr '\t\037' '  ')"
      if [ "$_prev" = working ] && [ -n "$_t_line" ] && [ "$_busy_ms" -ge 2000 ] \
         && [ "$_t_line" != "${_this:0:160}" ]; then
        _mid=1
        if [ -n "$_t_at" ] && [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] \
           && tail -n "+$(( _t_at + 1 ))" "$TRANSCRIPT" 2>/dev/null \
              | grep -F '[Request interrupted by user' >/dev/null 2>&1; then
          _mid=0
        fi
      fi
      # fleet-send --now: pasted into the turn ON PURPOSE, as an interrupt. Say nothing, for
      # THAT prompt only. The mark carries the checksum of the prompt it was written for
      # (bin/fleet-send _now_sum, blanks removed on both sides), because an empty mark was
      # spent by whichever prompt came next: a --now whose prompt never arrived took the label
      # off the next send into that turn, the label that keeps the task in hand from being
      # dropped. A mark for another prompt is left for its own, until it is an hour old; an
      # empty one is from an older fleet-send and names nothing, so it skips nothing.
      _nowf="$FLEET_DIR/${SOCK:-_}.${SLOT:-_}.now"
      if [ -n "$SOCK" ] && [ -n "$SLOT" ] && [ -f "$_nowf" ]; then
        _now_at=""; _now_sum=""
        IFS=$'\x1f' read -r _now_at _now_sum < "$_nowf" 2>/dev/null
        case "$_now_at" in ''|*[!0-9]*) _now_at=0 ;; esac
        if [ -n "$_now_sum" ] \
           && [ "$_now_sum" = "$(printf '%s' "$_prompt" | LC_ALL=C tr -d ' \t\r\n' | cksum | awk '{ print $1 "-" $2 }')" ]; then
          rm -f "$_nowf"; _mid=0
        elif [ -z "$_now_sum" ] || [ $(( $(date +%s) - _now_at )) -gt 3600 ]; then
          rm -f "$_nowf"
        fi
      fi
      # A resume prompt starts a resume turn; folded into a turn already running it changes
      # nothing. Anything else is somebody asking, and the turn is theirs (see RESUME_TAG).
      case "$_prompt" in
        "$RESUME_TAG"*) [ "$_mid" = 0 ] && _resume_mark ;;
        *)              rm -f "$_resf" 2>/dev/null ;;
      esac
      # ...and a heartbeat the same way: its words start a heartbeat turn, anything else that
      # reaches the session makes the turn somebody's.
      case "$_prompt" in
        *"$HEARTBEAT_PROMPT"*) [ "$_mid" = 0 ] && _heartbeat_mark ;;
        *)                     rm -f "$_hbf" 2>/dev/null ;;
      esac
      if [ "$_mid" = 1 ]; then
        _ctx="[fleet] This message arrived while you were still working on: \"$_t_line\". It is QUEUED WORK, not a replacement: add it to your task list, finish the task in hand, then do this one — unless this message itself says to stop or switch (stop, instead, drop that, first do). Your closing report lists every task you received this turn with its state."
      else
        # A new turn: this prompt IS the task in hand. A fleet reply preamble is not what
        # was asked, so the first line after it is.
        _first="$_prompt"
        # Nor is the queued-work label fleet-send puts in front of a message for a codex turn
        # (codex writes no note for the label here to measure by), when that message ends up
        # starting a turn of its own.
        case "$_first" in "[fleet] This request comes from"*|"[fleet] This message arrived while"*)
          _first="$(printf '%s\n' "$_first" | awk 'f && NF { print; exit } !NF { f = 1 }')" ;;
        esac
        _first="$(printf '%s\n' "$_first" | awk 'NF { print; exit }' | tr '\t\037' '  ')"
        _tl=0
        [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] \
          && _tl="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
        case "$_tl" in ''|*[!0-9]*) _tl=0 ;; esac
        printf '%s\x1f%s\n' "$_tl" "${_first:0:160}" > "$_taskf" 2>/dev/null
        # Where this turn chain starts, for _bg_running. A prompt folded into a running turn
        # keeps the chain it joined.
        printf '%s\n' "$_tl" > "$FLEET_DIR/$SESSION.chain" 2>/dev/null
      fi ;;
  esac
  # ── A TURN THE OWNER STARTED FROM TELEGRAM (bin/fleet-telegram) ───────────────
  # Marked HERE, from the prompt itself, and not from the reply address it rides in on. The
  # address reaches this session two ways: a paste writes it before the prompt is typed, but
  # the mod writes it at the turn.start of its own delivery, asynchronously — so on the
  # mod's path an address-only mark could land after the turn's first tool call, and the
  # guard would let that call through unrestricted. The daemon puts `[telegram] ` in front
  # of everything it delivers, the prompt is in this payload, and so the mark is written
  # before the model has produced a token. hooks/fleet-telegram-guard.sh holds the turn to
  # the allowlist while the mark exists; the Stop below clears it.
  #   A prompt typed INTO that turn keeps it marked (the owner's phone words are in its
  # context now); a new turn that is not from Telegram clears it, which is also what an Esc
  # interrupt — it fires no Stop — needs. The machine's own turns leave it as it is.
  #   The mark holds the channel's state dir, which is where the guard reads the owner's
  # allowlist: the reply address's directory when it is already here, else the default.
  if [ -n "${CLAUDE_FLEET_SOCK:-}" ] && [ -n "$SLOT" ]; then
    _tgm="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.telegram"
    case "$_prompt" in
      "[telegram] "*)
        _tgd="${HOME}/.config/ghostfleet/telegram"
        _tgr="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.reply-to"
        if [ -f "$_tgr" ]; then
          IFS=$'\x1f' read -r _tgs _ _tgrd _ < "$_tgr" 2>/dev/null
          [ "${_tgs:-}" = telegram ] && case "${_tgrd:-}" in /*) _tgd="$_tgrd" ;; esac
        fi
        _tgw="$FLEET_DIR/telegram/${CLAUDE_FLEET_SOCK}.${SLOT}"
        mkdir -p "$_tgw" 2>/dev/null && chmod 700 "$_tgw" 2>/dev/null
        printf '%s\n' "$_tgd" > "$_tgm" 2>/dev/null
        _tgg="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)/fleet-telegram-guard.sh"
        _tga="$(CLAUDE_FLEET_SOCK="$CLAUDE_FLEET_SOCK" CLAUDE_FLEET_SLOT="$SLOT" "$_tgg" --list 2>/dev/null)"
        [ -n "$_tga" ] || _tga="the tools the channel allows"
        # What a scoped entry means comes from the guard, so the turn is told the rules the
        # guard will hold it to: a list with a :checkout entry or a command entry has more
        # than the scratch folder to say.
        _tgn="$(CLAUDE_FLEET_SOCK="$CLAUDE_FLEET_SOCK" CLAUDE_FLEET_SLOT="$SLOT" "$_tgg" --notes 2>/dev/null)"
        _ctx="${_ctx:+$_ctx

}[fleet] The owner wrote this from Telegram, on their phone. Answer the owner: your final message is sent back to them there, so make it the answer — short, plain, no tables (Telegram shows bold, italics, code and links). This turn's tools are limited to: $_tga. ${_tgn:-Files may be written only under $_tgw/.} To get anything else done, delegate: fleet_send it to the right session (fleet_spawn a worker for new work), then tell the owner who has it." ;;
      "<task-notification>"*|"<local-command"*|"") ;;
      *) [ "${_mid:-0}" = 0 ] && rm -f "$_tgm" 2>/dev/null ;;
    esac
  fi
  # ── A TURN A CONNECTED APP STARTED (lib/connect-turns.mjs) ────────────────────
  # ARMED BY ITS OWN PROMPT AND NOTHING ELSE. The dispatcher hands a turn to fleet-send,
  # which may hold it behind a turn already running, so the next Stop is not necessarily
  # this turn's (CLAUDE.md, "A prompt sent to a busy session Stops the WRONG turn first").
  # The prompt it delivers starts `[app:<client> <turn id>] `, and only the UserPromptSubmit
  # carrying that prefix starts the turn: it takes the handoff the dispatcher left beside the
  # session (.app-next: the turn, its client, the scope its token was granted, its files),
  # writes the mark the guard holds the turn to (.app, one JSON line), and notes where in the
  # transcript the turn begins (.app.armed), so its Stop reads this turn's answer and never an
  # earlier one.
  #   A PREFIX WITH NO HANDOFF THAT NAMES IT is still marked, and the mark allows nothing:
  # typed by hand, delivered after the dispatcher gave the turn up, or forged inside some
  # other text, it runs with no tools rather than with all of them. Nobody is waiting on its
  # answer, so nothing is armed.
  #   Like the Telegram mark: a prompt typed into the running app turn keeps it marked, and
  # a new turn that is not the app's ends it, which is what an Esc (no Stop) needs; that turn
  # is answered `failed`, since it will never end on its own.
  if [ -n "${CLAUDE_FLEET_SOCK:-}" ] && [ -n "$SLOT" ]; then
    _apm="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.app"
    case "$_prompt" in
      "[app:"*|"[app-auth:"*)
        # `[app-auth:` is the step that finishes an MCP sign-in for a held turn (see _app_end):
        # its handoff says kind "auth" and names the sign-in, and a prefix of one kind never
        # takes the other kind's handoff, so a typed `[app:` cannot pick up the step's scope.
        _apre='^\[(app|app-auth):([a-z0-9][a-z0-9_-]{0,63}) (t_[0-9a-z]{9}[0-9a-f]{16})\] '
        _apc=""; _apt=""; _apa=""; _apd=""; _apk=""; _apu=""
        if [[ "${_prompt%%$'\n'*}" =~ $_apre ]]; then
          _apk="turn"; [ "${BASH_REMATCH[1]}" = app-auth ] && _apk="auth"
          _apc="${BASH_REMATCH[2]}"; _apt="${BASH_REMATCH[3]}"
        fi
        # A turn this one replaces without a Stop between them is over, unanswered.
        [ "${_mid:-0}" = 0 ] && [ -f "$_apm" ] && _app_end "a new turn began before it answered"
        if [ -n "$_apt" ] && [ -f "$_apm-next" ]; then
          IFS=$'\x1f' read -r _apa _apd _apu < <(jq -r --arg c "$_apc" --arg t "$_apt" --arg k "$_apk" '
            select(.client == $c and .turn == $t and (.kind // "turn") == $k and (.dir | type == "string" and startswith("/"))
                   and ($k == "turn" or (.auth | type == "string" and test("^a_[0-9a-f]{32}$"))))
            | [(.allow // {} | {tools: (.tools // []), deny: (.deny // []), read: (.read // []), skills: (.skills // [])} | tojson), .dir, (.auth // "")]
            | join("\u001f")' "$_apm-next" 2>/dev/null)
        fi
        if [ -n "$_apa" ] && [ -d "$_apd" ]; then
          jq -cn --arg c "$_apc" --arg t "$_apt" --argjson a "$_apa" '{client: $c, turn: $t, allow: $a}' \
            > "$_apm.tmp" 2>/dev/null && mv -f "$_apm.tmp" "$_apm" 2>/dev/null
          rm -f "$_apm.held" 2>/dev/null
          _tl=0
          [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] && _tl="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
          case "$_tl" in ''|*[!0-9]*) _tl=0 ;; esac
          if [ "$_apk" = auth ]; then
            printf '%s\x1f%s\x1f%s\x1fauth:%s\n' "$_tl" "$_apt" "$_apd" "$_apu" > "$_apm.armed" 2>/dev/null
          else
            printf '%s\x1f%s\x1f%s\n' "$_tl" "$_apt" "$_apd" > "$_apm.armed" 2>/dev/null
            printf '{"at":%s}\n' "$now" > "$_apd/$_apt.running.tmp" 2>/dev/null \
              && mv -f "$_apd/$_apt.running.tmp" "$_apd/$_apt.running" 2>/dev/null
          fi
          rm -f "$_apm-next" 2>/dev/null
        else
          jq -cn --arg c "$_apc" --arg t "$_apt" '{client: $c, turn: $t, allow: {tools: [], deny: [], read: [], skills: []}}' \
            > "$_apm.tmp" 2>/dev/null && mv -f "$_apm.tmp" "$_apm" 2>/dev/null
          rm -f "$_apm.armed" 2>/dev/null
          _dbg "UserPromptSubmit $SESSION: an [app:] prompt for '${_apt:-?}' with no handoff naming it — marked with nothing allowed"
        fi ;;
      "<task-notification>"*|"<local-command"*|"") ;;
      *) [ "${_mid:-0}" = 0 ] && [ -f "$_apm" ] && _app_end "a new turn began before it answered" ;;
    esac
  fi
  # ── A FILE THE PERSON NAMES THAT IS ON THE PAIRED MACHINE (lib/named-files.mjs) ──
  # This half is for the PHONE's message, which arrives the way any send does and is told from the rest
  # by its own mark, `owner` with these exact words. A prompt typed at the terminal is the mod's half
  # (register.js FILES): this hook is given no word on where a prompt came from. The command takes the
  # marks this prompt used up either way. Decided here first, so a prompt that could name no path, or a
  # machine paired with none, costs a string match and a stat.
  case "$_prompt" in */*|*'~'*)
    _pfile="${GHOSTFLEET_SERVE_CONFIG:-$HOME/.config/ghostfleet/serve.json}"; _pfile="$(dirname "$_pfile")/serve-peers.json"
    case "${CLAUDE_FLEET_EVENT_AGENT:-}" in ""|claude|codex)
      if [ -z "$NESTED" ] && [ -n "$SOCK" ] && [ -n "$SLOT" ] && [ -s "$_pfile" ] && command -v node >/dev/null 2>&1; then
        _hsrc="${BASH_SOURCE[0]}"
        while [ -L "$_hsrc" ]; do _hl="$(readlink "$_hsrc")"; case "$_hl" in /*) _hsrc="$_hl" ;; *) _hsrc="$(dirname "$_hsrc")/$_hl" ;; esac; done
        _nf="$(printf '%s' "$_prompt" | node "$(cd "$(dirname "$_hsrc")/../lib" 2>/dev/null && pwd)/named-files.mjs" phone \
          "fleet=$FLEET_DIR" "sock=$SOCK" "slot=$SLOT" "session=$SESSION" "at=$(($(date +%s) * 1000))" 2>/dev/null)"
        [ -n "$_nf" ] && _ctx="${_ctx:+$_ctx

}$_nf"
      fi ;;
    esac ;;
  esac
  if [ -n "$_prompt" ] && _recall_lead; then
    _rc="$(_know_recall "$_prompt")"
    [ -n "$_rc" ] && _ctx="${_ctx:+$_ctx

}$_rc"
  fi
  [ -n "${_ctx:-}" ] && jq -n --arg c "$_ctx" '{hookSpecificOutput: {hookEventName: "UserPromptSubmit", additionalContext: $c}}' 2>/dev/null
  # ── JARVIS'S LEDGER: what the OWNER said, which is how a yes is proven ────────
  # Jarvis's confirm-list (lib/jarvis.mjs) lets a listed action through only after a yes that
  # the model did not write. This is where that yes is recorded: a prompt SUBMITTED into
  # Jarvis's own master, which is him at the desk, the phone's composer, or a transcript of
  # his voice. The machine's own traffic — every nudge, relay and reply-to preamble starts
  # with [fleet], Claude Code's injected turns with < — is dropped by the recorder, so a
  # worker answering "yes" can never be read as him saying it. Jarvis's master only: the
  # marker names its socket, and the name is read from tmux, not from the environment.
  if [ -n "$SOCK" ] && [ "$SLOT" = master ] && [ -f "$HOME/.config/ghostfleet/jarvis" ] \
     && grep -qsx on "$HOME/.config/ghostfleet/jarvis.enabled" && grep -qs "^scope=." "$HOME/.config/ghostfleet/jarvis" \
     && [ "$SOCK" = "$(grep -m1 '^sock=' "$HOME/.config/ghostfleet/jarvis" 2>/dev/null | cut -d= -f2-)" ]; then
    printf '%s' "$_prompt" | "$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)/../bin/fleet-jarvis" said --from owner >/dev/null 2>&1
  fi
fi
[ "$EVENT" = "Stop" ] && rm -f "$FLEET_DIR/$SESSION.task" 2>/dev/null
# A LEAD'S CONVERSATION PAST ITS LINE IS OFFERED A ROTATION (lib/rotate.mjs: why, and where the
# line is). Asked at a Stop because that is between turns, which is the only time a rotation may
# fire, and asked of master only: workers are disposable already. In the background, since the
# first measurement of a months-old transcript reads all of it, and at most every ten minutes, by
# the age of the measurement it leaves (<sock>.master.rotation.json): every later read is only
# what was appended since, but a busy lead stops a few hundred times a day. Claude only — the
# compactions are counted in claude's transcript.
if [ "$EVENT" = "Stop" ] && [ "$SLOT" = master ] && [ -n "$SOCK" ] && [ -z "$NESTED" ] \
   && [ -z "${CLAUDE_FLEET_EVENT_AGENT:-}" ] && [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] \
   && [ "${CLAUDE_FLEET_ROTATE:-}" != off ]; then
  _rk="$FLEET_DIR/$SOCK.$SLOT.rotation.json"
  if [ ! -f "$_rk" ] || [ -n "$(find "$_rk" -mmin "+${CLAUDE_FLEET_ROTATE_EVERY_MIN:-10}" 2>/dev/null)" ]; then
    nohup node "$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)/../lib/rotate.mjs" check \
      --dir "$FLEET_DIR" --sock "$SOCK" --slot "$SLOT" --id "$SESSION" --transcript "$TRANSCRIPT" </dev/null >/dev/null 2>&1 &
  fi
fi
# The Telegram turn is over (see the mark above): its Stop ends the allowlist, so the next
# turn — typed at the desk, or a queued prompt from anyone else — runs as it always did.
case "$EVENT" in Stop|StopFailure)
  [ -n "${CLAUDE_FLEET_SOCK:-}" ] && [ -n "$SLOT" ] \
    && rm -f "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.telegram" 2>/dev/null ;;
esac
# ...and so is a connected app's (see its mark above): its Stop carries the answer back.
case "$EVENT" in
  Stop)        [ -n "${CLAUDE_FLEET_SOCK:-}" ] && [ -n "$SLOT" ] && [ -f "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.app" ] \
                 && _app_end "" ;;
  StopFailure) [ -n "${CLAUDE_FLEET_SOCK:-}" ] && [ -n "$SLOT" ] && [ -f "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.app" ] \
                 && _app_end "the turn failed before it answered" ;;
esac

# The resume turn's verdict, decided once, before the record is written: `resume` while it
# runs, `resumed` on a Stop that produced nothing. The record carries it so fleet-serve's
# phone push can tell the two turns apart; the inbox block below uses it for the row.
TURN=""
if [ -f "$_resf" ]; then
  case "$EVENT" in
    Stop)        _resume_produced || TURN=resumed; rm -f "$_resf" 2>/dev/null ;;
    StopFailure) rm -f "$_resf" 2>/dev/null ;;
    *)           TURN=resume ;;
  esac
fi
# A heartbeat's verdict the same way: `heartbeat` while it runs, `heartbeat-ok` on a Stop that
# said only HEARTBEAT_OK. A Stop that said anything else is an ordinary turn's.
if [ -z "$TURN" ] && [ -f "$_hbf" ]; then
  case "$EVENT" in
    Stop)        _heartbeat_quiet && TURN=heartbeat-ok; rm -f "$_hbf" 2>/dev/null ;;
    StopFailure) rm -f "$_hbf" 2>/dev/null ;;
    *)           TURN=heartbeat ;;
  esac
fi
# ...and `waiting` for a Stop whose session still runs a background job of its own
# (_bg_running). A resume verdict stands as it is: that turn made nothing either way.
#   CLAUDE_FLEET_WAIT_FIRE is set only by the watcher (_wait_watch) when it files the DONE a
# waiting Stop held back and no later Stop came to file: its run writes no record (the
# session may be gone, and a record written now would bring it back) and asks nothing again.
_WFIRE="${CLAUDE_FLEET_WAIT_FIRE:-}"
WAIT_JOBS=""; UNSURE_JOBS=""
if [ "$EVENT" = Stop ] && [ -z "$TURN" ] && [ -z "$_WFIRE" ] && [ -z "$NESTED" ]; then
  WAIT_JOBS="$(_bg_running)"
  if [ $? = 3 ]; then
    UNSURE_JOBS="$WAIT_JOBS"; WAIT_JOBS=""
    _dbg "Stop $SESSION: background job(s) with no end on record, and neither lsof nor /proc to ask — a DONE that says so"
  fi
  [ -n "$WAIT_JOBS" ] && { TURN=waiting; _dbg "Stop $SESSION: $(printf '%s\n' "$WAIT_JOBS" | grep -c .) background job(s) still running — WAITING, not DONE"; }
fi
# A Stop with nothing left running settles any wait still armed.
[ "$EVENT" = Stop ] && [ "$TURN" != waiting ] && rm -f "$FLEET_DIR/$SESSION.wait" 2>/dev/null

case "$EVENT" in
  UserPromptSubmit) status="working"                       # any new prompt un-parks the session
    if [ -n "$SLOT" ]; then
      [ -n "${CLAUDE_FLEET_SOCK:-}" ] && rm -f "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.$SLOT.parked" 2>/dev/null
      rm -f "$FLEET_DIR/$SLOT.parked" 2>/dev/null                                    # legacy bare marker
    fi ;;
  Notification)
    # Claude fires Notification for real attention (permission / a question) AND for
    # benign idle ("Claude is waiting for your input"), which a long-running lead or
    # watcher trips constantly. Only real attention is a need-you; idle-waiting means
    # the turn is over and it's sitting at the prompt → 'ready'.
    low="$(printf '%s' "$NOTE" | tr '[:upper:]' '[:lower:]')"
    case "$low" in
      # benign idle — the turn is over, it's sitting at the prompt
      *"waiting for your input"*|*"waiting for your response"*|*"is waiting"*) status="ready" ;;
      # a HARD block genuinely needs you (fleet-answer unblocks these)
      *"limit reached"*|*"rate limit"*|*"approaching your"*) status="need-you" ;;
      # usage ADVISORIES ("You've used 77% of your weekly limit · resets 7pm") are
      # informational: nothing is waiting on you, so they must not paint "need you"
      # on the card. Checked after the hard-block patterns above.
      *"you've used"*|*"youve used"*|*"% of your"*) status="ready" ;;
      *) status="need-you" ;;
    esac
    ;;
  Stop)             status="ready"    ;;
  StopFailure)      status="ready"    ;;   # the turn is over; `failure` says how
  SubagentStop)     status="working"  ;;
  SessionStart)     status="idle"     ;;
  *)                status="working"  ;;
esac

# ── AN AUTO-COMPACTION IS A SessionStart IN THE MIDDLE OF A TURN ─────────────
# Claude Code compacts when the context fills, mid-turn as often as not, and then fires
# SessionStart with `source: "compact"` under the same session id. Writing `idle` for it left
# a working session reading idle until that turn's Stop, since nothing in between writes
# `working` again: a session with a live spinner, 1h20m into one turn, was listed as idle.
# So a compaction leaves the record's status as it found it; a record with none gets `idle`.
#   ONLY THE RECORD. `status` stays what it was for everything below, where `need-you` files a
# row and wakes a lead whatever the event: a question answered long ago would be raised again.
rec_status="$status"
if [ "$EVENT" = SessionStart ] && [ "$(printf '%s' "$input" | jq -r '.source // ""' 2>/dev/null)" = compact ]; then
  _kept="$(jq -r '.status // ""' "$FLEET_DIR/$SESSION.json" 2>/dev/null)"
  rec_status="${_kept:-$status}"
fi

# --- write status file (atomic) ----------------------------------------------
# THE MOD'S FIELDS RIDE ALONG. mods/ghostfleet writes a Claude session's exact state into
# this same record from inside Claude Code (source, state, turnId, mod, usage), and this
# hook rebuilds the record from nothing on every event, so without this every Stop and
# every Notification would wipe them and the readers would fall back to the pane until
# the mod's next write. Read from the file at the moment of writing, not at the top: the
# mod writes while this hook runs, and the later the read the smaller the window in which
# its write is lost. The list is mods/ghostfleet/hooks/shape.js's MOD_FIELDS, and the
# suite holds the two to each other.
_mod="$(jq -c '{source, state, turnId, mod, usage, ledger} | with_entries(select(.value != null))' \
  "$FLEET_DIR/$SESSION.json" 2>/dev/null)"

# ── A CONVERSATION THAT CHANGES PANES CHANGES SLOTS, AND THAT IS NEVER QUIET ────────────
# The slot above is the pane's name, which is right for a rename (same pane, new name) and
# is also how a conversation resumed into the WRONG pane takes that pane's name: measured,
# a worker's conversation launched into its fleet's lead pane rewrote its own record from
# the worker's name to `master` on its first event, the worker's card had nothing left under
# its name, and the fleet dir held two `master` records that every reader settled by `ts`.
# The pane really is running it, so the record still says so — but the move is written to
# slot-claim.log, with every other record that claims the slot, so it is found the day it
# happens rather than four days later. A rename keeps its pane and is not logged.
if [ -n "$SOCK" ] && [ -n "$SLOT" ] && [ -f "$FLEET_DIR/$SESSION.json" ]; then
  IFS=$'\x1f' read -r _osock _oslot _opane < <(jq -r \
    '[(.sock // ""), (.slot // ""), (.pane // "")] | join("\u001f")' "$FLEET_DIR/$SESSION.json" 2>/dev/null)
  if [ "$_osock" = "$SOCK" ] && [ -n "$_oslot" ] && [ "$_oslot" != "$SLOT" ] \
     && [ -n "$PANE" ] && [ "$_opane" != "$PANE" ]; then
    _rivals="$(jq -r --arg s "$SOCK" --arg l "$SLOT" --arg me "$SESSION" \
      'select(.sock == $s and .slot == $l and .session_id != $me) | .session_id' \
      "$FLEET_DIR"/*.json 2>/dev/null | tr '\n' ' ')"
    printf '%s %s/%s: conversation %s MOVED here from %s (pane %s -> %s)%s\n' \
      "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$SOCK" "$SLOT" "$SESSION" "$_oslot" "${_opane:-?}" "$PANE" \
      "${_rivals:+ — this slot is also claimed by: ${_rivals% }}" >> "$FLEET_DIR/slot-claim.log" 2>/dev/null
    _dbg "$EVENT $SESSION moved $_oslot -> $SLOT (pane ${_opane:-?} -> $PANE)${_rivals:+, rivals: ${_rivals% }}"
  fi
fi
case "$_mod" in '{'*) ;; *) _mod='{}' ;; esac
# A BRIDGE'S OWN FIELDS, merged last. The codex bridge (hooks/codex-fleet-event.sh) hands this
# hook a fleet-side transcript in Claude's shape, because the relay below reads one — while
# the record has always named codex's ROLLOUT, with `agent: codex`, since lib/codex-rollout.mjs
# wrote it: fleet-restart's reopen, slot-claim and an agent switch dispatch on those two
# fields. Without this, the first hook event rewrote a codex record as a claude one pointing
# at a file no codex reader can open. An object or nothing: anything else is dropped, so a
# bad value costs the fields and never the record.
_rec='{}'
[ -n "${CLAUDE_FLEET_EVENT_RECORD:-}" ] \
  && _rec="$(printf '%s' "$CLAUDE_FLEET_EVENT_RECORD" | jq -c 'if type == "object" then . else {} end' 2>/dev/null)"
case "$_rec" in '{'*) ;; *) _rec='{}' ;; esac
tmp="$FLEET_DIR/.$SESSION.$$.tmp"
if [ -n "$_WFIRE" ]; then
  :                                   # the watcher's DONE: the record is the session's, not ours
elif jq -n \
  --arg id "$SESSION" --arg z "$ZELL" --arg slot "$SLOT" \
  --arg sock "$SOCK" --arg pane "$PANE" \
  --arg cwd "$CWD" --arg folder "$folder" --arg branch "$branch" \
  --arg status "$rec_status" --arg tr "$TRANSCRIPT" --argjson ts "$now" --arg from "$FROM" \
  --argjson mod "$_mod" --arg failure "$FAILURE" --arg fmsg "$FAILURE_MSG" --arg turn "$TURN" \
  --arg nested "$NESTED" --argjson rec "$_rec" \
  '{session_id:$id, zellij:$z, sock:$sock, slot:$slot, pane:$pane, cwd:$cwd, folder:$folder,
    branch:$branch, status:$status, transcript:$tr, ts:$ts}
   + (if $from != "" then {continued_from:$from} else {} end)
   + (if $turn != "" then {turn:$turn} else {} end) + $mod
   + (if $nested != "" then {nested_under:($nested | tonumber)} else {} end)
   + (if $failure != "" then {failure:({error:$failure, at:$ts} + (if $fmsg != "" then {message:$fmsg} else {} end))} else {} end)
   + $rec' \
  >"$tmp" 2>/dev/null
then
  mv -f "$tmp" "$FLEET_DIR/$SESSION.json" 2>/dev/null || _dbg "write: could not move $tmp into place"
else
  _dbg "write: jq could not build the record for $SESSION ($EVENT)"
  rm -f "$tmp" 2>/dev/null
fi
# A nested agent's record is the whole of what it gets (see _host_agent): every block below
# is a row, a wake, a push or a popup, and each of those would be filed for the session whose
# environment it inherited.
[ -z "$NESTED" ] || exit 0

# A START ANSWERS THE LAST END. The slot runs again, so an end recorded for it (.ended, above) is
# no longer a card, and an .asked nobody consumed (a stop of a session that was already dead) is
# not about the next end. And this CONVERSATION runs again, wherever: reopened under another name
# and later stopped, its first slot would otherwise offer it back as lost.
if [ "$EVENT" = SessionStart ] && [ -n "$SOCK" ] && [ -n "$SLOT" ]; then
  rm -f "${FLEET_DIR:?}/${SOCK:?}.${SLOT:?}.ended" "${FLEET_DIR:?}/${SOCK:?}.${SLOT:?}.asked" 2>/dev/null
  for _ef in "$FLEET_DIR"/*.ended; do
    [ -f "$_ef" ] || continue
    _el=""; IFS= read -r _el < "$_ef"
    case "$_el" in *"\"session_id\":\"$SESSION\""*) rm -f "${_ef:?}" 2>/dev/null ;; esac
  done
fi

# The pane as plain text with every DIM run removed — lib/undim.awk, shared with
# fleet-hibernate's draft check, which the same suggestion fooled. Resolved through the hook's
# symlinks once, and EXPORTED, because the deferred wake and the queue drainer run this in a
# detached `bash -c` that has no BASH_SOURCE of ours to resolve from. A runtime staged
# without the file falls back to the plain capture: the old reading, never a blinder one.
_cf_src="${BASH_SOURCE[0]}"
while [ -L "$_cf_src" ]; do
  _cf_t="$(readlink "$_cf_src")"
  case "$_cf_t" in /*) _cf_src="$_cf_t" ;; *) _cf_src="$(dirname "$_cf_src")/$_cf_t" ;; esac
done
# Absolute, once, here: the detached watcher is handed this path and runs it later from "/"
# (every detached process leaves the worker's cwd), where a path relative to the hook's own
# cwd names nothing and its DONE would be lost without a word.
case "$_cf_src" in /*) ;; *) _cf_src="$PWD/$_cf_src" ;; esac
CF_UNDIM="$(cd "$(dirname "$_cf_src")" 2>/dev/null && pwd)/../lib/undim.awk"; export CF_UNDIM
_cf_lib="$(cd "$(dirname "$_cf_src")/../lib" 2>/dev/null && pwd)"
_cf_bin="$(cd "$(dirname "$_cf_src")/../bin" 2>/dev/null && pwd)"

# A CONVERSATION THAT CHANGED ITS ID IN PLACE TAKES ITS SLOT'S RESUME TARGET WITH IT. Copied under
# a new id inside its process, it left <sock>.<slot>.last (written above, at the old id's
# SessionEnd) naming the conversation it had just left, and a crash resumed that one. When .last
# names another conversation than the one this event is from, fleet-hibernate --resolve is asked,
# which reads the process's own note and moves it. This event's word alone is not enough. Asked as
# a prompt goes in, so a crash in the copy's first turn is covered, and at the Stop, when a
# conversation that had no transcript yet has one. In the background, and nothing is started for a
# slot whose .last is right, which is every slot but one that has just changed.
case "$EVENT" in UserPromptSubmit|Stop)
  if [ -n "$SOCK" ] && [ -n "$SLOT" ] && [ -z "${CLAUDE_FLEET_EVENT_AGENT:-}" ] && [ -f "$FLEET_DIR/$SOCK.$SLOT.last" ]; then
    IFS= read -r _lt < "$FLEET_DIR/$SOCK.$SLOT.last"
    # Another agent's is the conversation a switch comes back to, and is not this one's to move.
    case "$_lt" in *'"agent":"claude"'*) ;; *'"agent":'*) _lt="\"$SESSION\"" ;; esac
    case "$_lt" in *"\"$SESSION\""*) ;; *)
      ( cd / 2>/dev/null
        CLAUDE_FLEET_DIR="$FLEET_DIR" nohup "$_cf_bin/fleet-hibernate" --resolve "$SOCK" "$SLOT" </dev/null >/dev/null 2>&1 & ) ;;
    esac
  fi ;;
esac

# The memory's event for this one (see _know): after the record, so it names the branch and
# the status the record does. A Notification is news only when it is a need-you.
case "$EVENT" in
  SessionStart|UserPromptSubmit|Stop|StopFailure|Notification)
    [ "$EVENT" = Notification ] && [ "$status" != need-you ] || \
      _know "$EVENT" "sock=$SOCK" "slot=$SLOT" "branch=$branch" "status=$status" "turn=$TURN" ;;
esac
# The lead's briefing (see _know_briefing): after the record, since an error there would leave
# the session with no status. Exactly these three: `clear` is a person asking for an empty context.
if [ "$EVENT" = SessionStart ] && _know_brief_on && _is_lead; then
  _brief_src="$(printf '%s' "$input" | jq -r '.source // ""' 2>/dev/null)"
  case "$_brief_src" in startup|resume|compact) _know_briefing "$_brief_src" ;; esac
fi
# _pane_text, _input_state and _input_empty: is a session's composer EMPTY, so a wake cannot be
# pasted on top of somebody's half-written words. They live in lib/input-state.sh, with the
# measurements behind every line of them, because bin/fleet-relay-answer asks the same question
# for the relay of an answer (from here, and from fleet-serve for an answer that came back from
# the paired machine), and two readings of the box would disagree on exactly the pane that
# matters. A runtime staged without the file reads every box as "none": never paste, which is
# the direction this guard is allowed to fail in.
if [ -r "${_cf_lib:-}/input-state.sh" ]; then
  . "$_cf_lib/input-state.sh"
else
  _pane_text() { :; }
  _input_state() { return 2; }
  _input_empty() { return 1; }
fi

# ── A WAKE IS SENT, CHECKED, AND ONLY THEN COUNTED ────────────────────────────
# Every wake below used to be `fleet-send … >/dev/null 2>&1` with its exit status thrown
# away, and most wrote the debounce stamp BEFORE sending. So a delivery that failed was
# recorded as a wake that happened: the stamp swallowed the next one, nothing retried, and
# nothing was filed. Measured on one lead: three wakes logged in <sock>.sent within an hour
# of each other, none of them in its transcript, an empty handoff spool, and an eight-hour
# gap until a person typed into it. Every earlier wake that night had landed at its logged
# second; the lead had compacted while idle in between.
#   So every wake goes through here: send, and stamp only on a zero exit. A failure is
# RETRIED, by paste (CLAUDE_FLEET_MOD_DELIVER=off), because the failure that went unseen
# lives on the mod's path — a refused receipt, or a claim that never became a turn — and a
# second hand-over to the same mod would most likely fail the same way. The retries are
# spread across the quiet window (_notify_quiet, 600s by default): 60s, then 180s more, so a
# lead mid-reload or mid-compaction has time to come back, and the last attempt still lands
# before the next gathered batch could fire. A retry never pastes over typing: with text in
# the box it is skipped, and says so. A wake of the same kind that landed meanwhile settles
# this one too: the rows it announces are the same inbox.
#   And when every attempt failed, it is SAID, in the two places a person is told: a `failed`
# row in the inbox the target reads (beside the rows it never announced), and a line in
# <sock>.<kind>.undelivered, whose growth fleet-serve turns into a buzz on the phone.
# CLAUDE_FLEET_SEND_REPORT is deliberately not set on the attempts: fleet-send files with it
# from one of its failure paths only, and once per attempt, so a wake retried three times
# would read as three failures while an exit 1 from any other path stayed silent.
_wake() {                             # $1=fleet dir $2=socket $3=kind $4=target $5=message
  local dir sock kind to msg now_flag gaps g n rc out why t0 last inbox line who
  dir="$1"; sock="$2"; kind="$3"; to="$4"; msg="$5"
  now_flag=""; case "$kind" in needyou|*.needyou) now_flag=--now ;; esac
  gaps="${CLAUDE_FLEET_WAKE_RETRY:-60 180}"
  n=0; why=""; t0="$(date +%s)"
  for g in 0 $gaps; do
    case "$g" in ''|*[!0-9]*) continue ;; esac
    n=$(( n + 1 ))
    if [ "$n" -gt 1 ]; then
      sleep "$g"
      tmux -L "$sock" has-session -t "$to" 2>/dev/null \
        || { _dbg "wake $sock/$to ($kind): target gone after $(( n - 1 )) failed attempt(s): $why"; return 1; }
      last="$(cat "$dir/$sock.$kind.stamp" 2>/dev/null)"; case "$last" in ''|*[!0-9]*) last=0 ;; esac
      [ "$last" -gt "$t0" ] && { _dbg "wake $sock/$to ($kind): another wake landed meanwhile; not retried"; return 0; }
      if ! _input_empty "$sock" "$to"; then
        why="the retry found text in the input box (or no box) and did not paste over it"
        continue
      fi
      out="$(CLAUDE_FLEET_DIR="$dir" CLAUDE_FLEET_MOD_DELIVER=off fleet-send --nudge $now_flag -s "$sock" "$to" "$msg" 2>&1)"; rc=$?
    else
      out="$(CLAUDE_FLEET_DIR="$dir" fleet-send --nudge $now_flag -s "$sock" "$to" "$msg" 2>&1)"; rc=$?
    fi
    # An unconfirmed paste exits 0 too, and may be sitting unsent in the box: not a wake.
    case "$out" in *"could not confirm submit"*) [ "$rc" = 0 ] && rc=5 ;; esac
    if [ "$rc" = 0 ]; then
      date +%s > "$dir/$sock.$kind.stamp" 2>/dev/null
      [ "$n" -gt 1 ] && _dbg "wake $sock/$to ($kind) delivered on attempt $n"
      case "$out" in *"queued #"*|*"already queued"*) _wake_follow "$dir" "$sock" "$kind" "$to" "$msg"; return $? ;; esac
      # THE LEAD HAS IT: said per worker and per ask, for fleet-serve (WHO WAS TOLD, below). Read
      # off the message that landed, one line per worker, because a deferred wake carries several.
      # Only while that need-you is still pending: a wake that lands after the dialog was answered
      # must not speak for the same command asked again later.
      case "$kind" in needyou|*.needyou)
        while IFS= read -r line; do
          case "$line" in "[fleet] "*" NEEDS YOU: "*) ;; *) continue ;; esac
          who="${line#"[fleet] "}"; who="${who%%" NEEDS YOU: "*}"; line="${line#*" NEEDS YOU: "}"
          case "$who" in ''|*[!A-Za-z0-9._~-]*) continue ;; esac
          [ -f "$dir/$sock.$who.needyou" ] || continue
          printf 'landed\037%s\n' "${line%" — fleet-answer $who, or tell the owner"*}" > "$dir/$sock.$who.needyou.wake" 2>/dev/null
        done <<< "$msg" ;;
      esac
      return 0
    fi
    why="$(printf '%s\n' "$out" | tr '\t\r' '  ' | sed '/^ *$/d' | tail -n 1 | cut -c1-200)"
    [ -n "$why" ] || why="fleet-send exited $rc and said nothing"
    _dbg "wake $sock/$to ($kind) attempt $n failed (exit $rc): $why"
  done
  _wake_failed "$dir" "$sock" "$kind" "$to" "not delivered after $n attempts" "$why"
}
_wake_failed() {                      # $1=dir $2=socket $3=kind $4=target $5=what happened $6=why
  local inbox
  case "$4" in master) inbox="$1/$2.inbox" ;; *) inbox="$1/$2.$4.inbox" ;; esac
  printf '%s\t%s\t%s\t%s\n' "$(date +%s)" "$4" failed \
    "wake $5, so the rows above are unannounced: $6" >> "$inbox" 2>/dev/null
  printf '%s wake %s: %s\n' "$(date +%Y-%m-%dT%H:%M:%S)" "$5" "$6" >> "$1/$2.$3.undelivered" 2>/dev/null
  return 1
}
# A QUEUED WAKE IS NOT A DELIVERED ONE. A session that reads as mid-turn gets the wake put
# in its queue, and only its Stop drains that queue. A compaction is a stretch of "working"
# that ends with NO Stop. Reproduced in a scratch fleet: a wake sent during a `/compact` was
# queued, the compaction finished, and the session sat idle with the wake still in its
# queue until the next send happened to drain it. A fleet that has gone quiet sends
# nothing else, so "until the next send" can be hours. So a queued wake is followed: on
# the same gaps as the retries, it is looked for in the queue, and while it is still there
# the head is drained here, as the Stop would have done (never over text in the box,
# unless the mod takes it). A wake still queued behind a turn that is really running is
# left to that turn's Stop. One that is still queued at an idle session is said, like any
# other wake that did not land.
_wake_follow() {                      # $1=dir $2=socket $3=kind $4=target $5=message
  local dir sock kind to msg q b64 g drc mt
  dir="$1"; sock="$2"; kind="$3"; to="$4"; msg="$5"
  q="$dir/$sock.$to.queue"; b64="$(printf '%s' "$msg" | base64 | tr -d '\n')"; drc=0
  mt="$(dirname "$(command -v fleet-send 2>/dev/null || echo .)")/../lib/mod-target.mjs"
  for g in ${CLAUDE_FLEET_WAKE_RETRY:-60 180}; do
    case "$g" in ''|*[!0-9]*) continue ;; esac
    sleep "$g"
    grep -qF -- "$b64" <<< "$(cat "$q" 2>/dev/null)" || return 0
    tmux -L "$sock" has-session -t "$to" 2>/dev/null || return 1
    if ! _input_empty "$sock" "$to"; then
      [ -f "$mt" ] && node "$mt" "$dir" "$sock" "$to" >/dev/null 2>&1 || { drc=4; continue; }
    fi
    CLAUDE_FLEET_DIR="$dir" fleet-send -s "$sock" --dequeue "$to" >/dev/null 2>&1; drc=$?
  done
  grep -qF -- "$b64" <<< "$(cat "$q" 2>/dev/null)" || return 0
  [ "$drc" = 3 ] && { _dbg "wake $sock/$to ($kind): still queued behind a running turn; its Stop drains it"; return 0; }
  _wake_failed "$dir" "$sock" "$kind" "$to" "queued and never drained" \
    "the session is not mid-turn, and its queue still holds the wake (fleet-send --dequeue exited $drc)"
}
# The hook-time wakes run detached: a failed one is retried for minutes, and the hook must
# return at once. nohup, like every other sleeper here, so a pane closing does not take it.
_wake_bg() {                          # same arguments as _wake
  export -f _wake _wake_failed _wake_follow _dbg _pane_text _input_state _input_empty
  # From "/", in its own subshell: a detached process inherits the cwd of the session that
  # fired the hook, so a sleeper left running there keeps that worker's worktree occupied and
  # fleet-stop --reclaim refuses to remove it until the sleeper exits. Nothing it runs reads $PWD.
  ( cd / 2>/dev/null; FLEET_DIR="${FLEET_DIR:-}" nohup bash -c '_wake "$@"' _ "$@" >/dev/null 2>&1 & )
}

# A SKIPPED WAKE MUST NOT VANISH.
#
# The skip used to leave nothing behind, on the reasoning that "the next event re-checks
# right away instead of waiting out the cooldown". That only holds if another event comes.
# When the LAST worker to finish is the one that gets skipped, nothing re-checks — ever.
# The master sits idle with a DONE in its inbox and no reason to look, which is
# indistinguishable from no worker having finished: no error, no row, nothing to grep.
#
# So a skip arms a detached re-check instead. Delayed, never dropped.
#
# ONE PER FLEET, and that is not a shortcut: a single wake covers every row in the inbox,
# which is the same reason the debounce below coalesces a burst of finishes into one
# nudge. Five workers finishing while a human types must not queue five pastes for the
# moment the box clears. The lock holds the re-check's pid, so a dead one never blocks a
# live event from arming a fresh one.
#
# It re-enters the SAME debounce-and-stamp path rather than sending directly, so a
# re-check that wakes up after a fresh event already nudged simply exits — the stamp it
# reads is the other path's.
#
# HELD, NOT EXPIRED. This used to give up after ten minutes, write a marker and an inbox
# row, and exit — and the person was never told: one fleet's master expired 14 wakes that
# way in 13 days, while a stray character sat in its input box the whole time. The rows those
# wakes were for stayed unannounced for as long as the character did. So the retry now goes
# on past the timeout, at a slower pace, for as long as the target session exists, and the
# timeout is the moment the hold becomes VISIBLE rather than the moment it is abandoned:
#   - the marker and the inbox row are still written once, at the timeout (fleet-serve buzzes
#     the phone off the marker growing, and fleet-inbox shows the row beside what it held);
#   - <sock>.<kind>.blocked is rewritten on every poll after it — when the hold began, why
#     (1 = text in the box, 2 = no box on screen), and the target — which the lead's band
#     (mods/ghostfleet) and the phone's queue (fleet-serve /api/waiting) read. It is a
#     HEARTBEAT, not a flag: a reader treats one older than a few polls as gone, because a
#     sleeper killed with -9 runs no trap and would otherwise leave a hold up for ever.
# NEVER CLEARED, NEVER SUBMITTED. What is in the box may be the person's half-typed message,
# and Ctrl-U or Enter would destroy or send it. The fleet waits; the person decides.
#   A LATER WAKE OF THE SAME KIND REPLACES THE WORDS of one already held (<kind>.msg), so the
# wake that finally lands names the latest batch rather than the first; a need-you appends
# instead, as before.
#   IT TAKES A DIRECTORY, A KIND AND A MESSAGE, so the same machinery wakes Jarvis: another
# profile's fleet is another directory, and Jarvis's stamp must not be the master nudge's —
# either would swallow the other's wake. Called with the socket alone it is what it always
# was: this fleet's dir, the notify stamp, the worker nudge — whose words live HERE, inside
# the function, so it still works when lifted out and run on its own (the suite does).
#   A NEED-YOU KIND (`needyou`, `<lead>.needyou`) differs in three ways, all for the same
# reason — each one names a worker and what it wants, so it is not interchangeable with the
# next the way "a worker finished" is. A second need-you while one is armed is ADDED to it
# (<kind>.more) rather than dropped by the single-flight lock; no stamp swallows it, since
# the stamp another need-you wrote was about somebody else; and it goes --now, folded into
# a running turn instead of queued behind it (see _needyou_nudge).
_defer_nudge() {                      # $1=socket [$2=fleet dir $3=kind $4=message $5=target]
  # declared separately, not `local a=$1 b=…$a…`: bash expands every assignment word in a
  # single `local` before binding any of them, so the second would read an unset $sock and
  # abort the hook under `set -u`
  local sock dir kind msg lock p to
  sock="$1"; dir="${2:-$FLEET_DIR}"; kind="${3:-notify}"; msg="${4:-[fleet] A worker finished or needs you — run fleet-inbox to see what changed, then continue (dispatch the next step, merge, or unblock). Automated nudge; no need to reply to it.}"; to="${5:-master}"
  lock="$dir/$sock.$kind.retry"
  p="$(cat "$lock" 2>/dev/null)"
  case "$p" in ''|*[!0-9]*) ;; *) if kill -0 "$p" 2>/dev/null; then
    case "$kind" in
      needyou|*.needyou) printf '%s\n' "$msg" >> "$dir/$sock.$kind.more" 2>/dev/null ;;
      *) printf '%s\n' "$msg" > "$dir/$sock.$kind.msg" 2>/dev/null ;;
    esac
    return 0
  fi ;; esac
  export -f _pane_text _input_state _input_empty _wake _wake_failed _wake_follow _dbg
  rm -f "$dir/$sock.$kind.msg" 2>/dev/null
  ( cd / 2>/dev/null; FLEET_DIR="$dir" nohup bash -c '
    sock="$1"; lock="$2"; every="${3:-20}"; tries="${4:-30}"; kind="${5:-notify}"; msg="$6"; to="${7:-master}"; slow="${8:-30}"
    case "$slow" in ""|*[!0-9]*) slow=30 ;; esac
    echo $$ > "$lock" 2>/dev/null
    blocked="$FLEET_DIR/$sock.$kind.blocked"
    trap "rm -f \"$lock\" \"$blocked\"" EXIT
    i=0; since="$(date +%s)"
    while :; do
      if [ "$i" -lt "$tries" ]; then sleep "$every"; else sleep "$slow"; fi
      i=$((i + 1))
      if ! tmux -L "$sock" has-session -t "$to" 2>/dev/null; then
        # past the timeout, a target that is gone has nobody left to tell
        [ "$i" -gt "$tries" ] && exit 0
        continue
      fi
      stamp="$FLEET_DIR/$sock.$kind.stamp"
      last="$(cat "$stamp" 2>/dev/null || echo 0)"
      case "$last" in ""|*[!0-9]*) last=0 ;; esac
      case "$kind" in jarvis) win="${CLAUDE_FLEET_JARVIS_DEBOUNCE:-30}" ;; *) win="${CLAUDE_FLEET_NOTIFY_DEBOUNCE:-30}" ;; esac
      case "$win" in ""|*[!0-9]*) win=30 ;; esac
      now="$(date +%s)"
      ny=0; case "$kind" in needyou|*.needyou) ny=1 ;; esac
      # a fresh event already woke it: nothing left to deliver
      [ "$ny" = 1 ] || [ "$last" -le "$since" ] || [ "$(( now - last ))" -ge "$win" ] || exit 0
      _input_state "$sock" "$to"; why=$?
      if [ "$why" = 0 ]; then
        more="$FLEET_DIR/$sock.$kind.more"
        if [ "$ny" = 1 ] && [ -s "$more" ]; then
          nl="$(printf "\nx")"; msg="$msg${nl%x}$(cat "$more")"; rm -f "$more"
        fi
        newer="$FLEET_DIR/$sock.$kind.msg"
        if [ "$ny" = 0 ] && [ -s "$newer" ]; then msg="$(cat "$newer")"; rm -f "$newer"; fi
        # _wake sends into FLEET_DIR, which is where fleet-send QUEUES a prompt for a busy
        # target: the dir its own Stop drains. It stamps on success, retries a failure and
        # files it (see _wake). (No apostrophes in here: this whole body is one
        # single-quoted argument.)
        _wake "$FLEET_DIR" "$sock" "$kind" "$to" "$msg"
        exit 0
      fi
      case "$why" in 1) said="the input box of $to has unsent text" ;; *) said="$to shows no input box (a dialog, or a scrolled-back pane)" ;; esac
      if [ "$i" = "$tries" ]; then
        printf "%s deferred wake held after %ss: %s\n" \
          "$(date +%Y-%m-%dT%H:%M:%S)" "$(( every * tries ))" "$said" \
          >> "$FLEET_DIR/$sock.$kind.undelivered" 2>/dev/null
        # ...AND A ROW IN THE INBOX THE WAKE WAS FOR. The marker alone was a trace nobody
        # reads: a worker sat on a permission prompt behind four such expiries before anyone
        # looked. The row lands beside the worker rows it failed to announce, so the next
        # fleet-inbox (and every reader of the inbox) shows the gap; fleet-serve watches the
        # marker above and buzzes the phone. The inbox is the one the TARGET reads: a sub-lead
        # reads <sock>.<lead>.inbox, and master and Jarvis read the fleet inbox.
        case "$to" in master) inbox="$FLEET_DIR/$sock.inbox" ;; *) inbox="$FLEET_DIR/$sock.$to.inbox" ;; esac
        printf "%s\t%s\t%s\t%s\n" "$(date +%s)" "$to" undelivered \
          "wake held after $(( every * tries ))s: $said, so the rows above are unannounced. It goes as soon as the box is empty; the fleet never clears or sends what is typed there" \
          >> "$inbox" 2>/dev/null
      fi
      [ "$i" -ge "$tries" ] && printf "%s\037%s\037%s\n" "$since" "$why" "$to" > "$blocked" 2>/dev/null
    done
  ' _ "$sock" "$lock" "${CLAUDE_FLEET_NOTIFY_RETRY_EVERY:-20}" \
       "${CLAUDE_FLEET_NOTIFY_RETRY_TRIES:-30}" "$kind" "$msg" "$to" "${CLAUDE_FLEET_NOTIFY_BLOCKED_EVERY:-30}" >/dev/null 2>&1 & )
}

# ── A WORKER'S DONE WAITS FOR A QUIET WINDOW, THEN WAKES THE LEAD ONCE ─────────
# Measured on one busy fleet's master over 13 days: 64% of its turns (1,878) were started by
# the "a worker finished" nudge, each one re-reading a context of ~500k tokens — 15% of the
# whole fleet's spend — and 57% of those turns only looked (fleet-inbox, fleet-read,
# fleet-list) and ended without acting. The nudges came a median 2.7 minutes apart, 726 of
# them within two minutes of the one before, so the 30-second debounce above coalesced
# almost nothing: it is a burst filter, and finishes do not arrive in bursts. They arrive in
# a steady drip, and every drop was a full-price turn.
#   So a DONE no longer wakes anybody. It is GATHERED (<sock>.<kind>.gather: when, who, and
# the inbox line it was filed at), and ONE sleeper per wake target waits for a QUIET WINDOW
# — no new DONE for $(_notify_quiet) seconds, 600 by default — then wakes the lead once for
# everything gathered, naming the workers. The window trails, so a lead is not woken in the
# middle of a run of finishes; and it is CAPPED (3× the window from the first DONE
# gathered), because a fleet that finishes every 2.7 minutes would otherwise never fall
# quiet and its lead would never be told at all — the silence this fleet keeps relearning
# is the worst failure, and a slower wake is the price, not a missing one.
#   RE-CHECKED AT FIRE TIME (_done_news), because ten minutes is long enough for a DONE to
# stop being news: a background task's completion woke the worker, or the lead already
# gave it its next prompt. A worker whose record says busy again is dropped — it will DONE
# again, and that DONE is gathered on its own — and so is a DONE row the lead has already
# read with fleet-inbox. If nothing is left, nobody is woken: a turn to read "nothing new"
# is the cost this whole path exists to cut.
#   ONLY A DONE WAITS. A need-you (_needyou_nudge), an ask relayed back to its asker, a held
# wake's inbox row and a failed delivery each name something the lead must act on, and go
# exactly as they did. A need-you that wakes the lead mid-window also lets it read the
# gathered DONEs in the same look, and the re-check then drops them as read.
#   PER FLEET: <sock>.notify-quiet holds the window in seconds (live, no restart), then
# CLAUDE_FLEET_NOTIFY_QUIET, then 600. 0 is the old behaviour: wake at once, debounced.
_notify_quiet() {                     # $1=socket $2=fleet dir -> the quiet window, in seconds
  local q=""
  [ -f "$2/$1.notify-quiet" ] && q="$(head -1 "$2/$1.notify-quiet" 2>/dev/null | tr -d '[:space:]')"
  case "$q" in ''|*[!0-9]*) q="${CLAUDE_FLEET_NOTIFY_QUIET:-600}" ;; esac
  case "$q" in ''|*[!0-9]*) q=600 ;; esac
  printf '%s\n' "$q"
}
# ── WHILE THE OWNER IS AWAY, master's DONE wakes are folded (lib/since-you-left.mjs) ─────────
# Every worker's DONE wakes master after the quiet window above, so a long absence is a column of
# "[fleet] 1 worker finished" lines that each start a turn the owner reads none of: the card they
# get on return (the same module) is what they read. So while nobody has typed on either surface
# for the away threshold, the gathered DONEs for MASTER wait until an hour after the first of them
# and go as one line. Not nothing until the owner returns: an overnight pipeline whose next step is
# master's would stall for the whole night. Not for a sub-lead either: its children's DONEs are
# its own pipeline, which no human reads. A NEED-YOU is not gathered and is untouched by any of it.
#   The owner coming back undoes it at the next tick: the batch is then past its ordinary window
# and goes at once. An owner who has never been seen (no presence file, no tmux client ever) is
# not away: the old behaviour, which is what a fleet with no reading had before this existed.
#   CLAUDE_FLEET_OWNER_IDLE stands in for the reading, as the suite needs; 0 in <sock>.notify-away
# or CLAUDE_FLEET_NOTIFY_AWAY turns the fold off.
CF_SYL="${_cf_lib:-}/since-you-left.mjs"; export CF_SYL
_notify_away() {                      # $1=socket $2=fleet dir -> the away fold, in seconds (0 = off)
  local q=""
  [ -f "$2/$1.notify-away" ] && q="$(head -1 "$2/$1.notify-away" 2>/dev/null | tr -d '[:space:]')"
  case "$q" in ''|*[!0-9]*) q="${CLAUDE_FLEET_NOTIFY_AWAY:-3600}" ;; esac
  case "$q" in ''|*[!0-9]*) q=3600 ;; esac
  printf '%s\n' "$q"
}
_owner_away() {                       # 0 when nobody has typed on any surface for the away threshold
  local idle away
  idle="${CLAUDE_FLEET_OWNER_IDLE:-}"
  if [ -z "$idle" ]; then
    [ -f "${CF_SYL:-}" ] || return 1
    idle="$(node "$CF_SYL" idle 2>/dev/null | tr -d '[:space:]')"
  fi
  away="${CLAUDE_FLEET_AWAY:-1800}"; case "$away" in ''|*[!0-9]*) away=1800 ;; esac
  case "$idle" in ''|*[!0-9]*) return 1 ;; esac     # -1 is "never seen": not away
  [ "$idle" -ge "$away" ]
}
# 0 when a gathered DONE is still worth a wake. Fails toward news: a record that cannot be
# read, or an inbox line that no longer holds this row (rotated), counts as unread and idle.
_done_news() {                        # $1=socket $2=fleet dir $3=worker $4=done ts $5=inbox $6=its line
  local sock dir slot at inbox line seen row st
  sock="$1"; dir="$2"; slot="$3"; at="$4"; inbox="$5"; line="$6"
  case "$line" in ''|*[!0-9]*) ;; *)
    seen="$(cat "$inbox.seen" 2>/dev/null)"; case "$seen" in ''|*[!0-9]*) seen=0 ;; esac
    if [ "$seen" -ge "$line" ]; then
      row="$(sed -n "${line}p" "$inbox" 2>/dev/null)"
      case "$row" in "$at"$'\t'"$slot"$'\t'done*) return 1 ;; esac
    fi ;; esac
  # The newest record under this name, read as the band reads one (band-shape.js
  # recordState): the mod's live state while its heartbeat is fresh, else the hook's status.
  st="$(jq -r --arg s "$sock" --arg n "$slot" '
      select(type == "object" and .sock == $s and .slot == $n)
      | [(.ts // 0), (if .source == "mod" and (.state // "") != "" and (now * 1000 - ((.mod.hb // 0) | tonumber? // 0)) <= 150000
                      then .state else (.status // "") end)] | map(tostring) | join("\u001f")' \
      "$dir"/*.json 2>/dev/null | sort -t $'\x1f' -k1,1n | tail -1)"
  case "${st#*$'\x1f'}" in working|need-you) return 1 ;; esac
  return 0
}
_gather_done() {                      # $1=socket $2=fleet dir $3=kind $4=target $5=worker $6=inbox
  local sock dir kind to slot inbox g p line
  sock="$1"; dir="$2"; kind="$3"; to="$4"; slot="$5"; inbox="$6"
  g="$dir/$sock.$kind.gather"
  line="$(wc -l < "$inbox" 2>/dev/null | tr -d '[:space:]')"
  printf '%s\x1f%s\x1f%s\n' "${now:-$(date +%s)}" "$slot" "$line" >> "$g" 2>/dev/null || return 0
  p="$(cat "$g.pid" 2>/dev/null)"
  case "$p" in ''|*[!0-9]*) ;; *) kill -0 "$p" 2>/dev/null && return 0 ;; esac
  export -f _pane_text _input_state _input_empty _defer_nudge _notify_quiet _notify_away _owner_away _done_news _dbg _wake _wake_failed _wake_follow
  ( cd / 2>/dev/null; FLEET_DIR="$dir" nohup bash -c '
    sock="$1"; kind="$2"; to="$3"; inbox="$4"; tick="${5:-15}"
    case "$tick" in ""|*[!0-9]*|0) tick=15 ;; esac
    g="$FLEET_DIR/$sock.$kind.gather"; lock="$g.pid"; sep="$(printf "\037")"
    echo $$ > "$lock" 2>/dev/null
    # only its own lock: a sleeper armed in the gap below must keep the one it wrote
    trap "[ \"\$(cat \"$lock\" 2>/dev/null)\" = $$ ] && rm -f \"$lock\"" EXIT
    while :; do
    while [ -s "$g" ]; do
      # a lead that is gone has nobody to wake; its rows are in the inbox for whoever comes
      tmux -L "$sock" has-session -t "$to" 2>/dev/null || { rm -f "$g"; exit 0; }
      q="$(_notify_quiet "$sock" "$FLEET_DIR")"
      cap="${CLAUDE_FLEET_NOTIFY_QUIET_MAX:-$(( q * 3 ))}"; case "$cap" in ""|*[!0-9]*) cap=$(( q * 3 )) ;; esac
      first="$(head -1 "$g" | cut -d "$sep" -f1)"; last="$(tail -1 "$g" | cut -d "$sep" -f1)"
      case "$first" in ""|*[!0-9]*) first=0 ;; esac; case "$last" in ""|*[!0-9]*) last=0 ;; esac
      now="$(date +%s)"; due=$(( last + q )); [ $(( first + cap )) -lt "$due" ] && due=$(( first + cap ))
      if [ "$now" -lt "$due" ]; then
        s=$(( due - now )); [ "$s" -gt "$tick" ] && s="$tick"; sleep "$s"; continue
      fi
      # the owner away: one line an hour from the first, asked only once the window is past
      if [ "$to" = master ]; then
        fold="$(_notify_away "$sock" "$FLEET_DIR")"
        if [ "$fold" -gt 0 ] && [ "$now" -lt $(( first + fold )) ] && _owner_away; then
          s=$(( first + fold - now )); [ "$s" -gt "$tick" ] && s="$tick"; sleep "$s"; continue
        fi
      fi
      f="$g.firing.$$"; mv -f "$g" "$f" 2>/dev/null || exit 0
      # newest row per worker: read backwards, keep the first sight of each name
      n=0; names=""; dropped=""; met=" "
      while IFS="$sep" read -r at who line; do
        [ -n "$who" ] || continue
        case "$met" in *" $who "*) continue ;; esac
        met="$met$who "
        if _done_news "$sock" "$FLEET_DIR" "$who" "$at" "$inbox" "$line"; then
          n=$(( n + 1 )); names="$who${names:+, $names}"
        else dropped="$dropped $who"
        fi
      done < <(awk "{ l[NR] = \$0 } END { for (i = NR; i > 0; i--) print l[i] }" "$f")
      rm -f "$f"
      [ -n "$dropped" ] && _dbg "gathered done for $sock/$to: dropped$dropped (busy again, or already read)"
      [ "$n" -gt 0 ] || continue
      if [ "$n" -gt 6 ]; then names="$(printf "%s" "$names" | cut -d, -f1-6), +$(( n - 6 )) more"; fi
      if [ "$to" = master ]; then
        w="workers"; [ "$n" = 1 ] && w="worker"
        msg="[fleet] $n $w finished ($names) — run fleet-inbox to see what changed, then continue (dispatch the next step, merge, or unblock). Automated nudge; no need to reply to it."
      else
        msg="[fleet] $n of YOUR workers finished ($names) — run fleet-inbox to see what changed, then continue (merge its PR into your branch, dispatch the next step, or unblock). Automated nudge; no need to reply to it."
      fi
      # THE REVIEW GATE, in the wake itself: "finished" reads as "merge it", and under the
      # gate that is true only of the rows the Stop hook marked READY. Read from the rows
      # (the newest DONE of each name), so with the gate off no row carries a mark and the
      # message is the one above, byte for byte.
      rdy=""; unr=""; stk=""; uns=""
      for who in $(printf "%s" "$names" | tr -d ","); do
        d="$(awk -F "\t" -v s="$who" "\$2 == s && \$3 == \"done\" { d = \$4 } END { print d }" "$inbox" 2>/dev/null)"
        # Asked only with words to look for: an empty pattern is in every row, and would call each
        # finish an unknown one.
        [ -z "${CF_UNSURE:-}" ] || case "$d" in *"$CF_UNSURE"*) uns="$uns${uns:+, }$who" ;; esac
        case "$d" in "READY to merge"*) rdy="$rdy${rdy:+, }$who" ;; unreviewed*) unr="$unr${unr:+, }$who" ;; "review STUCK"*) stk="$stk${stk:+, }$who" ;; esac
      done
      if [ -n "$rdy$unr$stk$uns" ]; then
        msg="${msg% Automated nudge; no need to reply to it.}"
        [ -n "$rdy" ] && msg="$msg READY to merge (review passed at the PR head): $rdy."
        [ -n "$unr" ] && msg="$msg NOT ready — unreviewed under the review gate: $unr."
        [ -n "$stk" ] && msg="$msg Review STUCK, needs you: $stk."
        [ -n "$uns" ] && msg="${msg/ finished (/ ended a turn (} NOT known to be finished, a background job may still be running: $uns."
        msg="$msg Automated nudge; no need to reply to it."
      fi
      if _input_empty "$sock" "$to"; then
        _wake "$FLEET_DIR" "$sock" "$kind" "$to" "$msg"
      else
        _defer_nudge "$sock" "$FLEET_DIR" "$kind" "$msg" "$to"
      fi
    done
    # A DONE filed while this sleeper was on its way out saw a live pid and armed nothing, so
    # one more look after letting go: a row left behind has no other event to come for it.
    rm -f "$lock"; [ -s "$g" ] || exit 0; echo $$ > "$lock" 2>/dev/null
    done
  ' _ "$sock" "$kind" "$to" "$inbox" "${CLAUDE_FLEET_NOTIFY_TICK:-15}" >/dev/null 2>&1 & )
}

# Did this turn already hand the answer to the asker DIRECTLY? fleet-send --reply-to now
# asks the target to call SendMessage (Claude Code's cross-session messaging), which lands
# in the asker's session even while it is mid-turn — the exact case where the relay below
# skips its wake and the row sits unread. Both paths are live at once, so a target that
# does as it is told would answer TWICE: once into the asker's session, and again as an
# inbox row plus a paste into the asker's input box, which can Stop a turn it never asked
# about.
#
# PROOF, NOT INTENTION. What counts is a SendMessage whose recipient is THIS asker and
# whose tool_result came back {"success":true} — the recipient's own confirmation that it
# was delivered. A tool call alone doesn't count: an unreachable name (a session started
# before it had a peer name, or renamed since) answers {"success":false}, and suppressing
# on that would recreate the silence this whole path exists to end.
#
# SCOPED TO THIS TURN, from the line the transcript had reached when the address was armed.
# The address survives across turns until it's answered, so an unscoped search would find
# the SendMessage that answered the PREVIOUS question to the same asker and swallow this
# one.
#
# Fails toward DELIVERING: no transcript, no offset, unparsable JSON, no jq — every one of
# them returns non-zero and the relay runs. A duplicate answer is annoying; a dropped one
# is the bug.
_peer_answered() {              # $1=transcript $2=line this turn starts at $3=asker peer name
  local tr="$1" from="$2" to="$3" n=""
  [ -n "$tr" ] && [ -f "$tr" ] && [ -n "$to" ] || return 1
  case "$from" in ''|*[!0-9]*) return 1 ;; esac
  # `.content` of a tool_result is an ARRAY of blocks, and `tostring` on it JSON-escapes
  # the payload's own quotes ("success" becomes \"success\") — which is exactly how the
  # first version of this matched nothing at all. Join the text blocks instead.
  n="$(_turn_lines "$from" "$tr" | jq -s --arg to "$to" '
        ([ .[] | select(.type=="assistant") | (.message.content // [])
           | if type=="array" then .[] else empty end
           | select(.type=="tool_use" and .name=="SendMessage" and ((.input.to // "") == $to))
           | .id ]) as $ids
        | [ .[] | select(.type=="user") | (.message.content // [])
            | if type=="array" then .[] else empty end
            | select(.type=="tool_result" and (.is_error != true))
            | .tool_use_id as $tid | select(($ids | index($tid)) != null)
            | (.content | if type=="array" then map(select(.type=="text") | .text) | join(" ")
                          else tostring end)
            | select(test("\"success\" *: *true")) ] | length' 2>/dev/null)"
  case "$n" in ''|*[!0-9]*) return 1 ;; esac
  [ "$n" -gt 0 ]
}

# --- WHAT A NEED-YOU IS ASKING, read off the worker's own pane -----------------
# The Notification's words are "Claude needs your permission" for a tool call AND for an
# AskUserQuestion picker (measured, 2.1.295), so a row carrying only them told the lead that
# something was wanted and never what. lib/permission-dialog.mjs is the one detector for
# what a pane is asking (fleet-answer and the phone use it), and it says so in one scrubbed
# line. The dialog is already drawn when this fires — measured identical at the hook's start
# and a second later — so the one retry is for a slower redraw, not the expected case. A
# limit is no dialog, so its line is looked for only when the Notification said "limit".
# No node, no detector, no pane: the Notification's words, as before.
NEED_ASK=""
if [ "$status" = need-you ] && [ -n "$SOCK" ]; then
  _det="$(cd "$(dirname "$_cf_src")" 2>/dev/null && pwd)/../lib/permission-dialog.mjs"
  _ntgt="${PANE%@*}"; [ -n "$_ntgt" ] || _ntgt="$SLOT"
  if [ -n "$_ntgt" ] && [ -f "$_det" ] && command -v node >/dev/null 2>&1; then
    _lim=""; case "$low" in *limit*) _lim=--limit ;; esac
    for _try in 1 2; do
      NEED_ASK="$(tmux -L "$SOCK" capture-pane -p -t "$_ntgt" 2>/dev/null \
        | node "$_det" --ask $_lim 2>/dev/null | head -1 | tr '\t\037' '  ')"
      [ -n "$NEED_ASK" ] || [ "$_try" = 2 ] && break
      sleep 0.3
    done
  fi
fi
NEED_DETAIL="${NEED_ASK:-${NOTE:0:120}}"

# A need-you NUDGE names the worker and the ask, and is nothing like a finish's. Its own
# paths, because the generic one was the failure: the same words as a DONE, the same
# debounce stamp (a burst of finishes swallowed it), and the same queue (a mid-turn lead got
# it only after its turn, and after every DONE nudge queued ahead of it). So:
#   - debounced per WORKER, and only against the SAME ask — a second worker, or the same
#     worker's next dialog, is news;
#   - sent --now, folded into a running turn, because a worker stopped on a dialog is the one
#     event that should interrupt; it still waits for an empty input box like every wake;
#   - deferred under a need-you kind of its own, so a done's armed retry does not hold it.
# It ends "no need to reply to it" on purpose: the mod's ledger (isNudge) and Jarvis's both
# drop a [fleet] message that says so, and a --now paste carries no nudge marker.
_needyou_nudge() {
  local sent last lask win kind msg
  sent="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.needyou.sent"
  last=""; lask=""
  [ -f "$sent" ] && IFS=$'\x1f' read -r last lask < "$sent"
  case "$last" in ''|*[!0-9]*) last=0 ;; esac
  win="${CLAUDE_FLEET_NOTIFY_DEBOUNCE:-30}"; case "$win" in ''|*[!0-9]*) win=30 ;; esac
  [ "$lask" = "$NEED_DETAIL" ] && [ "$(( now - last ))" -lt "$win" ] && return 0
  printf '%s\x1f%s\n' "$now" "$NEED_DETAIL" > "$sent" 2>/dev/null
  msg="[fleet] $SLOT NEEDS YOU: $NEED_DETAIL — fleet-answer $SLOT, or tell the owner (approving a tool call is theirs to do). fleet-inbox says whether it is still pending. Automated alert, not a new task; no need to reply to it."
  kind=needyou; [ -n "$_parent" ] && kind="$_parent.needyou"
  if _input_empty "$CLAUDE_FLEET_SOCK" "$_to"; then
    _wake_bg "$FLEET_DIR" "$CLAUDE_FLEET_SOCK" "$kind" "$_to" "$msg"
  else
    _defer_nudge "$CLAUDE_FLEET_SOCK" "$FLEET_DIR" "$kind" "$msg" "$_to"
  fi
}

# ── A WAIT THAT NOTHING ENDS STILL ENDS IN A DONE ─────────────────────────────
# A WAITING Stop holds the DONE back on the promise of a next turn: the job exits, Claude
# Code starts a turn with its <task-notification>, and that turn's Stop is the DONE. Two
# things break the promise, and each would be the worst failure here, a lead never told:
#   - the job never exits (a dev server, a watch left running) — no next turn, ever;
#   - the session dies with the job (a crash, a killed pane) — the job is gone, and so is
#     whoever would have been re-invoked.
# So a WAITING Stop arms one watcher per session. It polls the jobs' output files
# (_bg_alive) and stands down the moment a turn starts — every UserPromptSubmit, the
# notification's own included, removes <session>.wait, and so does a Stop with nothing
# running and the session's end. If the jobs are gone and no turn followed within
# CLAUDE_FLEET_WAIT_GRACE seconds (90), or they are still running after CLAUDE_FLEET_WAIT_MAX
# (1800), it files the DONE itself, by running this hook again with CLAUDE_FLEET_WAIT_FIRE
# set and the same payload: the same row, gate wording, coalescing and wake as a Stop's,
# with the reason in front of the detail. Not the hook's record: see _WFIRE.
#   A later WAITING Stop rewrites the file the live watcher reads, so the deadline is counted
# from the latest wait, not the first.
_wait_watch() {                       # $1=the jobs, as _bg_running printed them
  local f="$FLEET_DIR/$SESSION.wait" p
  { printf '%s\n' "$now"; printf '%s\n' "$1" | cut -d $'\x1f' -f1; } > "$f" 2>/dev/null || return 0
  p="$(cat "$f.pid" 2>/dev/null)"
  case "$p" in ''|*[!0-9]*) ;; *) kill -0 "$p" 2>/dev/null && return 0 ;; esac
  export -f _dbg _bg_writer _bg_alive
  ( cd / 2>/dev/null; FLEET_DIR="$FLEET_DIR" nohup bash -c '
    f="$1"; hook="$2"; payload="$3"; every="$4"; grace="$5"; max="$6"
    for v in "$every" "$grace" "$max"; do case "$v" in ""|*[!0-9]*) exit 0 ;; esac; done
    [ "$every" -gt 0 ] || every=15
    echo $$ > "$f.pid" 2>/dev/null
    trap "[ \"\$(cat \"$f.pid\" 2>/dev/null)\" = $$ ] && rm -f \"$f.pid\"" EXIT
    gone=0; why=""
    while :; do
      sleep "$every"
      [ -f "$f" ] || exit 0
      armed="$(head -1 "$f" 2>/dev/null)"; case "$armed" in ""|*[!0-9]*) exit 0 ;; esac
      now="$(date +%s)"
      if _bg_alive <<< "$(tail -n +2 "$f" 2>/dev/null)"; then gone=0
      elif [ "$gone" = 0 ]; then gone="$now"; fi
      if [ "$gone" != 0 ] && [ $(( now - gone )) -ge "$grace" ]; then why=gone; break; fi
      if [ $(( now - armed )) -ge "$max" ]; then why=timeout; break; fi
    done
    [ -f "$f" ] || exit 0
    rm -f "$f"
    _dbg "wait: $f — $why after $(( now - armed ))s; filing the DONE its Stop held back"
    printf "%s" "$payload" | CLAUDE_FLEET_WAIT_FIRE="$why:$(( now - armed ))" CLAUDE_FLEET_NOTIFIER=off \
      bash "$hook" >/dev/null 2>&1
  ' _ "$f" "$_cf_src" "$input" "${CLAUDE_FLEET_WAIT_EVERY:-15}" "${CLAUDE_FLEET_WAIT_GRACE:-90}" \
       "${CLAUDE_FLEET_WAIT_MAX:-1800}" >/dev/null 2>&1 & )
}

# ── A DONE THAT SAYS NOTHING NEW IS THE SAME DONE ─────────────────────────────
# The same worker can still Stop twice with nothing between: a job's notification turn that
# only reads the result and ends, or a turn that ends while its last job is exiting. Each
# was a row and a wake. So a DONE leaves a baseline (<session>.donemark: the resume turn's
# four facts, _resume_mark, plus the row's detail), and the next DONE is the SAME one, with
# no row and no wake, when all of these hold:
#   - nobody has sent the session a prompt since (any real prompt removes the baseline);
#   - its detail is identical, so a review-gate change (unreviewed -> READY) is always news;
#   - nothing was produced since: no commit, no moved pushed branch, no PR verb, no ledger
#     item closed (_resume_produced, the check a resume turn already uses);
#   - it falls inside the fleet's existing wake window: the quiet window (_notify_quiet),
#     or the debounce when that is 0 — the same window that already folds one worker's
#     DONEs into one wake. Past it, a DONE is a reminder worth its row.
# Any doubt is a new row: an unreadable baseline reads as "produced", as it does for a resume.
_done_again() {                       # $1=baseline file $2=this row's detail
  local at="" line="" head="" refs="" d="" win
  [ -f "$1" ] || return 1
  IFS=$'\x1f' read -r at line head refs d < "$1" 2>/dev/null || return 1
  case "$at" in ''|*[!0-9]*) return 1 ;; esac
  [ "$d" = "$(printf '%s' "$2" | tr '\037\n' '  ')" ] || return 1
  win="$(_notify_quiet "$CLAUDE_FLEET_SOCK" "$FLEET_DIR")"
  [ "$win" = 0 ] && win="${CLAUDE_FLEET_NOTIFY_DEBOUNCE:-30}"
  case "$win" in ''|*[!0-9]*) win=30 ;; esac
  [ $(( now - at )) -lt "$win" ] || return 1
  _resume_produced "$1" && return 1
  return 0
}

# --- push worker events into the lead's inbox (see fleet-inbox) ---------------
# Event-driven, zero polling: the lead can't be interrupted, so it drains this
# feed with `fleet-inbox` instead of polling every sibling. Emit the two events a
# lead acts on: a worker NEEDING a human (permission / limit / a real question),
# and a worker DONE (its turn ended → idle, the completion signal — a worker's
# autonomous turn Stops once when its whole tool-loop finishes). Workers only,
# never the lead's own turns; best-effort, never fail the hook.
# ── A SUB-WORKER REPORTS TO ITS SUB-LEAD, NOT TO MASTER ──────────────────────
# A child spawned by a sub-lead (bin/fleet-spawn) carries its parent's name in
# <sock>.<child>.parent. Its events go to THAT session's inbox, <sock>.<parent>.inbox, and
# wake THAT session: the sub-lead asked for this worker and is waiting on it, and the top
# master asked for the sub-lead, not for its team — it sees the rollup on the sub-lead's
# card. Same socket, same fleet dir; only the inbox and the wake target move.
#   A PARENT THAT IS GONE HANDS ITS CHILDREN BACK TO MASTER, rather than filing their
# events into an inbox nobody will ever drain. Silence is this fleet's worst symptom, and
# a tag pointing at a stopped session is exactly how it would arrive.
_parent=""; _to=master; _inbox="$FLEET_DIR/${CLAUDE_FLEET_SOCK:-}.inbox"
_submsg="[fleet] One of YOUR workers finished or needs you — run fleet-inbox to see what changed, then continue with your worker. Automated nudge; no need to reply to it."
if [ -n "$SLOT" ] && [ "$SLOT" != master ] && [ -n "${CLAUDE_FLEET_SOCK:-}" ] \
   && [ -f "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.parent" ]; then
  _parent="$(head -1 "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.parent" 2>/dev/null)"
  case "$_parent" in ''|master|*[!A-Za-z0-9._~-]*) _parent="" ;; esac
  if [ -n "$_parent" ] && tmux -L "$CLAUDE_FLEET_SOCK" has-session -t "$_parent" 2>/dev/null; then
    _to="$_parent"; _inbox="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${_parent}.inbox"
  else
    _parent=""
  fi
fi
if [ -n "$SLOT" ] && [ "$SLOT" != master ] && [ -n "${CLAUDE_FLEET_SOCK:-}" ]; then
  # WHEN A NEED-YOU CLEARED. fleet-inbox marks a need-you pending or cleared, and "cleared"
  # needs a time: the first event after it that is not itself a need-you (the approved tool
  # running, the next prompt, the Stop). The row's inbox is remembered in a marker so the
  # clear lands beside it — a sub-lead's child's in the sub-lead's inbox. A decline by Esc
  # fires no event at all, which is why fleet-inbox still asks the pane.
  _nym="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.needyou"
  if [ "$status" != need-you ] && [ -f "$_nym" ]; then
    _nyi="$(head -1 "$_nym" 2>/dev/null)"
    case "$_nyi" in /*.inbox) printf '%s\t%s\n' "$now" "$SLOT" >> "$_nyi.cleared" 2>/dev/null ;; esac
    rm -f "$_nym" 2>/dev/null
  fi
  [ "$status" != need-you ] && [ -f "$_nym.wake" ] && rm -f "$_nym.wake" 2>/dev/null
  ev=""; detail=""
  # The jobs a WAITING row waits on, or a DONE could not look at: "its background job (Run the
  # suite)", by the description its Bash call carried, when it carried one.
  _wj=""; _wa="$WAIT_JOBS$UNSURE_JOBS"
  if [ -n "$_wa" ]; then
    _wn="$(printf '%s\n' "$_wa" | grep -c .)"
    _wt="$(printf '%s\n' "$_wa" | head -1 | cut -d $'\x1f' -f2)"
    _wd=""
    case "$_wt" in ''|*[!A-Za-z0-9_-]*) ;; *)
      _wd="$(grep -F "\"id\":\"$_wt\"" "$TRANSCRIPT" 2>/dev/null | head -1 | jq -r --arg t "$_wt" \
        '.message.content[]? | select(.type == "tool_use" and .id == $t) | .input.description // empty' 2>/dev/null \
        | head -1 | tr '\t\037\r' '   ')" ;;
    esac
    if [ "$_wn" -gt 1 ]; then _wj="$_wn background jobs${_wd:+ (${_wd:0:80}, …)}"
    else _wj="its background job${_wd:+ (${_wd:0:80})}"; fi
  fi
  if   [ "$status" = "need-you" ]; then ev="need-you"; detail="$NEED_DETAIL"
  elif [ "$EVENT" = "Stop" ] && [ "$TURN" = resumed ]; then
                                        ev="resumed";   detail="nothing new · ${folder}${branch:+ · $branch}"
  elif [ "$EVENT" = "Stop" ] && [ "$TURN" = waiting ]; then
    # Reads as "toolbox  WAITING  on its background job (Run the suite) · …" in fleet-inbox.
                                        ev="waiting";   detail="on $_wj · ${folder}${branch:+ · $branch}"
  elif [ "$EVENT" = "Stop" ] && [ "$TURN" = heartbeat-ok ]; then
    _dbg "Stop $SESSION: HEARTBEAT_OK — no row, no wake"
  elif [ "$EVENT" = "Stop" ];      then ev="done";      detail="${folder}${branch:+ · $branch}"
    [ -n "$UNSURE_JOBS" ] && detail="$_wj $CF_UNSURE · $detail"
    # The watcher's DONE says why it came from the watcher and not from a Stop.
    case "$_WFIRE" in
      gone:*)    detail="its background job ended and no turn followed · $detail" ;;
      timeout:*) detail="its background job is still running after $(( ${_WFIRE#timeout:} / 60 ))m; counted as finished · $detail" ;;
    esac
  fi
  # READY IS NOT DONE, when the review gate is on (lib/review-gate.sh). A DONE says a turn
  # ended; under the gate the lead's next question is whether the PR may merge, and it must
  # not have to open a pane to learn that it may not. So the row says which, from the
  # record fleet-review keeps — read locally, because a Stop that went to GitHub on every
  # turn would make every turn of every gated worker wait on the network. The event stays
  # `done` so every reader of the inbox keeps working; the words up front are the news.
  # Gate off: not one byte of this row changes.
  if [ "$ev" = done ] && [ -n "$SLOT" ] && [ -f "$_cf_lib/review-gate.sh" ]; then
    . "$_cf_lib/boundary.sh" 2>/dev/null; . "$_cf_lib/review-gate.sh" 2>/dev/null
    if command -v review_gate_on >/dev/null 2>&1 && review_gate_on "$FLEET_DIR" "$CLAUDE_FLEET_SOCK" "$SLOT"; then
      IFS=$'\t' read -r _rg_st _rg_pr _rg_sha < <(review_local_state "$FLEET_DIR" "$CLAUDE_FLEET_SOCK" "$SLOT" \
        "$(git -C "${CWD:-.}" --no-optional-locks rev-parse -q --verify HEAD 2>/dev/null)")
      case "$_rg_st" in
        ready) detail="READY to merge — review passed at ${_rg_sha:0:7} (PR #$_rg_pr) · $detail" ;;
        stuck) detail="review STUCK on PR #$_rg_pr — needs you (fleet-review status $_rg_pr) · $detail" ;;
        *)     detail="unreviewed — not ready to merge (review gate on) · $detail" ;;
      esac
    fi
  fi
  # A DONE with nothing new since the last one is that one (_done_again): no row, no wake.
  # Judged on the finished detail, gate words included, so READY after unreviewed is news.
  # Any other row from this worker since its last DONE is news the next DONE answers: a
  # need-you is cleared by the DONE after it (fleet-inbox reads the later row), and a
  # WAITING means a job ran. So those rows drop the baseline; only a bare repeat folds.
  case "$ev" in need-you|waiting) rm -f "$FLEET_DIR/$SESSION.donemark" 2>/dev/null ;; esac
  if [ "$ev" = done ]; then
    if _done_again "$FLEET_DIR/$SESSION.donemark" "$detail"; then
      _dbg "Stop $SESSION: DONE again with nothing new since the last one — no row, no wake"
      ev=""
    else
      _resume_mark "$FLEET_DIR/$SESSION.donemark" "$detail"
    fi
  fi
  if [ -n "$ev" ]; then
    printf '%s\t%s\t%s\t%s\n' "$now" "$SLOT" "$ev" "$detail" \
      >> "$_inbox" 2>/dev/null || true
    [ "$ev" = need-you ] && printf '%s\n' "$_inbox" > "$_nym" 2>/dev/null

    # Opt-in PUSH: instead of the lead polling, WAKE it so it drains the inbox and
    # acts. Enable per fleet by `touch $FLEET_DIR/<sock>.notify-lead` (live, no
    # restart) or export CLAUDE_FLEET_NOTIFY_LEAD=1 before launching the fleet.
    # Debounced (leading-edge cooldown): the first event wakes the master, then
    # events within CLAUDE_FLEET_NOTIFY_DEBOUNCE seconds (default 30) are suppressed,
    # so a burst of finishes wakes it ONCE. OFF by default — each wake spends a
    # master turn on the shared account. Never fires for the lead's own turns (this
    # block is workers-only); fleet-send queues it if the master is mid-turn.
    #
    # PRECEDENCE — MOST SPECIFIC WINS, at every level. This is the one statement of it;
    # the grid's settings pages, fleet-serve and the docs point here.
    #   A worker of MASTER:
    #     1. its own <sock>.<worker>.notify-lead-off -> silent; .notify-lead -> push
    #     2. the project's <sock>.notify-lead-off    -> silent (overrides env and global)
    #     3. env CLAUDE_FLEET_NOTIFY_LEAD=1, the project's <sock>.notify-lead, or the
    #        global ~/.config/ghostfleet/notify-lead  -> push;  none of them -> silent
    #   A CHILD OF A SUB-LEAD (a live parent named in <sock>.<child>.parent):
    #     1. the child's own .notify-lead-off -> silent; its .notify-lead -> push
    #     2. the SUB-LEAD's own .notify-lead-off -> silent; its .notify-lead -> push
    #     3. the project's <sock>.notify-lead-off -> silent
    #     4. otherwise -> push
    # Per-session markers are set from the grid's settings page (,); the project's from the
    # projects screen (,). So one noisy worker can be silenced without touching the
    # project, and one can push while the rest of the project stays quiet.
    # A sub-lead's own marker is the same file that decides whether ITS turns nudge master,
    # so switching a sub-lead off quiets it in both directions.
    #   A SUB-LEAD IS WOKEN BY DEFAULT (step 4). The opt-in exists to keep background
    # chatter off a master that did not ask to be interrupted; a sub-lead spawned these
    # workers in order to wait for them, and a done it has to poll for is the gap this
    # whole feature closes. The project's off-switch used to sit ABOVE the per-session
    # markers on this path only, so a project switched off with every session switched on
    # filed its children's dones in the sub-lead's inbox and never woke it — while the
    # settings page said the session's setting won. Now the sub-lead path reads like
    # master's, with the sub-lead as one more level between the child and the project.
    _sm="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}"
    _pm="$FLEET_DIR/${CLAUDE_FLEET_SOCK}"
    _lm="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${_parent}"
    _push=0
    if   [ -n "$_parent" ] && [ -f "$_sm.notify-lead-off" ]; then _push=0
    elif [ -n "$_parent" ] && [ -f "$_sm.notify-lead" ];     then _push=1
    elif [ -n "$_parent" ] && [ -f "$_lm.notify-lead-off" ]; then _push=0
    elif [ -n "$_parent" ] && [ -f "$_lm.notify-lead" ];     then _push=1
    elif [ -n "$_parent" ] && [ -f "$_pm.notify-lead-off" ]; then _push=0
    elif [ -n "$_parent" ];                                  then _push=1
    elif [ -n "$SLOT" ] && [ -f "$_sm.notify-lead-off" ]; then _push=0
    elif [ -n "$SLOT" ] && [ -f "$_sm.notify-lead" ];     then _push=1
    elif [ -f "$_pm.notify-lead-off" ];                   then _push=0
    elif [ "${CLAUDE_FLEET_NOTIFY_LEAD:-0}" = 1 ] \
      || [ -f "$_pm.notify-lead" ] \
      || [ -f "$HOME/.config/ghostfleet/notify-lead" ]; then _push=1
    fi
    # A resume that produced nothing is in the inbox for whoever reads it, and wakes nobody:
    # waking a lead to read "nothing new" is the noise the row exists to fold away.
    [ "$ev" = resumed ] && _push=0
    # A WAITING worker has not finished, so it wakes nobody either; its watcher makes sure a
    # DONE still comes when no later Stop does (_wait_watch).
    if [ "$ev" = waiting ]; then _push=0; _wait_watch "$WAIT_JOBS"; fi
    # WHO WAS TOLD OF A NEED-YOU, WRITTEN DOWN: <sock>.<worker>.needyou.wake, one line, a word and
    # the ask. `none`: the rule above woke nobody. `landed`: the lead's wake was confirmed (_wake).
    # No file: not decided, or not landed, yet. fleet-serve keeps a worker's permission dialog off a
    # phone that said no to workers only on `landed`, and reads it here because nothing else can
    # answer: the rule reads this process's environment, and a wake that was due is not one that
    # arrived. Gone at the worker's next event that is not a need-you.
    if [ "$_push" = 1 ] && [ "$ev" = need-you ] \
       && tmux -L "$CLAUDE_FLEET_SOCK" has-session -t "$_to" 2>/dev/null; then
      _needyou_nudge
    elif [ "$ev" = need-you ]; then
      printf 'none\037%s\n' "$NEED_DETAIL" > "$_nym.wake" 2>/dev/null
    elif [ "$_push" = 1 ] && [ "$ev" = done ] && [ "$(_notify_quiet "$CLAUDE_FLEET_SOCK" "$FLEET_DIR")" != 0 ] \
       && tmux -L "$CLAUDE_FLEET_SOCK" has-session -t "$_to" 2>/dev/null; then
      # gathered, not sent: the quiet window above decides when, and the re-check whether
      _k=notify; [ -n "$_parent" ] && _k="$_parent.notify"
      _gather_done "$CLAUDE_FLEET_SOCK" "$FLEET_DIR" "$_k" "$_to" "$SLOT" "$_inbox"
    elif [ "$_push" = 1 ] \
       && tmux -L "$CLAUDE_FLEET_SOCK" has-session -t "$_to" 2>/dev/null; then
      # One stamp per WAKE TARGET: a sub-lead's burst must not swallow master's next wake.
      stamp="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.notify.stamp"
      [ -n "$_parent" ] && stamp="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${_parent}.notify.stamp"
      last="$(cat "$stamp" 2>/dev/null || echo 0)"; case "$last" in ''|*[!0-9]*) last=0 ;; esac
      win="${CLAUDE_FLEET_NOTIFY_DEBOUNCE:-30}"; case "$win" in ''|*[!0-9]*) win=30 ;; esac
      # "A worker finished" is not known of one whose background job could not be looked at.
      _unmsg=""
      if [ "$ev" = done ] && [ -n "$UNSURE_JOBS" ]; then
        _unmsg="[fleet] A worker ended its turn, and $_wj $CF_UNSURE — run fleet-inbox, and ask it before you merge or give it more. Automated nudge; no need to reply to it."
        _submsg="$_unmsg"
      fi
      if [ "$(( now - last ))" -ge "$win" ]; then
        # Don't clobber a half-typed message, and don't paste into a pane with no box at
        # all (see _input_state). Don't stamp on skip, so the next event re-checks right
        # away instead of waiting out the cooldown — and arm a re-check, because when the
        # LAST worker to finish is the skipped one there is no next event (_defer_nudge).
        if _input_empty "$CLAUDE_FLEET_SOCK" "$_to"; then
          # stamped by _wake once the send succeeded, never before it
          if [ -n "$_parent" ]; then
            _wake_bg "$FLEET_DIR" "$CLAUDE_FLEET_SOCK" "$_parent.notify" "$_to" "$_submsg"
          else
            _wake_bg "$FLEET_DIR" "$CLAUDE_FLEET_SOCK" notify master "${_unmsg:-[fleet] A worker finished or needs you — run fleet-inbox to see what changed, then continue (dispatch the next step, merge, or unblock). Automated nudge; no need to reply to it.}"
          fi
        elif [ -n "$_parent" ]; then
          # its own kind, so the retry's lock and stamp are the sub-lead's and not master's
          _defer_nudge "$CLAUDE_FLEET_SOCK" "$FLEET_DIR" "$_parent.notify" "$_submsg" "$_parent"
        else
          _defer_nudge "$CLAUDE_FLEET_SOCK" "" "" "${_unmsg:-}"
        fi
      fi
    fi
  fi
fi

# --- wake JARVIS when a session on ITS profile is blocked on the owner ----------
# Every fleet's own master is woken by the block above. Jarvis sits above the projects of ONE
# profile, the one its marker names (lib/jarvis-scope.mjs), and this is the only thing that wakes
# it: a need-you on that profile.
#
# THE PROFILE IS THIS SESSION'S CONFIG DIR, compared with the marker's: the dir is what makes a
# profile, and this hook runs with the one its session really has. A session with neither
# CLAUDE_CONFIG_DIR nor a fleet dir that says otherwise is on ~/.claude. Anything that does not
# match says nothing to Jarvis: no row in its inbox, no wake, not even a count.
#
# ONLY A NEED-YOU, AND ONLY FOR SOMEBODY ELSE. A finished turn wakes nobody: Jarvis reads finished
# work from the digest when it is asked, so a day of workers finishing costs nothing. Jarvis's own
# need-you reaches the phone through fleet-serve's watcher like any lead's. Masters included: a
# lead blocked on a permission prompt is exactly what the owner wants to hear about.
JMARK="$HOME/.config/ghostfleet/jarvis"
if [ "$status" = need-you ] && [ -n "$SOCK" ] && [ -n "$SLOT" ] && [ -f "$JMARK" ] \
   && grep -qsx on "$JMARK.enabled" && grep -qs "^scope=." "$JMARK"; then
  j_sock="$(grep -m1 '^sock=' "$JMARK" 2>/dev/null | cut -d= -f2-)"
  j_cfg="$(grep -m1 '^cfg=' "$JMARK" 2>/dev/null | cut -d= -f2-)"
  j_dir="$j_cfg/fleet"
  # -ef: the same directory, whatever links or slashes it is spelled with. The fleet dir and not
  # the config dir, because it is where this session's rows are written.
  if [ -n "$j_sock" ] && [ "$SOCK" != "$j_sock" ] && [ -d "$j_dir" ] && [ "$FLEET_DIR" -ef "$j_dir" ]; then
    j_who="${SOCK#cf-}/$SLOT"
    j_last="$(cat "$j_dir/$j_sock.jarvis.stamp" 2>/dev/null || echo 0)"; case "$j_last" in ''|*[!0-9]*) j_last=0 ;; esac
    j_win="${CLAUDE_FLEET_JARVIS_DEBOUNCE:-30}"; case "$j_win" in ''|*[!0-9]*) j_win=30 ;; esac
    printf '%s\t%s\t%s\t%s\n' "$now" "$j_who" "need-you" "$NEED_DETAIL" >> "$j_dir/$j_sock.inbox" 2>/dev/null
    j_msg="[fleet] need-you: $j_who — $NEED_DETAIL. Run fleet_digest, then tell the owner in one line what is blocked and in which project. They answer it there; you do not. Automated wake."
    # Leading-edge, like every other wake here: a burst of blocks is one look, and the digest
    # the look starts with names all of them. Not running: the row waits in its inbox.
    if tmux -L "$j_sock" has-session -t master 2>/dev/null && [ "$(( now - j_last ))" -ge "$j_win" ]; then
      if _input_empty "$j_sock" master; then
        CLAUDE_CONFIG_DIR="$j_cfg" _wake_bg "$j_dir" "$j_sock" jarvis master "$j_msg"
      else
        _defer_nudge "$j_sock" "$j_dir" jarvis "$j_msg"
      fi
    fi
  fi
fi

# --- relay the answer back to whoever ASKED (fleet-send --reply-to) -----------
# The block above is one-way: a worker's Stop reaches ITS OWN fleet's master and nobody
# else. So a question sent from another project — or sent to a project's MASTER, which
# that block skips entirely — got worked on and answered into thin air; from the asking
# side that is indistinguishable from being ignored. fleet-send --reply-to leaves an
# address next to the target session; this is the delivery.
#
# Deliberately NOT gated on the notify-lead markers: those exist to keep background
# worker chatter off a master. An explicit --reply-to is someone waiting for an answer,
# and dropping it silently is the exact failure this path exists to fix. Equally
# deliberately outside the workers-only block above, because the target of a
# cross-project question is usually that project's master.
#
# WHY ARMING, AND NOT JUST "RELAY ON THE NEXT STOP": fleet-send pastes into a target
# that may be MID-TURN, in which case the prompt queues and the turn already running
# Stops first. Relaying that Stop would answer with the wrong turn's work and consume
# the address, so the real answer — the one we asked for — would never be sent. So the
# address is ARMED by the UserPromptSubmit that actually starts a turn, and only an
# armed address relays. Note what this does NOT protect: if a human types into that
# session later, that turn is armed too. fleet-send removes its own marker when it
# can't confirm the submit, which closes the common way that happens.
if [ -n "${CLAUDE_FLEET_SOCK:-}" ] && [ -n "$SLOT" ]; then
  rt="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.reply-to"
  # The arming marker also carries WHERE THIS TURN STARTS in the transcript — the line
  # count now — so the Stop below can ask "did this turn SendMessage the answer" without
  # finding the one that answered the previous question to the same asker. An empty or
  # unparsable marker (one written by older code) means "don't know", and _peer_answered
  # then declines to suppress: a duplicate, never a silence.
  _tl=0
  [ "$EVENT" = "UserPromptSubmit" ] && [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] \
    && _tl="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
  case "$_tl" in ''|*[!0-9]*) _tl=0 ;; esac
  # A Telegram message FOLDED into a Telegram turn (`.reply-to.fold`, bin/fleet-send) whose
  # turn ended between fleet-send's look and its write: the prompt typed now is that message
  # starting a turn of its own, so its address is this turn's.
  if [ "$EVENT" = "UserPromptSubmit" ] && [ ! -f "$rt" ] && [ -s "$rt.fold" ] \
     && case "${_prompt:-}" in "[telegram] "*) true ;; *) false ;; esac; then
    tail -n 1 "$rt.fold" 2>/dev/null | cut -d "$(printf '\037')" -f 1-3 > "$rt" 2>/dev/null
    printf '%s\n' "$_tl" > "$rt.armed" 2>/dev/null
    rm -f "$rt.fold" 2>/dev/null
  # An arming the mod wrote names its turn on a second line (`turn <id>`): it was armed by
  # the turn.start of the very prompt that asked, and a prompt typed into that turn must
  # not move its offset past the start of the answer. Only a paste's arming is redone.
  elif [ -f "$rt" ] && [ "$EVENT" = "UserPromptSubmit" ] \
     && ! grep -q '^turn ' "$rt.armed" 2>/dev/null; then
    if [ -s "$rt.fold" ] && [ -f "$rt.armed" ]; then
      # Folded follow-ups are pending, and the prompt typed now is one of them (or rides in
      # with them): the running turn keeps the offset it began at. Moved to now, the answer
      # it already owes would be cut to whatever came after this prompt.
      :
    elif _held="$(sed -n 's/^held //p' "$rt.armed" 2>/dev/null)" && [ -n "$_held" ] \
         && case "${_prompt:-}" in "[telegram] "*|"<task-notification>"*|"<local-command"*|"") false ;; *) true ;; esac \
         && ! tail -n "+$(( $(head -n 1 "$rt.armed" 2>/dev/null | tr -dc '0-9') + 1 ))" "$TRANSCRIPT" 2>/dev/null \
              | jq -e -Rn --arg b "$_held" '($b | @base64d | gsub("\\s"; "")) as $w
                  | any(inputs | fromjson? // empty | select(.type == "user") | .message.content
                        | (if type == "string" then . elif type == "array" then map(.text? // "") | join("") else "" end)
                        | gsub("\\s"; ""); $w != "" and contains($w))' >/dev/null 2>&1; then
      # A folded message the Stop below handed on to the next turn, which never ran it (the
      # queue was cleared at the desk): this prompt is somebody else's, and it is not to be
      # answered to the phone or held to the phone's tools.
      rm -f "$rt" "$rt.armed" 2>/dev/null
    else
      rm -f "$rt.fold" 2>/dev/null   # a fresh address replaced the one it was folded behind
      printf '%s\n' "$_tl" > "$rt.armed" 2>/dev/null
    fi
  elif [ -f "$rt" ] && [ -f "$rt.armed" ] \
       && { [ "$EVENT" = "Stop" ] || [ "$status" = "need-you" ]; }; then
    # \x1f, and a sink for the leftover: with fewer variables than fields `read` glues
    # the rest onto the LAST one — which here is the DIRECTORY this writes into, so a
    # stray field would aim the whole delivery somewhere else. Validate every column.
    IFS=$'\x1f' read -r r_sock r_sess r_dir r_extra < "$rt" 2>/dev/null
    r_ok=1
    [ -n "${r_sock:-}" ] && [ -n "${r_sess:-}" ] && [ -z "${r_extra:-}" ] || r_ok=0
    case "${r_sock:-}${r_sess:-}" in *[!A-Za-z0-9._~-]*) r_ok=0 ;; esac
    case "${r_dir:-}" in /*) [ -d "$r_dir" ] || r_ok=0 ;; *) r_ok=0 ;; esac
    # An address pointing back at this very session would relay its own Stop into its
    # own input — and that reply is a prompt, which Stops, and relays again.
    [ "${r_sock:-}" = "$CLAUDE_FLEET_SOCK" ] && [ "${r_sess:-}" = "$SLOT" ] && r_ok=0

    if [ "$r_ok" = 1 ] && [ "$r_sock" = telegram ]; then
      # THE OWNER ASKED FROM TELEGRAM (bin/fleet-telegram): the answer is the turn's FINAL
      # MESSAGE, whole. Not the 220-character excerpt below, which is an inbox row's detail
      # and a wake's one line, and not flattened — a phone shows paragraphs and lists, and
      # the daemon turns the markdown into what Telegram renders. Nor is there a peer to
      # SendMessage, a row or a wake: the daemon sends what lands in <dir>/outbox/.
      #   The Stop's own final text, made whole from the transcript when the transcript has
      # caught up with it (_turn_answer): a background job's final message reaches the file
      # only after this hook, so the file alone answered with nothing, or with this turn's
      # text from before a tool call. Scoped to this turn, so an earlier turn's never.
      r_start="$(head -n 1 "$rt.armed" 2>/dev/null | tr -d '[:space:]')"
      case "$r_start" in ''|*[!0-9]*) r_start="" ;; esac
      if [ -n "$r_start" ] && [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ]; then
        _tn="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
        case "$_tn" in ''|*[!0-9]*) _tn=0 ;; esac
        [ "$r_start" -gt "$_tn" ] && r_start=""
      fi
      r_txt=""
      if [ "$EVENT" = "Stop" ]; then
        r_ev="answered"
        r_txt="$(_turn_answer "$r_start")"
      else
        r_ev="asks"; r_txt="$NEED_DETAIL"
      fi
      # MESSAGES FOLDED INTO THIS TURN (`.reply-to.fold`, bin/fleet-send): one answer, and to
      # the right message. The transcript says which of them the turn took in — a prompt typed
      # mid-turn is recorded as a `queued_command` attachment the moment the turn reads it —
      # and the answer goes to the NEWEST of those, as a reply to it, because it covers
      # everything before it. The ones it never took in run as the next turn, which no prompt
      # hook announces, so their address is handed on to that turn here, armed at this line,
      # and its Telegram mark with it: answered once, and held to the phone's tools.
      #   Matched by the prompt's text, whitespace aside, in order: measured on real
      # transcripts, a queued_command carries the whole prompt, a long paste included, never
      # a "[Pasted text]" placeholder. A record that matches nothing and has a match after it
      # is stale and is dropped. Spoken if any message it answers was spoken.
      r_held=""
      if [ "$EVENT" = "Stop" ] && [ -s "$rt.fold" ] && mv "$rt.fold" "$rt.fold.$$" 2>/dev/null; then
        _fi="$(_turn_lines "$r_start" | jq -Rn --rawfile f "$rt.fold.$$" '
                 def flat: (if type == "string" then . elif type == "array" then map(.text? // "") | join("") else "" end) | gsub("\\s"; "");
                 [inputs | fromjson? // empty | select(.type == "attachment") | .attachment | objects
                  | select(.type == "queued_command") | .prompt | flat] as $q
                 | [$f | split("\n")[] | select(length > 0) | ((split("\u001f")[3] // "") | try @base64d catch "") | gsub("\\s"; "")] as $p
                 | reduce range(0; $p | length) as $i ({at: 0, last: -1};
                     . as $s
                     | (first(range($s.at; $q | length) as $k | select($p[$i] != "" and ($q[$k] | contains($p[$i]))) | $k) // -1) as $k
                     | if $k < 0 then $s else {at: ($k + 1), last: $i} end)
                 | .last' 2>/dev/null)"
        case "$_fi" in ''|*[!0-9-]*) _fi=-1 ;; esac
        _fl=0; _fv=0
        case "$r_sess" in v*) _fv=1 ;; esac
        while IFS=$'\x1f' read -r f_sock f_sess f_dir f_b64 f_extra; do
          _fl=$((_fl + 1))
          [ "${f_sock:-}" = telegram ] && [ -z "${f_extra:-}" ] && [ -n "${f_b64:-}" ] || continue
          case "${f_sess:-}" in [mv][0-9]*) ;; *) continue ;; esac
          case "$f_sess" in *[!A-Za-z0-9]*) continue ;; esac
          case "${f_dir:-}" in /*) [ -d "$f_dir" ] || continue ;; *) continue ;; esac
          if [ "$_fl" -le $(( _fi + 1 )) ]; then
            # taken in by this turn: the newest of them is the one answered
            case "$f_sess" in v*) _fv=1 ;; esac
            r_sess="$f_sess"; r_dir="$f_dir"
          else
            r_held="$f_sock"$'\x1f'"$f_sess"$'\x1f'"$f_dir"; r_hb64="$f_b64"
          fi
        done < "$rt.fold.$$"
        [ "$_fv" = 1 ] && r_sess="v${r_sess#?}"
        rm -f "$rt.fold.$$" 2>/dev/null
      fi
      # Only into a real channel dir: fleet-telegram always sends an absolute one, and an
      # empty field would otherwise make this "/outbox".
      _tgo="$r_dir/outbox"
      if case "$r_dir" in /?*) true ;; *) false ;; esac && mkdir -p "$_tgo" 2>/dev/null; then
        _tgf="$_tgo/$now.$$.${CLAUDE_FLEET_SOCK}.$SLOT.$r_ev.json"
        jq -n --arg ev "$r_ev" --arg to "$r_sess" --arg sock "$CLAUDE_FLEET_SOCK" --arg sess "$SLOT" \
              --arg text "$r_txt" --argjson at "$now" \
              '{event: $ev, reply_to: $to, sock: $sock, session: $sess, text: $text, at: $at}' \
              > "$_tgf.tmp" 2>/dev/null && mv "$_tgf.tmp" "$_tgf" 2>/dev/null
        rm -f "$_tgf.tmp" 2>/dev/null
      fi
      # One message, one answer; need-you keeps the address, as below.
      [ "$EVENT" = "Stop" ] && rm -f "$rt" "$rt.armed" 2>/dev/null
      if [ -n "$r_held" ]; then
        # The next turn is the folded message's own: armed from here, since no prompt hook
        # will arm it, and marked, since the mark above went with this turn's Stop.
        _tn="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
        case "$_tn" in ''|*[!0-9]*) _tn=0 ;; esac
        printf '%s\n' "$r_held" > "$rt" 2>/dev/null
        printf '%s\nheld %s\n' "$_tn" "$r_hb64" > "$rt.armed" 2>/dev/null
        printf '%s\n' "${r_held##*$'\x1f'}" > "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.telegram" 2>/dev/null
      fi
    elif [ "$r_ok" = 1 ]; then
      # Who we would be answering, and where this turn began (see _peer_answered).
      r_peer="${r_sock#cf-}/$r_sess"
      r_start="$(head -n 1 "$rt.armed" 2>/dev/null | tr -d '[:space:]')"
      case "$r_start" in ''|*[!0-9]*) r_start="" ;; esac
      # An offset the transcript cannot contain has outlived the file it was counted against
      # (the session was killed and came back on another one). Scoping to it would read past
      # the end and report "no text" for a turn that answered perfectly, so treat it as
      # UNKNOWN — which falls back to the unscoped window, exactly as before this existed.
      if [ -n "$r_start" ] && [ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ]; then
        _tn="$(wc -l < "$TRANSCRIPT" 2>/dev/null | tr -d '[:space:]')"
        case "$_tn" in ''|*[!0-9]*) _tn=0 ;; esac
        [ "$r_start" -gt "$_tn" ] && r_start=""
      fi

      # THE RELAY IS NOW THE SECOND HALF OF A PAIR. fleet-send --reply-to asks the target to
      # answer the asker BY NAME with SendMessage, which lands in its session even mid-turn —
      # the case this relay is worst at, since its wake is skipped outright while the asker is
      # busy. Both paths live at once, so a target that does as it is told would answer TWICE,
      # the second time as a row that reads like a separate answer plus a paste into the
      # asker's input box. So the relay stands down for a delivery it can PROVE happened, and
      # runs in every other case: an unreachable asker, a target that ignored the instruction,
      # a non-Claude agent, a turn killed before it got there.
      r_direct=0
      [ "$r_sock" != paired ] && [ "$EVENT" = "Stop" ] && _peer_answered "$TRANSCRIPT" "$r_start" "$r_peer" && r_direct=1

      # AN ASKER ON THE PAIRED MACHINE (`paired/<ticket>`, written by fleet-serve for a session's
      # fleet_send reply_to that crossed: lib/reply-tickets.mjs). No SendMessage can reach it —
      # Claude Code's peer registry is one machine's — so this relay is its only path, and it
      # carries ONE answer: the ticket is spent on delivery. So only a Stop sends; a block
      # mid-request keeps the address, as below, for the answer that is still owed.
      if [ "$r_direct" = 0 ] && { [ "$r_sock" != paired ] || [ "$EVENT" = "Stop" ]; }; then
        if [ "$EVENT" = "Stop" ]; then
          r_ev="answered"
          # The answer itself: last non-empty assistant message, flattened to one line.
          # Same extraction as fleet-read, so the excerpt and the "full reply" command
          # can't disagree. Tabs MUST go — the inbox is a TSV and a tab in the detail
          # would shift the columns of a row nothing else validates.
          #
          # SCOPED TO THIS TURN, and RETRIED, because "the last assistant text in the file"
          # is not the same thing as "the answer". Caught on a live fleet: the final message
          # lands in the transcript in the same SECOND the Stop hook runs, and lost the race —
          # so the relay answered a question about 7+5 with `4`, the previous turn's answer,
          # confidently and with nothing in the row to reveal it. Scoping makes that
          # impossible (nothing from an earlier turn is in range); the retry is what turns the
          # racy case from "(no text)" back into the real answer. Bounded, and never reached
          # unless somebody is owed an answer this relay still has to carry.
          #   ...and the retry cannot win against a background job, whose final message reaches
          # the file only after this hook has returned (_turn_answer), so the Stop's own final
          # text comes first. The excerpt is the last line of the final text block, and that
          # block is exactly what the field carries: the transcript has nothing to add to it,
          # so with the field it is not read at all.
          r_txt="$(_stop_said)"
          if [ -n "$r_txt" ]; then
            r_txt="$(printf '%s\n' "$r_txt" | grep -v '^[[:space:]]*$' | tail -1 | tr '\n\r\t' '   ')"
          else
            for _try in 1 2 3 4 5; do
              r_txt="$(_turn_lines "$r_start" \
                | jq -r 'select(.type=="assistant") | (.message.content // [])
                         | map(select(.type=="text")|.text) | join(" ")' 2>/dev/null \
                | grep -v '^[[:space:]]*$' | tail -1 | tr '\n\r\t' '   ')"
              [ -n "$r_txt" ] && break
              sleep 0.2
            done
          fi
        else
          r_ev="asks"; r_txt="$NEED_DETAIL"
        fi
        # Bash substring, not `cut -c`: this text is UTF-8 (em dashes, box glyphs) and
        # cut counts bytes in the C locale, which would slice a character in half. ONE cut for
        # both kinds of asker, so an answer that crosses machines is the excerpt a local one is.
        r_txt="${r_txt:0:220}"
        if [ "$r_sock" = paired ]; then
          # Handed to bin/fleet-paired-reply.mjs, DETACHED: it signs the answer with this machine's
          # pairing and sends it to the machine that asked, retrying over a bounded window when
          # that machine does not answer, and it audits both ends of that here. A Stop hook that
          # waited on another machine would hold the session's turn for as long as it is down.
          # The text goes on stdin, never on a command line.
          if [ -r "${_cf_bin:-}/fleet-paired-reply.mjs" ] && command -v node >/dev/null 2>&1; then
            ( cd / 2>/dev/null; nohup node "$_cf_bin/fleet-paired-reply.mjs" "$r_dir" "$r_sess" "$CLAUDE_FLEET_SOCK" "$SLOT" <<< "$r_txt" >/dev/null 2>&1 & )
          else
            _dbg "relay: no fleet-paired-reply.mjs (or no node) beside this hook; the answer to the paired machine stays readable with fleet_read"
          fi
        else
          [ -n "$r_txt" ] || r_txt="(no text — read it with fleet-read)"
          # The row and the wake are bin/fleet-relay-answer, which fleet-serve also runs for an
          # answer that came back from the paired machine: one delivery, so the two cannot drift.
          # A runtime staged without it still gets the row, which is the half nothing else carries.
          r_how="Full reply: fleet-read -s $CLAUDE_FLEET_SOCK $SLOT 3 — to ask it something else, fleet-send -s $CLAUDE_FLEET_SOCK --reply-to me $SLOT \"…\". Relayed automatically; no need to reply to this line."
          if [ -x "${_cf_bin:-}/fleet-relay-answer" ]; then
            "$_cf_bin/fleet-relay-answer" "$r_sock" "$r_sess" "$r_dir" "${CLAUDE_FLEET_SOCK#cf-}/$SLOT" "$r_ev" "$r_how" <<< "$r_txt" >/dev/null 2>&1
          else
            printf '%s\t%s\t%s\t%s\n' "$now" "${CLAUDE_FLEET_SOCK#cf-}/$SLOT" "$r_ev" "$r_txt" \
              >> "$r_dir/$r_sock.inbox" 2>/dev/null || true
          fi
        fi
      fi
      # One request, one answer: consume the address on Stop so a later, unrelated turn
      # can't answer again. need-you keeps it — that turn hasn't produced the answer yet.
      [ "$EVENT" = "Stop" ] && rm -f "$rt" "$rt.armed" 2>/dev/null
    else
      # A malformed address can never become valid, and leaving it would re-run this
      # every turn. Name it in the inbox of the fleet that CAN see it: our own.
      printf '%s\t%s\t%s\t%s\n' "$now" "$SLOT" "need-you" "unroutable reply-to marker dropped (see ${rt##*/})" \
        >> "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.inbox" 2>/dev/null || true
      rm -f "$rt" "$rt.armed" 2>/dev/null
    fi
  fi
fi

# --- deliver the next QUEUED prompt as a turn of its own (bin/fleet-send) -------
# fleet-send writes a prompt for a working session to <sock>.<slot>.queue instead of
# pasting it into the turn; this Stop is the moment that turn is over. AFTER the relay
# above on purpose: that block consumes this turn's reply address, and the queued prompt
# may carry its own, which `fleet-send --dequeue` writes as it delivers.
#   DETACHED AND RETRIED, because the hook runs while the turn is still finishing — the
# pane usually still shows the spinner at this instant, and --dequeue answers "busy" (3)
# rather than fold the prompt into the very turn it was queued behind. It also waits for an
# EMPTY composer (_input_state), for the same reason the master nudge does: a human half-way
# through a sentence must not get a queued prompt glued onto it.
#   ONE DRAINER PER SESSION, pid in <queue>.drain, so a burst of Stops does not race two
# deliveries. Bounded: a drainer that gives up leaves the queue intact — the card still
# says `queued: N`, the next Stop starts another, and the next plain fleet-send to an
# idle session delivers the head itself.
if [ "$EVENT" = "Stop" ] && [ -n "${CLAUDE_FLEET_SOCK:-}" ] && [ -n "$SLOT" ] \
   && [ -s "$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.queue" ]; then
  _qd="$FLEET_DIR/${CLAUDE_FLEET_SOCK}.${SLOT}.queue.drain"
  _qp="$(cat "$_qd" 2>/dev/null)"
  case "$_qp" in ''|*[!0-9]*) _qp="" ;; esac
  if [ -z "$_qp" ] || ! kill -0 "$_qp" 2>/dev/null; then
    export -f _pane_text _input_state
    # A session whose mod delivers takes the prompt without touching the composer
    # (register.js, DELIVERY), so a half-typed message there is no reason to wait. Asked
    # only when the composer is NOT empty, and asked again each time: a mod that has died
    # since means the paste, and the paste still waits.
    _qmt="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)/../lib/mod-target.mjs"
    ( cd / 2>/dev/null; FLEET_DIR="$FLEET_DIR" nohup bash -c '
      sock="$1"; slot="$2"; lock="$3"; every="$4"; tries="$5"; mt="$6"
      echo $$ > "$lock" 2>/dev/null
      trap "rm -f \"$lock\"" EXIT
      i=0
      while [ "$i" -lt "$tries" ]; do
        sleep "$every"; i=$((i + 1))
        tmux -L "$sock" has-session -t "=$slot" 2>/dev/null || exit 0
        [ -s "$FLEET_DIR/$sock.$slot.queue" ] || exit 0
        _input_state "$sock" "$slot"
        if [ "$?" != 0 ]; then
          [ "${CLAUDE_FLEET_MOD_DELIVER:-on}" != off ] && [ -f "$mt" ] \
            && node "$mt" "$FLEET_DIR" "$sock" "$slot" >/dev/null 2>&1 || continue
        fi
        # Its output goes nowhere, so a delivery the mod refused is filed in the inbox of the lead.
        CLAUDE_FLEET_SEND_REPORT="a queued prompt" fleet-send -s "$sock" --dequeue "$slot" >/dev/null 2>&1
        [ "$?" = 3 ] || exit 0
      done
    ' _ "$CLAUDE_FLEET_SOCK" "$SLOT" "$_qd" "${CLAUDE_FLEET_QUEUE_EVERY:-1}" \
         "${CLAUDE_FLEET_QUEUE_TRIES:-300}" "$_qmt" >/dev/null 2>&1 & )
  fi
fi

# --- notify, detached so the hook returns fast -------------------------------
# Only a real attention-need (need-you) or a completed turn — never the benign idle
# "waiting for your input" Notification, which is the false "needs you" a watcher trips.
# CLAUDE_FLEET_NOTIFIER=off silences the popup and nothing else — the status file and the
# inboxes still record everything, which is what the rest of the fleet reads. For a
# headless/CI run (and test/run.sh, which fires this hook for real) a desktop
# notification per event is noise from a machine nobody is watching.
case "${CLAUDE_FLEET_NOTIFIER:-}" in off|none|false) EVENT_QUIET=1 ;; *) EVENT_QUIET=0 ;; esac
# A quiet heartbeat is not a finished turn anybody is waiting for (HEARTBEAT_PROMPT, above).
[ "$TURN" = heartbeat-ok ] && EVENT_QUIET=1
# A ghost speaks in the Ghosts app (its sheets, the phone push), not in a terminal: to a person
# who only uses Ghosts this popup is a shell's name and a keyboard chord for a grid they never
# opened. bin/fleet-companion --as leaves <sock>.<slot>.ghost beside the session's markers.
[ -n "$SOCK" ] && [ -n "$SLOT" ] && [ -f "$FLEET_DIR/$SOCK.$SLOT.ghost" ] && EVENT_QUIET=1
# ~/.config/ghostfleet/popup-workers-off: no popup for a WORKER, whose finish and need-you are its
# lead's to handle. CLAUDE_FLEET_NOTIFIER=off could not say this: it silences the master too. Who is
# a worker is what fleetWorker in bin/fleet-serve.mjs says for the phone: every session but the
# master. A SUB-LEAD IS ONE: it used to be let through, so a worker popped on every turn from the
# moment it spawned a helper. A claude outside a fleet has no socket and is nobody's worker, so it
# still pops.
if [ "$EVENT_QUIET" = 0 ] && [ -n "$SOCK" ] && [ -n "$SLOT" ] && [ "$SLOT" != master ] \
   && [ -f "$HOME/.config/ghostfleet/popup-workers-off" ]; then
  EVENT_QUIET=1
fi
if [ "$EVENT_QUIET" = 0 ] \
   && { [ "$EVENT" = "Stop" ] || { [ "$EVENT" = "Notification" ] && [ "$status" = "need-you" ]; }; }; then
  # A bridge for another agent (hooks/agy-fleet-event.sh, hooks/cursor-fleet-event.sh) names it, so its popup does not
  # say "Claude" over a session that is not one.
  who="${CLAUDE_FLEET_EVENT_AGENT:-Claude}"
  if [ "$EVENT" = "Stop" ]; then title="✅ $who — done"; sound="Glass"; else title="🔔 $who — needs you"; sound="Ping"; fi
  sub="${folder:-claude}"; [ -n "$branch" ] && sub="$sub · $branch"
  HOOK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)"

  # The Ctrl-f chord that lands on THIS session, so the popup says where to go instead
  # of only who spoke: "Ctrl-f 2 1". Two digits, and neither is guessable from here —
  # the project's is its position in ITS PROFILE's list, the session's is its position
  # in the grid's card order, which ⇧hjkl can rewrite.
  #
  # The session digit comes from `fleet-grid.mjs --order`, the same call bin/ghostfleet
  # counts the chord through. Deriving it here instead would be a second opinion about
  # an order the user can change, and the first time they disagreed the popup would
  # send you to the wrong session — worse than saying nothing.
  jump_chord() {
    local sock="$1" sess="$2" pn="" sn=""
    # Match on the SOCKET each row computes, not on the socket's name: a work project
    # called "personal-foo" and a personal project called "foo" both spell cf-personal-foo,
    # so splitting the string cannot tell them apart. Rebuilding it can.
    # Collect the lists that EXIST rather than globbing straight into awk: with no
    # profile files the pattern doesn't expand, and awk is handed a literal
    # ".../projects.*" it can't open — which killed the whole lookup. It only worked
    # here because this machine happens to have a projects.personal.
    local files=() f=""
    [ -f "$HOME/.config/ghostfleet/projects" ] && files+=("$HOME/.config/ghostfleet/projects")
    for f in "$HOME"/.config/ghostfleet/projects.*; do [ -f "$f" ] && files+=("$f"); done
    [ "${#files[@]}" -gt 0 ] || return 1
    pn="$(awk -F'\t' -v want="$sock" '
        FNR==1 { i=0; skip=0; prof="work"; f=FILENAME
                 if (sub(/.*\/projects\./, "", f)) { prof=f
                   if (prof !~ /^[A-Za-z0-9_-]+$/) skip=1 } }   # projects.bak.1785 is a backup
        skip || /^[[:space:]]*#/ || NF<2 { next }
        { i++
          p = ($3 != "" ? $3 : prof)
          s = (p == "work" || p == "default") ? "cf-" $1 : "cf-" p "-" $1
          if (s == want) { print i; exit } }
      ' "${files[@]}" 2>/dev/null)"
    case "$pn" in ''|*[!0-9]*) return 1 ;; esac
    [ "$pn" -ge 1 ] && [ "$pn" -le 9 ] || return 1      # the chord only takes one digit
    if [ "$sess" = master ]; then
      printf 'Ctrl-f %s ⏎' "$pn"; return 0             # master is Enter, not a digit
    fi
    sn="$(node "$HOOK_DIR/../bin/fleet-grid.mjs" "$sock" --order 2>/dev/null \
          | grep -nxF -- "$sess" 2>/dev/null | head -1 | cut -d: -f1)"
    case "$sn" in ''|*[!0-9]*) return 1 ;; esac
    [ "$sn" -ge 1 ] && [ "$sn" -le 9 ] || return 1
    printf 'Ctrl-f %s %s' "$pn" "$sn"
  }
  chord="$(jump_chord "${CLAUDE_FLEET_SOCK:-}" "$SLOT" 2>/dev/null)" || chord=""
  tn="$(command -v terminal-notifier 2>/dev/null || true)"
  JUMP="$HOOK_DIR/../bin/fleet-jump"
  # Default to osascript — it posts via a system app that's already authorized, so
  # it reliably shows on modern macOS. terminal-notifier is opt-in
  # (CLAUDE_FLEET_NOTIFIER=terminal-notifier) because it can be *clicked* to jump to
  # master — but macOS must authorize it first (System Settings → Notifications),
  # which old versions often never register for.
  if [ "${CLAUDE_FLEET_NOTIFIER:-osascript}" = "terminal-notifier" ] && [ -n "$tn" ] && [ -x "$JUMP" ]; then
    zs="${ZELL//\'/}"
    ( cd / 2>/dev/null; "$tn" -title "$title" -subtitle "${chord:+$chord · }$sub" -message "${SLOT:+$SLOT · }click → master" \
      -sound "$sound" -group "cf-$SESSION" \
      -execute "$JUMP '$zs' 'master' '${CLAUDE_FLEET_SOCK:-}'" >/dev/null 2>&1 & )
  else
    # Chord FIRST: a notification is truncated from the right, and the one part you act
    # on must survive that. Absent when it can't be worked out (unknown project, or a
    # position past 9, which the chord can't express) — a wrong chord is worse than none.
    msg="${chord:+$chord · }${SLOT:+$SLOT — }$sub"; msg="${msg//\"/}"; msg="${msg//\\/}"; ttl="${title//\"/}"
    # macOS: osascript. Linux: notify-send. Neither: stay silent — the status file and
    # the lead's inbox already carry the event, so nothing depends on the popup.
    if command -v osascript >/dev/null 2>&1; then
      ( cd / 2>/dev/null; osascript -e "display notification \"$msg\" with title \"$ttl\" sound name \"$sound\"" >/dev/null 2>&1 & )
    elif command -v notify-send >/dev/null 2>&1; then
      ( cd / 2>/dev/null; notify-send "$ttl" "$msg" >/dev/null 2>&1 & )
    elif grep -qi microsoft "${CLAUDE_FLEET_PROC_VERSION:-/proc/version}" 2>/dev/null && command -v powershell.exe >/dev/null 2>&1; then
      # WSL: notify-send usually has no DBus/X, so raise a Windows toast instead
      ( cd / 2>/dev/null; powershell.exe -NoProfile -Command "[void][System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms'); \$n = New-Object System.Windows.Forms.NotifyIcon; \$n.Icon = [System.Drawing.SystemIcons]::Information; \$n.Visible = \$true; \$n.ShowBalloonTip(5000, '$ttl', '$msg', 'Info')" >/dev/null 2>&1 & )
    fi
  fi
fi

exit 0
