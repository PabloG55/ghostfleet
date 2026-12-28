#!/usr/bin/env bash
# Runs INSIDE the rig that `ee/install/test/vm-rig.sh hosted` boots: a server for people, made by an
# upgrade of a pilot. What an admin does with the released package, and then with this one:
#   old      the release that is out, with its relay, and one computer joined to it at the only name. Then a
#            site by hand in the Caddyfile, for a name of the relay's own
#   upgrade  this package over it: names of its own for the pages and the relay. The computer goes on
#            at the old name, and nothing a request carried is in Caddy's log
#   code     a code on the console, by the very command the install printed (the last line is the code)
#   in       after a person came in from outside (rig/walk.mjs): what was made for them
#   set-X, boot-X   the machine starts again with somebody's space on it, watched from before Docker by
#            rig/watch.mjs. `ours`: as installed. `broken`: the walls cannot be loaded. `before`: the units
#            as they were, which is how we know that the watcher sees a space without walls when there is one
#   app      a phone app's first call, as far as the relay's door, and its deletion
#   left     after they deleted themselves: nothing of them on this machine
#   docker   with two people's spaces up, Docker is started again by hand, under the same watcher
#   back     the way back with somebody living there: this package gives up what the released one does not know,
#            the released one goes over it, with the computer it had still in. What becomes of that person's file
#            is looked at then, and once more after the new package came back; at the end the way back stays
#   save     before the upgrade: a relay put in by hand between two releases, the sandbox, and a copy of the
#            settings, the data and that relay, as the deploy steps take it
#   last     the way back when that one does not do: all of it taken away but the data, the settings from the
#            copy, the released package, with somebody living there; and forward again
#   own      instead of upgrade: somebody gave the relay its own name by hand, in relay.env too, and the
#            computer joined there and holds its link. This package goes over it, and the link comes up
#            again by itself; then the way back, with the same computer
#   down     uninstall: the machine as it was
#   clean    instead of old and upgrade: this package where there was nothing before
# Each prints ok and FAIL lines, and ends 1 when any failed.
set -uo pipefail
PHASE="$1" OLD="$2" NEW="$3"
RIG="$(cd "$(dirname "$0")" && pwd -P)"
WAS=ghosts.acme.example APP=app.acme.example RELAY=relay.acme.example
DB=/var/lib/ghostfleet/relay/relay.json
FAILS=0
export NODE_EXTRA_CA_CERTS=/root/ca/ca.pem
want=(--domain "$APP" --https private --cert /root/ca/all.pem --key /root/ca/all.key --admin Ana --relay --relay-domain "$RELAY" --hosted --contact hello@acme.example --privacy-url https://acme.example/privacy/spaces --max-people 5 --trial)
ok()    { printf '  ok    %s\n' "$1"; }
bad()   { printf '  FAIL  %s\n' "$1"; FAILS=$((FAILS + 1)); }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else bad "$what"; fi; }
is()    { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: $3, not $2"; fi; }
get()   { curl -sS --cacert /root/ca/ca.pem -o /dev/null -w '%{http_code}' "$@" 2>/dev/null; }
# In a UTF-8 locale: byte by byte, the box-drawing set takes every line that begins with a tick or a cross.
quiet() { LC_ALL=C.UTF-8 grep -vE '^\s*(\.\.\.|Progress|Downloading|Packages:|\+{3,}|[│├└]|$)' "$1" | sed -E 's/#[0-9A-Za-z_-]{8,}/#<a secret>/' | tail -"${2:-40}" | sed 's/^/  | /'; }
snap()  {
  { for u in ghostfleet ghostfleet-prov ghostfleet-relay; do getent passwd "$u"; getent group "$u"; done; getent group docker
    for p in /etc/ghostfleet /opt/ghostfleet /var/lib/ghostfleet /var/lib/ghostfleet-prov /var/lib/ghostfleet-end /run/ghostfleet-prov /run/ghostfleet-relay-door /usr/local/lib/ghostfleet /etc/docker; do [ -e "$p" ] && find "$p" -printf '%p %m %u:%g %s\n'; done
    find /etc/systemd/system -name 'ghostfleet*' -printf '%p %m %s\n'
    docker ps -a --format 'container {{.Names}}'; docker volume ls --format 'volume {{.Name}}'; docker network ls --format 'network {{.Name}}'; docker images --format 'image {{.Repository}}:{{.Tag}}'
    docker info --format '{{range $n, $r := .Runtimes}}runtime {{$n}}{{"\n"}}{{end}}'
    nft list tables | grep -vE '^table ip6? (filter|nat|raw|mangle|security)$'
  } 2>/dev/null | sort
}
team()  { runuser -u ghostfleet -- sh -c 'set -a; . /etc/ghostfleet/team.env; exec node /opt/ghostfleet/current/ee/team/server/admin-cli.mjs "$@"' sh "$@"; }
machines() { node -p 'Object.values(JSON.parse(require("fs").readFileSync(process.argv[1])).machines).map((m) => m.label).sort().join()' "$DB"; }
# The numbers of those who are here now, to look for once they are gone.
ids() { node -p 'JSON.parse(require("fs").readFileSync("/var/lib/ghostfleet/team/real/users.json")).users.map((u) => u.id).join("\n")' >> /root/ids.txt; }
# A person who comes by the app, as far as a space of their own that runs: came <name> → their claim.
came() {
  local claim c n; claim="$(node -p 'require("crypto").randomBytes(32).toString("base64url")')"; c="$(team make-code "$1" | sed -n 2p)"; n="$(running)"
  for _ in $(seq 30); do ask start "{\"v\":1,\"code\":\"$c\",\"name\":\"$1\",\"claim\":\"$claim\"}" >/dev/null; [ "$(running)" -gt "$n" ] && break; sleep 2; done
  ids; echo "$claim"
}
ask() { curl -sS --cacert /root/ca/ca.pem -H 'X-GFW: 1' -d "$2" "https://$APP/api/app/$1"; }
leave() { ask delete "{\"v\":1,\"claim\":\"$1\",\"confirm\":true}"; }
running() { docker ps --format '{{.Names}}' 2>/dev/null | grep -c '^gfc-'; }
# Somebody with a space and a file of theirs in it. Sets claim, c and vol.
lives() {
  claim="$(came "$1")"; c="$(docker ps --format '{{.Names}}' | grep '^gfc-')"; vol="${c/#gfc-/gfv-}"
  docker exec "$c" sh -c 'echo "of Luz" > "$HOME/kept.txt"'; is "somebody lives there, with a file" "of Luz" "$(docker exec "$c" sh -c 'cat "$HOME/kept.txt"')"
}
file() { cat "$(docker volume inspect "$vol" --format '{{.Mountpoint}}')/kept.txt" 2>&1; }
# What a ghost says reaches its person only through the space's own tools (its jq, its shell), and a real answer needs an
# account with Claude, so nothing here ever had one: a space went out that could not read any. So a conversation is put
# in one, a question and its answer, and read there as the page does.
reads() {
  is "a conversation is read in the space, question and answer" "user: what time is it / assistant: three" "$(docker exec -i "$1" sh <<'IN' 2>&1 | node -e 'let s = ""; process.stdin.on("data", (x) => { s += x; }).on("end", () => { try { console.log(JSON.parse(s).messages.map((m) => `${m.role}: ${m.text}`).join(" / ")); } catch { console.log(s.trim().slice(0, 200) || "nothing"); } })'
d=$(mktemp -d); t=$d/said.jsonl
echo '{"type":"user","timestamp":"2026-01-01T10:00:00.000Z","message":{"role":"user","content":"what time is it"}}' > "$t"
echo '{"type":"assistant","timestamp":"2026-01-01T10:00:05.000Z","message":{"role":"assistant","content":[{"type":"text","text":"three"}],"stop_reason":"end_turn"}}' >> "$t"
echo '{"session_id":"rig-1","sock":"cf-rig","slot":"said","transcript":"'"$t"'","ts":1}' > "$d/rig-1.json"
CLAUDE_FLEET_DIR=$d /opt/ghostfleet/bin/fleet-read -s cf-rig --json said; rm -rf "$d"
IN
)"
}
account() { node -p 'JSON.parse(require("fs").readFileSync("/var/lib/ghostfleet/team/real/users.json")).users.filter((u) => u.name === "Luz" && !u.disabled).length'; }
# A relay put in by hand between two releases: a folder beside the releases, and a file beside the unit that
# starts it from there. This package's relay stands for it, or GFI_RIG_RELAY's own folder and script do.
SIDE=/etc/systemd/system/ghostfleet-relay.service.d
relay_runs() { tr '\0' ' ' < "/proc/$(systemctl show -p MainPID --value ghostfleet-relay)/cmdline" | grep -oE '/opt/ghostfleet/[^ ]+'; }
standin() { cat /root/standin.txt 2>/dev/null; }
stand_in() {
  local d=/opt/ghostfleet/relay-0123456789ab
  if [ -f /root/relay-box/put.sh ]; then
    (cd /root/relay-box && bash ./put.sh go) > /root/put.txt 2>&1 || { bad "the script that puts a relay in"; quiet /root/put.txt 20; }
    d="$(relay_runs)"; d="${d%/ee/relay/server.mjs}"
  else
    mkdir -p "$d/ee/team" "$SIDE"; cp -r "$NEW/lib" "$d/"; cp -r "$NEW/ee/relay" "$d/ee/"; cp -r "$NEW/ee/team/server" "$d/ee/team/"
    printf '[Service]\nExecStart=\nExecStart=/usr/bin/env node %s/ee/relay/server.mjs\n' "$d" > "$SIDE/50-relay-fix.conf"
    systemctl daemon-reload; systemctl restart ghostfleet-relay; sleep 1
  fi
  echo "$d" > /root/standin.txt
  is "a relay is put in by hand, and is the one that runs" "/opt/ghostfleet/relay-/ee/relay/server.mjs" "$(relay_runs | sed -E 's/relay-[0-9a-f]{12}/relay-/')"
}
# After this package: its own relay runs, and the folder is there for the way back. $1: what the install printed.
gave_way() {
  [ -n "$(standin)" ] || return 0
  is "the relay that runs is this package's, and nothing starts the other" "/opt/ghostfleet/current/ee/relay/server.mjs " "$(relay_runs) $(ls "$SIDE" 2>/dev/null)"
  check "...whose folder is there, and is named" sh -c "test -f $(standin)/ee/relay/server.mjs && grep -qF '$(standin) is still there' $1"
}
# Before the older package goes in: that relay again, out of the copy, so that the older one never runs.
stand_in_again() {
  [ -n "$(standin)" ] || return 0
  journalctl -n 1 --show-cursor | sed -n 's/^-- cursor: //p' > /root/again.cursor
  tar -C / -xzf /root/before-hosted.tgz "${SIDE#/}" "$(standin | cut -c2-)" && systemctl daemon-reload; is "the relay put in by hand is there again, before the older package" 0 "$?"
}
still_in() { [ -z "$(standin)" ] || is "the relay that runs is the one put in by hand" "$(standin)/ee/relay/server.mjs" "$(relay_runs)"; }
# Not only at the end: by the system's log, every start since the file was put back, with the program that came of it.
older_never() {
  [ -n "$(standin)" ] || return 0
  journalctl -u ghostfleet-relay --after-cursor "$(cat /root/again.cursor)" -o json --no-pager > /root/starts.json
  is "...and at no start since then was it another, by the system's log" "$(standin)/ee/relay/server.mjs" "$(node -e '
    const rows = require("fs").readFileSync("/root/starts.json", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const starts = new Set(rows.filter((r) => r.JOB_TYPE === "start" && r.JOB_RESULT === "done").map((r) => r.INVOCATION_ID)), ran = new Map();
    for (const r of rows) if (r._PID !== "1" && r._CMDLINE) ran.set(r._SYSTEMD_INVOCATION_ID, /\/opt\/ghostfleet\/\S+/.exec(r._CMDLINE)?.[0] || r._CMDLINE);
    const unknown = [...starts].filter((i) => !ran.has(i)).length;
    console.error(`  | ${starts.size} starts since then`);
    console.log([...new Set(ran.values()), ...(unknown ? [`${unknown} that said nothing`] : []), ...(starts.size ? [] : ["no start"])].join(", "));')"
}
# The released package is in its place, whatever came between.
released() {
  still_in
  older_never
  is "...as the very release that was there" "$(cat /root/was.txt)" "$(readlink /opt/ghostfleet/current)"
  is "its page answers" 200 "$(get "https://$WAS/api/health")"
  is "the computer signs in, as it did" "$(node -p 'JSON.parse(require("fs").readFileSync("/root/machine.json")).machine')" "$(node "$RIG/machine.mjs" "$OLD" auth "https://$WAS/relay")"
  is "the person's file is still there, and their account" "of Luz 1" "$(file) $(account)"
}
# And forward once more: what the person finds then.
forward() {
  local rc st=""
  node "$NEW/bin/npx-install.mjs" install "${want[@]}" --old-domain "$WAS" --yes > /root/fwd.txt 2>&1; rc=$?
  is "this package goes over it once more" 0 "$rc"; [ "$rc" = 0 ] || quiet /root/fwd.txt 20
  gave_way /root/fwd.txt
  for _ in $(seq 30); do st="$(ask state "{\"v\":1,\"claim\":\"$claim\"}")"; grep -qE '"state":"(ready|making|waking)"' <<< "$st" && break; sleep 2; done
  echo "  | the app is told: $(sed -E 's/#[^"]*/#<a secret>/' <<< "$st" | head -c 200)"
  check "the app still has its place" grep -qE '"state":"(ready|making|waking)"' <<< "$st"
  for _ in $(seq 30); do [ "$(running)" = 1 ] && break; sleep 2; done
  is "...in the same space, with the file" "of Luz" "$(docker exec "$c" sh -c 'cat "$HOME/kept.txt"' 2>&1)"
  timer
  leave "$claim" >/dev/null; sleep 1; is "and leaves with everything" "0 0" "$(spaces) $(docker volume ls -q | grep -c '^gfv-')"
}
# A dead space is ended by a timer of the sandbox's script, where that has one. Nobody misses it until then.
timer() {
  grep -q ghostfleet-end.timer "$NEW/ee/ghosts-team/host/gvisor.sh" 2>/dev/null || return 0
  is "what ends a dead space runs every minute" "active success" "$(systemctl is-active ghostfleet-end.timer) $(systemctl show -p Result --value ghostfleet-end.service)"
}
# When the memory runs out, the services are the last to be ended. Asked of each one's own process, and Caddy's is not
# its unit's. A machine that is itself a container needs CAP_SYS_RESOURCE for it (bit 24), or to have been started
# that low itself. Without either it is 0 for all of them, and what counts is that they run.
lowered() {
  local s out="" may=0; [ $(( (0x$(awk '/^CapEff/ {print $2}' /proc/1/status) >> 24) & 1 )) = 1 ] || [ "$(cat /proc/1/oom_score_adj)" -le -500 ] && may=-500
  for s in relay relay-door team provisioner; do out="$out $(cat "/proc/$(systemctl show -p MainPID --value "ghostfleet-$s")/oom_score_adj" 2>&1)"; done
  out="$out $(cat "/proc/$(docker inspect -f '{{.State.Pid}}' ghostfleet-caddy)/oom_score_adj" 2>&1)"
  if [ $may = 0 ]; then echo "  | this machine may not lower what a program is ended for: with a full memory its services are ended like any other"; fi
  is "relay, door, Team server, provisioner and Caddy are ended last, if this machine may say so" "$may $may $may $may $may" "${out# }"
}
# How long a space may be silent before it is ended, as the provisioner that runs says it. A test rig may have it
# shorter, by a word in the unit that no install writes: with it on a real machine, spaces that are busy would be ended.
patience() { echo "$(journalctl -u ghostfleet-provisioner -o cat --no-pager | grep -o 'ended after .*' | tail -1) $(systemctl show ghostfleet-provisioner -p Environment | grep -c GHOSTFLEET_RIG)"; }
TEN="ended after 600 s without an answer, 60 s for each 0"
see() { node -p 'const s = JSON.parse(require("fs").readFileSync("/root/watch.json")); s[process.argv[1]]' "$1"; }
spaces() { docker ps -a --filter label=ghostfleet.team=1 --format '{{.Names}}' | grep -c '^gfc-'; }

