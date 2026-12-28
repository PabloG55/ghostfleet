// The install on a fake VM: every file of the layout table with its owner and mode, a dry run
// that changes nothing and runs nothing that changes anything, a re-run that is a no-op, and
// a changed answer that touches only what it changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { main } from '../cli.mjs';
import { CADDY_IMAGE, NODE_IMAGE, units } from '../lib/layout.mjs';
import { checkTrustedProxies } from '../lib/answers.mjs';
import { trustedProxies } from '../../team/server/proxy.mjs';
import { fakeVM, fixturePackage, makeCert, mutating, runMain, scratch, DOMAIN, IMAGE_ID } from './helpers/fake.mjs';

const pkg = fixturePackage(scratch('pkg'));
const certs = makeCert(scratch('cert'));
const PRIVATE = certs ? ['--domain', DOMAIN, '--https', 'private', '--cert', certs.cert, '--key', certs.key, '--admin', 'Ana'] : null;
const PUBLIC = ['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana'];
const install = (vm, args, extra) => runMain(main, vm, ['install', ...args], { pkgRoot: pkg, ...extra });
const cmdline = (c) => `${path.basename(c.cmd)} ${c.args.join(' ')}`;
const noCert = { skip: certs ? false : 'openssl could not make a test certificate' };

test('every path of the layout table, with its owner and mode (private CA)', noCert, async () => {
  const vm = fakeVM({ name: 'layout' });
  try {
    const r = await install(vm, [...PRIVATE, '--yes']);
    assert.equal(r.code, 0, r.err);
    const want = {
      '/etc/ghostfleet': ['root:root', '0755'],
      '/etc/ghostfleet/provisioner.json': ['root:ghostfleet', '0640'],
      '/etc/ghostfleet/provisioner.token': ['root:ghostfleet', '0440'],
      '/etc/ghostfleet/team.key': ['root:ghostfleet', '0440'],
      '/etc/ghostfleet/team.env': ['root:ghostfleet', '0640'],
      '/etc/ghostfleet/Caddyfile': ['root:root', '0644'],
      '/etc/ghostfleet/tls': ['root:root', '0755'],
      '/etc/ghostfleet/tls/cert.pem': ['root:root', '0644'],
      '/etc/ghostfleet/tls/key.pem': ['root:root', '0640'],
      '/var/lib/ghostfleet/team': ['ghostfleet:ghostfleet', '0700'],
      '/var/lib/ghostfleet/caddy': ['root:root', '0700'],
      '/opt/ghostfleet/releases': ['root:root', '0755'],
      '/etc/systemd/system/ghostfleet-firewall.service': ['root:root', '0644'],
      '/etc/systemd/system/ghostfleet-provisioner.service': ['root:root', '0644'],
      '/etc/systemd/system/ghostfleet-team.service': ['root:root', '0644'],
      '/etc/systemd/system/ghostfleet-caddy.service': ['root:root', '0644'],
    };
    for (const [p, [own, mode]] of Object.entries(want)) {
      assert.equal(vm.ownerName(p), own, `${p} owner`);
      assert.equal(vm.mode(p), mode, `${p} mode`);
    }
    for (const p of ['/etc/ghostfleet/provisioner.token', '/etc/ghostfleet/team.key']) {
      assert.match(vm.sys.readText(p), /^[0-9a-f]{64}\n$/, `${p} is 32 random bytes, hex`);
    }
    assert.notEqual(vm.sys.readText('/etc/ghostfleet/provisioner.token'), vm.sys.readText('/etc/ghostfleet/team.key'));

    assert.deepEqual(JSON.parse(vm.sys.readText('/etc/ghostfleet/provisioner.json')), {
      socket: '/run/ghostfleet-prov/provisioner.sock',
      tokenFile: '/etc/ghostfleet/provisioner.token',
      stateDir: '/var/lib/ghostfleet-prov',
      image: IMAGE_ID,
      docker: '/usr/bin/docker',
    });
    assert.equal(vm.sys.readText('/etc/ghostfleet/team.env'), [
      'GFW_SPACES=1', 'GFW_DATA=/var/lib/ghostfleet/team', 'GFW_PORT=8790', 'GFW_BIND=127.0.0.1',
      `GFW_HOSTS=${DOMAIN}`, `GFW_PUBLIC_ORIGIN=https://${DOMAIN}`, 'GFW_TRUST_PROXY=1',
      'GFW_PROVISIONER_SOCKET=/run/ghostfleet-prov/provisioner.sock',
      'GFW_PROVISIONER_TOKEN_FILE=/etc/ghostfleet/provisioner.token',
      'GFW_SECRET_KEY_FILE=/etc/ghostfleet/team.key', 'GFW_RETENTION_DAYS=30',
      'GHOSTFLEET_HOME=/opt/ghostfleet/current', ''].join('\n'));
    assert.equal(vm.sys.readText('/etc/ghostfleet/tls/cert.pem'), fs.readFileSync(certs.cert, 'utf8'));
    assert.equal(vm.sys.readText('/etc/ghostfleet/tls/key.pem'), fs.readFileSync(certs.key, 'utf8'));
    const caddy = vm.sys.readText('/etc/ghostfleet/Caddyfile');
    assert.match(caddy, new RegExp(`^${DOMAIN.replace(/\./g, '\\.')} \\{$`, 'm'));
    assert.match(caddy, /tls \/etc\/ghostfleet\/tls\/cert\.pem \/etc\/ghostfleet\/tls\/key\.pem/);
    assert.match(caddy, /reverse_proxy 127\.0\.0\.1:8790/);
    assert.match(caddy, /header_up X-Forwarded-For \{remote_host\}/);

    // The release: a copy of what the package ships and nothing else, read-only, and current.
    const link = vm.sys.readlink('/opt/ghostfleet/current');
    assert.match(link, /^releases\/0\.7\.0-[0-9a-f]{12}$/);
    const rel = `/opt/ghostfleet/${link}`;
    assert.equal(vm.mode(rel), '0755');
    assert.equal(vm.mode(`${rel}/ee/ghosts-team/net/firewall.sh`), '0755');
    assert.equal(vm.mode(`${rel}/ee/team/server/index.mjs`), '0644');
    assert.equal(vm.ownerName(`${rel}/ee/team/server/index.mjs`), 'root:root');
    assert.ok(vm.sys.exists(`${rel}/ee/team/web/dist/index.html`), 'the Team web was built into the release');
    assert.ok(!vm.sys.exists(`${rel}/ee/team/web/dist/stale.js`), 'a web/dist in the package is not copied');
    assert.ok(!vm.sys.exists(`${rel}/ee/team/node_modules`), 'node_modules is not copied');
    assert.ok(!vm.sys.exists(`${rel}/test`), 'what `files` does not name is not copied');

    // The users: ghostfleet-prov is the one in docker; ghostfleet is not.
    assert.equal(vm.world.passwd['ghostfleet-prov'].gid, vm.world.groups.ghostfleet.gid);
    assert.deepEqual(vm.world.groups.docker.members, ['ghostfleet-prov']);
    assert.equal(vm.world.passwd.ghostfleet.gid, vm.world.groups.ghostfleet.gid);

    // Every service enabled and running, and Caddy's volume labelled.
    for (const s of ['ghostfleet-firewall', 'ghostfleet-provisioner', 'ghostfleet-team', 'ghostfleet-caddy']) {
      assert.deepEqual([vm.world.units[s].enabled, vm.world.units[s].active], [true, true], s);
    }
    assert.deepEqual(vm.world.volumes.get('ghostfleet-caddy-data'), ['ghostfleet.team=1']);
    // ...and bound to the directory above, the one a uid 0 with no DAC_OVERRIDE can write.
    assert.deepEqual(vm.world.volumeOpts.get('ghostfleet-caddy-data'), { type: 'none', o: 'bind', device: '/var/lib/ghostfleet/caddy' });
    // The node image was only for the web build: pulled for it and removed after it.
    assert.ok(![...vm.world.images.values()].some((i) => i.refs.has(NODE_IMAGE)));
    assert.ok([...vm.world.images.values()].some((i) => i.refs.has(CADDY_IMAGE)));
  } finally { vm.cleanup(); }
});

