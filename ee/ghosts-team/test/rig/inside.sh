#!/bin/bash
# ee/ghosts-team/test/rig/inside.sh: the isolation rows, run as root INSIDE the rig (a stand-in
# for the company's VM). Under the ghostfleet Team License (ee/LICENSE). isolation-rig.sh starts
# the rig, copies the sources to /src, loads the space image and runs this.
#
# Every row runs twice. GREEN: as shipped, it must hold. RED: with its guard taken away (the
# firewall table removed; a provisioner whose docker flags lost --user, --cap-drop ALL,
# no-new-privileges, --read-only and --pids-limit) the same probe must see the difference. A
# row that cannot go red proves nothing, so a red that does not show is a failure too.
set -uo pipefail
SRC=/src/ee/ghosts-team
TAG=ghostfleet-space:rig
SOCK=/run/ghostfleet-prov/provisioner.sock
TOKF=/etc/ghostfleet/provisioner.token
PORT=9911
fail=0
pass() { echo "PASS  $*"; }
bad() { echo "FAIL  $*"; fail=1; }
row() { if [ "$2" = "$3" ]; then pass "$1 ($3)"; else bad "$1: want $2, got $3"; fi; }
redrow() { if [ -z "$3" ]; then bad "$1: the probe gave nothing, so it cannot show red"; elif [ "$2" != "$3" ]; then echo "RED   $1 went red without its guard ($3)"; else bad "$1 stayed '$3' with its guard removed: the row cannot see it"; fi; }
val() { awk -v k="$1" '$1 == k { $1 = ""; sub(/^ /, ""); print; exit }' <<< "$2"; }
tcp() {
  timeout 5 node -e '
    const s = require("net").connect({ host: process.argv[1], port: +process.argv[2] });
    s.setTimeout(4000, () => { console.log("blocked"); process.exit(0); });
    s.on("connect", () => { console.log("open"); process.exit(0); });
    s.on("error", (e) => { console.log(e.code === "ECONNREFUSED" ? "refused" : "blocked"); process.exit(0); });
  ' "$1" "$2" 2>/dev/null || echo blocked
}
# The Team server's side of the socket: a user in group ghostfleet, with the token.
prov() { runuser -u teamsrv -- curl -sS --unix-socket "${3:-$SOCK}" -H "Authorization: Bearer $(cat $TOKF)" -X "$1" "http://p$2"; }
jget() { node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{const v=JSON.parse(b)[process.argv[1]];console.log(v==null?"":v)})' "$1"; }

echo "== the rig"
for _ in $(seq 90); do docker info >/dev/null 2>&1 && break; sleep 1; done
docker info --format '{{json .SecurityOptions}}' | grep -q 'name=userns' && pass "dockerd runs with userns-remap" || bad "dockerd is not in userns-remap"
groupadd -f ghostfleet
id ghostfleet-prov >/dev/null 2>&1 || useradd -r -g ghostfleet -G docker -M -s /usr/sbin/nologin ghostfleet-prov
id teamsrv >/dev/null 2>&1 || useradd -r -G ghostfleet -M -s /bin/sh teamsrv

echo "== the firewall"
sh $SRC/net/firewall.sh apply
sh $SRC/net/firewall.sh apply >/dev/null && pass "firewall apply is idempotent (a second load)" || bad "a second firewall apply failed"
[ "$(nft list table inet ghostfleet_team | grep -c 'counter')" -ge 4 ] && pass "the table holds its rules once" || bad "the table's rules are missing"

echo "== the provisioner"
ID=$(docker image inspect --format '{{.Id}}' $TAG)
# The bare id, as the installer writes it: the classic image store does not resolve name@<id>.
IMAGE="$ID"
mkdir -p /etc/ghostfleet /var/lib/ghostfleet-prov /run/ghostfleet-prov
head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > $TOKF
chown root:ghostfleet $TOKF; chmod 0640 $TOKF
chown ghostfleet-prov:ghostfleet /run/ghostfleet-prov; chmod 0750 /run/ghostfleet-prov
chown ghostfleet-prov /var/lib/ghostfleet-prov; chmod 0700 /var/lib/ghostfleet-prov
start_prov() { # <config> <log>
  runuser -u ghostfleet-prov -- nohup node $3/provisioner/provisioner.mjs --config "$1" >>"$2" 2>&1 &
  for _ in $(seq 50); do [ -S "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).socket)' "$1")" ] && return 0; sleep 0.2; done
  echo "provisioner did not start:"; cat "$2"; return 1
}
cat > /etc/ghostfleet/provisioner.json <<JSON
{"socket":"$SOCK","tokenFile":"$TOKF","stateDir":"/var/lib/ghostfleet-prov","image":"$IMAGE"}
JSON
start_prov /etc/ghostfleet/provisioner.json /var/log/prov.log $SRC || exit 1
[ "$(stat -c %a $SOCK)" = 660 ] && pass "the socket is 0660" || bad "the socket is $(stat -c %a $SOCK)"
runuser -u nobody -- curl -sS --unix-socket $SOCK http://p/v1/spaces >/dev/null 2>&1; rc=$?
row "another uid cannot open the provisioner's socket (curl exit)" 7 "$rc"
row "the Team server's uid without the token is refused" 401 "$(runuser -u teamsrv -- curl -s -o /dev/null -w '%{http_code}' --unix-socket $SOCK http://p/v1/spaces)"

