#!/bin/bash
# gf-user.sh: the Windows installer's half that runs as the person's Linux user, inside the
# installer's own Ubuntu:
#   wsl.exe -d ghostfleet-ubuntu -u <user> -e bash /mnt/c/.../gf-user.sh <command> [args]
# Like gf-root.sh, every command is idempotent and `gf-user.sh check <command> …` changes nothing.
set -u
umask 022
CHECK=0
if [ "${1:-}" = check ]; then CHECK=1; shift; fi
say() { printf '%s\n' "$*"; }
die() { printf 'gf-user: %s\n' "$*" >&2; exit 2; }
[ -n "${HOME:-}" ] && [ "$HOME" != / ] || die "no home directory (HOME='${HOME:-}'): is this the installer's user?"
# A PATH of our own. WSL appends Windows' PATH to Linux's, and a PC with Node for Windows has an
# `npm` there that is a shell script for Git Bash: on a PATH where /usr/local/bin had no npm yet,
# that is the one bash would find.
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
STATE="$HOME/.local/state/ghostfleet-windows"
FLEET_HOME="$HOME/.local/libexec/ghostfleet"
CONFIG="$HOME/.config/ghostfleet/serve.json"
PORT=8787

# ── Claude Code, by its native installer ──────────────────────────────────────────────────────
# The binary is the pinned one the Windows side downloaded and checked. `claude install <ver>` is
# what Anthropic's own install.sh runs once it has the binary (installer/windows/README.md
# quotes it): it lays ~/.local/bin/claude and the versions directory. From then on Claude Code
# updates itself, like on any other machine, so the check is that it runs, not which version.
claude_ok() { "$HOME/.local/bin/claude" --version >/dev/null 2>&1; }
cmd_claude() {
  local bin="${1:-}" sum="${2:-}" ver="${3:-}"
  if [ "$CHECK" = 1 ]; then claude_ok && exit 0; exit 1; fi
  claude_ok && { say "claude: there ($("$HOME/.local/bin/claude" --version 2>/dev/null))"; return 0; }
  printf '%s' "$ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || die "not a Claude Code version: '$ver'"
  [ -f "$bin" ] || die "no Claude Code binary at $bin"
  local dl="$HOME/.claude/downloads" b
  mkdir -p "$dl"
  b="$dl/claude-$ver-linux-x64"
  cp "$bin" "$b.part" && mv "$b.part" "$b" || die "could not copy the Claude Code binary"
  [ "$(sha256sum "$b" | cut -d' ' -f1)" = "$sum" ] || { rm -f "$b"; die "Claude Code binary does not match its pinned SHA-256"; }
  chmod +x "$b"
  (cd "$dl" && exec "$b" install "$ver" </dev/null) || { rm -f "$b"; die "claude install $ver failed"; }
  rm -f "$b"
  claude_ok || die "claude does not run after installing"
  say "claude: installed ($("$HOME/.local/bin/claude" --version 2>/dev/null))"
}

