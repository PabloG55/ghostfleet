// ee/ghosts-team/provisioner/spec.mjs: what the provisioner asks the container runtime to do,
// as argv arrays and nothing else. Under the ghostfleet Team License (ee/LICENSE).
//
// EVERY FLAG OF A PERSON'S CONTAINER IS WRITTEN HERE, AND NONE COMES FROM A REQUEST. A request
// to the provisioner names one id; the id is checked against ID_RE before it reaches this file,
// the uid and the gate token come from the provisioner's own state, and the image and limits
// from its root-owned config. There is no field anywhere that could add a mount, a capability,
// a device or a different image, because the only inputs are those four values and the shapes
// are checked again here, so a caller that skipped the server's checks still cannot widen it.
//
// docs/ghosts-team.md "1. The provisioner" is the table of why each flag is there.
import { fileURLToPath } from 'node:url';

export const ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
// Pinned by content: `name@sha256:<digest>`, or the bare image id `sha256:<id>` that build.sh
// prints. The bare form is the one that works on every engine: Docker's classic image store
// (Ubuntu's docker.io) does not resolve `name@<image id>` for an image built locally, which
// has no registry digest, while the containerd store resolves both.
export const IMAGE_RE = /^(?:[a-z0-9][a-z0-9._/-]{0,127}@)?sha256:[a-f0-9]{64}$/;
export const TOKEN_RE = /^[a-f0-9]{64}$/;
// Each person has a uid of their own, handed out once from UID_MIN up and never reused. The
// space image has a passwd entry for each (space/Dockerfile), because its root cannot be
// written at run time and some tools ask who they are.
export const UID_MIN = 20001, UID_MAX = 21000;
export const LABEL = 'ghostfleet.team=1';
export const GATE_PORT = 8790;

// `shm` is /dev/shm, where a browser keeps the pictures its processes hand each other: with Docker's
// 64 MB a large page's process dies and the page reads as crashed. It counts against `memory`.
export const DEFAULT_LIMITS = Object.freeze({ pids: 512, memory: '2g', cpus: '1', tmp: '512m', shm: '256m' });

// THE SANDBOX EVERY SPACE RUNS IN IS gVISOR (docs/ghosts-team.md, "What holds a space"): the
// ghost's own code, and the browser's, meet a kernel of the container's own and not the machine's.
// There is one name and no other choice in the config. A host without it refuses to start a space
// (Docker: "unknown or invalid runtime name"), which is the point: falling back to the plain
// runtime would look like a space that works and be one with a wall missing. The name is our own,
// and host/gvisor.sh is what gives it to Docker, with the brake on a space's line beside it.
export const RUNTIME = 'ghostfleet-space';
// Docker's own seccomp profile plus the three calls of Chrome's sandbox (space/seccomp.json). Read
// by the docker command from the release, which root owns.
export const SECCOMP = fileURLToPath(new URL('../space/seccomp.json', import.meta.url));
// The name servers, in the one file of the host that a space is given, read-only and the same for
// everybody (net/firewall.sh writes it and says why).
export const RESOLV = '/etc/ghostfleet/space-resolv.conf';

const fail = (what) => { throw new Error(`spec: refusing ${what}`); };
export function checkId(id) { if (typeof id !== 'string' || !ID_RE.test(id)) fail('an id that is not an id'); return id; }
export function checkUid(uid) { if (!Number.isInteger(uid) || uid < UID_MIN || uid > UID_MAX) fail('a uid outside the range'); return uid; }
export function checkImage(image) { if (typeof image !== 'string' || !IMAGE_RE.test(image)) fail('an image not pinned by digest'); return image; }
export function checkToken(token) { if (typeof token !== 'string' || !TOKEN_RE.test(token)) fail('a malformed gate token'); return token; }

