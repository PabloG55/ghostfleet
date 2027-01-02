// test/helpers/reloads.mjs — a load of the phone's app in a check, past the lock, that says so when
// it does not open.
//
//     const r = reloads(b, { mustUntil, button });
//     r.go(url);                            // or the page reloads itself
//     await r.past('the fold is kept');     // the lock's button, the press, the app
//     r.line()                              // how long each load took, for the log
//
// A LOAD THAT DID NOT OPEN READ AS A FAULT OF THE LIST. Both waits after one gave up in silence, so
// the rows after them measured a page that was still on the lock, twice in one run and on one
// platform of three, and nothing said what the page had held. So a wait that runs out throws, and
// what it throws tells the causes apart: the page never answered, its script never ran, the lock had
// no button yet, the button was never pressed, or it was pressed and the lock stayed.
//
// THE LOG IS PUBLIC. Everything read off the page goes through safe() below: no token, no header and
// no query string. When in doubt it masks, since a masked word costs a guess and a printed token
// costs the token.
import { sleep } from '../../lib/browser.mjs';

const MASK = '…', NO_ANSWER = 'was asked for and never answered';
// A word that could be a token: digits among letters at a length no ordinary word has them, a run
// longer than any name, or a pairing code.
const secretish = (w) => w.length > 40 || (w.length >= 8 && /\d/.test(w) && /[a-z]/i.test(w)) || /^[A-Z0-9]{4,}-[A-Z0-9]{4,}$/.test(w) || /^\d{6,}$/.test(w);
// An address as its host and path. Of the fragment only a route of the app's own (`#/…`) is kept.
export function safeUrl(u, base = '') {
  let x; try { x = new URL(u, base || undefined); } catch { return MASK; }
  if (x.protocol === 'about:') return 'about:blank';
  if (!/^https?:$/.test(x.protocol)) return x.protocol + MASK;
  const path = (p) => p.split('/').map(s => (secretish(s) ? MASK : s)).join('/');
  const hash = x.hash.replace(/\?.*$/s, '');
  return `${base ? '' : x.origin}${path(x.pathname)}${/^#\//.test(hash) ? path(hash) : hash ? '#' + MASK : ''}`;
}
// What a page or an error said, on one line. A header, or anything named like a secret, goes with
// the rest of its line; an address loses what follows its path.
export function safe(text, max = 200) {
  const out = String(text ?? '').split(/[\r\n]+/).map(l => l
    .replace(/https?:\/\/[^\s"'<>)]+/g, (u) => safeUrl(u))
    .replace(/\?[^\s"'<>)]+/g, '?' + MASK)
    .replace(/(?<![\w-])((?:proxy-)?authorization|(?:set-)?cookie|x-[\w-]+|[\w-]*(?:token|secret|passw|auth|api-?key|session|code)[\w-]*)(["']?\s*[:=]).*$/i, `$1$2 ${MASK}`)
    .replace(/\b(bearer|basic)\s.*$/i, `$1 ${MASK}`)
    .replace(/[\w+/=~-]+(?:\.[\w+/=~-]+)*/g, (w) => (w.split(/[/.]/).some(secretish) ? MASK : w)))
    .join(' ').replace(/[\s\x00-\x1f]+/g, ' ').trim();
  return out.length > max ? out.slice(0, max) + MASK : out;
}

// `mustUntil(what, fn, ...args)`: the check's own wait, which throws naming `what`.
// `button`: the words on the lock's way past it, as a pattern's source. `sid`: the tab's own
// session, when the browser has more than one.
export function reloads(b, { mustUntil, button, sid = '' }) {
  const took = [];                     // one [lock, app] per load, in ms; null for a wait that ran out
  let doc = '', to = '', errors = [], asked = new Map(), pressed = false, t0 = Date.now();
  const failed = () => [...asked.values()].filter(r => r.bad).map(r => `${r.at} (${r.bad})`);
  const silent = () => [...asked.values()].filter(r => !r.bad && !r.done).map(r => r.at);
  b.onEvent((m, p, from) => {
    if (sid && from !== sid) return;
    if (m === 'Network.requestWillBeSent') {
      // The page itself: what came before it was the last page's.
      if (p.type === 'Document' && p.requestId === p.loaderId) { doc = NO_ANSWER; to = safeUrl(p.request.url + (p.request.urlFragment || '')); errors = []; asked = new Map(); }
      asked.set(p.requestId, { at: safeUrl(p.request.url, p.request.url), doc: p.requestId === p.loaderId });
    } else if (m === 'Network.responseReceived') {
      const r = asked.get(p.requestId); if (!r) return;
      if (r.doc) doc = `answered ${p.response.status}`;
      if (p.response.status >= 400) r.bad = p.response.status;
    } else if (m === 'Network.loadingFinished') { const r = asked.get(p.requestId); if (r) r.done = true; }
    else if (m === 'Network.loadingFailed') {
      const r = asked.get(p.requestId); if (!r) return;
      r.bad ||= safe(p.errorText) || 'failed'; if (r.doc && !/^answered/.test(doc)) doc = `failed: ${r.bad}`;
    } else if (m === 'Runtime.exceptionThrown') errors.push(safe(String(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]));
  });
  // No bodies kept: this listens for a whole run, and only for addresses and how each ended.
  const on = b.call('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });

  // What is on the page. One still being fetched cannot be asked (Chrome holds the call until it
  // comes), and there is nothing on it; one that does not answer is given 5 s.
  const says = async () => {
    if (doc === NO_ANSWER) return `the page ${doc}: address ${to}; its script never ran; no lock drawn; the unlock ${pressed ? 'pressed' : 'not pressed'}`;
    const m = await Promise.race([sleep(5000).then(() => 'no answer in 5 s'), b.evaluate((re) => {
      const card = document.querySelector('.auth-card'), root = document.getElementById('app');
      const js = performance.getEntriesByType('resource').find(r => /\/phone\.js(\?|$)/.test(r.name));
      return { at: location.href, ready: document.readyState, ran: !!(root && (root.__k || root.childElementCount)), js: !!js, lock: !!card,
               button: !!card && [...card.querySelectorAll('button')].some(x => new RegExp(re, 'i').test(x.textContent)),
               busy: !!document.querySelector('.auth[aria-busy="true"]'), app: !!document.querySelector('.app'),
               text: (card || document.body || { innerText: '' }).innerText };
    }, button).catch(e => safe(e.message))]);
    const list = (a) => (a.length ? a.slice(0, 8).join(', ') + (a.length > 8 ? ` and ${a.length - 8} more` : '') : 'none');
    const held = typeof m === 'string' ? `what it held could not be read (${m})` : [
      `address ${safeUrl(m.at)}, ${m.ready}`,
      `its script ${m.ran ? 'ran' : m.js ? 'came and drew nothing' : 'never ran'}`,
      m.lock ? `the lock drawn${m.busy ? ' and busy' : ''}, its button ${m.button ? 'there' : 'missing'}` : 'no lock drawn',
      m.app ? 'the app drawn' : 'no app drawn',
      `the unlock ${pressed ? 'pressed' : 'not pressed'}`,
      `${m.lock ? 'the lock' : 'the page'} said "${safe(m.text)}"`].join('; ');
    return `the page ${doc || 'was never asked for'}; ${held}; errors: ${list(errors)}; failed requests: ${list(failed())}; unanswered: ${list(silent())}`;
  };
  const wait = async (name, what, fn, ...a) => {
    const i = took.length - 1, k = took[i].length;
    took[i][k] = null;
    try { await mustUntil(`${what} after the reload (${name})`, fn, ...a); }
    catch (e) { throw new Error(`${e.message}; ${await says()}`); }
    took[i][k] = Date.now() - t0; t0 = Date.now();
  };
  const r = {
    says,
    // NOT WAITED FOR: a page that never answers holds this call for its whole minute, and it then
    // fails naming the call and no reload. The wait for the lock is the one that says so.
    go: (url) => { b.call('Page.navigate', { url }).catch(() => {}); },
    // The lock with its button. On its own where a check presses for itself.
    lock: async (name) => {
      await on; took.push([]); pressed = false; t0 = Date.now();
      await wait(name, 'the button on the lock', (re) => [...document.querySelectorAll('.auth-card button')].some(x => new RegExp(re, 'i').test(x.textContent)), button);
    },
    press: async () => {
      pressed = await b.evaluate((re) => { const x = [...document.querySelectorAll('.auth-card button')].find(n => new RegExp(re, 'i').test(n.textContent)); if (x) x.click(); return !!x; }, button);
    },
    pressedInPage: () => { pressed = true; },
    // The app, or what of it the check goes on to read: `what` in words and `fn` in the page.
    app: (name, what = 'the app', fn = () => !!document.querySelector('.app')) => wait(name, what, fn),
    past: async (name, what, fn) => { await r.lock(name); await r.press(); await r.app(name, what, fn); },
    // One line, green or not: a slide towards the limit is seen here before it is a red.
    line: () => {
      const s = (ms) => (ms === undefined ? '-' : ms === null ? 'never' : (ms / 1000).toFixed(1));
      return `reloads: ${took.length}, seconds to the lock's button + to the app: ${took.map(([l, a]) => `${s(l)}+${s(a)}`).join(' ')}`;
    },
  };
  return r;
}
