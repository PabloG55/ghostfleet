// test/helpers/reloads-check.mjs — a reload that does not open says so, and prints no secret.
// Run from phone-check.mjs: last in its main run, and alone with `--reloads-only`.
//
// reloads.mjs is only read on the day a load fails, so its failures are made here: a server that
// takes the page's request and never answers, one that answers with everything but the app's own
// script, and a lock whose button does nothing. Each in a tab of its own, the three at once, and
// the wait that is to run out is 0.3 s in place of 15: it starts only once the fault is there to be
// seen, so a slow machine is waited for and does not turn a row red.
//   Watched going red: with the waits silent again (no row names a reload), and with safe() handing
// its text back as it came (every planted string found).
import http from 'node:http';
import { sleep } from '../../lib/browser.mjs';
import { reloads, safe } from './reloads.mjs';

// Made up, and shaped like the real thing: the row that looks for them is only as good as that.
const PLANTED = { token: 'pl4nted7Token2for9the3check', header: 'pl4nted-header-v4lue', query: 'planted-query', code: 'PLNT7-CHCK4' };

export async function reloadsCheck({ b, is, waits, button, base }) {
  let sawPage, sawScript;
  const asked = { page: new Promise(r => { sawPage = r; }), script: new Promise(r => { sawScript = r; }) };
  const silent = http.createServer((req, res) => {
    if (!req.url.startsWith('/no-script')) { if (req.url === '/') sawPage(); return; }       // taken, and never answered
    if (/\.js/.test(req.url)) { sawScript(); return; }
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><div id="app"></div><script type="module" src="/no-script/phone.js"></script>');
  });
  await new Promise(r => silent.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${silent.address().port}`;
  // What the load says when it fails, or that it did not. `which`: the wait that is to run out, 0 the
  // lock's and 1 the app's; `there(tab)`: done once its fault is.
  const failing = async (name, url, which, there, source) => {
    const tab = await b.newTab();
    try {
      if (source) await tab.call('Page.addScriptToEvaluateOnNewDocument', { source });
      let n = 0;
      const mustUntil = async (...a) => {
        if (n++ !== which) return waits(() => tab).mustUntil(...a);
        await Promise.race([there(tab), sleep(15000)]);
        return waits(() => tab, 0.3).mustUntil(...a);
      };
      const r = reloads({ call: tab.call, evaluate: tab.evaluate, onEvent: b.onEvent }, { mustUntil, button, sid: tab.sessionId });
      r.go(url);
      return await r.past(name).then(() => 'it opened', e => e.message);
    } finally { await b.call('Target.closeTarget', { targetId: tab.targetId }).catch(() => {}); }
  };
  // Every part has to be there; what is missing is named, with the whole of what was said.
  const holds = (said, parts) => { const no = parts.filter(p => !said.includes(p)); return no.length ? `without "${no.join('", "')}": ${said}` : 'all of it'; };
  try {
    // The button is there and its press goes nowhere. On the page, one of each of what must not be
    // printed: in the address, on the lock, in an error, and in a request that fails.
    const stuckLock = `(() => {
      const P = ${JSON.stringify(PLANTED)};
      addEventListener('click', (e) => {
        e.stopImmediatePropagation(); e.preventDefault();
        const p = document.createElement('p');
        p.innerText = 'The lock is stuck\\nAuthorization: Bearer ' + P.token + '\\nX-Planted: ' + P.header + '\\n' + P.token + '\\nscan ' + P.code + ' at ' + location.origin + '/pair?code=' + P.query;
        document.querySelector('.auth-card').prepend(p);
        fetch('/planted/' + P.token + '/gone.json?q=' + P.query, { headers: { authorization: 'Bearer ' + P.token, 'x-planted': P.header } }).catch(() => {}).then(() => { window.__planted = 1; });
        setTimeout(() => { throw new Error('planted failure at ' + location.origin + '/x?token=' + P.token + ' X-Planted: ' + P.header); }, 0);
      }, true);
    })()`;
    const [never, bare, stuck] = await Promise.all([
      failing('the silent one', at + '/', 0, () => asked.page),
      failing('the one with no script', at + '/no-script', 0, () => asked.script),
      failing('the stuck one', `${base}/#/search?q=${PLANTED.query}`, 1, (tab) => waits(() => tab).until(() => window.__planted), stuckLock),
    ]);
    is('a reload whose page never comes: named, with the wait that ran out and that nothing answered', 'all of it',
      holds(never, ['the button on the lock after the reload (the silent one)', 'the page was asked for and never answered', 'its script never ran', 'no lock drawn', 'the unlock not pressed']));
    is('...and one whose script never comes: that the page did, and which file is still out', 'all of it',
      holds(bare, ['the button on the lock after the reload (the one with no script)', 'the page answered 200', 'its script never ran', 'unanswered: /no-script/phone.js']));
    is('a reload that stays on the lock: named, with the press and what the lock said', 'all of it',
      holds(stuck, ['the app after the reload (the stuck one)', 'the page answered 200', 'its script ran', 'its button there', 'the unlock pressed', 'no app drawn', 'The lock is stuck']));
    is('...with its address, its errors and the paths of its failed requests', 'all of it',
      holds(stuck, [`address ${base}/#/search,`, 'planted failure at', '/planted/…/gone.json (404)']));
    const found = Object.entries(PLANTED).filter(([, v]) => stuck.includes(v)).map(([k]) => k);
    is('...and no token, no header and no query string', 'none', found.join(', ') || 'none');
    // And the other way: what an error says has to come through, or a mask over everything is green.
    const plain = "TypeError: Cannot read properties of null (reading 'querySelector')";
    is('...while an ordinary error is printed whole', plain, safe(plain));
  } finally { silent.closeAllConnections(); silent.close(); }
}
