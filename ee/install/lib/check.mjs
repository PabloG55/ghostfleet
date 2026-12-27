// lib/check.mjs: what the VM must already have. The installer installs no runtime: for each
// missing piece it prints the exact commands for Ubuntu or Debian and stops, all of them at
// once, so the admin fixes everything in one pass instead of meeting one refusal per run.
//
// It never runs those commands itself and never pipes a download into a shell. The admin
// reads them and runs them.
import { SYSTEMD_PATH } from './layout.mjs';

export const NODE_MIN = 20;

function osRelease(sys) {
  const text = sys.readText('/etc/os-release') || '';
  const kv = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z_]+)=("?)(.*)\2$/.exec(line.trim());
    if (m) kv[m[1]] = m[3];
  }
  const like = `${kv.ID || ''} ${kv.ID_LIKE || ''}`;
  const distro = /\bubuntu\b/.test(kv.ID || '') ? 'ubuntu' : /\bdebian\b/.test(like) ? 'debian' : 'ubuntu';
  return { distro, pretty: kv.PRETTY_NAME || 'this Linux' };
}

const DOCKER_INSTALL = (distro) => [
  '# Docker Engine from Docker\'s own apt repository:',
  'sudo apt-get update',
  'sudo apt-get install -y ca-certificates curl',
  'sudo install -m 0755 -d /etc/apt/keyrings',
  `sudo curl -fsSL https://download.docker.com/linux/${distro}/gpg -o /etc/apt/keyrings/docker.asc`,
  'sudo chmod a+r /etc/apt/keyrings/docker.asc',
  `echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${distro} $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null`,
  'sudo apt-get update',
  'sudo apt-get install -y docker-ce docker-ce-cli containerd.io',
];

const NODE_INSTALL = [
  '# Node 22 from NodeSource, installed for the whole machine (the services run it too):',
  'sudo apt-get install -y ca-certificates curl gnupg',
  'sudo install -m 0755 -d /etc/apt/keyrings',
  'curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg',
  'echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" | sudo tee /etc/apt/sources.list.d/nodesource.list',
  'sudo apt-get update',
  'sudo apt-get install -y nodejs',
];

// What /etc/docker/daemon.json should hold, keeping whatever the admin already put there.
function usernsFix(sys) {
  const cur = sys.readText('/etc/docker/daemon.json');
  let merged = null;
  if (cur && cur.trim()) {
    try { merged = { ...JSON.parse(cur), 'userns-remap': 'default' }; } catch { merged = null; }
  }
  const body = merged ? JSON.stringify(merged, null, 2) : '{\n  "userns-remap": "default"\n}';
  return [
    `# /etc/docker/daemon.json${cur && !merged ? ' (it does not parse as JSON now: fix it, then add the line)' : ''}:`,
    ...body.split('\n').map((l) => `#   ${l}`),
    '# the line that matters:   "userns-remap": "default"',
    '# Containers then run as unprivileged host uids. Images and containers made before this',
    '# are kept, but hidden while it is on (Docker keeps them in a separate directory).',
    'sudo systemctl restart docker',
  ];
}

/**
 * Every prerequisite, checked in one pass.
 * @returns {{failures: {what: string, fix: string[]}[], unsupported: string|null, docker: string|null, node: string|null}}
 */
