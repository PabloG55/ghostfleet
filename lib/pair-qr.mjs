// lib/pair-qr.mjs — what a pairing QR holds, and how a terminal draws one.
//
// THE PAYLOAD IS pairLink(), and everything that shows a pairing QR calls it: `fleet-serve
// enroll`, the web app's "Connect a phone" sheet, and whatever else shows one later (an
// installer, a relay route). It is the address the phone opens with the one-use enrolment code
// in the URL FRAGMENT. A browser never sends a fragment, so the code reaches no server log, no
// proxy and no Referer; the page reads it and takes it out of the address (web/src/scan.js).
//
// AN ADDRESS IS { kind, url, params? }. `tailnet` is the only kind made here. Another kind (a
// relay) brings its own url, and anything else its page needs goes in `params`, which join the
// fragment beside the code.
//
// phoneAddress() is whether there IS such an address, read from what fleet-serve already holds
// (serve.json's origins, rp_id, bind and tls). A QR that cannot work is never drawn: the caller
// gets `missing` instead, one of the keys of MISSING.
import { qrMatrix } from './qr.mjs';

export const CODE_KEY = 'pair';

export function pairLink(address, code) {
  const frag = new URLSearchParams({ [CODE_KEY]: String(code).replace(/[^A-Za-z0-9]/g, '').toUpperCase(), ...(address.params || {}) });
  return `${String(address.url).replace(/\/+$/, '')}/#${frag}`;
}

export const MISSING = {
  name: 'no HTTPS name a phone can open: set up Tailscale Serve, then fleet-serve init --rp-id <name>.ts.net --origin https://<name>.ts.net',
  tls: 'the server is on the tailnet without a certificate, and a passkey needs HTTPS: tailscale cert <name>.ts.net, then set `tls` in serve.json',
  serve: 'Tailscale Serve is not serving this name: run tailscale serve --bg on the port fleet-serve listens on',
  down: 'the tailnet listener is off: check that Tailscale is running and signed in on this computer',
};

const LOOPBACK = (h) => h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h);
const IS_IP = (h) => h.includes(':') || /^\d+(\.\d+){3}$/.test(h);

// `serve` is `tailscale serve status --json` parsed, or null when it could not be asked: an
// unanswered question is not a "no", because the CLI is often missing from a daemon's PATH.
// `up` is false only when the caller knows its configured listener is not listening.
export function phoneAddress(c, { serve = null, up = true } = {}) {
  let url = null;
  for (const o of c.origins || []) {
    let u;
    try { u = new URL(o); } catch { continue; }
    const h = u.hostname.replace(/^\[|\]$/g, '');
    // A passkey's rp id is a name, never an address, and it has to cover the page's own host.
    if (u.protocol !== 'https:' || LOOPBACK(h) || IS_IP(h)) continue;
    if (c.rp_id && h !== c.rp_id && !h.endsWith(`.${c.rp_id}`)) continue;
    url = u;
    break;
  }
  if (!url) return { missing: 'name' };
  const bind = String(c.bind || '');
  const loop = LOOPBACK(bind);
  if (!loop && !c.tls) return { missing: 'tls' };
  if (!up) return { missing: 'down' };
  // Behind Tailscale Serve the daemon is on loopback, and only Serve makes the name answer.
  if (loop && url.hostname.endsWith('.ts.net') && serve) {
    const at = `${url.hostname}:${url.port || 443}`;
    if (!serve.Web || !serve.Web[at]) return { missing: 'serve' };
  }
  return { address: { kind: 'tailnet', url: url.origin } };
}

// THE SAME PICTURE ON A DARK TERMINAL AND A LIGHT ONE: both colours are set, black ink on
// white paper from the 256-colour cube (the 16 named colours are the theme's to redefine),
// with the four-module quiet zone painted white too. Two rows of modules per line of text.
export const QUIET = 4;
export function terminalQr(text) {
  const m = qrMatrix(text);
  const size = m.length + QUIET * 2;
  const dark = (x, y) => !!m[y - QUIET]?.[x - QUIET];
  const lines = [];
  for (let y = 0; y < size; y += 2) {
    let line = '';
    for (let x = 0; x < size; x++) {
      const top = dark(x, y), bot = y + 1 < size && dark(x, y + 1);
      line += top && bot ? '█' : top ? '▀' : bot ? '▄' : ' ';
    }
    lines.push(`\x1b[38;5;16m\x1b[48;5;231m${line}\x1b[0m`);
  }
  return { text: lines.join('\n'), width: size };
}
