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

# The phone's page is a build output, not a file of the tree (bin/cf-sync says why), and a phone
# paired with a space opens the one the space carries. A checkout nobody built has none, or an
# older one: said here, before anything is pulled, rather than from inside the image's install.
if ! client="$(node "$root/lib/client-build.mjs" --check "$root" 2>&1)"; then
  echo "build.sh: the phone's page in $root is not built, or not from this source:" >&2
  printf '%s\n' "$client" | sed 's/^/  /' >&2
  echo "build.sh: run 'pnpm run build' there, or give --root a published release." >&2
  exit 1
fi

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
[ -f "$root/.build" ] && cp "$root/.build" "$ctx/runtime/"
(cd "$root/ee/ghosts-team" && tar -cf - --exclude=node_modules --exclude=test space) | tar -xf - -C "$ctx/runtime/ee/ghosts-team"
cp "$root/ee/LICENSE" "$ctx/runtime/ee/LICENSE"
cp "$here/Dockerfile" "$ctx/Dockerfile"
# What this image is made from, as one sum over every file's name and bytes. entry.sh compares it
# with the one it left in the person's home: the version in package.json is not enough, because two
# builds between two releases carry the same one, and the second would never reach a space.
sha=(sha256sum); command -v sha256sum >/dev/null 2>&1 || sha=(shasum -a 256)
made="$(cd "$ctx" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 "${sha[@]}" | "${sha[@]}" | cut -c1-32)"
printf '%s\n' "$made" > "$ctx/runtime/.space-image"

"$DOCKER" build "${labels[@]}" -t "$tag" "$ctx" >&2
"$DOCKER" image inspect --format '{{.Id}}' "$tag"
