// web/relay/src/link.js — the page opened from a relay QR (docs/relay.md §6.2):
//
//   https://<client-host>/#pair=<code>&v=1&r=<relay>&m=<machine id>&k=<machine key>&n=<name>
//
// THE FRAGMENT IS READ AND TAKEN OUT OF THE ADDRESS AT ONCE, before anything else looks at it, as
// the phone client's scan does (web/src/scan.js): replaced, never pushed, so it is not in the
// history, a bookmark, or "share this page", and the code is kept in this module's memory only.
// A fragment never reaches a server, not this app's host and not the relay.
//
// A fragment-only navigation does not reload the page (a camera that reuses an open tab), so a
// change of address is read the same way.
//
// WHICH LINKS ARRIVE WITH THE PAGE. The installed iPhone app opens the address it was added with
// on every cold launch (measured on iOS 26.5, in the web clip itself): the link that brought it,
// with a code long spent. So a link is marked `launch` when the page loaded with it, and the app
// acts on such a link once (app.js handle). One that arrives later, or is pasted, is always acted on.
// What a link says is lib/relay/link.mjs's to read; the address bar and its history are this file's.
import { parse } from '../../../lib/relay/link.mjs';
export { parse, linkHash, fromText } from '../../../lib/relay/link.mjs';

let held = null;
let loading = true;                                           // the first take() is the page's load
const subs = new Set();
function take() {
  const h = String(location.hash || '');
  const launch = loading;
  loading = false;
  if (!/^#pair=/.test(h)) return;
  held = { ...parse(h), launch };
  try { history.replaceState(history.state, '', location.pathname + location.search); } catch {}
  for (const f of subs) f(held);
}
take();
addEventListener('hashchange', take);

// The link this page was opened with, once: the next caller gets null.
export function takeLink() { const l = held; held = null; return l; }
export function onLink(f) { subs.add(f); return () => subs.delete(f); }