test('the units carry the hardening, users and paths of the contract', noCert, async () => {
  const vm = fakeVM({ name: 'units' });
  try {
    assert.equal((await install(vm, [...PRIVATE, '--yes'])).code, 0);
    const u = (s) => vm.sys.readText(`/etc/systemd/system/${s}.service`);
    const lines = (s) => new Set(u(s).split('\n'));
    for (const s of ['ghostfleet-firewall', 'ghostfleet-provisioner', 'ghostfleet-team', 'ghostfleet-caddy']) {
      for (const l of ['NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes', 'UMask=0077', 'WantedBy=multi-user.target']) {
        assert.ok(lines(s).has(l), `${s}: ${l}`);
      }
      assert.match(u(s), /^RestrictAddressFamilies=/m, `${s} restricts address families`);
    }
    for (const s of ['ghostfleet-provisioner', 'ghostfleet-team']) assert.ok(lines(s).has('CapabilityBoundingSet='), `${s}: empty bounding set`);

    const fw = lines('ghostfleet-firewall');
    for (const l of ['Type=oneshot', 'RemainAfterExit=yes', 'ExecStart=/opt/ghostfleet/current/ee/ghosts-team/net/firewall.sh apply',
      'Before=docker.service ghostfleet-provisioner.service']) assert.ok(fw.has(l), `firewall: ${l}`);
    assert.ok(!/^User=/m.test(u('ghostfleet-firewall')), 'the firewall runs as root');

    const pv = lines('ghostfleet-provisioner');
    for (const l of ['User=ghostfleet-prov', 'Group=ghostfleet', 'SupplementaryGroups=docker', 'RuntimeDirectory=ghostfleet-prov',
      'RuntimeDirectoryMode=0750', 'StateDirectory=ghostfleet-prov', 'StateDirectoryMode=0700',
      'Requires=docker.service ghostfleet-firewall.service',
      // To the spaces' gates and to nothing else: not to this machine's own loopback either.
      'RestrictAddressFamilies=AF_UNIX AF_INET', 'IPAddressDeny=any', 'IPAddressAllow=10.213.0.0/16',
      'ExecStart=/usr/bin/env node /opt/ghostfleet/current/ee/ghosts-team/provisioner/provisioner.mjs --config /etc/ghostfleet/provisioner.json']) assert.ok(pv.has(l), `provisioner: ${l}`);

    const tm = lines('ghostfleet-team');
    for (const l of ['User=ghostfleet', 'Group=ghostfleet', 'EnvironmentFile=/etc/ghostfleet/team.env', 'StateDirectory=ghostfleet/team',
      'After=network.target ghostfleet-provisioner.service', 'ExecStart=/usr/bin/env node /opt/ghostfleet/current/ee/team/server/index.mjs']) assert.ok(tm.has(l), `team: ${l}`);
    assert.doesNotMatch(u('ghostfleet-team'), /SupplementaryGroups=docker/);

    const cd = u('ghostfleet-caddy');
    assert.match(cd, /^After=docker\.service ghostfleet-team\.service$/m);
    const run = cd.slice(cd.indexOf('ExecStart='), cd.indexOf('ExecStop=')).replace(/\\\n\s*/g, '');
    for (const f of ['--network host', '--read-only', '--cap-drop ALL --cap-add NET_BIND_SERVICE', '--security-opt no-new-privileges:true',
      '--label ghostfleet.team=1', '--mount type=volume,src=ghostfleet-caddy-data,dst=/data,volume-nocopy',
      '--mount type=bind,src=/etc/ghostfleet/Caddyfile,dst=/etc/caddy/Caddyfile,readonly',
      '--mount type=bind,src=/etc/ghostfleet/tls,dst=/etc/ghostfleet/tls,readonly']) assert.ok(run.includes(f), `caddy: ${f}`);
    assert.match(run, /caddy:2@sha256:[0-9a-f]{64}\s*$/, 'caddy is pinned by digest');
    assert.doesNotMatch(run, /docker\.sock|--privileged|--cap-add (?!NET_BIND_SERVICE)/);
  } finally { vm.cleanup(); }
});

