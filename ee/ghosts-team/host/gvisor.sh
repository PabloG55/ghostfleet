#!/bin/sh
# ee/ghosts-team/host/gvisor.sh install | status | remove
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
# Docker reads a new runtime on a reload, so nothing that runs is restarted. Run as root.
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
bin="$ROOT/$VERSION/runsc"

die() { echo "gvisor.sh: $*" >&2; exit 1; }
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
    if (how === "set") r[name] = { path, runtimeArgs: args }; else delete r[name];
    if (how === "tidy" && !Object.keys(r).length) delete c.runtimes;
    else if (how === "set" || c.runtimes || path === "known") c.runtimes = r;
    if (JSON.stringify(c) === was) { console.log("same"); process.exit(0); }
    fs.mkdirSync(require("path").dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.tmp`, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o644 }); fs.renameSync(`${f}.tmp`, f);
    console.log("changed");' "$DAEMON" "$@"
}
known() { docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q "\"$NAME\""; }
reload() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet docker 2>/dev/null; then systemctl reload docker
  elif [ -f /var/run/docker.pid ]; then kill -HUP "$(cat /var/run/docker.pid)"
  else echo "gvisor.sh: Docker is not running; it reads $DAEMON when it starts"; return 0; fi
  i=0; while [ $i -lt 20 ]; do [ "$1" = in ] && known && return 0; [ "$1" = out ] && ! known && return 0; sleep 0.5; i=$((i + 1)); done
  die "Docker was told to read $DAEMON again and does not show the change; see: journalctl -u docker"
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
    how=$(edit set "$NAME" "$bin" --qdisc=tbf "--qdisc-tbf-rate=$RATE" "--qdisc-tbf-burst=$BURST")
    if [ "$how" = changed ] || ! known; then reload in; fi
    echo "gvisor.sh: Docker has the runtime $NAME (gVisor $VERSION, $((RATE / 1000000)) MB/s out for each space)"
    ;;
  status)
    [ -x "$bin" ] || { echo "gvisor.sh: gVisor $VERSION is not installed, so no space can start" >&2; exit 3; }
    known || { echo "gvisor.sh: Docker does not know the runtime $NAME, so no space can start" >&2; exit 3; }
    echo "gvisor.sh: $NAME is gVisor $VERSION"
    ;;
  remove)
    [ "$(id -u)" = 0 ] || die "remove needs root"
    k=""; ! known || k=known
    [ "$(edit drop "$NAME" "$k")$k" = same ] || reload out
    edit tidy "$NAME" >/dev/null
    rm -rf "$ROOT"
    echo "gvisor.sh: the runtime $NAME is gone; a space that runs keeps running and cannot start again"
    ;;
  *) echo "usage: gvisor.sh install | status | remove" >&2; exit 2 ;;
esac
