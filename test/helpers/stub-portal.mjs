// test/helpers/stub-portal.mjs — a tiny web site to sign in to, for a ghost's browser to be tried on.
//
//   /login         a username, a password and "Sign in" (real autocomplete attributes), which goes on
//                  to /login/code: one six-digit code field and "Verify", which goes on to /inside
//   /inside        only with the session cookie (a cookie with no expiry, as most sign-ins are)
//   /form          a text field and "Send report", a POST this stub counts
//   /other         a link to the same stub under its other name (localhost against 127.0.0.1,
//                  which a browser takes as another site)
//   /framed        /login of that other site in a frame, and /note of this one in another
//   /covered       a button with a see-through layer over the whole page
//   /mask          a password field drawn with -webkit-text-security:none at a known place, so the
//                  value would be readable in a picture, a plain text field, and an "Account" field
//                  for a username to be filled into
//
// start({ username, password, code, seed }) → { base, alt, port, posted(), seen(), close() }. `code`
// is the code /login/code takes (six digits); with `seed`, lib/otp.mjs's code for the seed is taken
// instead, once that module exists.
import http from 'node:http';
import crypto from 'node:crypto';

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px sans-serif;margin:24px;background:#fff;color:#222} label{display:block;margin:8px 0}</style></head><body>${body}</body></html>`;
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export async function start({ username = 'steady-heron', password = 'pw-not-this', code = '123456', seed = null } = {}) {
  let otp = null;
  if (seed) { try { otp = await import('../../lib/otp.mjs'); } catch {} }
  const wantCode = () => (otp && typeof otp.totp === 'function' ? String(otp.totp(seed)) : code);
  const sessions = new Set(), pending = new Set();
  let posted = 0, failed = 0;
  const seen = [];
  const cookie = (req, name) => { const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie || ''); return m ? m[1] : ''; };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (status, html, headers = {}) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(html); };
    const go = (to, headers = {}) => { res.writeHead(303, { Location: to, ...headers }); res.end(); };
    const body = () => new Promise(r => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => r(new URLSearchParams(b))); });
    seen.push(`${req.method} ${u.pathname}`);
    if (u.pathname === '/login' && req.method === 'GET') {
      return send(200, page('Sign in', `<h1>Sign in to the portal</h1>${u.searchParams.has('bad') ? '<p>That did not work.</p>' : ''}
        <form method="post" action="/login">
          <label>Username <input name="username" autocomplete="username"></label>
          <label>Password <input name="password" type="password" autocomplete="current-password"></label>
          <button>Sign in</button>
        </form>`));
    }
    if (u.pathname === '/login' && req.method === 'POST') {
      return body().then((f) => {
        if (f.get('username') !== username || f.get('password') !== password) { failed++; return go('/login?bad=1'); }
        const t = crypto.randomBytes(12).toString('hex');
        pending.add(t);
        go('/login/code', { 'Set-Cookie': `pending=${t}; Path=/; HttpOnly; SameSite=Lax` });
      });
    }
    if (u.pathname === '/login/code' && req.method === 'GET') {
      if (!pending.has(cookie(req, 'pending'))) return go('/login');
      return send(200, page('Enter your code', `<h1>Enter the code from your authenticator</h1>
        <form method="post" action="/login/code">
          <label>Code <input name="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></label>
          <button>Verify</button>
        </form>`));
    }
    if (u.pathname === '/login/code' && req.method === 'POST') {
      return body().then((f) => {
        const p = cookie(req, 'pending');
        if (!pending.has(p) || f.get('otp') !== wantCode()) { failed++; return go('/login/code'); }
        pending.delete(p);
        const s = crypto.randomBytes(16).toString('hex');
        sessions.add(s);
        go('/inside', { 'Set-Cookie': [`session=${s}; Path=/; HttpOnly; SameSite=Lax`, 'pending=; Path=/; Max-Age=0'] });
      });
    }
    if (u.pathname === '/inside') {
      if (!sessions.has(cookie(req, 'session'))) return go('/login');
      return send(200, page('Inside', '<h1>Signed in as the ghost</h1><p>Your invoices are here.</p><a href="/form">Reports</a>'));
    }
    if (u.pathname === '/form' && req.method === 'GET') {
      return send(200, page('Report', `<h1>Monthly report</h1><form method="post" action="/form">
        <label>Note <input name="note"></label><button type="submit">Send report</button></form>`));
    }
    if (u.pathname === '/form' && req.method === 'POST') return body().then(() => { posted++; send(200, page('Sent', '<h1>Report sent</h1>')); });
    if (u.pathname === '/other') {
      const host = String(req.headers.host || '').startsWith('localhost') ? '127.0.0.1' : 'localhost';
      return send(200, page('Other', `<h1>Elsewhere</h1><a href="http://${host}:${port}/login">The other site</a>`));
    }
    if (u.pathname === '/framed') {
      return send(200, page('Framed', `<h1>A page with frames</h1><iframe title="Sign in" src="http://localhost:${port}/login" style="width:600px;height:400px;border:1px solid #999"></iframe>
        <iframe title="Note" src="/note" style="width:300px;height:80px;border:1px solid #999"></iframe>`));
    }
    if (u.pathname === '/covered') {
      return send(200, page('Covered', `<button onclick="document.getElementById('n').textContent='pressed'">Press me</button>
        <p id="n">not pressed</p><div style="position:fixed;inset:0;background:rgba(0,0,0,0.02)"></div>`));
    }
    if (u.pathname === '/note') return send(200, page('Note', '<p>A note from the same site</p>'));
    if (u.pathname === '/mask') {
      // A counter the page keeps of the covers it saw come and go, which the tree reads back. With
      // ?evil=1 the page takes every cover away the moment it appears.
      const evil = u.searchParams.has('evil');
      return send(200, page('Mask', `<h1>Fields</h1>
        <input id="pw" type="password" autocomplete="current-password" aria-label="Password" style="position:fixed;left:40px;top:120px;width:300px;height:40px;font:24px monospace;-webkit-text-security:none;border:1px solid #999;background:#fff;color:#000">
        <input id="plain" aria-label="Plain" value="${esc('a plain field, not covered')}" style="position:fixed;left:40px;top:220px;width:300px;height:40px;font:24px monospace;border:1px solid #999;background:#fff;color:#000">
        <input id="acct" aria-label="Account" style="position:fixed;left:40px;top:320px;width:300px;height:40px;font:24px monospace;border:1px solid #999;background:#fff;color:#000">
        <p id="count" style="position:fixed;left:40px;top:420px">covers seen 0, covers now 0</p>
        <script>
          let seen = 0;
          new MutationObserver(() => {
            const now = document.querySelectorAll('[data-gf-mask]');
            seen = Math.max(seen, now.length);
            ${evil ? 'for (const n of now) n.remove();' : ''}
            const t = 'covers seen ' + seen + ', covers now ' + document.querySelectorAll('[data-gf-mask]').length;
            const c = document.getElementById('count');
            // Only on a change: writing the text is itself a mutation, and would call this again.
            if (c.textContent !== t) c.textContent = t;
          }).observe(document.documentElement, { childList: true, subtree: true });
        </script>`));
    }
    send(404, page('Not here', '<h1>Not here</h1>'));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    port, base: `http://127.0.0.1:${port}`, alt: `http://localhost:${port}`,
    posted: () => posted, failed: () => failed, seen: () => seen.slice(),
    close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
