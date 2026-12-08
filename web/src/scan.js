// web/src/scan.js — the page opened from a pairing QR: `…/#pair=<code>` (lib/pair-qr.mjs).
//
// THE CODE IS READ AND TAKEN OUT OF THE ADDRESS AT ONCE, before anything else of the app looks at
// it. A fragment never reaches a server on its own, but one left in the address is in the history,
// in a bookmark, in "share this page", and in what the router would read as a place to go. So it is
// replaced, never pushed, and kept in this module's memory only: not in storage, gone with the page.
//
// A fragment-only navigation does not reload (a camera that reuses an open tab), so the address
// changing is read the same way.
import { normCode } from '../passkey.js';

let held = '', fresh = false;
const subs = new Set();

function take() {
  const h = String(location.hash || '');
  if (!/^#pair=/.test(h)) return;
  held = normCode(new URLSearchParams(h.slice(1)).get('pair'));
  fresh = !!held;
  try { history.replaceState(history.state, '', location.pathname + location.search); } catch {}
  for (const f of subs) f();
}
take();
addEventListener('hashchange', take);

export const scannedCode = () => held;
// True once per scan: the automatic attempt is made once, and a relock does not make it again.
export function spendScan() { const was = fresh; fresh = false; return was; }
export function dropScan() { held = ''; fresh = false; }
export function onScan(f) { subs.add(f); return () => subs.delete(f); }
