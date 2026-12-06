// Uninstall on a fake VM that has a full install and the things the provisioner makes for
// people (a labelled container, network and volume each): the plan names every one of them, a
// dry run changes nothing, the real one leaves nothing, and --keep-data keeps exactly the data.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { main } from '../cli.mjs';
import { CADDY_IMAGE } from '../lib/layout.mjs';
import { fakeVM, fixturePackage, mutating, runMain, scratch, DOMAIN, IMAGE_ID } from './helpers/fake.mjs';

const pkg = fixturePackage(scratch('pkg'));
const cmdline = (c) => `${path.basename(c.cmd)} ${c.args.join(' ')}`;
const L = ['ghostfleet.team=1'];

async function installed(name) {
  const vm = fakeVM({ name });
  const r = await runMain(main, vm, ['install', '--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--yes'], { pkgRoot: pkg });
  assert.equal(r.code, 0, r.err);
  // What the provisioner makes for two people, and one thing that is not ours.
  for (const id of ['ana', 'beto']) {
    vm.world.containers.set(`gfc-${id}`, L);
    vm.world.networks.set(`gft-${id}`, L);
    vm.world.volumes.set(`gfv-${id}`, L);
  }
  vm.world.containers.set('acme-api', ['team=billing-svc']);
  vm.world.volumes.set('acme-api-data', []);
  return vm;
}
const uninstall = (vm, args) => runMain(main, vm, ['uninstall', ...args]);

test('the uninstall plan names every labelled object, unit, path and user, and a dry run changes nothing', async () => {
  const vm = await installed('un-dry');
  try {
    const before = vm.snapshot();
    const r = await uninstall(vm, ['--dry-run']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(mutating(r.calls).map(cmdline), []);
    assert.deepEqual(vm.snapshot(), before);
    for (const n of ['gfc-ana', 'gfc-beto', 'ghostfleet-caddy', 'gft-ana', 'gft-beto', 'gfv-ana', 'gfv-beto', 'ghostfleet-caddy-data',
      IMAGE_ID.slice(0, 19), CADDY_IMAGE, '/etc/systemd/system/ghostfleet-team.service', '/opt/ghostfleet', '/etc/ghostfleet',
      '/var/lib/ghostfleet', 'system user ghostfleet-prov', 'system user ghostfleet', 'firewall.sh remove', 'stop ghostfleet-caddy']) {
      assert.ok(r.out.includes(n), `the plan names ${n}`);
    }
    assert.ok(!r.out.includes('acme-api'), 'a container that is not labelled is not ours');
    assert.match(r.out, /Dry run: nothing was changed\./);
  } finally { vm.cleanup(); }
});

test('uninstall leaves nothing it made, says so, and leaves what is not its own', async () => {
  const vm = await installed('un-all');
  try {
    const r = await uninstall(vm, ['--yes']);
    assert.equal(r.code, 0, `${r.out}\n${r.err}`);
    assert.match(r.out, /What is left of it:\n {2}nothing\./);
    const W = vm.world;
    assert.deepEqual([...W.containers.keys()], ['acme-api']);
    assert.deepEqual([...W.networks.keys()], []);
    assert.deepEqual([...W.volumes.keys()], ['acme-api-data']);
    assert.equal(W.images.size, 0, 'the space image and the pinned Caddy are gone');
    assert.equal(W.nftTable, false);
    assert.ok(!W.passwd.ghostfleet && !W.passwd['ghostfleet-prov'] && !W.groups.ghostfleet);
    assert.deepEqual(W.groups.docker.members, []);
    for (const p of ['/opt/ghostfleet', '/etc/ghostfleet', '/var/lib/ghostfleet', '/var/lib/ghostfleet-prov', '/run/ghostfleet-prov']) assert.ok(!vm.sys.exists(p), p);
    for (const s of ['firewall', 'provisioner', 'team', 'caddy']) assert.ok(!vm.sys.exists(`/etc/systemd/system/ghostfleet-${s}.service`), s);
    const m = mutating(r.calls).map(cmdline);
    // Stopped before anything under them is removed; the firewall's own remove ran.
    assert.ok(m.indexOf('systemctl stop ghostfleet-caddy.service') < m.findIndex((c) => c.startsWith('docker rm')));
    assert.ok(m.some((c) => c === 'firewall.sh remove'));
    assert.ok(m.indexOf('userdel ghostfleet-prov') < m.indexOf('userdel ghostfleet'), 'prov first: its primary group is ghostfleet\'s');
    // A second uninstall finds nothing.
    const again = await uninstall(vm, ['--yes']);
    assert.match(again.out, /Nothing to remove/);
    // And an install after it is a fresh one.
    const re = await runMain(main, vm, ['install', '--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--yes'], { pkgRoot: pkg });
    assert.equal(re.code, 0, re.err);
    assert.match(re.out, /join#/);
  } finally { vm.cleanup(); }
});

test('--keep-data keeps the volumes, /var/lib/ghostfleet and the Team key, and removes the rest', async () => {
  const vm = await installed('un-keep');
  try {
    const key = vm.sys.readText('/etc/ghostfleet/team.key');
    const r = await uninstall(vm, ['--keep-data', '--yes']);
    assert.equal(r.code, 0, `${r.out}\n${r.err}`);
    assert.match(r.out, /nothing\./);
    for (const v of ['gfv-ana', 'gfv-beto', 'ghostfleet-caddy-data']) assert.ok(vm.world.volumes.has(v), v);
    assert.ok(vm.sys.exists('/var/lib/ghostfleet/team'));
    assert.equal(vm.sys.readText('/etc/ghostfleet/team.key'), key);
    assert.deepEqual(vm.sys.readdir('/etc/ghostfleet'), ['team.key']);
    assert.ok(!vm.sys.exists('/opt/ghostfleet'));
    assert.equal(vm.world.containers.has('gfc-ana'), false);
    assert.ok(!vm.world.passwd.ghostfleet);
    assert.match(r.out, /kept: volume gfv-ana/);
    assert.match(r.out, /kept: \/etc\/ghostfleet\/team\.key/);
    // Installed again, the key is the same key: the kept data still decrypts.
    const re = await runMain(main, vm, ['install', '--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--yes'], { pkgRoot: pkg });
    assert.equal(re.code, 0, re.err);
    assert.equal(vm.sys.readText('/etc/ghostfleet/team.key'), key);
  } finally { vm.cleanup(); }
});

test('something left behind is named, and the exit says it failed', async () => {
  const vm = await installed('un-left');
  try {
    // A volume Docker refuses to remove (still in use somewhere).
    const real = vm.sys.run;
    vm.sys.run = (cmd, args, o) => (path.basename(cmd) === 'docker' && args[0] === 'volume' && args[1] === 'rm'
      ? (vm.calls.push({ cmd, args, opts: o }), { status: 1, stdout: '', stderr: 'volume is in use' }) : real(cmd, args, o));
    const r = await uninstall(vm, ['--yes']);
    assert.equal(r.code, 1);
    assert.match(r.err, /✗ volume gfv-ana/);
    assert.doesNotMatch(r.out, /\n {2}nothing\./);
  } finally { vm.cleanup(); }
});

test('without --yes and without a terminal, uninstall removes nothing', async () => {
  const vm = await installed('un-ask');
  try {
    const before = vm.snapshot();
    const r = await uninstall(vm, []);
    assert.equal(r.code, 1);
    assert.deepEqual(mutating(r.calls), []);
    assert.deepEqual(vm.snapshot(), before);
  } finally { vm.cleanup(); }
});
