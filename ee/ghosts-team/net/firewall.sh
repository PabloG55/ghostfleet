#!/bin/sh
# ee/ghosts-team/net/firewall.sh apply | remove | status
# Under the ghostfleet Team License (ee/LICENSE).
#
# Loads, removes or shows the one nftables table that reduces every space's network to "the
# internet" (ghostfleet-team.nft beside this file). Run as root, by ghostfleet-firewall.service,
# before the provisioner starts; the installer's uninstall runs `remove`.
#
# apply is checked with `nft -c` before it is loaded, so a ruleset the kernel would refuse
# leaves the table that was there rather than none. It is idempotent: the file flushes its own
# table first.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
rules="$here/ghostfleet-team.nft"
table="inet ghostfleet_team"
NFT=${NFT:-nft}

need_root() {
  if [ "$(id -u)" != 0 ]; then echo "firewall.sh: $1 needs root" >&2; exit 1; fi
}
has_table() { $NFT list table $table >/dev/null 2>&1; }

case "${1:-}" in
  apply)
    need_root apply
    command -v "$NFT" >/dev/null 2>&1 || { echo "firewall.sh: nft is not installed (apt-get install nftables)" >&2; exit 1; }
    $NFT -c -f "$rules"
    $NFT -f "$rules"
    # Proof that it is there, in the unit's journal.
    has_table || { echo "firewall.sh: the table did not load" >&2; exit 1; }
    echo "firewall.sh: table $table loaded"
    ;;
  remove)
    need_root remove
    if has_table; then $NFT delete table $table; echo "firewall.sh: table $table removed"; else echo "firewall.sh: no table $table"; fi
    ;;
  status)
    if has_table; then $NFT list table $table; else echo "firewall.sh: no table $table" >&2; exit 3; fi
    ;;
  *)
    echo "usage: firewall.sh apply | remove | status" >&2; exit 2
    ;;
esac
