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
// A SECOND PROXY IN FRONT OF CADDY (a host's own load balancer or reverse proxy) made that last
// hop the same address for everybody: Caddy saw only that proxy, so the whole company was one
// sign-in bucket again, one level up. GFW_TRUSTED_PROXIES names those proxies, addresses or
// CIDRs (the install's --trusted-proxies). The header is then read RIGHT TO LEFT: a hop that is
// one of them was written by the party in front of it, so the walk steps over it, and the first
// hop that is not one is the client. A client can write any entries it likes on the left; none
// is ever reached unless every hop to its right is a proxy named here, so naming nothing (the
// default) trusts nothing beyond the address Caddy saw, which is the rule above unchanged. Caddy
// is told the same list (ee/install layout.mjs), or it would replace the header and the client
// behind the proxy would never reach this far. A hop that is not an address ends the walk at
// the last one believed, which is a proxy's own: it can only ever put a request in that bucket.
//
// THE COOKIE gets Secure when the public address is https, so a browser never sends it over
// plain http to the same name. It cannot have it when the address is http (localhost, the
// demo): a Secure cookie set over http is dropped and nobody could stay signed in.
import net from 'node:net';

const loopback = (a) => /^127\./.test(a) || a === '::1' || /^::ffff:127\./i.test(a);
// An IPv4 address as an IPv6 socket reports it is the IPv4 address.
const bare = (a) => { const v = String(a || '').trim(); return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(v) ? v.slice(7) : v; };

// The list, from a string of addresses and CIDRs separated by commas or spaces. Anything that is
// not one is refused, whole: a list read half-right trusts the wrong thing or nothing, quietly.
export function trustedProxies(spec) {
  const list = new net.BlockList();
  const items = String(spec ?? '').split(/[\s,]+/).filter(Boolean);
  for (const item of items) {
    const [addr, bits, extra] = item.split('/');
    const kind = net.isIP(addr);
    if (!kind || extra !== undefined) throw new Error(`"${item}" is not an address or a CIDR`);
    const type = kind === 4 ? 'ipv4' : 'ipv6';
    if (bits === undefined) { list.addAddress(addr, type); continue; }
    const n = /^\d{1,3}$/.test(bits) ? Number(bits) : NaN;
    if (!(n >= 0 && n <= (kind === 4 ? 32 : 128))) throw new Error(`"${item}" has no prefix length a ${type} CIDR can have`);
    // Every address is a proxy, so the walk always reaches the entry the client wrote first.
    if (n === 0) throw new Error(`"${item}" trusts every address, so any client could choose the address it is counted as`);
    list.addSubnet(addr, n, type);
  }
  return Object.assign(list, { items });
}
const isProxy = (list, a) => { const k = net.isIP(a); return !!k && list.check(a, k === 4 ? 'ipv4' : 'ipv6'); };
// For a caller that passes no list (the server reads it once, at startup, and stops on a bad one):
// a list that does not parse trusts nothing.
let envList = null;
const fromEnv = () => {
  if (envList) return envList;
  try { envList = trustedProxies(process.env.GFW_TRUSTED_PROXIES); } catch { envList = trustedProxies(''); }
  return envList;
};

export function clientIp(req, { trust = process.env.GFW_TRUST_PROXY === '1', proxies = null } = {}) {
  const peer = String(req.socket?.remoteAddress || '');
  if (!trust || !loopback(peer)) return peer;
  const list = proxies ?? fromEnv();
  const hops = String(req.headers['x-forwarded-for'] || '').split(',').map(bare).filter(Boolean);
  let believed = peer;
  for (let i = hops.length - 1; i >= 0; i--) {
    if (!net.isIP(hops[i])) return believed;
    believed = hops[i];
    if (!isProxy(list, believed)) return believed;
  }
  return believed;
}

export const secureOrigin = (origin) => /^https:\/\//i.test(String(origin || ''));

// The host a public origin is reached by, for the Host check: Caddy passes the client's Host on.
export function originHost(origin) {
  try { return new URL(String(origin)).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return ''; }
}