test('when the memory runs out the machine\'s own services are the last to be ended, Caddy itself too', (t) => {
  const all = units({ docker: '/usr/bin/docker', https: 'private', relay: true, hosted: true });
  const has = Object.entries(all).filter(([, u]) => u.split('\n').includes('OOMScoreAdjust=-500')).map(([k]) => k);
  // The firewall's is a command that has long ended.
  assert.deepEqual(has.sort(), Object.keys(all).filter((k) => k !== 'ghostfleet-firewall').sort());
  // As a flag of `docker run` it would keep Caddy from starting on a machine that may not lower it.
  assert.doesNotMatch(all['ghostfleet-caddy'], /--oom/);

  // Caddy's own process is not the unit's, so a command after the start lowers it. That command, run.
  const line = all['ghostfleet-caddy'].split('\n').find((l) => l.startsWith('ExecStartPost='));
  const m = /^ExecStartPost=-\+\/bin\/sh -c '([^']+)'$/.exec(line); assert.ok(m, `as root, and no reason not to start: ${line}`);
  assert.doesNotMatch(m[1].replaceAll('$$', ''), /[$%\\]/, 'systemd would read these itself');
  const d = scratch('caddy-last'), at = (f) => path.join(d, f); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const exe = (f, body) => fs.writeFileSync(at(f), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  exe('timeout', 'shift; exec "$@"'); exe('sleep', 'exit 0');
  // Not there at first, then there without a process, then with one.
  exe('docker', `n=$(cat ${at('n')}); echo $((n + 1)) > ${at('n')}\ncase $n in 0) exit 1 ;; 1|2) echo 0 ;; *) echo ${'${PID:-0}'} ;; esac`);
  fs.mkdirSync(at('proc/4242'), { recursive: true });
  const run = (env) => { fs.writeFileSync(at('n'), '0'); return spawnSync('/bin/sh', ['-c', m[1].replaceAll('$$', '$').replace('/usr/bin/docker', at('docker')).replace('/proc/', `${at('proc')}/`)],
    { env: { PATH: `${d}:/usr/bin:/bin`, ...env }, encoding: 'utf8', timeout: 20000 }).status; };
  assert.equal(run({ PID: '4242' }), 0); assert.equal(fs.readFileSync(at('proc/4242/oom_score_adj'), 'utf8'), '-500\n');
  assert.equal(fs.readFileSync(at('n'), 'utf8'), '4\n', 'once it is done it asks no more');
  // Where it may not be written, one try is all: the start of the page is not held up by it.
  assert.notEqual(run({ PID: '4343' }), 0); assert.equal(fs.readFileSync(at('n'), 'utf8'), '4\n');
  assert.equal(run({}), 1, 'a Caddy that never comes: it ends by itself'); assert.equal(fs.readFileSync(at('n'), 'utf8'), '50\n');
});

