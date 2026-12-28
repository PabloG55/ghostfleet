// lib/layout.mjs: everything the company install writes, as data and text. This is the
// contract the other pieces read (docs/ghosts-team.md, "The pieces"), so every path, mode,
// owner and unit line lives here once, and the plan, the uninstall and the tests all take
// them from here rather than spelling them again.

import { checkSubnets } from '../../ghosts-team/provisioner/spec.mjs';

export const LABEL = 'ghostfleet.team=1';

// Pinned by digest, never by tag: a tag is a name somebody else can move. Both are the
// multi-arch index digest, so the same line works on x86_64 and arm64. To move one, look up
// the new index digest (`docker buildx imagetools inspect caddy:2`) and change it here.
export const CADDY_IMAGE = 'caddy:2@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b';
export const NODE_IMAGE = 'node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb';
// The pnpm that wrote ee/team/pnpm-lock.yaml (lockfile 9.0, and `allowBuilds` in its
// workspace file, which older pnpm ignores in silence).
export const PNPM = 'pnpm@11.20.0';

export const USERS = {
  team: 'ghostfleet',
  prov: 'ghostfleet-prov',
  // The relay's user has a group of its own and is in no other: `ghostfleet` can read the
  // provisioner token and the Team key, and nothing the relay does needs either (relay.md §4).
  relay: 'ghostfleet-relay',
};
export const GROUP = 'ghostfleet';

export const P = {
  opt: '/opt/ghostfleet',
  releases: '/opt/ghostfleet/releases',
  lib: '/usr/local/lib/ghostfleet',             // the sandbox's programs (host/gvisor.sh), and root's copies of two scripts
  gvisorKept: '/usr/local/lib/ghostfleet/gvisor.sh',
  endTimer: '/etc/systemd/system/ghostfleet-end.timer',   // written by host/gvisor.sh: ends a dead space
  endLog: '/var/lib/ghostfleet-end',                      // and what it ended, for 30 days
  daemonJson: '/etc/docker/daemon.json',
  current: '/opt/ghostfleet/current',
  etc: '/etc/ghostfleet',
  provJson: '/etc/ghostfleet/provisioner.json',
  provToken: '/etc/ghostfleet/provisioner.token',
  teamKey: '/etc/ghostfleet/team.key',
  teamEnv: '/etc/ghostfleet/team.env',
  caddyfile: '/etc/ghostfleet/Caddyfile',
  tls: '/etc/ghostfleet/tls',
  cert: '/etc/ghostfleet/tls/cert.pem',
  key: '/etc/ghostfleet/tls/key.pem',
  // The installer's own record of the answers, so a bare re-run is the same install.
  state: '/etc/ghostfleet/install.json',
  varLib: '/var/lib/ghostfleet',
  teamData: '/var/lib/ghostfleet/team',
  relayData: '/var/lib/ghostfleet/relay',
  relayEnv: '/etc/ghostfleet/relay.env',
  doorToken: '/etc/ghostfleet/relay-door.token',
  doorRun: '/run/ghostfleet-relay-door',
  doorTeam: '/run/ghostfleet-relay-door/team',
  doorSocket: '/run/ghostfleet-relay-door/team/door.sock',
  caddyData: '/var/lib/ghostfleet/caddy',
  diskConf: '/etc/ghostfleet/disk.conf',   // written by ee/ghosts-team/host/disk.sh
  spaceResolv: '/etc/ghostfleet/space-resolv.conf',   // written by ee/ghosts-team/net/firewall.sh, or by you
  journalConf: '/etc/systemd/journald.conf.d/ghostfleet.conf',
  dockerWalls: '/etc/systemd/system/docker.service.d/ghostfleet-walls.conf',
  relayFix: '/etc/systemd/system/ghostfleet-relay.service.d/50-relay-fix.conf',   // starts a relay put in by hand between two releases
  provState: '/var/lib/ghostfleet-prov',
  provList: '/var/lib/ghostfleet-prov/spaces.json',   // written by the provisioner: who has a space, and how it stands
  provRun: '/run/ghostfleet-prov',
  socket: '/run/ghostfleet-prov/provisioner.sock',
  units: '/etc/systemd/system',
};

