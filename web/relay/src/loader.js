// web/relay/src/loader.js — a machine's UI, mounted in a sandboxed frame that has one way out
// (docs/relay.md §7).
//
// THE DOCUMENT. The machine names its current UI by sha256 (GET /api/ui-doc, through the tunnel;
// lib/relay/ui-doc.mjs). A copy kept in IndexedDB under that name is used only when the machine
// names it again, and checked against the name before it is used; any other copy is fetched by its
// name and checked before it is kept. So nothing is ever mounted that this machine did not name in
// this session, and a copy altered in storage is refetched rather than run.
//
// THE FRAME. `sandbox="allow-scripts"`, never allow-same-origin: the document runs with an opaque
// origin, so it has no storage, no cookies and no reach into this page (its parent's DOM, IndexedDB
// and keys are another origin's to it). frame.html's own policy gives it no network at all
// (connect-src 'none', images and fonts from data: only), and this page's frame-src 'self' refuses
// it any navigation off this origin. What it has is ONE MessagePort, handed over with the document,
// and this page answers on that port only: a message posted to this window is not read.
//
// THE PORT, IN 2b. The frame says `hello` and may `ping`; a ping crosses the tunnel to this frame's
// machine and its `pong` comes back. A message that names any other machine is refused here and
// reaches no tunnel. Everything else is refused as not yet supported: the bridge that carries the
// phone client's requests over this port (web/api.js as a transport) is phase 2c.
import { getDoc, putDoc, patchMachine } from './store.js';
import { TunnelError } from './tunnel.js';

const HASH_RE = /^[0-9a-f]{64}$/;
async function sha256hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function uiDocument(tun, m) {
  const r = await tun.request('GET', '/api/ui-doc');
  // A machine from before this route answers its catch-all 404 (relay.md §11, "needs a newer
  // ghostfleet"); anything else that is not a 200 is a failure of its own.
  if (r.status === 404) throw new TunnelError('too_old');
  if (r.status !== 200) throw new TunnelError('ui_failed', { text: r.json()?.text || `HTTP ${r.status}` });
  const hash = r.json()?.hash;
  if (!HASH_RE.test(hash || '')) throw new TunnelError('ui_failed', { text: 'the machine did not name its document' });
  const kept = await getDoc(hash);
  if (kept && typeof kept.text === 'string' && (await sha256hex(new TextEncoder().encode(kept.text))) === hash) {
    if (m.ui_hash !== hash) await patchMachine(m.id, { ui_hash: hash });
    return { hash, text: kept.text, cached: true };
  }
  const d = await tun.request('GET', `/api/ui-doc/${hash}`);
  if (d.status !== 200) throw new TunnelError('ui_failed', { text: d.json()?.text || `HTTP ${d.status}` });
  if ((await sha256hex(d.bytes)) !== hash) throw new TunnelError('ui_failed', { text: 'the document did not match the name the machine gave it' });
  const text = new TextDecoder('utf-8', { fatal: true }).decode(d.bytes);
  await putDoc(hash, text);
  await patchMachine(m.id, { ui_hash: hash });
  return { hash, text, cached: false };
}

// Mount `text` for machine `m` over tunnel `tun` inside `host`. Returns { frame, close }.
// `onGone(why)` is told when the frame is taken down for a reason of its own (it navigated).
export function mount(host, { text, m, tun, onGone, log = () => {} }) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('title', m.name);
  frame.className = 'relay-frame';
  const ch = new MessageChannel();
  const port = ch.port1;
  // boot -> (frame.html loaded, document and port handed over) mounting -> (the document's own
  // load, or a second's grace for an engine that fires none) mounted. Any other load is a
  // navigation of the frame, and the frame is taken down: whatever it navigated to does not get
  // the port, which never leaves this page again.
  let state = 'boot', grace = null, closed = false;
  const close = (why = 'closed') => {
    if (closed) return;
    closed = true;
    clearTimeout(grace);
    try { port.close(); } catch {}
    frame.remove();
    if (why !== 'closed') onGone?.(why);
  };
  frame.addEventListener('load', () => {
    if (closed) return;
    if (state === 'boot') {
      state = 'mounting';
      frame.contentWindow.postMessage({ t: 'gf-doc', doc: text }, '*', [ch.port2]);
      grace = setTimeout(() => { if (state === 'mounting') state = 'mounted'; }, 1000);
      return;
    }
    if (state === 'mounting') { state = 'mounted'; clearTimeout(grace); return; }
    log('the frame navigated away; it was taken down');
    close('navigated');
  });

  let pings = 0;
  const reply = (msg) => { if (!closed) port.postMessage(msg); };
  port.onmessage = async (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object' || typeof d.t !== 'string') return reply({ t: 'refused', reason: 'not a message' });
    // ONE FRAME, ONE MACHINE. A frame may name the machine it belongs to, and nothing else: a
    // message for any other is answered here and reaches no tunnel at all.
    if (d.machine !== undefined && d.machine !== m.id) {
      log(`refused a message from ${m.name}'s frame for another machine`);
      return reply({ t: 'refused', id: d.id ?? d.n ?? null, reason: 'other_machine' });
    }
    if (d.t === 'hello') return reply({ t: 'hello', machine: { id: m.id, name: m.name } });
    if (d.t === 'ping') {
      const n = Number.isSafeInteger(d.n) ? d.n : ++pings;
      try { reply({ t: 'pong', n, ms: await tun.ping(n) }); }
      catch (err) { reply({ t: 'error', n, code: err.code || 'failed' }); }
      return;
    }
    return reply({ t: 'refused', id: d.id ?? null, reason: 'unsupported' });
  };
  frame.src = 'frame.html';
  host.append(frame);
  return { frame, close };
}
