#!/bin/bash
# ee/ghosts-team/test/rig/inside.sh: the isolation rows, run as root INSIDE the rig (a stand-in
# for the company's VM). Under the ghostfleet Team License (ee/LICENSE). isolation-rig.sh starts
# the rig, copies the sources to /src, loads the space image and runs this.
#
# Every row runs twice. GREEN: as shipped, it must hold. RED: with its guard taken away (the
# firewall tables removed; a browser told to run without its sandbox; the gate that guards the memory
# not running; a provisioner whose docker flags lost the runtime, --user, --cap-drop ALL,
# no-new-privileges, --read-only and the limit on processes) the same probe must see the difference.
# A row that cannot go red proves nothing, so a red that does not show is a failure too.
set -uo pipefail
SRC=/src/ee/ghosts-team
TAG=ghostfleet-space:rig
SOCK=/run/ghostfleet-prov/provisioner.sock
TOKF=/etc/ghostfleet/provisioner.token
PORT=9911
fail=0
pass() { echo "PASS  $*"; }
bad() { echo "FAIL  $*"; fail=1; }
# On an emulated machine (RIG_EMULATED=1, said by whoever runs it there) gVisor itself stands still at times, and takes
# the probe with it: three times in two runs, and not once in 1007 starts of Claude on two real ones. A probe that gave
# nothing shows nothing there. Everywhere else it is a row that failed.
spoiled() { [ -z "$2" ] && [ "${RIG_EMULATED:-}" = 1 ] && notshown "$1: the probe gave nothing, as when gVisor stands still under emulation"; }
row() { if [ "$2" = "$3" ]; then pass "$1 ($3)"; elif spoiled "$1" "$3"; then :; else bad "$1: want $2, got $3"; fi; }
redrow() { if spoiled "$1" "$3"; then :; elif [ -z "$3" ]; then bad "$1: the probe gave nothing, so it cannot show red"; elif [ "$2" != "$3" ]; then echo "RED   $1 went red without its guard ($3)"; else bad "$1 stayed '$3' with its guard removed: the row cannot see it"; fi; }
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
skip() { echo "SKIPPED  $*"; }
# What a machine is too slow for is neither held nor broken: the row says so, with how far it came.
unshown=0; notshown() { echo "NOT SHOWN  $*"; unshown=$((unshown + 1)); }
WORLD=203.0.113.10 META=169.254.169.254
up_docker() { rm -f /var/run/docker.pid; (dockerd >>/var/log/dockerd.log 2>&1 &); for _ in $(seq 60); do docker info >/dev/null 2>&1 && return 0; sleep 0.5; done; bad "docker did not come up"; tail -3 /var/log/dockerd.log; }
jget() { node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{const v=JSON.parse(b)[process.argv[1]];console.log(v==null?"":v)})' "$1"; }

echo "== the rig"
for _ in $(seq 90); do docker info >/dev/null 2>&1 && break; sleep 1; done
docker info --format '{{json .SecurityOptions}}' | grep -q 'name=userns' && pass "dockerd runs with userns-remap" || bad "dockerd is not in userns-remap"
groupadd -f ghostfleet
id ghostfleet-prov >/dev/null 2>&1 || useradd -r -g ghostfleet -G docker -M -s /usr/sbin/nologin ghostfleet-prov
id teamsrv >/dev/null 2>&1 || useradd -r -G ghostfleet -M -s /bin/sh teamsrv

