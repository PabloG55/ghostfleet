#!/usr/bin/env bash
# ee/ghosts-team/space/build.sh [--root <release dir>] [--tag <tag>] [--label k=v]...
# Under the ghostfleet Team License (ee/LICENSE).
#
# Builds the space image from a ghostfleet release (--root, else $GHOSTFLEET_ROOT, else the tree
# this file is in) with $DOCKER (default: docker on PATH), and prints the image id, `sha256:…`, as
# its LAST line of stdout. The installer writes that bare id into provisioner.json, and the
# provisioner runs nothing else.
#
# The build context is assembled in a scratch directory from the runtime's own directories,
# the same list cf-sync stages, so nothing else in the tree (a node_modules, a .git, someone's
# notes) can reach the image.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "${GHOSTFLEET_ROOT:-$here/../../..}" && pwd)"
tag="ghostfleet-space:local"
labels=(--label ghostfleet.team=1)
while [ $# -gt 0 ]; do
  case "$1" in
    --root) root="$(cd "$2" && pwd)"; shift 2 ;;
    --tag) tag="$2"; shift 2 ;;
    --label) labels+=(--label "$2"); shift 2 ;;
    *) echo "build.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done
DOCKER="${DOCKER:-docker}"

ctx="$(mktemp -d "${TMPDIR:-/tmp}/gf-space-ctx.XXXXXX")"
trap 'rm -rf "$ctx"' EXIT
mkdir -p "$ctx/runtime/ee/ghosts-team"
for d in bin lib tmux hooks mcp skill layouts web mods .claude-plugin; do
  [ -d "$root/$d" ] || { echo "build.sh: $root/$d is missing; is --root a ghostfleet release?" >&2; exit 1; }
  # -L: a release keeps no symlinks that point outside itself; a dev checkout's
  # node_modules link is skipped below rather than followed.
  (cd "$root" && tar -cf - --exclude=node_modules --exclude=.git --exclude='*.log' "$d") | tar -xf - -C "$ctx/runtime"
done
for f in install.sh package.json CHANGELOG.md LICENSE; do cp "$root/$f" "$ctx/runtime/"; done
(cd "$root/ee/ghosts-team" && tar -cf - --exclude=node_modules --exclude=test space) | tar -xf - -C "$ctx/runtime/ee/ghosts-team"
cp "$root/ee/LICENSE" "$ctx/runtime/ee/LICENSE"
cp "$here/Dockerfile" "$ctx/Dockerfile"

"$DOCKER" build "${labels[@]}" -t "$tag" "$ctx" >&2
"$DOCKER" image inspect --format '{{.Id}}' "$tag"
