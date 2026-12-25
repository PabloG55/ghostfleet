// test/helpers/stub-apply.mjs — the pages of stub-portal.mjs that are shaped like a long application:
// one whose session ends while nobody works it, in each way a real site ends one, and one of fields that
// do not take text the plain way. All of it made up. stub-portal serves each at its path.
//
//   /apply/<how>     three pages, "About you", "Your work" and "Review and send", each a POST to its own
//                    address that goes on to the next: /apply/<how>/1, /2, /3, then /apply/<how>/sent. Going to
//                    /apply/<how> starts a session (a cookie) and goes to the first page. expire() ends every
//                    session, as the site's own clock would, and what each page then does is its <how>:
//                      dialog     the page asks, over itself, "Are you still there?", with a countdown,
//                                 "Stay signed in" (a POST, counted in stays()) and "Sign out"; at zero it
//                                 goes to /apply/ended. ?idle=<ms> is how long until it asks (600000), and
//                                 &left=<ms> how long it counts (20000)
//                      silent     the page goes to /apply/ended by itself, ?idle=<ms> after it loaded
//                      blank      nothing is said: the next page asked for, or the next thing sent, is the
//                                 first page again, at its own address, with its fields empty
//                      token      what is sent is answered 419, "Page expired"
//                      refused    what is sent is answered 403, "Your form's token is missing or incorrect"
//                      again      what is sent is answered with the same page, its fields empty, and a line
//                                 that says the form expired
//                      signin     what is sent goes to /apply/sign-in, a sign-in page that says why
//                    A page of the first two does at once what its clock would when idleNow() is called in it.
//                    sent() is the body of every POST a live session took, and stays() how often a session
//                    was kept alive
//   /apply/ended     "Your session has ended", with "Start again". It is a 200, as most are
//   /apply/story     an ordinary page that talks about sessions, expired cards and time limits
//   /hard            one field for each way a field does not take text, in one POST form (hard() keeps each
//                    body): "Country", a drawn list that opens on a click (role=combobox); "Plan", a button
//                    that opens one drawn elsewhere on the page; "State", the browser's own select; "City",
//                    which filters as it is typed in, keeps only what is picked from its list and is emptied
//                    when it is left with nothing picked; "Trade", the same with a list that says nothing of
//                    itself (no roles); "Airport", a box to type in inside a wrapper that is the
//                    role=combobox, as older kits draw one; "Start date", a mask bound to its keys, over "mm/dd/yyyy"; "Income",
//                    an amount in cents, the same; "Visit day", read-only, which opens a calendar; "Middle
//                    name", which is not there until "Add a middle name" is pressed; "Company", which its page
//                    makes again as a new element at every change; "Reference", the same at every key, and it
//                    takes only keys; "Member number", in a frame of this site, and "Group number", in one
//                    of the other site; "Agent", turned off until "I have an agent" is ticked; and, 2600 px down,
//                    "Comments" and "Keep me posted by letter", a checkbox a bar at the foot of the window lies over
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:16px sans-serif;margin:24px;background:#fff;color:#222} label{display:block;margin:8px 0}</style></head><body>${body}</body></html>`;

const STATES = ['', 'Arizona', 'Nevada', 'North Carolina', 'Texas'];
const select = (name, label, more = '') => `<label>${label} <select name="${name}"${more}>${STATES.map(s => `<option value="${s.slice(0, 2).toUpperCase()}">${s || 'Choose one'}</option>`).join('')}</select></label>`;
const STEPS = {
  1: { title: 'About you', button: 'Continue', body: `
    <label>Full name <input name="name" required></label>
    <label>Email <input name="email" type="email" required></label>
    <label>Phone <input name="phone" id="phone" type="tel"></label>
    <label>Date of birth <input name="born" type="date" required></label>
    ${select('state', 'State', ' required')}
    <fieldset><legend>How should we reach you?</legend>
      <label><input type="radio" name="reach" value="mail"> By email</label><label><input type="radio" name="reach" value="call"> By phone</label></fieldset>
    <label>Social Security number <input name="ssn" inputmode="numeric" required></label>
    <label>About your household <textarea name="house"></textarea></label>` },
  2: { title: 'Your work', button: 'Continue', body: `
    <label>Employer <input name="employer" required></label>
    <label>Job title <input name="job"></label>
    <label>Yearly income <input name="income"></label>
    <label><input type="checkbox" name="second" value="yes"> I have a second job</label>
    <label>Card number <input name="card" autocomplete="cc-number"></label>` },
  3: { title: 'Review and send', button: 'Send application', body: `
    <label>Anything else we should know? <textarea name="else"></textarea></label>
    <label><input type="checkbox" name="terms" value="yes"> I accept the terms</label>` },
};

