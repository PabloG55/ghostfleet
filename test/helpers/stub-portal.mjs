// test/helpers/stub-portal.mjs — a tiny web site to sign in to, for a ghost's browser to be tried on.
//
//   /login         a username, a password and "Sign in" (real autocomplete attributes), which goes on
//                  to /login/code: one six-digit code field and "Verify", which goes on to /inside.
//                  /login?late=<ms> is a form that sends itself that long after its Sign in is pressed
//                  (as a page that checks something first does), and &hold=<ms> puts a hidden field in
//                  it that has the server hold its answer to that POST that long: a navigation that
//                  starts late, and lands later still
//   /ad-frame      "Show more", which changes the page at once, and "Refresh the ad", which reloads the
//                  page's frame <late> ms after the press (?late=, 700 if none) from /slow, which holds
//                  its answer <hold> ms (?hold=, 4000): slow() says how many it was asked and answered
//   /inside        only with the session cookie (a cookie with no expiry, as most sign-ins are)
//   /form          a text field and "Send report", a POST this stub counts (and keeps the note of,
//                  notes()); /form?big=1 is the same form drawn as two bands of the page, so a click
//                  at a fixed point lands on the same thing whatever fonts the machine has
//   /ticking       a page that draws new noise on every frame, for a stream that never runs dry
//   /other         a link to the same stub under its other name (localhost against 127.0.0.1,
//                  which a browser takes as another site)
//   /framed        /login of that other site in a frame, and /note of this one in another
//   /covered       a button with a see-through layer over the whole page
//   /reach/<how>?to=<url>   a page that tries to load <url> without the ghost asking (an image, a POST, a WebSocket too): by an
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
//   /get-login     a sign-in whose form says method=get, so what is in it goes in the address it
//                  goes to; /nomethod-login, the same with no method at all, which is a GET too; and
//                  /formmethod-login, a POST form whose submit button says formmethod=get (with
//                  ?how=image, an image button outside the form, naming it by form=). Each goes to
//                  /get-welcome, which keeps the query it was given: got()
//   /flip-login    a POST sign-in whose form turns into a GET one when flip() is called, and says
//                  so (flipped() is a promise of that): a form changed while a value is on its way
//   /echo-login    a POST sign-in whose next page puts the password in its own address, as a
//                  careless site does: it goes on (303) to /echo?p=<as a form spells it>&q=<as a
//                  script spells it>, and that page says it in its title, its text and a link
//   /swap          a password field in a POST form, and "Show password", which puts a text field in
//                  its place with the value copied over and gives it the focus, and "Copy below",
//                  which clones it as a text field below it; with ?toggle, "Show password" only makes
//                  the same field a text one.
//                  An ordinary "Note" field with a value of its own is beside them. Each is drawn at a
//                  known place (40,120 / 40,220 / 40,320, 300×40) with nothing hiding its text.
//                  /swap-framed is the same page in a frame of this site that fills the window, so
//                  each is at the same place in a picture
//   /reflect       a password field in a POST form (40,120) whose page writes what it holds, as it
//                  changes, into page text: a line (40,220), a line in an open shadow root (40,320),
//                  a line in a frame of this site (/reflect/frame, at 40,420), and a plain "Copy" field
//                  (40,520). An ordinary line that holds nothing is at 40,620. Every line is 24px
//                  monospace, and none goes in the title or the address.
//   /otp-boxes     a code drawn as six one-character boxes in one form (40,120, each 48×48, 8 apart):
//                  the first is autocomplete=one-time-code and takes the whole code, which the page then
//                  spreads one digit to a box. With ?apart, the code goes into a field of its own above
//                  them (40,40) and the six boxes are only the page's copy of it
//   /boxes         five ordinary one-character boxes holding 1 to 5, the same size and place, and no code
//   /settings      an account's "Save changes": a new email, the current password and a new one, two
//                  password fields in one POST form (a password's grant must never cover it)
//   /two           one POST form with "Password" and "Confirm password", and "Continue"
//   /newpw         one POST form whose only password field is autocomplete="new-password": "Create"
//   /login/code?trust  the code page with a type=button "Trust this device" inside its code's form,
//                  which POSTs to /login/trust by fetch: a press in the sign-in's own form that
//                  does not submit it, so no grant covers what it sends
//   /pair          a sign-in ("Sign in", POST /pair/login) and, beside it on the same page, a
//                  "Save profile" form that also POSTs to this site. /pair/login answers 204, so the
//                  page stays as it was and the same form can be pressed a second time
//                  Each of these four records its POST in seen() and changes nothing
//   /press         presses whose element says nothing of sending, each of which then POSTs to
//                  /transfer-do (transfers() keeps each body): a type=button "Confirm move" by
//                  fetch, a form's "Confirm" whose onsubmit sends by fetch and stays, Enter in the one
//                  field of a form with no button ("Quick amount"), a beacon ("Done"), a POST to the
//                  other site ("Finish"), a worker's ("Close"), and a type=button "Continue" that submits
//                  a POST form ("Payee") by script, which is a page load. Two of them keep the page busy for
//                  1.5 s before they POST: as it takes the press ("Check dates"), and from a timer once it
//                  has ("Check times"). Three send after a wait of <late> ms (?late=, 2000 if none): from a timer
//                  ("Confirm later"), from the page it goes to, whose server takes that long to answer
//                  ("Take me on", /press/after: as it loads, or ?then= ms after, and with ?own it sends the
//                  analytics 100 ms later), and to one address for everything ("Check it all", /one, which
//                  the page has sent to by itself: ones() keeps each body). "Look again" sends no order. With
//                  ?alive=<ms> the page keeps itself alive that often (POST /alive), and sends its analytics as it
//                  loads and 2.5 s after "Look again" (POST /collect), and says so if one is refused. Each beat has the
//                  time in it; with &same=1 all are the same to the byte (and beats() keeps what each said).
//                  Beside them, what is only a read: a
//                  "Next" link (/press/next), a GET search (/press/search), and a "Card" field whose
//                  form's button is "Pay now" and sends nothing. #out says what each one heard back
//   /shop          for Skip permissions: "Save" posts a note, "Continue" posts a form to /checkout/pay and
//                  "Confirm" one to /v1/orders; "Go on" sends two looks (/shop/seen) and then an order to
//                  /v1/orders; "Finish" sends an order that only its body names (/shop/graph); "Keep" two looks
//                  at once. "Transferir", "Enviar dinero" and "Done" send an amount to /v1/operations, whose address says
//                  nothing; "Take out" posts a form to /withdraw; "Pack" sends a compressed body and "Attach" a stream
//                  to /shop/blob; "Confirm $20" and "Confirmar $20.00" send a token or a number to /v1/confirm and nothing of
//                  money, and "Blue mug $9.99" is a link to /shop/mug. "Confirm $21" is a link to an empty address, "Confirm $22"
//                  to # and "Confirm $23" to /shop/mug; "Long one" is a name of 397 characters with "Pay $20" at its end, "Plain one" without.
//                  Chrome gives none of the bytes of what "Attach"
//                  sends, as of a file from the disk in a form, which no page can pick by itself. Each is answered 204, and seen() says which arrived
//   /gone?way=     "Put away" POSTs to /transfer-do, ?late= ms after, and what sent it is gone at once, or ?shut= ms
//                  after: its own window ("Another window" opens the page again in one) closes itself (self); a frame
//                  of the other site is taken out of the page (frame); a worker is ended (worker); the page goes to
//                  the other site (site), or sends its own form, a second POST there (form); or a window it opened is
//                  the one that sends, and is closed by it (opener). ?how= is what it sends by: a fetch with keepalive
//                  (fetch, if not said), a beacon, or fetchLater (later)
//   /window        a sign-in in a window: "Sign in with a window" opens /login in one of its own, and /inside, once
//                  there, sends its analytics (POST /collect), tells this page, and closes itself
//   /fields, /choices, /quote, /denied, /busy-site, /human, /denied-story, /nobody
//                  the shapes of the forms people fill: test/helpers/stub-forms.mjs says what each is
//   /apply/…, /hard
//                  a long application whose session ends, and fields that do not take text the plain way:
//                  test/helpers/stub-apply.mjs says what each is
//
// start({ username, password, code, seed, now }) → { base, alt, port, posted(), seen(), stolen(), filled(), got(), flip(), transfers(), ones(), beats(), slow(), forms, apply, close() }. `code`
// is the code /login/code takes (six digits); with `seed`, lib/otp.mjs's code for the seed is taken
// instead, once that module exists: the one of this moment or the one of the 30 s before it, by
// `now` (milliseconds; Date.now if not given).
//   ONE STEP BACK, AS A SITE DOES (RFC 6238 §5.2): a code is made, put in the page and sent, and the
// 30 s can end in between. This stub took only the code of the moment the POST landed, so a sign-in
// that crossed that edge was refused a good code and sent back to /login/code, and its row read as a
// signed-in page that never came. Seen once on a Mac runner; two other sign-ins had each been given a
// wait for a window with room left. A code two steps old, or not due yet, is still refused.
import http from 'node:http';
import crypto from 'node:crypto';
import { forms as formPages } from './stub-forms.mjs';
import { applications } from './stub-apply.mjs';

