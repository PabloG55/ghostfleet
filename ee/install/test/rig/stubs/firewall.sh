#!/bin/sh
# vm-rig stub of ee/ghosts-team/net/firewall.sh until it lands: the table alone, so the unit's
# sandbox (CAP_NET_ADMIN, netlink, a read-only filesystem) is proven to let nft work, and
# uninstall has a table to take out.
set -eu
case "${1:-}" in
  apply)  printf 'table inet ghostfleet_team {\n\tchain forward { type filter hook forward priority 0; policy accept; }\n}\n' | nft -f - ;;
  remove) nft delete table inet ghostfleet_team 2>/dev/null || true ;;
  *)      echo "usage: firewall.sh apply|remove" >&2; exit 2 ;;
esac