export const ROOT = P.current;          // what the units run from
export const TEAM_PORT = 8790;
export const RELAY_PORT = 8791;
export const CADDY_VOLUME = 'ghostfleet-caddy-data';
export const CADDY_CONTAINER = 'ghostfleet-caddy';
export const WEB_BUILD_CONTAINER = 'ghostfleet-web-build';
export const SPACE_REPO = 'ghostfleet-space';

// The relay (install --relay) starts before Caddy, which routes to it. The uninstall and the
// probe look for it whatever the answers say, so one installed by an earlier run is found.
export const RELAY_SERVICE = 'ghostfleet-relay';
// The relay's second door (ee/relay/door.mjs), by which the Team server puts a new person's space on
// the relay. Only a server for people has one: in a company nobody signs up from the app.
export const DOOR_SERVICE = 'ghostfleet-relay-door';
// Start order. Uninstall stops them in the reverse.
export const ALL_SERVICES = ['ghostfleet-firewall', 'ghostfleet-provisioner', 'ghostfleet-team', RELAY_SERVICE, DOOR_SERVICE, 'ghostfleet-caddy'];
export const hasDoor = ({ relay = false, hosted = false } = {}) => relay && hosted;
export const servicesFor = (a = {}) => ALL_SERVICES.filter((s) => (s === RELAY_SERVICE ? a.relay : s === DOOR_SERVICE ? hasDoor(a) : true));
// The name the relay is reached by, and the ones it had: what a machine signs at sign-in is this
// address, so an old one has to go on being the relay's for the machines that joined at it.
export const relayHost = (a) => a.relayDomain || a.domain;
export const relayUrl = (a) => `https://${relayHost(a)}/relay`;
export const unitPath = (svc) => `${P.units}/${svc}.service`;

// The PATH systemd gives a service. `/usr/bin/env node` in a unit finds node on THIS, not on
// the admin's shell PATH, so a node from nvm under /home is invisible to the services even
// though `npx` ran fine (and ProtectHome= would hide it anyway).
export const SYSTEMD_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

export const RELEASE_SCRIPTS = {
  firewall: 'ee/ghosts-team/net/firewall.sh',
  spaceBuild: 'ee/ghosts-team/space/build.sh',
  provisioner: 'ee/ghosts-team/provisioner/provisioner.mjs',
  team: 'ee/team/server/index.mjs',
  adminCli: 'ee/team/server/admin-cli.mjs',
  relay: 'ee/relay/server.mjs',
  relayAdmin: 'ee/relay/admin.mjs',
  relayDoor: 'ee/relay/door.mjs',
  // The sandbox a space runs in, and the disk that gives each person a share: scripts of their own,
  // each with `status` (0, or 3 and why).
  gvisor: 'ee/ghosts-team/host/gvisor.sh',
  disk: 'ee/ghosts-team/host/disk.sh',
};

// ── the files ─────────────────────────────────────────────────────────────────────────────
// Owners and modes from the brief's layout table. team.key and the provisioner token are
// group-readable by `ghostfleet`, which ghostfleet-prov has as its primary group too; the
// Team server and the provisioner both read the token, and only the Team server needs the key.
export const MODES = {
  etc:       { owner: 'root', group: 'root', mode: 0o755 },
  provJson:  { owner: 'root', group: GROUP, mode: 0o640 },
  provToken: { owner: 'root', group: GROUP, mode: 0o440 },
  teamKey:   { owner: 'root', group: GROUP, mode: 0o440 },
  teamEnv:   { owner: 'root', group: GROUP, mode: 0o640 },
  caddyfile: { owner: 'root', group: 'root', mode: 0o644 },
  tls:       { owner: 'root', group: 'root', mode: 0o755 },
  cert:      { owner: 'root', group: 'root', mode: 0o644 },
  key:       { owner: 'root', group: 'root', mode: 0o640 },
  state:     { owner: 'root', group: 'root', mode: 0o600 },
  opt:       { owner: 'root', group: 'root', mode: 0o755 },
  varLib:    { owner: 'root', group: 'root', mode: 0o755 },
  teamData:  { owner: USERS.team, group: GROUP, mode: 0o700 },
  relayData: { owner: USERS.relay, group: USERS.relay, mode: 0o700 },
  // Nothing in it is secret: the relay's URL, its port, and the proxies it may believe.
  relayEnv:  { owner: 'root', group: 'root', mode: 0o644 },
  dropIn:    { owner: 'root', group: 'root', mode: 0o644 },
  // The door reads it as the relay's user, the Team server through its group.
  doorToken: { owner: USERS.relay, group: GROUP, mode: 0o440 },
  // Caddy is uid 0 on the host with every capability but NET_BIND_SERVICE dropped, so it can
  // write only what root owns: it has no DAC_OVERRIDE. See caddyVolumeArgs.
  caddyData: { owner: 'root', group: 'root', mode: 0o700 },
  unit:      { owner: 'root', group: 'root', mode: 0o644 },
};

