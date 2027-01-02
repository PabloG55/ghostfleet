// test/helpers/stub-forms.mjs — the pages of stub-portal.mjs that are shaped like the forms people
// fill: what a page does to what is typed, how it draws a radio or a checkbox, how many frames it
// carries, and how it turns a browser away. All of it made up. stub-portal serves each at its path.
//
//   /fields        one field for each thing a page does to what is typed into it. "Name", "Notes" and
//                  "Message" (an input, a textarea, a contenteditable) keep it. "Phone" writes it in
//                  its own format whenever its value changes. "Start date" and "Premium" take keys and
//                  nothing else: each keeps its own digits, and puts back what it had when its value
//                  changes any other way, as a mask bound to keydown does. "Birthday" is
//                  input type=date and "Pickup" type=time. "Units" is type=number. "Zip" holds five
//                  characters. "Locked" is emptied by its page at every change. "Total" already
//                  holds "12". "Password" keeps the first eight characters, and "Kept password" all.
//                  "Jumpy date" is "Start date" whose page moves the focus to "Name" at its third key.
//                  "Mirror" becomes 76 dots and what "Kept password" holds, whenever it changes.
//                  keys() is every key the page heard, by field
//   /choices       radios and checkboxes under what a page draws over them, each with a label:
//                  "Plain radio" and "Plain box" as the browser draws them; "Cover" under a span of its
//                  own label; "Zero" of no size, in its label; "Clip" clipped to a pixel, with its label
//                  beside it; "Far" 9999 px off the page, the same; "Terms", whose label is a link but
//                  for its last words; "Wipe", under a label that is all a "Delete all" button;
//                  "Other", under the label of the box beside it, "Spare"; "Veil", with a layer over it and its label;
//                  "Stubborn", which its page unchecks; "Drawn", a div role=checkbox; and
//                  "Reload", which goes to /other when it is checked. pressed() is what else was pressed.
//                  Then three frames of this site with a link in each: "offer 50" with nothing over it,
//                  "offer 51" with a layer over its frame, and "offer 1052" in a frame of the other site
//                  inside a third, under the same kind of layer
//   /quote         a long quote form among ?frames= frames (30), half of this site and half of the
//                  other, every fifth with a frame of the other site inside it: custom radios, a masked
//                  date and phone, and "Get my quote", a POST to /quote (quotes() keeps each body). With
//                  ?stall=1 the page, once it has loaded, puts in a frame that is never answered; with
//                  ?churn=1 it then takes a frame away and puts a new one in every 60 ms, each
//                  answered after 150, so one is always loading. With ?reach=<port> each of its frames asks for
//                  http://127.0.0.1:<port>/part-<its number>
//   /denied        403, "Access Denied"; /denied?soft=1 says it with a 200; /busy-site is a 429; and
//                  /human asks for "I'm not a robot" in a frame. /denied-story is an ordinary page that
//                  talks about both; /human?code=403 asks with that status. agents() is the User-Agent of every request for any of them
//   /nobody?code=  that status and no body at all; with ?to= it sends the browser on there
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px sans-serif;margin:24px;background:#fff;color:#222} label{display:block;margin:8px 0} .row{position:relative;min-height:36px;margin:10px 0}</style></head><body>${body}</body></html>`;

// A field that takes keys and nothing else, as a mask bound to keydown is: its digits are its own,
// and a value set any other way is put back.
const MASK = `
  const keysOnly = (el, most, draw, jumpAt = 0) => {
    let digits = '';
    const show = () => { el.value = digits ? draw(digits) : ''; };
    el.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Tab') return;
      e.preventDefault();
      if (e.key === 'Backspace') digits = el.selectionStart === 0 && el.selectionEnd === el.value.length ? '' : digits.slice(0, -1);
      else if (/^[0-9]$/.test(e.key) && digits.length < most) digits += e.key;
      show();
      if (jumpAt && digits.length === jumpAt) document.getElementById('name').focus();
    });
    el.addEventListener('input', show);
  };
  const asDate = (d) => [d.slice(0, 2), d.slice(2, 4), d.slice(4, 8)].filter(Boolean).join('/');
  const asMoney = (d) => '$' + (Number(d) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const asPhone = (v) => { const d = v.replace(/[^0-9]/g, '').slice(0, 10); return d.length < 4 ? d : '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + (d.length > 6 ? '-' + d.slice(6) : ''); };`;

