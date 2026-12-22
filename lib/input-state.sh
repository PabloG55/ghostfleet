# lib/input-state.sh — is a session's composer EMPTY, so that a paste cannot land on top of
# somebody's half-written words? Sourced by hooks/fleet-event.sh (every wake it sends) and by
# bin/fleet-relay-answer (the relay of an answer to whoever asked, which the event hook runs on
# this machine and fleet-serve runs for an answer that came back from the paired one). One copy,
# because two readings of "is the box empty" would disagree on exactly the pane where it matters.
#
# The caller sets CF_UNDIM to lib/undim.awk (absent, the plain capture is read: the old reading,
# never a blinder one) and exports these with `export -f` when a detached `bash -c` needs them.
# A top border with the session's title in it is made a plain rule (lib/titled-border.awk, which
# sits beside undim.awk).
_pane_text() {                        # $1=socket $2=session -> the pane, dim runs removed
  local titled="${CF_UNDIM%undim.awk}titled-border.awk"
  if [ -r "${CF_UNDIM:-}" ]; then
    tmux -L "$1" capture-pane -e -p -t "$2" 2>/dev/null | LC_ALL=C awk -f "$CF_UNDIM"
  else
    tmux -L "$1" capture-pane -p -t "$2" 2>/dev/null
  fi | if [ -r "$titled" ]; then LC_ALL=C awk -f "$titled"; else cat; fi
}

# A wake PASTES into a session's input box and presses Enter, so it must only fire when
# that box is EMPTY — otherwise it submits whatever a human was half-way through typing
# with the nudge glued onto the end.
#
# FIND THE BOX; DO NOT GUESS AT IT. This used to grep the whole visible pane for ❯ and
# take the last match, on the assumption that the last ❯ on screen is the input box. It
# is not, and the assumption fails in both directions:
#
#   * Claude Code echoes every SUBMITTED message back into the transcript as `❯ <text>`,
#     and those stay on screen. Measured on a live master: `❯ did it finsih and it didnt
#     send a message?` — submitted minutes earlier, sitting in no box at all.
#   * Any RENDERED CONTENT can carry one: a tool result showing another pane, a file
#     being displayed — and, fittingly, this hook's own source, because the old line
#     `grep '❯'` contains one.
#
# Each of those reads as "half-typed", so the wake is skipped and the master is never
# told a worker finished. Two events did exactly that on 2026-08-25 (22:16 and 22:24);
# the stamp, written only on a successful send, still read 22:02.
#
# WHAT ACTUALLY LOCATES THE COMPOSER is the frame around it, and bin/fleet-send's
# in_input() had the insight first: the composer is the region between the LAST TWO
# boundary lines, because below it there is only the status bar, which carries text.
#   NOT a copy of its regex, though, and the difference is measured rather than stylistic.
# in_input tests for a line of NOTHING but rule glyphs and spaces. On a live worker pane
# that matches a BLANK line (an empty string satisfies it) and misses the labelled edge
# the fleet draws, so its pair straddles the wrong lines — it happens to still contain the
# composer, which is why in_input works in practice, but it is right by luck. The version
# below anchors on a run of rule glyphs instead, which is why it needs no luck.
#
# THREE ANSWERS, NOT TWO, and the caller needs the difference:
#   0  composer found and EMPTY          -> safe to paste
#   1  composer found and OCCUPIED       -> never paste; a human is mid-sentence
#   2  no composer found                 -> never paste either. A permission dialog, a
#                                           full-screen overlay or a scrolled-back pane
#                                           has no box, and pasting into one is exactly
#                                           as wrong as clobbering a message.
# Refusing on "unknown" is only affordable because a refusal is no longer a drop — see
# _defer_nudge below. The two changes are one change: the guard can be strict precisely
# because a skip now comes back.
#   LC_ALL=C AND NO BRACKET EXPRESSIONS, both of which were learned the hard way against
# live panes. A capture can contain a byte that is not valid UTF-8 — a spinner glyph split
# across a redraw — and BSD awk in a UTF-8 locale does not shrug that off, it aborts the
# record with `towc: multibyte conversion failure` and stops classifying. Under LC_ALL=C
# there is no conversion to fail. But a bracket expression like [─╭╰╮╯] is then a set of
# BYTES, not of characters, so it half-matches every other multibyte glyph on the line;
# every pattern below is therefore a literal alternation, which is the same bytes in both
# locales. `length("❯")` is 3 under C and 1 under UTF-8, and substr counts in the same
# units either way, so the skip past the glyph is right in both.
#   AND THE PANE IS READ WITH ITS ATTRIBUTES (_pane_text), because an EMPTY box is not blank.
# The agent fills it with a dim suggestion — `Try "…"` in a fresh session, a suggested next
# prompt after a turn — and `capture-pane -p` drops the attribute, so the suggestion read
# exactly like typing. Measured on a fleet whose two idle leads both answered 1 here: every
# wake to them was deferred, retried for the full ten minutes and expired, while a worker
# sat on a permission prompt until somebody found it by hand.
_input_state() {                      # $1=socket $2=session -> 0 empty / 1 typed / 2 none
  _pane_text "$1" "$2" | LC_ALL=C awk '
    # A RULE MAY CARRY A LABEL. Requiring a line of NOTHING but rule glyphs looked right
    # and rejected the top edge of the composer on every worker pane, because the fleet
    # draws a labelled separator — `────── ghostfleet/docs-sync ─`. Measured on a live
    # worker: only ONE of the two edges matched, so the region was never found and every
    # wake read "no box". So: starts with a rule glyph and carries a long run of them. The
    # composer line starts with the prompt glyph and never qualifies; prose does not either.
    function isrule(s) { return s ~ /^[ \t]*(─|│|╭|╮|╰|╯)/ && s ~ /────────/ }
    { l[NR]=$0; if (isrule($0)) b[++n]=NR }
    END { if (n < 2) exit 2
          found = 0; rest = ""
          for (i = b[n-1] + 1; i < b[n]; i++) {
            line = l[i]
            # only the FIRST ❯ is the prompt glyph; anything after it on that line, and
            # every continuation line below it, is what the human has typed
            if (!found) { p = index(line, "❯")
                          if (p) { found = 1; line = substr(line, p + length("❯")) } }
            rest = rest line
          }
          if (!found) exit 2
          # NOT JUST ASCII SPACE. A live empty composer pads with U+00A0 (c2 a0), not
          # U+0020 — measured on this fleet, where the box reads `❯` followed by a
          # NON-BREAKING space. Strip that and its neighbours too, or an empty box counts
          # as typed and the wake is skipped forever. The padding has already changed once;
          # anything space-like belongs on this list.
          gsub(/─|│|╭|╮|╰|╯|\||[ \t]|\302\240|\342\200[\200-\213\257]|\343\200\200/, "", rest)
          exit (rest == "" ? 0 : 1) }' 2>/dev/null
}
_input_empty() { _input_state "$1" "$2"; [ "$?" = 0 ]; }