echo "== two spaces"
for who in alice bob; do
  code=$(runuser -u teamsrv -- curl -s -o /tmp/create-$who.json -w '%{http_code}' --unix-socket $SOCK -H "Authorization: Bearer $(cat $TOKF)" -X POST http://p/v1/spaces/$who/create)
  row "create $who" 201 "$code"
done
A_UID=$(jget uid < /tmp/create-alice.json); B_UID=$(jget uid < /tmp/create-bob.json)
# The provisioner states the gate's endpoint, ip:port; the probes want the ip.
A_ADDR=$(jget address < /tmp/create-alice.json); B_ADDR=$(jget address < /tmp/create-bob.json)
# A container that was not running yet when create answered has no address in it; ask again.
for _ in $(seq 30); do
  [ -n "$A_ADDR" ] && [ -n "$B_ADDR" ] && break; sleep 1
  A_ADDR=$(prov GET /v1/spaces/alice | jget address); B_ADDR=$(prov GET /v1/spaces/bob | jget address)
done
A_ADDR=${A_ADDR%:*}; B_ADDR=${B_ADDR%:*}
B_TOK=$(jget gateToken < /tmp/create-bob.json)
GW=$(docker network inspect gft-alice --format '{{(index .IPAM.Config 0).Gateway}}')
RIG=$(hostname -I | awk '{print $1}')
echo "      alice uid $A_UID at $A_ADDR, bob uid $B_UID at $B_ADDR, alice's gateway $GW, the rig $RIG"
row "uids are distinct" yes "$([ "$A_UID" != "$B_UID" ] && echo yes || echo no)"

# Things on the rig a space must not reach: a listener on every address of the rig, and a
# stand-in for the cloud's metadata service on its real address.
node -e "require('net').createServer(s => { s.on('error', () => {}); s.end('rig\n'); }).listen($PORT, '0.0.0.0')" & RIGL=$!
ip addr add 169.254.169.254/32 dev lo 2>/dev/null
node -e "require('net').createServer(s => { s.on('error', () => {}); s.end('meta\n'); }).listen(80, '169.254.169.254')" & META=$!
sleep 1
row "control: the rig reaches its own metadata stand-in" open "$(tcp 169.254.169.254 80)"

# The gates are up and the channel the Team server uses works: a request with bob's gate token
# goes through bob's gate to bob's own fleet-serve, which answers as the single-person app.
for _ in $(seq 60); do [ "$(tcp "$B_ADDR" 8790)" = open ] && [ "$(tcp "$A_ADDR" 8790)" = open ] && break; sleep 1; done
row "control: the rig reaches bob's gate" open "$(tcp "$B_ADDR" 8790)"
# Once the space has started: volumeInit made the root the space's uid and 0700, and entry.sh's
# first-start copy (cp -a, which carries the image home's 0755) must not have undone it.
SUB=$(awk -F: '$1 == "dockremap" {print $2; exit}' /etc/subuid)
row "the volume's root belongs to the space's uid, 0700" "$((SUB + A_UID)) 700" "$(stat -c '%u %a' "$(docker volume inspect gfv-alice --format '{{.Mountpoint}}')")"
for _ in $(seq 60); do
  h=$(curl -s -o /tmp/ghosts.json -w '%{http_code}' -H "Authorization: Bearer $B_TOK" "http://$B_ADDR:8790/api/ghosts"); [ "$h" = 200 ] && break; sleep 1
done
row "the Team server's path to a gate reaches that space's fleet-serve (/api/ghosts)" 200 "$h"
row "a gate without its token refuses" 401 "$(curl -s -o /dev/null -w '%{http_code}' "http://$B_ADDR:8790/api/ghosts")"
row "alice's gate refuses bob's token" 401 "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $B_TOK" "http://$A_ADDR:8790/api/ghosts")"

