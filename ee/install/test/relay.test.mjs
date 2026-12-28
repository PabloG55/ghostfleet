// install --relay on a fake VM (docs/relay.md §4): its own user in no group of the install's,
// its own unit held to loopback, the Caddy route that strips a browser's credentials, and
// --no-relay putting the Caddyfile back byte for byte while the list of machines stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { main } from '../cli.mjs';
import { fakeVM, fixturePackage, mutating, runMain, scratch, DOMAIN } from './helpers/fake.mjs';

const pkg = fixturePackage(scratch('pkg-relay'));
const PUBLIC = ['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana'];
const install = (vm, args, extra) => runMain(main, vm, ['install', ...args], { pkgRoot: pkg, ...extra });
const cmdline = (c) => `${path.basename(c.cmd)} ${c.args.join(' ')}`;
const UNIT = '/etc/systemd/system/ghostfleet-relay.service';
const ENV = '/etc/ghostfleet/relay.env';
const DATA = '/var/lib/ghostfleet/relay';
const CADDY = '/etc/ghostfleet/Caddyfile';
const saved = (vm) => JSON.parse(vm.sys.readText('/etc/ghostfleet/install.json'));
// The Caddyfile every install without the relay has written since before the relay existed.
// Pinned as text: "the same as an install without --relay" alone would pass if that changed too.
const PLAIN = `# Written by \`npx ghostfleet-cli install\`; a re-run rewrites it.
{
\tadmin off
\tpersist_config off
}

${DOMAIN} {
\treverse_proxy 127.0.0.1:8790 {
\t\theader_up X-Forwarded-For {remote_host}
\t}
}
`;

