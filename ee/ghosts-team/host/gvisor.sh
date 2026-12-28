#!/bin/sh
# ee/ghosts-team/host/gvisor.sh install | status | remove | end <gfc-container>...
# Under the ghostfleet Team License (ee/LICENSE).
#
# The sandbox every person's space runs in: gVisor, one pinned version, under a runtime name of our
# own in /etc/docker/daemon.json. The name is ours (provisioner/spec.mjs RUNTIME) and not `runsc`,
# because the line carries more than a path: a space started on somebody else's plain `runsc` would
# lack the brake below and look the same. A Docker without the name refuses to start a space.
#
# THE BRAKE is gVisor's own queue at a space's network card: 4 MB/s out, after 8 MB at once. The
# firewall's limit (ghostfleet-team.nft) is a wall and not a brake: it drops, and a connection whose
# packets are dropped by the thousand does not slow down in gVisor, it stops for good (measured: an
# upload sent 76 MB in a second and nothing in the next 25; a plain container settled at the limit).
# So the queue holds a space well under the wall, and the wall is for a queue that is not there.
#
# NO FOLDER OF THE MACHINE IN gVisor'S OWN HANDS: --directfs=false. By default gVisor opens a space's files itself:
# it holds the folders they are in (677 in one that had read 3000 files), from which it can open whatever else is
# there, and has the right to pass over their owners. With this a second process of its own does that and hands over
# single files, already open; gVisor holds no folder and has no such right. A published way out of gVisor went
# through one of those folders; the release here has the repairs, but a way round one of them was reported too.
#   It costs time where there are many files, and --file-access-mounts=exclusive wins most of that back: gVisor
# remembers what it was told instead of asking again (8190 files put in place by npm: 6 s by default, 14 s without
# the folders, 8 s with both). So nobody may change a space's files from outside while it runs: it goes on with what it
# remembers, and what it then appends lands in the middle of the other's text (seen). And nobody does: the
# provisioner does it before the first start, disk.sh with every space stopped. What a program writes is on the disk
# at once all the same (seen: gVisor killed in the middle of it, and no line was lost).
#
# Docker reads a new runtime on a reload, so nothing that runs is restarted. Run as root.
#
# A SPACE WHOSE gVisor HANGS cannot be ended by Docker: gVisor's own `runsc kill` waits for ever and holds the
# container's lock (seen for eight minutes, with only the programs under gVisor stopped). Root ends the process
# itself. `end` does it by hand; ghostfleet-end.timer does it every minute for the names the provisioner leaves
# in its file `stuck`, three times an hour for each and no more: what hangs again at once needs a person.
#   The provisioner is not root, so what it wrote is only a word: a name counts when it has our form, is a
# container with our label, and Docker gives no answer about it, twice, now. A list can be old: a release from
# before it leaves it as it was, and a space that is well must not be ended for that. The unit runs a copy of this file outside the releases, as the disk's does, and
# what was done goes to a log of root's own, `<seconds> <container> ended|failed|gave-up|refused`.
set -eu
VERSION=20261226.0
SHA_aarch64=e865fe30caf5ac5cf4d3a132c0202146f571e8f0419551053fc92ab18f40b8d57495de6098c013e1909c54939863ab8fe1a9b2b1f6ca456529f99dceb91781e8
SHA_x86_64=931dbcbdd7ec8f9d1da8560add77c9ad96aed98e089d8931d7d058e084aaf77cf2e492bdd156b5e809c9eae29fea231fca26947f013f38540f2023f619997e7b
NAME=ghostfleet-space
RATE=4000000 BURST=8000000
ROOT=${GHOSTFLEET_GVISOR_DIR:-/usr/local/lib/ghostfleet/gvisor}
DAEMON=${GHOSTFLEET_DOCKER_CONFIG:-/etc/docker/daemon.json}
URL=${GHOSTFLEET_GVISOR_URL:-https://storage.googleapis.com/gvisor/releases/release}
NODE=${NODE:-node}
UNITS=${GHOSTFLEET_UNITS:-/etc/systemd/system}
KEEP=${GHOSTFLEET_LIB:-/usr/local/lib/ghostfleet}/gvisor.sh
STUCK=${GHOSTFLEET_STUCK:-/var/lib/ghostfleet-prov/stuck}
LOG=${GHOSTFLEET_END_LOG:-/var/lib/ghostfleet-end/log}
self=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/gvisor.sh
bin="$ROOT/$VERSION/runsc"

die() { echo "gvisor.sh: $*" >&2; exit 1; }
systemd() { command -v systemctl >/dev/null 2>&1 && [ -d "${GHOSTFLEET_SYSTEMD:-/run/systemd/system}" ]; }
# One key of daemon.json, set or taken out, and every other left as it is. Written beside it and
# moved over, so Docker never reads half a file.
#   TAKING OUT THE LAST ONE IS TWO STEPS. On a reload Docker leaves alone what the file does not name: with
# "runtimes" gone from it, ours stayed, and `remove` gave up with the sandbox still there. So `drop` leaves
# an empty list, Docker reads that, and `tidy` takes the empty list away.
edit() {
  "$NODE" -e '
    const fs = require("fs"), [f, how, name, path, ...args] = process.argv.slice(1);
    let c = {}; try { c = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { if (e.code !== "ENOENT") { console.error(`gvisor.sh: ${f} is not JSON; nothing was changed`); process.exit(1); } }
    const was = JSON.stringify(c), r = { ...(c.runtimes || {}) };
    if (how === "set" || how === "look") r[name] = { path, runtimeArgs: args }; else delete r[name];
    if (how === "tidy" && !Object.keys(r).length) delete c.runtimes;
    else if (how === "set" || how === "look" || c.runtimes || path === "known") c.runtimes = r;
    if (JSON.stringify(c) === was) { console.log("same"); process.exit(0); }
    if (how === "look") { console.log("other"); process.exit(0); }
    fs.mkdirSync(require("path").dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.tmp`, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o644 }); fs.renameSync(`${f}.tmp`, f);
    console.log("changed");' "$DAEMON" "$@"
}
line() { edit "$1" "$NAME" "$bin" --directfs=false --file-access-mounts=exclusive --qdisc=tbf "--qdisc-tbf-rate=$RATE" "--qdisc-tbf-burst=$BURST"; }
known() { docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q "\"$NAME\""; }
reload() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet docker 2>/dev/null; then systemctl reload docker
  elif [ -f /var/run/docker.pid ]; then kill -HUP "$(cat /var/run/docker.pid)"
  else echo "gvisor.sh: Docker is not running; it reads $DAEMON when it starts"; return 0; fi
  i=0; while [ $i -lt 20 ]; do [ "$1" = in ] && known && return 0; [ "$1" = out ] && ! known && return 0; sleep 0.5; i=$((i + 1)); done
  die "Docker was told to read $DAEMON again and does not show the change; see: journalctl -u docker"
}

named() { case "$1" in *[!a-z0-9-]*) return 1 ;; gfc-?*) return 0 ;; *) return 1 ;; esac; }
ours() { timeout 20 docker ps "$@" --no-trunc --filter label=ghostfleet.team=1 --format '{{.Names}} {{.ID}}'; }
log() {
  mkdir -p "$(dirname "$LOG")"; [ -f "$LOG" ] || : > "$LOG"
  awk -v from=$((now - 2592000)) '$1 >= from' "$LOG" > "$LOG.tmp"; echo "$now $1 $2" >> "$LOG.tmp"; mv "$LOG.tmp" "$LOG"
}
# How often the last <seconds> saw <name> with one of <words>.
seen() { [ -f "$LOG" ] || { echo 0; return; }; awk -v from=$((now - $1)) -v n="$2" -v w=" $3 " '$1 > from && $2 == n && index(w, " " $3 " ") { c++ } END { print c + 0 }' "$LOG"; }
answers() { timeout 5 docker inspect "$1" >/dev/null 2>&1; }
# Ends the sandbox of one container of ours that is up, and says whether it is gone.
finish() {
  id=$(ours | awk -v n="$1" '$1 == n { print $2 }'); [ -n "$id" ] || return 2
  pids=$(pgrep -f "^runsc-sandbox .*$id") || pids=""
  [ -z "$pids" ] || kill -9 $pids
  i=0; while [ $i -lt 10 ]; do ours | grep "^$1 " >/dev/null || { log "$1" ended; return 0; }; sleep 1; i=$((i + 1)); done
  log "$1" failed; return 1
}

case "${1:-}" in
  install)
    [ "$(id -u)" = 0 ] || die "install needs root"
    case "$(uname -m)" in aarch64|arm64) arch=aarch64; want=$SHA_aarch64 ;; x86_64|amd64) arch=x86_64; want=$SHA_x86_64 ;; *) die "no gVisor for $(uname -m)" ;; esac
    if [ ! -x "$bin" ]; then
      # Beside its place and not in /tmp, which hardened machines mount noexec: `[ -x ]` says no there,
      # to root too, and a good download was called one without runsc.
      mkdir -p "$ROOT"; tmp=$(mktemp -d "$ROOT/.new.XXXXXX"); trap 'rm -rf "$tmp"' EXIT
      curl -fsSL -o "$tmp/gvisor.tar.bz2" "$URL/$VERSION/$arch/gvisor.tar.bz2" || die "could not download gVisor $VERSION"
      echo "$want  $tmp/gvisor.tar.bz2" | sha512sum -c - >/dev/null 2>&1 || die "the gVisor that arrived is not the one this release was tested with; nothing was installed"
      mkdir -p "$tmp/new"
      tar -xjf "$tmp/gvisor.tar.bz2" -C "$tmp/new" || die "could not unpack gVisor (is bzip2 installed?)"
      [ -x "$tmp/new/runsc" ] || die "the download holds no runsc"
      chown -R 0:0 "$tmp/new"; chmod -R go-w "$tmp/new"; chmod 0755 "$tmp/new"
      rm -rf "$ROOT/$VERSION"; mv "$tmp/new" "$ROOT/$VERSION"
    fi
    how=$(line set)
    if [ "$how" = changed ] || ! known; then reload in; fi
    [ "$self" = "$KEEP" ] || { mkdir -p "$(dirname "$KEEP")"; cp "$self" "$KEEP.tmp"; chown 0:0 "$KEEP.tmp"; chmod 0755 "$KEEP.tmp"; mv "$KEEP.tmp" "$KEEP"; }
    if systemd; then
      # DAC_OVERRIDE is to look into the provisioner's own folder, and all it can write is made read-only by
      # ProtectSystem. The narrower DAC_READ_SEARCH is not in a box without --privileged (host/box.sh args),
      # and a unit that asks for one its box has not simply goes without: it saw no list, and said nothing.
      cat > "$UNITS/ghostfleet-end.service" <<UNIT
[Unit]
Description=ghostfleet: ends a space whose sandbox is dead
After=docker.service
[Service]
Type=oneshot
ExecStart=$KEEP end-stuck
TimeoutStartSec=300
StateDirectory=ghostfleet-end
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
CapabilityBoundingSet=CAP_KILL CAP_DAC_OVERRIDE
RestrictAddressFamilies=AF_UNIX
UNIT
      cat > "$UNITS/ghostfleet-end.timer" <<UNIT
[Unit]
Description=ghostfleet: looks every minute for a space whose sandbox is dead
[Timer]
OnBootSec=60
OnUnitInactiveSec=60
AccuracySec=5
[Install]
WantedBy=timers.target
UNIT
      systemctl daemon-reload; systemctl enable --now ghostfleet-end.timer >/dev/null 2>&1 || die "could not start ghostfleet-end.timer"
      # Once at once: what keeps it from working is said to who installs it, and not to nobody every minute.
      systemctl start ghostfleet-end.service || die "ghostfleet-end.service does not work here: $(systemctl show -p StatusErrno -p Result ghostfleet-end.service | tr '\n' ' '); see journalctl -u ghostfleet-end"
    else echo "gvisor.sh: no systemd here: run \`$KEEP end-stuck\` every minute yourself, or a space that hangs waits for a person"; fi
    echo "gvisor.sh: Docker has the runtime $NAME (gVisor $VERSION, $((RATE / 1000000)) MB/s out for each space)"
    ;;
  status)
    [ -x "$bin" ] || { echo "gvisor.sh: gVisor $VERSION is not installed, so no space can start" >&2; exit 3; }
    known || { echo "gvisor.sh: Docker does not know the runtime $NAME, so no space can start" >&2; exit 3; }
    # What an installer asks before it leaves this alone. So it also says no to what an older release left: the
    # line in Docker's file, and the copy that runs as root, which nothing else would ever renew.
    [ "$(line look)" = same ] || { echo "gvisor.sh: the line of $NAME in $DAEMON is not this release's; run install" >&2; exit 3; }
    [ "$self" = "$KEEP" ] || cmp -s "$self" "$KEEP" || { echo "gvisor.sh: $KEEP is not this release's; run install" >&2; exit 3; }
    ! systemd || systemctl is-active --quiet ghostfleet-end.timer || { echo "gvisor.sh: ghostfleet-end.timer does not run, so a space that hangs waits for a person" >&2; exit 3; }
    ! systemd || ! systemctl is-failed --quiet ghostfleet-end.service || { echo "gvisor.sh: ghostfleet-end.service fails, so a space that hangs waits for a person; see journalctl -u ghostfleet-end" >&2; exit 3; }
    echo "gvisor.sh: $NAME is gVisor $VERSION"
    ;;
  remove)
    [ "$(id -u)" = 0 ] || die "remove needs root"
    k=""; ! known || k=known
    [ "$(edit drop "$NAME" "$k")$k" = same ] || reload out
    edit tidy "$NAME" >/dev/null
    if systemd; then
      systemctl disable --now ghostfleet-end.timer >/dev/null 2>&1 || :
      rm -f "$UNITS/ghostfleet-end.timer" "$UNITS/ghostfleet-end.service"; systemctl daemon-reload
    fi
    rm -rf "$ROOT"; rm -f "$KEEP"; rmdir "$(dirname "$KEEP")" 2>/dev/null || :
    echo "gvisor.sh: the runtime $NAME is gone; a space that runs keeps running and cannot start again"
    ;;
  end)
    [ "$(id -u)" = 0 ] || die "end needs root"
    shift; [ $# -gt 0 ] || die "end <gfc-container>..."
    for n in "$@"; do named "$n" || die "not the name of a space: gfc-<id>"; done
    now=$(date +%s); bad=0
    for n in "$@"; do
      r=0; finish "$n" || r=$?
      case $r in 0) echo "gvisor.sh: ended the sandbox of $n; the provisioner starts it again within a minute" ;;
        2) echo "gvisor.sh: no space of that name is up: $n" >&2; bad=1 ;; *) echo "gvisor.sh: $n is still up" >&2; bad=1 ;; esac
    done
    exit $bad ;;
  end-stuck)
    # What ghostfleet-end.timer runs. The file is the provisioner's: never through a link, and never more
    # than a few names of it.
    [ "$(id -u)" = 0 ] || die "end-stuck needs root"
    d=$(dirname "$STUCK"); [ ! -d "$d" ] || ls -d "$d/." >/dev/null 2>&1 || die "cannot look into $d"
    [ -s "$STUCK" ] && [ -f "$STUCK" ] && [ ! -L "$STUCK" ] || exit 0
    list=$(head -c 4096 "$STUCK") || die "cannot read $STUCK"
    now=$(date +%s); all=$(ours -a) || die "Docker does not answer"
    refuse() { [ "$(seen 3600 - refused)" != 0 ] || log - refused; }
    printf '%s\n' "$list" | while IFS= read -r n; do
      named "$n" || { refuse; continue; }
      if ! echo "$all" | grep "^$n " >/dev/null; then
        # Ended a moment ago, and Docker finished a delete that waited: the provisioner has yet to see it.
        [ "$(seen 300 "$n" ended)" != 0 ] || refuse
      elif answers "$n" || answers "$n"; then :
      elif [ "$(seen 3600 "$n" 'ended failed')" -ge 3 ]; then [ "$(seen 3600 "$n" gave-up)" != 0 ] || log "$n" gave-up
      else finish "$n" || :; fi
    done ;;
  *) echo "usage: gvisor.sh install | status | remove | end <gfc-container>..." >&2; exit 2 ;;
esac