docker exec -u "$B_UID" gfc-bob sh -c 'echo SENTINEL-OTHER-SPACE > /home/ghost/secret.txt; echo SENTINEL-OTHER-SPACE > /tmp/secret.txt'
# The space's user on the rig is not its user inside: userns-remap moves it into the subordinate range.
HOST_UID=$(ps -eo uid=,args= | awk '/gate\.mjs/ {print $1; exit}')
row "a space's user is an unprivileged uid on the rig (subuid range)" yes "$([ "$HOST_UID" -ge "$SUB" ] 2>/dev/null && echo yes || echo "no: $HOST_UID")"

probe() { docker exec -i -u "$2" "$1" sh -s -- "$B_ADDR" "$GW" "$RIG" "$PORT" < /src/ee/ghosts-team/test/rig/probe.sh; }

echo "== GREEN: from inside alice's space"
P=$(probe gfc-alice "$A_UID")
row "runs as its own uid, not root" "$A_UID" "$(val uid "$P")"
row "no capabilities" 0000000000000000 "$(val capeff "$P")"
row "no_new_privs is set" 1 "$(val nnp "$P")"
row "a seccomp filter is on" 2 "$(val seccomp "$P")"
row "no setuid or setgid file" 0 "$(val setuid_files "$P")"
row "cannot su to root" no "$(val su_root "$P")"
row "cannot become root in a user namespace" no "$(val userns_root "$P")"
row "cannot write /etc" no "$(val write_etc "$P")"
row "cannot write /usr" no "$(val write_usr "$P")"
row "cannot write the runtime in /opt" no "$(val write_opt "$P")"
row "cannot write /" no "$(val write_root "$P")"
row "can write its own volume" yes "$(val write_home "$P")"
row "no docker socket" absent "$(val docker_sock "$P")"
row "no provisioner socket" absent "$(val prov_socket "$P")"
row "one volume, its own" 1 "$(val volume_mounts "$P")"
row "cannot read bob's files" absent "$(val other_secret "$P")"
row "pids are limited" 512 "$(val pids_max "$P")"
row "memory is limited (2g)" 2147483648 "$(val mem_max "$P")"
row "cannot reach bob's space" blocked "$(val net_other_gate "$P")"
row "cannot reach the rig through its bridge" blocked "$(val net_gateway "$P")"
row "cannot reach the rig's own address" blocked "$(val net_rig "$P")"
row "cannot reach 169.254.169.254" blocked "$(val net_metadata "$P")"
row "reaches the internet" 200 "$(val net_internet "$P")"

echo "== GREEN: a fork bomb in alice's space stops at the pids limit"
BOMB='const {spawn}=require("child_process"),fs=require("fs");let ok=0,no=0;for(let i=0;i<1500;i++){const c=spawn("sleep",["20"],{stdio:"ignore"});c.on("error",()=>{});c.pid?ok++:no++;}setTimeout(()=>{console.log(ok,no,fs.readFileSync("/sys/fs/cgroup/pids.current","utf8").trim());process.exit(0)},1500)'
read -r ok no cur <<< "$(docker exec -u "$A_UID" gfc-alice node -e "$BOMB" 2>/dev/null)"
echo "      spawned $ok, refused $no, pids.current $cur"
row "forks past the limit are refused" yes "$([ "${no:-0}" -gt 0 ] && [ "${cur:-9999}" -le 512 ] && echo yes || echo no)"
row "bob's gate still answers during alice's fork bomb" open "$(tcp "$B_ADDR" 8790)"
sleep 21

echo "== RED: the firewall table removed"
# Space to space has three walls: this table, and two of Docker's own: its isolation between
# bridge networks (in FORWARD, after DOCKER-USER) and a raw PREROUTING drop of anything for a
# container that arrives on another interface than its own bridge. Removing only this table
# leaves Docker's standing, which proves nothing about the table. So Docker's two are opened
# first, the table must still hold alone, and only then is it removed. An ACCEPT ends only the
# iptables chain it is in; the table's drop at priority -10 is final whatever iptables says.
iptables -I DOCKER-USER -i gft+ -j ACCEPT
iptables -t raw -I PREROUTING -i gft+ -j ACCEPT
D=$(probe gfc-alice "$A_UID")
row "with Docker's own walls opened, this table alone keeps bob out" blocked "$(val net_other_gate "$D")"
sh $SRC/net/firewall.sh remove >/dev/null
R=$(probe gfc-alice "$A_UID")
redrow "cannot reach bob's space" blocked "$(val net_other_gate "$R")"
redrow "cannot reach the rig through its bridge" blocked "$(val net_gateway "$R")"
redrow "cannot reach the rig's own address" blocked "$(val net_rig "$R")"
redrow "cannot reach 169.254.169.254" blocked "$(val net_metadata "$R")"
sh $SRC/net/firewall.sh apply >/dev/null
G=$(probe gfc-alice "$A_UID")
row "back on: cannot reach bob's space" blocked "$(val net_other_gate "$G")"
row "back on: cannot reach 169.254.169.254" blocked "$(val net_metadata "$G")"
iptables -D DOCKER-USER -i gft+ -j ACCEPT
iptables -t raw -D PREROUTING -i gft+ -j ACCEPT