# Our own CA and one certificate for the three names, and the machine as it is before anything of ours.
names() {
  mkdir -p /root/ca && cd /root/ca || exit 99
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 -subj '/CN=Acme rig CA' -keyout ca.key -out ca.pem 2>/dev/null
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=$APP" -keyout all.key -out all.csr 2>/dev/null
  printf 'subjectAltName=DNS:%s,DNS:%s,DNS:%s\n' "$WAS" "$APP" "$RELAY" > san.ext
  openssl x509 -req -in all.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile san.ext -out all.pem 2>/dev/null
  cd / || exit 99
  echo "127.0.0.1 $WAS $APP $RELAY" >> /etc/hosts
  snap > /root/before.txt
}
case "$PHASE" in
clean)
  names
  apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y bzip2 >/dev/null 2>&1
  mkdir -p /etc/ghostfleet && echo 'nameserver 1.1.1.1' > /etc/ghostfleet/space-resolv.conf
  node "$NEW/bin/npx-install.mjs" install "${want[@]}" --yes > /root/new.txt 2>&1; rc=$?
  is "it installs where nothing of ours was" 0 "$rc"; [ "$rc" = 0 ] || quiet /root/new.txt 30
  is "its page answers" 200 "$(get "https://$APP/api/health")"
  # The certificate names it too, so only the missing site keeps it from answering.
  is "a name no answer gave has nothing of ours, the relay neither" "0 0" "$(curl -sS --cacert /root/ca/ca.pem "https://$WAS/" 2>/dev/null | wc -c) $(curl -sS --cacert /root/ca/ca.pem "https://$WAS/relay/v1/health" 2>/dev/null | wc -c)"
  echo "  | there: $(curl -sS --cacert /root/ca/ca.pem -o /dev/null -w 'http %{http_code}' "https://$WAS/" 2>&1 | tr '\n' ' '); the relay at its own: $(get "https://$RELAY/relay/v1/health") $(get "https://$RELAY/")"
  lowered
  ;;