// Limits come from the config file, which root writes, and are still bounded: a typo of
// `memory: "200g"` or `pids: 0` (which Docker reads as "no limit") is refused at start, not
// discovered when a fork bomb meets no wall.
export function checkLimits(raw = {}) {
  const l = { ...DEFAULT_LIMITS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const out = {};
  const pids = Number(l.pids);
  if (!Number.isInteger(pids) || pids < 64 || pids > 4096) fail('a pids limit outside 64..4096 (0 or -1 would mean none)');
  out.pids = pids;
  const mem = /^(\d+)([mg])$/.exec(String(l.memory));
  if (!mem) fail('a memory limit that is not <n>m or <n>g');
  const mb = Number(mem[1]) * (mem[2] === 'g' ? 1024 : 1);
  if (mb < 256 || mb > 65536) fail('a memory limit outside 256m..64g');
  out.memory = `${mem[1]}${mem[2]}`;
  const cpus = Number(l.cpus);
  if (!Number.isFinite(cpus) || cpus < 0.25 || cpus > 32) fail('a cpu limit outside 0.25..32');
  out.cpus = String(cpus);
  const tmp = /^(\d+)m$/.exec(String(l.tmp));
  if (!tmp || Number(tmp[1]) < 16 || Number(tmp[1]) > 8192) fail('a /tmp size outside 16m..8192m');
  out.tmp = `${tmp[1]}m`;
  const shm = /^(\d+)m$/.exec(String(l.shm));
  if (!shm || Number(shm[1]) < 64 || Number(shm[1]) > 2048) fail('a /dev/shm size outside 64m..2048m');
  out.shm = `${shm[1]}m`;
  return out;
}

// The names of what one person's space is made of. The bridge's interface name is what the
// firewall matches (net/ghostfleet-team.nft, `gft*`), so it is derived from the uid, which is
// short and unique, rather than from the id, which could be 32 characters (Linux allows 15).
export const names = (id, uid) => ({
  container: `gfc-${checkId(id)}`,
  network: `gft-${id}`,
  bridge: `gft${checkUid(uid)}`,
  volume: `gfv-${id}`,
});

const labels = (id) => ['--label', LABEL, '--label', `ghostfleet.space=${id}`];

// ADDRESSES. Docker's own pools hold about thirty networks, and from then on every create on the
// machine fails: "all predefined address pools have been fully subnetted" (seen on a machine with 30).
// So each space's network is a /28 of one /16 of ours, picked by its uid, which is given out once and
// never again. `subnets` in the config moves the /16 for a machine whose own network is on it.
export const DEFAULT_SUBNETS = '10.213.0.0/16';
// Seconds: how long a gate gives no answer at all before its space is ended, and how long it has for each answer.
// Shorter ones end spaces that are only busy, with the work in them. Only a test may have them, and it says that it is one.
export const QUIET_S = 600, ASK_S = 60;
export function checkPatience({ quietSeconds: quiet = QUIET_S, askSeconds: ask = ASK_S } = {}, rig = false) {
  const ok = (v, least, most) => Number.isInteger(v) && v >= (rig ? 1 : least) && v <= most;
  if (!ok(quiet, 300, 3600)) throw new Error("refusing a config whose 'quietSeconds' is not 300 to 3600: a shorter one ends spaces that are only busy");
  if (!ok(ask, 30, 120)) throw new Error("refusing a config whose 'askSeconds' is not 30 to 120");
  return { quiet, ask };
}
export function checkSubnets(v = DEFAULT_SUBNETS) {
  const m = /^(\d{1,3})\.(\d{1,3})\.0\.0\/16$/.exec(String(v));
  const [a, b] = m ? [Number(m[1]), Number(m[2])] : [];
  // Private ranges only: the firewall closes those to every space, so a neighbour's stays closed
  // however this is set.
  if (!m || !((a === 10 && b <= 255) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)))
    throw new Error(`refusing a config whose 'subnets' is not a private /16, like ${DEFAULT_SUBNETS}`);
  return `${a}.${b}.0.0/16`;
}
export function subnetOf(uid, subnets = DEFAULT_SUBNETS) {
  const n = (uid - UID_MIN) * 16, [a, b] = checkSubnets(subnets).split('.');
  if (!Number.isInteger(n) || n < 0 || n > 65520) throw new Error(`no network for uid ${uid}`);
  return `${a}.${b}.${n >> 8}.${n & 255}/28`;
}
export function networkCreate(id, uid, subnets = DEFAULT_SUBNETS) {
  const n = names(id, uid);
  return ['network', 'create', '--driver', 'bridge', '--subnet', subnetOf(uid, subnets),
    '--opt', `com.docker.network.bridge.name=${n.bridge}`,
    ...labels(id), n.network];
}
// A person's share of the disk, kept by Docker itself on the disk host/disk.sh makes; anywhere else
// Docker refuses a volume with a size, so a space never starts with a limit that is only written down.
// null is no limit, which the provisioner says at every start.
export function checkDisk(v) {
  if (v === undefined || v === null) return null;
  const m = /^(\d+)([mg])$/.exec(String(v)), mb = m ? Number(m[1]) * (m[2] === 'g' ? 1024 : 1) : 0;
  if (mb < 1024 || mb > 1024 * 1024) throw new Error("refusing a config whose 'disk' is not a size from 1g to 1024g, like 4g");
  return `${mb}m`;
}