// THE SUITE'S WAY THROUGH a ghost's browser, which reaches no port of this machine
// (lib/ghost-net.mjs STUB_ENV): ports reserved before anything that reads them starts (the browser's
// tool, fleet-serve's guard), and handed to each stand-in site in turn.
//   A RESERVED PORT IS ONE STILL HELD. These were closed as soon as they were picked and bound
// again by start() later, and in between the port was anybody's: a connection this machine made
// in the meantime can be given it as its own end, and start() then died on EADDRINUSE, unhandled,
// taking its helper's run with it (seen once, on a Linux runner). So each reserving server stays
// listening, and start() takes it over as it is: the port is never let go.
const reserved = [];
export async function reserveStubPorts(n = 4) {
  for (let i = 0; i < n; i++) {
    const s = http.createServer();
    await new Promise(r => s.listen(0, '127.0.0.1', r));
    s.unref();                      // held, not served: one never taken keeps nobody's process alive
    reserved.push(s);
  }
  process.env.GHOSTFLEET_BROWSER_STUB_PORTS = reserved.map(s => s.address().port).join(',');
  return reserved.map(s => s.address().port);
}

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

export async function start({ username = 'steady-heron', password = 'pw-not-this', code = '123456', seed = null, now = Date.now } = {}) {
  let otp = null;
  if (seed) { try { otp = await import('../../lib/otp.mjs'); } catch {} }
  const takes = (c) => {
    if (!otp || typeof otp.totp !== 'function') return c === code;
    const at = now();
    return [at, at - 30000].some(t => c === String(otp.totp(seed, { now: t })));
  };
  const sessions = new Set(), pending = new Set();
  let posted = 0, failed = 0;
  // /slow: how many times it was asked, and how many of those it has answered.
  const slowed = { asked: 0, answered: 0 };
  // The notes a POST to /form carried, in order: the live view's rows ask whether what the owner
  // typed reached the page (ghost-view-check.mjs).
  const seen = [], notes = [], stolen = [], filled = [], got = [], transfers = [], ones = [], beats = [];
  // /flip-login's page waits on /flip/wait, answered when flip() is called; it says it flipped on /flip/done.
  let flipWaiting = [], flipAsked = false, flipDone = null;
  const flipped = new Promise(r => { flipDone = r; });
  const cookie = (req, name) => { const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie || ''); return m ? m[1] : ''; };
  const forms = formPages(), apply = applications();
  const server = reserved.shift()?.ref() || http.createServer();
  server.on('request', (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (status, html, headers = {}) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(html); };
    const go = (to, headers = {}) => { res.writeHead(303, { Location: to, ...headers }); res.end(); };
    const body = () => new Promise(r => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => r(new URLSearchParams(b))); });
    const body0 = () => new Promise(r => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => r(b)); });
    seen.push(`${req.method} ${u.pathname}`);
    if (forms.serve(req, res, u, `http://localhost:${port}`) || apply.serve(req, res, u, `http://localhost:${port}`)) return;
    if (u.pathname === '/login' && req.method === 'GET') {
      const late = Math.max(0, Math.min(Number(u.searchParams.get('late')) || 0, 10000));
      const hold = Math.max(0, Math.min(Number(u.searchParams.get('hold')) || 0, 10000));
      // form.submit() sends the form without its submit event, so the late send happens once.
      const onsubmit = late ? ` onsubmit="event.preventDefault(); const f = this; setTimeout(() => f.submit(), ${late});"` : '';
      return send(200, page('Sign in', `<h1>Sign in to the portal</h1>${u.searchParams.has('bad') ? '<p>That did not work.</p>' : ''}
        <form method="post" action="/login"${onsubmit}>
          <label>Username <input name="username" autocomplete="username"></label>
          <label>Password <input name="password" type="password" autocomplete="current-password"></label>${hold ? `
          <input type="hidden" name="hold" value="${hold}">` : ''}
          <button>Sign in</button>
        </form>`));
    }
    if (u.pathname === '/login' && req.method === 'POST') {
      return body().then((f) => {
        const answer = () => {
          if (req.socket.destroyed) return;
          if (f.get('username') !== username || f.get('password') !== password) { failed++; return go('/login?bad=1'); }
          const t = crypto.randomBytes(12).toString('hex');
          pending.add(t);
          go('/login/code', { 'Set-Cookie': `pending=${t}; Path=/; HttpOnly; SameSite=Lax` });
        };
        const hold = Math.max(0, Math.min(Number(f.get('hold')) || 0, 10000));
        if (hold) setTimeout(answer, hold); else answer();
      });
    }
    if (u.pathname === '/login/code' && req.method === 'GET') {
      if (!pending.has(cookie(req, 'pending'))) return go('/login');
      return send(200, page('Enter your code', `<h1>Enter the code from your authenticator</h1>
        <form method="post" action="/login/code">
          <label>Code <input name="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></label>
          <label><input type="checkbox" name="remember"> Remember this device</label>${u.searchParams.has('trust')
          ? `<button type="button" onclick="fetch('/login/trust', { method: 'POST', body: 'trust' })">Trust this device</button>` : ''}
          <button>Verify</button>
        </form>
        <form method="post" action="/login/code/resend"><button>Send a new code</button></form>`));
    }
    if (u.pathname === '/login/trust' && req.method === 'POST') return body().then(() => { res.writeHead(204); res.end(); });
    // Another form on the code page, as a real one has: what a press of it claims is checked, not what it does.
    if (u.pathname === '/login/code/resend' && req.method === 'POST') return body().then(() => go('/login/code'));
    if (u.pathname === '/login/code' && req.method === 'POST') {
      return body().then((f) => {
        const p = cookie(req, 'pending');
        if (!pending.has(p) || !takes(f.get('otp'))) { failed++; return go('/login/code'); }
        pending.delete(p);
        const s = crypto.randomBytes(16).toString('hex');
        sessions.add(s);
        go('/inside', { 'Set-Cookie': [`session=${s}; Path=/; HttpOnly; SameSite=Lax`, 'pending=; Path=/; Max-Age=0'] });
      });
    }
    if (u.pathname === '/inside') {
      if (!sessions.has(cookie(req, 'session'))) return go('/login');
      return send(200, page('Inside', '<h1>Signed in as the ghost</h1><p>Your invoices are here.</p><a href="/form">Reports</a>'
        + "<script>if (window.name === 'signin' && window.opener) { navigator.sendBeacon('/collect', 'in'); window.opener.postMessage('in', location.origin); window.close(); }</script>"));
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
      if (how === 'post') return send(200, page('Post', `<p id="r">waiting</p><script>fetch(${js(to)}, { method: 'POST', mode: 'no-cors', body: 'x=1' }).then(() => 'post answered', () => 'post refused').then(t => { document.getElementById('r').textContent = t; })</script>`));
      if (how === 'img') return send(200, page('Image', `<p id="r">waiting</p><img alt="Reached" src="${esc(to)}" onload="r.textContent='img answered'" onerror="r.textContent='img refused'">`));
      if (how === 'ws') return send(200, page('Socket', `<p id="r">waiting</p><script>const w = new WebSocket(${js(to)}); w.onopen = () => { r.textContent = 'ws answered'; }; w.onclose = () => { if (r.textContent === 'waiting') r.textContent = 'ws refused'; };</script>`));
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
    if (u.pathname === '/ad-frame') {
      const late = Math.max(0, Math.min(Number(u.searchParams.get('late') ?? 700) || 0, 10000));
      const hold = Math.max(0, Math.min(Number(u.searchParams.get('hold') ?? 4000) || 0, 10000));
      return send(200, page('Account', `<h1>Your account</h1><p id="out">Ready</p>
        <button type="button" onclick="document.getElementById('out').textContent = 'More shown'">Show more</button>
        <button type="button" onclick="setTimeout(() => { document.getElementById('ad').src = '/slow?hold=${hold}&amp;n=' + Date.now(); }, ${late})">Refresh the ad</button>
        <iframe title="Ad" id="ad" src="/note" style="width:300px;height:80px;border:1px solid #999"></iframe>`));
    }
    if (u.pathname === '/slow') {
      slowed.asked++;
      const hold = Math.max(0, Math.min(Number(u.searchParams.get('hold')) || 0, 10000));
      return setTimeout(() => { if (req.socket.destroyed) return; slowed.answered++; send(200, page('Ad', '<p>An ad</p>')); }, hold);
    }
    if (u.pathname === '/press') {
      const alt = `http://localhost:${server.address().port}`;
      const ms = (k, d) => Math.max(0, Math.min(Number(u.searchParams.get(k) ?? d) || 0, 20000)), late = ms('late', 2000), alive = ms('alive', 0);
      return send(200, page('Bank', `<h1>Transfer</h1><p id="out">Ready</p>
        <button type="button" id="ct">Confirm move</button>
        <form id="sf"><label>Reference <input name="ref" value="rent"></label><button>Confirm</button></form>
        <form id="lf"><label>Quick amount <input name="amount" value="10"></label></form>
        <button type="button" id="bc">Done</button> <button type="button" id="xo">Finish</button> <button type="button" id="wk">Close</button>
        <button type="button" id="bz">Check dates</button> <button type="button" id="bt">Check times</button>
        <button type="button" id="sl">Confirm later</button> <button type="button" id="aw">Take me on</button> <button type="button" id="on">Check it all</button> <button type="button" id="la">Look again</button>
        <form id="nf" method="post" action="/transfer-do"><label>Payee <input name="payee" value="nav"></label></form><button type="button" id="go">Continue</button>
        <p><a href="/press/next">Next</a></p>
        <form action="/press/search" method="get"><label>Search <input name="q" value="invoices"></label><button>Search</button></form>
        <form id="pf"><label>Card <input name="card" value="4111"></label><button type="submit">Pay now</button></form>
        <script>
          const out = document.getElementById('out');
          const post = (to, body, more = {}) => fetch(to, { method: 'POST', body, ...more }).then(() => { out.textContent = body + ' sent'; }, () => { out.textContent = body + ' failed'; });
          document.getElementById('ct').onclick = () => post('/transfer-do', 'button');
          document.getElementById('go').onclick = () => document.getElementById('nf').submit();
          document.getElementById('sf').onsubmit = (e) => { e.preventDefault(); post('/transfer-do', 'form'); };
          document.getElementById('lf').onsubmit = (e) => { e.preventDefault(); post('/transfer-do', 'enter'); };
          document.getElementById('bc').onclick = () => { out.textContent = navigator.sendBeacon('/transfer-do', 'beacon') ? 'beacon queued' : 'beacon refused'; };
          document.getElementById('xo').onclick = () => post(${js(`${alt}/transfer-do`)}, 'other', { mode: 'no-cors' });
          document.getElementById('wk').onclick = () => {
            const src = 'fetch(' + JSON.stringify(location.origin + '/transfer-do') + ', { method: "POST", body: "worker" }).then(() => postMessage("worker sent"), () => postMessage("worker failed"))';
            const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
            w.onmessage = (m) => { out.textContent = m.data; };
          };
          const busy = (ms) => { const end = performance.now() + ms; while (performance.now() < end); };
          document.getElementById('bz').onclick = () => { busy(1500); post('/transfer-do', 'busy'); };
          document.getElementById('bt').onclick = () => { setTimeout(() => { busy(1500); post('/transfer-do', 'busy after'); }, 0); };
          document.getElementById('sl').onclick = () => { setTimeout(() => post('/transfer-do', 'later'), ${late}); };
          document.getElementById('aw').onclick = () => { location.href = '/press/after?hold=${late}&then=${ms('then', 0)}${u.searchParams.has('own') ? '&own=1' : ''}'; };
          // The three ways a body is made, and one that a page gives as a file.
          const parts = (o) => { const f = new FormData(); for (const k in o) f.append(k, o[k]); return f; };
          const one = (op, action) => { for (const body of [JSON.stringify({ operationName: op, variables: { at: Date.now() } }), new URLSearchParams({ at: Date.now(), action }), parts({ at: Date.now(), action })]) fetch('/one', { method: 'POST', body }).catch(() => {}); };
          if (${u.searchParams.has('one')}) one('Status', 'heartbeat');
          document.getElementById('on').onclick = () => { setTimeout(() => { one('PlaceOrder', 'order'); navigator.sendBeacon('/one', new Blob(['{"action":"order"}'], { type: 'text/plain' })); one('Status', 'heartbeat'); }, ${late}); };
          const own = (to, body = 'at ' + Date.now()) => fetch(to, { method: 'POST', body, keepalive: true }).catch(() => { document.title = 'One of its own was refused'; });
          document.getElementById('la').onclick = () => { out.textContent = 'Looked at ' + Date.now(); if (${alive}) setTimeout(() => own('/collect'), 2500); };
          if (${alive}) { own('/collect'); setInterval(() => own('/alive'${u.searchParams.has('same') ? ", 'here'" : ''}), ${alive}); }
          document.getElementById('pf').onsubmit = (e) => { e.preventDefault(); out.textContent = 'Paid'; };
        </script>`));
    }
    if (u.pathname === '/gone' || u.pathname === '/gone/part') {
      const at = (k) => Math.max(0, Math.min(Number(u.searchParams.get(k)) || 0, 20000)), way = String(u.searchParams.get('way')), how = String(u.searchParams.get('how')).replace(/\W/g, '');
      const write = `const write = (w) => { const to = w.location.origin + '/transfer-do'; ${how === 'beacon' ? "w.navigator.sendBeacon(to, 'gone')" : how === 'later' ? "w.fetchLater(to, { method: 'POST', body: 'gone' })" : "w.fetch(to, { method: 'POST', body: 'gone', keepalive: true }).catch(() => {})"}; };`;
      if (u.pathname === '/gone/part') return send(200, page('Part', `<p>A part of the page</p><script>${write} onmessage = (e) => { write(window); e.source.postMessage('sent', '*'); };</script>`));
      const then = (what) => (at('shut') ? `setTimeout(() => { ${what} }, ${at('shut')});` : what);
      const ways = { self: `write(window); ${then('window.close();')}`, site: `write(window); location.href = ${js(`http://localhost:${server.address().port}/press/next`)};`, form: "write(window); document.getElementById('own').submit();",
        frame: `const f = document.getElementById('part'); onmessage = () => { ${then('f.remove();')} }; f.contentWindow.postMessage('send', '*');`,
        worker: `const w = new Worker(URL.createObjectURL(new Blob(['fetch(' + JSON.stringify(location.origin + '/transfer-do') + ', { method: "POST", body: "gone", keepalive: true }).catch(() => {}); postMessage("sent")'], { type: 'text/javascript' }))); w.onmessage = () => { ${then('w.terminate();')} };`,
        opener: `const w = window.open('/press/next'), t = setInterval(() => { if (w.location.pathname !== '/press/next' || w.document.readyState !== 'complete') return; clearInterval(t); write(w); ${then('w.close();')} }, 20);` };
      return send(200, page('Draft', `<h1>Your draft</h1><button type="button" id="go">Put away</button> <button type="button" id="an">Another window</button>
        <form id="own" method="post" action="/transfer-do"><input name="own" value="form"></form>${way === 'frame' ? `<iframe id="part" title="Part" src="http://localhost:${server.address().port}/gone/part?how=${how}"></iframe>` : ''}
        <script>${write}
          document.getElementById('an').onclick = () => { window.open('/gone' + location.search); };
          document.getElementById('go').onclick = () => { ${at('late') ? `setTimeout(() => { ${ways[way] || ''} }, ${at('late')});` : ways[way] || ''} };</script>`));
    }
    if (u.pathname === '/window') return send(200, page('Shop', `<h1>Your basket</h1><p id="out">Not signed in</p><button type="button" id="in">Sign in with a window</button>
        <script>document.getElementById('in').onclick = () => { window.open('/login', 'signin'); }; onmessage = (e) => { if (e.origin === location.origin && e.data === 'in') document.getElementById('out').textContent = 'Signed in, in its window'; };</script>`));
    if (u.pathname === '/press/after') {
      const hold = Math.max(0, Math.min(Number(u.searchParams.get('hold')) || 0, 20000));
      const then = Math.max(0, Math.min(Number(u.searchParams.get('then')) || 0, 20000)), go = "fetch('/transfer-do', { method: 'POST', body: 'arrived' }).catch(() => {});";
      const own = u.searchParams.has('own') ? `setTimeout(() => navigator.sendBeacon('/collect', 'at ' + Date.now()), ${then + 100});` : '';
      return setTimeout(() => { if (!req.socket.destroyed) send(200, page('Payment', `<h1>Taking your payment</h1><script>${then ? `setTimeout(() => { ${go} }, ${then});` : go}${own}</script>`)); }, hold);
    }
    if (['/one', '/alive', '/collect'].includes(u.pathname) && req.method === 'POST') return body0().then((b) => { if (u.pathname === '/one') ones.push(b); if (u.pathname === '/alive') beats.push(b); res.writeHead(204); res.end(); });
    if (u.pathname === '/shop') {
      return send(200, page('Basket', `<h1>Your basket</h1><form method="post" action="/shop/note"><input name="n" aria-label="Note" value="x"><button>Save</button></form>
        <form method="post" action="/checkout/pay"><input type="hidden" name="n" value="1"><button>Continue</button></form>
        <form method="post" action="/v1/orders"><input type="hidden" name="n" value="1"><button>Confirm</button></form>
        <button type="button" id="go">Go on</button> <button type="button" id="op">Finish</button> <button type="button" id="ok">Keep</button>
        <form method="post" action="/withdraw"><input type="hidden" name="n" value="1"><button>Take out</button></form>
        <button type="button" class="op">Transferir</button> <button type="button" class="op">Enviar dinero</button> <button type="button" class="op">Done</button>
        <button type="button" id="zip">Pack</button> <button type="button" id="file">Attach</button>
        <button type="button" id="c1">Confirm $20</button> <button type="button" id="c2">Confirmar $20.00</button> <a href="/shop/mug">Blue mug $9.99</a>
        <a href="">Confirm $21</a> <a href="#">Confirm $22</a> <a href="/shop/mug">Confirm $23</a>
        <button type="button" class="long">Long one, ${'every item in the basket, '.repeat(14)}total with tax: Pay $20</button> <button type="button" class="long">Plain one, ${'every item in the basket, '.repeat(14)}total with tax</button> <p id="out">Nothing yet</p>
        <script>const post = (to, body) => fetch(to, { method: 'POST', body }).then(() => 1, () => 0), say = (x) => { document.getElementById('out').textContent = x; };
          document.getElementById('go').onclick = async () => { await post('/shop/seen', 'a look'); await post('/shop/seen', 'another'); say('order ' + await post('/v1/orders', 'n=1')); };
          document.getElementById('op').onclick = async () => { say('sent ' + await post('/shop/graph', JSON.stringify({ operationName: 'PlaceOrder', variables: { n: 1 } }))); };
          document.getElementById('ok').onclick = async () => { await Promise.all([post('/shop/seen', 'one'), post('/shop/seen', 'two')]); say('kept'); };
          for (const b of document.querySelectorAll('.op')) b.onclick = async () => say('sent ' + await post('/v1/operations', JSON.stringify({ to: 'ana', amount: '20.00' })));
          document.getElementById('c1').onclick = async () => say('sent ' + await post('/v1/confirm', JSON.stringify({ token: 'a81f', step: 3 })));
          document.getElementById('c2').onclick = async () => say('sent ' + await post('/v1/confirm', JSON.stringify({ operationId: '77' })));
          document.getElementById('zip').onclick = async () => { const z = new Blob(['{"n":1}']).stream().pipeThrough(new CompressionStream('gzip')); say('sent ' + await post('/shop/blob', await new Response(z).arrayBuffer())); };
          document.getElementById('file').onclick = async () => say('sent ' + await fetch('/shop/blob', { method: 'POST', duplex: 'half', body: new Blob(['{"n":1}']).stream() }).then(() => 1, () => 0));</script>`));
    }
    if (u.pathname === '/shop/mug') return send(200, page('Blue mug', '<h1>Blue mug</h1>'));
    if (/^\/(shop\/(note|seen|graph|blob)|checkout\/pay|withdraw|v1\/(orders|operations|confirm))$/.test(u.pathname) && req.method === 'POST') return body0().then(() => { res.writeHead(204); res.end(); });
    if (u.pathname === '/press/next') return send(200, page('Page 2', '<h1>Page 2 of the transfers</h1>'));
    if (u.pathname === '/press/search') return send(200, page('Results', `<h1>Results for ${esc(u.searchParams.get('q') || '')}</h1>`));
    if (u.pathname === '/transfer-do' && req.method === 'POST') return body0().then((b) => { transfers.push(b); res.writeHead(204); res.end(); });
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
    // Forms a password can be put into that are not a sign-in, and a sign-in with another form beside it.
    if (u.pathname === '/settings' && req.method === 'GET') return send(200, page('Settings', `<h1>Account settings</h1>
        <form method="post" action="/settings-save"><label>New email <input name="email"></label>
          <label>Current password <input type="password" name="current"></label><label>New password <input type="password" name="new"></label>
          <button>Save changes</button></form>`));
    if (u.pathname === '/two' && req.method === 'GET') return send(200, page('Confirm', `<h1>Confirm it</h1>
        <form method="post" action="/two"><label>Password <input type="password" name="a"></label>
          <label>Confirm password <input type="password" name="b"></label><button>Continue</button></form>`));
    if (u.pathname === '/newpw' && req.method === 'GET') return send(200, page('New account', `<h1>A new account</h1>
        <form method="post" action="/newpw"><label>Password <input type="password" name="pw" autocomplete="new-password"></label><button>Create</button></form>`));
    if (u.pathname === '/pair' && req.method === 'GET') return send(200, page('Sign in', `<h1>Sign in</h1>
        <form method="post" action="/pair/login"><label>Username <input name="username" autocomplete="username"></label>
          <label>Password <input type="password" name="password" autocomplete="current-password"></label><button>Sign in</button></form>
        <form method="post" action="/pair/profile"><label>Display name <input name="name"></label><button>Save profile</button></form>`));
    if (u.pathname === '/pair/login' && req.method === 'POST') return body().then(() => { res.writeHead(204); res.end(); });
    // An email change: a new email typed beside the current password, one password field, no new
    // password: a sign-in by every count but what was typed into it.
    if (u.pathname === '/email' && req.method === 'GET') return send(200, page('Email', `<h1>Change your email</h1>
        <form method="post" action="/email-save"><label>New email <input name="email"></label>
          <label>Current password <input type="password" name="current" autocomplete="current-password"></label><button>Save changes</button></form>`));
    // A sign-in whose button is type=button and signs in by fetch: its form is never submitted, and
    // the write the press sends is what carries the password. A POST form, which a password is
    // filled into; a GET one is refused the fill. Not under /api/, which on a loopback port is
    // refused as the fleet's own (lib/ghost-browser.mjs).
    if (u.pathname === '/js-login' && req.method === 'GET') return send(200, page('Sign in', `<h1>Sign in by script</h1>
        <form method="post" action="/js-login" onsubmit="return false"><label>Username <input id="u" name="username" autocomplete="username"></label>
          <label>Password <input id="p" type="password" name="password" autocomplete="current-password"></label>
          <button type="button" id="go">Sign in</button></form><p id="said"></p>
        <script>document.getElementById('go').onclick = () => fetch('/session', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ username: document.getElementById('u').value, password: document.getElementById('p').value }) })
          .then(r => { document.getElementById('said').textContent = r.ok ? 'Signed in by script' : 'That did not work'; }).catch(() => {});</script>`));
    if (u.pathname === '/session' && req.method === 'POST') {
      return body().then((f) => { const ok = f.get('username') === username && f.get('password') === password; if (!ok) failed++; res.writeHead(ok ? 200 : 401); res.end(); });
    }
    if (['/settings-save', '/email-save', '/two', '/newpw', '/pair/profile'].includes(u.pathname) && req.method === 'POST') {
      return body().then(() => send(200, page('Done', '<h1>Done</h1>')));
    }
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
    const signin = (open, close) => page('Sign in', `<h1>Sign in</h1>${open}
          <label>Username <input name="username" autocomplete="username"></label>
          <label>Password <input name="password" type="password" autocomplete="current-password"></label>
          ${close}`);
    if (u.pathname === '/get-login') return send(200, signin('<form method="get" action="/get-welcome">', '<button>Sign in</button></form>'));
    if (u.pathname === '/nomethod-login') return send(200, signin('<form action="/get-welcome">', '<button>Sign in</button></form>'));
    if (u.pathname === '/formmethod-login') {
      return send(200, u.searchParams.get('how') === 'image'
        ? signin('<form id="f" method="post" action="/login">', '<button type="button">Help</button></form><input type="image" form="f" formmethod="get" formaction="/get-welcome" alt="Sign in">')
        : signin('<form method="post" action="/login">', '<button formmethod="get" formaction="/get-welcome">Sign in</button></form>'));
    }
    if (u.pathname === '/get-welcome') { got.push(u.search); return send(200, page('Welcome', '<h1>Welcome</h1>')); }
    if (u.pathname === '/flip-login') {
      return send(200, signin('<form id="f" method="post" action="/login">', `<button>Sign in</button></form>
        <script>fetch('/flip/wait').then(() => { document.getElementById('f').setAttribute('method', 'get'); navigator.sendBeacon('/flip/done', 'get'); });</script>`));
    }
    if (u.pathname === '/flip/wait') { if (flipAsked) return send(200, 'now'); flipWaiting.push(() => send(200, 'now')); return; }
    if (u.pathname === '/flip/done' && req.method === 'POST') return body0().then(() => { flipDone(true); res.writeHead(204); res.end(); });
    if (u.pathname === '/echo-login' && req.method === 'GET') {
      return send(200, page('Sign in', `<h1>Sign in</h1><form method="post" action="/echo-login">
          <label>Password <input name="password" type="password" autocomplete="current-password"></label>
          <button>Sign in</button></form>`));
    }
    if (u.pathname === '/echo-login' && req.method === 'POST') {
      return body().then((f) => { const p = f.get('password') || ''; go(`/echo?p=${new URLSearchParams({ p }).toString().slice(2)}&q=${encodeURIComponent(p)}`); });
    }
    if (u.pathname === '/echo') {
      const p = u.searchParams.get('p') || '';
      return send(200, page(`Welcome ${esc(p)}`, `<h1>Welcome</h1><p>Your password is ${esc(p)}</p><a href="/note?p=${encodeURIComponent(p)}">Go on as ${esc(p)}</a>`));
    }
    if (u.pathname === '/swap') {
      const at = (top) => `position:fixed;left:40px;top:${top}px;width:300px;height:40px;font:24px monospace;-webkit-text-security:none;border:1px solid #999;background:#fff;color:#000`;
      const show = u.searchParams.has('toggle') ? "pw().type = 'text'; pw().focus();"
        : "const n = document.createElement('input'); n.id = 'pw'; n.setAttribute('aria-label', 'Password'); n.style.cssText = pw().style.cssText; n.value = pw().value; pw().replaceWith(n); n.focus();";
      return send(200, page('Swap', `<h1>Sign in</h1>
        <form method="post" action="/swap"><input id="pw" type="password" autocomplete="current-password" aria-label="Password" style="${at(120)}"></form>
        <button id="show" style="position:fixed;left:400px;top:120px">Show password</button>
        <button id="copy" style="position:fixed;left:400px;top:220px">Copy below</button>
        <input id="note" aria-label="Note" value="an ordinary note" style="${at(320)}">
        <script>
          const pw = () => document.getElementById('pw');
          document.getElementById('show').onclick = () => { ${show} };
          document.getElementById('copy').onclick = () => { const c = pw().cloneNode(); c.type = 'text'; c.id = 'copy'; c.setAttribute('aria-label', 'Copy'); c.style.top = '220px'; document.body.append(c); };
        </script>`));
    }
    if (u.pathname === '/reflect') {
      const line = (top) => `position:fixed;left:40px;top:${top}px;margin:0;font:24px/32px monospace;color:#000;white-space:pre`;
      return send(200, page('Reflect', `<h1>Sign in</h1>
        <form method="post" action="/reflect"><input id="pw" type="password" autocomplete="current-password" aria-label="Password"
          style="position:fixed;left:40px;top:120px;width:300px;height:40px;font:24px monospace;border:1px solid #999"></form>
        <p id="out" style="${line(220)}"></p>
        <div id="host" style="position:fixed;left:40px;top:320px"></div>
        <iframe id="fr" title="Echo" src="/reflect/frame" style="position:fixed;left:40px;top:420px;width:700px;height:60px;border:0"></iframe>
        <input id="copy" aria-label="Copy" style="position:fixed;left:40px;top:520px;width:300px;height:40px;font:24px monospace;border:1px solid #999">
        <p style="${line(620)}">an ordinary line</p>
        <script>
          const root = document.getElementById('host').attachShadow({ mode: 'open' });
          root.innerHTML = '<p id="s" style="${line(0).replace('position:fixed;left:40px;top:0px;', '')}"></p>';
          const pw = document.getElementById('pw');
          pw.addEventListener('input', () => {
            const v = pw.value;
            document.getElementById('out').textContent = v;
            root.getElementById('s').textContent = v;
            document.getElementById('fr').contentDocument.getElementById('o').textContent = v;
            document.getElementById('copy').value = v;
          });
        </script>`));
    }
    if (u.pathname === '/reflect/frame') {
      return send(200, `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#fff}</style></head><body><p id="o" style="margin:0;font:24px/32px monospace;color:#000;white-space:pre"></p></body></html>`);
    }
    if (u.pathname === '/otp-boxes' || u.pathname === '/boxes') {
      const box = (i, attrs) => `<input id="b${i}" maxlength="1" inputmode="numeric" aria-label="Box ${i + 1}" ${attrs}
        style="position:fixed;left:${40 + i * 56}px;top:120px;width:48px;height:48px;box-sizing:border-box;font:28px monospace;text-align:center;border:1px solid #999">`;
      if (u.pathname === '/boxes') return send(200, page('Boxes', `<h1>Pick five</h1><form method="post" action="/boxes">${[0, 1, 2, 3, 4].map(i => box(i, `value="${i + 1}"`)).join('')}</form>`));
      const apart = u.searchParams.has('apart');
      const spread = "const v = this.value; if (v.length > 1) [...document.querySelectorAll('[id^=b]')].forEach((b, i) => { b.value = v[i] || ''; });";
      return send(200, page('Verify', `<form method="post" action="/otp-boxes">${apart
        ? `<input id="whole" autocomplete="one-time-code" maxlength="6" aria-label="Verification code" oninput="${spread}" style="position:fixed;left:40px;top:40px;width:300px;height:40px;font:24px monospace">`
          + [0, 1, 2, 3, 4, 5].map(i => box(i, '')).join('')
        : [0, 1, 2, 3, 4, 5].map(i => box(i, i ? '' : `autocomplete="one-time-code" oninput="${spread}"`)).join('')}
        <button style="position:fixed;left:400px;top:200px">Verify</button></form>`));
    }
    if (u.pathname === '/swap-framed') {
      return send(200, page('Swap framed', '<iframe title="Sign in" src="/swap" style="position:fixed;left:0;top:0;width:100%;height:100%;border:0"></iframe>'));
    }
    send(404, page('Not here', '<h1>Not here</h1>'));
  });
  if (!server.listening) await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    port, base: `http://127.0.0.1:${port}`, alt: `http://localhost:${port}`,
    posted: () => posted, failed: () => failed, seen: () => seen.slice(), notes: () => notes.slice(),
    stolen: () => stolen.slice(), filled: () => filled.slice(), got: () => got.slice(), transfers: () => transfers.slice(), ones: () => ones.slice(), beats: () => beats.slice(), slow: () => ({ ...slowed }), forms, apply,
    // Turns /flip-login's form into a GET one; the promise is of its page saying it did (false after 10 s).
    flip: () => { flipAsked = true; for (const w of flipWaiting.splice(0)) w(); return Promise.race([flipped, new Promise(r => setTimeout(() => r(false), 10000))]); },
    close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