old)
  names
  node "$OLD/bin/npx-install.mjs" install --domain "$WAS" --https private --cert /root/ca/all.pem --key /root/ca/all.key --admin Ana --relay --yes > /root/old.txt 2>&1; rc=$?
  quiet /root/old.txt 14; is "the released package installs, with its relay" 0 "$rc"
  is "its page answers" 200 "$(get "https://$WAS/api/health")"
  code="$(runuser -u ghostfleet-relay -- node /opt/ghostfleet/current/ee/relay/admin.mjs --data /var/lib/ghostfleet/relay invite --label laptop --url "https://$WAS/relay" 2>&1 | grep -oE '[A-Za-z0-9_-]{60,}' | head -1)"
  id="$(node "$RIG/machine.mjs" "$OLD" join "https://$WAS/relay" "$code")"
  check "a computer joins it at the only name ($id)" test -s /root/machine.json
  is "and signs in" "$id" "$(node "$RIG/machine.mjs" "$OLD" auth "https://$WAS/relay")"
  # And the relay's own name as somebody tried it before the install could give it one: a site by hand,
  # with a certificate of its own. The relay still goes by the first name.
  cd /root/ca || exit 99
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=$RELAY" -keyout relay.key -out relay.csr 2>/dev/null
  printf 'subjectAltName=DNS:%s\n' "$RELAY" > relay.ext
  openssl x509 -req -in relay.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile relay.ext -out relay.pem 2>/dev/null; cd / || exit 99
  install -m 0644 /root/ca/relay.pem /etc/ghostfleet/tls/relay-cert.pem; install -m 0600 /root/ca/relay.key /etc/ghostfleet/tls/relay-key.pem
  { printf "\n# The relay's own address. Nothing but the relay answers here.\n%s {\n\ttls /etc/ghostfleet/tls/relay-cert.pem /etc/ghostfleet/tls/relay-key.pem\n" "$RELAY"
    printf '\thandle /relay/v1/* {\n\t\treverse_proxy 127.0.0.1:8791 {\n\t\t\theader_up -Cookie\n\t\t\theader_up -Authorization\n\t\t\theader_up X-Forwarded-For {remote_host}\n\t\t}\n\t}\n\thandle {\n\t\trespond 404\n\t}\n}\n'; } >> /etc/ghostfleet/Caddyfile
  systemctl restart ghostfleet-caddy; for _ in $(seq 20); do [ "$(get "https://$RELAY/")" = 404 ] && break; sleep 1; done
  is "a site by hand answers at the relay's own name, and nothing but the relay" 404 "$(get "https://$RELAY/")"
  ;;
upgrade)
  # The way back is run from a copy of the release that is on the machine: a release is a whole package, and
  # what it was packed from is not always known any more. The installer keeps only one release beside its own.
  cp -a "$(readlink -f /opt/ghostfleet/current)" /root/released; readlink /opt/ghostfleet/current > /root/was.txt
  id="$(node -p 'JSON.parse(require("fs").readFileSync("/root/machine.json")).machine')"
  key="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).machines[process.argv[2]].pub' "$DB" "$id")"
  was="$(snap)"
  # What a plain Ubuntu lacks for the sandbox, by the check's own words.
  if ! command -v bzip2 >/dev/null; then      # `save` has put it there
    node "$NEW/bin/npx-install.mjs" install "${want[@]}" --old-domain "$WAS" --yes > /root/lacks.txt 2>&1
    fix="$(grep -oE 'apt-get install -y [a-z0-9 ]+' /root/lacks.txt | head -1)"
    is "what is missing is said, with the line that puts it there" "apt-get install -y bzip2" "$fix"
    [ -z "$fix" ] || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive $fix; } >/dev/null 2>&1
  fi
  node "$NEW/bin/npx-install.mjs" install "${want[@]}" --yes > /root/no.txt 2>&1; rc=$?
  check "without a word on the old name it is refused, since a computer signs that name" sh -c "[ $rc != 0 ] && grep -q 'old-domain $WAS' /root/no.txt"
  a=(--domain "$APP" --https private --cert /root/ca/all.pem --key /root/ca/all.key --relay --old-domain "$WAS" --yes)
  node "$NEW/bin/npx-install.mjs" install "${a[@]}" > /root/no2.txt 2>&1; rc=$?
  check "nor with the site by hand left unsaid, which it would write away" sh -c "[ $rc != 0 ] && grep -q 'also serves $RELAY' /root/no2.txt"
  # Not what the services that go on running write down meanwhile: the hourly look alone adds a line.
  is "...and nothing was changed" "" "$(diff <(grep -v '^/var/lib/' <<< "$was") <(snap | grep -v '^/var/lib/'))"
  # A container on a network of its own names only itself: the script has to stop and say so, and the
  # admin writes the file. On the machine's own network there is an answer, and nothing to write.
  if ! grep -E '^nameserver' /etc/resolv.conf | grep -qv ' 127\.'; then
    check "no name server for the spaces: said, with the file to write" sh -c '! "$0" apply > /root/names.txt 2>&1 && grep -q "> /etc/ghostfleet/space-resolv.conf" /root/names.txt' "$NEW/ee/ghosts-team/net/firewall.sh"
    echo 'nameserver 1.1.1.1' > /etc/ghostfleet/space-resolv.conf
  fi
  start=$(date +%s)
  node "$NEW/bin/npx-install.mjs" install "${want[@]}" --old-domain "$WAS" --yes > /root/new.txt 2>&1; rc=$?
  quiet /root/new.txt 70; is "this package installs over it ($(( $(date +%s) - start )) s)" 0 "$rc"
  gave_way /root/new.txt
  is "the page answers at its new name" 200 "$(get "https://$APP/api/health")"
  curl -sS --cacert /root/ca/ca.pem "https://$APP/api/health" | sed 's/^/  | /'; echo

  is "the computer is in the list with the key it had" "$key" "$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).machines[process.argv[2]].pub' "$DB" "$id")"
  is "it signs in at the old name, as it did" "$id" "$(node "$RIG/machine.mjs" "$OLD" auth "https://$WAS/relay")"
  is "and at the new one" "$id" "$(node "$RIG/machine.mjs" "$NEW" auth "https://$RELAY/relay")"

  for p in / /api/health /join /relay /relay/ /index.html; do is "https://$RELAY$p is nothing" 404 "$(get "https://$RELAY$p")"; done
  is "the old name sends a page on to the new one" "302 https://$APP/join?x=1" "$(curl -sS --cacert /root/ca/ca.pem -o /dev/null -w '%{http_code} %{redirect_url}' "https://$WAS/join?x=1")"
  check "the pages' name has no relay" sh -c "! node $RIG/machine.mjs $NEW auth https://$APP/relay"

  for s in relay relay-door team provisioner caddy firewall; do is "ghostfleet-$s" active/enabled "$(systemctl is-active "ghostfleet-$s")/$(systemctl is-enabled "ghostfleet-$s")"; done
  lowered
  systemd-analyze security ghostfleet-relay-door.service --no-pager 2>/dev/null | tail -1 | sed 's/^/  | /'
  is "the door's folder lets in the Team server's group and nobody else" "ghostfleet-relay:ghostfleet 710" "$(stat -c '%U:%G %a' /run/ghostfleet-relay-door/team)"
  check "...so the Team server can ask" runuser -u ghostfleet -- test -S /run/ghostfleet-relay-door/team/door.sock
  check "...and another user cannot" sh -c '! runuser -u nobody -- test -S /run/ghostfleet-relay-door/team/door.sock'
  is "a door asked without the token says no" 401 "$(runuser -u ghostfleet -- curl -sS -o /dev/null -w '%{http_code}' --unix-socket /run/ghostfleet-relay-door/team/door.sock -X POST -d '{}' http://door/v1/invite)"
  is "the system's log forgets after 30 days" "MaxRetentionSec=30day MaxFileSec=1day active" "$(systemd-analyze cat-config systemd/journald.conf | grep -E '^Max(Retention|File)Sec' | xargs) $(systemctl is-active systemd-journald)"
  # By journald's own word at its start: the size is a setting for a log on disk, and says nothing to one in memory.
  is "...and stays under 200 MB" "max 200.0M" "$(journalctl -u systemd-journald -o cat --no-pager | grep -oE 'max [0-9.]+[KMG]' | tail -1)"
  check "the spaces' runtime is in Docker" sh -c 'docker info --format "{{json .Runtimes}}" | grep -q ghostfleet-space'

  # A relay that is down is when Caddy writes a line for each request. None may say who asked, or what for.
  systemctl stop ghostfleet-relay
  is "with the relay down" 502 "$(get "https://$RELAY/relay/v1/client?m=CANARY-7Q")"
  systemctl start ghostfleet-relay; sleep 1
  journalctl -u ghostfleet-caddy --no-pager -o cat > /root/caddy.log 2>&1
  check "Caddy wrote that it failed" grep -q '"status":502\|connection refused' /root/caddy.log
  check "...and not what was asked for, nor by whom" sh -c '! grep -qE "CANARY-7Q|remote_ip|client_ip|User-Agent" /root/caddy.log'
  check "...and the relay is back for the computer" node "$RIG/machine.mjs" "$OLD" auth "https://$WAS/relay"

  was="$(snap)"; node "$NEW/bin/npx-install.mjs" install > /root/again.txt 2>&1
  check "again, with no flags: nothing to change" grep -q 'Nothing to change' /root/again.txt
  grep -q 'Nothing to change' /root/again.txt || quiet /root/again.txt
  is "...and nothing did" "$was" "$(snap)"
  ;;