test('--relay on an install: its user, data, settings and unit, the route, and only Caddy restarted besides it', async () => {
  const vm = fakeVM({ name: 'relay-on' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    assert.equal(vm.sys.exists(UNIT), false, 'without --relay there is no relay');
    assert.ok(!('relay' in saved(vm)), 'and nothing is saved for it, so an older install.json reads the same');

    const r = await install(vm, ['--relay', '--yes']);
    assert.equal(r.code, 0, r.err);
    const calls = mutating(r.calls).map(cmdline).filter((c) => !c.includes('invite-admin'));
    assert.ok(calls.some((c) => /^useradd --system --user-group .* ghostfleet-relay$/.test(c)), calls.join('\n'));
    assert.ok(!calls.some((c) => /useradd .*--groups/.test(c) && c.endsWith('ghostfleet-relay')), 'it is put in no other group');
    for (const c of ['systemctl enable ghostfleet-relay.service', 'systemctl restart ghostfleet-caddy.service']) assert.ok(calls.includes(c), c);
    assert.ok(calls.includes('systemctl start ghostfleet-relay.service') || calls.includes('systemctl restart ghostfleet-relay.service'), calls.join('\n'));
    for (const s of ['ghostfleet-team', 'ghostfleet-provisioner', 'ghostfleet-firewall']) {
      assert.ok(!calls.some((c) => c.includes(`${s}.service`) && /restart|stop|start/.test(c)), `${s} is left running as it was`);
    }

    assert.equal(vm.ownerName(DATA), 'ghostfleet-relay:ghostfleet-relay');
    assert.equal(vm.mode(DATA), '0700');
    assert.equal(vm.ownerName(ENV), 'root:root');
    assert.equal(vm.mode(ENV), '0644');
    assert.equal(vm.sys.readText(ENV), [`GFR_URL=https://${DOMAIN}/relay`, `GFR_DATA=${DATA}`, 'GFR_PORT=8791',
      'GFR_BIND=127.0.0.1', 'GFR_TRUST_PROXY=1', ''].join('\n'));
    assert.equal(vm.world.passwd['ghostfleet-relay'].home, DATA);
    assert.deepEqual(Object.entries(vm.world.groups).filter(([, g]) => g.members.includes('ghostfleet-relay')).map(([n]) => n), [],
      'not in ghostfleet (the token and the Team key) and not in docker');

    const unit = new Set(vm.sys.readText(UNIT).split('\n'));
    for (const l of ['User=ghostfleet-relay', 'Group=ghostfleet-relay', `EnvironmentFile=${ENV}`, 'StateDirectory=ghostfleet/relay',
      'ExecStart=/usr/bin/env node /opt/ghostfleet/current/ee/relay/server.mjs', 'Before=ghostfleet-caddy.service',
      'NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes', 'CapabilityBoundingSet=',
      'IPAddressDeny=any', 'IPAddressAllow=localhost', 'RestrictAddressFamilies=AF_INET AF_INET6', 'MemoryMax=256M', 'TasksMax=64',
      `ReadWritePaths=${DATA}`, 'WantedBy=multi-user.target']) assert.ok(unit.has(l), `relay unit: ${l}`);
    assert.doesNotMatch(vm.sys.readText(UNIT), /SupplementaryGroups|AF_UNIX|AF_NETLINK/);
    assert.equal(vm.sys.readText(UNIT).match(/^RestrictAddressFamilies=/gm).length, 1, 'one address-family line, so no later one widens it');

    const caddy = vm.sys.readText(CADDY);
    assert.match(caddy, /\thandle \/relay\/v1\/\* \{\n\t\treverse_proxy 127\.0\.0\.1:8791 \{\n\t\t\theader_up -Cookie\n\t\t\theader_up -Authorization\n\t\t\theader_up X-Forwarded-For \{remote_host\}\n\t\t\}\n\t\}\n/);
    assert.match(caddy, /\thandle \{\n\t\treverse_proxy 127\.0\.0\.1:8790 \{\n\t\t\theader_up X-Forwarded-For \{remote_host\}\n/);
    assert.ok(caddy.indexOf('handle /relay/v1/*') < caddy.indexOf('handle {'), 'the relay route is tried first');

    assert.equal(saved(vm).relay, true);
    assert.match(r.out, /relay: {2}https:\/\/ghosts\.acme\.example\/relay/);
    assert.match(r.out, /✓ the relay answers on 127\.0\.0\.1:8791/);
    assert.match(r.out, /sudo -u ghostfleet-relay env GFR_DATA=\/var\/lib\/ghostfleet\/relay node \/opt\/ghostfleet\/current\/ee\/relay\/admin\.mjs invite --label <name> --url https:\/\/ghosts\.acme\.example\/relay/);
    assert.match(r.out, /fleet-serve relay join https:\/\/ghosts\.acme\.example\/relay <invite>/);

    const again = await install(vm, []);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /Nothing to change/, 'a re-run with no flags keeps the relay');
  } finally { vm.cleanup(); }
});

test('--no-relay stops it and puts the Caddyfile back byte for byte; the machines stay, and --relay finds them again', async () => {
  const vm = fakeVM({ name: 'relay-off' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--yes'])).code, 0);
    const plain = vm.sys.readText(CADDY);
    assert.equal(plain, PLAIN, 'without the relay, the file installs have always had');
    assert.equal((await install(vm, ['--relay', '--yes'])).code, 0);
    assert.notEqual(vm.sys.readText(CADDY), plain);
    vm.sys.write(`${DATA}/relay.json`, '{"v":1,"machines":{},"invites":{}}\n', 0o600);

    const r = await install(vm, ['--no-relay', '--yes']);
    assert.equal(r.code, 0, r.err);
    const calls = mutating(r.calls).map(cmdline);
    for (const c of ['systemctl stop ghostfleet-relay.service', 'systemctl disable ghostfleet-relay.service',
      'systemctl daemon-reload', 'systemctl restart ghostfleet-caddy.service']) assert.ok(calls.includes(c), `${c}\n${calls.join('\n')}`);
    assert.ok(calls.indexOf('systemctl stop ghostfleet-relay.service') < calls.indexOf('systemctl restart ghostfleet-caddy.service'));
    assert.ok(!calls.some((c) => /ghostfleet-team\.service|ghostfleet-provisioner\.service/.test(c)), 'nothing else is touched');
    assert.equal(vm.sys.readText(CADDY), plain, 'the Caddyfile is the one an install without the relay writes');
    assert.equal(vm.sys.exists(UNIT), false);
    assert.equal(vm.sys.exists(ENV), false);
    assert.equal(vm.world.units['ghostfleet-relay'].active, false);
    assert.equal(vm.sys.readText(`${DATA}/relay.json`), '{"v":1,"machines":{},"invites":{}}\n', 'the list of machines is kept');
    assert.ok(!('relay' in saved(vm)));
    assert.doesNotMatch(r.out, /✓ the relay answers/);

    const quiet = await install(vm, []);
    assert.match(quiet.out, /Nothing to change/, 'and a re-run does not bring it back');

    const back = await install(vm, ['--relay', '--yes']);
    assert.equal(back.code, 0, back.err);
    assert.ok(!mutating(back.calls).some((c) => c.cmd.endsWith('useradd')), 'its user was kept, so is not made again');
    assert.equal(vm.sys.readText(`${DATA}/relay.json`), '{"v":1,"machines":{},"invites":{}}\n');
    assert.equal(vm.world.units['ghostfleet-relay'].active, true);
  } finally { vm.cleanup(); }
});

test('the relay\'s user leaves a group something else put it in: ghostfleet can read the token and the key', async () => {
  const vm = fakeVM({ name: 'relay-groups' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--relay', '--yes'])).code, 0);
    vm.world.groups.ghostfleet.members.push('ghostfleet-relay');
    vm.world.groups.docker.members.push('ghostfleet-relay');
    const r = await install(vm, ['--yes']);
    assert.equal(r.code, 0, r.err);
    const calls = mutating(r.calls).map(cmdline);
    assert.ok(calls.includes('gpasswd --delete ghostfleet-relay ghostfleet'), calls.join('\n'));
    assert.ok(calls.includes('gpasswd --delete ghostfleet-relay docker'), calls.join('\n'));
    assert.ok(calls.includes('systemctl restart ghostfleet-relay.service'), 'and restarts it, so the running relay drops the group too');
    assert.deepEqual(Object.entries(vm.world.groups).filter(([, g]) => g.members.includes('ghostfleet-relay')).map(([n]) => n), []);
  } finally { vm.cleanup(); }
});

test('--relay is refused before anything happens: a package with no relay, port 8791 taken, or --relay with --no-relay', async () => {
  const vm = fakeVM({ name: 'relay-refused' });
  try {
    const old = fixturePackage(scratch('pkg-norelay'), { relay: false });
    let before = vm.snapshot();
    const r1 = await install(vm, [...PUBLIC, '--relay', '--yes'], { pkgRoot: old });
    assert.equal(r1.code, 1);
    assert.match(r1.err, /ee\/relay\/server\.mjs is not in this package/);
    assert.match(r1.err, /Nothing was changed/);
    assert.deepEqual(mutating(r1.calls).map(cmdline), []);
    assert.deepEqual(vm.snapshot(), before);

    vm.world.portsBusy.add(8791);
    const r2 = await install(vm, [...PUBLIC, '--relay', '--yes']);
    assert.equal(r2.code, 1);
    assert.match(r2.err, /Port 8791 is taken .* the relay 8791\)/);
    assert.deepEqual(mutating(r2.calls).map(cmdline), []);
    const r3 = await install(vm, [...PUBLIC, '--yes']);
    assert.equal(r3.code, 0, `without --relay the port is nobody's business: ${r3.err}`);
    vm.world.portsBusy.delete(8791);

    before = vm.snapshot();
    const r4 = await install(vm, ['--relay', '--no-relay', '--yes']);
    assert.equal(r4.code, 2);
    assert.match(r4.err, /--relay and --no-relay say opposite things/);
    assert.deepEqual(vm.snapshot(), before);
  } finally { vm.cleanup(); }
});

test('a relay that does not answer after the install is said, and the exit says it failed', async () => {
  const vm = fakeVM({ name: 'relay-down' });
  try {
    vm.world.relayUp = false;
    const r = await install(vm, [...PUBLIC, '--relay', '--yes']);
    assert.equal(r.code, 1);
    assert.match(r.err, /the relay did not answer on 127\.0\.0\.1:8791 \(ECONNREFUSED\); see: journalctl -u ghostfleet-relay -n 50/);
  } finally { vm.cleanup(); }
});

test('uninstall takes the relay out whole: its unit, its user, its data; --keep-data keeps the machines', async () => {
  for (const keep of [false, true]) {
    const vm = fakeVM({ name: `relay-un-${keep}` });
    try {
      assert.equal((await install(vm, [...PUBLIC, '--relay', '--yes'])).code, 0);
      vm.sys.write(`${DATA}/relay.json`, '{"v":1,"machines":{},"invites":{}}\n', 0o600);
      const r = await runMain(main, vm, ['uninstall', '--yes', ...(keep ? ['--keep-data'] : [])]);
      assert.equal(r.code, 0, `${r.out}\n${r.err}`);
      const calls = mutating(r.calls).map(cmdline);
      assert.ok(calls.includes('systemctl stop ghostfleet-relay.service'), calls.join('\n'));
      assert.ok(calls.indexOf('systemctl stop ghostfleet-caddy.service') < calls.indexOf('systemctl stop ghostfleet-relay.service'),
        'Caddy stops first, so nothing is routed to a relay that is going');
      assert.ok(calls.includes('userdel ghostfleet-relay'));
      assert.equal(vm.sys.exists(UNIT), false);
      assert.equal(vm.world.passwd['ghostfleet-relay'], undefined);
      assert.equal(vm.world.groups['ghostfleet-relay'], undefined, 'its own group goes with it');
      assert.equal(vm.sys.exists(`${DATA}/relay.json`), keep);
      if (!keep) assert.match(r.out, /What is left of it:\n {2}nothing\./);
    } finally { vm.cleanup(); }
  }
});

// Between two releases a relay can be put in by hand: a folder beside the releases, and one file beside the unit
// that starts it from there. That file goes over whatever the unit says.
const BESIDE = '/etc/systemd/system/ghostfleet-relay.service.d', FIX = `${BESIDE}/50-relay-fix.conf`, STANDIN = '/opt/ghostfleet/relay-0123456789ab';
const standIn = (vm) => {
  vm.sys.mkdir(`${STANDIN}/ee/relay`, 0o755); vm.sys.write(`${STANDIN}/ee/relay/server.mjs`, '// relay, mended\n', 0o644);
  vm.sys.mkdir(BESIDE, 0o755); vm.sys.write(FIX, `[Service]\nExecStart=\nExecStart=/usr/bin/env node ${STANDIN}/ee/relay/server.mjs\n`, 0o644);
  vm.sys.run('systemctl', ['daemon-reload']); vm.sys.run('systemctl', ['restart', 'ghostfleet-relay.service']);
};
const OURS = '/usr/bin/env node /opt/ghostfleet/current/ee/relay/server.mjs';

test('a relay put in by hand between two releases gives way to the one of this release, and its folder stays', async () => {
  const vm = fakeVM({ name: 'relay-standin' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--relay', '--yes'])).code, 0);
    assert.equal(vm.world.relayRuns, OURS);
    standIn(vm);
    assert.equal(vm.world.relayRuns, `/usr/bin/env node ${STANDIN}/ee/relay/server.mjs`);

    const r = await install(vm, ['--yes']);
    assert.equal(r.code, 0, r.err);
    assert.equal(vm.world.relayRuns, OURS, 'the relay of the release is the one that runs');
    assert.equal(vm.sys.exists(BESIDE), false, 'the file is gone, and its folder, which had nothing else');
    assert.deepEqual(mutating(r.calls).map(cmdline), ['systemctl daemon-reload', 'systemctl restart ghostfleet-relay.service'], 'and nothing else is touched');
    assert.match(r.out, /the relay answers on 127\.0\.0\.1:8791, and it is this release's/);
    assert.ok(vm.sys.exists(`${STANDIN}/ee/relay/server.mjs`), 'an older release put back needs it');
    assert.ok(r.out.includes(`${STANDIN} is still there`), r.out);
    assert.match((await install(vm, ['--yes'])).out, /Nothing to change/);

    // Going back: the file is put there before the older release goes in, and that release does not look at it.
    standIn(vm);
    const off = await install(vm, ['--no-relay', '--yes']);
    assert.equal(off.code, 0, off.err);
    assert.equal(vm.sys.exists(BESIDE), false, 'turned off, it leaves no file for a unit that is gone');
  } finally { vm.cleanup(); }
});

test('a file beside the relay\'s unit that somebody else wrote is named and left, and the install says when it starts another relay', async () => {
  const vm = fakeVM({ name: 'relay-beside' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--relay', '--yes'])).code, 0);
    const mine = `${BESIDE}/20-mine.conf`, other = `${BESIDE}/60-other.conf`;
    standIn(vm);
    vm.sys.write(mine, '[Service]\nNice=5\n', 0o644); vm.sys.run('systemctl', ['daemon-reload']);
    const r = await install(vm, ['--yes']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(vm.sys.readdir(BESIDE), ['20-mine.conf']);
    assert.ok(r.out.includes(`${mine} changes how the relay runs`), r.out);
    assert.ok(!r.out.includes(`${FIX} changes how`), 'the one it takes away is a step of the plan and not a note');
    assert.equal(vm.world.relayRuns, OURS);

    vm.sys.write(other, '[Service]\nExecStart=\nExecStart=/usr/bin/env node /srv/other/server.mjs\n', 0o644); standIn(vm);
    const bad = await install(vm, ['--yes']);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /the relay that runs is not this release's but "node \/srv\/other\/server\.mjs"/);

    const un = await runMain(main, vm, ['uninstall', '--yes']);
    assert.deepEqual(vm.sys.readdir(BESIDE), ['20-mine.conf', '60-other.conf'], un.err);
  } finally { vm.cleanup(); }
});

test('an uninstall takes away the relay put in by hand, and the file that starts it', async () => {
  const vm = fakeVM({ name: 'relay-standin-gone' });
  try {
    assert.equal((await install(vm, [...PUBLIC, '--relay', '--yes'])).code, 0);
    standIn(vm);
    const un = await runMain(main, vm, ['uninstall', '--yes']);
    assert.equal(un.code, 0, un.err); assert.match(un.out, /What is left of it:\n {2}nothing\./);
    assert.equal(vm.sys.exists(BESIDE), false); assert.equal(vm.sys.exists(STANDIN), false);
  } finally { vm.cleanup(); }
});
