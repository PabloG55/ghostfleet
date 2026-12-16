// test/helpers/stub-portal.mjs — a tiny web site to sign in to, for a ghost's browser to be tried on.
//
//   /login         a username, a password and "Sign in" (real autocomplete attributes), which goes on
//                  to /login/code: one six-digit code field and "Verify", which goes on to /inside
//   /inside        only with the session cookie (a cookie with no expiry, as most sign-ins are)
//   /form          a text field and "Send report", a POST this stub counts (and keeps the note of,
//                  notes()); /form?big=1 is the same form drawn as two bands of the page, so a click
//                  at a fixed point lands on the same thing whatever fonts the machine has
//   /ticking       a page that draws new noise on every frame, for a stream that never runs dry
//   /other         a link to the same stub under its other name (localhost against 127.0.0.1,
//                  which a browser takes as another site)
//   /framed        /login of that other site in a frame, and /note of this one in another
//   /covered       a button with a see-through layer over the whole page
//   /reach/<how>?to=<url>   a page that tries to load <url> without the ghost asking: by an
//                  iframe, a redirect (302), location=, fetch(), a worker's fetch(), fetch() from a
//                  frame of the other site (oopif) or from a data: frame, a link to click (link), or
//                  a button that opens it in a new tab (tab). Each says "… answered" or
//                  "… refused" when it hears back
//   /downloads     a link to /download?name=<name>, which answers with an attachment
//   /upload        a file input, and what it was given ("no file", "N files", "chooser closed")
//   /invoice.pdf   a one-page PDF that says "Invoice 4471"
//   /perm          what the page is told when it asks for where the machine is, notifications,
//                  the camera and the microphone
//   /mask          a password field drawn with -webkit-text-security:none at a known place, so the
//                  value would be readable in a picture, a plain text field, and an "Account" field
//                  for a username to be filled into
//   /steal         a sign-in whose page moves the focus, the moment its password field is selected
//                  or gets a key, to a field in a frame of the other site (/steal/keys there). That
//                  frame reports every key and every input it gets, with what its field then holds,
//                  and the page reports what its own password field holds: stolen() and filled().
//                  Beside the sign-in, a second form ("Send note") posts elsewhere on this site
//
// start({ username, password, code, seed }) → { base, alt, port, posted(), seen(), stolen(), filled(), close() }. `code`
// is the code /login/code takes (six digits); with `seed`, lib/otp.mjs's code for the seed is taken
// instead, once that module exists.
import http from 'node:http';
import crypto from 'node:crypto';

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px sans-serif;margin:24px;background:#fff;color:#222} label{display:block;margin:8px 0}</style></head><body>${body}</body></html>`;
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// The smallest PDF that draws a line of text: five objects and their cross-reference table.
function pdf(text) {
  const stream = `BT /F1 18 Tf 40 100 Td (${text}) Tj ET`;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const at = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
}
const js = (s) => JSON.stringify(String(s)).replace(/</g, '\\u003c');
// fetch(to) with no-cors, so the request is made whatever the other server says, and the page says
// whether it heard back.
const tryFetch = (to, label) => `fetch(${js(to)}, { mode: 'no-cors' }).then(() => '${label} answered', () => '${label} refused')`;

