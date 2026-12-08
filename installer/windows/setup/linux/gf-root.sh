#!/bin/bash
# gf-root.sh: the Windows installer's root half, run inside the installer's own Ubuntu as
#   wsl.exe -d ghostfleet-ubuntu -u root -e bash /mnt/c/.../gf-root.sh <command> [args]
#
# Every command is idempotent, and has a check form that changes nothing:
#   gf-root.sh check <command> [args]   exit 0 when it is already in place, 1 when it is not
# The Windows side (Engine.psm1) runs the check first, the command only when the check says no,
# and the check again afterwards: what decides that a step is done is the state it left, never
# the command's own exit status.
#
# Files are written under $GF_ROOT (empty = /), so the suite runs the file edits against a
# temporary tree. Commands that change the system itself (useradd, apt-get) are not reached
# by that, and are kept to one line each.
set -u
umask 022
R="${GF_ROOT:-}"
CHECK=0
if [ "${1:-}" = check ]; then CHECK=1; shift; fi
say() { printf '%s\n' "$*"; }
die() { printf 'gf-root: %s\n' "$*" >&2; exit 2; }

# A Linux user name the installer will make or reuse. The Windows side derives it from the
# Windows account name; this is the second check of it, because the name reaches useradd.
valid_user() { printf '%s' "$1" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$'; }

# ── /etc/wsl-distribution.conf: the first-launch prompt ───────────────────────────────────────
# Ubuntu's WSL image asks for a user name and password the first time it is opened from a
# terminal ([oobe] command = /usr/lib/wsl/wsl-setup). The installer has already made the user
# and set it as the default, so that prompt would make a SECOND account, and the distro would
# then open as whichever one WSL picked. The command line is commented out with a marker, and
# nothing else in the file changes.
OOBE_MARK='# ghostfleet-setup: the user is made by the installer; '
oobe_on() { [ -f "$R/etc/wsl-distribution.conf" ] && grep -Eq '^[[:space:]]*command[[:space:]]*=' "$R/etc/wsl-distribution.conf"; }
cmd_oobe() {
  if [ "$CHECK" = 1 ]; then oobe_on && exit 1; exit 0; fi
  oobe_on || return 0
  local f="$R/etc/wsl-distribution.conf" t
  t="$(mktemp)" || die "no temp file"
  sed -E "s|^([[:space:]]*command[[:space:]]*=.*)$|${OOBE_MARK}\\1|" "$f" > "$t" && cat "$t" > "$f"
  rm -f "$t"
  oobe_on && die "the first-launch prompt is still on in /etc/wsl-distribution.conf"
  say "first-launch prompt off"
}

# ── /etc/wsl.conf: one key in one section, everything else kept ───────────────────────────────
# ini_get FILE SECTION KEY  -> the value, or nothing
ini_get() {
  [ -f "$1" ] || return 0
  awk -v s="$2" -v k="$3" '
    /^[[:space:]]*\[/ { sec=$0; gsub(/^[[:space:]]*\[|\][[:space:]]*$/, "", sec); next }
    sec==s {
      line=$0; sub(/^[[:space:]]+/, "", line)
      if (line ~ /^[#;]/) next
      n=index(line, "="); if (!n) next
      key=substr(line, 1, n-1); sub(/[[:space:]]+$/, "", key)
      if (key==k) { v=substr(line, n+1); sub(/^[[:space:]]+/, "", v); sub(/[[:space:]]+$/, "", v); val=v }
    }
    END { if (val != "") print val }' "$1"
}
# ini_set FILE SECTION KEY VALUE: replace the key where it is, add it to its section, or add the
# section. Comments, other keys and other sections are left as they were.
ini_set() {
  local f="$1" s="$2" k="$3" v="$4" t
  [ -f "$f" ] || : > "$f"
  t="$(mktemp)" || die "no temp file"
  awk -v s="$s" -v k="$k" -v v="$v" '
    function flush() { if (insec && !done) { print k "=" v; done=1 } }
    /^[[:space:]]*\[/ {
      flush()
      sec=$0; gsub(/^[[:space:]]*\[|\][[:space:]]*$/, "", sec); insec=(sec==s)
      if (insec) seen=1
      print; next
    }
    insec {
      line=$0; sub(/^[[:space:]]+/, "", line)
      n=index(line, "=")
      if (line !~ /^[#;]/ && n) {
        key=substr(line, 1, n-1); sub(/[[:space:]]+$/, "", key)
        if (key==k) { if (!done) { print k "=" v; done=1 }; next }
      }
    }
    { print }
    END { flush(); if (!seen) { print ""; print "[" s "]"; print k "=" v } }' "$f" > "$t" && cat "$t" > "$f"
  rm -f "$t"
}
# The settings the installer needs, each read back after it is written:
#   [user] default   the account WSL opens as. `wsl --manage --set-default-user` is the fix the
#                    Windows side reaches for first (docs/windows.md: on a distro that came up as
#                    root, this file alone did not take); this line is the same answer for a WSL
#                    too old to have --manage, and the two never disagree.
#   [interop]        Windows programs started from Linux: a ghost's screen tools start Windows
#                    PowerShell this way, so it is asserted on rather than left to the default.
#   [boot] systemd   left as the image has it (Ubuntu's is true). Nothing here needs it, and a
#                    change to it would be a change to the person's Linux for no reason.
wslconf_ok() {
  local f="$R/etc/wsl.conf"
  [ "$(ini_get "$f" user default)" = "$1" ] \
    && [ "$(ini_get "$f" interop enabled)" = true ] \
    && [ "$(ini_get "$f" interop appendWindowsPath)" = true ]
}
cmd_wslconf() {
  local u="${1:-}"; valid_user "$u" || die "not a valid user name: '$u'"
  if [ "$CHECK" = 1 ]; then wslconf_ok "$u" && exit 0; exit 1; fi
  local f="$R/etc/wsl.conf"
  mkdir -p "$R/etc"
  ini_set "$f" user default "$u"
  ini_set "$f" interop enabled true
  ini_set "$f" interop appendWindowsPath true
  wslconf_ok "$u" || die "/etc/wsl.conf did not take the settings"
  say "wsl.conf: default user $u, interop on"
}

# ── binfmt: Windows programs from Linux, with systemd on ──────────────────────────────────────
# WSL runs a Windows .exe through a binfmt_misc entry it registers at boot. With systemd on,
# systemd-binfmt.service re-reads /etc/binfmt.d and /usr/lib/binfmt.d at boot and could drop an
# entry it was not told about, and then every .exe answers "Exec format error". Newer WSL guards
# against that itself; this file makes it hold on the ones that do not, and is what WSL's own
# docs give for it. Registered with the same flags WSL uses.
BINFMT_LINE=':WSLInterop:M::MZ::/init:PF'
cmd_binfmt() {
  local f="$R/etc/binfmt.d/WSLInterop.conf"
  if [ "$CHECK" = 1 ]; then [ "$(cat "$f" 2>/dev/null)" = "$BINFMT_LINE" ] && exit 0; exit 1; fi
  mkdir -p "$R/etc/binfmt.d"
  printf '%s\n' "$BINFMT_LINE" > "$f"
  say "binfmt: WSLInterop kept under systemd"
}

# ── the user ──────────────────────────────────────────────────────────────────────────────────
# Made by the installer, so the first launch never asks and never makes another (see oobe).
# UID 1000 when it is free: the image's /etc/wsl-distribution.conf says defaultUid = 1000, and
# WSL's stored default is 1000 too. docs/windows.md is the record of what happens when the
# account a person uses is NOT 1000 (getpwuid(1000) failed, a root prompt), so the one case that
# can never be reached here is the one that page is about.
#   No password, and no sudo rule: nothing the installer does inside needs sudo (this script
# runs as root through wsl.exe -u root), and an agent working as this user gets no root it was
# not given. In the sudo group, so that a password set later (from Windows: wsl -u root passwd)
# is all it takes.
user_uid() { awk -F: -v u="$1" '$1==u { print $3 }' "$R/etc/passwd" 2>/dev/null; }
cmd_user() {
  local u="${1:-}"; valid_user "$u" || die "not a valid user name: '$u'"
  local uid; uid="$(user_uid "$u")"
  if [ -n "$uid" ] && [ "$uid" -lt 1000 ]; then
    # A system account by that name (www-data, syslog …): the Windows side picks another name.
    printf 'gf-root: %s is a system account here (uid %s)\n' "$u" "$uid" >&2; exit 3
  fi
  if [ "$CHECK" = 1 ]; then [ -n "$uid" ] && [ -d "$R/home/$u" ] && exit 0; exit 1; fi
  if [ -z "$uid" ]; then
    if [ -z "$(awk -F: '$3==1000' "$R/etc/passwd")" ]; then
      useradd -m -s /bin/bash -u 1000 -G sudo "$u" || die "useradd $u failed"
    else
      useradd -m -s /bin/bash -G sudo "$u" || die "useradd $u failed"
    fi
  fi
  [ -d "$R/home/$u" ] || { mkdir -p "$R/home/$u" && cp -rT /etc/skel "$R/home/$u" 2>/dev/null; chown -R "$u:$u" "$R/home/$u"; }
  say "user $u: uid $(user_uid "$u")"
}

# ── packages ──────────────────────────────────────────────────────────────────────────────────
# From Ubuntu's archive, which apt checks against Ubuntu's signing keys: these are the one set
# of downloads the installer does not pin by hash itself (installer/windows/pins.json says
# what it does pin). node is NOT here: 24.04's apt node is 18, and it comes pinned below.
#   A fresh distro with systemd on starts apt's daily timers within its first minutes, and they
# hold the dpkg lock: DPkg::Lock::Timeout waits for it instead of failing on it.
PKGS="git curl tmux jq ca-certificates xz-utils procps"
missing_pkgs() {
  local p out=""
  for p in $PKGS; do
    dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' || out="$out $p"
  done
  printf '%s' "${out# }"
}
cmd_packages() {
  local miss; miss="$(missing_pkgs)"
  if [ "$CHECK" = 1 ]; then [ -z "$miss" ] && exit 0; exit 1; fi
  [ -z "$miss" ] && { say "packages: all there"; return 0; }
  export DEBIAN_FRONTEND=noninteractive
  local apt=(apt-get -o DPkg::Lock::Timeout=600 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
  "${apt[@]}" update || die "apt-get update failed (is the internet reachable from WSL?)"
  # shellcheck disable=SC2086
  "${apt[@]}" install -y --no-install-recommends $miss || die "apt-get install failed: $miss"
  miss="$(missing_pkgs)"; [ -z "$miss" ] || die "still missing after install: $miss"
  say "packages: installed"
}

# ── node, from the pinned tarball ─────────────────────────────────────────────────────────────
NODE_DIR="$R/usr/local/lib/nodejs"
node_ok() { [ "$("$R/usr/local/bin/node" --version 2>/dev/null)" = "v$1" ]; }
cmd_node() {
  local tar="${1:-}" sum="${2:-}" ver="${3:-}"
  printf '%s' "$ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || die "not a node version: '$ver'"
  if [ "$CHECK" = 1 ]; then node_ok "$ver" && exit 0; exit 1; fi
  node_ok "$ver" && { say "node v$ver: there"; return 0; }
  [ -f "$tar" ] || die "no node tarball at $tar"
  # Checked again here, on the bytes Linux reads: the Windows side checked the file it wrote,
  # and this is the copy that gets unpacked.
  [ "$(sha256sum "$tar" | cut -d' ' -f1)" = "$sum" ] || die "node tarball does not match its pinned SHA-256"
  local dest="$NODE_DIR/node-v$ver-linux-x64" tmp
  mkdir -p "$NODE_DIR"
  tmp="$(mktemp -d "$NODE_DIR/.unpack.XXXXXX")" || die "no temp dir"
  tar -xJf "$tar" -C "$tmp" || { rm -rf "$tmp"; die "could not unpack node"; }
  rm -rf "$dest"; mv "$tmp/node-v$ver-linux-x64" "$dest" && rm -rf "$tmp"
  local b
  for b in node npm npx corepack; do ln -sfn "$dest/bin/$b" "$R/usr/local/bin/$b"; done
  node_ok "$ver" || die "node v$ver does not run after unpacking"
  say "node v$ver: installed"
}

# ── the keepalive, and the tailscale shim ─────────────────────────────────────────────────────
GFW="$R/usr/local/lib/ghostfleet-windows"
cmd_keepalive() {
  local src="${1:-}"
  # Compared after the same tr the install does, or a source that carried a CR would never match
  # the copy made from it, and the step would run again on every pass.
  if [ "$CHECK" = 1 ]; then [ -x "$GFW/keepalive" ] && tr -d '\r' < "$src" | cmp -s - "$GFW/keepalive" && exit 0; exit 1; fi
  [ -f "$src" ] || die "no keepalive at $src"
  mkdir -p "$GFW"
  # Through tr: the file came from the C: drive, and a CR that got into it would stop bash.
  tr -d '\r' < "$src" > "$GFW/keepalive.new" && chmod 755 "$GFW/keepalive.new" && mv "$GFW/keepalive.new" "$GFW/keepalive"
  say "keepalive: installed"
}
# fleet-serve asserts that Tailscale Funnel is off by asking `tailscale serve status --json`,
# and reports UNVERIFIED when there is no tailscale to ask. Tailscale is on Windows here, so
# this hands the question to Windows' tailscale.exe. Only where no Linux tailscale is installed;
# marked, so the uninstaller removes it and nothing else.
SHIM_MARK='# ghostfleet-setup: hands tailscale to Windows'
TS_EXE='/mnt/c/Program Files/Tailscale/tailscale.exe'
cmd_tailscale_shim() {
  local f="$R/usr/local/bin/tailscale"
  if [ "$CHECK" = 1 ]; then grep -qF "$SHIM_MARK" "$f" 2>/dev/null && exit 0; [ -e "$R/usr/bin/tailscale" ] && exit 0; exit 1; fi
  [ -e "$R/usr/bin/tailscale" ] && { say "tailscale: a Linux one is installed, left alone"; return 0; }
  if [ -e "$f" ] && ! grep -qF "$SHIM_MARK" "$f"; then say "tailscale: $f is somebody else's, left alone"; return 0; fi
  mkdir -p "$R/usr/local/bin"
  printf '#!/bin/sh\n%s\nexec "%s" "$@"\n' "$SHIM_MARK" "$TS_EXE" > "$f" && chmod 755 "$f"
  say "tailscale: shim to Windows' tailscale.exe"
}

# ── leaving ───────────────────────────────────────────────────────────────────────────────────
# What the uninstaller takes out as root: the keepalive and the shim, and only those. Node, the
# packages, the user, wsl.conf and the first-launch change stay: the Ubuntu stays, with whatever
# else came to use them.
cmd_remove() {
  if [ "$CHECK" = 1 ]; then [ ! -e "$GFW" ] && ! grep -qF "$SHIM_MARK" "$R/usr/local/bin/tailscale" 2>/dev/null && exit 0; exit 1; fi
  rm -rf "$R/usr/local/lib/ghostfleet-windows"
  grep -qF "$SHIM_MARK" "$R/usr/local/bin/tailscale" 2>/dev/null && rm -f "$R/usr/local/bin/tailscale"
  say "removed: keepalive, tailscale shim"
}

[ "${GF_SOURCE_ONLY:-}" = 1 ] && return 0 2>/dev/null
cmd="${1:-}"; shift || true
case "$cmd" in
  oobe)            cmd_oobe "$@" ;;
  wslconf)         cmd_wslconf "$@" ;;
  binfmt)          cmd_binfmt "$@" ;;
  user)            cmd_user "$@" ;;
  packages)        cmd_packages "$@" ;;
  node)            cmd_node "$@" ;;
  keepalive)       cmd_keepalive "$@" ;;
  tailscale-shim)  cmd_tailscale_shim "$@" ;;
  remove)          cmd_remove "$@" ;;
  *) die "usage: gf-root.sh [check] oobe|wslconf <user>|binfmt|user <user>|packages|node <tar> <sha256> <ver>|keepalive <src>|tailscale-shim|remove" ;;
esac
