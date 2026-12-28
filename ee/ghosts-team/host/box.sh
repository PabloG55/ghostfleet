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
#   check    is every space healthy, is every wall there, and is what stands beside untouched. Exit 0 or 1.
#            One line on stdout that can go to a phone as it is: how many spaces, since when, what to type,
#            and no name of a person. It stays the same for as long as the fault does, so whoever sends it
#            on sends it when it changes. What is behind it goes to stderr. It ends within two minutes
#            whatever Docker does, reads, and changes nothing but a 16 MB trial volume in the box's Docker
#
# WHY NOT --privileged. It hands the box's root the machine's own disk, its kernel modules and its
# reboot. What a box needs is less: SYS_ADMIN and MKNOD (the inner Docker mounts and makes device
# nodes, gVisor builds its sandbox, disk.sh mounts the people's disk), NET_ADMIN and NET_RAW (bridges,
# the firewall), SYS_PTRACE (without it no space starts), and the usual ones of a Docker container; and
# of devices, loop ones alone. The filters it runs without (seccomp, masked paths) are ones the inner
# Docker cannot live in.
#
# GHOSTFLEET_LEAVE_DISK_GB and GHOSTFLEET_LEAVE_MEM_MB (30 and 2048): what must stay free here.
# GHOSTFLEET_HEALED_A_DAY (3): a box that brings its spaces back by itself more often than this is not well.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
NOTE=${GHOSTFLEET_BOX_NOTE:-/var/lib/ghostfleet-box/beside}
CAPS="SYS_ADMIN NET_ADMIN NET_RAW NET_BIND_SERVICE CHOWN DAC_OVERRIDE FOWNER FSETID KILL MKNOD SETUID SETGID SETPCAP SETFCAP SYS_CHROOT SYS_PTRACE AUDIT_WRITE"
die() { echo "box.sh: $*" >&2; exit 2; }
# A limit in seconds on a command, where the machine has `timeout` (every Linux; not a Mac, where the rig runs).
T=$(command -v timeout || :)
lim() { l=$1; shift; if [ -n "$T" ]; then "$T" -k 2 "$l" "$@"; else "$@"; fi; }
armored() { docker info --format '{{json .SecurityOptions}}' 2>/dev/null | grep apparmor >/dev/null; }
# name, id, when it started, how often it restarted, and its own word on its health. `index`, because a
# container with no health check has no such field, and `.State.Health` then prints an empty line.
beside() { lim 20 docker ps -aq --no-trunc | xargs -n 1 -P 8 ${T:+"$T" 5} docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}} {{.RestartCount}} {{.State.Status}} {{with index .State "Health"}}{{.Status}}{{else}}-{{end}}' 2>/dev/null | sed 's#^/##' | awk -v b="$1" '$1 != b' | sort; }