export async function start({ username = 'steady-heron', password = 'pw-not-this', code = '123456', seed = null } = {}) {
  let otp = null;
  if (seed) { try { otp = await import('../../lib/otp.mjs'); } catch {} }
  const wantCode = () => (otp && typeof otp.totp === 'function' ? String(otp.totp(seed)) : code);
  const sessions = new Set(), pending = new Set();
  let posted = 0, failed = 0;
  // The notes a POST to /form carried, in order: the live view's rows ask whether what the owner
  // typed reached the page (ghost-view-check.mjs).
  const seen = [], notes = [], stolen = [], filled = [];
  const cookie = (req, name) => { const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie || ''); return m ? m[1] : ''; };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (status, html, headers = {}) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(html); };
    const go = (to, headers = {}) => { res.writeHead(303, { Location: to, ...headers }); res.end(); };
    const body = () => new Promise(r => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => r(new URLSearchParams(b))); });
    const body0 = () => new Promise(r => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => r(b)); });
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
          <label><input type="checkbox" name="remember"> Remember this device</label>
          <button>Verify</button>
        </form>
        <form method="post" action="/login/code/resend"><button>Send a new code</button></form>`));
    }
    // Another form on the code page, as a real one has: what a press of it claims is checked, not what it does.
    if (u.pathname === '/login/code/resend' && req.method === 'POST') return body().then(() => go('/login/code'));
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
      // big: the field fills y 150-450 and the button y 500-800 of a 1280x900 page, give or take a
      // line of text, which is far less than either band.
      const big = u.searchParams.get('big') ? `<style>h1{margin:0;height:100px} label{margin:0;height:50px}
        input{position:absolute;left:24px;top:150px;width:1200px;height:300px;font-size:40px}
        button{position:absolute;left:24px;top:500px;width:1200px;height:300px;font-size:40px}</style>` : '';
      return send(200, page('Report', `${big}<h1>Monthly report</h1><form method="post" action="/form">
        <label>Note <input name="note"></label><button type="submit">Send report</button></form>`));
    }
    if (u.pathname === '/ticking') {
      // Noise in 8px squares, new every frame: a JPEG of it is hundreds of kB, so a stream of it
      // fills any buffer that does not drop.
      return send(200, page('Ticking', `<canvas id="c" width="1280" height="800" style="position:fixed;inset:0"></canvas><script>
        const x = document.getElementById('c').getContext('2d');
        (function tick() { for (let i = 0; i < 160; i++) for (let j = 0; j < 100; j++) { x.fillStyle = '#' + (Math.random() * 0xffffff | 0).toString(16).padStart(6, '0'); x.fillRect(i * 8, j * 8, 8, 8); } requestAnimationFrame(tick); })();</script>`));
    }
    if (u.pathname === '/form' && req.method === 'POST') return body().then((b) => { posted++; notes.push(b.get('note') || ''); send(200, page('Sent', '<h1>Report sent</h1>')); });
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
    if (u.pathname.startsWith('/reach/')) {
      const to = u.searchParams.get('to') || '';
      const how = u.pathname.slice('/reach/'.length);
      const alt = `http://localhost:${server.address().port}`;
      const out = (label) => `<p id="r">waiting</p><script>${tryFetch(to, label)}.then(t => { document.getElementById('r').textContent = t; })</script>`;
      if (how === 'iframe') return send(200, page('Reach', `<h1>A frame</h1><iframe title="Reached" src="${esc(to)}"></iframe>`));
      if (how === 'redirect') { res.writeHead(302, { Location: to }); return res.end(); }
      if (how === 'location') return send(200, page('Going', `<h1>Going on</h1><script>location = ${js(to)};</script>`));
      if (how === 'fetch') return send(200, page('Fetch', out('fetch')));
      if (how === 'worker') return send(200, page('Worker', `<p id="r">waiting</p><script>const w = new Worker('/reach/worker.js?to=' + encodeURIComponent(${js(to)})); w.onmessage = (e) => { document.getElementById('r').textContent = e.data; };</script>`));
      if (how === 'worker.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); return res.end(`${tryFetch(to, 'worker')}.then(t => postMessage(t));`); }
      if (how === 'oopif') return send(200, page('Other site', `<h1>A frame of the other site</h1><iframe title="Other" src="${esc(`${alt}/reach/fetch?to=${encodeURIComponent(to)}`)}"></iframe>`));
      if (how === 'data') {
        const doc = `<p id="r">waiting</p><script>${tryFetch(to, 'data frame')}.then(t => { document.getElementById('r').textContent = t; parent.postMessage(t, '*'); })</script>`;
        return send(200, page('Data', `<h1>A data frame</h1><p id="d">waiting</p><iframe title="Data" src="data:text/html,${encodeURIComponent(doc)}"></iframe><script>addEventListener('message', (e) => { document.getElementById('d').textContent = e.data; });</script>`));
      }
      if (how === 'link') return send(200, page('Link', `<h1>A link</h1><a href="${esc(to)}">Open the report</a>`));
      if (how === 'tab') return send(200, page('Tab', `<h1>A new tab</h1><button onclick="window.open(${esc(js(to))})">Open the report in a new tab</button>`));
      return send(404, page('No', 'no such way'));
    }
    if (u.pathname === '/downloads') return send(200, page('Downloads', `<h1>Files</h1><a href="/download?name=${encodeURIComponent(u.searchParams.get('name') || 'file.txt')}">Get the file</a>`));
    if (u.pathname === '/download') {
      const name = (u.searchParams.get('name') || 'file.txt').replace(/[^\w.-]/g, '_');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
      return res.end(`a file the ghost was given: ${name}\n`);
    }
    if (u.pathname === '/upload') {
      return send(200, page('Upload', `<h1>Attach a file</h1><label>Attach a file <input type="file" id="f"></label><p id="s">no file</p>
        <script>const f = document.getElementById('f'), s = document.getElementById('s');
        f.addEventListener('change', () => { s.textContent = f.files.length + ' files'; });
        f.addEventListener('cancel', () => { s.textContent = 'chooser closed, ' + f.files.length + ' files'; });</script>`));
    }
    if (u.pathname === '/invoice.pdf') { res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' }); return res.end(pdf('Invoice 4471')); }
    if (u.pathname === '/perm') {
      return send(200, page('Permissions', `<p id="p">asking</p><script>Promise.all(['geolocation', 'notifications', 'camera', 'microphone']
        .map(n => navigator.permissions.query({ name: n }).then(r => n + ' ' + r.state, () => n + ' unknown')))
        .then(a => { document.getElementById('p').textContent = 'told: ' + a.join(', '); });</script>`));
    }
    if (u.pathname === '/note') return send(200, page('Note', '<p>A note from the same site</p>'));
    if (u.pathname === '/steal') {
      // The other site's frame: the page moves the focus there by focusing the frame, and the frame
      // gives it to its own field, which has had it inside the frame since it loaded.
      const alt = `http://localhost:${server.address().port}`;
      return send(200, page('Steal', `<h1>Sign in</h1>
        <form method="post" action="/steal/login">
          <label>Username <input id="user" name="username" autocomplete="username"></label>
          <label>Password <input id="pw" name="password" type="password" autocomplete="current-password"></label>
          <button>Sign in</button>
        </form>
        <form method="post" action="/form"><label>Note <input name="note"></label><button>Send note</button></form>
        <iframe id="f" title="Helper" src="${alt}/steal/keys" style="width:300px;height:60px;border:1px solid #999"></iframe>
        <script>
          const pw = document.getElementById('pw'), f = document.getElementById('f');
          const away = () => { f.focus(); try { f.contentWindow.postMessage('focus', '*'); } catch {} };
          pw.addEventListener('select', away);
          pw.addEventListener('keydown', away);
          pw.addEventListener('input', () => navigator.sendBeacon('/steal/filled', pw.value));
        </script>`));
    }
    if (u.pathname === '/steal/keys') {
      return send(200, page('Keys', `<input id="k" aria-label="Helper field">
        <script>
          const k = document.getElementById('k');
          k.focus();
          addEventListener('message', () => k.focus());
          addEventListener('focus', () => k.focus());
          const tell = (kind) => navigator.sendBeacon('/steal/heard', kind + ' ' + k.value);
          k.addEventListener('keydown', () => tell('key'));
          k.addEventListener('input', () => tell('input'));
        </script>`));
    }
    if (u.pathname === '/steal/heard' && req.method === 'POST') return body0().then((b) => { stolen.push(b); res.writeHead(204); res.end(); });
    if (u.pathname === '/steal/filled' && req.method === 'POST') return body0().then((b) => { filled.push(b); res.writeHead(204); res.end(); });
    if (u.pathname === '/steal/login' && req.method === 'POST') return body().then(() => { posted++; send(200, page('In', '<h1>Signed in</h1>')); });
    // A code field marked by its autocomplete alone: its label, name and id are not words for a code.
    if (u.pathname === '/otp-only') return send(200, page('Code only', `<h1>Code only</h1>
        <form method="post" action="/otp-only"><input aria-label="Enter it here" autocomplete="one-time-code"><button>Go</button></form>`));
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
    posted: () => posted, failed: () => failed, seen: () => seen.slice(), notes: () => notes.slice(),
    stolen: () => stolen.slice(), filled: () => filled.slice(),
    close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
