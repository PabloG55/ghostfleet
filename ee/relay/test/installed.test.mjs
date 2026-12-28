// ee/relay/test/installed.test.mjs — the relay as `install --relay` leaves it, and joining it with no invite
// (docs/relay.md §5.1). The installer runs on its fake machine (ee/install/test/helpers/fake.mjs), and what it
// left there, the settings and the list, is what the real relay is started on.
//
// The installer knows nothing of joining without an invite, and that is what these rows hold it to: nobody may
// after an install, nobody may after an upgrade of a relay that never heard of it, and whoever runs a relay and
// opened it finds it open after the next upgrade, with everybody still on the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { main } from '../../install/cli.mjs';
import { P as AT, RELEASE_SCRIPTS } from '../../install/lib/layout.mjs';
import { fakeVM, fixturePackage, runMain, scratch, DOMAIN } from '../../install/test/helpers/fake.mjs';
import { startRelay, parseArgs } from '../server.mjs';
import { run as admin } from '../admin.mjs';
import * as S from '../store.mjs';
import * as P from '../../../lib/relay/protocol.mjs';
import { signLink, linkPub } from '../../../lib/relay/machine.mjs';
import { wsConnect, inbox } from '../../../lib/relay/ws.mjs';

const APP = 'app.acme.example', RELAY = 'relay.acme.example';
const COMPANY = ['--domain', DOMAIN, '--https', 'public', '--admin', 'Ana', '--relay'];
const PEOPLE = ['--domain', APP, '--https', 'public', '--admin', 'Ana', '--relay', '--relay-domain', RELAY, '--hosted', '--contact', 'hello@acme.example'];
const pkgs = [fixturePackage(scratch('pkg-was')), fixturePackage(scratch('pkg-is'), { version: '0.8.0' })];
const newKey = () => crypto.generateKeyPairSync('ed25519').privateKey;
test.after(() => { for (const d of pkgs) fs.rmSync(d, { recursive: true, force: true }); });

async function machine(t, name) {
  const vm = fakeVM({ name }); t.after(() => vm.cleanup());
  const data = vm.sys.at(AT.relayData);
  return {
    data, list: () => fs.readFileSync(S.files(data).db, 'utf8'),
    async install(args, pkgRoot) { const r = await runMain(main, vm, ['install', ...args, '--yes'], { pkgRoot }); assert.equal(r.code, 0, `${r.out}\n${r.err}`); },
    admin: (...a) => admin(['--data', data, ...a], { env: {}, out: () => {} }),
    // The relay on what the install left, with a port of this test's own, while `fn` runs.
    async up(fn) {
      const env = Object.fromEntries(vm.sys.readText(AT.relayEnv).trim().split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^'(.*)'$/, '$1')]; }));
      const o = parseArgs([], env); assert.equal(o.data, AT.relayData);
      const r = await startRelay({ ...o, data, port: 0 });
      try { return await fn(r, o.url); } finally { await r.close(); }
    },
  };
}
async function signUp(r, url, key) {
  const ws = await wsConnect(P.endpoint(`http://127.0.0.1:${r.port}/relay`, 'machine'), { maxMessage: P.MAX_FRAME, headers: { 'X-Forwarded-For': '203.0.113.9' } });
  const box = inbox(ws), ch = Buffer.from(JSON.parse((await box.next(3000)).m).challenge, 'base64url');
  ws.send(JSON.stringify({ t: 'signup', v: 1, link_pub: linkPub(key), sig: signLink(key, url, ch) }));
  const a = JSON.parse((await box.next(3000)).m); ws.close();
  return a.machine || a.reason;
}

test('the relay an install starts is this one', () => {
  assert.equal(path.join(fileURLToPath(new URL('../../..', import.meta.url)), RELEASE_SCRIPTS.relay), fileURLToPath(new URL('../server.mjs', import.meta.url)));
});

for (const [what, args] of [['a company', COMPANY], ['people', PEOPLE]]) {
  test(`installed for ${what}: nobody joins without an invite, and what its admin opened is open after an upgrade`, async (t) => {
    const m = await machine(t, `self-${what.replace(' ', '-')}`), key = newKey(), next = newKey();
    await m.install(args, pkgs[0]);
    await m.up(async (r, url) => { assert.equal(await signUp(r, url, key), 'no_room'); });
    await m.install([], pkgs[1]);
    await m.up(async (r, url) => { assert.equal(await signUp(r, url, key), 'no_room', 'nor after an upgrade'); });

    m.admin('signup', 'open');
    const id = await m.up((r, url) => signUp(r, url, key));
    assert.equal(id, S.idFromKey(linkPub(key)));
    const was = m.list();
    await m.install([], pkgs[0]);
    assert.equal(m.list(), was, 'an install does not write in the list');
    await m.up(async (r, url) => {
      assert.equal(await signUp(r, url, next), S.idFromKey(linkPub(next)), 'it is still open');
      assert.deepEqual(S.byThemselves(r.db).map(([x]) => x).sort(), [id, S.idFromKey(linkPub(next))].sort());
    });
  });
}

test('a pilot\'s list from before any of this, moved to a name of its own: its computers are invited ones, and nobody new joins without an invite', async (t) => {
  const m = await machine(t, 'self-pilot');
  await m.install(COMPANY, pkgs[0]);
  const one = { v: 1, machines: { AAAAAAAAAAAAAAAAAAAAAA: { pub: linkPub(newKey()), label: 'laptop', created: '2026-01-01T00:00:00.000Z' } }, invites: [] };
  fs.writeFileSync(S.files(m.data).db, JSON.stringify(one), { mode: 0o600 });
  await m.install([...PEOPLE, '--old-domain', DOMAIN], pkgs[1]);
  await m.up(async (r, url) => {
    assert.equal(url, `https://${RELAY}/relay`);
    for (const u of [url, `https://${DOMAIN}/relay`]) assert.match(await signUp(r, u, newKey()), /^(no_room|bad_signature)$/);
    assert.deepEqual([S.byThemselves(r.db).length, Object.keys(r.db.machines)], [0, ['AAAAAAAAAAAAAAAAAAAAAA']]);
  });
});