code)
  # The line as printed, but for sudo, which this machine has not.
  line="$(grep -E '^ *sudo -u ghostfleet .*make-code' /root/new.txt | head -1 | sed -e 's/^ *sudo -u ghostfleet/runuser -u ghostfleet --/' -e 's/"<[^>]*>"/"Sam from the gym"/')"
  [ -n "$line" ] || { echo "  FAIL  the install printed no make-code line"; exit 1; }
  sh -c "$line" | sed -n 2p
  exit 0 ;;
in)
  is "one account" 1 "$(node -p 'JSON.parse(require("fs").readFileSync("/var/lib/ghostfleet/team/real/users.json")).users.length')"
  ids
  is "one space" 1 "$(spaces)"
  c="$(docker ps --format '{{.Names}}' | grep '^gfc-' | head -1)"
  docker inspect "$c" --format '  | {{.Name}} runtime={{.HostConfig.Runtime}} readonly={{.HostConfig.ReadonlyRootfs}} memory={{.HostConfig.Memory}} network={{.HostConfig.NetworkMode}}'
  is "it runs in the sandbox" ghostfleet-space "$(docker inspect "$c" --format '{{.HostConfig.Runtime}}')"
  reads "$c"
  is "it may be silent for ten minutes, and nothing here says that this is a test rig" "$TEN" "$(patience)"
  # The provisioner's own lines, held by this kernel and not only written down: beside each address, the same
  # try from outside the unit, so that a closed one is known to be closed by it.
  walls=(); while read -r l; do walls+=(-p "$l"); done < <(grep -E '^(IPAddress|RestrictAddressFamilies)' /etc/systemd/system/ghostfleet-provisioner.service)
  knock() { "${@:3}" /usr/bin/env node -e 'const s = require("net").connect(+process.argv[2], process.argv[1]); const end = (w) => { console.log(w); process.exit(0); }; s.on("connect", () => end("open")); s.on("error", () => end("closed")); setTimeout(() => end("closed"), 3000)' "$1" "$2" 2>/dev/null; }
  unit() { systemd-run -q --pipe --wait -p User=ghostfleet-prov "${walls[@]}" "$@"; }
  gate="$(docker inspect "$c" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')"
  is "the provisioner may ask the space's gate ($gate)" "open open" "$(knock "$gate" 8790 env) $(knock "$gate" 8790 unit)"
  is "...and not the Team server, nor the relay, on this machine" "open closed, open closed" "$(knock 127.0.0.1 8790 env) $(knock 127.0.0.1 8790 unit), $(knock 127.0.0.1 8791 env) $(knock 127.0.0.1 8791 unit)"
  check "the code is in no file and no log" sh -c '! grep -rqF "$0" /var/lib/ghostfleet /var/lib/ghostfleet-prov /etc/ghostfleet && ! journalctl --no-pager | grep -qF "$0"' "$(cat /root/code.txt)"
  timer ;;
