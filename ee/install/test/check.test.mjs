// The prerequisites: each missing piece is refused with the commands that fix it, Podman and
// rootless Docker are refused as not supported, and a ready VM passes. Docker's answers are
// the real shapes `docker info --format '{{json .SecurityOptions}}'` prints.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkPrereqs } from '../lib/check.mjs';
import { main, NOT_LINUX } from '../cli.mjs';
import { fakeVM, readyWorld, runMain } from './helpers/fake.mjs';

const check = (mutate, opts = {}) => {
  const world = readyWorld();
  mutate?.(world);
  const vm = fakeVM({ world, name: 'check' });
  opts.files?.(vm);
  try {
    return checkPrereqs(vm.sys, { platform: 'linux', nodeVersion: '22.11.0', ...opts });
  } finally { vm.cleanup(); }
};
const only = (r) => { assert.equal(r.failures.length, 1, JSON.stringify(r.failures.map((f) => f.what))); return r.failures[0]; };
const fix = (f) => f.fix.join('\n');

test('a ready VM passes, and the docker it found is the one the units will name', () => {
  const r = check();
  assert.deepEqual(r.failures, []);
  assert.equal(r.unsupported, null);
  assert.equal(r.docker, '/usr/bin/docker');
});

test('no Docker: the apt commands for Docker Engine, from Docker\'s repository', () => {
  const f = only(check((w) => { delete w.bins.docker; }));
  assert.match(f.what, /Docker Engine is not installed/);
  assert.match(fix(f), /download\.docker\.com\/linux\/ubuntu\/gpg/);
  assert.match(fix(f), /apt-get install -y docker-ce docker-ce-cli containerd\.io/);
  assert.match(fix(f), /systemctl enable --now docker/);
});

test('...and on Debian, Docker\'s Debian repository', () => {
  const f = only(check((w) => { delete w.bins.docker; }, {
    files: (vm) => fs.writeFileSync(vm.sys.at('/etc/os-release'), 'ID=debian\nVERSION_CODENAME=bookworm\n'),
  }));
  assert.match(fix(f), /download\.docker\.com\/linux\/debian/);
  assert.doesNotMatch(fix(f), /linux\/ubuntu/);
});

test('a daemon that does not answer: start it', () => {
  const f = only(check((w) => { w.dockerUp = false; }));
  assert.match(f.what, /daemon does not answer.*Cannot connect to the Docker daemon/);
  assert.match(fix(f), /sudo systemctl enable --now docker/);
});

test('user namespaces off: the daemon.json line and the restart', () => {
  const f = only(check((w) => { w.securityOptions = ['name=apparmor', 'name=seccomp,profile=builtin', 'name=cgroupns']; }));
  assert.match(f.what, /user namespaces are off/);
  assert.match(fix(f), /"userns-remap": "default"/);
  assert.match(fix(f), /\/etc\/docker\/daemon\.json/);
  assert.match(fix(f), /^sudo systemctl restart docker$/m);
});

test('...keeping what daemon.json already holds', () => {
  const f = only(check((w) => { w.securityOptions = ['name=seccomp,profile=builtin']; }, {
    files: (vm) => { fs.mkdirSync(vm.sys.at('/etc/docker'), { recursive: true }); fs.writeFileSync(vm.sys.at('/etc/docker/daemon.json'), '{"log-driver":"journald"}'); },
  }));
  assert.match(fix(f), /"log-driver": "journald"/);
  assert.match(fix(f), /"userns-remap": "default"/);
});

test('rootless Docker: not supported yet, and nothing else is asked for', () => {
  const r = check((w) => { w.securityOptions = ['name=seccomp,profile=builtin', 'name=rootless', 'name=cgroupns']; });
  assert.match(r.unsupported, /rootless.*not supported yet.*rootful Docker with userns-remap/i);
  assert.equal(r.docker, null);
});

test('Podman, with or without the docker shim: not supported yet', () => {
  const shim = check((w) => { w.dockerVersion = 'podman version 4.9.3'; });
  assert.match(shim.unsupported, /Podman is not supported yet/);
  const bare = check((w) => { delete w.bins.docker; w.bins.podman = '/usr/bin/podman'; });
  assert.match(bare.unsupported, /Podman is not supported yet/);
  assert.equal(bare.failures.length, 0);
});

test('no nft: install nftables', () => {
  const f = only(check((w) => { delete w.bins.nft; }));
  assert.match(f.what, /nftables/);
  assert.equal(fix(f), 'sudo apt-get install -y nftables');
});

test('Node: too old here, missing where the services look, or too old there', () => {
  let f = only(check(null, { nodeVersion: '18.20.4' }));
  assert.match(f.what, /Node 18\.20\.4 .* 20 or newer/);
  assert.match(fix(f), /deb\.nodesource\.com\/node_22\.x/);
  f = only(check((w) => { delete w.bins.node; }));
  assert.match(f.what, /services' PATH/);
  f = only(check((w) => { w.svcNodeVersion = 'v18.19.1'; }));
  assert.match(f.what, /\/usr\/bin\/node is Node 18/);
});

test('no systemd as init: says so', () => {
  const f = only(check(null, { files: (vm) => fs.rmSync(vm.sys.at('/run/systemd'), { recursive: true }) }));
  assert.match(f.what, /systemd is not running as init/);
});

test('everything missing at once is reported at once', () => {
  const r = check((w) => { w.securityOptions = ['name=seccomp']; delete w.bins.nft; w.svcNodeVersion = 'v18.0.0'; },
    { files: (vm) => fs.rmSync(vm.sys.at('/run/systemd'), { recursive: true }) });
  assert.equal(r.failures.length, 4, r.failures.map((x) => x.what).join(' | '));
});

test('no instruction pipes a download into a shell', () => {
  const r = check((w) => { delete w.bins.docker; delete w.bins.nft; w.svcNodeVersion = 'v18.0.0'; });
  const all = r.failures.flatMap((x) => x.fix);
  assert.ok(all.length > 10);
  for (const l of all) assert.doesNotMatch(l, /\|\s*(sudo\s+)?(-E\s+)?(ba|z|da)?sh\b/, l);
});

test('install on a VM missing pieces stops before asking anything, and changes nothing', async () => {
  const world = readyWorld();
  delete world.bins.nft;
  const vm = fakeVM({ world, name: 'check-main' });
  try {
    const before = vm.snapshot();
    const r = await runMain(main, vm, ['install', '--domain', 'ghosts.acme.example', '--https', 'public', '--admin', 'Ana', '--yes']);
    assert.equal(r.code, 1);
    assert.match(r.err, /missing one thing\. Nothing was changed/);
    assert.match(r.err, /apt-get install -y nftables/);
    assert.deepEqual(vm.snapshot(), before);
  } finally { vm.cleanup(); }
});

test('on macOS (anything not Linux) install and uninstall say what they are, and exit 2', async () => {
  for (const cmd of ['install', 'uninstall']) {
    const errs = [];
    const code = await main([cmd], { platform: 'darwin', err: (s) => errs.push(s), out: () => {}, ask: null });
    assert.equal(code, 2);
    assert.match(errs.join('\n'), /company install of Ghosts/);
    assert.match(errs.join('\n'), /Linux VM/);
    assert.match(errs.join('\n'), /`npx ghostfleet-cli` with no argument/);
  }
  assert.match(NOT_LINUX('macOS'), /this is macOS/);
});
