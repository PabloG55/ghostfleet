#!/bin/sh
# The rig's PID 1: dockerd (userns-remap comes from /etc/docker/daemon.json), then wait.
# /var/lib/docker is a volume isolation-rig.sh mounts: overlay2 cannot sit on the rig's own
# overlay root, and can on a volume.
set -e
mkdir -p /var/log
# cgroup v2: a daemon inside a container cannot put containers under a cgroup whose own
# processes sit in it beside them ("cannot enter cgroupv2 ... with domain controllers"). Move
# everything already here into a leaf, then hand every controller down: what dind images do.
if [ -f /sys/fs/cgroup/cgroup.controllers ]; then
  # Read-only where the rig runs without --privileged.
  [ -w /sys/fs/cgroup/cgroup.procs ] || mount -o remount,rw /sys/fs/cgroup
  mkdir -p /sys/fs/cgroup/init
  while read -r p; do echo "$p" > /sys/fs/cgroup/init/cgroup.procs 2>/dev/null || :; done < /sys/fs/cgroup/cgroup.procs
  sed -e 's/ / +/g' -e 's/^/+/' < /sys/fs/cgroup/cgroup.controllers > /sys/fs/cgroup/cgroup.subtree_control
fi
# As on a machine with systemd: the people's disk before Docker, or no Docker.
if [ -e /etc/ghostfleet/disk.conf ]; then sh /src/ee/ghosts-team/host/disk.sh mount || exec sleep infinity; fi
rm -f /var/run/docker.pid
# /run is not a tmpfs here, as it is under systemd: after a hard stop the old pid names somebody else.
rm -f /run/docker.pid
dockerd >/var/log/dockerd.log 2>&1 &
exec sleep infinity