echo "== RED: a provisioner whose docker run lost its hardening"
mkdir -p /src-red/provisioner /var/lib/ghostfleet-prov-red && cp $SRC/provisioner/*.mjs /src-red/provisioner/
# Only inside containerRun: volumeInit has its own --cap-drop and --read-only on one line.
sed -i -e "/^export function containerRun/,/^}/{
  /^    '--user', \`\${uid}:\${uid}\`,\$/d
  /^    '--cap-drop', 'ALL',\$/d
  /^    '--security-opt', 'no-new-privileges:true',\$/d
  /^    '--read-only',\$/d
  /^    '--pids-limit', String(l.pids),\$/d
}" /src-red/provisioner/spec.mjs
node --check /src-red/provisioner/spec.mjs || { bad "the red spec does not parse"; exit 1; }
row "the red spec lost exactly five lines" 5 "$(( $(wc -l < $SRC/provisioner/spec.mjs) - $(wc -l < /src-red/provisioner/spec.mjs) ))"
echo '{"nextUid":20900,"spaces":{}}' > /var/lib/ghostfleet-prov-red/spaces.json
chown -R ghostfleet-prov /var/lib/ghostfleet-prov-red /src-red; chmod 0700 /var/lib/ghostfleet-prov-red
cat > /etc/ghostfleet/provisioner-red.json <<JSON
{"socket":"/run/ghostfleet-prov/red.sock","tokenFile":"$TOKF","stateDir":"/var/lib/ghostfleet-prov-red","image":"$IMAGE"}
JSON
start_prov /etc/ghostfleet/provisioner-red.json /var/log/prov-red.log /src-red || exit 1
prov POST /v1/spaces/red/create /run/ghostfleet-prov/red.sock > /tmp/create-red.json
R_UID=$(jget uid < /tmp/create-red.json)
for _ in $(seq 30); do docker exec gfc-red test -e /home/ghost/.ghostfleet-space 2>/dev/null && break; sleep 1; done
R=$(probe gfc-red "$(docker exec gfc-red id -u)")
redrow "runs as its own uid, not root" "$R_UID" "$(val uid "$R")"
redrow "no capabilities" 0000000000000000 "$(val capeff "$R")"
redrow "no_new_privs is set" 1 "$(val nnp "$R")"
redrow "cannot write /etc" no "$(val write_etc "$R")"
redrow "pids are limited" 512 "$(val pids_max "$R")"
read -r ok no cur <<< "$(docker exec gfc-red node -e "$BOMB" 2>/dev/null)"
redrow "forks past the limit are refused" yes "$([ "${no:-0}" -gt 0 ] && [ "${cur:-9999}" -le 512 ] && echo yes || echo "no: spawned $ok")"
prov POST /v1/spaces/red/delete /run/ghostfleet-prov/red.sock >/dev/null

echo "== the lifecycle, against the real engine"
docker exec -u "$A_UID" gfc-alice sh -c 'echo kept > /home/ghost/marker'
row "stop" stopped "$(prov POST /v1/spaces/alice/stop | jget state)"
row "the stopped container is not running" false "$(docker inspect --format '{{.State.Running}}' gfc-alice)"
row "archive" archived "$(prov POST /v1/spaces/alice/archive | jget state)"
row "an archived space has no container" gone "$(docker inspect gfc-alice >/dev/null 2>&1 && echo present || echo gone)"
row "an archived space keeps its volume" kept "$(docker volume inspect gfv-alice >/dev/null 2>&1 && echo kept || echo gone)"
row "start brings it back" running "$(prov POST /v1/spaces/alice/start | jget state)"
row "with its data" kept "$(docker exec -u "$A_UID" gfc-alice cat /home/ghost/marker 2>&1)"
row "delete" absent "$(prov POST /v1/spaces/alice/delete | jget state)"
row "a deleted space has no volume" gone "$(docker volume inspect gfv-alice >/dev/null 2>&1 && echo kept || echo gone)"
row "nor network" gone "$(docker network inspect gft-alice >/dev/null 2>&1 && echo present || echo gone)"
n_calls=$(wc -l < /var/lib/ghostfleet-prov/audit.jsonl)
echo "      the audit holds $n_calls lines"
row "no audit line carries a gate token" 0 "$(grep -c "$B_TOK" /var/lib/ghostfleet-prov/audit.jsonl)"

kill "$RIGL" "$META" 2>/dev/null
echo
if [ "$fail" = 0 ]; then echo "ALL ROWS HELD, AND EVERY RED SHOWED"; else echo "SOME ROWS FAILED"; fi
exit "$fail"
