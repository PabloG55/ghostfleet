# test/helpers/pane-lines.sh — the lines typed into a stand-in's pane, none of them cut.
#
#     . pane-lines.sh; lines_from "$state/lines"      # starts the one reader of this shell's stdin
#     line_next      && echo "$LINE"                  # waits for the next line; 1 once stdin has ended
#     line_next 1    && echo "$LINE"                  # ...for a second at most; 1 when none came
#
# A stand-in for an agent has to look for typed text while its turn runs, and `read -t 1` loses
# text: a line that is being read when the second runs out is given back as a failed read with its
# first part taken. `read -t 1 line || continue` threw that part away, and a message reached the
# "agent" as "telegram] ..." with its bracket gone. Keeping the part is no way out: bash 3.2, a Mac's,
# does not hand it over. So nothing here reads with a time limit. One reader takes whole lines and
# writes each down, and what waits, waits on the file.
lines_from() {
  PL_FILE="$1"; PL_N=0; : > "$PL_FILE"; rm -f "${PL_FILE:?}.end"; exec 3<&0
  { while IFS= read -r PL_L <&3; do printf '%s\n' "$PL_L" >> "$PL_FILE"; done; : > "$PL_FILE.end"; } &
}
line_next() {
  local c i=0 ended
  while :; do
    ended=0; [ -e "$PL_FILE.end" ] && ended=1          # asked before the look, so no last line is missed
    c=0
    while IFS= read -r LINE; do
      c=$((c + 1)); [ "$c" -gt "$PL_N" ] && { PL_N="$c"; return 0; }
    done < "$PL_FILE"
    [ "$ended" = 1 ] && return 1
    [ -n "${1:-}" ] && [ "$i" -ge "$(($1 * 10))" ] && return 1
    i=$((i + 1)); sleep 0.1
  done
}