# Run in the box, by its own node. Prints `say <sentence>` for the phone, `why <detail>`, and `spaces <what they are>`.
# Every question has a limit and they are all asked at once: of a dead space `docker inspect` never answers, and
# one after the other a few of those would keep this from ending.
inside() { cat <<'IN'
const cp = require('child_process'), fs = require('fs');
const [box, most] = process.argv.slice(2), R = process.env.GHOSTFLEET_BOX_ROOT || '', H = '/opt/ghostfleet/current/ee/ghosts-team';
const say = (t) => console.log(`say ${t}`), why = (t) => console.log(`why ${String(t).replace(/\s+/g, ' ').slice(0, 300)}`);
// Ended with everything it started: a docker that hangs under a script would otherwise stay for good.
const run = (s, cmd, ...a) => new Promise((done) => {
  let out = '', late = false, over = false;
  const c = cp.spawn(cmd, a, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const end = (ok) => { if (!over) { over = true; clearTimeout(t); done({ ok, late, out: out.trim() }); } };
  const t = setTimeout(() => { late = true; try { process.kill(-c.pid, 'SIGKILL'); } catch {} end(false); }, s * 1000);
  for (const o of [c.stdout, c.stderr]) o.on('data', (d) => { out += d; });
  c.on('error', () => end(false)); c.on('close', (code) => end(code === 0));
});
const wait = (s) => new Promise((r) => setTimeout(r, s * 1000)), read = (f) => fs.readFileSync(R + f, 'utf8');
const at = (ms) => `${new Date(ms).toISOString().slice(5, 16).replace(/(\d\d)-(\d\d)T/, (_, m, d) => `${Number(d)} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[m - 1]} `)} UTC`;
const n = (list, one) => `${list.length} ${one}${list.length === 1 ? ' is' : 's are'}`;
setTimeout(() => { say('The box did not finish its check in a minute.'); process.exit(); }, 60000).unref();

(async () => {
  if (!fs.existsSync(`${R}${H}/host`)) return say('The box has no release with these scripts.');
  if (!(await run(15, 'docker', 'info')).ok) return say(`The Docker in the box does not answer. Type: docker exec ${box} journalctl -u docker -n 30`);
  const walls = [['the sandbox', 'host/gvisor.sh'], ['the disk of the people', 'host/disk.sh'], ['the firewall', 'net/firewall.sh']]
    .map(async ([name, f]) => { const r = await run(25, 'sh', `${R}${H}/${f}`, 'status'); if (!r.ok) why(`${f} status: ${r.late ? 'no answer' : r.out || 'failed'}`); return r.ok ? null : name; });
  let list = {};
  try { list = JSON.parse(read('/var/lib/ghostfleet-prov/spaces.json')).spaces || {}; } catch (e) { say('The list of the spaces cannot be read.'); why(e.message); }
  const names = await run(15, 'docker', 'ps', '-a', '--filter', 'label=ghostfleet.team=1', '--format', '{{.Names}}');
  const meant = Object.keys(list).filter((id) => list[id].state === 'running').map((id) => `gfc-${id}`);
  // Busy is not down: where a ghost's programs want all of a space's core its gate waits its turn among them. The
  // provisioner asks it for ten minutes before it ends it, and writes down since when it is silent. Longer than that,
  // or with nobody watching, a silent one is down.
  let watch = {}; try { watch = JSON.parse(read('/var/lib/ghostfleet-prov/watch')); } catch {}
  const since = (c) => watch.quiet?.[c.slice(4)], busy = (c) => Date.now() - watch.at < 300e3 && !(Date.now() - since(c) > 900e3);
  // → { c, is: up | busy | off | starting | dead | stopped | gone | paused | silent, since }
  const look = async (c) => {
    const rec = list[c.slice(4)];
    if (rec?.stuck) return { c, is: 'dead', since: rec.stuck };
    const i = await run(5, 'docker', 'inspect', c, '--format', '{{.State.Status}} {{.HostConfig.Runtime}} {{.State.StartedAt}} {{.State.FinishedAt}} {{.RestartCount}} {{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}');
    if (i.late) return { c, is: 'dead' };
    if (!i.ok) return { c, is: rec?.state === 'running' ? 'gone' : 'off' };
    const [state, runtime, up, down, again, ip] = i.out.split(' ');
    if (state === 'exited' || state === 'created') return { c, is: rec?.state === 'running' ? 'stopped' : 'off', since: Date.parse(down) > 0 ? Date.parse(down) : undefined };
    if (state === 'paused') return { c, is: 'paused' };
    // The gate refuses who has no token: 401 is a gate that is alive.
    const a = state === 'running' ? await run(8, 'curl', '-s', '-m', '5', '-o', '/dev/null', '-w', '%{http_code}', `http://${ip}:8790/api/ghosts`) : null;
    // One that falls over at every start was always started a moment ago.
    if (a?.out === '401') return { c, runtime, is: 'up' };
    if (Date.now() - Date.parse(up) < 180e3 && Number(again) < 3) return { c, runtime, is: 'starting' };
    return { c, runtime, is: state === 'running' && busy(c) ? 'busy' : 'silent', since: since(c) };
  };
  // The provisioner's own helpers carry the label too, run for a second outside the sandbox, and are no space.
  let all = await Promise.all([...new Set([...names.out.split('\n').filter((c) => c.startsWith('gfc-')), ...meant])].map(look));
  // One that is being put away, made or started looks the same as one that is down. So once more.
  const odd = (x) => ['stopped', 'gone', 'paused', 'silent'].includes(x.is);
  // And one that Docker alone was silent about, once: on a machine that is only busy that is not a dead one.
  const twice = (x) => odd(x) || x.is === 'busy' || (x.is === 'dead' && !x.since);
  if (all.some(twice)) { await wait(Number(process.env.GHOSTFLEET_BOX_AGAIN || 8)); all = await Promise.all(all.map((x) => (twice(x) ? look(x.c) : x))); }

  const HEAL = '/var/lib/ghostfleet-end/log', day = Date.now() - 86400e3;
  let log = []; try { log = read(HEAL).split('\n').map((l) => l.split(' ')).filter((l) => l.length === 3); } catch {}
  let healed = log.filter(([t, , w]) => w === 'ended' && t * 1000 > day).length;
  try { healed += read('/var/lib/ghostfleet-prov/audit.jsonl').split('\n').filter((l) => l.includes('"revive"')).map((l) => { try { return JSON.parse(l); } catch { return {}; } })
    .filter((r) => r.verb === 'revive' && r.status === 200 && r.how === 'watcher' && Date.parse(r.ts) > day).length; } catch {}

  const kind = (k) => all.filter((x) => x.is === k), dead = kind('dead'), off = kind('off').length;
  const down = [...dead, ...all.filter(odd)];
  for (const x of down) why(`${x.c} is ${x.is}${x.since ? ` since ${at(x.since)}` : ''}`);
  for (const x of kind('busy')) why(`${x.c} is busy: its gate gives no answer${x.since ? ` since ${at(x.since)}` : ''}, and after ten minutes of that it is ended and started again`);
  if (down.length) {
    const since = Math.min(...down.map((x) => x.since || Infinity)), first = down[0].is, those = kind(first).map((x) => x.c).join(' ');
    // The provisioner's word for one that hung a fourth time in an hour, or root's for one it ended three times.
    const over = dead.some((x) => list[x.c.slice(4)]?.gaveUp || log.filter(([, c, w]) => c === x.c && w !== 'refused').at(-1)?.[2] === 'gave-up');
    // Silent is what a dead one is for its first minutes, and the same command ends both.
    const root = `sh ${H}/host/gvisor.sh end ${those}`;
    const type = { dead: root, silent: root, stopped: `docker start ${those}`, paused: `docker unpause ${those}` }[first] || 'journalctl -u ghostfleet-provisioner -n 30';
    const how = first === 'stopped' || first === 'paused' ? 'Type' : over ? 'The box gave up on it. Type' : 'The box tries by itself. If this stays for 15 minutes, type';
    say(`${n(down, 'space')} down${since < Infinity ? ` since ${at(since)}` : ''}. ${how}: docker exec ${box} ${type}`);
  }
  const bad = (await Promise.all(walls)).filter(Boolean);
  if (bad.length) say(`Not in order: ${bad.join(', ')}.`);
  const out = all.filter((x) => x.runtime && x.runtime !== 'ghostfleet-space');
  if (out.length) { say(`${n(out, 'space')} running outside the sandbox.`); for (const x of out) why(`${x.c} runs under ${x.runtime}`); }
  if (healed > most) { say(`The box had to bring spaces back more than ${most} times in 24 hours. Look: docker exec ${box} tail ${HEAL}`); why(`${healed} times: ${HEAL}, and "revive" in the audit of the provisioner`); }
  if (log.some(([t, , w]) => w === 'refused' && t * 1000 > Date.now() - 7200e3)) { say('The list of dead spaces held something that is no space of ours.'); why(`refused: ${HEAL}`); }
  const b = kind('busy').length;
  console.log(`spaces ${kind('up').length + kind('starting').length + b} up, ${b ? `${b} of them busy, ` : ''}${off} stopped${healed ? `, ${healed} ended and started again in 24 hours` : ''}`);
})().catch((e) => { say('The check in the box failed.'); why(e.message); }).finally(() => process.exit());
IN
}

