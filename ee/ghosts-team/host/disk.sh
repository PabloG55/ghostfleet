#!/bin/sh
# ee/ghosts-team/host/disk.sh setup <size, like 40G> [--move] | mount | status | undo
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
# Run as root. Needs xfsprogs, and the machine's kernel to have xfs (a stock Ubuntu's does).
set -eu
CONF=${GHOSTFLEET_DISK_CONF:-/etc/ghostfleet/disk.conf}
UNITS=${GHOSTFLEET_UNITS:-/etc/systemd/system}
self=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/disk.sh
die() { echo "disk.sh: $*" >&2; exit 1; }
[ "${1:-}" = status ] || [ "$(id -u)" = 0 ] || die "needs root"
systemd() { command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; }
image="" at=""
conf() { [ -r "$CONF" ] || return 1; image=$(sed -n 's/^image=//p' "$CONF"); at=$(sed -n 's/^at=//p' "$CONF"); [ -n "$image" ] && [ -n "$at" ]; }
mounted() { awk -v m="$1" '$2 == m && $3 == "xfs" && $4 ~ /(^|,)(prjquota|pquota)(,|$)/ { f = 1 } END { exit !f }' /proc/mounts; }
# A container's /dev holds the loop devices there were when it started; the kernel hands out others.
loops() { n=0; while [ $n -lt 32 ]; do [ -e /dev/loop$n ] || mknod /dev/loop$n b 7 $n 2>/dev/null || :; n=$((n + 1)); done; }
# Not `nodev`: Docker sets a volume's size through a device node it keeps in that folder, and with
# nodev it finds "no quota support" on a disk that has it.
do_mount() { loops; mkdir -p "$2"; mount -t xfs -o loop,pquota,nosuid "$1" "$2" || die "could not mount $1 at $2 (does the kernel have xfs? modprobe xfs)"; }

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
    [ ! -e "$image" ] || die "$image exists; nothing was changed"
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
    fi
    mkdir -p "$(dirname "$CONF")"; printf 'image=%s\nat=%s\n' "$image" "$at" > "$CONF"
    if systemd; then
      cat > "$UNITS/ghostfleet-disk.service" <<UNIT
[Unit]
Description=ghostfleet: the disk of the people's spaces
Before=docker.service
RequiresMountsFor=$(dirname "$image")
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$self mount
[Install]
WantedBy=multi-user.target
UNIT
      mkdir -p "$UNITS/docker.service.d"
      printf '[Unit]\nRequires=ghostfleet-disk.service\nAfter=ghostfleet-disk.service\n' > "$UNITS/docker.service.d/ghostfleet-disk.conf"
      systemctl daemon-reload; systemctl enable --now ghostfleet-disk.service >/dev/null 2>&1; systemctl start docker
    else echo "disk.sh: no systemd here: start Docker again yourself, and have \`disk.sh mount\` run before it every time"; fi
    echo "disk.sh: $size for the people's files, at $at. Until Docker takes a size on it (disk.sh status) no space should start"
    [ ! -d "$at.before" ] || echo "disk.sh: the volumes as they were are in $at.before; remove it when everything is seen to work"
    ;;
  mount)
    conf || die "not set up ($CONF)"
    mounted "$at" && { echo "disk.sh: mounted already"; exit 0; }
    [ -f "$image" ] || die "$image is gone; Docker must not start without it"
    do_mount "$image" "$at"
    echo "disk.sh: $image at $at"
    ;;
  status)
    conf || { echo "disk.sh: not set up: a person's files have no limit" >&2; exit 3; }
    mounted "$at" || { echo "disk.sh: $at is not the people's disk; no space should start" >&2; exit 3; }
    # Docker's own answer, when it can be asked: a volume with a size, made and taken away.
    if [ "$(id -u)" = 0 ] && docker info >/dev/null 2>&1; then
      docker volume create --opt size=16m ghostfleet-disk-check >/dev/null 2>&1 || { echo "disk.sh: Docker takes no size for a volume on $at; a person's files would have no limit" >&2; exit 3; }
      docker volume rm ghostfleet-disk-check >/dev/null
    fi
    df -Pk "$at" | awk 'NR == 2 { printf "disk.sh: %.1f GB of %.1f GB free for the people'"'"'s files\n", $4 / 1048576, $2 / 1048576 }'
    ;;
  undo)
    # Back to volumes with no limit, with what is in them now.
    conf || die "not set up"
    [ -z "$(docker ps -q 2>/dev/null)" ] || die "stop every container first"
    used=$(df -Pk "$at" | awk 'NR == 2 {print $3}'); free=$(df -Pk "$(dirname "$image")" | awk 'NR == 2 {print $4}')
    [ "$free" -gt $((used + 1024 * 1024)) ] || die "no room to copy them out: $((used / 1048576)) GB used, $((free / 1048576)) GB free"
    if systemd; then systemctl stop docker.socket docker; else [ ! -e /var/run/docker.pid ] || { kill "$(cat /var/run/docker.pid)"; while [ -e /var/run/docker.pid ]; do sleep 0.3; done; }; fi
    rm -rf "$at.out"; mkdir "$at.out"; cp -a "$at/." "$at.out/"; rm -f "$at.out/backingFsBlockDev"
    chown --reference="$at" "$at.out"; chmod --reference="$at" "$at.out"
    umount "$at"; rmdir "$at"; mv "$at.out" "$at"
    rm -f "$UNITS/docker.service.d/ghostfleet-disk.conf" "$UNITS/ghostfleet-disk.service" "$CONF"
    if systemd; then systemctl daemon-reload; systemctl start docker; fi
    echo "disk.sh: undone; the old disk is still in $image, remove it when everything is seen to work"
    ;;
  *) echo "usage: disk.sh setup <size, like 40G> [--move] | mount | status | undo" >&2; exit 2 ;;
esac
