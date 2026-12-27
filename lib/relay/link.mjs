// lib/relay/link.mjs — the link in a relay QR (docs/relay.md §6.2), read and written:
//
//   https://<client-host>/#pair=<code>&v=1&r=<relay>&m=<machine id>&k=<machine key>&n=<name>
//
// Text in and parts out, for the phone's page and the phone app alike: nothing here reads an address
// bar, opens anything or keeps the code. (state.mjs makes the link, on the machine.)
import * as P from './protocol.mjs';

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

// The link's parts, checked, or { bad: true, name } for one that lost part of itself.
export function parse(hash) {
  const f = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const L = { code: f.get('pair') || '', v: f.get('v'), relay: f.get('r') || '', machine: f.get('m') || '', pin: f.get('k') || '',
              name: (f.get('n') || '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 40) || 'this machine' };
  const ok = L.v === '1' && !!P.codeBytes(L.code) && P.ID_RE.test(L.machine) && KEY_RE.test(L.pin) && !!L.relay;
  return ok ? L : { bad: true, name: L.name };
}

// The link as a fragment again, from its parts: what the Safari landing gives back to the address
// for Add to Home Screen to take, and what its Copy button copies (web/relay/src/app.js landing).
export const linkHash = (L) => `#${new URLSearchParams({ pair: L.code, v: '1', r: L.relay, m: L.machine, k: L.pin, n: L.name })}`;

// A link out of pasted text: the whole address, or only its fragment. null when there is none.
export function fromText(text) {
  const t = String(text || '').trim();
  const i = t.indexOf('#pair=');
  return i < 0 ? null : { ...parse(t.slice(i).split(/\s/)[0]), launch: false };
}