const fields = () => page('Fields', `<h1>Fields</h1><form method="post" action="/fields">
  <label>Name <input id="name"></label>
  <label>Notes <textarea id="notes"></textarea></label>
  <div id="msg" contenteditable="true" role="textbox" aria-label="Message" style="border:1px solid #999;min-height:24px"></div>
  <label>Phone <input id="phone" type="tel"></label>
  <label>Start date <input id="date" placeholder="mm/dd/yyyy"></label>
  <label>Premium <input id="money"></label>
  <label>Birthday <input id="bday" type="date"></label>
  <label>Pickup <input id="pickup" type="time"></label>
  <label>Units <input id="units" type="number"></label>
  <label>Zip <input id="zip" maxlength="5"></label>
  <label>Locked <input id="locked"></label>
  <label>Total <input id="total" value="12"></label>
  <label>Password <input id="pw" type="password" maxlength="8"></label>
  <label>Kept password <input id="pw2" type="password"></label>
  <label>Jumpy date <input id="jumpy"></label>
  <label>Mirror <input id="mirror"></label>
  <button>Send it</button></form>
  <script>${MASK}
    const $ = (id) => document.getElementById(id);
    keysOnly($('date'), 8, asDate); keysOnly($('money'), 9, asMoney); keysOnly($('jumpy'), 8, asDate, 3);
    $('phone').addEventListener('input', () => { $('phone').value = asPhone($('phone').value); });
    $('mirror').addEventListener('input', () => { $('mirror').value = '.'.repeat(76) + $('pw2').value; });
    $('locked').addEventListener('input', () => { $('locked').value = ''; });
    document.addEventListener('keydown', (e) => { navigator.sendBeacon('/fields/key', e.target.id + ' ' + e.key); }, true);
  </script>`);

const HIDE = {
  zero: 'position:absolute;opacity:0;width:0;height:0',
  clip: 'position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap',
  far: 'position:absolute;left:-9999px',
};
const FACE = 'display:inline-block;padding:8px 14px;border:1px solid #889;border-radius:8px;background:#eef';
const OVER = 'position:absolute;left:0;top:0;width:240px;height:32px;margin:0;background:#dde;display:block;line-height:32px';
const choices = () => page('Choices', `<h1>Choices</h1>
  <label>Plain radio <input type="radio" name="p"></label>
  <div class="row"><label for="plainbox" style="position:absolute;left:0;top:0;margin:0">Plain box</label><input id="plainbox" type="checkbox" style="position:absolute;left:260px;top:4px"></div>
  <div class="row"><label style="${OVER}"><input type="radio" name="c" style="position:absolute;left:100px;top:6px;margin:0"><span style="${OVER}">Cover</span></label></div>
  <div class="row"><label style="${FACE};position:relative"><input type="radio" name="c" style="${HIDE.zero}">Zero</label></div>
  <div class="row"><input id="clip" type="checkbox" style="${HIDE.clip}"><label for="clip" style="${FACE}">Clip</label></div>
  <div class="row"><input id="far" type="checkbox" style="${HIDE.far}"><label for="far" style="${FACE}">Far</label></div>
  <div class="row"><label style="${FACE};position:relative"><input type="checkbox" aria-label="Terms" style="${HIDE.zero}"><a href="/other" style="display:inline-block;width:320px">the terms of the policy</a> agreed</label></div>
  <div class="row"><input id="wipe" type="checkbox" aria-label="Wipe" style="${HIDE.zero}"><label for="wipe" style="display:inline-block;margin:0"><button type="button" style="display:block;width:200px;height:32px" onclick="navigator.sendBeacon('/choices/pressed', 'Delete all')">Delete all</button></label></div>
  <div class="row"><input type="checkbox" aria-label="Other" style="position:absolute;left:100px;top:6px;margin:0"><label for="spare" style="${OVER}">Spare</label><input id="spare" type="checkbox" style="position:absolute;left:260px;top:4px"></div>
  <div class="row"><label for="veil" style="position:absolute;left:0;top:0;margin:0">Veil</label><input id="veil" type="checkbox" style="position:absolute;left:100px;top:4px"><div style="${OVER};opacity:.5"></div></div>
  <label><input id="stubborn" type="checkbox"> Stubborn</label>
  <div id="drawn" role="checkbox" aria-checked="false" tabindex="0" style="${FACE}">Drawn</div>
  <label><input id="reload" type="checkbox" onchange="location = '/other'"> Reload</label>
  <div class="row"><iframe title="open part" width="200" height="30" src="/quote/part?i=50"></iframe></div>
  <div class="row"><iframe title="veiled part" width="200" height="30" src="/quote/part?i=51"></iframe><div style="${OVER};height:36px;opacity:.5"></div></div>
  <div class="row"><iframe title="veiled nest" width="200" height="30" src="/quote/part?i=52&nest=1"></iframe><div style="${OVER};height:36px;opacity:.5"></div></div>
  <script>
    document.getElementById('stubborn').addEventListener('change', (e) => { e.target.checked = false; });
    document.getElementById('drawn').addEventListener('click', (e) => { e.currentTarget.setAttribute('aria-checked', String(e.currentTarget.getAttribute('aria-checked') !== 'true')); });
  </script>`);