test('a dry run prints every step with its content, and changes and runs nothing', noCert, async () => {
  const vm = fakeVM({ name: 'dry' });
  try {
    const before = vm.snapshot();
    const users = JSON.stringify(vm.world.passwd);
    const r = await install(vm, [...PRIVATE, '--dry-run']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(vm.snapshot(), before, 'the tree is unchanged');
    assert.deepEqual(mutating(r.calls).map(cmdline), [], 'no command that changes anything ran');
    assert.equal(JSON.stringify(vm.world.passwd), users);
    assert.equal(vm.world.images.size, 0, 'nothing was pulled or built');
    assert.match(r.out, /Dry run: nothing was changed\./);
    // It printed the content of what it would write, with modes and owners, and the commands.
    assert.match(r.out, /\/etc\/ghostfleet\/team\.env {3}root:ghostfleet 0640/);
    assert.match(r.out, /│ GFW_PUBLIC_ORIGIN=https:\/\/ghosts\.acme\.example/);
    assert.match(r.out, /│ ExecStart=\/usr\/bin\/env node \/opt\/ghostfleet\/current\/ee\/team\/server\/index\.mjs/);
    assert.match(r.out, /\$ useradd --system --gid ghostfleet --groups docker .* ghostfleet-prov/);
    assert.match(r.out, /\$ \/usr\/bin\/docker create --name ghostfleet-web-build .*node:22-bookworm-slim@sha256:[0-9a-f]{64}/);
    assert.match(r.out, /\$ \/opt\/ghostfleet\/releases\/0\.7\.0-[0-9a-f]{12}\/ee\/ghosts-team\/space\/build\.sh/);
    assert.match(r.out, /\$ systemctl start ghostfleet-caddy\.service/);
    // ...but never a secret, which does not exist yet, or the private key.
    assert.match(r.out, /\/etc\/ghostfleet\/team\.key .*\n.*32 random bytes, hex, made now, not shown/);
    assert.ok(!r.out.includes(fs.readFileSync(certs.key, 'utf8').split('\n')[1]), 'the private key is not printed');
  } finally { vm.cleanup(); }
});

test('a second run with the same answers (no flags at all) changes nothing, and says so', noCert, async () => {
  const vm = fakeVM({ name: 'again' });
  try {
    const first = await install(vm, [...PRIVATE, '--yes']);
    assert.equal(first.code, 0, first.err);
    const before = vm.snapshot();
    const token = vm.sys.readText('/etc/ghostfleet/provisioner.token');
    const again = await install(vm, []);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /Nothing to change: everything is already as these answers ask\./);
    assert.deepEqual(mutating(again.calls).map(cmdline), []);
    assert.deepEqual(vm.snapshot(), before);
    assert.equal(vm.sys.readText('/etc/ghostfleet/provisioner.token'), token);
    // ...and the same answers given again as flags are the same install.
    const flags = await install(vm, [...PRIVATE, '--yes']);
    assert.match(flags.out, /Nothing to change/);
    assert.deepEqual(mutating(flags.calls).map(cmdline), []);
  } finally { vm.cleanup(); }
});