# ── ghostfleet, from the tarball the .exe carries ─────────────────────────────────────────────
# The .exe is built with this repo packed into it (npm pack, phone client built), so the version
# installed is the commit the .exe was built from, and nothing is downloaded for it. The commit is
# recorded once install.sh has finished, and is what the check compares: every build of one
# package version has the same version string.
#   install.sh runs WITHOUT --yes, and with no terminal. Its required pieces (tmux, jq) are
# already there (gf-root.sh packages), so it installs nothing of its own; with no terminal its
# optional offers are skipped, and --yes would have taken them: Neovim from a `latest` URL and
# the LazyVim starter from git, neither pinned. Without a terminal it lists what it skipped, in
# the log, and installs none of it.
ghostfleet_ok() {
  [ "$(cat "$STATE/installed-commit" 2>/dev/null)" = "$1" ] && [ -x "$HOME/.local/bin/ghostfleet" ] && [ -x "$HOME/.local/bin/fleet-serve" ]
}
cmd_ghostfleet() {
  local tgz="${1:-}" commit="${2:-}"
  printf '%s' "$commit" | grep -Eq '^[0-9a-f]{7,40}$' || die "not a commit: '$commit'"
  if [ "$CHECK" = 1 ]; then ghostfleet_ok "$commit" && exit 0; exit 1; fi
  ghostfleet_ok "$commit" && { say "ghostfleet $commit: there"; return 0; }
  [ -f "$tgz" ] || die "no ghostfleet package at $tgz"
  command -v npm >/dev/null 2>&1 || die "npm is not installed (node comes before this step)"
  mkdir -p "$STATE"
  rm -f "$STATE/installed-commit"
  # From ~, never from inside a checkout (docs/windows.md: `npm exec` in a directory whose
  # package.json declares a ghostfleet bin decides it is already installed).
  cd "$HOME" || die "no home"
  npm exec --yes --package="$tgz" -- ghostfleet --verbose </dev/null || die "the ghostfleet installer (install.sh) failed"
  printf '%s\n' "$commit" > "$STATE/installed-commit"
  ghostfleet_ok "$commit" || die "ghostfleet is not on ~/.local/bin after installing"
  say "ghostfleet $commit: installed"
}

# ── fleet-serve's config ──────────────────────────────────────────────────────────────────────
# Loopback, always: fleet-serve refuses every address but loopback and the tailnet, and in WSL
# the tailnet address belongs to Windows. Windows reaches 127.0.0.1:8787 here through WSL's
# localhost forwarding, and Tailscale Serve on Windows proxies the phone's HTTPS to it.
#   local: rp_id localhost, origin http://localhost:8787 (`init --bind 127.0.0.1`).
#   phone <name>: rp_id <name>.ts.net, origin https://<name>[:port]. One socket is one relying
#     party (fleet-serve's localPlan), so this replaces the localhost door, and this PC opens
#     ghostfleet at the https address from then on, like the phone.
cfg() { jq -r "$1" "$CONFIG" 2>/dev/null; }
valid_dns() { printf '%s' "$1" | grep -Eq '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'; }
origin_for() { if [ "$2" = 443 ]; then printf 'https://%s' "$1"; else printf 'https://%s:%s' "$1" "$2"; fi; }
cmd_serve_local() {
  if [ "$CHECK" = 1 ]; then [ -n "$(cfg '.bind // empty')" ] && exit 0; exit 1; fi
  # A config that already has a bind is left alone: it may be the phone's, set up before.
  [ -n "$(cfg '.bind // empty')" ] && { say "fleet-serve: configured ($(cfg .rp_id))"; return 0; }
  fleet-serve init --bind 127.0.0.1 --port "$PORT" || die "fleet-serve init failed"
}
cmd_serve_phone() {
  local dns="${1:-}" hport="${2:-443}" o
  valid_dns "$dns" || die "not a tailnet name: '$dns'"
  printf '%s' "$hport" | grep -Eq '^[0-9]{2,5}$' || die "not a port: '$hport'"
  o="$(origin_for "$dns" "$hport")"
  local ok=0
  [ "$(cfg .bind)" = 127.0.0.1 ] && [ "$(cfg .rp_id)" = "$dns" ] \
    && [ "$(jq -r --arg o "$o" '(.origins // []) | index($o) != null' "$CONFIG" 2>/dev/null)" = true ] && ok=1
  if [ "$CHECK" = 1 ]; then [ "$ok" = 1 ] && exit 0; exit 1; fi
  [ "$ok" = 1 ] && { say "fleet-serve: already $o"; return 0; }
  fleet-serve init --bind 127.0.0.1 --port "$PORT" --rp-id "$dns" --origin "$o" || die "fleet-serve init failed"
}

