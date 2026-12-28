// A whole VM for the installer to run on, made of a temp dir and a table: files are real
// files under the temp root, and every command (getent, useradd, docker, systemctl, nft, the
// build scripts) is answered from `world`, which the mutating ones change. Every call is
// recorded, so a row can ask what the installer ran as well as what it left on disk.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { realSys } from '../../lib/sys.mjs';

export const DOMAIN = 'ghosts.acme.example';
export const IMAGE_ID = `sha256:${'a1'.repeat(32)}`;

const READ_ONLY = [
  (c, a) => c === 'getent' || c === 'id',
  (c, a) => c.endsWith('docker') && (a[0] === '--version' || a[0] === 'info' || a[0] === 'ps'
    || (a[0] === 'image' && (a[1] === 'inspect' || a[1] === 'ls'))
    || (a[0] === 'volume' && (a[1] === 'inspect' || a[1] === 'ls'))
    || (a[0] === 'network' && a[1] === 'ls')),
  (c, a) => c === 'systemctl' && ['is-active', 'is-enabled', 'show'].includes(a[0]),
  (c, a) => c === 'nft' && a[0] === 'list',
  (c, a) => a[0] === '--version',
  (c) => c === '/usr/bin/test',
  (c, a) => c === 'sh' && a[1] === 'status',
];
export const mutating = (calls) => calls.filter(({ cmd, args }) => !READ_ONLY.some((f) => f(cmd, args)));

export function scratch(name) {
  return fs.mkdtempSync(path.join(process.env.GFI_TMP || os.tmpdir(), `gfi-${name}-`));
}

// A small package, shaped like ghostfleet-cli: what `files` names, plus things it must leave
// out (node_modules, a web/dist, a test dir).
// The space image's base, pinned the way ee/ghosts-team/space/Dockerfile pins its own.
export const SPACE_BASE = `node:22-slim@sha256:${'5e'.repeat(32)}`;

// `host`: with the scripts for the sandbox and the disk (ee/ghosts-team/host).
export function fixturePackage(dir, { version = '0.7.0', relay = true, host = false } = {}) {
  const w = (rel, body, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body, { mode });
  };
  w('package.json', JSON.stringify({ name: 'ghostfleet-cli', version, files: ['bin/', 'lib/', 'ee/team/', '!ee/team/web/dist/', 'ee/ghosts-team/',
    ...(relay ? ['ee/relay/', '!ee/relay/test/'] : []), 'install.sh'] }, null, 2));
  if (relay) {
    w('ee/relay/server.mjs', '// relay\n');
    w('ee/relay/admin.mjs', '// relay-admin\n');
    w('ee/relay/door.mjs', '// the relay\'s door\n');
    w('ee/relay/test/server.test.mjs', '// must not be copied\n');
  }
  if (host) for (const f of ['gvisor', 'disk']) w(`ee/ghosts-team/host/${f}.sh`, '#!/bin/sh\n', 0o755);
  w('bin/npx-install.mjs', '// entry\n', 0o755);
  w('lib/ghosts.mjs', 'export const x = 1;\n');
  w('install.sh', '#!/bin/sh\n', 0o755);
  w('ee/team/package.json', '{"name":"ghostfleet-team"}\n');
  w('ee/team/server/index.mjs', '// team server\n');
  w('ee/team/server/admin-cli.mjs', '// admin cli\n');
  w('ee/team/web/index.html', '<!doctype html>\n');
  w('ee/team/web/dist/stale.js', '// must not be copied\n');
  w('ee/team/node_modules/vite/index.js', '// must not be copied\n');
  w('ee/ghosts-team/space/build.sh', '#!/bin/sh\n', 0o755);
  w('ee/ghosts-team/space/Dockerfile', `# the space image\nFROM ${SPACE_BASE}\nRUN true\n`);
  w('ee/ghosts-team/net/firewall.sh', '#!/bin/sh\n', 0o755);
  w('ee/ghosts-team/provisioner/provisioner.mjs', '// provisioner\n');
  w('test/not-shipped.sh', '#!/bin/sh\n', 0o755);
  return dir;
}

export function makeCert(dir, host = DOMAIN, days = 30, more = []) {
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', path.join(dir, `${host}.key`), '-out', path.join(dir, `${host}.crt`), '-days', String(days),
    '-subj', `/CN=${host}`, '-addext', `subjectAltName=${[host, ...more].map((h) => `DNS:${h}`).join(',')}`], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  return { cert: path.join(dir, `${host}.crt`), key: path.join(dir, `${host}.key`) };
}