set-*)
  F=/etc/systemd/system/ghostfleet-firewall.service
  printf '[Unit]\nDefaultDependencies=no\nBefore=ghostfleet-firewall.service docker.service containerd.service\n[Service]\nExecStart=/usr/bin/node %s/watch.mjs /root/watch.json\n[Install]\nWantedBy=sysinit.target\n' "$RIG" > /etc/systemd/system/rig-watch.service
  systemctl enable rig-watch.service >/dev/null 2>&1; rm -f /root/watch.json
  is "a space is up before it" 1 "$(docker ps --format '{{.Names}}' | grep -c '^gfc-')"
  case "$PHASE" in
  set-broken) cp /etc/ghostfleet/space-resolv.conf /root/names.was; echo '# nobody' > /etc/ghostfleet/space-resolv.conf ;;
  set-before) cp "$F" /root/unit.was; rm /etc/systemd/system/docker.service.d/ghostfleet-walls.conf
    sed -i -e 's/^Before=docker.service /Before=/' -e 's/^After=nftables.service/After=docker.service/' -e 's/^ExecStart=\(.*\) apply$/&\nExecStop=\1 remove/' "$F" ;;
  esac
  sync ;;
boot-*)
  echo "127.0.0.1 $WAS $APP $RELAY" >> /etc/hosts   # Docker writes this file anew at every start of the rig
  come() { for _ in $(seq 60); do [ "$(running)" = 1 ] && [ "$(get "https://$APP/api/health")" = 200 ] && return 0; sleep 1; done; return 1; }
  told() { sleep 1; node -p 'const s = JSON.parse(require("fs").readFileSync("/root/watch.json")); [...s.changes, `${s.samples} looks, ${s.up} with a space up, ${s.bare} of them without walls; the longest pause ${s.slowest} ms`].map((l) => "  | " + l).join("\n")'; }
  # At nobody's space the walls being up proves nothing, and a watcher that came late saw nothing.
  watched() { is "it was watched from before the walls" "walls down, spaces 0" "$(see changes | grep -oE 'walls down, spaces 0' | head -1)"; }
  case "$PHASE" in
  boot-ours)
    check "the machine starts, and the space with it, by itself" come
    told; watched
    check "the watcher saw the space up" [ "$(see up)" -gt 0 ]
    is "at no moment without the walls" 0 "$(see bare)"
    for _ in 1 2 3; do systemctl restart ghostfleet-firewall; done; sleep 1
    is "...nor while they are loaded again, three times" 0 "$(see bare)" ;;
  boot-broken)
    for _ in $(seq 30); do systemctl is-failed -q docker && break; sleep 1; done
    told; watched
    is "walls that cannot be loaded: Docker does not start" failed "$(systemctl is-active docker)"
    is "...so no space was up, at any moment" 0 "$(see up)"
    check "...and its log says why" sh -c 'journalctl -u docker --no-pager > /root/docker.log; grep -q "names no IPv4 name server" /root/docker.log'
    cp /root/names.was /etc/ghostfleet/space-resolv.conf
    systemctl reset-failed; systemctl start ghostfleet-firewall docker ghostfleet-provisioner ghostfleet-team ghostfleet-caddy
    check "put right and started, all of it is back" come
    is "...behind its walls" 0 "$(see bare)" ;;
  boot-before)
    come; told
    check "as it was before, the watcher sees a space without walls" [ "$(see bare)" -gt 0 ]
    node "$NEW/bin/npx-install.mjs" install --yes > /root/put.txt 2>&1; rc=$?
    is "an install puts the units back" 0 "$rc"; check "...as they were" cmp -s /root/unit.was /etc/systemd/system/ghostfleet-firewall.service
    systemctl restart rig-watch; sleep 1; systemctl restart ghostfleet-firewall; sleep 1
    is "...and from then on the walls stay up" "walls up, spaces 1" "$(see changes | grep -oE 'walls [a-z]+, spaces [0-9]+' | xargs -d '\n')"
    systemctl disable --now rig-watch.service >/dev/null 2>&1; rm -f /etc/systemd/system/rig-watch.service; systemctl daemon-reload ;;
  esac ;;
