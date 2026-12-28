// bin/npx-install.mjs: `install` and `uninstall` go to ee/install, everything else still goes to
// install.sh exactly as before, and a package without ee/install says so. Run as real processes
// on a copy of the entry beside a stand-in install.sh, so nothing here installs anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { packageFiles, packageInfo } from '../lib/release.mjs';
import { scratch } from './helpers/fake.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function layout({ withInstaller }) {
  const dir = scratch('entry');
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(path.join(repo, 'bin', 'npx-install.mjs'), path.join(dir, 'bin', 'npx-install.mjs'));
  fs.writeFileSync(path.join(dir, 'install.sh'), 'printf "install.sh got: [%s]\\n" "$*"\n');
  if (withInstaller) {
    fs.cpSync(path.join(repo, 'ee', 'install'), path.join(dir, 'ee', 'install'), { recursive: true });
    // cli.mjs asks lib/is-main.mjs whether it is the script being run; the package always ships lib/.
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.copyFileSync(path.join(repo, 'lib', 'is-main.mjs'), path.join(dir, 'lib', 'is-main.mjs'));
    // And it asks the provisioner's own list which networks a space may have; that is in the package too.
    const spec = path.join('ee', 'ghosts-team', 'provisioner', 'spec.mjs');
    fs.mkdirSync(path.join(dir, path.dirname(spec)), { recursive: true });
    fs.copyFileSync(path.join(repo, spec), path.join(dir, spec));
  }
  return dir;
}
const run = (dir, args) => spawnSync(process.execPath, [path.join(dir, 'bin', 'npx-install.mjs'), ...args], { encoding: 'utf8' });

test('no argument, and any other argument, still run install.sh', () => {
  const dir = layout({ withInstaller: true });
  try {
    for (const [args, want] of [[[], 'install.sh got: []'], [['--yes'], 'install.sh got: [--yes]'], [['--verbose', 'x'], 'install.sh got: [--verbose x]']]) {
      const r = run(dir, args);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), want);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('install and uninstall never reach install.sh; without ee/install they say so and exit 2', () => {
  const dir = layout({ withInstaller: false });
  try {
    for (const cmd of ['install', 'uninstall']) {
      const r = run(dir, [cmd, '--dry-run']);
      assert.equal(r.status, 2);
      assert.doesNotMatch(r.stdout, /install\.sh got/);
      assert.match(r.stderr, /has no company installer \(ee\/install\/ is not in it\)/);
      assert.match(r.stderr, /with no argument is the one-person install/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('on a machine that is not Linux, install and uninstall route to ee/install and refuse there', { skip: process.platform === 'linux' && 'this machine is Linux: cli.mjs\'s own rows cover the refusal' }, () => {
  const dir = layout({ withInstaller: true });
  try {
    for (const cmd of ['install', 'uninstall']) {
      const r = run(dir, [cmd]);
      assert.equal(r.status, 2);
      assert.doesNotMatch(r.stdout, /install\.sh got/);
      assert.match(r.stderr, /company install of Ghosts/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the package ships the company install and what it needs, and no build output', () => {
  const { files } = packageInfo(repo);
  for (const f of ['ee/install/', '!ee/install/test/', 'ee/ghosts-team/', '!ee/ghosts-team/test/', 'ee/team/', 'ee/seats/', '!ee/team/web/dist/', 'brand/tokens.css']) {
    assert.ok(files.includes(f), `package.json files has ${f}`);
  }
  const list = packageFiles(repo);
  assert.ok(list.includes('ee/install/cli.mjs'));
  assert.ok(list.includes('ee/team/server/index.mjs'));
  assert.ok(list.includes('ee/seats/index.mjs'), 'the Team server imports ee/seats');
  assert.ok(list.includes('brand/tokens.css'), 'the Team web imports brand/tokens.css');
  assert.ok(!list.some((f) => f.includes('node_modules') || f.startsWith('ee/team/web/dist/') || f.startsWith('ee/install/test/') || f.startsWith('ee/ghosts-team/test/')));
});

// The release on the VM is copied from package.json's `files`; this holds that list to what npm
// actually packs, so the two cannot drift apart. `npm pack --dry-run` writes nothing.
test('the release copies exactly what npm packs', { skip: spawnSync('npm', ['--version']).status !== 0 && 'npm missing' }, () => {
  const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20 });
  assert.equal(r.status, 0, r.stderr);
  const npm = JSON.parse(r.stdout)[0].files.map((f) => f.path).sort();
  assert.deepEqual(packageFiles(repo), npm);
});