export function readyWorld() {
  return {
    platform: 'linux',
    bins: { docker: '/usr/bin/docker', nft: '/usr/sbin/nft', node: '/usr/bin/node', useradd: '/usr/sbin/useradd',
      userdel: '/usr/sbin/userdel', getent: '/usr/bin/getent', sudo: '/usr/bin/sudo', curl: '/usr/bin/curl', bzip2: '/usr/bin/bzip2' },
    dockerVersion: 'Docker version 29.1.2, build abc',
    dockerUp: true,
    securityOptions: ['name=apparmor', 'name=seccomp,profile=builtin', 'name=userns', 'name=cgroupns'],
    svcNodeVersion: 'v22.11.0',
    passwd: { root: { uid: 0, gid: 0, home: '/root' } },
    groups: { root: { gid: 0, members: [] }, docker: { gid: 989, members: [] } },
    nextId: 998,
    units: {},
    read: {}, relayRuns: '',                     // what systemd read of each unit, and the relay's program
    images: new Map(),        // id → { refs: Set, labels }
    volumes: new Map(),       // name → labels
    volumeOpts: new Map(),    // name → its driver options (--opt k=v), for the ones made with any
    containers: new Map(),    // name → labels
    networks: new Map(),      // name → labels
    nftTable: false,
    boxTable: false,          // the machine's own table, which an older release's firewall.sh knows nothing of
    sandbox: false,           // Docker knows the spaces' runtime
    disk: false,              // the people's disk is mounted under Docker's volumes
    portsBusy: new Set(),
    buildOut: `step 1/9 …\n${IMAGE_ID}\n`,
    inviteOut: (name) => `invite for ${name}:\nhttps://${DOMAIN}/join#tok-${crypto.randomBytes(6).toString('hex')}\n`,
    teamUp: true,
  };
}