const step = (how, n, { idle, left, note = '' } = {}) => page(`${STEPS[n].title} - Acme application`, `<p>Step ${n} of 3</p><h1>${STEPS[n].title}</h1>
  ${note ? `<p role="alert">${note}</p>` : ''}
  <form method="post" action="/apply/${how}/${n}"><input type="hidden" name="token" value="t-${n}">${STEPS[n].body}<button>${STEPS[n].button}</button></form>
  <div id="still"></div>
  <script>
    const phone = document.getElementById('phone');
    if (phone) phone.addEventListener('input', () => { const d = phone.value.replace(/[^0-9]/g, '').slice(0, 10); phone.value = d.length < 4 ? d : '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + (d.length > 6 ? '-' + d.slice(6) : ''); });
    ${how === 'silent' ? `window.idleNow = () => location.replace('/apply/ended'); setTimeout(window.idleNow, ${idle});` : ''}
    ${how === 'dialog' ? `
    const over = () => location.replace('/apply/ended');
    const ask = () => {
      let left = ${left};
      const at = document.getElementById('still');
      at.innerHTML = '<div role="dialog" aria-modal="true" aria-labelledby="still-h" style="position:fixed;inset:0;background:#fffd;display:grid;place-content:center">'
        + '<h2 id="still-h">Are you still there?</h2><p>For your security, your session will end in <span id="left"></span>.</p><button type="button" id="stay">Stay signed in</button><button type="button" id="out">Sign out</button></div>';
      const show = () => { document.getElementById('left').textContent = Math.ceil(left / 1000) + ' seconds'; };
      show();
      const t = setInterval(() => { left -= 250; if (left <= 0) { clearInterval(t); over(); } else show(); }, 250);
      document.getElementById('stay').onclick = () => { clearInterval(t); fetch('/apply/stay', { method: 'POST' }).then(() => { at.innerHTML = ''; }); };
      document.getElementById('out').onclick = over;
    };
    window.idleNow = ask; setTimeout(ask, ${idle});` : ''}
  </script>`);

const ended = () => page('Session ended', '<h1>Your session has ended</h1><p>You were away for a while, so we ended your session to keep your details safe. What you had not sent was not saved.</p><a href="/apply/silent">Start again</a>');
const story = () => page('Help', `<h1>Help with your application</h1><p>Your session ends after 15 minutes. If your card has expired, add a new one. A quote expires after 30 days.</p>
  <h2>What if my session expired?</h2><p>Start again: nothing is lost.</p><form><label>Search help <input name="q"></label></form>`);

