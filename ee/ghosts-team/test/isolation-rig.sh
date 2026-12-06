#!/usr/bin/env bash
# ee/ghosts-team/test/isolation-rig.sh [--keep]
# Under the ghostfleet Team License (ee/LICENSE).
#
# Proves a space's isolation against a real engine: a privileged Ubuntu container stands in for
# the company's VM, runs the distro's Docker Engine with userns-remap, loads the firewall table
# and runs the provisioner as its own user, then makes two spaces and tries, from inside one,
# everything docs/ghosts-team.md says a space cannot do (rig/inside.sh). Each row runs again with
# its guard removed and must go red.
#
# Needs a Docker host that allows --privileged (Docker Desktop, or a Linux box). It is not part
# of test/run.sh: it pulls packages, builds two images and takes minutes. Everything it makes
# carries the label ghostfleet.test=ghosts-team-isolation and is removed by that label at the end, also
# when it fails, unless --keep.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
LABEL=ghostfleet.test=ghosts-team-isolation
RIG=gft-isolation-rig
KEEP=0; [ "${1:-}" = --keep ] && KEEP=1
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/gft-rig.XXXXXX")"

cleanup() {
  rm -rf "$SCRATCH"
  [ "$KEEP" = 1 ] && { echo "kept: docker rm -f $RIG; docker volume rm $RIG-docker"; return; }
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
docker run -d --privileged --cpus 3 --memory 6g --label "$LABEL" --name "$RIG" \
  --mount "type=volume,src=$RIG-docker,dst=/var/lib/docker" gft-rig:local >/dev/null
for _ in $(seq 90); do docker exec "$RIG" docker info >/dev/null 2>&1 && break; sleep 1; done

docker exec "$RIG" mkdir -p /src
# COPYFILE_DISABLE: macOS tar otherwise adds its xattr headers, which GNU tar warns about per file.
(cd "$ROOT" && COPYFILE_DISABLE=1 tar -cf - ee/ghosts-team/provisioner ee/ghosts-team/net ee/ghosts-team/test/rig) | docker exec -i "$RIG" tar -xf - -C /src
echo "loading the space image into the rig"
docker save ghostfleet-space:rig | docker exec -i "$RIG" docker load -q >/dev/null

docker exec "$RIG" bash /src/ee/ghosts-team/test/rig/inside.sh