// `subnets` is nobody's answer: whoever moved the spaces' addresses wrote it here by hand, and it is kept.
export function provisionerJson({ image, docker, spaceDisk = '', subnets = '' }) {
  return JSON.stringify({
    socket: P.socket,
    tokenFile: P.provToken,
    stateDir: P.provState,
    image,
    docker,
    ...(spaceDisk ? { disk: spaceDisk } : {}),
    ...(subnets ? { subnets } : {}),
  }, null, 2) + '\n';
}

// One KEY=value per line and nothing else: systemd's EnvironmentFile= and a shell's `.` read
// it the same way, which is what lets the admin's re-invite line (printed at the end) source
// it. Every value is a fixed path, or an answer lib/answers.mjs held to a shape with nothing in it a
// shell would act on, so none needs quoting.
//   ON A SERVER FOR PEOPLE there is no company key that pays for everybody, so its file is not named.
export function teamEnv(a) {
  const { domain, trustedProxies = '', hosted = false } = a;
  return [
    'GFW_SPACES=1',
    `GFW_DATA=${P.teamData}`,
    `GFW_PORT=${TEAM_PORT}`,
    'GFW_BIND=127.0.0.1',
    `GFW_HOSTS=${domain}`,
    `GFW_PUBLIC_ORIGIN=https://${domain}`,
    'GFW_TRUST_PROXY=1',
    ...(trustedProxies ? [`GFW_TRUSTED_PROXIES=${trustedProxies}`] : []),
    `GFW_PROVISIONER_SOCKET=${P.socket}`,
    `GFW_PROVISIONER_TOKEN_FILE=${P.provToken}`,
    ...(hosted ? ['GFW_HOSTED=1'] : [`GFW_SECRET_KEY_FILE=${P.teamKey}`]),
    'GFW_RETENTION_DAYS=30',
    ...(a.trial ? ['GFW_TRIAL=1'] : []),
    ...(a.contact ? [`GFW_CONTACT=${a.contact}`] : []),
    ...(a.privacyUrl ? [`GFW_PRIVACY_URL=${a.privacyUrl}`] : []),
    ...(a.maxPeople ? [`GFW_MAX_PEOPLE=${a.maxPeople}`] : []),
    ...(hasDoor(a) ? [`GFW_RELAY_SOCKET=${P.doorSocket}`, `GFW_RELAY_TOKEN_FILE=${P.doorToken}`] : []),
    `GHOSTFLEET_HOME=${ROOT}`,
  ].join('\n') + '\n';
}

// The relay's settings (ee/relay/server.mjs reads GFR_*). GFR_URL is what a machine signs at
// sign-in, so it is the name people use, exactly as `fleet-serve relay join` is given it.
//   No GFR_LIMITS, also on a server for people, where every space is a machine from this one address: the
// relay counts per address only what has shown nothing yet, and a larger number would be a stranger's too.
export function relayEnv(a) {
  const { trustedProxies = '' } = a;
  const old = (a.oldDomains || []).filter((d) => d !== relayHost(a)).map((d) => `https://${d}/relay`);
  return [
    `GFR_URL=${relayUrl(a)}`,
    ...(old.length ? [`GFR_OLD_URLS=${old.join(',')}`] : []),
    `GFR_DATA=${P.relayData}`,
    `GFR_PORT=${RELAY_PORT}`,
    'GFR_BIND=127.0.0.1',
    'GFR_TRUST_PROXY=1',
    ...(trustedProxies ? [`GFR_TRUSTED_PROXIES=${trustedProxies}`] : []),
  ].join('\n') + '\n';
}

