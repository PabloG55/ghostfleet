#!/bin/sh
# vm-rig stub of ee/ghosts-team/space/build.sh until it lands: a tiny labelled image, reported
# the way the installer reads the real one, by the image id on the last line of stdout.
set -eu
: "${DOCKER:=docker}"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
echo "a space image stub, built from ${GHOSTFLEET_ROOT:-?}" > "$dir/README"
tar -C "$dir" -c README | "$DOCKER" import --change 'LABEL ghostfleet.team=1' - ghostfleet-space:rig >/dev/null
echo "built ghostfleet-space:rig"
"$DOCKER" image inspect --format '{{.Id}}' ghostfleet-space:rig
