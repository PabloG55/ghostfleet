// The firewall table, read as text: the rows a CI runner can hold. isolation-rig.sh loads it
// into a real kernel and shows each drop working and each going away without it; this keeps
// the file from losing a range or a rule between those runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NFT = fs.readFileSync(path.join(HERE, '../net/ghostfleet-team.nft'), 'utf8')
  .split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean).join('\n');
const chain = (name) => (NFT.match(new RegExp(`chain ${name} \\{([\\s\\S]*?)\\n\\}`)) || [])[1] || '';

test('it replaces itself on a second load instead of stacking a second copy', () => {
  assert.match(NFT, /^table inet ghostfleet_team\ndelete table inet ghostfleet_team\ntable inet ghostfleet_team \{/);
});

test('every range that is not the internet is in the set a space may not reach', () => {
  const set = (NFT.match(/set private4 \{[\s\S]*?elements = \{([\s\S]*?)\}/) || [])[1] || '';
  const got = new Set(set.split(/[\s,]+/).filter(Boolean));
  for (const r of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
    '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/3'])
    assert.ok(got.has(r), `${r} is missing`);
});

test('forward: no space to a space, none to a private range, no IPv6, ahead of Docker', () => {
  const f = chain('forward');
  assert.match(f, /type filter hook forward priority -10; policy accept;/);
  assert.match(f, /iifname "gft\*" oifname "gft\*" counter drop/);
  // A private address is dropped unless it is the name server's, and then on anything but port 53.
  assert.match(f, /^iifname "gft\*" ip daddr @private4 ip daddr != @resolvers4 counter drop$/m);
  assert.match(f, /^iifname "gft\*" ip daddr @private4 meta l4proto != \{ tcp, udp \} counter drop$/m);
  assert.match(f, /^iifname "gft\*" ip daddr @private4 th dport != 53 counter drop$/m);
  assert.match(f, /iifname "gft\*" meta nfproto ipv6 counter drop/);
  assert.doesNotMatch(f, /accept\s*$/m, 'an accept in forward would end this table\'s say, not the packet\'s');
});

test('leaving: no mail port, no odd protocol, and a budget per space for new connections, open ones and bytes', () => {
  assert.match(chain('forward'), /^iifname "gft\*" oifname != "gft\*" jump leaving$/m);
  const l = chain('leaving').split('\n').filter(Boolean);
  assert.equal(l[0], 'tcp dport { 25, 465, 587 } counter drop', 'mail is refused before anything is counted');
  assert.ok(l.includes('meta l4proto != { tcp, udp } counter drop'));
  assert.ok(l.includes('udp dport != { 53, 123, 443 } counter drop'));
  const budgets = l.filter((x) => x.includes(' add @') || x.startsWith('add @'));
  assert.equal(budgets.length, 5, budgets.join('\n'));
  for (const b of budgets) assert.match(b, /add @[a-z_]+ \{ iifname (limit rate over|ct count over) [^}]+\} counter drop$/, `keyed by the space's own bridge: ${b}`);
  // Every port of a new connection is in exactly one of the three budgets.
  assert.deepEqual(budgets.filter((b) => b.startsWith('ct state new th dport')).map((b) => b.match(/th dport (.*?) add/)[1]), ['53', '{ 80, 443 }', '!= { 53, 80, 443 }']);
  assert.ok(l.every((x) => x.endsWith('counter drop')), 'an accept here would end this table\'s say, not the packet\'s');
  assert.match(chain('forward'), /^oifname "gft\*" add @bytes_in \{ oifname limit rate over [^}]+\} counter drop$/m);
});

// firewall.sh with a stand-in nft that keeps the ruleset it was handed, and an id that says root.
function sh(t, { hostResolv, spaceResolv, box = '0' } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-fw-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const bin = path.join(d, 'bin'), loaded = path.join(d, 'loaded'), resolv = path.join(d, 'etc', 'space-resolv.conf');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'id'), '#!/bin/sh\necho 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'nft'), `#!/bin/sh\ncase "$1" in -f) cat "$2" > ${loaded} ;; esac\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'host'), hostResolv ?? 'nameserver 192.0.2.53\n');
  if (spaceResolv !== undefined) { fs.mkdirSync(path.dirname(resolv)); fs.writeFileSync(resolv, spaceResolv); }
  const r = spawnSync('sh', [path.join(HERE, '../net/firewall.sh'), 'apply'], { encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, GHOSTFLEET_SPACE_RESOLV: resolv, GHOSTFLEET_HOST_RESOLV: path.join(d, 'host'), GHOSTFLEET_BOX: box } });
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
  return { ...r, loaded: read(loaded), resolv: read(resolv), mode: read(resolv) === null ? null : fs.statSync(resolv).mode & 0o777 };
}
const opened = (r) => (r.loaded.match(/^add element inet ghostfleet_team resolvers4 \{ (.*) \}$/gm) || []).map((l) => l.match(/\{ (.*) \}/)[1]);

