#!/bin/sh
# ee/ghosts-team/host/disk.sh setup <size, like 40G> [--move] | mount | status | undo
#                            speed all <read> <write> each <read> <write> | speed off
# Under the ghostfleet Team License (ee/LICENSE).
#
# A DISK OF THEIR OWN FOR THE PEOPLE'S FILES, so that one person can fill their own part and nobody
# else's, and all of them together can fill this and not the machine. Docker's volumes carry no limit:
# on the usual ext4 or overlay disk `docker volume create --opt size=` is refused, and one space's
# `dd` ends every service on the machine that writes. Docker does enforce a size on XFS with project
# quotas, so this makes one file, puts an XFS on it and mounts it where Docker keeps its volumes. The
# provisioner then asks for each volume with a size (provisioner.json "disk") and needs no root.
#
# THE FILE TAKES ITS WHOLE SIZE AT ONCE (fallocate). A file that grew as people wrote would promise
# room the machine may not have when it is needed, and an XFS whose disk is gone under it stops for
# everybody in it.
#
# IT HAS TO BE MOUNTED BEFORE DOCKER STARTS, or Docker meets an empty folder, and a person's space
# starts with nothing in it. ghostfleet-disk.service runs `mount` and Docker's unit requires it; `setup`
# writes both. Where there is no systemd, whatever starts Docker has to run `disk.sh mount` first and
# stop if it fails.
#
# WHAT MOUNTS IT IS A COPY OF THIS FILE, beside gVisor and outside the releases. The unit named the release's
# own, and a machine put back to a release without it could not mount the disk at its next start, so Docker,
# which requires that, stayed down. Going back to an older release needs no `undo`.
#
# A VOLUME THAT HAS A SIZE does not start on a disk without quotas ("no quota support"). So `undo` sets the
# sizes aside, in opts.json.sized beside each, and the next `setup --move` gives them back. It also puts each
# person's files under their own project number: a copied file has none, and one that has none can grow past
# every share.
#
# HOW FAST, for a machine that somebody else works on too. `speed` holds all spaces together, and each of them, to
# a part of the disk; every number is MB/s and operations a second:
#   disk.sh speed all 16/2000 8/1000 each 12/1000 6/500
# Reading and writing are counted apart, so the two of `all` together are what the others may lose.
#
# IT HOLDS ONLY ON THIS DISK, and only while its loop device writes straight through. With the people's files on
# the machine's own ext4, whoever makes a file longer there waits for its journal, and the journal waits for the one
# who is held back: 9 s for one commit of the neighbour's. And a loop device that goes through the machine's memory
# writes in nobody's name: a space held to 12 MB/s wrote 101. So without the one or the other `speed` refuses.
# The limit is on the spaces together and not on the whole box: inside a limited box its own services stand in the
# line behind the spaces, half a second for a commit, up to five.
#
# Run as root. Needs xfsprogs, and the machine's kernel to have xfs (a stock Ubuntu's does).
set -eu
CONF=${GHOSTFLEET_DISK_CONF:-/etc/ghostfleet/disk.conf}
UNITS=${GHOSTFLEET_UNITS:-/etc/systemd/system}
KEEP=${GHOSTFLEET_LIB:-/usr/local/lib/ghostfleet}/disk.sh
CGROUPS=${GHOSTFLEET_CGROUPS:-/sys/fs/cgroup}
SYS=${GHOSTFLEET_SYS:-/sys}
# The machine's disk under the people's, as a node that Docker can be given (spec.mjs, DEVICE). A box has none in its
# /dev, and gets a new /dev at each start; Docker looks at the node whenever it starts a space that has a limit. It only looks: nobody may open it, since
# in a privileged box it would be the whole disk of the machine.
NODE=${GHOSTFLEET_DISK_NODE:-/dev/ghostfleet-disk}
self=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/disk.sh
die() { echo "disk.sh: $*" >&2; exit 1; }
[ "${1:-}" = status ] || [ "$(id -u)" = 0 ] || die "needs root"
systemd() { command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; }
# systemd refuses a fourth start of Docker within a minute, and an undo with a setup after it is that many.
start() { systemctl reset-failed docker 2>/dev/null || :; systemctl start docker; }
image="" at="" all="" each="" group=""
conf() {
  [ -r "$CONF" ] || return 1
  image=$(sed -n 's/^image=//p' "$CONF"); at=$(sed -n 's/^at=//p' "$CONF")
  all=$(sed -n 's/^all=//p' "$CONF"); each=$(sed -n 's/^each=//p' "$CONF"); group=$(sed -n 's/^group=//p' "$CONF")
  [ -n "$image" ] && [ -n "$at" ]
}
mounted() { awk -v m="$1" '$2 == m && $3 == "xfs" && $4 ~ /(^|,)(prjquota|pquota)(,|$)/ { f = 1 } END { exit !f }' /proc/mounts; }
# A container's /dev holds the loop devices there were when it started; the kernel hands out others.
loops() { n=0; while [ $n -lt 32 ]; do [ -e /dev/loop$n ] || mknod /dev/loop$n b 7 $n 2>/dev/null || :; n=$((n + 1)); done; }
# Not `nodev`: Docker sets a volume's size through a device node it keeps in that folder, and with
# nodev it finds "no quota support" on a disk that has it.
do_mount() { loops; mkdir -p "$2"; mount -t xfs -o loop,pquota,nosuid "$1" "$2" || die "could not mount $1 at $2 (does the kernel have xfs? modprobe xfs)"; straight "$2" || :; }
# The loop device straight through to the machine's disk, and whether it is. It can be told so while it is mounted.
straight() { l=$(findmnt -no SOURCE "$1"); losetup --direct-io=on "$l" 2>/dev/null || :; is_straight "$1"; }
is_straight() { l=$(findmnt -no SOURCE "$1"); [ "$(cat "$SYS/block/${l#/dev/}/loop/dio" 2>/dev/null)" = 1 ]; }
keep() { [ "$self" = "$KEEP" ] || { mkdir -p "$(dirname "$KEEP")"; cp "$self" "$KEEP.tmp"; chown 0:0 "$KEEP.tmp"; chmod 0755 "$KEEP.tmp"; mv "$KEEP.tmp" "$KEEP"; }; }

# The WHOLE disk that carries a file, as major:minor. The kernel takes no limit for a partition.
whole() {
  m=$(findmnt -no MAJ:MIN -T "$1" | tail -1 | tr -d ' '); [ -e "$SYS/dev/block/$m" ] || return 1
  if [ -e "$SYS/dev/block/$m/partition" ]; then cat "$SYS/dev/block/$m/../dev"; else echo "$m"; fi
}
node() { d=$(whole "$image") || return 1; rm -f "$NODE.new"; mknod -m 0 "$NODE.new" b "${d%:*}" "${d#*:}" && mv -f "$NODE.new" "$NODE"; }
# "16/2000 8/1000" as the kernel's own words, and as systemd's.
words() { echo "$1" | sed -E 's#^([0-9]+)/([0-9]+) ([0-9]+)/([0-9]+)$#rbps=\1000000 wbps=\3000000 riops=\2 wiops=\4#'; }
units() { echo "$1" | sed -E "s#^([0-9]+)/([0-9]+) ([0-9]+)/([0-9]+)\$#IOReadBandwidthMax=$NODE \1000000\nIOReadIOPSMax=$NODE \2\nIOWriteBandwidthMax=$NODE \3000000\nIOWriteIOPSMax=$NODE \4#"; }
held() { d=$(whole "$image") && [ "$(sed -n "s/^$d //p" "$CGROUPS/${group#/}/io.max" 2>/dev/null)" = "$(words "$all")" ]; }
# The group all spaces are started in, held to `all`. Before Docker at every start, since Docker starts the spaces
# itself: one that came first would be made in a group with no limit.
hold() {
  node || die "cannot tell which disk $image is on, so nothing would be held"
  straight "$at" || die "the loop device of $at does not write straight through on this machine, so a space's limit would not hold what it writes"
  case "$group" in
    *.slice)
      printf '[Unit]\nDescription=ghostfleet: all spaces together\n[Slice]\n%s\n' "$(units "$all")" > "$UNITS/$group"
      systemctl daemon-reload; systemctl start "$group" ;;
    *) mkdir -p "$CGROUPS$group"; echo "$(whole "$image") $(words "$all")" > "$CGROUPS$group/io.max" || : ;;
  esac
  held || die "the limit on all spaces together did not take ($CGROUPS/${group#/}/io.max)"
}
# Taking the unit's file away leaves the limit in the kernel until the next start, so it is lifted by hand as well.
let_go() {
  [ -n "$group" ] || return 0
  case "$group" in *.slice) rm -f "$UNITS/$group"; systemctl daemon-reload; systemctl set-property --runtime "$group" "IOReadBandwidthMax=$NODE infinity" "IOReadIOPSMax=$NODE infinity" "IOWriteBandwidthMax=$NODE infinity" "IOWriteIOPSMax=$NODE infinity" 2>/dev/null || : ;; esac
  d=$(whole "$image") && [ -e "$CGROUPS/${group#/}/io.max" ] && echo "$d rbps=max wbps=max riops=max wiops=max" > "$CGROUPS/${group#/}/io.max" || :
}

# The volumes that have a size, by their opts.json. Docker's names for volumes hold no space.
sized() { for o in "$1"/*/opts.json; do [ -f "$o" ] && grep '"Size":[1-9]' "$o" >/dev/null && echo "$o" || :; done; }

case "${1:-}" in
  setup)
    size=${2:-}; move=${3:-}
    case "$size" in *[!0-9G]*|""|G*|*G?*) die "a size in whole gigabytes, like 40G" ;; *G) ;; *) die "a size in whole gigabytes, like 40G" ;; esac
    conf && die "it is set up already ($CONF): $image at $at"
    command -v mkfs.xfs >/dev/null 2>&1 || die "mkfs.xfs is not installed (apt-get install xfsprogs)"
    root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) && [ -n "$root" ] || die "Docker is not answering"
    [ -z "$(docker ps -q)" ] || die "stop every container first (docker ps); nothing was changed"
    n=$(docker volume ls -q | wc -l)
    [ "$n" = 0 ] || [ "$move" = --move ] || die "there are $n volumes already: run it again with --move, and they are copied in and kept beside the new ones"
    image=${GHOSTFLEET_DISK_IMAGE:-$(dirname "$root")/ghostfleet-spaces.xfs}
    case "$root" in */docker) image=${GHOSTFLEET_DISK_IMAGE:-$root/ghostfleet-spaces.xfs} ;; esac
    at="$root/volumes"
    [ ! -e "$image" ] || die "$image exists, as an undo leaves it; nothing was changed. When the files are seen in their place, remove it and run this again"
    # Moving today's volumes onto that name would put them INSIDE it, and copy the old ones back in.
    [ ! -e "$at.before" ] || die "$at.before exists: the volumes from before the last setup; nothing was changed. Remove it when it is not needed, and run this again"
    want=$(( ${size%G} * 1024 * 1024 )); free=$(df -Pk "$(dirname "$image")" | awk 'NR == 2 {print $4}')
    [ "$free" -gt $((want + 2 * 1024 * 1024)) ] || die "there are $((free / 1024 / 1024)) GB free and $size would leave under 2; nothing was changed"
    fallocate -l "$size" "$image.part" || { rm -f "$image.part"; die "could not take $size"; }
    chmod 0600 "$image.part"
    mkfs.xfs -q -f "$image.part" || { rm -f "$image.part"; die "mkfs.xfs failed"; }
    # Tried before Docker is stopped: a kernel with no xfs says so here, with nothing changed.
    try=$(mktemp -d); loops
    if mount -t xfs -o loop,pquota "$image.part" "$try"; then umount "$try"; rmdir "$try"; else rmdir "$try"; rm -f "$image.part"; die "this kernel does not mount xfs with quotas; nothing was changed"; fi
    mv "$image.part" "$image"
    if systemd; then systemctl stop docker.socket docker; else kill "$(cat /var/run/docker.pid)"; while [ -e /var/run/docker.pid ]; do sleep 0.3; done; fi
    [ ! -d "$at" ] || mv "$at" "$at.before"
    do_mount "$image" "$at"
    if [ -d "$at.before" ]; then
      # Its own device node is the old disk's; Docker makes this one's.
      cp -a "$at.before/." "$at/"; rm -f "$at/backingFsBlockDev"; chown --reference="$at.before" "$at"; chmod --reference="$at.before" "$at"
      n=1
      for o in "$at"/*/opts.json.sized; do [ ! -f "$o" ] || mv "$o" "${o%.sized}"; done
      for o in $(sized "$at"); do n=$((n + 1)); said=$(xfs_quota -x -c "project -s -p ${o%/opts.json}/_data $n" "$at" 2>&1) || die "could not count what is in ${o%/opts.json}; Docker is stopped: $(echo "$said" | grep -v 'skipping special file' | tail -1)"; done
    fi
    keep; mkdir -p "$(dirname "$CONF")"; printf 'image=%s\nat=%s\n' "$image" "$at" > "$CONF"
    if systemd; then
      cat > "$UNITS/ghostfleet-disk.service" <<UNIT
[Unit]
Description=ghostfleet: the disk of the people's spaces
Before=docker.service
RequiresMountsFor=$(dirname "$image")
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$KEEP mount
[Install]
WantedBy=multi-user.target
UNIT
      mkdir -p "$UNITS/docker.service.d"
      printf '[Unit]\nRequires=ghostfleet-disk.service\nAfter=ghostfleet-disk.service\n' > "$UNITS/docker.service.d/ghostfleet-disk.conf"
      systemctl daemon-reload; systemctl enable --now ghostfleet-disk.service >/dev/null 2>&1; start
    else echo "disk.sh: no systemd here: start Docker again yourself, and have \`$KEEP mount\` run before it every time"; fi
    echo "disk.sh: $size for the people's files, at $at. Until Docker takes a size on it (disk.sh status) no space should start"
    [ ! -d "$at.before" ] || echo "disk.sh: the volumes as they were are in $at.before; remove it when everything is seen to work"
    ;;
  mount)
    conf || die "not set up ($CONF)"
    if mounted "$at"; then echo "disk.sh: mounted already"
    else
      [ -f "$image" ] || die "$image is gone; Docker must not start without it"
      do_mount "$image" "$at"
      echo "disk.sh: $image at $at"
    fi
    # A space that was made with a limit needs the node to start, also after `speed off`. And with a limit that does
    # not take, this fails, and Docker, which requires it, waits with every space.
    if [ -n "$all" ]; then hold; echo "disk.sh: all spaces together held to $all, each to $each"; else node || :; fi
    ;;
  speed)
    conf || die "the people's files have no disk of their own yet (disk.sh setup). On the machine's own disk a limit makes everybody else on it wait for the one who is held back, so none was set"
    mounted "$at" || die "the people's own disk is not mounted at $at; no limit was set"
    if [ "${2:-}" = off ]; then
      let_go; sed -i '/^all=/d; /^each=/d; /^group=/d' "$CONF"
      echo "disk.sh: the spaces together have no limit on the disk's speed. One that was made with a limit of its own keeps that until its container is made anew (archive, then start)"
      exit 0
    fi
    [ $# = 7 ] && [ "$2" = all ] && [ "$5" = each ] || die "usage: disk.sh speed all <read> <write> each <read> <write>, each in MB/s and operations a second, like 16/2000; or disk.sh speed off"
    for v in "$3" "$4" "$6" "$7"; do echo "$v" | grep -Eq '^[1-9][0-9]{0,4}/[1-9][0-9]{1,6}$' || die "'$v' is not a speed, like 16/2000 (MB/s and operations a second)"; done
    { [ "${6%/*}" -le "${3%/*}" ] && [ "${6#*/}" -le "${3#*/}" ] && [ "${7%/*}" -le "${4%/*}" ] && [ "${7#*/}" -le "${4#*/}" ]; } || die "one space may not have more than all of them together"
    straight "$at" || die "the loop device of $at does not write straight through on this machine (losetup --direct-io=on), so a limit would not hold what a space writes; none was set"
    [ "$(cat "$CGROUPS/cgroup.controllers" 2>/dev/null | grep -cw io)" = 1 ] || die "this kernel gives no limit on a disk's speed here (no io controller, cgroup v2); none was set"
    driver=$(docker info --format '{{.CgroupDriver}}' 2>/dev/null) || die "Docker is not answering"
    was=$group; case "$driver" in systemd) group=ghostfleetspaces.slice ;; cgroupfs) group=/ghostfleetspaces ;; *) die "Docker keeps its groups in a way this does not know ($driver)" ;; esac
    [ "$was" = "$group" ] || { new=$group; group=$was; let_go; group=$new; }
    # Tried before it is written down: a line that does not take would keep Docker from starting next time.
    all="$3 $4"; each="$6 $7"; (hold) || { let_go; exit 1; }
    keep; { sed '/^all=/d; /^each=/d; /^group=/d' "$CONF"; printf 'all=%s\neach=%s\ngroup=%s\n' "$all" "$each" "$group"; } > "$CONF.new"; chmod 0644 "$CONF.new"; mv "$CONF.new" "$CONF"
    echo "disk.sh: all spaces together: read ${3%/*} MB/s and ${3#*/} operations, write ${4%/*} MB/s and ${4#*/}, from now on and before Docker at every start"
    echo "disk.sh: each space: read ${6%/*} MB/s and ${6#*/}, write ${7%/*} MB/s and ${7#*/}, from when its container is made (for one that is there: archive, then start)"
    ;;
  status)
    conf || { echo "disk.sh: not set up: a person's files have no limit" >&2; exit 3; }
    mounted "$at" || { echo "disk.sh: $at is not the people's disk; no space should start" >&2; exit 3; }
    # Docker's own answer, when it can be asked: a volume with a size, made and taken away.
    if [ "$(id -u)" = 0 ] && docker info >/dev/null 2>&1; then
      docker volume create --opt size=16m ghostfleet-disk-check >/dev/null 2>&1 || { echo "disk.sh: Docker takes no size for a volume on $at; a person's files would have no limit" >&2; exit 3; }
      docker volume rm ghostfleet-disk-check >/dev/null
    fi
    if [ -n "$all" ]; then
      is_straight "$at" || { echo "disk.sh: the loop device of $at does not write straight through, so the limit on the spaces' speed does not hold" >&2; exit 3; }
      held || { echo "disk.sh: the spaces together are not held to $all; run \`$KEEP mount\`" >&2; exit 3; }
      echo "disk.sh: all spaces together held to $all, each to $each (read, write; MB/s and operations a second)"
    fi
    df -Pk "$at" | awk 'NR == 2 { printf "disk.sh: %.1f GB of %.1f GB free for the people'"'"'s files\n", $4 / 1048576, $2 / 1048576 }'
    ;;
  undo)
    # Back to volumes with no limit, with what is in them now.
    conf || die "not set up"
    [ -z "$(docker ps -q 2>/dev/null)" ] || die "stop every container first"
    used=$(df -Pk "$at" | awk 'NR == 2 {print $3}'); free=$(df -Pk "$(dirname "$image")" | awk 'NR == 2 {print $4}')
    [ "$free" -gt $((used + 1024 * 1024)) ] || die "no room to copy them out: $((used / 1048576)) GB used, $((free / 1048576)) GB free"
    let_go
    if systemd; then systemctl stop docker.socket docker; else [ ! -e /var/run/docker.pid ] || { kill "$(cat /var/run/docker.pid)"; while [ -e /var/run/docker.pid ]; do sleep 0.3; done; }; fi
    rm -rf "$at.out"; mkdir "$at.out"; cp -a "$at/." "$at.out/"; rm -f "$at.out/backingFsBlockDev"
    chown --reference="$at" "$at.out"; chmod --reference="$at" "$at.out"
    for o in $(sized "$at.out"); do cp -p "$o" "$o.sized"; sed 's/"Size":[0-9]*/"Size":0/' "$o.sized" > "$o"; done
    umount "$at"; rmdir "$at"; mv "$at.out" "$at"
    rm -f "$UNITS/docker.service.d/ghostfleet-disk.conf" "$UNITS/ghostfleet-disk.service" "$CONF"
    if systemd; then systemctl daemon-reload; start; fi
    echo "disk.sh: undone; the old disk is still in $image, remove it when everything is seen to work"
    [ -z "$each" ] || echo "disk.sh: a space that was made with a limit on its speed keeps that, which on this disk is worse than none, and after a restart of the machine it does not start: make its container anew (archive, then start)"
    echo "disk.sh: nobody's files have a limit now; take \"disk\" out of provisioner.json, or no new space can be made"
    rm -f "$KEEP"; rmdir "$(dirname "$KEEP")" 2>/dev/null || :
    ;;
  *) echo "usage: disk.sh setup <size, like 40G> [--move] | mount | status | undo | speed all <read> <write> each <read> <write> | speed off" >&2; exit 2 ;;
esac