docker)
  systemctl restart rig-watch; sleep 1
  claim="$(came Vera)"; is "two people's spaces are up" 2 "$(running)"
  was="$(docker ps --format '{{.Names}}' | grep '^gfc-' | sort)"
  systemctl restart docker
  for _ in $(seq 60); do [ "$(running)" = 2 ] && [ "$(get "https://$APP/api/health")" = 200 ] && break; sleep 1; done
  is "Docker started again by hand: both are back by themselves" "$was" "$(docker ps --format '{{.Names}}' | grep '^gfc-' | sort)"
  sleep 1; echo "  | $(see samples) looks, $(see up) with a space up, $(see bare) of them without walls"
  check "the watcher saw them go and come" sh -c '[ "$(grep -o "spaces 2" /root/watch.json | wc -l)" -ge 2 ] && grep -q "spaces 0" /root/watch.json'
  is "...at no moment without the walls" 0 "$(see bare)"
  is "the page and the provisioner are up" "200 active" "$(get "https://$APP/api/health") $(systemctl is-active ghostfleet-provisioner)"
  leave "$claim" >/dev/null; sleep 1; is "the second one left again" 1 "$(running)"
  ;;
app)
  claim="$(node -p 'require("crypto").randomBytes(32).toString("base64url")')"
  c="$(team make-code 'Rosa' | sed -n 2p)"
  for _ in $(seq 20); do r="$(ask start "{\"v\":1,\"code\":\"$c\",\"name\":\"Rosa\",\"claim\":\"$claim\"}")"; grep -qE '"label": *"space-p-' "$DB" && break; sleep 3; done
  ids; was="$(spaces)"
  echo "  | start: $r"
  check "a phone's first call makes a space, and the relay an invite for it" grep -qE '"label": *"space-p-' "$DB"
  check "the relay's log says the label and no code" sh -c 'grep -hE "space-p-" /var/lib/ghostfleet/relay/log/* | grep -q invite'
  echo "  | delete: $(ask delete "{\"v\":1,\"claim\":\"$claim\",\"confirm\":true}")"
  sleep 1; is "deleted, its space is gone" "$((was - 1))" "$(spaces)"
  check "...and its invite at the relay" sh -c '! grep -qE "\"label\": *\"space-p-" "$0"' "$DB"
  ;;
left)
  is "no container, volume or network of a person" "0 0 0" "$(spaces) $(docker volume ls -q | grep -c '^gfv-') $(docker network ls --format '{{.Name}}' | grep -c '^gft-')"
  is "no account, passkey or sign-in" "0 0 0" "$(cd /var/lib/ghostfleet/team/real && node -p 'const r=(f,d)=>{try{return JSON.parse(require("fs").readFileSync(f))}catch{return d}}; [r("users.json",{users:[]}).users.length, Object.keys(r("passkeys.json",{creds:{}}).creds).length, Object.keys(r("logins.json",{})).length].join(" ")')"
  is "the relay has nothing of a space, and the computer if one joined" "$([ ! -e /root/machine.json ] || echo laptop)" "$(machines)"
  f="$(grep -rliE "Sam Rivera|Sam from the gym|Rosa|$(paste -sd'|' /root/ids.txt)" /var/lib/ghostfleet /etc/ghostfleet 2>/dev/null | grep -v '^/var/lib/ghostfleet/relay/log/')"
  is "no file of the Team server or the relay still names them" "" "$f"
  echo "  the provisioner's own record (30 days): $(grep -cf /root/ids.txt /var/lib/ghostfleet-prov/audit.jsonl 2>/dev/null) lines with their number; the relay's log (14 days): $(cat /var/lib/ghostfleet/relay/log/* | grep -cf /root/ids.txt)"
  [ ! -e /root/machine.json ] || check "the computer is still in" node "$RIG/machine.mjs" "$OLD" auth "https://$WAS/relay"
  ;;
back)
  lives Luz
  node "$NEW/bin/npx-install.mjs" install --no-hosted --no-trial --max-people 0 --domain "$WAS" --relay-domain none --old-domain none --yes > /root/less.txt 2>&1; rc=$?
  is "back to a company's settings, at the only name" 0 "$rc"; [ "$rc" = 0 ] || quiet /root/less.txt 20
  is "nothing of ours in Docker's start or in the system's log" "" "$(ls /etc/systemd/system/docker.service.d /etc/systemd/journald.conf.d 2>/dev/null)"
  node /root/released/bin/npx-install.mjs install --yes > /root/old2.txt 2>&1; rc=$?
  is "the released package goes over it" 0 "$rc"; [ "$rc" = 0 ] || quiet /root/old2.txt 20
  released
  timer
  # A name it was given before, of a space that is well: left alone, though the released package never takes it back.
  up="$(docker inspect "$c" --format '{{.State.StartedAt}}')"; echo "$c" > /var/lib/ghostfleet-prov/stuck; systemctl start ghostfleet-end.service 2>/dev/null
  is "...and leaves a space alone that is well" "$up" "$(docker inspect "$c" --format '{{.State.StartedAt}}')"; rm -f /var/lib/ghostfleet-prov/stuck
  echo "  | their space under the released package: $(docker ps -a --filter "name=^$c\$" --format '{{.Status}}'); at the pages' name for the app: $(ask state "{\"v\":1,\"claim\":\"$claim\"}" 2>&1 | head -c 200)"
  systemctl restart ghostfleet-team ghostfleet-provisioner; sleep 3
  is "...after its services start again too" "of Luz 1" "$(file) $(account)"
  forward
  sleep 11   # five starts of one service in ten seconds are all systemd gives, and three installs in a row have them
  node "$NEW/bin/npx-install.mjs" install --no-hosted --no-trial --max-people 0 --domain "$WAS" --relay-domain none --old-domain none --yes > /root/less2.txt 2>&1 && node /root/released/bin/npx-install.mjs install --yes > /root/old3.txt 2>&1
  is "back again, for the uninstall" "0 200" "$? $(get "https://$WAS/api/health")"
  ;;
save)
  stand_in
  h="$NEW/ee/ghosts-team/host/gvisor.sh"
  [ ! -f "$h" ] || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y bzip2 >/dev/null 2>&1; check "the sandbox is there before the install" sh "$h" install; }
  systemctl stop ghostfleet-team ghostfleet-relay
  (umask 077; tar -C / -czf /root/before-hosted.tgz etc/ghostfleet var/lib/ghostfleet etc/docker/daemon.json $(cd / && ls -d etc/systemd/system/ghostfleet* opt/ghostfleet/relay-*)); is "a copy to go back to" 0 "$?"
  systemctl start ghostfleet-relay ghostfleet-team
  ;;
last)
  lives Luz
  node "$NEW/bin/npx-install.mjs" uninstall --keep-data --yes > /root/keep.txt 2>&1; rc=$?
  is "all of it is taken away but the data" 0 "$rc"; quiet /root/keep.txt 8
  is "...with nobody's space, and the sandbox out of Docker's list" "0 0" "$(spaces) $(docker info --format '{{json .Runtimes}}' | grep -c ghostfleet-space)"
  # The settings and nothing else: the data in the copy is from before anybody came in, and would go over theirs.
  tar -C / -xzf /root/before-hosted.tgz etc/ghostfleet && systemctl daemon-reload
  stand_in_again
  sleep 11
  node /root/released/bin/npx-install.mjs install --yes > /root/old4.txt 2>&1; rc=$?
  is "the released package goes in" 0 "$rc"; [ "$rc" = 0 ] || quiet /root/old4.txt 20
  released
  sleep 11
  forward
  is "...in the sandbox again" 1 "$(docker info --format '{{json .Runtimes}}' | grep -c ghostfleet-space)"
  ;;
