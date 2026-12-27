#!/bin/sh
# ee/ghosts-team/host/box.sh args | profile | note <box> | check <box>
# Under the ghostfleet Team License (ee/LICENSE).
#
# For an install that is a container ("the box") beside somebody else's work, run on the machine that
# carries both. On a VM of the company's own there is no box and none of this is needed.
#
#   args     what `docker run` needs for the box, one line; the rig runs with exactly these
#   profile  loads ghostfleet-box.apparmor (root; does nothing where the machine has no AppArmor)
#   note     writes down every OTHER container as it is now, for check to compare with
#   check    one line: is every space healthy, is every wall there, and is what stands beside untouched.
#            Exit 0 or 1. It reads, and changes nothing but a 16 MB trial volume in the box's own Docker
#
# WHY NOT --privileged. It hands the box's root the machine's own disk, its kernel modules and its
# reboot. What a box needs is less: SYS_ADMIN and MKNOD (the inner Docker mounts and makes device
# nodes, gVisor builds its sandbox, disk.sh mounts the people's disk), NET_ADMIN and NET_RAW (bridges,
# the firewall), SYS_PTRACE (without it no space starts), and the usual ones of a Docker container; and
# of devices, loop ones alone. The filters it runs without (seccomp, masked paths) are ones the inner
# Docker cannot live in.
#
# GHOSTFLEET_LEAVE_DISK_GB and GHOSTFLEET_LEAVE_MEM_MB (30 and 2048): what must stay free here.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
NOTE=${GHOSTFLEET_BOX_NOTE:-/var/lib/ghostfleet-box/beside}
CAPS="SYS_ADMIN NET_ADMIN NET_RAW NET_BIND_SERVICE CHOWN DAC_OVERRIDE FOWNER FSETID KILL MKNOD SETUID SETGID SETPCAP SETFCAP SYS_CHROOT SYS_PTRACE AUDIT_WRITE"
die() { echo "box.sh: $*" >&2; exit 2; }
armored() { docker info --format '{{json .SecurityOptions}}' 2>/dev/null | grep apparmor >/dev/null; }
# name, id, when it started, how often it restarted, and its own word on its health. `index`, because a
# container with no health check has no such field, and `.State.Health` then prints an empty line.
beside() { docker ps -aq --no-trunc | while read -r id; do docker inspect "$id" --format '{{.Name}} {{.Id}} {{.State.StartedAt}} {{.RestartCount}} {{.State.Status}} {{with index .State "Health"}}{{.Status}}{{else}}-{{end}}' 2>/dev/null || :; done | sed 's#^/##' | awk -v b="$1" '$1 != b' | sort; }

# Run in the box: a line for each thing wrong, and at the end `spaces <up> <stopped>`.
inside() { cat <<'IN'
H=/opt/ghostfleet/current/ee/ghosts-team
t() { timeout 20 "$@" >/dev/null 2>&1; }
[ -d $H/host ] || { echo "it has no release with these scripts ($H)"; exit; }
t docker info || { echo "its Docker does not answer"; exit; }
t sh $H/host/gvisor.sh status || echo "the sandbox (gvisor.sh status)"
t sh $H/host/disk.sh status || echo "the people's disk (disk.sh status)"
t sh $H/net/firewall.sh status || echo "the firewall (firewall.sh status)"
up=0; off=0
for c in $(docker ps -a --filter label=ghostfleet.team=1 --format '{{.Names}}'); do
  set -- $(docker inspect "$c" --format '{{.State.Status}} {{.HostConfig.Runtime}} {{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
  case "$1" in
    exited|created) off=$((off + 1)) ;;
    running)
      [ "$2" = ghostfleet-space ] || echo "$c runs outside the sandbox ($2)"
      # The gate refuses who has no token: 401 is a gate that is alive.
      a=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://$3:8790/api/ghosts"); if [ "$a" = 401 ]; then up=$((up + 1)); else echo "$c does not answer"; fi ;;
    *) echo "$c is $1" ;;
  esac
