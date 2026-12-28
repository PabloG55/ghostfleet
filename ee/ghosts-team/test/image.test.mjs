// The space's image and what the core does differently inside one, for the rows that need no
// engine: the pins, the seccomp profile, the build's refusal, the upgrade of a home, and saved
// logins. isolation-rig.sh runs the image itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const at = (...p) => path.join(ROOT, 'ee/ghosts-team', ...p);
const DOCKERFILE = fs.readFileSync(at('space/Dockerfile'), 'utf8');
const scratch = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-image-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('what the image downloads is pinned: the base by digest, claude by version, the browser by a checksum per processor', () => {
  for (const l of DOCKERFILE.match(/^FROM .*$/gm)) assert.match(l, /^FROM (node:22-slim@sha256:[0-9a-f]{64} AS base|base( AS [a-z]+)?)$/, l);
  assert.match(DOCKERFILE, /^ARG CLAUDE_CODE_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(DOCKERFILE, /^ARG CHROME_VERSION=\d+\.\d+\.\d+\.\d+$/m);
  const sums = ['ARM64', 'X64'].map((a) => DOCKERFILE.match(new RegExp(`^ARG CHROME_SHA256_${a}=([0-9a-f]{64})$`, 'm'))?.[1]);
  assert.ok(sums[0] && sums[1] && sums[0] !== sums[1], 'one checksum for each processor');
  const urls = DOCKERFILE.match(/https?:\/\/[^\s"]+/g) || [];
  assert.equal(urls.length, 1, `one download beside the package managers': ${urls}`);
  assert.ok(DOCKERFILE.indexOf('sha256sum -c -') > DOCKERFILE.indexOf(urls[0]) && DOCKERFILE.indexOf('sha256sum -c -') < DOCKERFILE.indexOf('unzip -q'), 'checked before it is opened');
});

test("everything in a space is told where Claude Code keeps its account, a terminal opened before any ghost included", () => {
  const env = DOCKERFILE.match(/^ENV (?:[^\n]*\\\n)*[^\n]*/gm).join(' ');
  assert.match(env, /\bCLAUDE_CONFIG_DIR=\/home\/ghost\/\.claude\s/);
  assert.match(fs.readFileSync(at('space/entry.sh'), 'utf8'), /\$\{CLAUDE_CONFIG_DIR:-\$H\/\.claude\}\/\.claude\.json/, 'and its first run is completed in the same one');
});

// The profile is Docker's own with three rules after it. Held as a digest of Docker's part, so an
// edit that opens something else, or a refresh that loses a refusal, shows here.
test("the seccomp profile is Docker's default plus the three calls of the browser's sandbox, and none that mounts", () => {
  const p = JSON.parse(fs.readFileSync(at('space/seccomp.json'), 'utf8'));
  assert.equal(p.defaultAction, 'SCMP_ACT_ERRNO');
  const ours = p.syscalls.filter((s) => /^ghostfleet:/.test(s.comment || ''));
  assert.deepEqual(p.syscalls.slice(-3), ours, 'ours are the last three');
  const rest = { ...p, syscalls: p.syscalls.slice(0, -3) };
  assert.equal(crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex'), '840fa11a410d9815df611cd20d3ab39b5c24025f358fac11e8a19687ed4e9803', "the part that is Docker's changed");
  assert.deepEqual(ours.map((s) => s.names), [['clone'], ['unshare'], ['chroot']]);
  const NS = { mnt: 0x20000, cgroup: 0x2000000, uts: 0x4000000, ipc: 0x8000000, user: 0x10000000, pid: 0x20000000, net: 0x40000000 };
  const lets = (s, flags) => s.args.every((a) => a.op === 'SCMP_CMP_MASKED_EQ' && (flags & a.value) === a.valueTwo);
  for (const s of ours.slice(0, 2)) {
    for (const k of ['user', 'pid', 'net']) assert.ok(lets(s, NS[k]), `${s.names} ${k} is what the sandbox asks for`);
    for (const k of ['mnt', 'cgroup', 'uts', 'ipc']) assert.ok(!lets(s, NS[k] | NS.user), `${s.names} lets ${k} through`);
  }
  assert.ok(!lets(ours[1], 0x80), 'unshare lets a time namespace through');
});

test("an image is not built around a phone's page nobody built, and says so before docker is asked", (t) => {
  const d = scratch(t), root = path.join(d, 'rel'), called = path.join(d, 'docker-called');
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  for (const f of ['client-build.mjs', 'is-main.mjs']) fs.copyFileSync(path.join(ROOT, 'lib', f), path.join(root, 'lib', f));
  fs.cpSync(path.join(ROOT, 'web/src'), path.join(root, 'web/src'), { recursive: true });
  const docker = path.join(d, 'docker');
  fs.writeFileSync(docker, `#!/bin/sh\necho called > "${called}"\n`, { mode: 0o755 });
  const r = spawnSync('bash', [at('space/build.sh'), '--root', root], { env: { ...process.env, DOCKER: docker, TMPDIR: d }, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /the phone's page in .* is not built/);
  assert.equal(fs.existsSync(called), false);
});

test("a space takes a new image's runtime on its next start even when the release number did not move, and keeps the person's files", (t) => {
  const d = scratch(t), home = path.join(d, 'home'), src = path.join(d, 'image-home'), opt = path.join(d, 'opt');
  const RT = '.local/libexec/ghostfleet';
  fs.mkdirSync(path.join(src, RT), { recursive: true });
  fs.mkdirSync(home); fs.mkdirSync(opt);
  for (const x of ['ee', 'lib']) fs.symlinkSync(path.join(ROOT, x), path.join(opt, x));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(opt, 'package.json'));
  let sh = fs.readFileSync(at('space/entry.sh'), 'utf8');
  for (const [a, b] of [[/^H=\/home\/ghost$/m, `H=${home}`], [/^SRC=\/opt\/ghostfleet-home$/m, `SRC=${src}`], [/\/opt\/ghostfleet\//g, `${opt}/`]]) { assert.match(sh, a); sh = sh.replace(a, b); }
  fs.writeFileSync(path.join(d, 'entry.sh'), sh);
  const start = (runtime, image) => {
    fs.writeFileSync(path.join(src, RT, 'which'), runtime); fs.writeFileSync(path.join(opt, '.space-image'), `${image}\n`);
    const r = spawnSync('sh', [path.join(d, 'entry.sh')], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
    assert.match(r.stderr, /no GHOST_GATE_TOKEN/, 'it stops where a start with no token stops');
    return r.stdout + fs.readFileSync(path.join(home, RT, 'which'), 'utf8');
  };
  assert.match(start('monday', 'a'.repeat(32)), /home prepared[\s\S]*monday/);
  fs.writeFileSync(path.join(home, 'ghosts', 'mine'), 'kept');
  assert.doesNotMatch(start('unseen', 'a'.repeat(32)), /unseen|updated/, 'the same image changes nothing');
  assert.match(start('tuesday', 'b'.repeat(32)), /runtime updated[\s\S]*tuesday/);
  assert.equal(fs.readFileSync(path.join(home, 'ghosts', 'mine'), 'utf8'), 'kept');
});

test('saved logins and switching accounts stay off in a space whatever the switch file says, and are untouched outside one', (t) => {
  const d = scratch(t);
  fs.writeFileSync(path.join(d, 'accounts.enabled'), 'on\n');
  const ask = (extra) => {
    const env = { ...process.env, HOME: d, CLAUDE_FLEET_EXPERIMENTAL_DIR: d, CLAUDE_FLEET_DIR: path.join(d, 'fleet'), ...extra };
    const js = `const A = await import(${JSON.stringify(path.join(ROOT, 'lib/accounts.mjs'))}); const X = await import(${JSON.stringify(path.join(ROOT, 'lib/experimental.mjs'))}); console.log(A.enabled(), X.enabled('accounts'))`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', js], { env, encoding: 'utf8' });
    const c = spawnSync(process.execPath, [path.join(ROOT, 'bin/fleet-experimental.mjs'), 'enable', 'accounts'], { env, encoding: 'utf8' });
    return [r.stdout.trim(), c.status, c.stderr];
  };
  const inside = ask({ GHOSTFLEET_SPACE: '1' });
  assert.deepEqual(inside.slice(0, 2), ['false false', 1]);
  assert.match(inside[2], /one Claude sign-in, the person's own/);
  assert.deepEqual(ask({ GHOSTFLEET_SPACE: '' }).slice(0, 2), ['true true', 0], 'an ordinary computer keeps its switch');
  assert.match(DOCKERFILE, /> \/etc\/ghostfleet-space /, 'the image carries the mark lib/space.mjs reads');
});

test('gvisor.sh takes its runtime out of a Docker that leaves alone what the file does not name, and the file is what it was', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gfg-')), f = path.join(d, 'daemon.json'), bin = path.join(d, 'bin'), has = path.join(d, 'has');
  try {
    fs.mkdirSync(bin);
    const cmd = (n, s) => fs.writeFileSync(path.join(bin, n), `#!/bin/sh\n${s}\n`, { mode: 0o755 });
    cmd('id', 'echo 0'); cmd('docker', `cat '${has}'`);
    // As measured on Docker 29: a reload takes the list the file names, and without one keeps what it has.
    cmd('systemctl', `[ "$1" = reload ] || exit 0; '${process.execPath}' -e 'const fs=require("fs"),c=JSON.parse(fs.readFileSync(process.argv[1]));if(c.runtimes)fs.writeFileSync(process.argv[2],JSON.stringify({runc:{},...c.runtimes}))' '${f}' '${has}'`);
    const remove = (was, known) => {
      const root = path.join(d, 'gvisor'); fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(f, was); fs.writeFileSync(has, JSON.stringify({ runc: {}, ...known }));
      const r = spawnSync('sh', [path.join(ROOT, 'ee/ghosts-team/host/gvisor.sh'), 'remove'], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, NODE: process.execPath, GHOSTFLEET_DOCKER_CONFIG: f, GHOSTFLEET_GVISOR_DIR: root, GHOSTFLEET_LIB: path.join(d, 'lib'), GHOSTFLEET_UNITS: path.join(d, 'units') } });
      return { status: r.status, file: fs.readFileSync(f, 'utf8'), has: Object.keys(JSON.parse(fs.readFileSync(has, 'utf8'))), left: fs.existsSync(root) };
    };
    const text = (c) => `${JSON.stringify(c, null, 2)}\n`, ours = { 'ghostfleet-space': { path: '/x' } }, before = { 'userns-remap': 'default' };
    assert.deepEqual(remove(text({ ...before, runtimes: ours }), ours), { status: 0, file: text(before), has: ['runc'], left: false }, 'ours the only one');
    assert.deepEqual(remove(text({ ...before, runtimes: { kata: {}, ...ours } }), { kata: {}, ...ours }), { status: 0, file: text({ ...before, runtimes: { kata: {} } }), has: ['runc', 'kata'], left: false }, "somebody else's stays");
    assert.deepEqual(remove(text(before), ours), { status: 0, file: text(before), has: ['runc'], left: false }, 'a removal that gave up halfway is finished by the next');
    assert.deepEqual(remove(text(before), {}), { status: 0, file: text(before), has: ['runc'], left: false }, 'nothing to remove is no fault');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('gvisor.sh status says no to what an older release left, so that the installer runs install again', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gfs-')), f = path.join(d, 'daemon.json'), bin = path.join(d, 'bin'), lib = path.join(d, 'lib'), sh = path.join(ROOT, 'ee/ghosts-team/host/gvisor.sh');
  try {
    const text = fs.readFileSync(sh, 'utf8'), version = /^VERSION=(.*)$/m.exec(text)[1], runsc = path.join(lib, 'gvisor', version, 'runsc'), [, rate, burst] = /^RATE=(\d+) BURST=(\d+)$/m.exec(text);
    fs.mkdirSync(bin); fs.mkdirSync(path.dirname(runsc), { recursive: true }); fs.writeFileSync(runsc, '', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\necho \'{"ghostfleet-space":{},"runc":{}}\'\n', { mode: 0o755 }); fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\n[ "$1" != is-failed ] || [ -e '${d}/fails' ]\n`, { mode: 0o755 });
    const daemon = (r, files = ['--directfs=false', '--file-access-mounts=exclusive']) => { const s = JSON.stringify({ runtimes: { 'ghostfleet-space': { path: runsc, runtimeArgs: [...files, '--qdisc=tbf', `--qdisc-tbf-rate=${r}`, `--qdisc-tbf-burst=${burst}`] } } }); fs.writeFileSync(f, s); return s; };
    const status = (from = sh) => { const r = spawnSync('sh', [from, 'status'], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, NODE: process.execPath, GHOSTFLEET_DOCKER_CONFIG: f, GHOSTFLEET_GVISOR_DIR: path.join(lib, 'gvisor'), GHOSTFLEET_LIB: lib, GHOSTFLEET_SYSTEMD: d } }); return [r.status, r.stderr]; };
    const keep = path.join(lib, 'gvisor.sh'), was = daemon(rate);
    assert.deepEqual([status()[0], /is not this release's/.test(status()[1])], [3, true], 'a package from before the timer left no copy');
    fs.writeFileSync(keep, `${text}# mended since\n`); assert.equal(status()[0], 3, 'a copy that is not the same');
    fs.copyFileSync(sh, keep); assert.deepEqual(status(), [0, '']); assert.equal(status(keep)[0], 0, 'and by the copy itself');
    fs.writeFileSync(path.join(d, 'fails'), ''); assert.deepEqual([status()[0], /ghostfleet-end\.service fails/.test(status()[1])], [3, true], 'root\'s timer runs and what it runs fails'); fs.rmSync(path.join(d, 'fails'));
    const old = daemon(Number(rate) + 1); assert.equal(status()[0], 3, 'another speed in the file of Docker'); assert.equal(fs.readFileSync(f, 'utf8'), old, 'a look changes nothing');
    assert.notEqual(was, old);
    daemon(rate, []); assert.equal(status()[0], 3, 'a line that leaves the folders in gVisor\'s own hands'); daemon(rate, ['--directfs=true']); assert.equal(status()[0], 3); daemon(rate); assert.equal(status()[0], 0);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('root ends a space whose gVisor is dead, only one of ours that Docker cannot answer for, three times an hour', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gfe-')), bin = path.join(d, 'bin'), stuck = path.join(d, 'prov', 'stuck'), log = path.join(d, 'end', 'log'), pids = [];
  const cmd = (n, s) => fs.writeFileSync(path.join(bin, n), `#!/bin/sh\n${s}\n`, { mode: 0o755 }), alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
  // A space is a real process here, so that ending it is seen and not only said. `silent` are the ones Docker
  // gives no answer about; every container of `all` carries our label; one without a process is not up.
  const space = (name, { silent = true, proc = true } = {}) => {
    const id = `id${name.replaceAll('-', '')}`, pid = Number(spawnSync('sh', ['-c', '/bin/sleep 120 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout); pids.push(pid);
    fs.appendFileSync(path.join(d, 'all'), `${name} ${id}\n`); fs.writeFileSync(path.join(d, `up.${id}`), String(pid)); if (proc) fs.writeFileSync(path.join(d, `pid.${id}`), String(pid));
    if (silent) fs.writeFileSync(path.join(d, `silent.${name}`), ''); return pid;
  };
  const run = (...args) => spawnSync('sh', [path.join(ROOT, 'ee/ghosts-team/host/gvisor.sh'), ...args], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, GHOSTFLEET_STUCK: stuck, GHOSTFLEET_END_LOG: log } });
  const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => l.replace(/^\d+ /, '')) : []), ago = (min) => Math.floor(Date.now() / 1000) - min * 60;
  try {
    fs.mkdirSync(bin); cmd('id', 'echo 0');
    assert.equal(run('end-stuck').status, 0, 'install runs it on a machine that has no provisioner yet');
    fs.mkdirSync(path.dirname(stuck)); cmd('timeout', 'shift; exec "$@"'); cmd('sleep', 'exit 0');
    cmd('pgrep', `cat "${d}/pid.\${2##*\\*}" 2>/dev/null`);
    cmd('docker', `case "$1" in inspect) [ ! -e "${d}/silent.$2" ] ;; ps) while read -r n i; do if [ "$2" = -a ] || kill -0 "$(cat "${d}/up.$i")" 2>/dev/null; then echo "$n $i"; fi; done < "${d}/all" ;; esac`);
    const ann = space('gfc-ann'), bob = space('gfc-bob', { silent: false }), cy = space('gfc-cy'), dee = space('gfc-dee', { proc: false });
    fs.mkdirSync(path.dirname(log)); fs.writeFileSync(log, [`${ago(60 * 24 * 31)} gfc-old ended`, ...[50, 30, 10].map((m) => `${ago(m)} gfc-cy ended`)].join('\n') + '\n');
    fs.writeFileSync(stuck, 'gfc-ann\ngfc-bob\n../../etc/passwd\ngfc-stranger\ngfc-cy\ngfc-dee\n');
    assert.equal(run('end-stuck').status, 0);
    assert.deepEqual([ann, bob, cy, dee].map(alive), [false, true, true, true], 'only the dead one that has turns left is ended');
    const first = ['gfc-cy ended', 'gfc-cy ended', 'gfc-cy ended', 'gfc-ann ended', '- refused', 'gfc-cy gave-up', 'gfc-dee failed'];
    assert.deepEqual(lines(), first, 'what is old went, what is not ours is said once and not repeated word for word');
    // A minute later: the provisioner has not seen it yet, and Docker finished a delete, so ann is not there at all.
    fs.writeFileSync(path.join(d, 'all'), fs.readFileSync(path.join(d, 'all'), 'utf8').replace(/^gfc-ann .*\n/, '')); run('end-stuck');
    assert.deepEqual(lines(), [...first, 'gfc-dee failed'], 'no second line for one that is gone, nor for what was refused or given up');
    const real = path.join(d, 'elsewhere'); fs.writeFileSync(real, 'gfc-dee\n'); fs.rmSync(stuck); fs.symlinkSync(real, stuck); run('end-stuck');
    assert.equal(lines().length, first.length + 1, 'a link is not followed');
    // What it cannot look into is a fault it says, and not an empty list.
    fs.chmodSync(path.dirname(stuck), 0); const shut = run('end-stuck'); fs.chmodSync(path.dirname(stuck), 0o700);
    if (process.getuid() !== 0) assert.deepEqual([shut.status, /cannot look into/.test(shut.stderr)], [1, true]);
    // By hand: several names, with no look at the count, and none ended if one of them is no name.
    assert.equal(run('end', 'gfc-cy', 'gfc-bob;reboot').status, 1); assert.deepEqual([cy, bob].map(alive), [true, true]);
    assert.equal(run('end', 'gfc-cy', 'gfc-bob').status, 0); assert.deepEqual([cy, bob].map(alive), [false, false]);
    assert.equal(run('end', 'gfc-cy').status, 1, 'one that is not up is said');
    assert.deepEqual(lines().slice(-2), ['gfc-cy ended', 'gfc-bob ended']);
  } finally { for (const p of pids) { try { process.kill(p, 'SIGKILL'); } catch {} } fs.rmSync(d, { recursive: true, force: true }); }
});

test('no unit asks for a right that a box without --privileged has not', () => {
  // systemd does not refuse such a unit: it runs without, and finds that it can see nothing.
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'), box = new Set(/^CAPS="(.*)"$/m.exec(read('ee/ghosts-team/host/box.sh'))[1].split(' '));
  const units = ['ee/ghosts-team/host/gvisor.sh', 'ee/install/lib/layout.mjs'].map((f) => [...read(f).matchAll(/CapabilityBoundingSet=([A-Z_ ]+)/g)].flatMap((m) => m[1].trim().split(' ').map((c) => c.replace(/^CAP_/, ''))));
  assert.ok(units.every((u) => u.length), 'both have one');
  assert.deepEqual(units.flat().filter((c) => !box.has(c)), []);
});

test('a ghost in a space can keep a timer: automations are on in the home every person is given', () => {
  const docker = fs.readFileSync(path.join(ROOT, 'ee/ghosts-team/space/Dockerfile'), 'utf8');
  const on = docker.indexOf('fleet-experimental enable automations'), kept = docker.indexOf('mv /home/ghost /opt/ghostfleet-home');
  assert.ok(on > docker.indexOf('install.sh --yes') && on < kept, 'after the installer, which writes the switch down as off, and before that home is put away');
});

test("a ghost gets nothing of the person's claude.ai account but the sign-in, and Claude Code sends no reports", () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, 'ee/ghosts-team/space', f), 'utf8'), docker = read('Dockerfile');
  // Each is a default that is on: signed in, Claude Code fetched the account's connectors and opened a line to each.
  assert.deepEqual(JSON.parse(read('managed-settings.json')), { disableClaudeAiConnectors: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false, enableArtifact: false });
  assert.match(docker, /^COPY runtime\/ee\/ghosts-team\/space\/managed-settings\.json \/etc\/claude-code\/managed-settings\.json$/m, 'in /etc, where no file of a ghost can loosen it');
  const env = docker.slice(docker.lastIndexOf('\nENV '));
  for (const v of ['DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'DISABLE_FEEDBACK_COMMAND']) assert.match(env, new RegExp(` ${v}=1\\b`), v);
  assert.doesNotMatch(env, /CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC/, 'it also stops the look at whether a limit was lifted');
});