const hard = (alt) => page('Hard fields', `<style>.pick{border:1px solid #999;padding:6px;width:240px;display:inline-block} .list{border:1px solid #999;background:#fff;width:240px;margin:0;padding:0;list-style:none} .list>*{padding:6px}
    #bar{position:fixed;left:0;right:0;bottom:0;height:90px;background:#eee;padding:12px}</style>
  <h1>Hard fields</h1><form id="f" method="post" action="/hard">
  <p id="country-l">Country</p><div id="country" class="pick" role="combobox" tabindex="0" aria-labelledby="country-l" aria-haspopup="listbox" aria-expanded="false">Choose one</div><div id="country-at"></div>
  <p id="plan-l">Plan</p><button type="button" id="plan" class="pick" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="plan-l plan">Choose a plan</button>
  ${select('state', 'State')}
  <label>City <input id="city" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off"></label><div id="city-at"></div>
  <label>Trade <input id="trade" autocomplete="off"></label><div id="trade-at"></div>
  <div role="combobox" aria-label="Airport" aria-haspopup="listbox" aria-expanded="false"><input id="airport" type="text" aria-label="Airport" aria-autocomplete="list" autocomplete="off"></div><div id="airport-at"></div>
  <label>Start date <input id="date"></label>
  <label>Income <input id="income"></label>
  <label>Visit day <input id="visit" readonly></label><div id="visit-at"></div>
  <div id="middle-at"><button type="button" id="middle-add">Add a middle name</button></div>
  <label for="company">Company</label><div id="company-at"><input id="company"></div>
  <label for="ref">Reference</label><div id="ref-at"><input id="ref"></div>
  <iframe title="Member" src="/hard/frame?label=Member+number" width="420" height="60"></iframe>
  <iframe title="Group" src="${alt}/hard/frame?label=Group+number" width="420" height="60"></iframe>
  <label><input type="checkbox" id="has-agent"> I have an agent</label>
  <label>Agent <input id="agent" disabled></label>
  <div style="height:2600px"></div>
  <label>Comments <textarea id="comments"></textarea></label>
  <label><input type="checkbox" id="news"> Keep me posted by letter</label>
  <div style="height:58px"></div>
  <button>Send it all</button></form>
  <div id="bar">Need help? Call us.</div>
  <script>
    const $ = (id) => document.getElementById(id);
    const held = window.held = {};
    const list = (at, items, pick, roles = true) => { at.innerHTML = '';
      const ul = document.createElement(roles ? 'ul' : 'div'); ul.className = 'list'; if (roles) ul.setAttribute('role', 'listbox');
      for (const x of items) { const li = document.createElement(roles ? 'li' : 'div'); if (roles) li.setAttribute('role', 'option'); li.textContent = x; li.onmousedown = (e) => { e.preventDefault(); pick(x); at.innerHTML = ''; }; ul.append(li); }
      at.append(ul); };
    $('country').onclick = () => { $('country').setAttribute('aria-expanded', 'true'); list($('country-at'), ['Canada', 'Ecuador', 'United States'], (x) => { held.country = x; $('country').textContent = x; $('country').setAttribute('aria-expanded', 'false'); }); };
    const far = document.createElement('div'); document.body.append(far); far.style.cssText = 'position:absolute;left:420px;top:120px';
    $('plan').onclick = () => { $('plan').setAttribute('aria-expanded', 'true'); list(far, ['Basic', 'Family', 'Complete'], (x) => { held.plan = x; $('plan').textContent = x; $('plan').setAttribute('aria-expanded', 'false'); }); };
    const filter = (id, all, roles) => { const el = $(id), at = $(id + '-at'); let picked = '';
      el.addEventListener('input', () => { picked = ''; delete held[id]; const v = el.value.toLowerCase(); setTimeout(() => { if (el.value) list(at, all.filter(x => x.toLowerCase().includes(v)), (x) => { picked = x; held[id] = x; el.value = x; if (roles) el.setAttribute('aria-expanded', 'false'); }, roles); if (roles) el.setAttribute('aria-expanded', 'true'); }, 120); });
      el.addEventListener('blur', () => { at.innerHTML = ''; if (!picked) el.value = ''; }); };
    filter('city', ['Charleston', 'Charlotte', 'Charlottesville', 'Raleigh'], true);
    filter('trade', ['Baker', 'Bookkeeper', 'Carpenter'], false);
    filter('airport', ['Charlotte (CLT)', 'Quito (UIO)'], true);
    const keysOnly = (el, most, draw, none) => { let d = ''; const show = () => { el.value = d ? draw(d) : none; }; show();
      el.addEventListener('keydown', (e) => { if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Tab') return; e.preventDefault();
        if (e.key === 'Backspace') d = el.selectionStart === 0 && el.selectionEnd === el.value.length ? '' : d.slice(0, -1); else if (/^[0-9]$/.test(e.key) && d.length < most) d += e.key; show(); });
      el.addEventListener('input', show); };
    keysOnly($('date'), 8, (d) => { const t = 'mm/dd/yyyy'.split(''); let i = 0; return t.map(c => (/[mdy]/.test(c) && i < d.length ? d[i++] : c)).join(''); }, 'mm/dd/yyyy');
    keysOnly($('income'), 9, (d) => '$' + (Number(d) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }), '');
    $('visit').onclick = () => { $('visit-at').innerHTML = '<div role="dialog" aria-label="Pick a day">' + [11, 12, 13].map(n => '<button type="button" onclick="document.getElementById(\\'visit\\').value = \\'01/' + n + '/2027\\'; document.getElementById(\\'visit-at\\').innerHTML = \\'\\'">January ' + n + '</button>').join('') + '</div>'; };
    $('middle-add').onclick = () => { $('middle-at').innerHTML = '<label>Middle name <input id="middle"></label>'; };
    const remake = (id, keys) => { const at = $(id + '-at'); let v = '';
      const make = () => { const n = document.createElement('input'); n.id = id; n.value = v; wire(n); at.replaceChildren(n); n.focus(); n.setSelectionRange(v.length, v.length); };
      const wire = (n) => { n.addEventListener('input', () => { if (!keys) v = n.value; make(); });
        if (keys) n.addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.ctrlKey || e.metaKey) return; e.preventDefault(); if (e.key === 'Backspace') v = ''; else if (e.key.length === 1) v += e.key; make(); }); };
      wire($(id)); };
    remake('company', false); remake('ref', true);
    $('has-agent').onchange = (e) => { $('agent').disabled = !e.target.checked; };
  </script>`);

