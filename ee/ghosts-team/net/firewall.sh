#!/bin/sh
# ee/ghosts-team/net/firewall.sh apply | remove | status
# Under the ghostfleet Team License (ee/LICENSE).
#
# Loads, removes or shows the nftables table that reduces every space's network to the part of
# the internet a person's work needs (ghostfleet-team.nft beside this file), and in a box the one
# that closes the cloud's metadata address (ghostfleet-box.nft). Run as root, by
# ghostfleet-firewall.service, before the provisioner starts; the installer's uninstall runs
# `remove`.
#
# IT ALSO OWNS THE SPACES' resolv.conf ($GHOSTFLEET_SPACE_RESOLV, /etc/ghostfleet/space-resolv.conf),
# the one file of the host a space is given, read-only (provisioner/spec.mjs). Docker's own resolver
# in a container works by address translation inside it, which gVisor does not apply, so a space has to
# be told a real name server. The installer writes the file when it knows the right one; with no file,
# apply writes the host's own servers. Where the host names only a loopback one (a container does) it
# stops and says which file to write: whom the spaces ask for names is somebody's to choose.
# The table's port-53 opening is filled from that file and from nothing else.
#
# apply is checked with `nft -c` before it is loaded, so a ruleset the kernel would refuse
# leaves the table that was there rather than none. It is one transaction and idempotent: each
# file replaces its own table.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
table="inet ghostfleet_team"
box="inet ghostfleet_box"
NFT=${NFT:-nft}
RESOLV=${GHOSTFLEET_SPACE_RESOLV:-/etc/ghostfleet/space-resolv.conf}
HOST_RESOLV=${GHOSTFLEET_HOST_RESOLV:-/run/systemd/resolve/resolv.conf /etc/resolv.conf}

need_root() {
  if [ "$(id -u)" != 0 ]; then echo "firewall.sh: $1 needs root" >&2; exit 1; fi
}
has_table() { $NFT list table $1 >/dev/null 2>&1; }
in_box() { case "${GHOSTFLEET_BOX:-}" in 1) return 0 ;; 0) return 1 ;; esac; [ -e /.dockerenv ] || [ -e /run/.containerenv ]; }
# The IPv4 name servers a file names, one a line. Four numbers of at most 255 and nothing else:
# what this prints goes into a ruleset.
servers() {
  awk '$1 == "nameserver" && $2 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ {
    n = split($2, a, "."); ok = n == 4; for (i = 1; i <= 4; i++) if (a[i] > 255) ok = 0; if (ok) print $2 }' "$1" 2>/dev/null
}
write_resolv() {
  found=""
  for f in $HOST_RESOLV; do
    found=$(servers "$f" | grep -v '^127\.' | head -n 3) || found=""
    [ -z "$found" ] || break
  done
  # No public ones in their place. In a container the file names only Docker's own resolver, and every
  # name a person's ghosts look up went to two companies nobody had chosen, with one line in a log.
  if [ -z "$found" ]; then
    echo "firewall.sh: this machine names no name server a space could use (only itself, in $HOST_RESOLV)." >&2
    echo "  Nothing was changed. Write the one its spaces shall ask, and run this again:" >&2
    echo "    mkdir -p $(dirname "$RESOLV") && echo 'nameserver <address>' > $RESOLV" >&2
    echo "  In a container it is the host's own: grep nameserver /run/systemd/resolve/resolv.conf, on the host." >&2
    exit 1
  fi
  mkdir -p "$(dirname "$RESOLV")"
  { echo "# The name servers of every person's space. ee/ghosts-team/net/firewall.sh apply reads this file."
    for s in $found; do echo "nameserver $s"; done
    echo "options timeout:3 attempts:2"; } > "$RESOLV.tmp"
  chmod 0644 "$RESOLV.tmp"; mv "$RESOLV.tmp" "$RESOLV"
  echo "firewall.sh: wrote $RESOLV (name servers: $(echo $found))"
}

case "${1:-}" in
  apply)
    need_root apply
    command -v "$NFT" >/dev/null 2>&1 || { echo "firewall.sh: nft is not installed (apt-get install nftables)" >&2; exit 1; }
    [ -e "$RESOLV" ] || write_resolv
    ns=$(servers "$RESOLV" | sort -u)
    [ -n "$ns" ] || { echo "firewall.sh: $RESOLV names no IPv4 name server; no space could look up a name" >&2; exit 1; }
    all=$(mktemp); trap 'rm -f "$all"' EXIT
    cat "$here/ghostfleet-team.nft" > "$all"
    for s in $ns; do echo "add element $table resolvers4 { $s }" >> "$all"; done
    if in_box; then cat "$here/ghostfleet-box.nft" >> "$all"; fi
    $NFT -c -f "$all"
    $NFT -f "$all"
    # Proof that it is there, in the unit's journal.
    has_table "$table" || { echo "firewall.sh: the table did not load" >&2; exit 1; }
    echo "firewall.sh: table $table loaded; spaces ask $(echo $ns) for names"
    if in_box; then
      has_table "$box" || { echo "firewall.sh: the box's table did not load" >&2; exit 1; }
      echo "firewall.sh: table $box loaded; the metadata address is closed to this box"
    fi
    ;;
  remove)
    need_root remove
    for t in "$table" "$box"; do
      if has_table "$t"; then $NFT delete table $t; echo "firewall.sh: table $t removed"; else echo "firewall.sh: no table $t"; fi
    done
    ;;
  status)
    has_table "$table" || { echo "firewall.sh: no table $table" >&2; exit 3; }
    $NFT list table $table
    if in_box; then has_table "$box" || { echo "firewall.sh: no table $box" >&2; exit 3; }; $NFT list table $box; fi
    ;;
  *)
    echo "usage: firewall.sh apply | remove | status" >&2; exit 2
    ;;
esac