done
echo "spaces $up $off"
IN
}

case "${1:-}" in
  args)
    printf -- '--cap-drop ALL'; for c in $CAPS; do printf -- ' --cap-add %s' "$c"; done
    printf -- ' --security-opt seccomp=unconfined --security-opt systempaths=unconfined --device /dev/loop-control --device-cgroup-rule "b 7:* rwm"'
    if armored; then printf -- ' --security-opt apparmor=ghostfleet-box'; fi
    echo ;;
  profile)
    [ "$(id -u)" = 0 ] || die "profile needs root"
    armored || { echo "box.sh: Docker uses no AppArmor on this machine; the box runs without that wall"; exit 0; }
    install -m 0644 "$here/ghostfleet-box.apparmor" /etc/apparmor.d/ghostfleet-box
    apparmor_parser -r /etc/apparmor.d/ghostfleet-box && echo "box.sh: the profile ghostfleet-box is loaded, and will be at every start" ;;
  note)
    [ -n "${2:-}" ] || die "note <box>"
    mkdir -p "$(dirname "$NOTE")"; beside "$2" > "$NOTE.tmp"; mv "$NOTE.tmp" "$NOTE"
    ! grep '^ *$' "$NOTE" >/dev/null || die "could not read the other containers"
    echo "box.sh: noted $(wc -l < "$NOTE" | tr -d ' ') containers beside $2" ;;
  check)
    box=${2:-}; [ -n "$box" ] || die "check <box>"
    bad=""; no() { bad="$bad${bad:+; }$*"; }
    spaces="no answer"
    if [ "$(docker inspect "$box" --format '{{.State.Running}}' 2>/dev/null)" != true ]; then no "the box is not running"
    else
      out=$(inside | docker exec -i "$box" sh -s 2>/dev/null) || :
      spaces=$(echo "$out" | sed -n 's/^spaces \([0-9]*\) \([0-9]*\)$/\1 up, \2 stopped/p'); [ -n "$spaces" ] || spaces="not counted"
      while read -r l; do case "$l" in spaces\ *|"") ;; *) no "$l" ;; esac; done <<L
$out
L
      [ -n "$out" ] || no "the box gave no answer"
    fi
    if [ -r "$NOTE" ]; then
      now=$(mktemp); trap 'rm -f "$now"' EXIT; beside "$box" > "$now"
      # Changed, gone, or sick. A container that is new is somebody else's business.
      while read -r n id at re st he; do
        l=$(awk -v n="$n" '$1 == n' "$now")
        if [ -z "$l" ]; then no "$n is gone"; elif [ "$l" != "$n $id $at $re $st $he" ]; then no "$n was: $st $he, started $at; is: $(echo "$l" | awk '{print $5, $6 ", started " $3}')"; fi
      done < "$NOTE"
      same="$(wc -l < "$NOTE" | tr -d ' ') beside as noted"
    else no "nothing noted to compare with (box.sh note $box)"; same="not compared"; fi
    root=$(docker info --format '{{.DockerRootDir}}'); [ -d "$root" ] || root=/
    disk=$(df -Pk "$root" | awk 'NR == 2 {print int($4 / 1048576)}'); mem=$(awk '/^MemAvailable/ {print int($2 / 1024)}' /proc/meminfo 2>/dev/null || :); mem=${mem:-0}
    [ "$disk" -ge "${GHOSTFLEET_LEAVE_DISK_GB:-30}" ] || no "only $disk GB of disk free"
    [ "$mem" -ge "${GHOSTFLEET_LEAVE_MEM_MB:-2048}" ] || no "only $mem MB of memory free"
    if [ -z "$bad" ]; then echo "OK: spaces $spaces; $same; $disk GB of disk and $mem MB of memory free"; else echo "NOT OK: $bad (spaces $spaces)"; exit 1; fi ;;
  *) echo "usage: box.sh args | profile | note <box> | check <box>" >&2; exit 2 ;;
esac