const quote = (u, alt) => {
  const n = Math.min(60, Number(u.searchParams.get('frames')) || 30), stall = u.searchParams.has('stall'), churn = u.searchParams.has('churn'), reach = Number(u.searchParams.get('reach')) || 0;
  const frame = (i) => `<iframe title="part ${i}" width="200" height="44" src="${i % 2 ? alt : ''}/quote/part?i=${i}${i % 5 ? '' : '&nest=1'}${reach ? `&reach=${reach}` : ''}"></iframe>`;
  const half = Math.floor(n / 2), all = Array.from({ length: n }, (_, i) => frame(i));
  return page('Get a quote', `<h1>Get a quote</h1><div>${all.slice(0, half).join('')}</div>
    <form method="post" action="/quote"><label>Business name <input name="business"></label>
    <label>Phone <input name="phone" id="phone" type="tel"></label><label>Start date <input name="start" id="date" placeholder="mm/dd/yyyy"></label>
    <fieldset><legend>Do you own the building?</legend>
      <div class="row"><label style="${OVER}"><input type="radio" name="own" value="yes" style="position:absolute;left:100px;top:6px;margin:0"><span style="${OVER}">Yes, I own it</span></label></div>
      <div class="row"><label style="${FACE};position:relative"><input type="radio" name="own" value="no" style="${HIDE.zero}">No, a landlord does</label></div></fieldset>
    <button>Get my quote</button></form><div id="after">${all.slice(half).join('')}</div>
    <script>${MASK}
      keysOnly(document.getElementById('date'), 8, asDate);
      document.getElementById('phone').addEventListener('input', (e) => { e.target.value = asPhone(e.target.value); });
      ${churn ? `let i = 100; addEventListener('load', () => setTimeout(() => setInterval(() => { const after = document.getElementById('after'); after.firstElementChild.remove();
        const f = document.createElement('iframe'); f.title = 'part ' + i; f.width = 200; f.height = 44; f.src = (i % 2 ? '${alt}' : '') + '/quote/part?slow=1&i=' + i++; after.append(f); }, 60), 300));` : ''}
      ${stall ? `addEventListener('load', () => { const f = document.createElement('iframe'); f.title = 'never'; f.src = '/quote/part?stall=1'; document.getElementById('after').append(f); });` : ''}
    </script>`);
};

// What this module keeps between requests, and the one function stub-portal asks: true when the
// request was one of these pages'.
export function forms() {
  const keys = [], pressed = [], quotes = [], agents = [];
  const body = (req) => new Promise((r) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => r(b)); });
  const serve = (req, res, u, alt) => {
    const send = (code, html) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(html); return true; };
    const took = (list) => { body(req).then((b) => { list.push(b); res.writeHead(204); res.end(); }); return true; };
    const p = u.pathname, post = req.method === 'POST';
    if (p === '/fields' && !post) return send(200, fields());
    if (p === '/fields/key' && post) return took(keys);
    if (p === '/choices') return send(200, choices());
    if (p === '/choices/pressed' && post) return took(pressed);
    if (p === '/quote' && !post) return send(200, quote(u, alt));
    if (p === '/quote' && post) { body(req).then((b) => { quotes.push(b); send(200, page('Your quote', '<h1>Your quote is on its way</h1>')); }); return true; }
    if (p === '/quote/part') {
      if (u.searchParams.has('stall')) return true;                        // never answered
      const i = Number(u.searchParams.get('i')) || 0, reach = Number(u.searchParams.get('reach')) || 0;
      if (u.searchParams.has('slow')) { u.searchParams.delete('slow'); setTimeout(() => serve(req, res, u, alt), 150); return true; }
      return send(200, `<!doctype html><title>part ${i}</title><body style="margin:0;font:12px sans-serif"><a href="/other">offer ${i}</a>${u.searchParams.has('nest') ? `<iframe title="inner ${i}" width="80" height="20" src="${alt}/quote/part?i=${i + 1000}${reach ? `&reach=${reach}` : ''}"></iframe>` : ''}${reach ? `<img alt="" width="1" height="1" src="http://127.0.0.1:${reach}/part-${i}">` : ''}`);
    }
    if (['/denied', '/busy-site', '/human', '/denied-story'].includes(p)) agents.push(String(req.headers['user-agent'] || ''));
    if (p === '/denied') return send(u.searchParams.has('soft') ? 200 : 403, page('Access Denied', '<h1>Access Denied</h1><p>You don\'t have permission to access this page on this server.</p>'));
    if (p === '/busy-site') return send(429, page('Slow down', '<h1>Too many requests</h1>'));
    if (p === '/nobody') { const to = u.searchParams.get('to'); res.writeHead(Number(u.searchParams.get('code')), { 'Cache-Control': 'no-store', ...(to ? { Location: to } : {}) }); res.end(); return true; }
    if (p === '/human') return send(Number(u.searchParams.get('code')) || 200, page('One more step', '<h1>One more step</h1><iframe title="reCAPTCHA" src="/human/box" width="320" height="90"></iframe>'));
    if (p === '/human/box') return send(200, '<!doctype html><title>box</title><label><input type="checkbox"> I\'m not a robot</label>');
    if (p === '/denied-story') return send(200, page('Release notes', '<h1>Release notes</h1><p>The access denied page now says why, and the captcha on the contact form is gone.</p><a href="/other">Next</a>'));
    return false;
  };
  return { serve, keys: () => keys.slice(), pressed: () => pressed.slice(), quotes: () => quotes.slice(), agents: () => agents.slice() };
}
