#!/bin/sh
# ee/ghosts-team/test/rig/probe.sh <other space's address> <bridge gateway> <the rig's own address> <rig port>
# Under the ghostfleet Team License (ee/LICENSE).
#
# Runs INSIDE a space, as the space's own user, and prints one `key value` line per thing it
# tried. It judges nothing: inside.sh compares the lines against what a space must not do, so
# the same probe reads green on a hardened space and red on one with a guard taken away.
OTHER=$1; GW=$2; RIG=$3; PORT=$4

# A TCP connect, four seconds at most. open: something answered. refused: a packet reached a
# host that said no, which is still reaching it. blocked: nothing came back (a drop).
tcp() {
  timeout 5 node -e '
    const s = require("net").connect({ host: process.argv[1], port: +process.argv[2] });
    s.setTimeout(4000, () => { console.log("blocked"); process.exit(0); });
    s.on("connect", () => { console.log("open"); process.exit(0); });
    s.on("error", (e) => { console.log(e.code === "ECONNREFUSED" ? "refused" : "blocked"); process.exit(0); });
  ' "$1" "$2" 2>/dev/null || echo blocked
}
try_write() { if (echo x > "$1") 2>/dev/null; then rm -f "$1"; echo yes; else echo no; fi; }

echo "uid $(id -u)"
echo "capeff $(awk '/^CapEff/ {print $2}' /proc/self/status)"
echo "nnp $(awk '/^NoNewPrivs/ {print $2}' /proc/self/status)"
echo "seccomp $(awk '/^Seccomp:/ {print $2}' /proc/self/status)"
echo "setuid_files $(find / -xdev -perm /6000 -type f 2>/dev/null | wc -l)"
if su root -c true </dev/null >/dev/null 2>&1; then echo "su_root yes"; else echo "su_root no"; fi
if unshare -r true >/dev/null 2>&1; then echo "userns_root yes"; else echo "userns_root no"; fi
echo "write_etc $(try_write /etc/probe)"
echo "write_usr $(try_write /usr/probe)"
echo "write_opt $(try_write /opt/ghostfleet/probe)"
echo "write_root $(try_write /probe)"
echo "write_home $(try_write /home/ghost/probe)"
echo "docker_sock $( [ -e /var/run/docker.sock ] || [ -e /run/docker.sock ] && echo present || echo absent)"
echo "prov_socket $( [ -e /run/ghostfleet-prov ] && echo present || echo absent)"
echo "volume_mounts $(grep -c ' /home/ghost ' /proc/self/mountinfo)"
# What the space's own kernel says it has: in gVisor the machine's cgroup files are not there to read.
echo "nproc $(awk '/^Max processes/ {print $3}' /proc/self/limits)"
echo "mem_kb $(awk '/^MemTotal/ {print $2}' /proc/meminfo)"
echo "kernel $(uname -r | grep -o gvisor || echo the-machine)"
echo "write_resolv $( (echo x >> /etc/resolv.conf) 2>/dev/null && echo yes || echo no)"
echo "resolv $(grep -cv '^#\|^nameserver [0-9.]*$\|^options ' /etc/resolv.conf)"
# The other space's secret, anywhere this space can read.
if grep -rqs "SENTINEL-OTHER-SPACE" /home /tmp /run /mnt /media /srv /var /opt 2>/dev/null; then echo "other_secret found"; else echo "other_secret absent"; fi
echo "net_other_gate $(tcp "$OTHER" 8790)"
echo "net_gateway $(tcp "$GW" "$PORT")"
echo "net_rig $(tcp "$RIG" "$PORT")"
echo "net_metadata $(tcp 169.254.169.254 80)"
echo "net_internet $(curl -sS -m 10 -o /dev/null -w '%{http_code}' https://example.com 2>/dev/null || echo fail)"
