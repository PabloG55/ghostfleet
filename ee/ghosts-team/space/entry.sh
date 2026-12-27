#!/bin/sh
# ee/ghosts-team/space/entry.sh: what a person's space runs. Under the ghostfleet Team License
# (ee/LICENSE). PID 1 is docker's init (--init), which reaps; this script is its only child.
#
# /home/ghost is the person's volume and the only place that can be written (with /tmp and
# /run, which are tmpfs). On the first start it is empty: the home the image prepared at build
# time (/opt/ghostfleet-home, install.sh's result) is copied in. On a later start with a newer
# image, only the staged runtime is replaced, so an upgrade reaches everyone's space on their
# next start and nobody's ghosts, login or files are touched.
set -eu
umask 077
H=/home/ghost
SRC=/opt/ghostfleet-home
RT=.local/libexec/ghostfleet
# build.sh's sum of everything the image was made from; an image made without build.sh has none.
stamp() { cat /opt/ghostfleet/.space-image 2>/dev/null || cat /opt/ghostfleet/package.json /opt/ghostfleet/ee/ghosts-team/space/Dockerfile 2>/dev/null | cksum | cut -d' ' -f1; }

if [ ! -e "$H/.ghostfleet-space" ]; then
  cp -a "$SRC/." "$H/"
  mkdir -p "$H/ghosts"
  stamp > "$H/.ghostfleet-space"
  echo "space: home prepared"
elif [ "$(cat "$H/.ghostfleet-space")" != "$(stamp)" ]; then
  rm -rf "$H/$RT.new" && cp -a "$SRC/$RT" "$H/$RT.new"
  rm -rf "$H/$RT" && mv "$H/$RT.new" "$H/$RT"
  stamp > "$H/.ghostfleet-space"
  echo "space: runtime updated"
fi

# cp -a copies the image home's own mode (0755) onto the volume's root along with its contents;
# the root is the person's alone, on every start, whatever an older image left there.
chmod 0700 "$H"

# Claude Code's first run, completed in the config the sessions read (claude-first-run.mjs): with
# no hasCompletedOnboarding, every `claude` here stops at the theme picker, logged in or not, and a
# ghost never reaches its prompt. On every start, so a space an older image made gets it too. It
# keeps every key already there, the login first of all; a failure is said and the space goes on.
node /opt/ghostfleet/ee/ghosts-team/space/claude-first-run.mjs "${CLAUDE_CONFIG_DIR:-$H/.claude}/.claude.json" \
  || echo "space: Claude's first run was not completed; a session may stop at its theme picker" >&2

# The gate's token is the gate's alone: out of the environment of everything else started here.
GATE_TOKEN="${GHOST_GATE_TOKEN:-}"
unset GHOST_GATE_TOKEN
[ -n "$GATE_TOKEN" ] || { echo "space: no GHOST_GATE_TOKEN; the provisioner sets it" >&2; exit 1; }

# fleet-serve, on this container's loopback only, restarted if it ever exits.
mkdir -p "$H/.cache"
( while :; do
    node "$H/$RT/bin/fleet-serve.mjs" >>"$H/.cache/fleet-serve.log" 2>&1 || true
    sleep 2
  done ) &

GHOST_GATE_TOKEN="$GATE_TOKEN" exec node /opt/ghostfleet/ee/ghosts-team/space/gate.mjs
