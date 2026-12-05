// The company's API key (server/company-key.mjs): encrypted at rest under a key file kept
// elsewhere, refused rather than guessed at when that file is wrong, and never handed to a
// browser. The last rows ask the real server process, with an admin signed in by passkey.
//
// It is STORED, NOT USED, in this release: what would hand its use to a space and hold each
// person to their cap is the metering gateway, which is not built. So choosing it is refused, and
// every space stays on its person's own Claude, even where an older settings.json says otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createCompanyKey } from '../server/company-key.mjs';
import { spacesServer, filesUnder } from './helpers/spaces-rig.mjs';

// Made here, every run: a value that looks like a key and is nobody's.
const KEY = `sk-ant-api03-${crypto.randomBytes(30).toString('base64url')}`;
const forms = (k) => [k, Buffer.from(k).toString('base64'), Buffer.from(k).toString('base64url'), Buffer.from(k).toString('hex'), k.slice(7, 40)];
function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gfw-company-key-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const keyFile = path.join(root, 'team.key');
  fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
  return { root, dir: path.join(root, 'data'), keyFile };
}

test('stored encrypted: no form of the key on disk, 0600, a fresh IV per write', (t) => {
  const s = scratch(t), ck = createCompanyKey({ dir: s.dir, keyFile: s.keyFile });
  assert.equal(ck.last4(), null);
  ck.set(KEY);
  const file = path.join(s.dir, 'company-key.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  for (const [f, bytes] of filesUnder(s.dir)) for (const form of forms(KEY))
    assert.ok(!bytes.includes(form), `${path.basename(f)} holds the key in some form`);
  assert.equal(ck.last4(), `sk-…${KEY.slice(-4)}`);
  assert.equal(ck.reveal(), KEY);
  const iv1 = JSON.parse(fs.readFileSync(file, 'utf8')).iv;
  ck.set(KEY);
  assert.notEqual(JSON.parse(fs.readFileSync(file, 'utf8')).iv, iv1, 'the same key written twice is two different files');
  ck.clear();
  assert.equal(ck.last4(), null);
  assert.ok(!fs.existsSync(file));
});

test('a wrong, missing or malformed key file fails closed, saying which', (t) => {
  const s = scratch(t);
  createCompanyKey({ dir: s.dir, keyFile: s.keyFile }).set(KEY);
  const other = path.join(s.root, 'other.key');
  fs.writeFileSync(other, crypto.randomBytes(32).toString('hex'));
  const wrong = createCompanyKey({ dir: s.dir, keyFile: other });
  assert.throws(() => wrong.reveal(), /does not open with GFW_SECRET_KEY_FILE/);
  assert.throws(() => wrong.last4(), /does not open/);
  assert.throws(() => createCompanyKey({ dir: s.dir, keyFile: path.join(s.root, 'gone.key') }).reveal(), /cannot read GFW_SECRET_KEY_FILE \(ENOENT\)/);
  fs.writeFileSync(other, 'not-hex');
  assert.throws(() => createCompanyKey({ dir: s.dir, keyFile: other }).reveal(), /32 bytes as hex/);
  assert.throws(() => createCompanyKey({ dir: s.dir, keyFile: '' }).set(KEY), /GFW_SECRET_KEY_FILE is not set/);
  // A changed byte of ciphertext is refused, not decrypted into something else.
  const file = path.join(s.dir, 'company-key.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = Buffer.from(rec.data, 'base64'); data[0] ^= 1;
  fs.writeFileSync(file, JSON.stringify({ ...rec, data: data.toString('base64') }));
  assert.throws(() => createCompanyKey({ dir: s.dir, keyFile: s.keyFile }).reveal(), /does not open/);
});

test('the errors never carry the key, and a non-key is refused without being repeated', (t) => {
  const s = scratch(t), ck = createCompanyKey({ dir: s.dir, keyFile: s.keyFile });
  const almost = `${KEY}!`;
  assert.throws(() => ck.set(almost), (e) => !e.message.includes(KEY.slice(7)) && e.status === 400);
  ck.set(KEY);
  const other = path.join(s.root, 'other.key'); fs.writeFileSync(other, crypto.randomBytes(32).toString('hex'));
  assert.throws(() => createCompanyKey({ dir: s.dir, keyFile: other }).reveal(), (e) => !e.message.includes(KEY.slice(7)));
});

test('through the server: the admin sees sk-…last4 and nothing more; a member sees nothing', async (t) => {
  const s0 = scratch(t);
  const s = await spacesServer(t, { env: { GFW_SECRET_KEY_FILE: s0.keyFile } });
  const admin = (await s.firstAdmin()).login;
  const inv = await s.invite(admin, 'Sam Rivera');
  const member = (await s.join(inv.token, 'Sam Rivera')).login;

  const empty = await s.call('GET', '/api/admin/company-key', undefined, admin);
  assert.equal(empty.status, 200);
  assert.deepEqual([empty.body.mode, empty.body.key.set, empty.body.available, empty.body.gateway], ['own', false, true, false]);

  const set = await s.call('POST', '/api/admin/company-key', { action: 'set', key: KEY }, admin);
  assert.equal(set.status, 200, set.text);
  assert.equal(set.body.key.hint, `sk-…${KEY.slice(-4)}`);
  assert.equal((await s.call('GET', '/api/admin/company-key', undefined, member)).status, 404);
  assert.equal((await s.call('POST', '/api/admin/company-key', { action: 'clear' }, member)).status, 404);

  for (const a of s.answers) for (const form of forms(KEY)) assert.ok(!a.includes(form), 'an answer carried the key');
  for (const [f, bytes] of filesUnder(s.root)) for (const form of forms(KEY)) assert.ok(!bytes.includes(form), `${path.relative(s.root, f)} holds the key`);
  for (const form of forms(KEY)) assert.ok(!s.log().includes(form), 'the server printed the key');
  assert.ok(s.activity().some(r => r.verb === 'company_key' && r.subject === 'set'));

  const cleared = await s.call('POST', '/api/admin/company-key', { action: 'clear' }, admin);
  assert.deepEqual([cleared.body.mode, cleared.body.key.set], ['own', false]);
});

test('through the server: with no metering gateway the key cannot be chosen, and nothing of it reaches a space', async (t) => {
  const s0 = scratch(t);
  // An install whose settings already say company-key, as one written before this release would.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gfw-company-key-gw-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'data', 'real'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'real', 'settings.json'), JSON.stringify({ spaces: { ai: 'company-key' } }));
  const s = await spacesServer(t, { root, env: { GFW_SECRET_KEY_FILE: s0.keyFile } });
  const admin = (await s.firstAdmin()).login;
  const member = (await s.join((await s.invite(admin, 'Sam Rivera')).token, 'Sam Rivera')).login;
  const KEY2 = `sk-ant-api03-${crypto.randomBytes(30).toString('base64url')}`;

  // Saving it works, and so does choosing it, never: refused with a reason, with or without a key.
  assert.equal((await s.call('POST', '/api/admin/company-key', { action: 'set', key: KEY }, admin)).status, 200);
  const pick = await s.call('POST', '/api/admin/company-key', { action: 'mode', mode: 'company-key' }, admin);
  assert.equal(pick.status, 409);
  assert.match(pick.body.text, /metering gateway/);
  assert.match(pick.body.text, /own Claude/);
  const view = (await s.call('GET', '/api/admin/company-key', undefined, admin)).body;
  assert.deepEqual([view.mode, view.gateway, view.key.set], ['own', false, true], 'the key is kept; the mode is the own one');
  assert.ok(!s.activity().some(r => r.verb === 'ai_mode'), 'a refused choice is not recorded as made');

  // What a space is told is the person's own Claude, for a member and for the admin alike.
  for (const who of [member, admin]) {
    const me = await s.call('GET', '/api/me/space', undefined, who);
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.ai, 'own');
  }

  // Replacing it, removing it and the caps still work: they are kept for when the gateway lands.
  assert.equal((await s.call('POST', '/api/admin/company-key', { action: 'set', key: KEY2 }, admin)).body.key.hint, `sk-…${KEY2.slice(-4)}`);
  assert.equal((await s.call('POST', '/api/admin/usage/cap', { user: 'sam-rivera', daily: null, monthly: 500000 }, admin)).status, 200);
  assert.equal((await s.call('GET', '/api/admin/people', undefined, admin)).body.people.find(p => p.id === 'sam-rivera').cap, 500000);
  assert.equal((await s.call('POST', '/api/admin/company-key', { action: 'clear' }, admin)).body.key.set, false);

  // And nothing the provisioner was asked to do carried either key, or the mode.
  assert.ok(s.spaces().length > 0, 'the spaces were made, so there were calls to read');
  const asked = fs.readFileSync(path.join(root, 'spaces.log'), 'utf8');
  for (const k of [KEY, KEY2]) for (const form of forms(k)) assert.ok(!asked.includes(form), 'a provisioner call carried the key');
  assert.ok(!asked.includes('company'), 'a provisioner call carried the mode');
});

test('through the server: a key file that no longer opens the key is reported to the admin, not served', async (t) => {
  const s0 = scratch(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gfw-company-key-srv-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  createCompanyKey({ dir: path.join(root, 'data', 'real'), keyFile: s0.keyFile }).set(KEY);
  fs.writeFileSync(s0.keyFile, crypto.randomBytes(32).toString('hex'));     // replaced under it
  const s = await spacesServer(t, { root, env: { GFW_SECRET_KEY_FILE: s0.keyFile } });
  const admin = (await s.firstAdmin()).login;
  const r = await s.call('GET', '/api/admin/company-key', undefined, admin);
  assert.equal(r.status, 200);
  assert.equal(r.body.key.hint, null);
  assert.match(r.body.key.error, /does not open/);
  assert.equal((await s.call('POST', '/api/admin/company-key', { action: 'mode', mode: 'company-key' }, admin)).status, 409);
});
