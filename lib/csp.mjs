// lib/csp.mjs — the one Content-Security-Policy string the page is served under.
//
// fleet-serve sends it, and so does every server a browser check uses to serve web/
// (lib/browser.mjs serveDir, and the fake daemon in chat-lands-check): the SAME bytes. The one
// exception is fleet-look, which calls serveDir with csp: false because it photographs any html
// file it is handed, inline script and all, which this policy would refuse. The policy is a header, so a check that serves the
// page without it draws things the real page is refused: the sea's water was drawn with
// data: image masks that a static server let through and the daemon's policy blocked, and every
// row was green while the owner saw a flat pool. A check sees what a person sees only when the
// policy is the same bytes, so there is exactly one place that spells it.
//
// wsHost: the Host the request came in on, already checked against [A-Za-z0-9.:[\]-]+ by the
// caller; it is named for ws:/wss: because CSP2 browsers do not count a same-host WebSocket as
// 'self'. Pass '' when the page opens no socket.
export function contentSecurityPolicy(wsHost = '') {
  return "default-src 'self'; style-src 'self' 'unsafe-inline'; " +
    `connect-src 'self'${wsHost ? ` ws://${wsHost} wss://${wsHost}` : ''}; ` +
    "img-src 'self' blob: data:; media-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
}