// HOW FAST A SPACE MAY USE THE DISK, as host/disk.sh `speed` wrote it down after it had tried it: the group
// all spaces share, which is held as a whole, and what each has within it. Docker keeps the second, on the node of
// the machine's disk that disk.sh makes. No such lines, or no such file, is no limit. Lines that say something else
// stop a space from being made: it would run beside the others with no limit, and nobody would know.
export const DISK_CONF = '/etc/ghostfleet/disk.conf';
export const DEVICE = '/dev/ghostfleet-disk';
export function readSpeed(text) {
  const line = (k) => new RegExp(`^${k}=(.*)$`, 'm').exec(text || '')?.[1], each = line('each'), group = line('group');
  if (each === undefined && group === undefined) return null;
  const m = /^(\d+)\/(\d+) (\d+)\/(\d+)$/.exec(each || '');
  if (!m || !['ghostfleetspaces.slice', '/ghostfleetspaces'].includes(group)) throw new Error(`refusing to make a space: ${DISK_CONF} has a speed that disk.sh did not write`);
  return { group, read: `${m[1]}000000`, readOps: m[2], write: `${m[3]}000000`, writeOps: m[4] };
}
const speedFlags = (s) => (s ? ['--cgroup-parent', s.group, '--device-read-bps', `${DEVICE}:${s.read}`, '--device-read-iops', `${DEVICE}:${s.readOps}`,
  '--device-write-bps', `${DEVICE}:${s.write}`, '--device-write-iops', `${DEVICE}:${s.writeOps}`] : []);

// THE IMAGE'S PROGRAMS, READ ONCE INTO THE MACHINE'S MEMORY, where all spaces find them. After a restart of the machine
// a first page has to read 600 MB, and at the speed a space is held to that was 45 s, with the browser given up on.
// This reads inside the limit on all spaces together, and in the order a person needs them: the gate, Claude, the browser.
//   On Docker's own runtime, as root of nothing: it is our image, and it runs `cat`. No limit on its memory: what it read
// is counted as its own, and a limit would throw it out again as it comes. No space and no service of ours is charged.
export const WARM = 'gfw-warm';
export const warm = (image, speed) => ['run', '--rm', '--name', WARM, '--network', 'none', '--user', '65534:65534', '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges:true', '--read-only', '--log-driver', 'none', '--cgroup-parent', speed.group, '--entrypoint', '/bin/sh', checkImage(image), '-c',
  'p() { readlink -f "$(command -v "$1")"; }; cat "$(p node)" /usr/lib/*-linux-gnu/*.so* "$(p claude)" $(find /opt/google/chrome -type f -readable ! -path "*/WidevineCdm/*") > /dev/null'];

export const volumeCreate = (id, uid, disk = null) => ['volume', 'create', ...labels(id), ...(disk ? ['--opt', `size=${disk}`] : []), names(id, uid).volume];

// The volume's root belongs to the person's uid and nobody else may open it. A one-shot
// container does it, as the container's root (an unprivileged host uid under userns-remap)
// with CHOWN alone, on no network: chmod first, while root still owns it, then chown.
export function volumeInit(id, uid, image) {
  const n = names(id, uid);
  return ['run', '--rm', '--network', 'none', '--user', '0:0', '--cap-drop', 'ALL', '--cap-add', 'CHOWN',
    '--security-opt', 'no-new-privileges:true', '--read-only', ...labels(id),
    '--mount', `type=volume,src=${n.volume},dst=/v,volume-nocopy`,
    '--entrypoint', '/bin/sh', checkImage(image), '-c', `chmod 0700 /v && chown ${uid}:${uid} /v`];
}