// ON A SERVER FOR PEOPLE the system's own log ends after 30 days, as the other records of a person do:
// Docker's lines and ours name a space by its number. Without an age it is cut by size alone, and holds
// a space that was deleted for as long as there is room. journald throws away whole files, and only ones
// it has closed, so a file is closed every day: with its own month for one, a line stayed up to two.
// Whichever of age and size comes first: one that writes without end does not take the disk with it.
export const journalConf = () => '# Written by `npx ghostfleet-cli install --hosted`.\n[Journal]\nMaxRetentionSec=30day\nMaxFileSec=1day\nSystemMaxUse=200M\n';

// ON A SERVER FOR PEOPLE Docker does not start without the walls. It starts by itself every space that was
// running, so a firewall that failed at boot left them all up behind nothing, and the provisioner, which does
// wait for it, was the only one that noticed. Its own start loads them, rather than `Requires=` on the unit: that
// would start Docker again, and every space with it, each time the unit is restarted. Not on a company's
// machine, where Docker may run other work.
export const dockerWalls = () => `# Written by \`npx ghostfleet-cli install --hosted\`.\n[Service]\nExecStartPre=${ROOT}/${RELEASE_SCRIPTS.firewall} apply\n`;

// The client's own X-Forwarded-For is replaced, not appended to: the Team server trusts the
// header (GFW_TRUST_PROXY=1, from loopback only) for its sign-in limits, so whatever Caddy
// passes is what a limit is keyed on, and a client must not be able to choose it.
//   WITH PROXIES IN FRONT (--trusted-proxies), Caddy is told them as trusted_proxies and the
// explicit header line goes: Caddy's own rule is then the one wanted, measured on caddy 2.10.2 —
// from a listed proxy it keeps the header that proxy sent and appends the proxy's address; from
// anyone else it replaces the header with the address it saw, as the line did. The Team server
// walks the result right to left over the same list (ee/team/server/proxy.mjs). Without a list
// this file is what it always was, byte for byte, so a re-run on an existing VM changes nothing.
//   WITH THE RELAY (--relay), /relay/v1/* goes to it and everything else to the Team server in
// a `handle` of its own (relay.md §4). The relay gets the same X-Forwarded-For rule, and never
// a Cookie or an Authorization header: its path is on the Team app's host, so a browser that
// holds a Team session could send one along. Without --relay the file is byte for byte the one
// above, so turning the relay off puts back exactly what was there.
//   A NAME OF ITS OWN FOR THE RELAY (--relay-domain) is a second site, where nothing but the relay's
// two paths answers, and --domain then has the pages alone. A name the VM had before (--old-domain)
// keeps the relay's paths for the machines that joined there and sends everything else to --domain.
//   ON A SERVER FOR PEOPLE Caddy's own log loses the request. There is no access log here, but an
// upstream that does not answer (the Team server starting again) writes an error line with the
// person's address, the whole address they asked for and every header, measured on this image.
export function caddyfile({ domain, https, trustedProxies = '', relay = false, relayDomain = '', oldDomains = [], hosted = false }) {
  const tls = https === 'private' ? `\ttls ${P.cert} ${P.key}\n` : '';
  const ranges = trustedProxies ? trustedProxies.split(',') : [];
  const servers = ranges.length ? `\tservers {\n\t\ttrusted_proxies static ${ranges.join(' ')}\n\t}\n` : '';
  const proxy = (port, ind, extra = []) => {
    const lines = [...extra, ...(ranges.length ? [] : ['header_up X-Forwarded-For {remote_host}'])];
    return lines.length ? `${ind}reverse_proxy 127.0.0.1:${port} {\n${lines.map((l) => `${ind}\t${l}\n`).join('')}${ind}}\n`
      : `${ind}reverse_proxy 127.0.0.1:${port}\n`;
  };
  const toRelay = `\thandle /relay/v1/* {\n${proxy(RELAY_PORT, '\t\t', ['header_up -Cookie', 'header_up -Authorization'])}\t}\n`;
  const relayHere = relay && (!relayDomain || oldDomains.includes(domain));
  const site = relayHere ? `${toRelay}\thandle {\n${proxy(TEAM_PORT, '\t\t')}\t}\n` : proxy(TEAM_PORT, '\t');
  const more = [];
  if (relay && relayDomain) more.push(`${relayDomain} {\n${tls}${toRelay}\thandle {\n\t\trespond 404\n\t}\n}\n`);
  for (const d of oldDomains.filter((d) => d !== domain && d !== relayDomain)) {
    more.push(`${d} {\n${tls}${relay ? toRelay : ''}\thandle {\n\t\tredir https://${domain}{uri} 302\n\t}\n}\n`);
  }
  const quiet = hosted ? '\tlog {\n\t\tformat filter {\n\t\t\twrap json\n\t\t\tfields {\n\t\t\t\trequest delete\n\t\t\t}\n\t\t}\n\t}\n' : '';
  return `# Written by \`npx ghostfleet-cli install\`; a re-run rewrites it.
{
\tadmin off
\tpersist_config off
${quiet}${servers}}

${domain} {
${tls}${site}}
${more.map((s) => `\n${s}`).join('')}`;
}
// The names a Caddyfile serves, from its text: whoever wrote it, by hand or not.
export const hostsOf = (text) => [...String(text || '').matchAll(/^([^\s{}#(][^{}\n]*?)\s*\{\s*$/gm)].flatMap((m) => m[1].split(/[\s,]+/)).filter(Boolean);
// The paths it treats apart, in any site: `handle /relay/v1/* {`, `respond /status 200`. A certificate is none.
export const pathsOf = (text) => [...new Set([...String(text || '').matchAll(/^\s+(?!tls\s)[a-z_]+\s+(\/\S*)/gm)].map((m) => m[1]))];
// The address in a relay.env, whoever wrote it: as systemd reads it, the last one counts and quotes are none of it.
export const relayUrlIn = (text) => {
  const v = [...String(text || '').matchAll(/^\s*GFR_URL\s*=\s*(["']?)(.*?)\1\s*$/gm)].at(-1)?.[2].replace(/\/+$/, '');
  return v && URL.canParse(v) ? v : null;
};
// The host whose site sends the relay's path on.
export const relayHostIn = (text) => {
  let host = null;
  for (const l of String(text || '').split('\n')) { host = hostsOf(l)[0] || host; if (host && /^\s+[a-z_]+\s+\/relay\/v1\//.test(l)) return host; }
  return null;
};

// ── the units ─────────────────────────────────────────────────────────────────────────────
const HEAD = '# Written by `npx ghostfleet-cli install`; `npx ghostfleet-cli uninstall` removes it.\n';

// Common to every unit. ProtectSystem=strict makes the whole tree read-only for the service
// (a unix socket can still be connected to: that is a permission on the socket, not a write
// to the filesystem), so each unit then names the one place it may write, if any.
const HARDEN = [
  'NoNewPrivileges=yes',
  'ProtectSystem=strict',
  'ProtectHome=yes',
  'PrivateTmp=yes',
  'PrivateDevices=yes',
  'ProtectKernelTunables=yes',
  'ProtectKernelModules=yes',
  'ProtectKernelLogs=yes',
  'ProtectControlGroups=yes',
  'ProtectClock=yes',
  'ProtectHostname=yes',
  'RestrictNamespaces=yes',
  'RestrictRealtime=yes',
  'RestrictSUIDSGID=yes',
  'LockPersonality=yes',
  'SystemCallArchitectures=native',
  'UMask=0077',
];

// WHEN THE MEMORY RUNS OUT, the kernel ends the program that uses most for its score, and by itself that may be
// one of these: without the relay no phone reaches anybody, without Caddy there is no page. Lowered, it is a
// program in the space that filled it. Measured in eight runs on a full machine: none of these was ended, and
// nobody's space but that one's. Where the machine is itself a container that may not lower it (it needs
// CAP_SYS_RESOURCE, or to have been started that low), systemd leaves it at 0 and starts the service all the same.
const LAST = 'OOMScoreAdjust=-500';
// The unit of Caddy holds the docker command and not Caddy, so its own process is lowered after the start. Not
// with `docker run --oom-score-adj`: where that may not be done the container does not start, and with it no page.
const caddyLast = (docker) => `-+/bin/sh -c 'for i in $$(seq 50); do p=$$(timeout 5 ${docker} inspect -f "{{.State.Pid}}" ${CADDY_CONTAINER} 2>/dev/null); `
  + `[ "$\${p:-0}" -gt 0 ] && { echo -500 > /proc/$$p/oom_score_adj; exit; }; sleep 0.2; done; exit 1'`;

const unit = (sections) => HEAD + sections.map(([name, lines]) => `[${name}]\n${lines.filter(Boolean).join('\n')}\n`).join('\n');

export function units({ docker, https, relay = false, hosted = false, subnets = '' }) {
  const fw = `${ROOT}/${RELEASE_SCRIPTS.firewall}`;
  return {
    ...(relay ? { [RELAY_SERVICE]: relayUnit() } : {}),
    ...(hasDoor({ relay, hosted }) ? { [DOOR_SERVICE]: doorUnit() } : {}),
    'ghostfleet-firewall': unit([
      ['Unit', [
        'Description=Ghosts for a company: the firewall table (inet ghostfleet_team)',
        // Docker starts the spaces that were running by itself. A table loaded after it left them without
        // walls at every boot, until it was there; it needs nothing of Docker's.
        'Before=docker.service ghostfleet-provisioner.service',
        // The machine's own rules, where it has any, begin by emptying all there are.
        'After=nftables.service',
      ]],
      ['Service', [
        'Type=oneshot',
        'RemainAfterExit=yes',
        // No ExecStop: a restart is one transaction over the table that is there. With one, each upgrade took
        // the walls down first, with everybody's space running. The uninstall takes them away itself.
        `ExecStart=${fw} apply`,
        ...HARDEN,
        // nft talks netlink; nothing else. Root, but with one capability.
        'CapabilityBoundingSet=CAP_NET_ADMIN',
        'RestrictAddressFamilies=AF_NETLINK AF_UNIX',
      ]],
      ['Install', ['WantedBy=multi-user.target']],
    ]),
    'ghostfleet-provisioner': unit([
      ['Unit', [
        'Description=Ghosts for a company: the provisioner (the only user of Docker)',
        'Requires=docker.service ghostfleet-firewall.service',
        'After=docker.service ghostfleet-firewall.service',
      ]],
      ['Service', [
        'Type=simple',
        `User=${USERS.prov}`,
        `Group=${GROUP}`,
        'SupplementaryGroups=docker',
        'RuntimeDirectory=ghostfleet-prov',
        'RuntimeDirectoryMode=0750',
        'StateDirectory=ghostfleet-prov',
        'StateDirectoryMode=0700',
        `ExecStart=/usr/bin/env node ${ROOT}/${RELEASE_SCRIPTS.provisioner} --config ${P.provJson}`,
        'Restart=on-failure',
        'RestartSec=2',
        LAST,
        ...HARDEN,
        `ReadWritePaths=${P.provState} ${P.provRun}`,
        'CapabilityBoundingSet=',
        'AmbientCapabilities=',
        // Its own socket and the Docker socket are unix. It speaks IP to one thing, a space's gate: it asks
        // whether the gate answers before it takes the space for a dead one and ends it. This is the user that
        // may talk to Docker, so the kernel lets it reach the spaces' own addresses and no other: not this
        // machine's loopback, no neighbour, not the internet.
        'RestrictAddressFamilies=AF_UNIX AF_INET',
        'IPAddressDeny=any',
        `IPAddressAllow=${checkSubnets(subnets || undefined)}`,
      ]],
      ['Install', ['WantedBy=multi-user.target']],
    ]),
    'ghostfleet-team': unit([
      ['Unit', [
        'Description=Ghosts for a company: the Team server',
        'Wants=ghostfleet-provisioner.service',
        'After=network.target ghostfleet-provisioner.service',
      ]],
      ['Service', [
        'Type=simple',
        `User=${USERS.team}`,
        `Group=${GROUP}`,
        `EnvironmentFile=${P.teamEnv}`,
        'StateDirectory=ghostfleet/team',
        'StateDirectoryMode=0700',
        `ExecStart=/usr/bin/env node ${ROOT}/${RELEASE_SCRIPTS.team}`,
        'Restart=on-failure',
        'RestartSec=2',
        LAST,
        ...HARDEN,
        `ReadWritePaths=${P.teamData}`,
        'CapabilityBoundingSet=',
        'AmbientCapabilities=',
        // Loopback for Caddy, the provisioner's unix socket, and each space's gate on its
        // bridge address.
        'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6',
      ]],
      ['Install', ['WantedBy=multi-user.target']],
    ]),
    'ghostfleet-caddy': unit([
      ['Unit', [
        'Description=Ghosts for a company: HTTPS (Caddy, in a container)',
        'Requires=docker.service',
        'Wants=ghostfleet-team.service',
        'After=docker.service ghostfleet-team.service',
      ]],
      ['Service', [
        'Type=simple',
        // The process systemd watches is the docker CLI, which needs only the Docker socket.
        // Its config dir is an empty runtime dir, because ProtectHome= hides /root/.docker.
        'RuntimeDirectory=ghostfleet-caddy',
        'Environment=DOCKER_CONFIG=/run/ghostfleet-caddy',
        `ExecStartPre=-${docker} rm -f ${CADDY_CONTAINER}`,
        `ExecStart=${caddyRun({ docker, https }).map((seg) => seg.join(' ')).join(' \\\n    ')}`,
        `ExecStop=${docker} stop -t 10 ${CADDY_CONTAINER}`,
        `ExecStartPost=${caddyLast(docker)}`,
        'Restart=on-failure',
        'RestartSec=5',
        LAST,
        ...HARDEN,
        'CapabilityBoundingSet=',
        'AmbientCapabilities=',
        'RestrictAddressFamilies=AF_UNIX',
      ]],
      ['Install', ['WantedBy=multi-user.target']],
    ]),
  };
}

// The relay: anyone on the internet can open a socket to it, so it is held tighter than the
// rest. It may speak IP to loopback and nothing else (Caddy reaches it there; it dials nobody,
// relay.md §4), it may not open a unix socket at all, and it gets 256 MB and 64 tasks whatever
// it is sent. ee/install/test reads these lines back.
function relayUnit() {
  return unit([
    ['Unit', [
      'Description=Ghosts for a company: the relay (a phone reaches its machine without Tailscale)',
      'After=network.target',
      'Before=ghostfleet-caddy.service',
    ]],
    ['Service', [
      'Type=simple',
      `User=${USERS.relay}`,
      `Group=${USERS.relay}`,
      `EnvironmentFile=${P.relayEnv}`,
      'StateDirectory=ghostfleet/relay',
      'StateDirectoryMode=0700',
      `ExecStart=/usr/bin/env node ${ROOT}/${RELEASE_SCRIPTS.relay}`,
      'Restart=on-failure',
      'RestartSec=2',
      LAST,
      ...HARDEN,
      `ReadWritePaths=${P.relayData}`,
      'CapabilityBoundingSet=',
      'AmbientCapabilities=',
      'MemoryMax=256M',
      'TasksMax=64',
      'IPAddressDeny=any',
      'IPAddressAllow=localhost',
      'RestrictAddressFamilies=AF_INET AF_INET6',
    ]],
    ['Install', ['WantedBy=multi-user.target']],
  ]);
}

// The relay's door: the other way round from the relay. It listens on a unix socket and speaks no IP
// at all, and it runs as the relay's user because what it writes is the relay's list. Its folder is
// made for that user alone, so the group that may walk in, the Team server's, is set as root before it
// starts ("+"): the door itself is in no group that could read what the rest of the install keeps.
function doorUnit() {
  return unit([
    ['Unit', [
      'Description=Ghosts: the relay\'s door for the Team server (a new person\'s space joins the relay)',
      `After=${RELAY_SERVICE}.service`,
    ]],
    ['Service', [
      'Type=simple',
      `User=${USERS.relay}`,
      `Group=${USERS.relay}`,
      `EnvironmentFile=${P.relayEnv}`,
      `Environment=GFR_DOOR_SOCKET=${P.doorSocket} GFR_DOOR_TOKEN_FILE=${P.doorToken}`,
      `RuntimeDirectory=${P.doorRun.replace('/run/', '')}`,
      'RuntimeDirectoryMode=0711',
      // The Team server's group gets a folder inside it. The outer one is given back to this unit's own group
      // at each command it starts, so a chgrp before the door was undone by the door, and the Team server shut out.
      `ExecStartPre=+/usr/bin/install -d -o ${USERS.relay} -g ${GROUP} -m 0710 ${P.doorTeam}`,
      `ExecStart=/usr/bin/env node ${ROOT}/${RELEASE_SCRIPTS.relayDoor}`,
      'Restart=on-failure',
      'RestartSec=2',
      LAST,
      ...HARDEN,
      `ReadWritePaths=${P.relayData}`,
      'CapabilityBoundingSet=',
      'AmbientCapabilities=',
      'MemoryMax=128M',
      'TasksMax=64',
      'IPAddressDeny=any',
      'RestrictAddressFamilies=AF_UNIX',
    ]],
    ['Install', ['WantedBy=multi-user.target']],
  ]);
}

// Caddy's data volume: still a volume labelled ghostfleet.team=1, but a bind of a directory
// the installer makes root:root 0700 rather than one in Docker's own store. Under userns-remap
// Docker makes a volume, and copies the image's /data into it, owned by the REMAPPED root
// (100000 on Ubuntu), and Caddy (below) is a uid 0 holding no DAC_OVERRIDE, which cannot
// write there. Measured in the rig: `touch /data/x` was refused while Caddy went on serving a
// private-CA certificate, so the install looked done; public HTTPS keeps its ACME account
// and certificates there and would have had nowhere to put them. The mount's volume-nocopy
// keeps Docker from chowning the directory to the image's /data owner on first use.
export function caddyVolumeArgs() {
  return ['volume', 'create', '--label', LABEL, '--driver', 'local',
    '--opt', 'type=none', '--opt', 'o=bind', '--opt', `device=${P.caddyData}`, CADDY_VOLUME];
}

// The Caddy container. `--network host` is what lets it reach the Team server on 127.0.0.1,
// and Docker refuses the host's network namespace to a container under userns-remap unless
// that one container opts out of the remap (`--userns host`). So Caddy is the one container
// that is uid 0 on the host, and it is held there by everything else: every capability
// dropped but binding 80 and 443, no-new-privileges, a read-only root, and only its config,
// its certificate (private CA) and its own data volume mounted.
export function caddyRun({ docker, https }) {
  // One flag and its value per segment: the unit prints one segment per line.
  return [
    [docker, 'run', '--rm', '--name', CADDY_CONTAINER],
    ['--label', LABEL],
    ['--network', 'host', '--userns', 'host'],
    ['--read-only'],
    ['--cap-drop', 'ALL', '--cap-add', 'NET_BIND_SERVICE'],
    ['--security-opt', 'no-new-privileges:true'],
    ['--tmpfs', '/tmp:size=16m,nosuid,nodev,noexec'],
    ['--tmpfs', '/config:size=1m,nosuid,nodev,noexec'],
    ['--mount', `type=volume,src=${CADDY_VOLUME},dst=/data,volume-nocopy`],
    ['--mount', `type=bind,src=${P.caddyfile},dst=/etc/caddy/Caddyfile,readonly`],
    ...(https === 'private' ? [['--mount', `type=bind,src=${P.tls},dst=${P.tls},readonly`]] : []),
    [CADDY_IMAGE],
  ];
}