test("the port-53 opening is what the spaces' own resolv.conf names, whoever wrote it", (t) => {
  const given = sh(t, { spaceResolv: '# the cloud\'s\nnameserver 169.254.169.254\n' });
  assert.equal(given.status, 0, given.stderr);
  assert.deepEqual(opened(given), ['169.254.169.254']);
  assert.equal(given.resolv, '# the cloud\'s\nnameserver 169.254.169.254\n', 'the installer\'s file is left as it is');
  const made = sh(t, { hostResolv: 'search corp.example\nnameserver 127.0.0.53\nnameserver 10.0.0.2\n' });
  assert.deepEqual(opened(made), ['10.0.0.2'], 'a loopback one is the host\'s own and useless in a space');
  assert.match(made.resolv, /^nameserver 10\.0\.0\.2$/m);
  assert.doesNotMatch(made.resolv, /search|corp/, 'nothing else of the host\'s file goes in');
  assert.equal(made.mode, 0o644);
});

test('a machine that names only itself gets no public name servers in secret: it stops, and says which file to write', (t) => {
  for (const hostResolv of ['nameserver 127.0.0.11\noptions ndots:0\n', '']) {
    const r = sh(t, { hostResolv, box: '1' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /names no name server a space could use/);
    assert.match(r.stderr, /echo 'nameserver <address>' > \S+\/space-resolv\.conf/);
    assert.equal(r.resolv, null, 'no file, and without it no space can start (spec.mjs mounts it)');
    assert.equal(r.loaded, null);
    assert.doesNotMatch(r.stdout + r.stderr, /1\.1\.1\.1|9\.9\.9\.9|8\.8\.8\.8/);
  }
});

test('a resolv.conf cannot write a rule, and one that names nobody is refused before anything loads', (t) => {
  const bad = sh(t, { spaceResolv: 'nameserver 1.1.1.1}; flush ruleset; {\nnameserver 300.1.1.1\nnameserver 8.8.8.8 } drop\nnameserver fe80::1\n' });
  assert.deepEqual(opened(bad), ['8.8.8.8']);
  assert.doesNotMatch(bad.loaded, /flush ruleset|300\./);
  const none = sh(t, { spaceResolv: '# nothing\n' });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /names no IPv4 name server/);
  assert.equal(none.loaded, null);
});

test('in a box, and only there, the metadata address is closed to everything in it, on every port but 53', (t) => {
  const box = sh(t, { box: '1' }).loaded, vm = sh(t, { box: '0' }).loaded;
  assert.doesNotMatch(vm, /ghostfleet_box/, 'a company\'s own VM keeps its cloud agent');
  assert.match(box, /^table inet ghostfleet_box\ndelete table inet ghostfleet_box$/m);
  const rules = box.slice(box.indexOf('table inet ghostfleet_box {')).split('\n').map((l) => l.trim());
  assert.ok(rules.includes('ip daddr 169.254.0.0/16 th dport != 53 counter drop'));
  assert.ok(rules.includes('ip daddr 169.254.0.0/16 meta l4proto != { tcp, udp } counter drop'));
  assert.ok(rules.includes('type filter hook output priority -10; policy accept;') && rules.includes('type filter hook forward priority -10; policy accept;'));
  assert.equal(rules.filter((l) => /jump leaving$/.test(l)).length, 2, 'both chains ask');
});

test('input: a space reaches the host only as the answer to a connection the host opened', () => {
  const i = chain('input');
  assert.match(i, /type filter hook input priority -10; policy accept;/);
  const lines = i.split('\n').filter((l) => l.includes('gft'));
  assert.deepEqual(lines, ['iifname "gft*" ct state established,related accept', 'iifname "gft*" counter drop']);
});

test('the bridge names it matches are the ones the provisioner makes', async () => {
  const { names } = await import('../provisioner/spec.mjs');
  assert.match(names('ana', 20001).bridge, /^gft\d+$/);
});
