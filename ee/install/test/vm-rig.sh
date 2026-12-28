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
#   ee/install/test/vm-rig.sh hosted > rig.log    a server for people, by an upgrade of the release that
#                  is out, and one person in from a phone-sized browser here and out again (rig/hosted.sh,
#                  rig/walk.mjs). It needs Chrome, and ee/team's dependencies.
#   ee/install/test/vm-rig.sh hosted clean       the same person in and out, on a machine that had nothing before
#   ee/install/test/vm-rig.sh hosted back        only the upgrade and the way back, with somebody living there
#   ee/install/test/vm-rig.sh hosted last        the same by the last way there is: taken away, and put back from a copy
#   ee/install/test/vm-rig.sh hosted hung        a space that dies, and its person's phone asks for it to be started again
#   ee/install/test/vm-rig.sh hosted own         the upgrade of a relay that was given its own name by hand, its computer there
# Everything it makes carries one label and goes when it ends, by that label; the Ubuntu base
# image goes too unless it was here before.
#   GFI_RIG_LABEL  the label (default ghostfleet.test=install-rig)
#   GFI_RIG_CPUS   --cpus for the rig (default 3)
#   GFI_RIG_MEM    --memory for the rig (default 6g): without one it can take all that Docker has, and what else
#                  runs there stands still or is killed, which reads as a fault of the rig or of the other
#   GFI_RIG_FROM   hosted: the commit whose package is the one that is out (default: where this branch left)
#   GFI_RIG_KEEP   1 leaves the box up when a check failed, to look inside; what removes it is printed
#   GFI_RIG_RELAY  hosted own, hosted last: a folder with the put.sh and the relay/ that put a relay in by hand
#                  on a machine, to go over the very same one (default: this package's relay stands for it)
#   GFI_RIG_BOX    1 starts the machine with the rights of ee/ghosts-team/host/box.sh and not with
#                  --privileged: a unit that asks for one its box has not goes without, and says nothing
#   SHOTS          hosted: a folder for the walk's pictures
#   GFI_RIG_LOCK   a directory to mkdir as a lock first, and rmdir after, when several people
#                  share one Docker; if it exists, the rig does not start (exit 75)
# Exit status: 0 when every check inside passed, 1 when any failed (its FAIL lines name them),
# 2 when it could not start, 75 (EX_TEMPFAIL) when the lock is held. Retry on 75 alone: the
# lock once exited 3 and a run passed its failure count through, so a run with three failed
# checks read as "lock held" to a retry loop, which ran it again over the only log of it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="$(cd "$HERE/../../.." && pwd -P)"
MODE="${1:-company}" WALK="${2:-}"
case "$MODE" in company|hosted) ;; *) echo "usage: vm-rig.sh [hosted]" >&2; exit 2 ;; esac
LABEL="${GFI_RIG_LABEL:-ghostfleet.test=install-rig}"
CPUS="${GFI_RIG_CPUS:-3}" MEM="${GFI_RIG_MEM:-6g}"
LOCK="${GFI_RIG_LOCK:-}"
BASE='ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391'
NAME="gfi-rig-$$"
IMAGE="gfi-rig:$$"
VOL="gfi-rig-$$-docker"
RIGHTS=(--privileged) START=("$IMAGE")
if [ "${GFI_RIG_BOX:-}" = 1 ]; then
  BOX="$ROOT/ee/ghosts-team/host/box.sh"
  [ -f "$BOX" ] || { echo "vm-rig: GFI_RIG_BOX=1 needs $BOX" >&2; exit 2; }
  # What it prints is quoted for a shell. Without --privileged Docker mounts the cgroups read-only.
  eval "RIGHTS=($(sh "$BOX" args))"
  START=(--entrypoint sh "$IMAGE" -c 'mount -o remount,rw /sys/fs/cgroup; exec /sbin/init')
fi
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
  if [ "$rc" = 1 ] && [ "${GFI_RIG_KEEP:-}" = 1 ]; then
    rm -rf "${WORK:?}"; [ -z "$LOCK" ] || rmdir "$LOCK" 2>/dev/null || true
    log "kept: docker exec -it $NAME bash    away with it: docker rm -f $NAME; docker volume rm $VOL; docker image rm $IMAGE"
    exit "$rc"
  fi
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
docker run -d --name "$NAME-prep" --label "$LABEL" --cpus "$CPUS" --memory "$MEM" "$BASE" sleep infinity >/dev/null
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
log "booting the rig (systemd as PID 1, --cpus $CPUS, --memory $MEM)"
docker volume create --label "$LABEL" "$VOL" >/dev/null
docker run -d --name "$NAME" --hostname ghosts-vm --label "$LABEL" --cpus "$CPUS" --memory "$MEM" \
  $([ "$MODE" = hosted ] && printf -- '-p 127.0.0.1::443') "${RIGHTS[@]}" --cgroupns private --tmpfs /run --tmpfs /run/lock --tmpfs /tmp \
  -v "$VOL:/var/lib/docker" "${START[@]}" >/dev/null
booted() {
  for _ in $(seq 1 60); do
    st="$(docker exec "$NAME" systemctl is-system-running 2>/dev/null || true)"
    case "$st" in running|degraded) break ;; esac
    sleep 2
  done
}
booted
log "systemd: ${st:-?}, $([ "${GFI_RIG_BOX:-}" = 1 ] && echo "with the rights of box.sh" || echo --privileged)"
for _ in $(seq 1 60); do docker exec "$NAME" docker info >/dev/null 2>&1 && break; sleep 2; done
docker exec "$NAME" docker info --format '{{json .SecurityOptions}}' | grep -q 'name=userns' \
  || { echo "vm-rig: Docker in the rig did not come up with userns-remap" >&2; exit 1; }