# ── the running daemon ────────────────────────────────────────────────────────────────────────
# The keepalive records fleet-serve's pid. A restart is that one pid, after checking it is still
# fleet-serve (a pid file outlives its process, and the number can be somebody else's by now);
# the keepalive starts it again within seconds.
cmd_restart_serve() {
  local pid; pid="$(cat "$STATE/fleet-serve.pid" 2>/dev/null)"
  if [ -n "$pid" ] && tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q 'fleet-serve'; then
    kill -TERM "$pid" && say "fleet-serve ($pid): restarting"
  else
    say "fleet-serve: not running here; the keepalive starts it"
  fi
}

# ── a one-time enrolment ──────────────────────────────────────────────────────────────────────
# Prints what `fleet-serve enroll` prints. A client that is already enrolled gets another
# passkey (--add): running the installer again for a second phone is that.
cmd_enroll() {
  local id="${1:-}"
  printf '%s' "$id" | grep -Eq '^[A-Za-z0-9._-]{1,32}$' || die "not a client id: '$id'"
  if jq -e --arg id "$id" '.clients // [] | any(.id == $id and (.revoked | not))' "$CONFIG" >/dev/null 2>&1; then
    fleet-serve enroll "$id" --add
  else
    fleet-serve enroll "$id"
  fi
}

# Whether a client holds a live passkey for one address: the rows `fleet-serve clients` prints
# from, read for the one thing its table does not show, which address each passkey is for. A PC
# that chose "Not now" first has a passkey for localhost, and that one does not sign it in at the
# tailnet address, so it must not count as the PC being enrolled there. Exit 0 yes, 1 no.
cmd_has_passkey() {
  local id="${1:-}" rp="${2:-}"
  printf '%s' "$id" | grep -Eq '^[A-Za-z0-9._-]{1,32}$' || die "not a client id: '$id'"
  [ -n "$rp" ] || die "has-passkey needs the address the passkey is for"
  jq -e --arg id "$id" --arg rp "$rp" \
    '.clients // [] | any(.id == $id and (.revoked | not) and (.creds // [] | any(.rp_id == $rp)))' \
    "$CONFIG" >/dev/null 2>&1 && exit 0
  exit 1
}

# The phone's pairing QR, for the setup window to draw: pair-qr.mjs, beside this script, run on
# the installed runtime's own lib/ and fleet-serve's config, so the window's QR is the one
# `fleet-serve enroll --qr` would print. One line of JSON; exit 3 when there is no address a
# phone can open (pair-qr.mjs says which).
cmd_pair_qr() {
  local code="${1:-}"
  printf '%s' "$code" | grep -Eq '^[A-Z0-9]{5}-?[A-Z0-9]{5}$' || die "not a one-time code: '$code'"
  [ -f "$FLEET_HOME/lib/pair-qr.mjs" ] || die "this ghostfleet has no lib/pair-qr.mjs"
  exec node "$(dirname "$0")/pair-qr.mjs" "$FLEET_HOME/lib" "$CONFIG" "$code"
}

# The link setup opens this PC's own browser at: the address it names, with this PC's code in the
# fragment, built by the installed runtime's pairLink() (pair-qr.mjs). One line of JSON.
cmd_pair_link() {
  local code="${1:-}" url="${2:-}"
  printf '%s' "$code" | grep -Eq '^[A-Z0-9]{5}-?[A-Z0-9]{5}$' || die "not a one-time code"
  printf '%s' "$url" | grep -Eq '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$' || die "not an address: '$url'"
  [ -f "$FLEET_HOME/lib/pair-qr.mjs" ] || die "this ghostfleet has no lib/pair-qr.mjs"
  exec node "$(dirname "$0")/pair-qr.mjs" "$FLEET_HOME/lib" "$CONFIG" "$code" "$url"
}