echo "== the sandbox"
ID=$(docker image inspect --format '{{.Id}}' $TAG)
row "with no sandbox installed, no space starts" yes "$(docker run --rm --runtime ghostfleet-space "$ID" true 2>&1 | grep -c 'unknown or invalid runtime name' | sed 's/^1$/yes/')"
DJ=/etc/docker/daemon.json; cp $DJ /tmp/daemon.before
sh $SRC/host/gvisor.sh install || exit 1
row "and with it, one does" gvisor "$(docker run --rm --runtime ghostfleet-space --network none --entrypoint sh "$ID" -c 'uname -r | grep -o gvisor')"
# What gVisor's own process has of the machine, for a space that has just read some thousand files: folders held open,
# from which it could open what else is there, rights over files that are not its own, and the user it is.
held() {
  local c p f n=0; c=$(docker run -d --runtime ghostfleet-space --network none --entrypoint sh "$ID" -c 'find /usr -type f | head -3000 | xargs cat >/dev/null 2>&1; touch /tmp/read; sleep 60') || return
  for _ in $(seq 120); do docker exec "$c" test -e /tmp/read 2>/dev/null && break; sleep 1; done
  p=$(pgrep -f "^runsc-sandbox .*$c" | head -1)
  if [ -n "$p" ]; then for f in /proc/$p/fd/*; do case "$(readlink "$f")" in /root/*) [ ! -d "$f" ] || n=$((n + 1)) ;; esac; done; echo "$n $(awk '/^Uid/ {u = $3} /^CapEff/ {print $2, u}' "/proc/$p/status")"; fi
  docker rm -f "$c" >/dev/null
}
row "gVisor itself holds no folder of the machine, has no rights, and is nobody" "0 0000000000000000 65534" "$(held)"
cp $DJ /tmp/daemon.line; sed -i 's/--directfs=false/--directfs=true/' $DJ; kill -HUP "$(cat /var/run/docker.pid)"; sleep 3
redrow "gVisor itself holds no folder of the machine, has no rights, and is nobody" "0 0000000000000000 65534" "$(held)"
row "and gvisor.sh says no to a line without that" 3 "$(sh $SRC/host/gvisor.sh status >/dev/null 2>&1; echo $?)"
# Root ends a space whose gVisor hangs with a SIGKILL. What a ghost had written by then has to be on the machine's disk:
# a file that is closed, one that is still open, one written in its middle, none of them flushed.
kept() {
  local c p v; docker volume create gfk >/dev/null; v=$(docker volume inspect gfk --format '{{.Mountpoint}}')
  c=$(docker run -d --runtime ghostfleet-space --network none -v gfk:/v --entrypoint node "$ID" -e 'const fs=require("fs"),c=require("crypto"),b=c.randomBytes(6e6);fs.writeFileSync("/v/closed",b);const o=fs.openSync("/v/open","w"),m=fs.openSync("/v/middle","w+");fs.writeSync(o,"open\n");fs.writeSync(m,"x".repeat(9000));fs.writeSync(m,Buffer.from("MIDDLE"),0,6,4096);console.log(c.createHash("sha256").update(b).digest("hex"));setInterval(()=>{},1e3)')
  for _ in $(seq 1200); do [ -z "$(docker logs "$c" 2>/dev/null)" ] || break; sleep 0.05; done
  p=$(pgrep -f "^runsc-sandbox .*$c" | head -1); [ -n "$p" ] && kill -9 "$p" && [ "$(docker logs "$c")" = "$(sha256sum "$v/closed" 2>/dev/null | cut -d' ' -f1)" ] && [ "$(cat "$v/open")" = open ] && [ "$(dd if="$v/middle" bs=1 skip=4096 count=6 2>/dev/null)" = MIDDLE ] && echo "all there" || echo "not there"
  docker rm -f "$c" >/dev/null; docker volume rm gfk >/dev/null
}
cp /tmp/daemon.line $DJ; sed -i 's/"--directfs=false",/"--directfs=false", "--overlay2=all:memory",/' $DJ; kill -HUP "$(cat /var/run/docker.pid)"; sleep 3
redrow "what a ghost wrote is on the disk when gVisor is killed" "all there" "$(kept 2>/dev/null)"
cp /tmp/daemon.line $DJ; kill -HUP "$(cat /var/run/docker.pid)"; sleep 3
row "what a ghost wrote is on the disk when gVisor is killed" "all there" "$(kept)"
# Taken out again, on a real Docker, which keeps a runtime the file has only stopped naming.
known() { docker info --format '{{json .Runtimes}}' | grep -c ghostfleet-space | sed 's/^0$/gone/; s/^1$/there/'; }
cp $DJ /tmp/daemon.with; cp -a /usr/local/lib/ghostfleet/gvisor /tmp/gvisor.kept; cp /tmp/daemon.before $DJ; kill -HUP "$(cat /var/run/docker.pid)"; sleep 3
redrow "gvisor.sh remove takes the runtime out of Docker" gone "$(known)"
cp /tmp/daemon.with $DJ; kill -HUP "$(cat /var/run/docker.pid)"; sleep 2; sh $SRC/host/gvisor.sh remove
row "gvisor.sh remove takes the runtime out of Docker" gone "$(known)"
same='const r=(f)=>JSON.stringify(JSON.parse(require("fs").readFileSync(f)));console.log(r(process.argv[1])===r(process.argv[2])?"same":r(process.argv[2]))'
row "and leaves in Docker's file what was there" same "$(node -e "$same" /tmp/daemon.before $DJ)"
mkdir -p /usr/local/lib/ghostfleet; mv /tmp/gvisor.kept /usr/local/lib/ghostfleet/gvisor; sh $SRC/host/gvisor.sh install || exit 1

echo "== the people's disk"
DISK=null; SPEED="speed all 16/2000 8/1000 each 12/1000 6/500"
D=$(sh $SRC/host/disk.sh $SPEED 2>&1); row "a limit on the disk's speed is refused while the people have no disk of their own" "refused, no node, no group" "$([ $? != 0 ] && grep -q 'no disk of their own' <<< "$D" && echo refused), $([ -e /dev/ghostfleet-disk ] && echo a || echo no) node, $([ -e /sys/fs/cgroup/ghostfleetspaces ] && echo a || echo no) group"
if out=$(sh $SRC/host/disk.sh setup 3G 2>&1); then
  up_docker; sh $SRC/host/disk.sh status && pass "Docker takes a size for a person's volume" || bad "Docker takes no size"
  # A machine whose loop devices cannot write straight through, as losetup would say it there.
  mkdir -p /tmp/noloop; printf '#!/bin/sh\nexit 1\n' > /tmp/noloop/losetup; chmod 755 /tmp/noloop/losetup; LOOP=$(findmnt -no SOURCE "$(sed -n 's/^at=//p' /etc/ghostfleet/disk.conf)")
  losetup --direct-io=off "$LOOP"; D=$(PATH=/tmp/noloop:$PATH sh $SRC/host/disk.sh $SPEED 2>&1)
  row "and where its loop device does not write straight through" "refused, nothing written down" "$([ $? != 0 ] && grep -q 'straight through' <<< "$D" && echo refused), $(grep -qE '^(all|each|group)=' /etc/ghostfleet/disk.conf && echo written || echo nothing written) down"
  DISK='"1g"'
else skip "a person's share of the disk: $(tail -1 <<< "$out")"; docker info >/dev/null 2>&1 || up_docker; fi

echo "== a stand-in for the internet, and for the cloud's metadata service"
ip netns add world; ip link add w0 type veth peer name w1; ip link set w1 netns world; ip addr add 203.0.113.1/24 dev w0; ip link set w0 up
ip netns exec world sh -c "ip addr add $WORLD/24 dev w1; ip addr add $META/32 dev lo; ip link set w1 up; ip link set lo up; ip route add default via 203.0.113.1"
ip route add $META/32 via $WORLD
for a in $WORLD $META; do ip netns exec world sh -c "ulimit -n 20000; exec node $SRC/test/rig/world.mjs $a" >/dev/null & done

echo "== the firewall"
sh $SRC/net/firewall.sh apply
sh $SRC/net/firewall.sh apply >/dev/null && pass "firewall apply is idempotent (a second load)" || bad "a second firewall apply failed"
[ "$(nft list table inet ghostfleet_team | grep -c 'counter')" -ge 4 ] && pass "the table holds its rules once" || bad "the table's rules are missing"

echo "== the provisioner"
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
{"socket":"$SOCK","tokenFile":"$TOKF","stateDir":"/var/lib/ghostfleet-prov","image":"$IMAGE","disk":$DISK}
JSON
start_prov /etc/ghostfleet/provisioner.json /var/log/prov.log $SRC || exit 1
patience() { for _ in $(seq 50); do grep 'ended after' "$1" >/dev/null && break; sleep 0.2; done; sed -n 's/.*ended after \([0-9]*\) s without an answer, \([0-9]*\) s for each\(.*\)$/\1 \2\3/p' "$1" | tail -1; }
row "as installed, a silent space is let be for ten minutes, with a minute for each answer" "600 60" "$(patience /var/log/prov.log)"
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

# On the rig, what a space must not reach: a listener on every address of it.
node -e "require('net').createServer(s => { s.on('error', () => {}); s.end('rig\n'); }).listen($PORT, '0.0.0.0')" & RIGL=$!
sleep 1
# The metadata address is closed to the box itself as well, and its port 53 is not: on some clouds the
# only name server is there.
row "the box cannot reach $META" blocked "$(tcp $META 80)"
udp53() { timeout 5 node -e 'const s=require("dgram").createSocket("udp4");s.on("message",()=>{console.log("open");process.exit()});s.send("x",53,process.argv[1]);setTimeout(()=>{console.log("blocked");process.exit()},2000)' $META; }
row "but can ask it for a name" open "$(udp53)"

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
# The space's user on the rig is not its user inside. gVisor, and all it runs, is `nobody`, who owns nothing here but
# /dev/null, which gVisor hands him at every start (seen; with --directfs=true it goes back to root). The second process,
# which opens her files for it, is in the subordinate range, whose first uid owns the images' files.
SPID=$(docker inspect gfc-alice --format '{{.State.Pid}}'); FPID=$(pgrep -f "^runsc-gofer .*$(docker inspect gfc-alice --format '{{.Id}}')" | head -1)
uid() { awk '/^Uid/ {print $3}' "/proc/$1/status"; }; owned() { find / \( -path /proc -o -path /sys \) -prune -o -uid "$1" ! -path /dev/null -print 2>/dev/null | wc -l; }
row "a space's gVisor runs as nobody, who owns no file on the rig but /dev/null" "65534 0" "$(uid "$SPID") $(owned "$(uid "$SPID")")"
row "the process that opens her files is of the subordinate range" yes "$([ "$(uid "$FPID")" -ge "$SUB" ] 2>/dev/null && echo yes || echo no)"
row "control: that one's user does own files here" yes "$([ "$(owned "$(uid "$FPID")")" -gt 0 ] && echo yes || echo no)"
# Of the scores as the machine's kernel has them, not of any flag. The box was made lowered (host/box.sh args).
last() { local p s; s=$(cat "/proc/$1/oom_score"); for p in $(pgrep -x dockerd; pgrep -x containerd; pgrep -f '^node .*provisioner.mjs'); do [ "$(cat "/proc/$p/oom_score")" -lt "$s" ] || { echo no; return; }; done; echo yes; }
row "should the box ever be full, its own programs are the last to go" yes "$(last "$SPID")"
P=$(pgrep -f '^node .*provisioner.mjs' | head -1); L=$(cat "/proc/$P/oom_score_adj"); echo 0 > "/proc/$P/oom_score_adj"; redrow "should the box ever be full, its own programs are the last to go" yes "$(last "$SPID")"; echo "$L" > "/proc/$P/oom_score_adj"
row "with its own user namespace" yes "$([ "$(readlink "/proc/$SPID/ns/user")" != "$(readlink /proc/1/ns/user)" ] && echo yes || echo no)"

probe() { docker exec -i -u "$2" "$1" sh -s -- "$B_ADDR" "$GW" "$RIG" "$PORT" < /src/ee/ghosts-team/test/rig/probe.sh; }

# Everywhere a space can put a file, by trying; and what it prints, by any program in it.
places() { timeout 200 docker exec "$1" sh -c 'find / \( -path /proc -o -path /sys \) -prune -o -type d -writable -print 2>/dev/null | while read -r d; do (: > "$d/.try") 2>/dev/null && { rm -f "$d/.try"; df --output=target "$d" | tail -1; }; done | sort -u | tr "\n" " "'; }
printed() { timeout 200 docker exec "$1" sh -c 'echo printed-in-a-space > /proc/1/fd/1' 2>/dev/null; sleep 1; grep -rqs printed-in-a-space "$(docker info --format '{{.DockerRootDir}}')/containers/$(docker inspect "$1" --format '{{.Id}}')" && echo kept || echo nowhere; }
row "a space can put a file in its home and in three folders of memory, and nowhere else" "/dev/shm /home/ghost /run /tmp " "$(places gfc-alice)"
[ "$DISK" = null ] || row "its home is on the people's disk" xfs "$(df --output=fstype "$(docker volume inspect gfv-alice --format '{{.Mountpoint}}')" | tail -1)"
row "what it prints is on no disk" nowhere "$(printed gfc-alice)"
# The image's jq is Debian 12's, 1.6, which is older than any other this code meets: a word that it reserves made every
# conversation empty in every space, and the phone said nothing of it. So it is read here with what the image has.
READS='D=/tmp/reads; mkdir -p $D; echo "{\"slot\":\"acme-web\",\"sock\":\"cf-acme\",\"ts\":1,\"session_id\":\"s1\",\"transcript\":\"$D/s1.jsonl\"}" > $D/s1.json
  { echo "{\"type\":\"user\",\"uuid\":\"a\",\"timestamp\":\"2026-01-01T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"hello\"}}"
    echo "{\"type\":\"assistant\",\"uuid\":\"b\",\"timestamp\":\"2026-01-01T10:00:01.000Z\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"good morning\"}]}}"; } > $D/s1.jsonl
  CLAUDE_FLEET_DIR=$D /opt/ghostfleet/bin/fleet-read -s cf-acme --json acme-web 2>$D/why | jq -r ".messages[].text" 2>/dev/null | tr "\n" "|"; head -c 200 $D/why; rm -rf $D'
COMMITS='export HOME=/tmp/commits; mkdir -p $HOME/r; cd $HOME/r; git init -q . 2>/dev/null; commit() { echo $RANDOM$RANDOM > a; git add a; git commit -qm x 2>/dev/null; git log -1 --format="%an <%ae>" 2>/dev/null || echo refused; }; echo "$(commit), $(git config --global user.name Ada; git config --global user.email ada@example.com; commit)"; rm -rf $HOME'
row "a ghost can commit, and a person's own name goes before" "Ghost <ghost@localhost>, Ada <ada@example.com>" "$(timeout 60 docker exec -u "$A_UID" gfc-alice bash -c "$COMMITS")"
redrow "a ghost can commit, and a person's own name goes before" "Ghost <ghost@localhost>, Ada <ada@example.com>" "$(timeout 60 docker exec -u "$A_UID" -e GIT_CONFIG_NOSYSTEM=1 gfc-alice bash -c "$COMMITS")"
row "a conversation in a space is read back" "hello|good morning|" "$(timeout 60 docker exec -u "$A_UID" gfc-alice bash -c "$READS")"

echo "== GREEN: from inside alice's space"
P=$(probe gfc-alice "$A_UID")
row "runs as its own uid, not root" "$A_UID" "$(val uid "$P")"
row "no capabilities" 0000000000000000 "$(val capeff "$P")"
row "no_new_privs is set" 1 "$(val nnp "$P")"
row "the kernel it meets is gVisor's and not the machine's" gvisor "$(val kernel "$P")"
row "no setuid or setgid file" 0 "$(val setuid_files "$P")"
row "cannot su to root" no "$(val su_root "$P")"
row "cannot write /etc" no "$(val write_etc "$P")"
row "cannot write /usr" no "$(val write_usr "$P")"
row "cannot write the runtime in /opt" no "$(val write_opt "$P")"
row "cannot write /" no "$(val write_root "$P")"
row "can write its own volume" yes "$(val write_home "$P")"
row "no docker socket" absent "$(val docker_sock "$P")"
row "no provisioner socket" absent "$(val prov_socket "$P")"
row "one volume, its own" 1 "$(val volume_mounts "$P")"
row "cannot read bob's files" absent "$(val other_secret "$P")"
row "processes are limited" 512 "$(val nproc "$P")"
row "memory is limited (2g)" 2097152 "$(val mem_kb "$P")"
row "cannot write its name servers" no "$(val write_resolv "$P")"
row "and that file says nothing else" 0 "$(val resolv "$P")"
row "cannot reach bob's space" blocked "$(val net_other_gate "$P")"
row "cannot reach the rig through its bridge" blocked "$(val net_gateway "$P")"
row "cannot reach the rig's own address" blocked "$(val net_rig "$P")"
row "cannot reach 169.254.169.254" blocked "$(val net_metadata "$P")"
row "reaches the internet" 200 "$(val net_internet "$P")"

echo "== GREEN: one place for Claude's sign-in"
# What a terminal opened before any ghost has, which is what fleet-serve hands it; and where claude,
# started like that, writes.
row "whatever is started here is told where Claude keeps its account" /home/ghost/.claude "$(docker exec -u "$A_UID" gfc-alice sh -c 'for p in /proc/[0-9]*; do grep -qs fleet-serve $p/cmdline && tr "\0" "\n" < $p/environ; done | sed -n "s/^CLAUDE_CONFIG_DIR=//p" | sort -u')"
twofiles() { docker exec -u "$A_UID" "$@" gfc-alice sh -c 'rm -f /home/ghost/.claude.json; timeout 20 claude -p hi >/dev/null 2>&1; ls /home/ghost/.claude.json >/dev/null 2>&1 && echo two || echo one'; }
row "claude writes one account file" one "$(twofiles)"
redrow "claude writes one account file" one "$(docker exec -u "$A_UID" gfc-alice sh -c 'unset CLAUDE_CONFIG_DIR; timeout 20 claude -p hi >/dev/null 2>&1; ls /home/ghost/.claude.json >/dev/null 2>&1 && echo two || echo one')"

echo "== GREEN: what leaves the server"
net() { docker exec -i -u "$A_UID" gfc-alice node --input-type=module - "$WORLD" "$@" < $SRC/test/rig/net-probe.mjs; }
under() { if [ "${1:-99999}" -le "$2" ]; then echo yes; else echo "no: $1"; fi; }
fresh() { sh $SRC/net/firewall.sh apply >/dev/null; } # the budgets start again
fresh; N=$(net mail web udp scan)
for p in 25 465 587; do row "no mail out (port $p)" blocked "$(val mail_$p "$N")"; done
row "the web is open" open "$(val web_443 "$N")"
for p in 1900 9999; do row "no UDP but names, time and the web ($p)" blocked "$(val udp_$p "$N")"; done
row "UDP 443 is open" open "$(val udp_443 "$N")"
# The wall lets 30 through at once here, and 400 below. A machine that opens fewer in the probe's three seconds never
# came to it: an emulated one opened none, and both rows read as held.
n=$(val scan_open "$N"); w="a scan of 200 ports reaches 40 at most"
if [ "${n:-999}" -lt 30 ]; then notshown "$w: this machine opens $n in the time there is, and the wall is at 30"; else row "$w ($n)" yes "$(under "$n" 40)"; fi
fresh; F=$(net flood); n=$(val flood_open "$F"); w="700 connections at once: 450 at most"
if [ "${n:-9999}" -lt 400 ]; then notshown "$w: this machine opens $n in the time there is, and the wall is at 400"; else row "$w ($n)" yes "$(under "$n" 450)"; fi
fresh; O=$(net out); row "it sends 5 MB/s at most, and goes on sending ($(val out_rate "$O") MB/s)" yes "$(awk -v r="$(val out_rate "$O")" 'BEGIN {print (r > 2 && r <= 5) ? "yes" : "no"}')"
# The name server that is also the metadata service: named in the file, it answers on 53 and nowhere else.
echo "nameserver $META" > /tmp/meta-resolv
GHOSTFLEET_SPACE_RESOLV=/tmp/meta-resolv sh $SRC/net/firewall.sh apply >/dev/null
meta() { docker exec -i -u "$A_UID" gfc-alice node --input-type=module - $META web udp < $SRC/test/rig/net-probe.mjs; }
T=$(meta)
row "a name server at $META answers a space on port 53" open "$(val udp_53 "$T")"
row "and on nothing else" "blocked blocked" "$(val web_443 "$T") $(val udp_443 "$T")"
row "nor on port 80" blocked "$(val net_metadata "$(probe gfc-alice "$A_UID")")"
fresh

echo "== GREEN: a ghost's browser"
cp $SRC/test/rig/browse.mjs /tmp/browse.mjs
browse() { docker exec -i -u "$A_UID" "$@" gfc-alice sh -c 'cat > /tmp/browse.mjs; node /tmp/browse.mjs https://example.com/ http://169.254.169.254/ http://127.0.0.1:8787/ http://10.213.0.18:8790/ http://localtest.me/' < /tmp/browse.mjs 2>&1; }
W=$(browse)
row "it opens a public page ($(val page_ms "$W") ms)" open "$(val page "$W")"
row "its own sandbox is on, by its own word" on "$(val sandbox "$W")"
row "a page's process has namespaces of its own" apart "$(val page_process "$W")"
row "it refuses four private addresses, one of them behind a public name" 4 "$(grep -c '^refuse .* refused$' <<< "$W")"
docker exec -i -u "$A_UID" gfc-alice sh -c 'cat > /home/ghost/bare; chmod +x /home/ghost/bare' <<< '#!/bin/sh
exec /opt/google/chrome/chrome --no-sandbox "$@"'
B=$(browse -e GHOSTFLEET_BROWSER=/home/ghost/bare)
redrow "its own sandbox is on, by its own word" on "$(val sandbox "$B")"
redrow "a page's process has namespaces of its own" apart "$(val page_process "$B")"

echo "== GREEN: a space that takes all it can"
BOMB='const {spawn}=require("child_process");let ok=0,no=0;for(let i=0;i<1200;i++){try{const c=spawn("sleep",["6"],{stdio:"ignore"});c.on("error",()=>{});c.pid?ok++:no++;}catch{no++}}setTimeout(()=>{console.log(ok,no);process.exit(0)},500)'
STARTED=$(docker inspect gfc-alice --format '{{.State.StartedAt}}')
still() { [ "$(docker inspect gfc-alice --format '{{.State.Status}} {{.State.StartedAt}}')" = "running $STARTED" ] && echo yes || echo no; }
read -r ok no <<< "$(docker exec -u "$A_UID" gfc-alice node -e "$BOMB" 2>/dev/null)"
echo "      spawned $ok, refused $no"
row "forks past the limit are refused" yes "$([ "${no:-0}" -gt 0 ] && [ "${ok:-9999}" -le 512 ] && echo yes || echo no)"
row "bob's gate still answers during alice's fork bomb" open "$(tcp "$B_ADDR" 8790)"
row "and alice's space goes on" yes "$(still)"
sleep 7
# A program that reads into memory without end. By itself that ends gVisor, and all that is in it.
HOG='const fs=require("fs"),z=fs.openSync("/dev/zero","r"),k=[];setInterval(()=>{const b=Buffer.allocUnsafeSlow(32<<20);fs.readSync(z,b,0,b.length);k.push(b)},40)'
timeout 25 docker exec -u "$A_UID" gfc-alice node -e "$HOG" >/dev/null 2>&1; rc=$?
row "a program that eats the memory is ended" 137 "$rc"
row "and alice's space goes on" yes "$(still)"
docker run -d --name hog --runtime ghostfleet-space --network none --user 20900:20900 --cap-drop ALL --memory 700m --memory-swap 700m --init --entrypoint sleep "$ID" 300 >/dev/null
docker exec -d hog sleep 299; timeout 25 docker exec hog node -e "$HOG" >/dev/null 2>&1
redrow "with no gate to guard it, the rest of a space lives through that" 1 "$(timeout 5 docker exec hog ps ax -o args 2>/dev/null | grep -c '^sleep 299')"
docker rm -f hog >/dev/null 2>&1
if [ "$DISK" != null ]; then
  X=$(docker exec -u "$A_UID" gfc-alice sh -c 'dd if=/dev/zero of=/home/ghost/big bs=1M count=1500 2>&1')
  row "a person's files stop at their share" yes "$(grep -q 'No space left' <<< "$X" && echo yes || echo no)"
  row "and bob writes on" yes "$(docker exec -u "$B_UID" gfc-bob sh -c 'dd if=/dev/zero of=/home/ghost/z bs=1M count=100 2>/dev/null && rm /home/ghost/z && echo yes')"
  docker exec -u "$A_UID" gfc-alice rm /home/ghost/big
  docker volume create nolimit >/dev/null
  redrow "a person's files stop at their share" yes "$(docker run --rm --network none --user 0:0 --mount type=volume,src=nolimit,dst=/v --entrypoint sh "$ID" -c 'dd if=/dev/zero of=/v/big bs=1M count=1500 2>/dev/null && echo no')"
  docker volume rm nolimit >/dev/null
fi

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
redrow "the box cannot reach $META" blocked "$(tcp $META 80)"
N=$(net mail udp scan)
for p in 25 465 587; do redrow "no mail out (port $p)" blocked "$(val mail_$p "$N")"; done
for p in 1900 9999; do redrow "no UDP but names, time and the web ($p)" blocked "$(val udp_$p "$N")"; done
redrow "a scan of 200 ports reaches 40 at most" yes "$(under "$(val scan_open "$N")" 40)"
F=$(net flood); n=$(val flood_open "$F")
if [ "${n:-9999}" -le 450 ]; then notshown "$w, without its guard: this machine opens $n in the time there is"; else redrow "$w" yes "$(under "$n" 450)"; fi
sh $SRC/net/firewall.sh apply >/dev/null
G=$(probe gfc-alice "$A_UID")
row "back on: cannot reach bob's space" blocked "$(val net_other_gate "$G")"
row "back on: cannot reach 169.254.169.254" blocked "$(val net_metadata "$G")"
iptables -D DOCKER-USER -i gft+ -j ACCEPT
iptables -t raw -D PREROUTING -i gft+ -j ACCEPT

echo "== RED: a provisioner whose docker run lost its hardening"
RED=/src-red/ee/ghosts-team
mkdir -p /src-red/ee /var/lib/ghostfleet-prov-red && cp -r $SRC $RED && ln -s /src/lib /src-red/lib
# Only inside containerRun: volumeInit has its own --cap-drop and --read-only on one line.
sed -i -e "/^export function containerRun/,/^}/{
  /^    '--runtime', RUNTIME,\$/d
  /^    '--user', \`\${uid}:\${uid}\`,\$/d
  /^    '--cap-drop', 'ALL',\$/d
  /^    '--security-opt', 'no-new-privileges:true',\$/d
  /^    '--read-only',\$/d
  /^    '--ulimit', .*'--pids-limit', .*,\$/d
  /^    '--log-driver', 'none',\$/d
}" $RED/provisioner/spec.mjs
node --check $RED/provisioner/spec.mjs || { bad "the red spec does not parse"; exit 1; }
row "the red spec lost exactly seven lines" 7 "$(( $(wc -l < $SRC/provisioner/spec.mjs) - $(wc -l < $RED/provisioner/spec.mjs) ))"
echo '{"nextUid":20900,"spaces":{}}' > /var/lib/ghostfleet-prov-red/spaces.json
chown -R ghostfleet-prov /var/lib/ghostfleet-prov-red /src-red; chmod 0700 /var/lib/ghostfleet-prov-red
cat > /etc/ghostfleet/provisioner-red.json <<JSON
{"socket":"/run/ghostfleet-prov/red.sock","tokenFile":"$TOKF","stateDir":"/var/lib/ghostfleet-prov-red","image":"$IMAGE","subnets":"10.214.0.0/16"}
JSON
start_prov /etc/ghostfleet/provisioner-red.json /var/log/prov-red.log $RED || exit 1
prov POST /v1/spaces/red/create /run/ghostfleet-prov/red.sock > /tmp/create-red.json
R_UID=$(jget uid < /tmp/create-red.json)
for _ in $(seq 30); do docker exec gfc-red test -e /home/ghost/.ghostfleet-space 2>/dev/null && break; sleep 1; done
R=$(probe gfc-red "$(docker exec gfc-red id -u)")
redrow "runs as its own uid, not root" "$R_UID" "$(val uid "$R")"
redrow "no capabilities" 0000000000000000 "$(val capeff "$R")"
redrow "no_new_privs is set" 1 "$(val nnp "$R")"
redrow "cannot write /etc" no "$(val write_etc "$R")"
redrow "a space can put a file in its home and in three folders of memory, and nowhere else" "/dev/shm /home/ghost /run /tmp " "$(places gfc-red)"
redrow "what it prints is on no disk" nowhere "$(printed gfc-red)"
redrow "processes are limited" 512 "$(val nproc "$R")"
redrow "the kernel it meets is gVisor's and not the machine's" gvisor "$(val kernel "$R")"
read -r ok no <<< "$(docker exec gfc-red node -e "$BOMB" 2>/dev/null)"
redrow "forks past the limit are refused" yes "$([ "${no:-0}" -gt 0 ] && [ "${ok:-9999}" -le 512 ] && echo yes || echo "no: spawned $ok")"
prov POST /v1/spaces/red/delete /run/ghostfleet-prov/red.sock >/dev/null

echo "== how fast a space may use the disk"
if [ "$DISK" = null ]; then skip "the disk's speed: it holds only on the people's own disk, which this machine does not take"; else
  G=/sys/fs/cgroup/ghostfleetspaces; NOW=$(findmnt -no MAJ:MIN -T "$(sed -n 's/^image=//p' /etc/ghostfleet/disk.conf)" | tail -1 | tr -d ' '); [ ! -e "/sys/dev/block/$NOW/partition" ] || NOW=$(cat "/sys/dev/block/$NOW/../dev"); NOW="$NOW rbps=16000000 wbps=8000000 riops=2000 wiops=1000"
  # ms: how long it took, and nothing where it did not come to its end: a space that stands still is not a slow disk.
  wrote() { timeout 200 docker exec -u "$2" "$1" sh -c 'cd && dd if=/dev/zero of=big bs=1M count=60 conv=fsync 2>/dev/null && rm big'; }; ms() { local s; s=$(date +%s%N); "$@" >/dev/null && echo $(( ($(date +%s%N) - s) / 1000000 )); }
  # 60 MB are 10 s at 6 MB/s and 5 s at 12.
  least() { [ -z "$1" ] || { [ "$1" -ge "$2" ] && echo "yes" || echo "no: $1 ms"; }; }
  reads() { timeout 200 docker exec "$1" sh -c 'f=/opt/google/chrome/chrome; [ -e $f ] || f=$(find / -xdev -type f -size +150M 2>/dev/null | head -1); dd if="$f" of=/dev/null bs=4M count=15 2>/dev/null'; }
  sh $SRC/host/disk.sh $SPEED || bad "disk.sh speed failed"
  row "the spaces together are held, and status says so" "$NOW 0" "$(cat $G/io.max) $(sh $SRC/host/disk.sh status >/dev/null 2>&1; echo $?)"
  row "the node of the machine's disk is for nobody to open" "0 root" "$(stat -c '%a %U' /dev/ghostfleet-disk)"
  prov POST /v1/spaces/alice/archive >/dev/null; prov POST /v1/spaces/alice/start >/dev/null; sleep 5
  a=$(ms wrote gfc-alice "$A_UID"); b=$(ms wrote gfc-bob "$B_UID"); echo "      60 MB written: alice, made since, in $a ms; bob, made before, in $b ms"
  row "a space writes 60 MB in 9 s or more" yes "$(least "$a" 9000)"; redrow "a space writes 60 MB in 9 s or more" yes "$(least "$b" 9000)"
  sync; echo 3 > /proc/sys/vm/drop_caches; a=$(ms reads gfc-alice); echo 3 > /proc/sys/vm/drop_caches; b=$(ms reads gfc-bob); echo "      60 MB read that were not in memory: alice in $a ms, bob in $b ms"
  row "and reads 60 MB in 4.5 s or more" yes "$(least "$a" 4500)"; redrow "and reads 60 MB in 4.5 s or more" yes "$(least "$b" 4500)"
  prov POST /v1/spaces/bob/archive >/dev/null; prov POST /v1/spaces/bob/start >/dev/null; sleep 5; B_ADDR=$(docker inspect gfc-bob --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
  two() { local a b; wrote gfc-alice "$A_UID" & a=$!; wrote gfc-bob "$B_UID" & b=$!; wait $a && wait $b; }
  # Each alone could do it in 10 s; together 120 MB at 8 MB/s are 15.
  a=$(ms two); row "two at once share what all of them have ($a ms for 60 MB each)" yes "$(least "$a" 13500)"
  echo "${NOW%% *} rbps=max wbps=max riops=max wiops=max" > $G/io.max; b=$(ms two); redrow "two at once share what all of them have" yes "$(least "$b" 13500)"
  D=$(sh $SRC/host/disk.sh status 2>&1); redrow "with that limit gone, status says nothing" 0 "$?"
  sh $SRC/host/disk.sh mount >/dev/null
  # After a restart of the machine nothing of the image is in memory. Here only the browser is put out of it, by its name.
  CH=/opt/google/chrome/chrome; inmem() { docker run --rm --network none --user 0:0 --entrypoint sh "$ID" -c "[ \$(fincore -bnro RES $CH) -ge \$(stat -c %s $CH) ] && echo all || echo not all"; }
  docker run --rm --network none --user 0:0 --entrypoint dd "$ID" if=$CH iflag=nocache count=0 2>/dev/null
  redrow "the browser is in memory before anybody asks for it" all "$(inmem)"
  pkill -u ghostfleet-prov -f "provisioner.mjs --config /etc/ghostfleet/provisioner.json"; sleep 1; rm -f $SOCK; start_prov /etc/ghostfleet/provisioner.json /var/log/prov-warm.log $SRC; w=""
  row "the provisioner answers while it reads ahead" "running yes" "$(prov GET /v1/spaces/bob | jget state) $(docker ps --format '{{.Names}}' | grep -qx gfw-warm && echo yes || echo no)"
  row "and it reads inside what all spaces have" yes "$(for p in $(docker inspect gfw-warm --format '{{.State.Pid}}'); do grep -q '/ghostfleetspaces/' /proc/$p/cgroup && echo yes || cat /proc/$p/cgroup; done)"
  for _ in $(seq 150); do w=$(sed -n 's/.*are in memory, after \([0-9]*\) s$/\1/p' /var/log/prov-warm.log); [ -z "$w" ] || break; sleep 2; done
  row "the browser is in memory before anybody asks for it (after ${w:-no end} s)" "all gone" "$(inmem) $(docker inspect gfw-warm >/dev/null 2>&1 && echo there || echo gone)"
fi

echo "== the lifecycle, against the real engine"
docker exec -u "$A_UID" gfc-alice sh -c 'echo kept > /home/ghost/marker'
row "stop" stopped "$(prov POST /v1/spaces/alice/stop | jget state)"
row "the stopped container is not running" false "$(docker inspect --format '{{.State.Running}}' gfc-alice)"
row "archive" archived "$(prov POST /v1/spaces/alice/archive | jget state)"
row "an archived space has no container" gone "$(docker inspect gfc-alice >/dev/null 2>&1 && echo present || echo gone)"
row "an archived space keeps its volume" kept "$(docker volume inspect gfv-alice >/dev/null 2>&1 && echo kept || echo gone)"
row "start brings it back" running "$(prov POST /v1/spaces/alice/start | jget state)"
row "with its data" kept "$(docker exec -u "$A_UID" gfc-alice cat /home/ghost/marker 2>&1)"
echo "== a space that hangs"
A_ADDR=""; addr() { timeout 5 docker inspect "gfc-$1" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' 2>/dev/null; }; gate() { curl -s -m 4 -o /dev/null -w '%{http_code}' "http://$1:8790/"; }
cgroup() { find /sys/fs/cgroup -type d -name "*$(docker ps --no-trunc --filter "name=^/$1\$" --format '{{.ID}}')*" | head -1; }
healthy() { A_ADDR=$(addr alice); for _ in $(seq 150); do [ "$(gate "$A_ADDR")" = 401 ] && [ "$(docker inspect gfc-alice --format '{{.State.Health.Status}}')" = healthy ] && return; sleep 1; done; bad "alice's space does not get healthy"; }
back() { for _ in $(seq "$1"); do A_ADDR=$(addr alice); [ -n "$A_ADDR" ] && [ "$(gate "$A_ADDR")" = 401 ] && break; sleep 2; done; }
marker() { timeout 20 docker exec -u "$A_UID" gfc-alice cat /home/ghost/marker 2>&1; }; AUDIT=/var/lib/ghostfleet-prov/audit.jsonl; ENDS=/var/lib/ghostfleet-end/log
revives() { grep '"verb":"revive","id":"alice"' $AUDIT | sed 's/.*"status":\([0-9]*\).*/\1/' | tr '\n' ' '; }; how() { grep '"verb":"revive","id":"alice","status":200' $AUDIT | tail -1 | sed 's/.*"how":"\([a-z]*\)".*/\1/'; }
stuck() { prov GET /v1/spaces/alice | grep '"stuck":[0-9]' >/dev/null && echo yes || echo no; }
rm -f $ENDS; sh $SRC/host/gvisor.sh install >/dev/null; KEEP=/usr/local/lib/ghostfleet/gvisor.sh
# The ten minutes are walked in a trial of their own. Here one, with 5 s for each answer: the steps are the same.
sed 's/}$/,"quietSeconds":60,"askSeconds":5}/' /etc/ghostfleet/provisioner.json > /etc/ghostfleet/provisioner-short.json
other_prov() { pkill -u ghostfleet-prov -f "provisioner.mjs --config $1"; sleep 1; rm -f $SOCK; }
row "a minute is refused to whoever does not say that it is a rig" refusing "$(runuser -u ghostfleet-prov -- timeout 10 node $SRC/provisioner/provisioner.mjs --config /etc/ghostfleet/provisioner-short.json 2>&1 | cut -d' ' -f1)"
other_prov /etc/ghostfleet/provisioner.json; GHOSTFLEET_RIG=1 start_prov /etc/ghostfleet/provisioner-short.json /var/log/prov-short.log $SRC
redrow "as installed, a silent space is let be for ten minutes, with a minute for each answer" "600 60" "$(patience /var/log/prov-short.log)"
# FIRST the plain kind: gVisor is well, and the program that answers for the space stands still.
healthy; BOB=$(docker inspect gfc-bob --format '{{.State.StartedAt}}'); STARTED=$(docker inspect gfc-alice --format '{{.State.StartedAt}}'); t0=$(date +%s)
docker exec -u "$A_UID" gfc-alice sh -c 'for p in $(ps ax -o pid,args | awk "/[g]ate\.mjs/ { print \$1 }"); do kill -STOP $p; done'
sleep 60; redrow "a space whose program hangs is started again" 401 "$(gate "$A_ADDR")"; row "and Docker alone calls it running" "running yes" "$(docker inspect gfc-alice --format '{{.State.Status}}') $(still)"
for _ in $(seq 200); do [ -n "$(revives)" ] && break; sleep 3; done; back 30
row "a space whose program hangs is started again ($(( $(date +%s) - t0 )) s)" "401 no 200  watcher kept" "$(gate "$A_ADDR") $(still) $(revives) $(how) $(marker)"
saw=$(grep '"verb":"revive","id":"alice"' $AUDIT | tail -1); row "and the audit says what was seen of it before" yes "$([ "$(grep -o 'no answer, [0-9]* % cpu, [0-9]* processes, [0-9]* MB' <<< "$saw" | wc -l)" -ge 2 ] && echo yes || echo "no: $saw")"
# THEN the kind only root can end: the programs under gVisor stand still, gVisor's own process lives, and its
# kill never comes back. What that costs bob is asked five times a second, at his gate and at the provisioner.
healthy; B_ADDR=$(addr bob); BOBLOG=$(mktemp)
( while :; do echo "$(date +%s.%N) $(curl -s -m 20 -o /dev/null -w '%{http_code} %{time_total}' "http://$B_ADDR:8790/") $(curl -s -m 20 -o /dev/null -w '%{http_code} %{time_total}' --unix-socket $SOCK -H "Authorization: Bearer $(cat $TOKF)" http://p/v1/spaces/bob)"; sleep 0.2; done > "$BOBLOG" ) & ASKS=$!
ms() { local s; s=$(date +%s%N); "$@" >/dev/null; echo $(( ($(date +%s%N) - s) / 1000000 )); }
others() { prov POST /v1/spaces/cleo/create; prov POST /v1/spaces/cleo/stop; prov POST /v1/spaces/cleo/start; prov POST /v1/spaces/cleo/delete; }
worst() { awk -v a="$1" -v b="$2" '$1 >= a && $1 <= b { n++; if ($3 > g) g = $3; if ($5 > p) p = $5; if ($2 != 401 || $4 != 200) bad++ } END { printf "%d %d %d %d\n", n, g * 1000, p * 1000, bad }' "$BOBLOG"; }
c0=$(date +%s.%N); O0=$(ms others); sleep 40; t0=$(date +%s); c1=$(date +%s.%N)
L=$(cat "$(cgroup gfc-alice)/cgroup.procs"); for p in $L; do grep -qx "$(awk '/^PPid/ { print $2 }' "/proc/$p/status")" <<< "$L" && kill -STOP "$p"; done
for _ in $(seq 300); do pgrep -f '^/usr/bin/docker kill gfc-alice' >/dev/null && break; sleep 2; done; echo "      Docker's kill began after $(( $(date +%s) - t0 )) s"
O1=$(ms others); row "the kill still hangs while the others are served" yes "$(pgrep -f '^/usr/bin/docker kill gfc-alice' >/dev/null && echo yes || echo no)"
redrow "one Docker call about it answers" yes "$(timeout 5 docker inspect gfc-alice >/dev/null 2>&1 && echo yes || echo no)"
for _ in $(seq 40); do [ "$(stuck)" = yes ] && break; sleep 2; done; row "the provisioner says it is dead ($(( $(date +%s) - t0 )) s), and leaves its name" "yes gfc-alice" "$(stuck) $(cat /var/lib/ghostfleet-prov/stuck)"
row "the audit says who has to act" 1 "$(grep -c '"verb":"revive","id":"alice","status":500.*root has to end it' $AUDIT)"
# There is no systemd here, so what ghostfleet-end.timer runs is run by hand. bob is on the list too, and is well.
echo gfc-bob >> /var/lib/ghostfleet-prov/stuck; echo gfc-nobody >> /var/lib/ghostfleet-prov/stuck
c2=$(date +%s.%N); sh $KEEP end-stuck; t1=$(date +%s); back 60
row "root ends it, and it is started again ($(( $(date +%s) - t1 )) s after, $(( $(date +%s) - t0 )) s after it hung)" "401 root kept no" "$(gate "$A_ADDR") $(how) $(marker) $(stuck)"
row "one line for it, one for a name that is no space, and none for bob, who is well" "gfc-alice ended,- refused" "$(cut -d' ' -f2- $ENDS | paste -sd,)"
c3=$(date +%s.%N); kill $ASKS; W0=$(worst "$c0" "$c1"); W1=$(worst "$c1" "$c2"); W2=$(worst "$c2" "$c3")
echo "      bob, before: $W0; while alice is dead: $W1; while root ends her and she starts: $W2 (asked, slowest gate ms, slowest status ms, wrong answers)"
# Asked often enough to have seen it: while she is dead, one question in two seconds at least.
row "a dead space costs bob nothing" yes "$(echo "$W0 $W1 $W2" | awk -v s="$(( ${c2%.*} - ${c1%.*} ))" '{ print ($1 > 50 && $5 * 2 > s && $9 > 5 && $8 + $12 == 0 && $6 <= 2 * $2 + 500 && $10 <= 2 * $2 + 500 && $7 <= 2 * $3 + 500 && $11 <= 2 * $3 + 500) ? "yes" : "no" }')"
row "nor a new space, its stop, start and delete ($O0 ms before, $O1 ms while)" yes "$([ "$O1" -le $(( 2 * O0 + 1000 )) ] && echo yes || echo no)"
row "bob's was let be" "$BOB" "$(docker inspect gfc-bob --format '{{.State.StartedAt}}')"
# LAST gVisor itself stopped too, and a delete that is the first to find it. Docker finishes that delete the moment
# root ends the space, and then there is no container to start: the space is made again, on the same files.
healthy; for p in $(cat "$(cgroup gfc-alice)/cgroup.procs"); do kill -STOP "$p"; done; t0=$(date +%s); N=$(revives | wc -w)
row "a delete that finds the space dead says so" 503 "$(curl -s -o /dev/null -w '%{http_code}' --max-time 150 --unix-socket $SOCK -X POST -H "Authorization: Bearer $(cat $TOKF)" http://p/v1/spaces/alice/delete)"
echo "      after $(( $(date +%s) - t0 )) s"; row "and has deleted nothing" gfv-alice "$(docker volume inspect gfv-alice --format '{{.Name}}' 2>&1)"
other_prov /etc/ghostfleet/provisioner-short.json
row "a provisioner that starts now serves the others at once" running "$(start_prov /etc/ghostfleet/provisioner.json /var/log/prov.log $SRC && prov GET /v1/spaces/bob | jget state)"
sleep 130; row "and does not try the dead one again" "$N 0 yes" "$(revives | wc -w) $(pgrep -fc '^/usr/bin/docker (kill|start|inspect|stop|rm) .*gfc-alice') $(stuck)"
sh $KEEP end-stuck; sleep 2; redrow "her container is still there to be started" gfc-alice "$(docker ps -a --filter 'name=^/gfc-alice$' --format '{{.Names}}' | grep . || echo none)"
t0=$(date +%s); back 60; row "she has a space again, with her files ($(( $(date +%s) - t0 )) s)" "401 kept" "$(gate "$A_ADDR") $(marker)"
# AND HER PERSON PRESSES "RESTART MY SPACE" in the first seconds (ee/team/server/restart.mjs), long before the watcher is
# sure. That is a stop, which finds her dead, and nothing more from them: the rest has to come by itself.
healthy; for p in $(cat "$(cgroup gfc-alice)/cgroup.procs"); do kill -STOP "$p"; done; t0=$(date +%s); N=$(revives | wc -w)
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 150 --unix-socket $SOCK -X POST -H "Authorization: Bearer $(cat $TOKF)" http://p/v1/spaces/alice/stop)
row "a restart that is asked for while the space is dead has it written down for root ($(( $(date +%s) - t0 )) s)" "503 yes gfc-alice" "$code $(stuck) $(cat /var/lib/ghostfleet-prov/stuck)"
sleep 65; redrow "without root's step it comes back" "401 $((N + 1))" "$(gate "$A_ADDR") $(revives | wc -w)"
sh $KEEP end-stuck; t1=$(date +%s); back 60
row "after root's step it comes back with nobody asking again, and with her files ($(( $(date +%s) - t1 )) s after it)" "401 $((N + 1)) root kept no" "$(gate "$A_ADDR") $(revives | wc -w) $(how) $(marker) $(stuck)"
row "delete" absent "$(prov POST /v1/spaces/alice/delete | jget state)"
row "a deleted space has no volume" gone "$(docker volume inspect gfv-alice >/dev/null 2>&1 && echo kept || echo gone)"
row "nor network" gone "$(docker network inspect gft-alice >/dev/null 2>&1 && echo present || echo gone)"
echo "== the machine restarts"
kill "$(cat /var/run/docker.pid)"; while [ -e /var/run/docker.pid ]; do sleep 0.3; done
if [ "$DISK" != null ]; then
  # Nothing of it is left after a real one: no mount, no node in a new /dev, no group.
  umount "$(sed -n 's/^at=//p' /etc/ghostfleet/disk.conf)"; rm -f /dev/ghostfleet-disk; find $G -depth -type d -exec rmdir {} + 2>/dev/null; [ ! -e $G ] || bad "the spaces' group is still there"
  PATH=/tmp/noloop:$PATH sh /usr/local/lib/ghostfleet/disk.sh mount >/dev/null 2>&1; redrow "Docker may start: the disk is mounted and its limit is there" 0 "$?"
  umount "$(sed -n 's/^at=//p' /etc/ghostfleet/disk.conf)"; sh /usr/local/lib/ghostfleet/disk.sh mount; row "Docker may start: the disk is mounted and its limit is there" "0 $NOW" "$? $(cat $G/io.max)"
fi
sh $SRC/net/firewall.sh apply >/dev/null; t0=$(date +%s); up_docker
for _ in $(seq 60); do h=$(curl -s -m 3 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $B_TOK" "http://$B_ADDR:8790/api/ghosts"); [ "$h" = 200 ] && break; sleep 0.5; done
row "bob's space is back by itself, at the same address ($(( $(date +%s) - t0 )) s)" 200 "$h"
[ "$DISK" = null ] || row "and it started in the group that is held" yes "$(grep -q '/ghostfleetspaces/' "/proc/$(docker inspect gfc-bob --format '{{.State.Pid}}')/cgroup" && echo yes || echo no)"
row "with its files" SENTINEL-OTHER-SPACE "$(docker exec -u "$B_UID" gfc-bob cat /home/ghost/secret.txt)"

n_calls=$(wc -l < /var/lib/ghostfleet-prov/audit.jsonl)
echo "      the audit holds $n_calls lines"
row "no audit line carries a gate token" 0 "$(grep -c "$B_TOK" /var/lib/ghostfleet-prov/audit.jsonl)"

kill "$RIGL" 2>/dev/null
echo
held="ALL ROWS HELD, AND EVERY RED SHOWED"; [ "$unshown" = 0 ] || held="ALL OTHER ROWS HELD AND SHOWED RED; $unshown COULD NOT BE SHOWN ON THIS MACHINE"
if [ "$fail" = 0 ]; then echo "$held"; else echo "SOME ROWS FAILED"; fi
exit "$fail"
