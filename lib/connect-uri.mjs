// lib/connect-uri.mjs: which addresses a connected app may name as its own. One rule for whoever writes one down
// (lib/connect-auth.mjs) and for whoever opens one: the web client, and the phone app, which has no Node. So nothing is imported here.
//
// A redirect or setup URI the owner registers. A URL with a scheme, and never one a page
// could be scripted through. A fragment is refused because the code is appended as a query.
//   React Native's URL leaves the scheme as it was written, where Node's makes it small: 'JavaScript:' was
// none of these on a phone. It also takes anything for a URL, with no scheme at all.
export function uriProblem(u, what = 'redirect') {
  let x;
  try { x = new URL(String(u)); } catch { return `${what} '${u}' is not an absolute URI`; }
  const scheme = x.protocol.toLowerCase();
  if (!scheme) return `${what} '${u}' is not an absolute URI`;
  if (['javascript:', 'data:', 'file:', 'blob:', 'about:', 'vbscript:'].includes(scheme)) return `${what} may not use ${scheme}`;
  if (x.hash) return `${what} may not carry a #fragment`;
  if (x.username || x.password) return `${what} may not carry credentials`;
  if (scheme === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(x.hostname)) return `${what} over plain http is only allowed for localhost`;
  if (/[\s<>"'`\\]/.test(String(u))) return `${what} may not contain spaces, quotes or angle brackets`;
  return '';
}
