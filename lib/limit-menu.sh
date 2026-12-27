# lib/limit-menu.sh: the shell half of lib/limit-menu.mjs, which says what the menu is and why Escape. Sourced
# by the two commands that type into a pane, bin/fleet-schedule and bin/fleet-send (the limit resumer's
# `continue` goes through the second).
#   LIMIT_MENU_LIB is the directory this file is in, set by the caller, which has resolved its own symlink.

# limit_menu_away <sock> <session>: 0 when no usage-limit menu is in the way, or not any more; 1 when it stays.
# Its words are looked for in the shell first, so an ordinary pane costs no node.
limit_menu_away() {
  local p; p="$(tmux -L "$1" capture-pane -p -t "$2" 2>/dev/null)"
  case "$p" in *"Stop and wait"*) ;; *) return 0 ;; esac
  command -v node >/dev/null 2>&1 || return 0
  node "$LIMIT_MENU_LIB/limit-menu.mjs" "$1" "$2" >/dev/null 2>&1
}