# ── leaving ───────────────────────────────────────────────────────────────────────────────────
# What the uninstaller takes out as this user: ghostfleet's runtime and the commands that point
# into it, and every place install.sh wired it into Claude Code. Claude Code stays, so it must not
# be left calling hooks that are gone: each would fail on every tool call. The person's projects,
# ghosts and fleet-serve's config (~/.config/ghostfleet: enrolled devices, the audit) stay too, so
# installing again picks up where it was.
# readlink -f answers with the canonical path, so it is held against the canonical runtime too: a
# home reached through a symlink (/home -> /data/home) never matched the runtime as $HOME spells
# it, and every link was judged somebody else's and left behind, pointing at nothing.
points_into_runtime() {
  local t real; t="$(readlink -f "$1" 2>/dev/null)" || return 1
  real="$(cd "$HOME" 2>/dev/null && pwd -P)/.local/libexec/ghostfleet"
  case "$t" in "$FLEET_HOME"/*|"$real"/*) return 0 ;; esac; return 1
}
unwire_profile() {
  local d="$1" s="$1/settings.json" t
  if [ -f "$s" ] && command -v jq >/dev/null 2>&1; then
    cp "$s" "$s.bak.$(date +%Y%m%d%H%M%S)"
    t="$(mktemp)" || return 1
    # Every hook command that runs a file from the runtime goes; a matcher group left with no
    # hooks goes, and an event left with no groups goes. Everything else stays as it was.
    jq --arg h "$FLEET_HOME/" '
      if .hooks then
        .hooks |= (with_entries(.value |= (map(.hooks |= map(select((.command // "") | startswith($h) | not)))
                                            | map(select((.hooks // []) | length > 0))))
                   | with_entries(select(.value | length > 0)))
        | (if .hooks == {} then del(.hooks) else . end)
      else . end' "$s" > "$t" && cat "$t" > "$s"
    rm -f "$t"
  fi
  [ -L "$d/skills/ghostfleet-orchestrate" ] && points_into_runtime "$d/skills/ghostfleet-orchestrate" && rm -f "$d/skills/ghostfleet-orchestrate"
  if [ -x "$HOME/.local/bin/claude" ]; then
    CLAUDE_CONFIG_DIR="$d" "$HOME/.local/bin/claude" mcp remove -s user ghostfleet >/dev/null 2>&1 || true
  fi
}
cmd_remove() {
  if [ "$CHECK" = 1 ]; then [ ! -e "$FLEET_HOME" ] && exit 0; exit 1; fi
  # The Claude Code mod first, while the runtime that removes it is still there.
  [ -x "$FLEET_HOME/bin/fleet-mod" ] && "$FLEET_HOME/bin/fleet-mod" uninstall >/dev/null 2>&1
  local d f
  for d in "$HOME/.claude" "$HOME"/.claude-*; do [ -d "$d" ] && unwire_profile "$d"; done
  for f in "$HOME/.local/bin"/*; do [ -L "$f" ] && points_into_runtime "$f" && rm -f "$f"; done
  case "$FLEET_HOME" in "$HOME"/.local/libexec/ghostfleet) rm -rf "$FLEET_HOME" ;; esac
  case "$STATE" in "$HOME"/.local/state/ghostfleet-windows) rm -rf "$STATE" ;; esac
  say "removed: ghostfleet's runtime, its commands, and its hooks and MCP entry in Claude Code"
}

[ "${GF_SOURCE_ONLY:-}" = 1 ] && return 0 2>/dev/null
cmd="${1:-}"; shift || true
case "$cmd" in
  claude)         cmd_claude "$@" ;;
  ghostfleet)     cmd_ghostfleet "$@" ;;
  serve-local)    cmd_serve_local "$@" ;;
  serve-phone)    cmd_serve_phone "$@" ;;
  restart-serve)  cmd_restart_serve "$@" ;;
  enroll)         cmd_enroll "$@" ;;
  has-passkey)    cmd_has_passkey "$@" ;;
  pair-qr)        cmd_pair_qr "$@" ;;
  pair-link)      cmd_pair_link "$@" ;;
  remove)         cmd_remove "$@" ;;
  *) die "usage: gf-user.sh [check] claude <bin> <sha256> <ver>|ghostfleet <tgz> <commit>|serve-local|serve-phone <dns> [port]|restart-serve|enroll <id>|has-passkey <id> <rp_id>|pair-qr <code>|pair-link <code> <address>|remove" ;;
esac
