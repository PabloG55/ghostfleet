#!/usr/bin/env bash
# Runs INSIDE the rig that ee/install/test/vm-rig.sh boots: Ubuntu 24.04 with systemd as init,
# Docker with userns-remap, nftables and Node 22. It does what a company admin would do with
# `npx ghostfleet-cli`, from where npx would have unpacked the package, and checks each claim
# against the machine rather than against what the installer printed:
#   a dry run changes nothing; the install comes up and answers over HTTPS from the company's
#   own CA; every path has the owner and mode of the layout; a second run changes nothing;
#   uninstall leaves the machine as it found it.
# Pieces other workers own and have not landed yet are stubbed (rig/stubs/), and the run says
# which. Exit status: 0 when every check passed, 1 when any failed (the FAIL lines name them).
set -uo pipefail
PKG="$1"
RIG="$(cd "$(dirname "$0")" && pwd -P)"
DOMAIN=ghosts.acme.example
FAILS=0
ok()    { printf '  ok    %s\n' "$1"; }
bad()   { printf '  FAIL  %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else bad "$what"; fi; }
say()   { printf '\n== %s\n' "$*"; }
gf()    { node "$PKG/bin/npx-install.mjs" "$@"; }

# Everything the install could change, as sorted text: users, groups, files, units, Docker
# objects and the nft tables. Equal before and after is the claim "nothing changed".
# The tables iptables-nft keeps for dockerd itself (ip and ip6: filter, nat, raw, mangle,
# security) are left out: dockerd makes `table ip raw` the first time a container joins its
# bridge (here, the Team web build) and never takes it away, so it is the state of Docker,
# which was here before the install and stays after it. The installer's own table,
# inet ghostfleet_team, is in the list and is also checked by name.
snap() {
  {
    getent passwd ghostfleet ghostfleet-prov; getent group ghostfleet docker
    for p in /etc/ghostfleet /opt/ghostfleet /var/lib/ghostfleet /var/lib/ghostfleet-prov /run/ghostfleet-prov; do
      [ -e "$p" ] && find "$p" -printf '%p %m %u:%g %s\n'
    done
    find /etc/systemd/system -name 'ghostfleet*' -printf '%p %m %s\n'
    systemctl list-units --all --no-legend --plain 'ghostfleet*'
    docker ps -a --format 'container {{.Names}} {{.Image}}'
    docker images --no-trunc --format 'image {{.ID}} {{.Repository}}:{{.Tag}}'
    docker volume ls --format 'volume {{.Name}}'
    docker network ls --format 'network {{.Name}}'
    nft list tables | grep -vE '^table ip6? (filter|nat|raw|mangle|security)$'
  } 2>/dev/null | sort
}

say "the machine"
. /etc/os-release; echo "$PRETTY_NAME, systemd $(systemctl --version | head -1 | cut -d' ' -f2), $(docker --version), node $(node --version), $(nft --version)"
echo "docker security options: $(docker info --format '{{json .SecurityOptions}}')"

say "stubs for what has not landed yet"
stub() {   # stub <path in package> <stub file> <why>
  if [ -e "$PKG/$1" ]; then echo "  real  $1"; return; fi
  mkdir -p "$(dirname "$PKG/$1")"; cp "$RIG/stubs/$2" "$PKG/$1"; chmod 0755 "$PKG/$1"
  echo "  STUB  $1   ($3)"
}
stub ee/ghosts-team/net/firewall.sh        firewall.sh     'the sub-lead'"'"'s, not landed'
stub ee/ghosts-team/space/build.sh         build.sh        'the sub-lead'"'"'s, not landed'
stub ee/ghosts-team/provisioner/provisioner.mjs provisioner.mjs 'the sub-lead'"'"'s, not landed'
if grep -q "invite-admin" "$PKG/ee/team/server/admin-cli.mjs"; then echo "  real  admin-cli.mjs invite-admin"
else
  mv "$PKG/ee/team/server/admin-cli.mjs" "$PKG/ee/team/server/admin-cli.real.mjs"
  cp "$RIG/stubs/admin-cli.mjs" "$PKG/ee/team/server/admin-cli.mjs"
  echo "  STUB  admin-cli.mjs invite-admin   (not landed; every other verb is the real admin-cli)"
fi

say "the company's own CA, and a certificate for $DOMAIN"
mkdir -p /root/ca && cd /root/ca || exit 99
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 -subj '/CN=Acme rig CA' \
  -keyout ca.key -out ca.pem 2>/dev/null
openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=$DOMAIN" -keyout ghosts.key -out ghosts.csr 2>/dev/null
printf 'subjectAltName=DNS:%s\n' "$DOMAIN" > san.ext
openssl x509 -req -in ghosts.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile san.ext -out ghosts.pem 2>/dev/null
openssl x509 -in ghosts.pem -noout -subject -issuer -ext subjectAltName | sed 's/^/  /'
cd / || exit 99
ANSWERS=(--domain "$DOMAIN" --https private --cert /root/ca/ghosts.pem --key /root/ca/ghosts.key --admin Ana)

say "install --dry-run"
BEFORE="$(snap)"; BEFORE_ALL="$BEFORE"
touch /root/.marker; sleep 1
gf install "${ANSWERS[@]}" --dry-run > /root/dry.txt 2>&1; rc=$?
echo "  exit $rc, $(wc -l < /root/dry.txt) lines printed (the whole of it is in the rig log's appendix)"
grep -E '^  [a-z]|Dry run' /root/dry.txt | sed 's/^/  | /'
check "the dry run exits 0" [ "$rc" = 0 ]
check "the dry run printed team.env in full" grep -q 'GFW_PUBLIC_ORIGIN=https://ghosts.acme.example' /root/dry.txt
check "...and every unit" grep -q 'ExecStart=/usr/bin/env node /opt/ghostfleet/current/ee/team/server/index.mjs' /root/dry.txt
check "...and never the private key" sh -c '! grep -qF "$(sed -n 2p /root/ca/ghosts.key)" /root/dry.txt'
check "the dry run changed nothing: users, files, units, Docker, nft" [ "$BEFORE" = "$(snap)" ]
NEWER="$(find /etc /opt /var/lib /usr/local -xdev -newer /root/.marker -not -path '/var/lib/systemd/*' -not -path '/var/lib/docker*' 2>/dev/null)"
check "...and wrote no file anywhere under /etc /opt /var/lib /usr/local" [ -z "$NEWER" ]
[ -n "$NEWER" ] && echo "$NEWER" | head -10 | sed 's/^/    written: /'

say "install (private HTTPS, the company's CA)"
start=$(date +%s)
gf install "${ANSWERS[@]}" --yes > /root/install.txt 2>&1; rc=$?
sed -e 's/join#[0-9a-zA-Z_-]*/join#<the invite token>/' /root/install.txt | grep -vE '^\s*(\.\.\.|Progress|Downloading|Packages:|\+{3,}|[│├└]|$)' | tail -60 | sed 's/^/  | /'
echo "  exit $rc after $(( $(date +%s) - start ))s"
check "the install exits 0" [ "$rc" = 0 ]
check "it printed the first admin's invite once" [ "$(grep -c 'join#' /root/install.txt)" -ge 1 ]

say "HTTPS through Caddy, trusted by the company's CA only"
code="$(curl -sS --cacert /root/ca/ca.pem --resolve "$DOMAIN:443:127.0.0.1" -o /root/health.json -w '%{http_code}' "https://$DOMAIN/api/health")"
echo "  curl --cacert ca.pem --resolve $DOMAIN:443:127.0.0.1 https://$DOMAIN/api/health"
echo "  → HTTP $code $(cat /root/health.json 2>/dev/null)"
check "GET https://$DOMAIN/api/health answers 200" [ "$code" = 200 ]
check "...and without the CA, curl refuses the certificate" sh -c "! curl -sS --resolve $DOMAIN:443:127.0.0.1 -o /dev/null https://$DOMAIN/api/health"
redir="$(curl -sS --resolve "$DOMAIN:80:127.0.0.1" -o /dev/null -w '%{http_code} %{redirect_url}' "http://$DOMAIN/api/health")"
echo "  http://$DOMAIN/api/health → $redir"
check "plain HTTP on :80 redirects to HTTPS" sh -c "echo '$redir' | grep -q '^30[18] https://$DOMAIN/'"
check "the Team server listens on loopback only" sh -c "ss -ltn | grep -q '127.0.0.1:8790' && ! ss -ltn | grep -qE '(0.0.0.0|\\*|\\[::\\]):8790'"

say "the layout: owners and modes"
row() {   # row <path> <owner:group> <mode>
  local got; got="$(stat -c '%U:%G %a' "$1" 2>/dev/null || echo missing)"
  printf '  %-58s %s\n' "$1" "$got"
  [ "$got" = "$2 $3" ] || bad "$1 is $got, not $2 $3"
}
row /etc/ghostfleet/provisioner.json  root:ghostfleet 640
row /etc/ghostfleet/provisioner.token root:ghostfleet 440
row /etc/ghostfleet/team.key          root:ghostfleet 440
row /etc/ghostfleet/team.env          root:ghostfleet 640
row /etc/ghostfleet/Caddyfile         root:root 644
row /etc/ghostfleet/tls/key.pem       root:root 640
row /var/lib/ghostfleet/team          ghostfleet:ghostfleet 700
row /var/lib/ghostfleet/caddy         root:root 700
row /opt/ghostfleet/current/ee/team/server/index.mjs root:root 644
row /run/ghostfleet-prov              ghostfleet-prov:ghostfleet 750
for s in firewall provisioner team caddy; do row "/etc/systemd/system/ghostfleet-$s.service" root:root 644; done
echo "  current -> $(readlink /opt/ghostfleet/current)"
check "the release is read-only to everyone but root" sh -c '[ -z "$(find /opt/ghostfleet/releases -not -type l \( -perm /022 -o ! -user root \) 2>/dev/null)" ]'
echo "  provisioner.json: $(tr -d '\n ' < /etc/ghostfleet/provisioner.json)"
check "provisioner.json names the image by its bare id, and Docker has it" sh -c \
  'img="$(node -p "require(\"/etc/ghostfleet/provisioner.json\").image")"; echo "$img" | grep -qE "^sha256:[0-9a-f]{64}$" && docker image inspect "$img"'

say "the users: only ghostfleet-prov can reach Docker"
echo "  $(id ghostfleet)"; echo "  $(id ghostfleet-prov)"; echo "  $(getent group docker)"
check "docker's only member is ghostfleet-prov" [ "$(getent group docker | cut -d: -f4)" = ghostfleet-prov ]
check "ghostfleet-prov's primary group is ghostfleet" [ "$(id -gn ghostfleet-prov)" = ghostfleet ]
check "the Team server's user cannot use Docker" sh -c '! runuser -u ghostfleet -- docker info'
prov="$(runuser -u ghostfleet -- sh -c 'curl -sS --unix-socket /run/ghostfleet-prov/provisioner.sock -H "Authorization: Bearer $(cat /etc/ghostfleet/provisioner.token)" http://provisioner/v1/spaces')"
echo "  as ghostfleet, GET /v1/spaces on the provisioner's socket, with the token → $prov"
check "the Team server's user reaches the provisioner with the token" sh -c "echo '$prov' | grep -q '\"spaces\"'"
noauth="$(runuser -u ghostfleet -- curl -sS -o /dev/null -w '%{http_code}' --unix-socket /run/ghostfleet-prov/provisioner.sock http://provisioner/v1/spaces)"
check "...and without it is refused (HTTP $noauth)" [ "$noauth" = 401 ]
stat -c '  %n %U:%G %a' /run/ghostfleet-prov/provisioner.sock 2>/dev/null

say "the services, and how much systemd lets each one do"
for s in firewall provisioner team caddy; do
  st="$(systemctl is-active "ghostfleet-$s.service")"; en="$(systemctl is-enabled "ghostfleet-$s.service")"
  printf '  ghostfleet-%-12s %-8s %-8s exposure %s\n' "$s" "$st" "$en" \
    "$(systemd-analyze security "ghostfleet-$s.service" --no-pager 2>/dev/null | tail -1 | sed 's/.*exposure level for [^:]*: //')"
  check "ghostfleet-$s is active and enabled" [ "$st/$en" = active/enabled ]
done
check "the firewall unit loaded the nft table" nft list table inet ghostfleet_team
journalctl -u ghostfleet-provisioner -u ghostfleet-team --no-pager -o cat -n 6 2>/dev/null | sed 's/^/  log: /'

say "Caddy's container"
CADDY_IMG="$(grep -oE 'caddy:2@sha256:[0-9a-f]{64}' /etc/systemd/system/ghostfleet-caddy.service | head -1)"
docker inspect ghostfleet-caddy --format '  net={{.HostConfig.NetworkMode}} userns={{.HostConfig.UsernsMode}} readonly={{.HostConfig.ReadonlyRootfs}} capdrop={{.HostConfig.CapDrop}} capadd={{.HostConfig.CapAdd}} securityopt={{.HostConfig.SecurityOpt}} user="{{.Config.User}}"  image={{.Config.Image}}'
check "Caddy: read-only, all caps dropped but NET_BIND_SERVICE, no-new-privileges, pinned" sh -c \
  "docker inspect ghostfleet-caddy --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}} {{.HostConfig.SecurityOpt}} {{.Config.Image}}' | grep -qE '^true \[ALL\] \[(CAP_)?NET_BIND_SERVICE\] \[no-new-privileges:true\] caddy:2@sha256:'"
check "...its data volume is labelled ghostfleet.team=1" sh -c '[ "$(docker volume inspect ghostfleet-caddy-data --format "{{index .Labels \"ghostfleet.team\"}}")" = 1 ]'
echo "  volume ghostfleet-caddy-data: $(docker volume inspect ghostfleet-caddy-data --format '{{json .Options}}')"
check "...and keeps its data in /var/lib/ghostfleet/caddy" sh -c '[ "$(docker volume inspect ghostfleet-caddy-data --format "{{.Options.device}}")" = /var/lib/ghostfleet/caddy ]'
w="$(docker exec ghostfleet-caddy sh -c 'touch /data/.rig && rm /data/.rig && echo writable || echo NOT writable' 2>&1)"
echo "  /data inside Caddy: $w"
check "...and Caddy can write its data volume" [ "$w" = writable ]
echo "  what Caddy has written there: $(cd /var/lib/ghostfleet/caddy && find . -mindepth 1 -printf '%p %u:%g %m, ' 2>/dev/null | cut -c1-300)"
journalctl -u ghostfleet-caddy --no-pager -o cat 2>/dev/null | grep -iE '"level":"(error|warn)"' | head -5 | cut -c1-220 | sed 's/^/  caddy: /'
# Decision 4, measured: why Caddy is uid 0 holding one capability rather than a non-root user.
# Under userns-remap, --network host needs --userns host. The image gives /usr/bin/caddy the
# file capability cap_net_bind_service, which is the only way a non-root Caddy could bind a
# port below 1024 here; this asks whether it does, with no-new-privileges on and off.
for nnp in yes no; do
  o=(); [ "$nnp" = yes ] && o=(--security-opt no-new-privileges:true)
  r="$(docker run --rm --network host --userns host --user 65534:65534 --cap-drop ALL --cap-add NET_BIND_SERVICE "${o[@]}" \
        --read-only --tmpfs /tmp --tmpfs /config --tmpfs /data --entrypoint /bin/sh "$CADDY_IMG" \
        -c 'timeout 4 caddy respond --listen :444 ok >/tmp/o 2>&1; c=$?
            e="$(grep -oiE "permission denied|operation not permitted" /tmp/o | head -1)"
            if [ -n "$e" ]; then echo "refused ($e)"
            elif [ $c = 124 ] || [ $c = 143 ]; then echo "bound, and served until the 4s timeout"
            else echo "exit $c: $(tail -1 /tmp/o | cut -c1-160)"; fi' 2>&1 | tr '\n' ' ')"
  echo "  measured: Caddy as uid 65534, no-new-privileges=$nnp, bind :444 → $r"
done

say "install again, with no flags: the same install"
BEFORE="$(snap)"
gf install > /root/again.txt 2>&1; rc=$?
sed 's/^/  | /' /root/again.txt | tail -6
check "the second run exits 0 and says nothing changes" sh -c "[ $rc = 0 ] && grep -q 'Nothing to change' /root/again.txt"
check "...and nothing did" [ "$BEFORE" = "$(snap)" ]

say "uninstall"
gf uninstall --yes > /root/uninstall.txt 2>&1; rc=$?
sed 's/^/  | /' /root/uninstall.txt | tail -40
check "uninstall exits 0" [ "$rc" = 0 ]
check "it says nothing is left" grep -q '^  nothing\.' /root/uninstall.txt
check "no unit file and no unit loaded" sh -c '! ls /etc/systemd/system/ghostfleet-* && [ -z "$(systemctl list-units --all --no-legend --plain "ghostfleet*")" ]'
check "no ghostfleet or ghostfleet-prov user, no ghostfleet group" sh -c '! getent passwd ghostfleet && ! getent passwd ghostfleet-prov && ! getent group ghostfleet'
check "no files: /opt /etc /var/lib /run" sh -c '! ls -d /opt/ghostfleet /etc/ghostfleet /var/lib/ghostfleet /var/lib/ghostfleet-prov /run/ghostfleet-prov'
check "no container, network or volume labelled ghostfleet.team=1" sh -c \
  '[ -z "$(docker ps -aq --filter label=ghostfleet.team=1)$(docker network ls -q --filter label=ghostfleet.team=1)$(docker volume ls -q --filter label=ghostfleet.team=1)" ]'
check "no image it built or pulled" sh -c '[ -z "$(docker images -q ghostfleet-space)$(docker images -q --filter label=ghostfleet.team=1)$(docker images -q caddy)$(docker images -q node)" ]'
check "no nft table inet ghostfleet_team" sh -c '! nft list table inet ghostfleet_team'
AFTER="$(snap)"
check "the machine is as it was before the dry run" [ "$BEFORE_ALL" = "$AFTER" ]
[ "$BEFORE_ALL" = "$AFTER" ] || diff <(echo "$BEFORE_ALL") <(echo "$AFTER") | head -20 | sed 's/^/    /'

say "result: $FAILS failed"
printf '\n── appendix: the dry run, as printed ──\n'; cat /root/dry.txt
# Pass or fail, never the count: a status wraps at 256, and vm-rig.sh keeps 75 for its lock.
[ "$FAILS" = 0 ] || exit 1
