// The firewall table, read as text: the rows a CI runner can hold. isolation-rig.sh loads it
// into a real kernel and shows each drop working and each going away without it; this keeps
// the file from losing a range or a rule between those runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NFT = fs.readFileSync(path.join(HERE, '../net/ghostfleet-team.nft'), 'utf8')
  .split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean).join('\n');
const chain = (name) => (NFT.match(new RegExp(`chain ${name} \\{([\\s\\S]*?)\\n\\}`)) || [])[1] || '';

test('it replaces itself on a second load instead of stacking a second copy', () => {
  assert.match(NFT, /^table inet ghostfleet_team\nflush table inet ghostfleet_team\ntable inet ghostfleet_team \{/);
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
  assert.match(f, /iifname "gft\*" ip daddr @private4 counter drop/);
  assert.match(f, /iifname "gft\*" meta nfproto ipv6 counter drop/);
  assert.doesNotMatch(f, /accept\s*$/m, 'an accept in forward would end this table\'s say, not the packet\'s');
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
