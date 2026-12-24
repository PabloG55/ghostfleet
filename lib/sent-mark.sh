# lib/sent-mark.sh — the shell half of lib/sent-marks.mjs (which says what a mark is for), sourced by
# the commands that put words in a session's pane: fleet-send, fleet-schedule and fleet-answer.
#
#   sent_mark <words> <kind> <paste|mod>     prints the option to set on the session, or nothing
#
# Set it in the same tmux command as the paste, so that neither can happen without the other:
#   tmux -L S set-option -t X "$m" 1 \; paste-buffer … -t X
#
# Nothing for words that could name no path, or on a machine that is paired with none: only the
# paired-file fetch reads these. The digest is the one lib/know-recall.mjs digest12 computes. With no
# tool to compute one it is twelve zeros, which match no message: an unmatched mark stops a fetch,
# so a host without the tool is held to the safe side and not to the other one.
sent_mark() {
  local n h=""
  case "$1" in */*|*'~'*) ;; *) return 0 ;; esac
  n="${GHOSTFLEET_SERVE_CONFIG:-$HOME/.config/ghostfleet/serve.json}"
  [ -s "$(dirname "$n")/serve-peers.json" ] || return 0
  n="$(printf '%s' "$1" | tr -s ' \t\r\n' ' ')"; n="${n# }"; n="${n% }"
  h="$(printf '%s' "$n" | shasum -a 256 2>/dev/null)" || h=""
  [ -n "$h" ] || h="$(printf '%s' "$n" | sha256sum 2>/dev/null)" || h=""
  h="${h:0:12}"; [ "${#h}" = 12 ] || h=000000000000
  printf '@fleet_sent_%s_%s_%s_%s' "$(($(date +%s) * 1000 + RANDOM % 1000))" "$h" "${2:-brief}" "$3"
}
