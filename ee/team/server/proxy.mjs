// server/proxy.mjs — the Team server behind Caddy, in spaces mode (docs/ghosts-team.md §3).
//
// THE ADDRESS a sign-in limit counts against. Behind a reverse proxy every request arrives from
// the proxy's own loopback address, so counting failures by the socket counts the whole company
// as one address: twenty failures by anyone and nobody can sign in for fifteen minutes. The
// client's address is in X-Forwarded-For, but that header is whatever the client wrote, so it
// is believed only when BOTH hold: the operator said there is a proxy (GFW_TRUST_PROXY=1), and
// the request did come from loopback, where that proxy is. And only its LAST entry is taken:
// Caddy appends the address it saw, so the last hop is the one a trusted party wrote and every
// entry before it is the client's own claim.
//
// THE COOKIE gets Secure when the public address is https, so a browser never sends it over
// plain http to the same name. It cannot have it when the address is http (localhost, the
// demo): a Secure cookie set over http is dropped and nobody could stay signed in.
import net from 'node:net';

const loopback = (a) => /^127\./.test(a) || a === '::1' || /^::ffff:127\./i.test(a);

export function clientIp(req, { trust = process.env.GFW_TRUST_PROXY === '1' } = {}) {
  const peer = String(req.socket?.remoteAddress || '');
  if (!trust || !loopback(peer)) return peer;
  const hops = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  const last = hops.at(-1);
  return last && net.isIP(last) ? last : peer;
}

export const secureOrigin = (origin) => /^https:\/\//i.test(String(origin || ''));

// The host a public origin is reached by, for the Host check: Caddy passes the client's Host on.
export function originHost(origin) {
  try { return new URL(String(origin)).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return ''; }
}
