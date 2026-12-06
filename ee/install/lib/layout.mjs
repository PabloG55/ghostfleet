// lib/layout.mjs: everything the company install writes, as data and text. This is the
// contract the other pieces read (docs/ghosts-team.md, "The pieces"), so every path, mode,
// owner and unit line lives here once, and the plan, the uninstall and the tests all take
// them from here rather than spelling them again.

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
};
export const GROUP = 'ghostfleet';

export const P = {
  opt: '/opt/ghostfleet',
  releases: '/opt/ghostfleet/releases',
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
  caddyData: '/var/lib/ghostfleet/caddy',
  provState: '/var/lib/ghostfleet-prov',
  provRun: '/run/ghostfleet-prov',
  socket: '/run/ghostfleet-prov/provisioner.sock',
  units: '/etc/systemd/system',
};

export const ROOT = P.current;          // what the units run from
export const TEAM_PORT = 8790;
export const CADDY_VOLUME = 'ghostfleet-caddy-data';
export const CADDY_CONTAINER = 'ghostfleet-caddy';
export const WEB_BUILD_CONTAINER = 'ghostfleet-web-build';
export const SPACE_REPO = 'ghostfleet-space';

// Start order. Uninstall stops them in the reverse.
export const SERVICES = ['ghostfleet-firewall', 'ghostfleet-provisioner', 'ghostfleet-team', 'ghostfleet-caddy'];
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
  // Caddy is uid 0 on the host with every capability but NET_BIND_SERVICE dropped, so it can
  // write only what root owns: it has no DAC_OVERRIDE. See caddyVolumeArgs.
  caddyData: { owner: 'root', group: 'root', mode: 0o700 },
  unit:      { owner: 'root', group: 'root', mode: 0o644 },
};

export function provisionerJson({ image, docker }) {
  return JSON.stringify({
    socket: P.socket,
    tokenFile: P.provToken,
    stateDir: P.provState,
    image,
    docker,
  }, null, 2) + '\n';
}

// One KEY=value per line and nothing else: systemd's EnvironmentFile= and a shell's `.` read
// it the same way, which is what lets the admin's re-invite line (printed at the end) source
// it. Every value is a fixed path or the validated domain, so none needs quoting.
export function teamEnv({ domain, trustedProxies = '' }) {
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
    `GFW_SECRET_KEY_FILE=${P.teamKey}`,
    'GFW_RETENTION_DAYS=30',
    `GHOSTFLEET_HOME=${ROOT}`,
  ].join('\n') + '\n';
}

// The client's own X-Forwarded-For is replaced, not appended to: the Team server trusts the
// header (GFW_TRUST_PROXY=1, from loopback only) for its sign-in limits, so whatever Caddy
// passes is what a limit is keyed on, and a client must not be able to choose it.
//   WITH PROXIES IN FRONT (--trusted-proxies), Caddy is told them as trusted_proxies and the
// explicit header line goes: Caddy's own rule is then the one wanted, measured on caddy 2.10.2 —
// from a listed proxy it keeps the header that proxy sent and appends the proxy's address; from
// anyone else it replaces the header with the address it saw, as the line did. The Team server
// walks the result right to left over the same list (ee/team/server/proxy.mjs). Without a list
// this file is what it always was, byte for byte, so a re-run on an existing VM changes nothing.
export function caddyfile({ domain, https, trustedProxies = '' }) {
  const tls = https === 'private' ? `\ttls ${P.cert} ${P.key}\n` : '';
  const ranges = trustedProxies ? trustedProxies.split(',') : [];
  const servers = ranges.length ? `\tservers {\n\t\ttrusted_proxies static ${ranges.join(' ')}\n\t}\n` : '';
  const upstream = ranges.length ? `\treverse_proxy 127.0.0.1:${TEAM_PORT}\n`
    : `\treverse_proxy 127.0.0.1:${TEAM_PORT} {\n\t\theader_up X-Forwarded-For {remote_host}\n\t}\n`;
  return `# Written by \`npx ghostfleet-cli install\`; a re-run rewrites it.
{
\tadmin off
\tpersist_config off
${servers}}

${domain} {
${tls}${upstream}}
`;
}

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

const unit = (sections) => HEAD + sections.map(([name, lines]) => `[${name}]\n${lines.filter(Boolean).join('\n')}\n`).join('\n');

export function units({ docker, https }) {
  const fw = `${ROOT}/${RELEASE_SCRIPTS.firewall}`;
  return {
    'ghostfleet-firewall': unit([
      ['Unit', [
        'Description=Ghosts for a company: the firewall table (inet ghostfleet_team)',
        'After=docker.service',
        'Before=ghostfleet-provisioner.service',
      ]],
      ['Service', [
        'Type=oneshot',
        'RemainAfterExit=yes',
        `ExecStart=${fw} apply`,
        `ExecStop=${fw} remove`,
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
        ...HARDEN,
        `ReadWritePaths=${P.provState} ${P.provRun}`,
        'CapabilityBoundingSet=',
        'AmbientCapabilities=',
        // Its own socket and the Docker socket: unix, and nothing else.
        'RestrictAddressFamilies=AF_UNIX',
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
        'Restart=on-failure',
        'RestartSec=5',
        ...HARDEN,
        'CapabilityBoundingSet=',
        'AmbientCapabilities=',
        'RestrictAddressFamilies=AF_UNIX',
      ]],
      ['Install', ['WantedBy=multi-user.target']],
    ]),
  };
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