case "${1:-}" in
  args)
    printf -- '--cap-drop ALL'; for c in $CAPS; do printf -- ' --cap-add %s' "$c"; done
    # Should the box ever be full, the kernel ends the program with the highest score, and a space under gVisor looks as
    # small as the relay (docs/ghosts-team.md, "Room"). A box may not lower a score itself. Made with this,
    # everything in it starts lowered, and Docker gives each space 0 again.
    printf -- ' --oom-score-adj -500'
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
    bad=""; no() { bad="$bad${bad:+ }$1"; [ -z "${2:-}" ] || echo "box.sh: $2" >&2; }
    spaces="not counted"
    if [ "$(lim 10 docker inspect "$box" --format '{{.State.Running}}' 2>/dev/null)" != true ]; then no "The box is not running. Type: docker start $box"
    else
      out=$(inside | lim 75 docker exec -i "$box" node - "$box" "${GHOSTFLEET_HEALED_A_DAY:-3}" 2>/dev/null) || :
      n=$(echo "$out" | sed -n 's/^spaces \([0-9]* up, .*\)$/\1/p'); [ -z "$n" ] || spaces=$n
      while read -r w l; do case "$w" in say) no "$l" ;; why) echo "box.sh: $l" >&2 ;; esac; done <<L
$out
L
      [ -n "$n$bad" ] || no "The box gives no answer. Type: docker exec $box uptime"
    fi
    if [ -r "$NOTE" ]; then
      now=$(mktemp); trap 'rm -f "$now"' EXIT; beside "$box" > "$now"; other=0
      # Changed, gone, or sick. A container that is new is somebody else's business.
      while read -r n id at re st he; do
        l=$(awk -v n="$n" '$1 == n' "$now")
        if [ -z "$l" ]; then other=$((other + 1)); echo "box.sh: $n is gone" >&2
        elif [ "$l" != "$n $id $at $re $st $he" ]; then other=$((other + 1)); echo "box.sh: $n was: $st $he, started $at; is: $(echo "$l" | awk '{print $5, $6 ", started " $3}')" >&2; fi
      done < "$NOTE"
      [ "$other" = 0 ] || no "$other of what stands beside the box changed. If you did that: sh box.sh note $box"
      same="$(wc -l < "$NOTE" | tr -d ' ') beside as noted"
    else no "Nothing is noted to compare with. Type: sh box.sh note $box"; same="not compared"; fi
    root=$(lim 10 docker info --format '{{.DockerRootDir}}' 2>/dev/null) || :; [ -d "$root" ] || root=/
    disk=$(df -Pk "$root" | awk 'NR == 2 {print int($4 / 1048576)}'); mem=$(awk '/^MemAvailable/ {print int($2 / 1024)}' /proc/meminfo 2>/dev/null || :); mem=${mem:-0}
    d=${GHOSTFLEET_LEAVE_DISK_GB:-30}; m=${GHOSTFLEET_LEAVE_MEM_MB:-2048}
    [ "$disk" -ge "$d" ] || no "Less than $d GB of disk is free." "$disk GB of disk free"
    [ "$mem" -ge "$m" ] || no "Less than $m MB of memory is free." "$mem MB of memory free"
    if [ -z "$bad" ]; then echo "OK: spaces $spaces; $same; $disk GB of disk and $mem MB of memory free"; else echo "NOT OK: $bad"; echo "box.sh: spaces $spaces" >&2; exit 1; fi ;;
  *) echo "usage: box.sh args | profile | note <box> | check <box>" >&2; exit 2 ;;
esac