export function fakeVM({ world = readyWorld(), name = 'vm' } = {}) {
  const root = scratch(name);
  const calls = [];
  const owners = new Map();
  const sys = realSys({ root });
  const W = world;
  const at = sys.at;

  // A Linux with systemd running, as far as the files go.
  fs.mkdirSync(at('/run/systemd/system'), { recursive: true });
  fs.mkdirSync(at('/etc/systemd/system'), { recursive: true });
  fs.writeFileSync(at('/etc/os-release'), 'PRETTY_NAME="Ubuntu 24.04 LTS"\nID=ubuntu\nID_LIKE=debian\nVERSION_CODENAME=noble\n');

  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const no = (stderr = '', status = 1) => ({ status, stdout: '', stderr });
  const labelled = (m, label) => [...m].filter(([, l]) => (l || []).includes(label)).map(([k]) => k);

  function docker(a) {
    const [v, w, ...r] = a;
    if (v === '--version') return ok(`${W.dockerVersion}\n`);
    if (!W.dockerUp) return no('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?');
    if (v === 'info') return a.includes('{{json .SecurityOptions}}') ? ok(`${JSON.stringify(W.securityOptions)}\n`) : ok('ID\n');
    if (v === 'image' && w === 'inspect') {
      const ref = r[0];
      return [...W.images].some(([id, im]) => id === ref || im.refs.has(ref)) ? ok('[]') : no(`No such image: ${ref}`);
    }
    if (v === 'image' && w === 'ls') {
      const f = r.indexOf('--filter');
      if (f >= 0) { const label = r[f + 1].replace(/^label=/, ''); return ok([...W.images].filter(([, im]) => (im.labels || []).includes(label)).map(([id]) => id).join('\n')); }
      const repo = r[r.length - 1];
      return ok([...W.images].filter(([, im]) => [...im.refs].some((x) => x.startsWith(`${repo}:`) || x.startsWith(`${repo}@`))).map(([id]) => id).join('\n'));
    }
    if (v === 'image' && w === 'rm') {
      for (const ref of r.filter((x) => !x.startsWith('--'))) {
        const hit = [...W.images].find(([id, im]) => id === ref || im.refs.has(ref));
        if (!hit) return no(`No such image: ${ref}`);
        W.images.delete(hit[0]);
      }
      return ok();
    }
    if (v === 'pull') { W.images.set(`sha256:${crypto.createHash('sha256').update(w).digest('hex')}`, { refs: new Set([w]), labels: [] }); return ok(); }
    if (v === 'volume' && w === 'inspect') {
      const name = r[r.length - 1];
      if (!W.volumes.has(name)) return no(`no such volume: ${name}`);
      return ok(r.includes('{{json .Options}}') ? JSON.stringify(W.volumeOpts.get(name) || null) : '[]');
    }
    if (v === 'volume' && w === 'create') {
      const name = r[r.length - 1];
      const l = r.indexOf('--label');
      W.volumes.set(name, l >= 0 ? [r[l + 1]] : []);
      const opts = r.flatMap((x, i) => (x === '--opt' ? [r[i + 1].split(/=(.*)/s).slice(0, 2)] : []));
      if (opts.length) W.volumeOpts.set(name, Object.fromEntries(opts));
      return ok();
    }
    if (v === 'volume' && w === 'ls') return ok(labelled(W.volumes, r[r.indexOf('--filter') + 1].replace(/^label=/, '')).join('\n'));
    if (v === 'volume' && w === 'rm') { for (const n of r) { W.volumes.delete(n); W.volumeOpts.delete(n); } return ok(); }
    if (v === 'network' && w === 'ls') return ok(labelled(W.networks, r[r.indexOf('--filter') + 1].replace(/^label=/, '')).join('\n'));
    if (v === 'network' && w === 'rm') { for (const n of r) W.networks.delete(n); return ok(); }
    if (v === 'ps') return ok(labelled(W.containers, a[a.indexOf('--filter') + 1].replace(/^label=/, '')).join('\n'));
    if (v === 'rm') { for (const n of a.slice(1).filter((x) => !x.startsWith('--'))) W.containers.delete(n); return ok(); }
    if (v === 'create') {
      const n = a[a.indexOf('--name') + 1];
      const l = a.indexOf('--label');
      const image = a.find((x) => x.includes('@sha256:'));
      if (![...W.images].some(([, im]) => im.refs.has(image))) docker(['pull', image]);
      W.containers.set(n, l >= 0 ? [a[l + 1]] : []);
      return ok(`${n}\n`);
    }
    if (v === 'start') return ok();
    if (v === 'cp') {
      if (w.includes(':/src/ee/team/web/dist')) {
        fs.mkdirSync(r[0], { recursive: true });
        fs.writeFileSync(path.join(r[0], 'index.html'), '<!doctype html><title>built</title>\n');
      }
      return ok();
    }
    return no(`fake docker: no answer for ${a.join(' ')}`);
  }

  function systemctl(a) {
    const [v, ...r] = a;
    const names = r.filter((x) => !x.startsWith('--')).map((x) => x.replace(/\.service$/, ''));
    const u = (n) => (W.units[n] ??= { enabled: false, active: false });
    const known = (n) => n === 'systemd-journald' || fs.existsSync(at(`/etc/systemd/system/${n}.service`));
    // What systemd has read of a unit and of the files beside it. A change on the disk is nothing to it until a
    // daemon-reload, and what is running goes on until it is started again.
    const load = (n) => {
      const dir = `/etc/systemd/system/${n}.service.d`, drops = sys.readdir(dir).filter((f) => f.endsWith('.conf')).sort().map((f) => `${dir}/${f}`);
      const lines = [`/etc/systemd/system/${n}.service`, ...drops].flatMap((p) => (sys.readText(p) || '').split('\n')).filter((l) => l.startsWith('ExecStart=')).map((l) => l.slice(10));
      W.read[n] = { drops, exec: lines.slice(lines.lastIndexOf('') + 1).pop() || '' };
    };
    const read = (n) => { if (!W.read[n]) load(n); return W.read[n]; };
    switch (v) {
      case 'is-active': return u(names[0]).active ? ok('active\n') : no('inactive\n', 3);
      case 'is-enabled': return u(names[0]).enabled ? ok('enabled\n') : no('disabled\n');
      case 'show':
        if (a.includes('--property=DropInPaths')) return ok(`${read(names[0]).drops.join(' ')}\n`);
        if (a.includes('--property=MainPID')) return ok(`${u(names[0]).active ? 4242 : 0}\n`);
        return ok(known(names[0]) || W.units[names[0]]?.loaded ? 'loaded\n' : 'not-found\n');
      case 'daemon-reload': W.read = {}; for (const n of Object.keys(W.units)) load(n); for (const n of Object.keys(W.units)) W.units[n].loaded = known(n); return ok();
      case 'enable': for (const n of names) { if (!known(n)) return no(`Unit ${n}.service does not exist.`); u(n).enabled = true; } return ok();
      case 'disable': for (const n of names) u(n).enabled = false; return ok();
      case 'start': case 'restart':
        for (const n of names) {
          if (!known(n)) return no(`Unit ${n}.service not found.`);
          u(n).active = true;
          if (n === 'ghostfleet-relay') W.relayRuns = read(n).exec;
          if (n === 'ghostfleet-firewall') W.nftTable = true;
          if (n === 'ghostfleet-caddy') { W.containers.set('ghostfleet-caddy', ['ghostfleet.team=1']); }
        }
        return ok();
      case 'stop':
        for (const n of names) {
          u(n).active = false;
          if (n === 'ghostfleet-firewall' && /^ExecStop=.* remove$/m.test(fs.readFileSync(sys.at('/etc/systemd/system/ghostfleet-firewall.service'), 'utf8'))) W.nftTable = false;
          if (n === 'ghostfleet-caddy') W.containers.delete('ghostfleet-caddy');
        }
        return ok();
      case 'reset-failed': return ok();
      default: return no(`fake systemctl: ${a.join(' ')}`);
    }
  }

  function users(cmd, a) {
    const name = a[a.length - 1];
    if (cmd === 'getent') {
      const [db, n] = a;
      if (db === 'passwd') { const p = W.passwd[n]; return p ? ok(`${n}:x:${p.uid}:${p.gid}::${p.home}:/usr/sbin/nologin\n`) : no('', 2); }
      const g = W.groups[n];
      return g ? ok(`${n}:x:${g.gid}:${g.members.join(',')}\n`) : no('', 2);
    }
    if (cmd === 'id') {
      const p = W.passwd[name];
      if (!p) return no(`id: '${name}': no such user`);
      const prim = Object.entries(W.groups).find(([, g]) => g.gid === p.gid)?.[0];
      return ok(`${[prim, ...Object.entries(W.groups).filter(([, g]) => g.members.includes(name)).map(([n]) => n)].filter(Boolean).join(' ')}\n`);
    }
    if (cmd === 'useradd') {
      if (W.passwd[name]) return no(`useradd: user '${name}' already exists`, 9);
      let gid;
      if (a.includes('--user-group')) {
        if (W.groups[name]) return no(`useradd: group ${name} exists`, 9);
        gid = W.nextId--; W.groups[name] = { gid, members: [] };
      } else {
        const g = W.groups[a[a.indexOf('--gid') + 1]];
        if (!g) return no('useradd: group does not exist', 6);
        gid = g.gid;
      }
      W.passwd[name] = { uid: W.nextId--, gid, home: a[a.indexOf('--home-dir') + 1] };
      const gi = a.indexOf('--groups');
      if (gi >= 0) for (const g of a[gi + 1].split(',')) W.groups[g].members.push(name);
      return ok();
    }
    if (cmd === 'usermod') {
      if (a.includes('--append')) W.groups[a[a.indexOf('--groups') + 1]].members.push(name);
      if (a[0] === '--gid') W.passwd[name].gid = W.groups[a[1]].gid;
      return ok();
    }
    if (cmd === 'gpasswd') { const g = W.groups[a[2]]; g.members = g.members.filter((m) => m !== a[1]); return ok(); }
    if (cmd === 'userdel') {
      const p = W.passwd[name];
      if (!p) return no('no such user', 6);
      delete W.passwd[name];
      for (const g of Object.values(W.groups)) g.members = g.members.filter((m) => m !== name);
      // userdel takes the user's own group when nobody else has it as primary.
      if (W.groups[name] && !Object.values(W.passwd).some((q) => q.gid === W.groups[name].gid)) delete W.groups[name];
      return ok();
    }
    if (cmd === 'groupdel') {
      if (Object.values(W.passwd).some((q) => q.gid === W.groups[name]?.gid)) return no('groupdel: cannot remove the primary group', 8);
      delete W.groups[name]; return ok();
    }
    return null;
  }

  sys.run = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args: [...args], opts });
    const base = path.basename(cmd);
    if (base === 'docker') return docker(args);
    if (cmd === '/usr/bin/test') return W.units['ghostfleet-relay-door']?.active && !(W.sockSlow-- > 0) ? ok() : no();
    if (cmd === 'systemctl') return systemctl(args);
    const u = users(cmd, args);
    if (u) return u;
    if (cmd === 'nft' && args[3] === 'ghostfleet_box') { if (!W.boxTable) return no('No such file or directory'); if (args[0] === 'delete') W.boxTable = false; return ok(); }
    if (cmd === 'nft') return args[0] === 'list' ? (W.nftTable ? ok('table inet ghostfleet_team {}\n') : no('No such file or directory')) : (args[0] === 'delete' ? ((W.nftTable = false), ok()) : no());
    if (cmd.endsWith('/node') && args[0] === '--version') return ok(`${W.svcNodeVersion}\n`);
    if (cmd.endsWith('/ee/ghosts-team/space/build.sh')) {
      const id = W.buildOut.trim().split('\n').pop();
      if (/^sha256:/.test(id)) W.images.set(id, { refs: new Set([`ghostfleet-space@${id}`]), labels: [] });
      // As `docker build` does: the Dockerfile's base is pulled, and stays after the build.
      const base = /^FROM\s+(\S+)/m.exec(fs.readFileSync(path.join(path.dirname(cmd), 'Dockerfile'), 'utf8'))?.[1];
      if (base && ![...W.images.values()].some((im) => im.refs.has(base))) docker(['pull', base]);
      return W.buildFails ? no('build failed', 1) : ok(W.buildOut);
    }
    if (cmd.endsWith('/ee/ghosts-team/net/firewall.sh')) { if (args[0] === 'remove') W.nftTable = false;
      if (args[0] === 'apply') {
        if (!sys.exists('/etc/ghostfleet/space-resolv.conf')) {
          if (W.noNameServer) return no('firewall.sh: this machine names no name server a space could use.\n  Nothing was changed. Write the one its spaces shall ask, and run this again:\n    mkdir -p /etc/ghostfleet && echo \'nameserver <address>\' > /etc/ghostfleet/space-resolv.conf\n  In a container it is the host\'s own.\n  And one line more.\n');
          sys.write('/etc/ghostfleet/space-resolv.conf', 'nameserver 192.0.2.53\n', 0o644);
        }
        W.nftTable = true;
      }
      return ok(); }
    if (cmd === 'sh' && /\/(ee\/ghosts-team\/host|usr\/local\/lib\/ghostfleet)\/(gvisor|disk)\.sh$/.test(args[0])) {
      if (!fs.existsSync(args[0])) return no(`sh: 0: cannot open ${args[0]}: No such file`, 2);
      const what = args[0].includes('gvisor') ? 'sandbox' : 'disk';
      if (args[1] === 'status') return W[what] && !W[`${what}Stale`] ? ok(`${what} is there\n`) : no(`${what}.sh: not set up\n`, 3);
      if (W.scriptFails === `${what} ${args[1]}`) return no(`${what}.sh: ${args[1]} failed\n`);
      W[what] = args[1] === 'install' || args[1] === 'setup';
      if (what === 'disk' && !W.disk) sys.rm('/etc/ghostfleet/disk.conf');
      // What the real one leaves on the machine: its programs, its own copy, Docker's line and a timer.
      if (what === 'sandbox') {
        const all = ['/usr/local/lib/ghostfleet/gvisor/runsc', '/usr/local/lib/ghostfleet/gvisor.sh', '/etc/systemd/system/ghostfleet-end.timer'];
        const put = (f, text) => { fs.mkdirSync(path.dirname(sys.at(f)), { recursive: true }); sys.write(f, text, 0o755); };
        for (const f of all) { if (W.sandbox) put(f, 'x\n'); else sys.rm(f); }
        put('/etc/docker/daemon.json', W.sandbox ? '{"runtimes":{"ghostfleet-space":{"path":"/usr/local/lib/ghostfleet/gvisor/runsc"}}}\n' : '{}\n');
      }
      return ok();
    }
    if (cmd === '/usr/bin/env' && args[2] === 'invite-admin') {
      calls[calls.length - 1].opts = { ...opts, envKeys: Object.keys(opts.env || {}) };
      return ok(W.inviteOut(args[3]));
    }
    return no(`fake: no answer for ${cmd} ${args.join(' ')}`, 127);
  };
  sys.which = (n) => W.bins[n] || null;
  sys.isRoot = () => W.isRoot !== false;
  sys.chown = (p, uid, gid) => { owners.set(path.posix.normalize(p), { uid, gid }); };
  sys.owner = (p) => {
    p = path.posix.normalize(p);
    return owners.get(p) || (sys.lstat(p) ? { uid: 0, gid: 0 } : null);
  };
  const rm = sys.rm;
  sys.rm = (p) => { rm(p); for (const k of [...owners.keys()]) if (k === p || k.startsWith(`${p}/`)) owners.delete(k); };
  const readText = sys.readText;
  // /usr/bin/env is gone from the line once it has started the program.
  sys.readText = (p) => (p === '/proc/4242/cmdline' ? W.relayRuns.split(' ').slice(1).join('\0') : readText(p));
  const rename = sys.rename;
  sys.rename = (a, b) => {
    rename(a, b);
    for (const [k, v] of [...owners]) if (k === a || k.startsWith(`${a}/`)) { owners.delete(k); owners.set(b + k.slice(a.length), v); }
  };
  sys.portFree = async (port) => !W.portsBusy.has(port);
  // The relay answers 404 to a plain GET (it only upgrades two paths); it is up while its unit is.
  sys.httpGet = async (url) => (url.includes(':8791/')
    ? (W.units['ghostfleet-relay']?.active && W.relayUp !== false ? { status: 404, body: '' } : { status: 0, error: 'ECONNREFUSED' })
    : W.teamUp ? { status: 200, body: '{"ok":true}' } : { status: 0, error: 'ECONNREFUSED' });
  // Caddy's answer is the one its file asks for: a page of the Team server, the relay's 404, or a
  // redirect to the present name.
  sys.httpsGet = async (host) => {
    if (W.httpsSlow-- > 0) return { status: 0, error: 'connect ECONNREFUSED 127.0.0.1:443' };
    const pem = sys.readText('/etc/ghostfleet/tls/cert.pem'), file = sys.readText('/etc/ghostfleet/Caddyfile') || '';
    const site = file.split(/^(?=\S+ \{$)/m).find((x) => x.startsWith(`${host} {`));
    if (!site) return { status: 0, error: 'no certificate for that name' };
    if (/\trespond 404\n/.test(site)) return { status: 404, body: '' };
    if (/\tredir /.test(site)) return { status: 302, body: '' };
    return { status: 200, body: '{"ok":true}', fingerprint256: pem ? new crypto.X509Certificate(pem).fingerprint256 : 'public' };
  };
  sys.sleep = async () => {};

  return {
    sys, world: W, calls, root, owners,
    ownerName(p) {
      const o = sys.owner(p);
      if (!o) return null;
      const u = Object.entries(W.passwd).find(([, q]) => q.uid === o.uid)?.[0] ?? String(o.uid);
      const g = Object.entries(W.groups).find(([, q]) => q.gid === o.gid)?.[0] ?? String(o.gid);
      return `${u}:${g}`;
    },
    mode(p) { const s = sys.lstat(p); return s ? (s.mode & 0o7777).toString(8).padStart(4, '0') : null; },
    // Every path under the root with its kind, mode and bytes: two equal snapshots are an
    // untouched tree.
    snapshot() {
      const out = {};
      const walk = (abs, rel) => {
        const st = fs.lstatSync(abs);
        const key = rel || '/';
        if (st.isDirectory()) { out[key] = `d ${(st.mode & 0o7777).toString(8)}`; for (const e of fs.readdirSync(abs).sort()) walk(path.join(abs, e), `${rel}/${e}`); }
        else if (st.isSymbolicLink()) out[key] = `l ${fs.readlinkSync(abs)}`;
        else out[key] = `f ${(st.mode & 0o7777).toString(8)} ${crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex').slice(0, 16)}`;
      };
      walk(root, '');
      return out;
    },
    cleanup() { fs.rmSync(root, { recursive: true, force: true }); },
  };
}

// main() with output captured, on a fake VM.
export async function runMain(main, vm, argv, extra = {}) {
  const lines = [];
  const errs = [];
  const n = vm.calls.length;
  const code = await main(argv, {
    sys: vm.sys, platform: vm.world.platform, ask: null, isTTY: false, nodeVersion: '22.11.0',
    out: (s) => lines.push(s), err: (s) => errs.push(s), ...extra,
  });
  return { code, out: lines.join('\n'), err: errs.join('\n'), calls: vm.calls.slice(n) };
}