# ── 3. the package, as npm packs it and npx unpacks it ──
log "npm pack"
# The phone client is built and not committed, and cf-sync refuses a package without it.
(cd "$ROOT" && node scripts/build-client.mjs) >/dev/null || exit 1
(cd "$ROOT" && npm pack --ignore-scripts --silent --pack-destination "$WORK") >/dev/null
TGZ="$(ls "$WORK"/ghostfleet-cli-*.tgz)"
docker cp "$TGZ" "$NAME:/root/pkg.tgz"
docker exec "$NAME" sh -euc "mkdir -p $PKGDIR && tar -xzf /root/pkg.tgz -C $PKGDIR --strip-components=1 && chown -R root:root $PKGDIR"
docker cp "$HERE/rig" "$NAME:/root/rig"
[ -z "${GFI_RIG_RELAY:-}" ] || docker cp "$GFI_RIG_RELAY" "$NAME:/root/relay-box"

if [ "$MODE" = hosted ]; then
  FROM="${GFI_RIG_FROM:-$(git -C "$ROOT" merge-base HEAD origin/staging)}"
  log "the package that is out: $(git -C "$ROOT" log -1 --format='%h, %ad' --date=short "$FROM")"
  mkdir -p "$WORK/old/src" "$WORK/old/out"
  git -C "$ROOT" archive "$FROM" | tar -xf - -C "$WORK/old/src"
  # Its client is built with the very versions it was built with: another bundler's output it refuses.
  if cmp -s "$ROOT/pnpm-lock.yaml" "$WORK/old/src/pnpm-lock.yaml"; then ln -s "$ROOT/node_modules" "$WORK/old/src/node_modules"
  else (cd "$WORK/old/src" && npx --yes pnpm@10 install --frozen-lockfile --ignore-scripts --prefer-offline) >&2 || exit 1; fi
  (cd "$WORK/old/src" && node scripts/build-client.mjs) >/dev/null || exit 1
  (cd "$WORK/old/src" && npm pack --ignore-scripts --silent --pack-destination "$WORK/old/out") >/dev/null
  docker cp "$(ls "$WORK"/old/out/*.tgz)" "$NAME:/root/old.tgz"
  OLDDIR=/root/.npm/_npx/old/node_modules/ghostfleet-cli
  docker exec "$NAME" sh -euc "mkdir -p $OLDDIR && tar -xzf /root/old.tgz -C $OLDDIR --strip-components=1 && chown -R root:root $OLDDIR"
  rc=0
  inside() { log "hosted: $1"; printf '\n== %s\n' "$1"; docker exec "$NAME" bash /root/rig/hosted.sh "$1" "$OLDDIR" "$PKGDIR" || rc=1; }
  # Another port of this machine at every start.
  at() { AT="$(docker port "$NAME" 443/tcp | head -1)"; }
  reboot() { inside "set-$1"; log "hosted: the machine starts again"; docker restart -t 60 "$NAME" >/dev/null; booted; at; inside "boot-$1"; }
  at; export GFI_RIG_WALK="$WORK/walk.json"
  walk() { log "hosted: the walk, $1"; printf '\n== a phone outside: %s\n' "$1"; node "$ROOT/ee/install/test/rig/walk.mjs" "$1" "$AT" https://app.acme.example "${@:2}" || rc=1; }
  finish() { [ "$rc" = 0 ] && log "hosted: every check passed" || log "hosted: the FAIL lines above name what did not"; exit "$rc"; }
  case "$WALK" in clean) inside clean ;; own) inside old; inside own; inside down; finish ;; last) inside old; inside save; inside upgrade ;; *) inside old; inside upgrade ;; esac
  # Without an install there is nobody to walk with.
  [ "$rc" = 0 ] || docker exec "$NAME" curl -sSfk --resolve app.acme.example:443:127.0.0.1 -o /dev/null https://app.acme.example/api/health || exit 1
  if [ "$WALK" = back ]; then inside back; inside down; finish; fi
  if [ "$WALK" = last ]; then inside last; inside down; finish; fi
  if [ "$WALK" = hung ]; then inside hung; inside down; finish; fi
  CODE="$(docker exec "$NAME" bash /root/rig/hosted.sh code "$OLDDIR" "$PKGDIR")" || { echo "$CODE"; exit 1; }
  docker exec -i "$NAME" sh -c 'cat > /root/code.txt' <<< "$CODE"
  if [ "$WALK" = clean ]; then walk in "$CODE"; inside in; walk out; inside left; inside down; finish; fi
  walk in "$CODE"; inside in; reboot ours; inside docker; reboot broken; reboot before; inside app; walk out; inside left; inside back; inside down
  finish
fi

# ── 4. what an admin would do ──
log "running rig/inside.sh"
set +e
docker exec "$NAME" bash /root/rig/inside.sh "$PKGDIR"
rc=$?
set -e
if [ "$rc" = 0 ]; then log "inside.sh: every check passed"; exit 0; fi
log "inside.sh: exit $rc; the FAIL lines above name the checks"
exit 1