test('the first admin\'s invite is printed once, at the end, and never again', async () => {
  const vm = fakeVM({ name: 'invite' });
  try {
    const r = await install(vm, [...PUBLIC, '--yes']);
    assert.equal(r.code, 0, r.err);
    const link = /https:\/\/ghosts\.acme\.example\/join#\S+/.exec(r.out)?.[0];
    assert.ok(link, r.out);
    assert.ok(r.out.trimEnd().endsWith(`https://${DOMAIN}/`) && r.out.lastIndexOf(link) > r.out.indexOf('Checking it answers'));
    const inv = r.calls.find((c) => c.args.includes('invite-admin'));
    assert.deepEqual(inv.args, ['node', '/opt/ghostfleet/current/ee/team/server/admin-cli.mjs', 'invite-admin', 'Ana']);
    assert.equal(inv.opts.uid, vm.world.passwd.ghostfleet.uid, 'run as the Team server\'s user');
    assert.ok(inv.opts.envKeys.includes('GFW_DATA') && inv.opts.envKeys.includes('GFW_PUBLIC_ORIGIN'), 'with team.env');
    assert.ok(!vm.sys.readText('/etc/ghostfleet/install.json').includes('join#'), 'the link is not written down');
    const again = await install(vm, []);
    assert.doesNotMatch(again.out, /join#/);
    assert.ok(!again.calls.some((c) => c.args.includes('invite-admin')));
  } finally { vm.cleanup(); }
});

test('a different domain changes team.env and the Caddyfile and restarts those two, nothing else', async () => {
  const vm = fakeVM({ name: 'domain' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    const keep = ['/etc/ghostfleet/provisioner.token', '/etc/ghostfleet/team.key', '/etc/ghostfleet/provisioner.json'].map((p) => vm.sys.readText(p));
    const r = await install(vm, ['--domain', 'people.acme.example', '--yes']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(mutating(r.calls).map(cmdline).filter((c) => !c.includes('invite-admin')),
      ['systemctl restart ghostfleet-team.service', 'systemctl restart ghostfleet-caddy.service']);
    assert.match(r.out, /~ \/etc\/ghostfleet\/team\.env .*\(content\)/);
    assert.match(r.out, /~ \/etc\/ghostfleet\/Caddyfile .*\(content\)/);
    assert.match(vm.sys.readText('/etc/ghostfleet/team.env'), /^GFW_HOSTS=people\.acme\.example$/m);
    assert.deepEqual(['/etc/ghostfleet/provisioner.token', '/etc/ghostfleet/team.key', '/etc/ghostfleet/provisioner.json'].map((p) => vm.sys.readText(p)), keep);
    assert.equal(JSON.parse(vm.sys.readText('/etc/ghostfleet/install.json')).domain, 'people.acme.example');
  } finally { vm.cleanup(); }
});

test('--trusted-proxies names the proxies in front: team.env and the Caddyfile only, kept on a re-run, and none takes it out', async () => {
  const vm = fakeVM({ name: 'proxies' });
  const files = () => ['/etc/ghostfleet/team.env', '/etc/ghostfleet/Caddyfile', '/etc/ghostfleet/install.json'].map((p) => vm.sys.readText(p));
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    const before = files();
    assert.doesNotMatch(before[0], /GFW_TRUSTED_PROXIES/, 'the default names no proxy');
    assert.doesNotMatch(before[1], /trusted_proxies/);
    assert.match(before[1], /header_up X-Forwarded-For \{remote_host\}/, 'and Caddy replaces whatever a client wrote');
    assert.ok(!('trustedProxies' in JSON.parse(before[2])), 'nor is anything saved for it, so an older install.json reads the same');

    const r = await install(vm, ['--trusted-proxies', '192.0.2.0/24, 2001:db8::7', '--yes']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(mutating(r.calls).map(cmdline), ['systemctl restart ghostfleet-team.service', 'systemctl restart ghostfleet-caddy.service']);
    assert.match(r.out, /proxies in front, trusted for the sign-in limits: 192\.0\.2\.0\/24, 2001:db8::7/);
    const [env, caddy, saved] = files();
    assert.match(env, /^GFW_TRUST_PROXY=1$/m);
    assert.match(env, /^GFW_TRUSTED_PROXIES=192\.0\.2\.0\/24,2001:db8::7$/m);
    assert.match(caddy, /^\t\ttrusted_proxies static 192\.0\.2\.0\/24 2001:db8::7$/m);
    assert.doesNotMatch(caddy, /header_up/, 'from a listed proxy Caddy keeps its header and appends; from anyone else it replaces');
    assert.equal(JSON.parse(saved).trustedProxies, '192.0.2.0/24,2001:db8::7');

    const again = await install(vm, []);
    assert.match(again.out, /Nothing to change/, 'a re-run with no flags keeps the list');
    assert.deepEqual(files(), [env, caddy, saved]);

    const none = await install(vm, ['--trusted-proxies', 'none', '--yes']);
    assert.equal(none.code, 0, none.err);
    assert.deepEqual(files(), before, '"none" puts all three back as they were, byte for byte');
  } finally { vm.cleanup(); }
});

test('the installer and the Team server accept and refuse the same trusted-proxy lists', () => {
  const lists = ['192.0.2.10', '192.0.2.0/24', '10.0.0.0/8,192.0.2.10', ' 10.0.0.1 ,  fd00::/8 ', '2001:db8::/32', '::ffff:192.0.2.1',
    '192.0.2.0/32', '2001:db8::/128', '10.0.0.0/33', '2001:db8::/129', '10.0.0.0/', '10.0.0.0/8/1', '10.0.0.0/-1', '10.0.0.0/08x',
    '0.0.0.0/0', '::/0', 'lb.acme.example', '10.0.0.1;x', '10.0.0.1\nGFW_BIND=0.0.0.0', '10.0.0.0/8 }', '300.1.1.1', '10.0.0.0/8,,'];
  const server = (l) => { try { return trustedProxies(l).items.join(','); } catch { return 'refused'; } };
  const installer = (l) => { const r = checkTrustedProxies(l); return r.error ? 'refused' : r.value; };
  assert.deepEqual(lists.map(installer), lists.map(server));
  assert.ok(lists.map(server).filter((v) => v === 'refused').length >= 10, 'and the table does hold lists both refuse');
});

test('public → private adds the certificate and restarts Caddy only; private → public takes it out', noCert, async () => {
  const vm = fakeVM({ name: 'https' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    const r = await install(vm, ['--https', 'private', '--cert', certs.cert, '--key', certs.key, '--yes']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(mutating(r.calls).map(cmdline), ['systemctl daemon-reload', 'systemctl restart ghostfleet-caddy.service']);
    assert.ok(vm.sys.exists('/etc/ghostfleet/tls/key.pem'));
    const back = await install(vm, ['--https', 'public', '--yes']);
    assert.equal(back.code, 0, back.err);
    assert.ok(!vm.sys.exists('/etc/ghostfleet/tls'), 'the certificate, key and their directory are gone');
    assert.deepEqual(mutating(back.calls).map(cmdline), ['systemctl daemon-reload', 'systemctl restart ghostfleet-caddy.service']);
  } finally { vm.cleanup(); }
});

test('a new package is a new release: built, switched to, restarted; the secrets and the data stay', async () => {
  const vm = fakeVM({ name: 'upgrade' });
  const pkg2 = fixturePackage(scratch('pkg2'), { version: '0.8.0' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    const keep = ['/etc/ghostfleet/provisioner.token', '/etc/ghostfleet/team.key'].map((p) => vm.sys.readText(p));
    fs.writeFileSync(vm.sys.at('/var/lib/ghostfleet/team/users.json'), '{"people":1}');
    const old = vm.sys.readlink('/opt/ghostfleet/current');
    const r = await runMain(main, vm, ['install', '--yes'], { pkgRoot: pkg2 });
    assert.equal(r.code, 0, r.err);
    const now = vm.sys.readlink('/opt/ghostfleet/current');
    assert.match(now, /^releases\/0\.8\.0-/);
    assert.ok(vm.sys.exists(`/opt/ghostfleet/${old}`), 'the release before is kept, to go back to');
    assert.deepEqual(['/etc/ghostfleet/provisioner.token', '/etc/ghostfleet/team.key'].map((p) => vm.sys.readText(p)), keep);
    assert.equal(vm.sys.readText('/var/lib/ghostfleet/team/users.json'), '{"people":1}');
    const m = mutating(r.calls).map(cmdline);
    for (const s of ['ghostfleet-firewall', 'ghostfleet-provisioner', 'ghostfleet-team']) assert.ok(m.includes(`systemctl restart ${s}.service`), s);
    assert.ok(!m.includes('systemctl restart ghostfleet-caddy.service'), 'Caddy does not run from the release');
    assert.ok(!m.some((c) => c.startsWith('useradd')));
    // A run with nothing to change leaves it there too, and not only the run that made it the one before.
    for (const r of ['0.6.0-half.partial', '0.5.0-older']) fs.mkdirSync(vm.sys.at(`/opt/ghostfleet/releases/${r}`));
    fs.utimesSync(vm.sys.at('/opt/ghostfleet/releases/0.5.0-older'), 1, 1);
    const twice = await runMain(main, vm, ['install', '--yes'], { pkgRoot: pkg2 });
    assert.equal(twice.code, 0, twice.err); assert.deepEqual(vm.sys.readdir('/opt/ghostfleet/releases').map((r) => `releases/${r}`).sort(), [old, now].sort());
    assert.match((await runMain(main, vm, ['install'], { pkgRoot: pkg2 })).out, /Nothing to change/);
    // A third release prunes the oldest.
    const pkg3 = fixturePackage(scratch('pkg3'), { version: '0.9.0' });
    assert.equal((await runMain(main, vm, ['install', '--yes'], { pkgRoot: pkg3 })).code, 0);
    assert.ok(!vm.sys.exists(`/opt/ghostfleet/${old}`), 'the oldest release goes');
    assert.ok(vm.sys.exists(`/opt/ghostfleet/${now}`));
  } finally { vm.cleanup(); }
});

test('a space image that went missing is built again, and only that follows', async () => {
  const vm = fakeVM({ name: 'image' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    vm.world.images.delete(IMAGE_ID);
    const r = await install(vm, ['--yes']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(mutating(r.calls).map(cmdline), ['build.sh ', 'systemctl restart ghostfleet-provisioner.service']);
    assert.match(r.out, /is not in Docker/);
  } finally { vm.cleanup(); }
});

test('build.sh that does not end with an image id stops the install before the switch', async () => {
  const vm = fakeVM({ name: 'badbuild' });
  vm.world.buildOut = 'built it\nall done\n';
  try {
    const r = await install(vm, [...PUBLIC, '--yes']);
    assert.equal(r.code, 1);
    assert.match(r.err, /last line is not an image id/);
    assert.equal(vm.sys.readlink('/opt/ghostfleet/current'), null, 'current was not switched');
    assert.ok(!vm.sys.exists('/etc/ghostfleet/provisioner.json'));
    // Fixed, the next run carries on: the release is there, so only the image is built.
    vm.world.buildOut = `ok\n${IMAGE_ID}\n`;
    const r2 = await install(vm, ['--yes', ...PUBLIC]);
    assert.equal(r2.code, 0, r2.err);
    assert.ok(!mutating(r2.calls).some((c) => c.args[0] === 'create'), 'the web is not built again');
  } finally { vm.cleanup(); }
});

test('answers that cannot be written safely are refused before anything happens', noCert, async () => {
  const vm = fakeVM({ name: 'answers' });
  try {
    const before = vm.snapshot();
    const bad = [
      [['--domain', 'https://ghosts.acme.example', '--https', 'public', '--admin', 'Ana'], /not a host name/],
      [['--domain', 'ghosts.acme.example:8443', '--https', 'public', '--admin', 'Ana'], /not a host name/],
      [['--domain', 'ghosts.acme.example\nGFW_BIND=0.0.0.0', '--https', 'public', '--admin', 'Ana'], /not a host name/],
      [['--domain', DOMAIN, '--https', 'tls', '--admin', 'Ana'], /public or private/],
      [['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana\u0000x'], /not a name/],
      [['--domain', DOMAIN, '--https', 'private', '--admin', 'Ana'], /needs --cert <file> and --key <file>/],
      [['--domain', 'other.acme.example', '--https', 'private', '--cert', certs.cert, '--key', certs.key, '--admin', 'Ana'], /not for other\.acme\.example/],
      [['--domain', DOMAIN, '--https', 'public'], /--admin is needed/],
      [['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--trusted-proxies', '10.0.0.1\nGFW_BIND=0.0.0.0'], /not an address or a CIDR/],
      [['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--trusted-proxies', '10.0.0.0/8 }\nimport x'], /not an address or a CIDR/],
      [['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--trusted-proxies', 'lb.acme.example'], /not an address or a CIDR/],
      [['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--trusted-proxies', '10.0.0.0/33'], /no prefix length/],
      [['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--trusted-proxies', '::/0'], /trusts every address/],
    ];
    const other = makeCert(scratch('cert2'));
    bad.push([['--domain', DOMAIN, '--https', 'private', '--cert', certs.cert, '--key', other.key, '--admin', 'Ana'], /not the certificate's key/]);
    for (const [args, re] of bad) {
      const r = await install(vm, [...args, '--yes']);
      assert.equal(r.code, 2, `${args.join(' ')}: ${r.out}`);
      assert.match(r.err, re);
    }
    assert.deepEqual(vm.snapshot(), before);
  } finally { vm.cleanup(); }
});

test('a ghostfleet-caddy-data volume that keeps its data elsewhere stops it, and is left alone', async () => {
  const vm = fakeVM({ name: 'foreign-volume' });
  try {
    vm.world.volumes.set('ghostfleet-caddy-data', []);   // a plain volume, in Docker's own store
    const before = vm.snapshot();
    const r = await install(vm, [...PUBLIC, '--yes']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /ghostfleet-caddy-data is already here.*\/var\/lib\/ghostfleet\/caddy.*docker volume rm ghostfleet-caddy-data/s);
    assert.match(r.err, /Nothing was changed/);
    assert.deepEqual(mutating(vm.calls), []);
    assert.deepEqual(vm.snapshot(), before);
    assert.ok(vm.world.volumes.has('ghostfleet-caddy-data'));
  } finally { vm.cleanup(); }
});

test('a port another program holds stops it; its own Caddy holding 443 does not', async () => {
  const vm = fakeVM({ name: 'ports' });
  try {
    vm.world.portsBusy.add(443);
    const before = vm.snapshot();
    const r = await install(vm, [...PUBLIC, '--yes']);
    assert.equal(r.code, 1);
    assert.match(r.err, /Port 443 is taken by another program/);
    assert.deepEqual(vm.snapshot(), before);
    vm.world.portsBusy.clear();
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    vm.world.portsBusy.add(443).add(80).add(8790);
    const again = await install(vm, []);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /Nothing to change/);
  } finally { vm.cleanup(); }
});

test('not root: it asks sudo to run it again, and does nothing itself', async () => {
  const vm = fakeVM({ name: 'sudo' });
  vm.world.isRoot = false;
  try {
    let asked = null;
    const r = await runMain(main, vm, ['install', '--dry-run'], { sudoAgain: (argv) => { asked = argv; return 0; } });
    assert.equal(r.code, 0);
    assert.deepEqual(asked, ['install', '--dry-run']);
    assert.equal(r.calls.length, 0);
  } finally { vm.cleanup(); }
});

test('without a terminal and without --yes it does not proceed', async () => {
  const vm = fakeVM({ name: 'noyes' });
  try {
    const before = vm.snapshot();
    const r = await install(vm, PUBLIC);
    assert.equal(r.code, 1);
    assert.match(r.err, /pass --yes/);
    assert.deepEqual(vm.snapshot(), before);
    assert.deepEqual(mutating(r.calls), []);
    // And "no", or just Enter, is no.
    for (const answer of ['', 'n', 'nope']) {
      const r2 = await install(vm, PUBLIC, { ask: async () => answer });
      assert.equal(r2.code, 1);
      assert.match(r2.out, /Nothing was changed/);
    }
    assert.deepEqual(vm.snapshot(), before);
  } finally { vm.cleanup(); }
});

test('nothing it runs pipes a download into a shell, and the Team web build mounts no host path', noCert, async () => {
  const vm = fakeVM({ name: 'nopipe' });
  try {
    const r = await install(vm, [...PRIVATE, '--yes']);
    for (const c of r.calls) {
      const line = `${c.cmd} ${c.args.join(' ')}`;
      assert.doesNotMatch(line, /curl[^|]*\|\s*(sudo\s+)?(ba)?sh\b/, line);
    }
    const create = r.calls.find((c) => c.args[0] === 'create');
    assert.ok(create.args.includes(NODE_IMAGE));
    assert.ok(!create.args.some((a) => a === '-v' || a === '--volume' || /type=bind/.test(a)), create.args.join(' '));
  } finally { vm.cleanup(); }
});

test('the spaces\' addresses moved by hand stay moved, and the provisioner may reach those and no others', async () => {
  const vm = fakeVM({ name: 'subnets' }), CFG = '/etc/ghostfleet/provisioner.json';
  const cfg = () => JSON.parse(vm.sys.readText(CFG)), move = (subnets) => vm.sys.write(CFG, JSON.stringify({ ...cfg(), subnets }, null, 2) + '\n', 0o640);
  const may = () => vm.sys.readText('/etc/systemd/system/ghostfleet-provisioner.service').split('\n').filter((l) => /^(IPAddress|RestrictAddress)/.test(l));
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    assert.equal('subnets' in cfg(), false); assert.deepEqual(may(), ['RestrictAddressFamilies=AF_UNIX AF_INET', 'IPAddressDeny=any', 'IPAddressAllow=10.213.0.0/16']);
    move('10.77.0.0/16');
    const r = await install(vm, ['--yes']);
    assert.equal(r.code, 0, r.err); assert.equal(cfg().subnets, '10.77.0.0/16');
    assert.deepEqual(may(), ['RestrictAddressFamilies=AF_UNIX AF_INET', 'IPAddressDeny=any', 'IPAddressAllow=10.77.0.0/16']);
    assert.ok(mutating(r.calls).map(cmdline).includes('systemctl restart ghostfleet-provisioner.service'));
    assert.match((await install(vm, [])).out, /Nothing to change/);
    // One that the provisioner itself would refuse is no line for the kernel either.
    for (const bad of ['0.0.0.0/0', '10.77.0.0/16 127.0.0.0/8', '8.8.0.0/16']) {
      move(bad);
      const before = vm.snapshot(), no = await install(vm, ['--yes']);
      assert.notEqual(no.code, 0, bad); assert.match(no.err, /'subnets' is not a private \/16/); assert.deepEqual([mutating(no.calls), vm.snapshot()], [[], before], bad);
    }
  } finally { vm.cleanup(); }
});

test('provisioner.json names the image by its bare id; a name@id one from before is rewritten', async () => {
  const vm = fakeVM({ name: 'bareid' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    assert.equal(JSON.parse(vm.sys.readText('/etc/ghostfleet/provisioner.json')).image, IMAGE_ID);
    const cfg = JSON.parse(vm.sys.readText('/etc/ghostfleet/provisioner.json'));
    vm.sys.write('/etc/ghostfleet/provisioner.json', JSON.stringify({ ...cfg, image: `ghostfleet-space@${IMAGE_ID}` }, null, 2) + '\n', 0o640);
    const r = await install(vm, ['--yes']);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(vm.sys.readText('/etc/ghostfleet/provisioner.json')).image, IMAGE_ID);
    assert.deepEqual(mutating(r.calls).map(cmdline), ['systemctl restart ghostfleet-provisioner.service'], 'the image is still there: not rebuilt');
  } finally { vm.cleanup(); }
});

test('a secret whose mode or owner drifted is put right and keeps its value', async () => {
  const vm = fakeVM({ name: 'drift' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    const token = vm.sys.readText('/etc/ghostfleet/provisioner.token');
    const key = vm.sys.readText('/etc/ghostfleet/team.key');
    vm.sys.chmod('/etc/ghostfleet/provisioner.token', 0o644);
    vm.sys.chown('/etc/ghostfleet/team.key', 0, 0);
    const r = await install(vm, ['--yes']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /provisioner\.token .*\(mode 0644 → 0440\)/);
    assert.equal(vm.mode('/etc/ghostfleet/provisioner.token'), '0440');
    assert.equal(vm.ownerName('/etc/ghostfleet/team.key'), 'root:ghostfleet');
    assert.equal(vm.sys.readText('/etc/ghostfleet/provisioner.token'), token);
    assert.equal(vm.sys.readText('/etc/ghostfleet/team.key'), key);
  } finally { vm.cleanup(); }
});