export function checkPrereqs(sys, { platform = process.platform, nodeVersion = process.versions.node, sandbox = false } = {}) {
  const failures = [];
  let unsupported = null;
  const { distro } = osRelease(sys);

  if (platform !== 'linux') {
    return { failures: [{ what: `this is ${platform}, not Linux`, fix: [] }], unsupported: null, docker: null, node: null };
  }

  if (!sys.exists('/run/systemd/system')) {
    failures.push({ what: 'systemd is not running as init (no /run/systemd/system)', fix: [
      '# The install runs its services under systemd. Ubuntu 22.04 and 24.04 and Debian 12 have it;',
      '# a container or WSL without systemd as PID 1 does not.',
    ] });
  }

  // ── Docker ──
  const docker = sys.which('docker');
  const podman = sys.which('podman');
  let dockerPath = null;
  if (!docker) {
    if (podman) unsupported = 'Podman is installed and Docker Engine is not. Podman is not supported yet: the firewall is only proven for rootful Docker with userns-remap.';
    else failures.push({ what: 'Docker Engine is not installed', fix: [...DOCKER_INSTALL(distro), 'sudo systemctl enable --now docker'] });
  } else {
    const ver = sys.run(docker, ['--version']);
    if (/podman/i.test(`${ver.stdout}${ver.stderr}`)) {
      unsupported = '`docker` here is Podman (podman-docker). Podman is not supported yet: the firewall is only proven for rootful Docker with userns-remap.';
    } else {
      const info = sys.run(docker, ['info', '--format', '{{json .SecurityOptions}}']);
      let opts = null;
      try { opts = info.status === 0 ? JSON.parse(info.stdout.trim()) : null; } catch { opts = null; }
      if (!Array.isArray(opts)) {
        failures.push({ what: `the Docker daemon does not answer (\`docker info\`: ${(info.stderr || info.stdout).trim().split('\n')[0] || `exit ${info.status}`})`, fix: [
          'sudo systemctl enable --now docker',
          'sudo docker info     # should print the daemon\'s details, not an error',
        ] });
      } else if (opts.some((o) => /(^|,)name=rootless(,|$)/.test(o))) {
        unsupported = 'Docker here is rootless. Rootless Docker is not supported yet: the firewall is only proven for rootful Docker with userns-remap.';
      } else {
        dockerPath = docker;
        if (!opts.some((o) => /(^|,)name=userns(,|$)/.test(o))) {
          failures.push({ what: 'Docker user namespaces are off (`docker info` has no name=userns)', fix: usernsFix(sys) });
        }
      }
    }
  }

  if (!sys.which('nft')) {
    failures.push({ what: 'nftables (`nft`) is not installed', fix: ['sudo apt-get install -y nftables'] });
  }

  // The sandbox comes as one download that these two fetch and open (ee/ghosts-team/host/gvisor.sh).
  const need = sandbox ? ['curl', 'bzip2'].filter((t) => !sys.which(t)) : [];
  if (need.length) failures.push({ what: `${need.map((t) => `\`${t}\``).join(' and ')} ${need.length > 1 ? 'are' : 'is'} not installed`, fix: [`sudo apt-get install -y ${need.join(' ')}`] });

  // ── Node: the one running this, and the one the services will find ──
  const major = Number(String(nodeVersion).split('.')[0]);
  const svcNode = sys.which('node', SYSTEMD_PATH);
  let svcMajor = null;
  if (svcNode) {
    const v = sys.run(svcNode, ['--version']);
    const m = /^v(\d+)\./.exec(v.stdout.trim());
    svcMajor = m ? Number(m[1]) : null;
  }
  if (!(major >= NODE_MIN)) {
    failures.push({ what: `Node ${nodeVersion} is running this; ${NODE_MIN} or newer is needed`, fix: NODE_INSTALL });
  } else if (!svcNode) {
    failures.push({ what: `no \`node\` on the services' PATH (${SYSTEMD_PATH}); a node under a home directory (nvm) is not one the services can run`, fix: NODE_INSTALL });
  } else if (!(svcMajor >= NODE_MIN)) {
    failures.push({ what: `${svcNode} is Node ${svcMajor ?? '(unknown)'}; the services need ${NODE_MIN} or newer there`, fix: NODE_INSTALL });
  }

  for (const tool of ['useradd', 'userdel', 'getent']) {
    if (!sys.which(tool, SYSTEMD_PATH)) failures.push({ what: `\`${tool}\` is missing`, fix: ['sudo apt-get install -y passwd'] });
  }

  return { failures, unsupported, docker: dockerPath, node: svcNode };
}

export function printPrereqs(out, res) {
  if (res.unsupported) {
    out(`\nNot supported yet:\n  ${res.unsupported}\n`);
    return;
  }
  out(`\nThis VM is missing ${res.failures.length === 1 ? 'one thing' : `${res.failures.length} things`}. Nothing was changed.\n`);
  for (const f of res.failures) {
    out(`\n  - ${f.what}`);
    for (const l of f.fix) out(`      ${l}`);
  }
  out('\nThen run the install again.\n');
}