export function containerRun(id, uid, image, token, rawLimits, speed = null) {
  const n = names(id, uid);
  const l = checkLimits(rawLimits);
  return ['run', '--detach', '--name', n.container, '--hostname', 'ghost',
    '--runtime', RUNTIME,
    '--user', `${uid}:${uid}`,
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true',
    '--security-opt', `seccomp=${SECCOMP}`,
    '--read-only',
    '--tmpfs', `/tmp:rw,nosuid,nodev,size=${l.tmp}`,
    '--tmpfs', '/run:rw,nosuid,nodev,noexec,size=16m',
    // volume-nocopy: on a volume's first mount over a directory the image has, Docker copies
    // that directory in, and with it its owner and mode, onto the volume's root. Measured in
    // the rig: the image's /home/ghost (root, 0755) undid volumeInit's chown and 0700, and the
    // space could not write its own home and restarted forever.
    '--mount', `type=volume,src=${n.volume},dst=/home/ghost,volume-nocopy`,
    '--mount', `type=bind,src=${RESOLV},dst=/etc/resolv.conf,readonly`,
    '--shm-size', l.shm,
    // WHAT A SPACE PRINTS IS KEPT NOWHERE. Any program in it can write to the first one's output, and Docker would put that
    // on the machine's own disk as fast as it comes, in its own name: past the person's share, and past their speed.
    // The files under its home are the only thing a space can write that is not memory. `docker start -a` shows its words as it starts.
    '--log-driver', 'none',
    // TWO LIMITS ON PROCESSES. The first is the space's own kernel's, for processes and threads
    // together: past it a program is told no, and the space goes on. The second is the machine's, for
    // what gVisor needs to run them, about two for each process: past it gVisor itself ends, and the
    // person's ghosts with it. So it stands clear above what the first can cost.
    '--ulimit', `nproc=${l.pids}:${l.pids}`, '--pids-limit', String(l.pids * 2 + 256),
    '--memory', l.memory, '--memory-swap', l.memory,
    ...speedFlags(speed),
    '--cpus', l.cpus,
    '--network', n.network,
    '--ipc', 'private',
    '--init',
    '--restart', 'unless-stopped',
    // IS ANYBODY THERE. --restart is for a space that ends; one that hangs goes on running. Seen once, in
    // an emulated machine: gVisor and what it runs each waiting for the other, 68 of 1280 processes and
    // 278 MB of 2 GB in use, nothing in any log, and not even `docker exec` got an answer. So Docker asks
    // the gate from inside, once a minute (a refusal is an answer). What gave none three times the
    // provisioner asks itself, and starts it again after ten minutes with no answer at all (pulse()).
    '--health-cmd', `curl -s -m 10 -o /dev/null http://127.0.0.1:${GATE_PORT}/`,
    '--health-interval', '60s', '--health-timeout', '20s', '--health-retries', '3', '--health-start-period', '3m',
    ...labels(id),
    '--env', 'HOME=/home/ghost',
    '--env', `GHOST_GATE_TOKEN=${checkToken(token)}`,
    checkImage(image)];
}

export const containerStart = (id, uid) => ['start', names(id, uid).container];
export const containerStop = (id, uid) => ['stop', '--time', '10', names(id, uid).container];
export const containerKill = (id, uid) => ['kill', names(id, uid).container];
export const containerRunning = (id, uid) => ['inspect', '--format', '{{.State.Running}}', names(id, uid).container];
export const unhealthy = () => ['ps', '--filter', 'label=ghostfleet.team=1', '--filter', 'health=unhealthy', '--format', '{{.Names}} {{.State}}'];
// These two are answered of a dead space too, where `inspect` of its container hangs.
export const containerId = (id, uid) => ['ps', '--no-trunc', '--filter', `name=^/${names(id, uid).container}$`, '--format', '{{.ID}}'];
export const spaceAddress = (id, uid) => ['network', 'inspect', '--format', '{{range .Containers}}{{.IPv4Address}}{{end}}', names(id, uid).network];
export const running = () => ['ps', '--filter', 'label=ghostfleet.team=1', '--format', '{{.Names}}'];
export const containerRemove = (id, uid) => ['rm', '--force', names(id, uid).container];
export const networkRemove = (id, uid) => ['network', 'rm', names(id, uid).network];
export const volumeRemove = (id, uid) => ['volume', 'rm', '--force', names(id, uid).volume];
export function containerAddress(id, uid) {
  const n = names(id, uid);
  return ['inspect', '--format', `{{.State.Running}} {{with index .NetworkSettings.Networks "${n.network}"}}{{.IPAddress}}{{end}}`, n.container];
}

// What a `docker run` line must never carry, whatever else changes in this file: the suite
// reads containerRun's output against this list, so an edit that adds one goes red.
export const FORBIDDEN = [/^--privileged/, /^--cap-add/, /docker\.sock/, /^--device/, /^--pid$/, /^--net(work)?=host$/,
  /^-v$/, /^--volume/, /seccomp=unconfined/, /apparmor=unconfined/, /^--userns=host$/, /^--security-opt=?label=disable/,
  /^--sysctl/, /^--group-add/, /^--uts$/, /^--ipc=host$/, /^--runtime=/];
