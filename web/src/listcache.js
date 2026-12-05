// web/src/listcache.js — the last project list this phone saw, painted after an unlock while the
// fresh one is read.
//
// WHY IT EXISTS. The first list after an unlock is the slowest read the app makes: the daemon this
// phone talks to asks every paired machine, and a machine with thirty fleets answers in seconds, not
// milliseconds. Until it did, the first page was a skeleton. Last time's list is the right thing to
// show in that gap, said to be last time's (`at`), and replaced the moment the fresh one lands.
//
// THE LOCK STAYS WHOLE. The copy is SEALED: AES-GCM with a key that only the daemon holds and hands
// out only on a live token (fleet-serve /api/list-key). Before the passkey there is no token, so
// there is no key, and what sits in storage is ciphertext and the time it was written. The key is
// kept in this page's memory only, and drop() forgets it when the app locks. A copy the key no longer
// opens (a revoked client, a re-enrolled one, another daemon on the same origin) is thrown away.
//
// Scoped by the daemon's base, as the credential and the token are (passkey.js credKey, api.js).
import * as api from '../api.js';

const LS = 'gf.list';
const REWRITE_MS = 60000;     // an unchanged list is written again at most this often, to move `at`

const where = () => (api.mode() === 'server' && api.baseUrl() ? `${LS}:${api.baseUrl()}` : '');
const subtle = () => (globalThis.crypto && globalThis.crypto.subtle) || null;
// In chunks: one spread of a whole list's bytes is past what an engine takes as arguments.
const enc = (bytes) => {
  const u = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const dec = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

let key = null, keyAt = '', asking = null;
let wrote = { text: '', at: 0 };

async function theKey() {
  const at = where();
  if (!at || !subtle()) return null;
  if (key && keyAt === at) return key;
  if (!asking) {
    asking = (async () => {
      const raw = await api.getListKey().catch(() => null);
      if (!raw) return null;
      const k = await subtle().importKey('raw', dec(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
      key = k; keyAt = at;
      return k;
    })().catch(() => null).finally(() => { asking = null; });
  }
  return asking;
}

// The sealed list, opened: { data, at } or null. Only ever called after the unlock: it needs the key.
export async function open() {
  const at = where();
  if (!at) return null;
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(at) || 'null'); } catch {}
  if (!rec || rec.v !== 1 || typeof rec.iv !== 'string' || typeof rec.ct !== 'string') return null;
  const k = await theKey();
  if (!k) return null;
  try {
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: dec(rec.iv) }, k, dec(rec.ct));
    const j = JSON.parse(new TextDecoder().decode(plain));
    return j && j.data ? { data: j.data, at: Number(j.at) || 0 } : null;
  } catch {
    forget();
    return null;
  }
}

// A fresh list, sealed for next time. Unchanged lists are not rewritten more than once a minute.
export async function seal(data) {
  const at = where();
  if (!at || !data) return;
  const text = JSON.stringify(data);
  const now = Date.now();
  if (text === wrote.text && now - wrote.at < REWRITE_MS) return;
  const k = await theKey();
  if (!k) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify({ data, at: now })));
  try { localStorage.setItem(at, JSON.stringify({ v: 1, iv: enc(iv), ct: enc(ct) })); wrote = { text, at: now }; } catch {}
}

// The app locked: the key leaves memory with the session. The sealed copy stays, unreadable.
export function drop() { key = null; keyAt = ''; wrote = { text: '', at: 0 }; }
export function forget() { const at = where(); try { if (at) localStorage.removeItem(at); } catch {} }