hung)
  # "Restart my space", by the phone of its person, of a sandbox that is really dead. The ten minutes of an install
  # stay, so what ends it sooner is the asking. First the other direction of that row: a rig's own times show in it.
  J=/etc/ghostfleet/provisioner.json D=/etc/systemd/system/ghostfleet-provisioner.service.d; cp -a "$J" /root/prov.was; mkdir "$D"
  printf '[Service]\nEnvironment=GHOSTFLEET_RIG=1\n' > "$D/rig.conf"
  node -e 'const fs = require("fs"), f = process.argv[1]; fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f)), quietSeconds: 60, askSeconds: 10 }))' "$J"
  systemctl daemon-reload; systemctl restart ghostfleet-provisioner; sleep 3
  is "a rig's times are seen where they are" "ended after 60 s without an answer, 10 s for each; THIS IS A TEST RIG 1" "$(patience)"
  rm -r "$D"; cp -a /root/prov.was "$J"; systemctl daemon-reload; systemctl restart ghostfleet-provisioner; sleep 3
  is "...and ten minutes again without them" "$TEN" "$(patience)"

  lives Luz
  me="{\"v\":1,\"claim\":\"$claim\""; told() { ask "$1" "$me${2:-}}" | sed -E 's/#[^"]*/#<a secret>/'; }
  # Asked of a dead one, Docker may say nothing for as long as it is dead.
  seen() { timeout 10 docker inspect -f "$1" "$c" 2>/dev/null; }
  well() { [ "$(seen '{{.State.Health.Status}}')" = healthy ]; }
  for _ in $(seq 90); do well && break; sleep 2; done; check "it is well" well
  began="$(seen '{{.State.StartedAt}}')"; gate="$(seen '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')"
  g="$(find /sys/fs/cgroup -type d -name "*$(seen '{{.Id}}')*" | head -1)"
  n=0; for p in $(cat "$g/cgroup.procs"); do kill -STOP "$p" && n=$((n + 1)); done; t0=$(date +%s)
  check "its sandbox is stopped, all $n programs of it" test "$n" -ge 1
  is "...and its gate says nothing" 000 "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://$gate:8790/api/health")"
  check "without a yes nothing is restarted" grep -q '"why":"confirm"' <<< "$(told restart)"
  s="$(told restart ',"confirm":true')"; check "its person asks for it: it is being restarted" grep -q '"restarting":true' <<< "$s"; echo "  | after $(( $(date +%s) - t0 )) s: $s"
  check "...and not a second time" grep -q '"why":"limited"' <<< "$(told restart ',"confirm":true')"
  again() { local at; at="$(seen '{{.State.StartedAt}}')"; [ -n "$at" ] && [ "$at" != "$began" ] && well; }
  # Until the space itself is well, and not until the phone stops saying "restarting": it cannot read "up" here. The
  # relay's name is made up, so no space of this rig gets onto it, and three minutes after a space runs again its
  # phone is told that this failed. A row that waited for that word blamed Docker for those three minutes.
  : > /root/says.txt; for _ in $(seq 100); do
    s="$(told state | grep -oE '"(state|restarting|stuck)":[^,}]*' | paste -sd' ')"
    [ "$s" = "$(tail -1 /root/says.txt | cut -d' ' -f3-)" ] || echo "$(( $(date +%s) - t0 )) s $s" >> /root/says.txt
    again && break; sleep 3
  done; t1=$(( $(date +%s) - t0 )); sed 's/^/  | /' /root/says.txt
  check "it was started again and is well, $t1 s after it died" again
  check "...before its phone would call that a failure, at 300 s" test "$t1" -lt 300
  is "until then the phone was told that it is being restarted, and nothing else" "1 of 1" "$(grep -c '"restarting":true' /root/says.txt) of $(wc -l < /root/says.txt)"
  echo "  | NOT SHOWN: that the phone reads it is up again; no space of this rig reaches the relay"
  is "their file is there" "of Luz" "$(file)"
  is "one line in the record says that they asked" 1 "$(grep -c '"space_restart"' /var/lib/ghostfleet/team/real/activity.jsonl)"
  # Written down while the machine stands, green or red: it is gone a minute later, and a red row without
  # them says that something took long and not what.
  tail -2 /var/lib/ghostfleet-end/log 2>/dev/null | sed 's/^/  | root: /'
  grep -vE '"verb":"(status|list)"' /var/lib/ghostfleet-prov/audit.jsonl | tail -8 | cut -c1-400 | sed 's/^/  | provisioner: /'
  journalctl -u docker -u ghostfleet-team --since "@$t0" --no-pager -o short-iso | grep -v 'broken pipe' | tail -20 | cut -c1-260 | sed 's/^/  | log: /'
  leave "$claim" > /dev/null; for _ in $(seq 20); do [ "$(spaces)" = 0 ] && break; sleep 2; done; is "they leave, and nothing is left" 0 "$(spaces)"
  ;;
