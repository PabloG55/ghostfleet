#!/usr/bin/env bash
# ee/install/test/vm-rig.sh: `npx ghostfleet-cli install` end to end, on a scratch "VM".
#
# The suite's rows (ee/install/test/*.test.mjs) run the installer against a fake machine. This
# runs it against a real one: an Ubuntu 24.04 container booted with systemd as init, with Docker
# (userns-remap on), nftables, and Node 22 installed by the very commands the installer's check
# prints. Into it goes the package as `npm pack` makes it, unpacked where npx would unpack it,
# and rig/inside.sh then drives a dry run, a real install answering over HTTPS from a local CA,
# a second run, and an uninstall, checking each against the machine (see rig/inside.sh).
#
# Too heavy for the suite (it downloads Ubuntu's packages, Node, two pinned images and the Team
# web's dependencies), so it is run by hand:
#   ee/install/test/vm-rig.sh > rig.log
# Everything it makes carries one label and goes when it ends, by that label; the Ubuntu base
# image goes too unless it was here before.
#   GFI_RIG_LABEL  the label (default ghostfleet.test=install-rig)
#   GFI_RIG_CPUS   --cpus for the rig (default 3)
#   GFI_RIG_LOCK   a directory to mkdir as a lock first, and rmdir after, when several people
#                  share one Docker; if it exists, the rig does not start (exit 75)
# Exit status: 0 when every check inside passed, 1 when any failed (its FAIL lines name them),
# 2 when it could not start, 75 (EX_TEMPFAIL) when the lock is held. Retry on 75 alone: the
# lock once exited 3 and a run passed its failure count through, so a run with three failed
# checks read as "lock held" to a retry loop, which ran it again over the only log of it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="$(cd "$HERE/../../.." && pwd -P)"
LABEL="${GFI_RIG_LABEL:-ghostfleet.test=install-rig}"
CPUS="${GFI_RIG_CPUS:-3}"
LOCK="${GFI_RIG_LOCK:-}"
BASE='ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391'
NAME="gfi-rig-$$"
IMAGE="gfi-rig:$$"
VOL="gfi-rig-$$-docker"
PKGDIR=/root/.npm/_npx/rig/node_modules/ghostfleet-cli

