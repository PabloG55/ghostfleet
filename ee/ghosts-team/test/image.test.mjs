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
      const r = spawnSync('sh', [path.join(ROOT, 'ee/ghosts-team/host/gvisor.sh'), 'remove'], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, NODE: process.execPath, GHOSTFLEET_DOCKER_CONFIG: f, GHOSTFLEET_GVISOR_DIR: root } });
      return { status: r.status, file: fs.readFileSync(f, 'utf8'), has: Object.keys(JSON.parse(fs.readFileSync(has, 'utf8'))), left: fs.existsSync(root) };
    };
    const text = (c) => `${JSON.stringify(c, null, 2)}\n`, ours = { 'ghostfleet-space': { path: '/x' } }, before = { 'userns-remap': 'default' };
    assert.deepEqual(remove(text({ ...before, runtimes: ours }), ours), { status: 0, file: text(before), has: ['runc'], left: false }, 'ours the only one');
    assert.deepEqual(remove(text({ ...before, runtimes: { kata: {}, ...ours } }), { kata: {}, ...ours }), { status: 0, file: text({ ...before, runtimes: { kata: {} } }), has: ['runc', 'kata'], left: false }, "somebody else's stays");
    assert.deepEqual(remove(text(before), ours), { status: 0, file: text(before), has: ['runc'], left: false }, 'a removal that gave up halfway is finished by the next');
    assert.deepEqual(remove(text(before), {}), { status: 0, file: text(before), has: ['runc'], left: false }, 'nothing to remove is no fault');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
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