own)
  E=/etc/ghostfleet/relay.env
  cp -a "$(readlink -f /opt/ghostfleet/current)" /root/released; readlink /opt/ghostfleet/current > /root/was.txt
  sed -i "s#^GFR_URL=.*#GFR_URL=https://$RELAY/relay#" "$E"; systemctl restart ghostfleet-relay; sleep 1
  first="$(node -p 'JSON.parse(require("fs").readFileSync("/root/machine.json")).machine')"
  admin() { runuser -u ghostfleet-relay -- node /opt/ghostfleet/current/ee/relay/admin.mjs --data /var/lib/ghostfleet/relay "$@" 2>&1; }
  admin remove "$first" >/dev/null
  code="$(admin invite --label laptop --url "https://$RELAY/relay" | grep -oE '[A-Za-z0-9_-]{60,}' | head -1)"
  id="$(node "$RIG/machine.mjs" "$OLD" join "https://$RELAY/relay" "$code")"
  is "the relay goes by its own name, set by hand, and the computer joined there" "$id 1" "$(node "$RIG/machine.mjs" "$OLD" auth "https://$RELAY/relay") $(machines | tr ',' '\n' | grep -c laptop)"
  setsid nohup node "$RIG/machine.mjs" "$OLD" hold "https://$RELAY/relay" > /root/link.txt 2>&1 < /dev/null & link=$!
  up() { for _ in $(seq "$1"); do [ "$(tail -1 /root/link.txt | cut -d' ' -f2)" = up ] && return 0; sleep 1; done; return 1; }
  check "...and holds its link" up 10
  # The copy of the deploy steps, as it is made on such a machine.
  bash "$0" save "$OLD" "$NEW" || FAILS=$((FAILS + 1))
  check "a relay started again: the link is back" up 70
  cat /etc/ghostfleet/space-resolv.conf >/dev/null 2>&1 || echo 'nameserver 1.1.1.1' > /etc/ghostfleet/space-resolv.conf

  was="$(snap)"; a=(--domain "$APP" --https private --cert /root/ca/all.pem --key /root/ca/all.key)
  for more in "" "--old-domain none" "--old-domain $WAS"; do
    # shellcheck disable=SC2086
    node "$NEW/bin/npx-install.mjs" install "${a[@]}" $more --yes > /root/no.txt 2>&1; rc=$?
    check "without the relay's name it stops and says which one is there (${more:-no word on it})" sh -c "[ $rc != 0 ] && grep -q 'set by hand' /root/no.txt && grep -q -- '--relay-domain $RELAY ' /root/no.txt"
  done
  grep -A3 'set by hand' /root/no.txt | sed 's/^/  | /'
  is "...and nothing was changed" "" "$(diff <(grep -v '^/var/lib/' <<< "$was") <(snap | grep -v '^/var/lib/'))"
  is "...the relay's address neither" "GFR_URL=https://$RELAY/relay" "$(grep '^GFR_URL' "$E")"

  key="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).machines[process.argv[2]].pub' "$DB" "$id")"; : > /root/link.txt
  node "$NEW/bin/npx-install.mjs" install "${want[@]}" --old-domain none --yes > /root/new.txt 2>&1; rc=$?
  is "with it, this package installs over it" 0 "$rc"; [ "$rc" = 0 ] || quiet /root/new.txt 30
  gave_way /root/new.txt
  is "the relay goes by the name it had, and by no other" "GFR_URL=https://$RELAY/relay" "$(grep -E '^GFR_(URL|OLD)' "$E" | xargs)"
  is "the computer is in the list with the key it had" "$key" "$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).machines[process.argv[2]].pub' "$DB" "$id")"
  check "its link came up again by itself" up 70
  sed 's/^/  | /' /root/link.txt
  check "...after it had gone down" grep -qE 'down|connecting' /root/link.txt
  check "...in the same program, which nobody touched" kill -0 "$link"
  node "$NEW/bin/npx-install.mjs" install > /root/again.txt 2>&1
  check "again, with no flags: nothing to change" grep -q 'Nothing to change' /root/again.txt

  # Joining with no invite: closed by an install, and an upgrade leaves it as the admin had it.
  st() { node "$RIG/stranger.mjs" "$NEW" "https://$RELAY/relay" "/root/$1.pem"; }
  self() { node -p 'Object.values(JSON.parse(require("fs").readFileSync(process.argv[1])).machines).filter((m) => m.self).length' "$DB"; }
  is "after the install nobody joins without an invite" "refused: no_room" "$(st a)"
  check "...and the relay says so" sh -c "node /opt/ghostfleet/current/ee/relay/admin.mjs --data /var/lib/ghostfleet/relay signup | grep -q 'by themselves: no'"
  is "...and the computer that was invited is none of those" 0 "$(self)"
  admin signup open | sed 's/^/  | /'; sleep 2
  A="$(st a)"; check "opened, a stranger is let in, from outside through Caddy" grep -qE '^[A-Za-z0-9_-]{22}$' <<< "$A"
  : > /root/link.txt; cp -a "$NEW" /root/next; sed -i -E 's/"version": "([^"]+)"/"version": "\1-next"/' /root/next/package.json
  node /root/next/bin/npx-install.mjs install --yes > /root/next.txt 2>&1; rc=$?
  is "the next release goes over it" 0 "$rc"; [ "$rc" = 0 ] || quiet /root/next.txt 20
  is "...and is the one that runs" "1 /opt/ghostfleet/current/ee/relay/server.mjs" "$(readlink /opt/ghostfleet/current | grep -c next) $(relay_runs)"
  check "...with the invited computer back on its link" up 70
  is "...the stranger's place is still its own" "$A" "$(node "$RIG/stranger.mjs" "$NEW" "https://$RELAY/relay" /root/a.pem auth "$A")"
  check "...and it is still open" grep -qE '^[A-Za-z0-9_-]{22}$' <<< "$(st b)"
  is "two joined by themselves" 2 "$(self)"
  admin list | sed 's/^/  | /'
  admin signup close >/dev/null; sleep 2; is "closed again: no third" "refused: no_room" "$(st c)"
  sleep 11
  node "$NEW/bin/npx-install.mjs" install --yes > /root/prev.txt 2>&1; is "this package again" 0 "$?"
  is "...and it is still closed" "refused: no_room 2" "$(st c) $(self)"
  # The way back's own step, before an older relay is there: it knows nothing of this, and would take the two for
  # invited ones. Closed first: one that has a phone and lost its place asks for it again by itself.
  admin signup close >/dev/null; admin signup clear --all | sed 's/^/  | /'; sleep 2
  is "taken off the list for the way back, and the invited computer is not" "0 $key" "$(self) $(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).machines[process.argv[2]].pub' "$DB" "$id")"
  : > /root/link.txt

  # The way back. The released package knows no name but the pages', and writes that one: the two files of
  # the copy put the relay's own back.
  sleep 11
  node "$NEW/bin/npx-install.mjs" install --no-hosted --no-trial --max-people 0 --domain "$WAS" --relay-domain none --old-domain none --yes > /root/less.txt 2>&1; is "this package takes the new settings back" 0 "$?"
  stand_in_again
  node /root/released/bin/npx-install.mjs install --yes > /root/old2.txt 2>&1
  is "the released package goes back in" "0 $(cat /root/was.txt)" "$? $(readlink /opt/ghostfleet/current)"
  still_in
  is "...and the relay by the pages' name, where this computer never joined" "GFR_URL=https://$WAS/relay" "$(grep '^GFR_URL' "$E")"
  sleep 11
  tar -C / -xzf /root/before-hosted.tgz etc/ghostfleet/relay.env etc/ghostfleet/Caddyfile && systemctl restart ghostfleet-relay ghostfleet-caddy; sleep 2; : > /root/link.txt
  is "two files of the copy: the relay's own name again, and the pages at theirs" "GFR_URL=https://$RELAY/relay 404 200" "$(grep '^GFR_URL' "$E") $(get "https://$RELAY/") $(get "https://$WAS/api/health")"
  check "the computer signs in, and joined nowhere anew" node "$RIG/machine.mjs" "$OLD" auth "https://$RELAY/relay"
  still_in
  for _ in $(seq 75); do grep -q ' up' /root/link.txt && break; sleep 1; done
  check "...and its own link came up by itself" grep -q ' up' /root/link.txt; sed 's/^/  | /' /root/link.txt
  older_never
  is "a relay from before: neither the stranger that had joined nor a new one gets in" "refused refused" "$(node "$RIG/stranger.mjs" "$NEW" "https://$RELAY/relay" /root/a.pem auth "$A" | cut -d: -f1) $(st d | cut -d: -f1)"
  kill "$link" 2>/dev/null
  ;;
down)
  node "$NEW/bin/npx-install.mjs" uninstall --yes > /root/un.txt 2>&1; rc=$?
  quiet /root/un.txt 12; is "uninstall" 0 "$rc"
  check "it says nothing is left" grep -q '^  nothing\.' /root/un.txt
  snap > /root/after.txt
  check "the machine is as it was" cmp -s /root/before.txt /root/after.txt; diff /root/before.txt /root/after.txt | head -20 | sed 's/^/    /'
  ;;
*) echo "hosted.sh: no phase $PHASE"; exit 2 ;;
esac
[ "$FAILS" = 0 ] || { echo "  $FAILS failed in $PHASE"; exit 1; }