log() { printf '[vm-rig %s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
for t in docker npm; do command -v "$t" >/dev/null || { echo "vm-rig: needs $t" >&2; exit 2; }; done
docker info >/dev/null 2>&1 || { echo "vm-rig: the Docker daemon does not answer" >&2; exit 2; }

if [ -n "$LOCK" ]; then
  mkdir "$LOCK" 2>/dev/null || { echo "vm-rig: $LOCK exists: another rig is running; try again when it is gone" >&2; exit 75; }
fi
HAD_BASE=0; docker image inspect "$BASE" >/dev/null 2>&1 && HAD_BASE=1
WORK="$(mktemp -d "${TMPDIR:-/tmp}/gfi-rig.XXXXXX")"

cleanup() {
  local rc=$?
  log "removing everything labelled $LABEL"
  local ids
  ids="$(docker ps -aq --filter "label=$LABEL")";       [ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1 || true
  ids="$(docker network ls -q --filter "label=$LABEL")"; [ -z "$ids" ] || docker network rm $ids >/dev/null 2>&1 || true
  ids="$(docker volume ls -q --filter "label=$LABEL")";  [ -z "$ids" ] || docker volume rm $ids >/dev/null 2>&1 || true
  ids="$(docker images -q --filter "label=$LABEL")";     [ -z "$ids" ] || docker image rm -f $ids >/dev/null 2>&1 || true
  [ "$HAD_BASE" = 1 ] || docker image rm "$BASE" >/dev/null 2>&1 || true
  rm -rf "${WORK:?}"
  [ -z "$LOCK" ] || rmdir "$LOCK" 2>/dev/null || true
  log "left: containers=$(docker ps -aq --filter "label=$LABEL" | wc -l | tr -d ' ') volumes=$(docker volume ls -q --filter "label=$LABEL" | wc -l | tr -d ' ') images=$(docker images -q --filter "label=$LABEL" | wc -l | tr -d ' ')"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# ── 1. the "VM" image: packages first, in a plain container, then committed with the label (no
# build cache is left behind, which a Dockerfile build would leave and no label would find) ──
log "preparing Ubuntu 24.04: systemd, Docker (userns-remap), nftables, Node 22 from NodeSource"
docker run -d --name "$NAME-prep" --label "$LABEL" --cpus "$CPUS" "$BASE" sleep infinity >/dev/null
# Node exactly as ee/install/lib/check.mjs tells an admin to install it, without the sudo.
NODE_LINES="$(node --input-type=module -e "
  import('$ROOT/ee/install/lib/check.mjs').then(({ checkPrereqs }) => {
    const sys = { exists: () => true, readText: () => '', which: (n) => (n === 'node' ? null : '/usr/bin/' + n),
                  run: (c, a) => ({ status: 0, stdout: a[0] === '--version' ? 'Docker version 27' : '[\"name=seccomp\",\"name=userns\"]', stderr: '' }) };
    const f = checkPrereqs(sys, { platform: 'linux', nodeVersion: '22.0.0' }).failures.find((x) => /node/.test(x.what));
    console.log(f.fix.filter((l) => !l.startsWith('#')).map((l) => l.replace(/\bsudo /g, '')).join('\n'));
  });")"
[ -n "$NODE_LINES" ] || { echo "vm-rig: could not read the Node instructions from check.mjs" >&2; exit 2; }
docker exec -e DEBIAN_FRONTEND=noninteractive "$NAME-prep" sh -euc '
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends systemd systemd-sysv dbus docker.io nftables openssl curl ca-certificates gnupg iproute2 >/dev/null
' >&2
log "Node, by the check's own instructions:"; printf '    %s\n' "$NODE_LINES" >&2
docker exec -e DEBIAN_FRONTEND=noninteractive "$NAME-prep" sh -euc "$NODE_LINES" >/dev/null
docker exec "$NAME-prep" sh -euc '
  mkdir -p /etc/docker
  printf "{\n  \"userns-remap\": \"default\"\n}\n" > /etc/docker/daemon.json
  systemctl enable docker.service >/dev/null 2>&1
  systemctl mask getty.target console-getty.service systemd-logind.service >/dev/null 2>&1
  apt-get clean; rm -rf /var/lib/apt/lists/*
'
docker commit --change "LABEL $LABEL" --change 'CMD ["/sbin/init"]' --change 'STOPSIGNAL SIGRTMIN+3' "$NAME-prep" "$IMAGE" >/dev/null
docker rm -f "$NAME-prep" >/dev/null

# ── 2. boot it ──
log "booting the rig (systemd as PID 1, --cpus $CPUS)"
docker volume create --label "$LABEL" "$VOL" >/dev/null
docker run -d --name "$NAME" --hostname ghosts-vm --label "$LABEL" --cpus "$CPUS" \
  --privileged --cgroupns private --tmpfs /run --tmpfs /run/lock --tmpfs /tmp \
  -v "$VOL:/var/lib/docker" "$IMAGE" >/dev/null
for _ in $(seq 1 60); do
  st="$(docker exec "$NAME" systemctl is-system-running 2>/dev/null || true)"
  case "$st" in running|degraded) break ;; esac
  sleep 2
done
log "systemd: ${st:-?}"
for _ in $(seq 1 60); do docker exec "$NAME" docker info >/dev/null 2>&1 && break; sleep 2; done
docker exec "$NAME" docker info --format '{{json .SecurityOptions}}' | grep -q 'name=userns' \
  || { echo "vm-rig: Docker in the rig did not come up with userns-remap" >&2; exit 1; }

# ── 3. the package, as npm packs it and npx unpacks it ──
log "npm pack"
(cd "$ROOT" && npm pack --ignore-scripts --silent --pack-destination "$WORK") >/dev/null
TGZ="$(ls "$WORK"/ghostfleet-cli-*.tgz)"
docker cp "$TGZ" "$NAME:/root/pkg.tgz"
docker exec "$NAME" sh -euc "mkdir -p $PKGDIR && tar -xzf /root/pkg.tgz -C $PKGDIR --strip-components=1 && chown -R root:root $PKGDIR"
docker cp "$HERE/rig" "$NAME:/root/rig"

# ── 4. what an admin would do ──
log "running rig/inside.sh"
set +e
docker exec "$NAME" bash /root/rig/inside.sh "$PKGDIR"
rc=$?
set -e
if [ "$rc" = 0 ]; then log "inside.sh: every check passed"; exit 0; fi
log "inside.sh: exit $rc; the FAIL lines above name the checks"
exit 1
