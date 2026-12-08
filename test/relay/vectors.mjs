// test/relay/vectors.mjs — run one published Noise vector through a copy of lib/relay/noise.mjs.
//
// A function and not a test, so that two tests can share it: noise.test.mjs runs the real file,
// and noise-mutants.test.mjs runs copies with one deliberate fault each and asserts that every
// copy FAILS. The second is what makes the first worth anything: a vector check that a broken
// nonce could also pass would prove nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..');
export const NOISE_SRC = path.join(ROOT, 'lib/relay/noise.mjs');
export const VECTORS = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/noise/vectors.json'), 'utf8')).vectors;

const hex = (h) => Uint8Array.from((h || '').match(/../g) || [], (x) => parseInt(x, 16));
const toHex = (u) => Buffer.from(u).toString('hex');
const nameOf = (v) => v.protocol_name || v.name;

// Throws, naming the first thing that differs; returns how many messages it compared.
export async function runVector(N, backend, v) {
  const pattern = nameOf(v).startsWith('Noise_IKpsk2_') ? 'IKpsk2' : 'IK';
  const kp = (h) => backend.keyPairFromPrivate(hex(h));
  const psk = pattern === 'IKpsk2' ? hex((v.init_psks || [])[0]) : null;
  const rpsk = pattern === 'IKpsk2' ? hex((v.resp_psks || [])[0]) : null;
  const ini = await N.Handshake.create({ backend, pattern, initiator: true, prologue: hex(v.init_prologue),
    s: await kp(v.init_static), rs: hex(v.init_remote_static), e: await kp(v.init_ephemeral), psk });
  const rsp = await N.Handshake.create({ backend, pattern, initiator: false, prologue: hex(v.resp_prologue),
    s: await kp(v.resp_static), e: await kp(v.resp_ephemeral), psk: rpsk });
  const same = (what, want, got) => { if (want !== got) throw new Error(`${what}: expected ${want}, got ${got}`); };
  const m = v.messages;
  // Handshake: message 0 initiator → responder, message 1 back.
  const c0 = await ini.writeMessage(hex(m[0].payload));
  same('message 0 ciphertext', m[0].ciphertext, toHex(c0));
  same('message 0 payload', m[0].payload, toHex(await rsp.readMessage(c0)));
  const c1 = await rsp.writeMessage(hex(m[1].payload));
  same('message 1 ciphertext', m[1].ciphertext, toHex(c1));
  same('message 1 payload', m[1].payload, toHex(await ini.readMessage(c1)));
  if (!ini.result || !rsp.result) throw new Error('the handshake did not finish after two messages');
  if (v.handshake_hash) {
    same('handshake hash (initiator)', v.handshake_hash, toHex(ini.result.hash));
    same('handshake hash (responder)', v.handshake_hash, toHex(rsp.result.hash));
  }
  // Transport, alternating as the vectors do: even messages initiator → responder.
  for (let i = 2; i < m.length; i++) {
    const [from, to] = i % 2 === 0 ? [ini.result, rsp.result] : [rsp.result, ini.result];
    const ct = await from.seal(hex(m[i].payload));
    same(`message ${i} ciphertext`, m[i].ciphertext, toHex(ct));
    same(`message ${i} payload`, m[i].payload, toHex(await to.open(ct)));
  }
  return m.length;
}

export const vectorName = (entry) => `${nameOf(entry.vector)} from ${new URL(entry.source.url).pathname.split('/').slice(1, 3).join('/')}`;
