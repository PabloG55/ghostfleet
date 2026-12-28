#!/usr/bin/env bash
# ee/ghosts-team/test/isolation-rig.sh [--keep]
# Under the ghostfleet Team License (ee/LICENSE).
#
# Proves a space's isolation against a real engine: an Ubuntu container with the flags of host/box.sh
# stands in for the company's machine, runs the distro's Docker Engine with userns-remap, gVisor
# (host/gvisor.sh), the people's disk (host/disk.sh) and the firewall tables, and the provisioner as
# its own user; then it makes two spaces and tries, from inside one, everything docs/ghosts-team.md
# says a space cannot do (rig/inside.sh). Each row runs again with its guard removed and must go red.
# What the rows call the internet is a stand-in on the rig (rig/world.mjs), but for one page that a
# ghost's browser opens and the download of gVisor.
#
# Needs a Docker host (Docker Desktop, or a Linux box). The people's disk needs a kernel with XFS and
# quotas: a stock Ubuntu's has them, Docker Desktop's has not, and there those rows are SKIPPED, and
# say so. It is not part of test/run.sh: it pulls packages, builds two images and takes minutes.
# Everything it makes carries the label ghostfleet.test=ghosts-team-isolation and is removed by that
# label at the end, also when it fails, unless --keep.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
LABEL=ghostfleet.test=ghosts-team-isolation
RIG=gft-isolation-rig
KEEP=0; [ "${1:-}" = --keep ] && KEEP=1
# Said before anything is built. A name that is taken stopped a run after half an hour, with the last rows never asked,
# and a volume that is still there would be used again, with the old rig's Docker in it.
AWAY="docker rm -f $RIG $RIG-beside; docker volume rm $RIG-docker"
if docker container inspect "$RIG" >/dev/null 2>&1 || docker container inspect "$RIG-beside" >/dev/null 2>&1 || docker volume inspect "$RIG-docker" >/dev/null 2>&1; then
  echo "an earlier rig is still here. If nobody is using it: $AWAY"; exit 1
fi
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/gft-rig.XXXXXX")"

cleanup() {
  rm -rf "$SCRATCH"
  [ "$KEEP" = 1 ] && { echo "kept: $AWAY"; return; }
  docker ps -aq --filter "label=$LABEL" | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker volume ls -q --filter "label=$LABEL" | xargs -r docker volume rm >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "building the space image"
SPACE_ID="$(TMPDIR="$SCRATCH" "$ROOT/ee/ghosts-team/space/build.sh" --tag ghostfleet-space:rig --label "$LABEL" 2>"$SCRATCH/space-build.log" | tail -1)"
case "$SPACE_ID" in sha256:*) echo "  $SPACE_ID" ;; *) echo "the space build failed:"; tail -30 "$SCRATCH/space-build.log"; exit 1 ;; esac
echo "building the rig"
docker build -q --label "$LABEL" -t gft-rig:local "$ROOT/ee/ghosts-team/test/rig" >/dev/null

docker volume create --label "$LABEL" "$RIG-docker" >/dev/null
# --cpus 3: this runs on machines that are doing other work.
eval "docker run -d $(sh "$ROOT/ee/ghosts-team/host/box.sh" args)" --cpus 3 --memory 8g --label "$LABEL" --name "$RIG" \
  --mount "type=volume,src=$RIG-docker,dst=/var/lib/docker" gft-rig:local >/dev/null
for _ in $(seq 90); do docker exec "$RIG" docker info >/dev/null 2>&1 && break; sleep 1; done

docker exec "$RIG" sh -c 'mkdir -p /src /opt/ghostfleet && ln -s /src /opt/ghostfleet/current'
# COPYFILE_DISABLE and --no-xattrs: macOS tar otherwise adds its own headers, which GNU tar warns about per file.
(cd "$ROOT" && COPYFILE_DISABLE=1 tar --no-xattrs -cf - ee/ghosts-team/provisioner ee/ghosts-team/net ee/ghosts-team/host ee/ghosts-team/space/seccomp.json ee/ghosts-team/test/rig lib) | docker exec -i "$RIG" tar -xf - -C /src
echo "loading the space image into the rig"
docker save ghostfleet-space:rig | docker exec -i "$RIG" docker load -q >/dev/null

rc=0; docker exec "$RIG" bash /src/ee/ghosts-team/test/rig/inside.sh || rc=1

echo "== the one-line check, from outside the box"
# The container beside is the rig's own. What this machine has free is not the row's business.
docker run -d --label "$LABEL" --name "$RIG-beside" --entrypoint sleep gft-rig:local 600 >/dev/null
export GHOSTFLEET_BOX_NOTE="$SCRATCH/beside" GHOSTFLEET_LEAVE_DISK_GB=0 GHOSTFLEET_LEAVE_MEM_MB=0
box() { "$ROOT/ee/ghosts-team/host/box.sh" "$@" 2>&1 || true; }
want() { case "$2" in *"$3"*) echo "PASS  $1: $2" ;; *) echo "FAIL  $1: wanted '$3' in: $2"; rc=1 ;; esac; }
box note "$RIG" >/dev/null
skip=""; docker exec "$RIG" sh /src/ee/ghosts-team/host/disk.sh status >/dev/null 2>&1 || skip="NOT OK: Not in order: the disk of the people."
want "all well" "$(box check "$RIG")" "${skip:-OK: spaces 1 up, 0 stopped}"
docker restart -t 0 "$RIG-beside" >/dev/null
want "what stands beside restarted" "$(box check "$RIG")" "$RIG-beside was: running"
box note "$RIG" >/dev/null
docker exec "$RIG" sh /src/ee/ghosts-team/net/firewall.sh remove >/dev/null
want "a wall is down" "$(box check "$RIG")" "the firewall."
docker exec "$RIG" sh /src/ee/ghosts-team/net/firewall.sh apply >/dev/null
docker exec "$RIG" docker pause gfc-bob >/dev/null
want "a space is stuck" "$(box check "$RIG")" "docker unpause gfc-bob"
# Docker calls it unhealthy until its next check, a minute later, and the provisioner looks every minute.
began() { docker exec "$RIG" docker inspect gfc-bob --format '{{.State.StartedAt}}'; }
was="$(began)"; docker exec "$RIG" docker unpause gfc-bob >/dev/null; sleep 75
want "and once that is typed it goes on, and is not started again" "$(began)" "$was"
[ "$rc" = 0 ] && echo "THE RIG IS GREEN" || echo "THE RIG IS RED"
exit "$rc"
