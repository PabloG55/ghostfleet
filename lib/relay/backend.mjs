// lib/relay/backend.mjs — which cryptography noise.mjs runs on, in Node.
//
// A file of its own because it names node:crypto. noise.mjs is bundled into the phone's page and into
// the phone app, and the app's bundler (Metro) refuses any file of ours that imports a name it cannot
// read, which is how the page's bundler was kept from looking for the module. Those two pass a backend
// of their own.
import { webcryptoBackend, nodeBackend, backendWorks, NoiseError } from './noise.mjs';

let chosen = null;
export async function defaultBackend() {
  if (chosen) return chosen;
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle) {
    const w = webcryptoBackend(subtle);
    if (await backendWorks(w)) return (chosen = w);
  }
  const n = nodeBackend(await import('node:crypto').then((c) => c.default || c));
  if (!(await backendWorks(n))) throw new NoiseError('backend', 'neither WebCrypto nor node:crypto computes X25519 correctly here');
  return (chosen = n);
}