// What this module keeps between requests, and the one function stub-portal asks: true when the
// request was one of these pages'.
export function applications() {
  const live = new Map(), sent = [], hards = [];
  let stays = 0, n = 0;
  const body = (req) => new Promise((r) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => r(b)); });
  const serve = (req, res, u, alt) => {
    const send = (code, html, headers = {}) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(html); return true; };
    const go = (to, headers = {}) => { res.writeHead(303, { Location: to, ...headers }); res.end(); return true; };
    const p = u.pathname, post = req.method === 'POST';
    if (p === '/hard' && !post) return send(200, hard(alt));
    if (p === '/hard') { body(req).then((b) => { hards.push(b); send(200, page('Sent', '<h1>Thank you</h1>')); }); return true; }
    if (p === '/hard/frame') return send(200, `<!doctype html><meta charset="utf-8"><title>part</title><body style="margin:0;font:16px sans-serif"><label>${esc(u.searchParams.get('label') || '')} <input id="n"></label>`);
    if (p === '/apply/ended') return send(200, ended());
    if (p === '/apply/story') return send(200, story());
    if (p === '/apply/sign-in') return send(200, page('Sign in', '<h1>Sign in</h1><p role="alert">Your session has expired. Please sign in again.</p><form method="post" action="/login"><label>Username <input name="username"></label><label>Password <input type="password" name="password"></label><button>Sign in</button></form>'));
    if (p === '/apply/stay' && post) { stays++; res.writeHead(204); res.end(); return true; }
    const m = /^\/apply\/(dialog|silent|blank|token|refused|again|signin)(?:\/([123]|sent))?$/.exec(p);
    if (!m) return false;
    const [, how, at] = m;
    const id = (/(?:^|;\s*)apply=([^;]+)/.exec(req.headers.cookie || '') || [])[1], s = live.get(id);
    if (!at) {
      const made = `a${++n}`;
      live.set(made, { idle: Number(u.searchParams.get('idle')) || 600000, left: Number(u.searchParams.get('left')) || 20000 });
      return go(`/apply/${how}/1`, { 'Set-Cookie': `apply=${made}; Path=/; HttpOnly; SameSite=Lax` });
    }
    if (post) {
      body(req).then((b) => {
        if (s) { sent.push(b); return go(at === '3' ? `/apply/${how}/sent` : `/apply/${how}/${Number(at) + 1}`); }
        if (how === 'token') return send(419, page('Page expired', '<h1>Page expired</h1><p>419</p>'));
        if (how === 'refused') return send(403, page('Forbidden', '<h1>Forbidden</h1><p>Your form\'s token is missing or incorrect. Go back, load the page again and send it again.</p>'));
        if (how === 'signin') return go('/apply/sign-in');
        const made = `a${++n}`;
        live.set(made, { idle: 600000, left: 20000 });
        const cookie = { 'Set-Cookie': `apply=${made}; Path=/; HttpOnly; SameSite=Lax` };
        if (how === 'again') return send(200, step(how, Number(at), { note: 'This form expired before you sent it. Please fill it in again.' }), cookie);
        return go(`/apply/${how}/1`, cookie);
      });
      return true;
    }
    if (at === 'sent') return send(200, page('Sent', '<h1>Your application was sent</h1>'));
    if (!s) {
      if (how === 'dialog' || how === 'silent') return go('/apply/ended');
      if (how === 'signin') return go('/apply/sign-in');
      return at === '1' ? go(`/apply/${how}`) : go(`/apply/${how}/1`);
    }
    return send(200, step(how, Number(at), s));
  };
  return { serve, expire: () => live.clear(), sent: () => sent.slice(), stays: () => stays, hard: () => hards.slice() };
}
