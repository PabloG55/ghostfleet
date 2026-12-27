# lib/org-dialog.sh — the shell half of lib/org-dialog.mjs: is this session stopped on Claude
# Code's "This session belongs to another organization" dialog? Sourced.
#
# Every command that types into a pane asks this right before it types, and refuses on yes: Enter
# on that dialog quits the session, and so does Escape. Its second screen counts as the dialog. Every command that reports a status asks
# it too, because the pane otherwise reads as idle.
#
# Set ORG_DIALOG_LIB to the directory this file is in before calling (an installed command is a
# symlink, so each caller has already resolved its own). ORG_DIALOG_WHY is what a person is told.
#
# IT ANSWERS FOR A SECOND ONE TOO, "Make auto mode your default permission mode?" (onModeAsk there): the
# places that must not press a key are the same. AND FOR A THIRD, Claude's consent to run without asking
# first (onConsentAsk), where the Enter after a pasted message is "No, exit". ORG_DIALOG_KIND says which
# it was, `org`, `mode` or `consent`, and ORG_DIALOG_WHY is that one's sentence, both as of the last pane read.

_ORG_WHY="it is stopped on Claude Code's \"This session belongs to another organization\" dialog. Enter or Escape there can quit the session, so nothing is typed into it. The owner opens the session in its own terminal and chooses there."
_MODE_WHY="it is on Claude Code's question \"Make auto mode your default permission mode?\". The answer is written into the owner's own settings, so nothing is typed into it from here and no agent answers it. The owner answers it in the session's chat in the app, or in its own terminal."
_CONSENT_WHY="it is on Claude Code's consent to run without asking first (\"No, exit\" / \"Yes, I accept\"). Enter there ends the session, so nothing is typed into it from here and no agent answers it. The owner answers it, in its chat in the app or in its own terminal."
ORG_DIALOG_WHY="$_ORG_WHY"; ORG_DIALOG_KIND=""

# org_dialog_in <pane text> -> exit 0 when the pane is on the dialog, or when that cannot be told.
# The words are asked first and in the shell, so an ordinary pane costs no process: the dialog
# cannot be read without one of them, at any width that holds the word.
org_dialog_in() {
  local rc
  ORG_DIALOG_KIND=""; ORG_DIALOG_WHY="$_ORG_WHY"
  case "$1" in *belongs*|*Continue,*|*[Ee]xit*|*Continuing*|*admins*|*"Go Back"*|*decline*|*"keep manual"*) ;; *) return 1 ;; esac
  node "$ORG_DIALOG_LIB/org-dialog.mjs" <<< "$1" >/dev/null 2>&1; rc=$?
  case "$rc" in
    10) return 1 ;;
    11) ORG_DIALOG_KIND=mode; ORG_DIALOG_WHY="$_MODE_WHY" ;;
    12) ORG_DIALOG_KIND=consent; ORG_DIALOG_WHY="$_CONSENT_WHY" ;;
    *)  ORG_DIALOG_KIND=org ;;
  esac
}

# org_dialog_on <sock> <session> -> the same, for a live session's pane as it is now. A session
# with no pane to read is not on it: there is nothing there to type into either.
org_dialog_on() {
  local pane
  pane="$(tmux -L "$1" capture-pane -p -t "=$2:" 2>/dev/null)" || return 1
  org_dialog_in "$pane"
}

# org_dialog_names <sock> <session>... -> the names of those on it, one a line, with a tab and `mode`
# after a name that is on the question about the default mode instead, and `consent` after one on the
# consent to run without asking first. For a status over a
# whole fleet: ONE tmux call however many sessions there are, and one node only when some pane has
# the words. A name ending in ";" would read as a command separator, and a session that vanishes
# part-way fails the chain; either way they are read one at a time instead.
org_dialog_names() {
  local sock="$1" mark="@@org-$$-$RANDOM@@" n out="" chain=1 args=()
  shift
  [ "$#" -gt 0 ] || return 0
  for n in "$@"; do
    case "$n" in *\;) chain=0 ;; esac
    [ "${#args[@]}" -gt 0 ] && args+=(';')
    args+=(display-message -p -t "=$n:" "$mark$n" ';' capture-pane -p -t "=$n:")
  done
  if [ "$chain" = 0 ] || ! out="$(tmux -u -L "$sock" "${args[@]}" 2>/dev/null)"; then
    out=""
    for n in "$@"; do
      out="$out$mark$n"$'\n'"$(tmux -u -L "$sock" capture-pane -p -t "=$n:" 2>/dev/null)"$'\n'
    done
  fi
  case "$out" in *belongs*|*Continue,*|*[Ee]xit*|*Continuing*|*admins*|*"Go Back"*|*decline*|*"keep manual"*) ;; *) return 0 ;; esac
  node "$ORG_DIALOG_LIB/org-dialog.mjs" --each "$mark" <<< "$out" 2>/dev/null
  return 0
}
