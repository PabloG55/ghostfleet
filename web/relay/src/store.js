// web/relay/src/store.js — what this phone keeps, in IndexedDB, and nothing anywhere else.
//
// Three stores (docs/relay.md §6.1, §7):
//   machines  one row per paired machine: where it is (relay, id), the key this phone pinned for
//             it from the QR, this phone's device key for it, the passkey credential id it made
//             there, and the last session token the machine minted. The device key is a
//             non-extractable CryptoKey: IndexedDB stores the key object itself, and no script,
//             this one included, can read its bytes back out (relay.md §6.1).
//   ui        each machine's UI document, under its sha256 (lib/relay/ui-doc.mjs). Used only when
//             the machine names that hash again, so a stale or altered copy is never mounted.
//   settings  per machine, the phone client's own settings (language, the terminal's font, what it
//             last showed): what its localStorage would hold on the tailnet, kept here because the
//             frame it runs in has none (loader.js). Capped, and refused any name that could hold
//             a secret; nothing the frame has is one, and this is where that is enforced.
//   seen      the pairing links this app has acted on, each as a hash of its code (app.js seenKey),
//             so the link the installed app reopens on every cold launch is acted on once. The hash
//             is domain-separated and one-way: it is not the code, nor the key derived from it.
//             While a pairing waits at its passkey, the row also holds this phone's device key for
//             it, non-extractable as in `machines`, for the few minutes the machine still takes it.
// The pairing code is never stored: it lives in the page's memory from the moment the address
// lets go of it until the handshake has used it.
const NAME = 'ghostfleet-relay';
const VERSION = 3;

let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('machines')) d.createObjectStore('machines', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('ui')) d.createObjectStore('ui', { keyPath: 'hash' });
      if (!d.objectStoreNames.contains('seen')) d.createObjectStore('seen', { keyPath: 'hash' });
      if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings', { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { dbp = null; reject(r.error); };
    r.onblocked = () => { dbp = null; reject(new Error('the database is open in an older copy of this app')); };
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    const req = fn(s);
    if (req) req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('aborted'));
  });
}

export const listMachines = async () => ((await tx('machines', 'readonly', (s) => s.getAll())) || [])
  .sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.paired_at - b.paired_at);
export const getMachine = (id) => tx('machines', 'readonly', (s) => s.get(id));
export const putMachine = (m) => tx('machines', 'readwrite', (s) => s.put(m));
export async function deleteMachine(id) {
  await tx('machines', 'readwrite', (s) => s.delete(id));
  await tx('settings', 'readwrite', (s) => s.delete(id));
}
// Read and written in one transaction. As a read and then a write, two patches at once lost the
// first: a sign-in dropped by a lock came back with the next answer's new end time.
export async function patchMachine(id, patch) {
  let next = null;
  await tx('machines', 'readwrite', (s) => {
    const q = s.get(id);
    q.onsuccess = () => { if (q.result) { next = { ...q.result, ...patch }; s.put(next); } };
  });
  return next;
}

export const getDoc = (hash) => tx('ui', 'readonly', (s) => s.get(hash));
// Keeps the documents some machine still names, and this one; drops the rest.
export async function putDoc(hash, text) {
  await tx('ui', 'readwrite', (s) => s.put({ hash, text, at: Date.now() }));
  const keep = new Set((await listMachines()).map((m) => m.ui_hash).filter(Boolean));
  keep.add(hash);
  const all = (await tx('ui', 'readonly', (s) => s.getAllKeys())) || [];
  for (const h of all) if (!keep.has(h)) await tx('ui', 'readwrite', (s) => s.delete(h));
}

export const wasSeen = async (hash) => !!(await tx('seen', 'readonly', (s) => s.get(hash)));
export const markSeen = (hash) => tx('seen', 'readwrite', (s) => s.put({ hash, at: Date.now() }));
export const forgetSeen = (hash) => tx('seen', 'readwrite', (s) => s.delete(hash));
// A pairing this phone is halfway through: its device key, until the machine stops taking it.
// markSeen writes the row without it, which is how one ends.
export const keepHalf = (hash, device, until) => tx('seen', 'readwrite', (s) => s.put({ hash, at: Date.now(), device, until }));
export async function halfPaired(hash) {
  const r = await tx('seen', 'readonly', (s) => s.get(hash));
  return r?.device && r.until > Date.now() ? r.device : null;
}
// The ones whose time ran out with the app closed.
export const dropHalves = () => tx('seen', 'readwrite', (s) => {
  const q = s.getAll();
  q.onsuccess = () => { for (const r of q.result) if (r.device && !(r.until > Date.now())) s.put({ hash: r.hash, at: r.at }); };
});

// One machine's settings, as { name: value }; {} when it has none yet.
export async function getSettings(id) { return ((await tx('settings', 'readonly', (s) => s.get(id))) || {}).kv || {}; }
export const putSettings = (id, kv) => tx('settings', 'readwrite', (s) => s.put({ id, kv, at: Date.now() }));
