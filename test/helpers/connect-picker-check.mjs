#!/usr/bin/env node
// test/helpers/connect-picker-check.mjs — the search field on the sign-in picker (web/connect.js),
// in a real browser, against a stub of the three routes the page asks. The daemon's own side of
// those routes is connect-check.mjs's.
//
//     node test/helpers/connect-picker-check.mjs [web-dir]   one "name <US> want <US> got" row each
//     PICKER_SHOTS=<dir> node test/helpers/connect-picker-check.mjs   ...and stills there
//
// Then the consent sheet on this computer's own address once a passkey is set up (fleet-serve
// gateWindow, 'connect-app'): the stub's picker says `passkey`, and Allow must carry a passkey
// touched for that word, from a virtual authenticator, served at `localhost` because a passkey's
// rpId cannot be an IP address. The server's side of the same rule is passkey-gate-check.mjs's.
//
// `web-dir` defaults to this checkout's web/; a copy of staging's is how the rows were watched red.
import fs from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { launch, sleep } from '../../lib/browser.mjs';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const SHOTS = process.env.PICKER_SHOTS || '';
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));

const s = (project, session, state, lead = false, color = '#5fd7d7') => ({ host: '', host_label: '', sock: `cf-${project}`, session, project, lead, state, color });
const SESSIONS = [
  s('acme-api', 'master', 'idle', true), s('acme-api', 'api-fix', 'busy'), s('acme-api', 'docs-pass', 'idle'),
  s('acme-web', 'master', 'asleep', true, '#d7af5f'), s('acme-web', 'índice-refactor', 'idle', false, '#d7af5f'),
  s('billing-svc', 'invoices', 'asleep', false, '#af87d7'),
  s('scratch', 'playground', 'idle', false, '#87d787'),
];
let asked = [], grants = 0, slowAll = 0, slowHealth = 0;
// The consent passkey: what the picker adds (`passkey`, `enrol`), what each Allow carried, and how
// many Allows to refuse with the server's 428 first (a passkey set up after the picker was drawn).
let pickExtra = {}, carried = [], refuse428 = 0, credId = '';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (j) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (u.pathname === '/api/health') { if (slowHealth) await sleep(slowHealth); return json({ ok: true, local_trust: true }); }
  if (u.pathname === '/api/connect/check') return json({ ok: true, client: { id: 'toolbox', name: 'Toolbox' }, cancel: 'toolbox://connect/done?error=access_denied' });
  if (u.pathname === '/api/auth/challenge')
    return json({ challenge: crypto.randomBytes(32).toString('base64url'), rp_id: 'localhost', ttl: 120, user: { id: 'desk', name: 'desk' },
      allow: credId ? [{ type: 'public-key', id: credId }] : [], enrolling: false });
  if (u.pathname === '/api/connect/authorize' && req.method === 'POST') {
    const a = req.headers['x-fleet-assertion'];
    carried.push(a ? (() => { try { const j = JSON.parse(a); return { id: j.id, purpose: j.purpose, signed: !!j.signature }; } catch { return 'unreadable'; } })() : null);
    if (refuse428 > 0) {
      refuse428--;
      res.writeHead(428, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, needs: 'passkey', why: 'enrolled', text: 'a passkey is already set up for this computer, so connecting an app here takes one of them, touched for it now' }));
    }
    grants++; return json({ ok: true, redirect: 'about:blank' });
  }
  if (u.pathname === '/api/connect/authorize') {
    const all = u.searchParams.get('all') === '1';
    asked.push(all ? 'all' : 'some');
    if (all && slowAll) await sleep(slowAll);
    return json({ ok: true, client: { id: 'toolbox', name: 'Toolbox' }, ...pickExtra, hosts: [{ key: '', label: '', name: 'Toolbox', consent: { mcp: ['acme_api'], read: ['notes'], skills: [] } }],
      sessions: all ? SESSIONS : SESSIONS.filter(x => !x.lead), leads_hidden: all ? 0 : 2, offline: [] });
  }
  const p = path.join(WEB, path.normalize(decodeURIComponent(u.pathname)));
  fs.readFile(p, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
    res.end(buf);
  });
});

let b = null;
const errors = [];
const until = async (fn, ...a) => {
  for (let i = 0; i < 100; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(50); }
  return null;
};
const press = async (key, code, text) => {
  await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code });
};
const type = async (str) => { for (const c of str) await press(c, c.toUpperCase().charCodeAt(0), c); };
const enter = () => press('Enter', 13, '\r');
// Set the field as one input event would, then wait for whatever it asked for to be drawn.
const query = async (q) => {
  await b.evaluate((v) => { const f = document.querySelector('.connect-search input'); if (!f) return; f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); }, q);
  await sleep(120);
};
const names = () => b.evaluate(() => [...document.querySelectorAll('.connect-row b')].map(x => `${x.closest('.connect-row').getAttribute('aria-label').split(', ')[1].split(' · ')[0]}/${x.textContent}`));
// Everything under "Pick a session" as drawn, and the switch: what a cleared query has to give back.
const snapshot = () => b.evaluate(() => ({ list: document.querySelector('.connect-sessions')?.innerHTML ?? null,
  held: document.querySelector('.connect-sessions')?.style.minHeight ?? null,
  leads: document.querySelector('.set-row input')?.checked ?? null }));
const tops = () => b.evaluate(() => ['.connect-search', '.set-row', '.connect-actions'].map(q => { const el = document.querySelector(q); return el ? Math.round(el.getBoundingClientRect().top) : null; }));
const shot = async (name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};
const open = async (base, w, h, lang = 'en') => {
  await b.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 600 });
  await b.call('Page.navigate', { url: `${base}/connect.html?client_id=toolbox&warm=1` });
  await until(() => document.readyState === 'complete');
  await b.evaluate((l) => localStorage.setItem('gfw.lang', l), lang);
  await b.call('Page.navigate', { url: `${base}/connect.html?client_id=toolbox&lang=${lang}&w=${w}` });
  await until((q) => location.search.includes(q) && !!document.querySelector('.connect-row'), `lang=${lang}&w=${w}`);
  await sleep(150);
};

try {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  b = await launch({ width: 393, height: 852, scale: 2, mobile: true });
  b.onEvent((m, p) => {
    if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]);
  });

  for (const [w, h] of [[393, 852], [1440, 900]]) {
    const at = ` (${w})`;
    await open(base, w, h);
    await shot(`empty-${w}`);
    is(`the field is there on arrival, above the first session${at}`, true, await b.evaluate(() => {
      const f = document.querySelector('.connect-search input'), r = document.querySelector('.connect-row');
      return !!f && f.getBoundingClientRect().bottom <= r.getBoundingClientRect().top;
    }));
    is(`...and it does not take the focus, so no keyboard comes up over the list${at}`, false, await b.evaluate(() => document.activeElement?.type === 'search'));
    const first = await snapshot(), where = await tops();
    const plain = await names();
    is(`arrival lists the sessions, no lead${at}`, ['acme-api/api-fix', 'acme-api/docs-pass', 'acme-web/índice-refactor', 'billing-svc/invoices', 'scratch/playground'], plain);
    const rowH = await b.evaluate(() => document.querySelector('.connect-row').offsetHeight);

    asked = [];
    await query('FIX');
    is(`a query filters by session name, whatever its case${at}`, ['acme-api/api-fix'], await names());
    await shot(`typing-${w}`);
    is(`...and neither the field nor what is under the list moves${at}`, where, await tops());
    await query('INDICE');
    is(`...whatever its accents${at}`, ['acme-web/índice-refactor'], await names());
    await query('billing');
    is(`a query filters by project name${at}`, ['billing-svc/invoices'], await names());

    await query('mast');
    is(`a hidden lead is found by name, the switch off${at}`, ['acme-api/master', 'acme-web/master'], await names());
    is(`...asked for with all=1, once for the whole query${at}`, ['all'], asked);
    is(`...and the switch stays off${at}`, false, (await snapshot()).leads);
    await query('acme-web');
    is(`a project's name brings its lead too${at}`, ['acme-web/master', 'acme-web/índice-refactor'], await names());
    is(`...and the field has not moved with more rows than before${at}`, where[0], (await tops())[0]);

    await query('zzz');
    const none = await b.evaluate(() => { const n = document.querySelector('.connect-nomatch'); return n ? [n.textContent, n.offsetHeight, n.scrollWidth <= n.clientWidth] : null; });
    is(`no match is said in one line the size of a row${at}`, ['No session matches ‘zzz’', rowH, true], none);
    is(`...with nothing around it moved${at}`, where, await tops());
    await shot(`nomatch-${w}`);

    const had = await b.evaluate(() => { const c = document.querySelector('.connect-clear'); c?.click(); return !!c; });
    await sleep(100);
    is(`the clear button empties the field${at}`, [true, ''], [had, await b.evaluate(() => document.querySelector('.connect-search input')?.value ?? null)]);
    is(`...and the list is exactly as it was, switch included${at}`, first, await snapshot());
    is(`...and the button goes with the query${at}`, true, await b.evaluate(() => !!document.querySelector('.connect-clear')?.hidden));
  }

  // ── the switch on: cleared, the leads it asked for are still there ──
  await b.evaluate(() => document.querySelector('.set-row input').click());
  await until(() => document.querySelectorAll('.connect-row').length === 7);
  const withLeads = await snapshot();
  await query('docs');
  await query('');
  is('with "show project leads" on, a cleared query restores the leads too', withLeads, await snapshot());

  // ── a keyboard ──
  await open(base, 1440, 901);
  await type('doc');
  is('typing anywhere goes into the field', ['doc', true], await b.evaluate(() => [document.querySelector('.connect-search input')?.value ?? null, document.activeElement?.type === 'search']));
  await press('Escape', 27);
  is('Escape empties it', '', await b.evaluate(() => document.querySelector('.connect-search input')?.value ?? null));
  await query('acme');
  await enter();
  await sleep(150);
  is('Enter with several matches opens nothing', false, await b.evaluate(() => !!document.querySelector('[role=dialog]')));
  slowAll = 600;
  await query('');
  await query('fix');
  await enter();
  is('...nor with one match while the leads are still on their way', false, await b.evaluate(() => !!document.querySelector('[role=dialog]')));
  await sleep(800);
  slowAll = 0;
  await enter();
  await sleep(150);
  is('Enter on a single match picks it', 'Let Toolbox talk to api-fix?', await b.evaluate(() => document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? null));
  await enter();
  await sleep(200);
  is('...and a second Enter authorizes nothing', [0, true], [grants, await b.evaluate(() => !!document.querySelector('[role=dialog]'))]);

  await open(base, 393, 853, 'es');
  await query('zzz');
  is('the field and the no-match line speak Spanish', ['Buscar por sesión o proyecto', 'Ninguna sesión coincide con «zzz»'],
     await b.evaluate(() => [document.querySelector('.connect-search input')?.placeholder ?? null, document.querySelector('.connect-nomatch')?.textContent ?? null]));
  // ── consent on this computer's own address, once a passkey is set up ──
  const local = `http://localhost:${server.address().port}`;
  await b.call('WebAuthn.enable', { enableUI: false });
  const auth = (await b.call('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })).authenticatorId;
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'der' });
  const raw = crypto.randomBytes(16);
  await b.call('WebAuthn.addCredential', { authenticatorId: auth, credential: { credentialId: raw.toString('base64'), isResidentCredential: false,
    rpId: 'localhost', privateKey: key.toString('base64'), signCount: 0 } });
  const W = { en: (await import(path.join(WEB, 'ui/words/en.js'))).default, es: (await import(path.join(WEB, 'ui/words/es.js'))).default };
  // The sheet as drawn: what it says about the passkey, the command it shows, and whether Allow can be pressed.
  const sheetNow = () => b.evaluate(() => {
    const d = document.querySelector('[role=dialog]');
    if (!d) return null;
    const n = d.querySelector('.connect-passkey');
    const allow = [...d.querySelectorAll('footer button')].pop();
    return { said: n?.querySelector('p')?.textContent ?? '', cmd: n?.querySelector('.pair-cmd code')?.textContent ?? null,
             allow: allow ? !allow.disabled : null, err: d.querySelector('.err')?.textContent ?? '' };
  });
  const pick = async (w, hgt, lang) => {
    await open(local, w, hgt, lang);
    await b.evaluate(() => [...document.querySelectorAll('.connect-row')].find(r => r.querySelector('b')?.textContent === 'api-fix')?.click());
    await until(() => !!document.querySelector('[role=dialog]'));
    await sleep(250);                                  // the challenge, fetched as the sheet opened
  };
  const tapAllow = async () => {
    await b.evaluate(() => [...document.querySelectorAll('[role=dialog] footer button')].pop()?.click());
    await sleep(600);
  };

  credId = raw.toString('base64url');
  pickExtra = { passkey: 'connect-app' };
  for (const [w, hgt] of [[390, 844], [1280, 800]]) for (const lang of ['en', 'es']) {
    await pick(w, hgt, lang);
    await shot(`consent-passkey-${w}-${lang}`);
    if (w === 390 && lang === 'en') {
      is('once a passkey is set up, the consent sheet says before the tap that Allow asks for it', { said: W.en['connect.page.passkeyAsk'], cmd: null, allow: true, err: '' }, await sheetNow());
      carried = []; grants = 0;
      await tapAllow();
      is('...and Allow carries a passkey touched for connect-app, signed, from the key the server named', [[{ id: credId, purpose: 'connect-app', signed: true }], 1], [carried, grants]);
    }
    if (w === 390 && lang === 'es')
      is('...in Spanish too', W.es['connect.page.passkeyAsk'], (await sheetNow())?.said ?? null);
  }

  // The person closes the prompt: nothing is sent, the sheet says so, and Allow can be tapped again.
  await pick(390, 845, 'en');
  carried = []; grants = 0;
  await b.call('WebAuthn.setUserVerified', { authenticatorId: auth, isUserVerified: false });
  await tapAllow();
  const shut = await sheetNow();
  await b.call('WebAuthn.setUserVerified', { authenticatorId: auth, isUserVerified: true });
  is('a closed passkey prompt sends nothing, says so, and leaves Allow to tap again', [[], 0, W.en['connect.page.passkeyMissed'], true], [carried, grants, shut?.err ?? null, shut?.allow ?? null]);
  await tapAllow();
  is('...and the next tap goes through, with the passkey', [[{ id: credId, purpose: 'connect-app', signed: true }], 1], [carried, grants]);

  // No passkey this address can use: the sheet says how this computer makes one, and Allow stays off.
  credId = '';
  pickExtra = { passkey: 'connect-app', enrol: 'fleet-serve enroll desk' };
  for (const [w, hgt] of [[390, 844], [1280, 800]]) for (const lang of ['en', 'es']) {
    await pick(w, hgt, lang);
    await shot(`consent-none-${w}-${lang}`);
    if (w === 1280 && lang === 'en') {
      is('with no passkey for this address, the sheet says how this computer makes one, with the command, and Allow is off',
         { said: W.en['connect.page.passkeyNone'], cmd: 'fleet-serve enroll desk', allow: false, err: '' }, await sheetNow());
      carried = []; grants = 0;
      await tapAllow();
      is('...and pressing it anyway sends nothing', [[], 0], [carried, grants]);
    }
  }

  // An empty install: the picker says nothing about a passkey, and Allow sends none, as before.
  pickExtra = {};
  await pick(390, 846, 'en');
  is('before any passkey, the sheet says nothing about one', '', (await sheetNow())?.said ?? null);
  carried = []; grants = 0;
  await tapAllow();
  is('...and Allow sends no passkey', [[null], 1], [carried, grants]);

  // A passkey set up after the picker was drawn: the server's 428, then the sheet asks for it.
  credId = raw.toString('base64url');
  await pick(390, 847, 'en');
  carried = []; grants = 0; refuse428 = 1;
  await tapAllow();
  const late = await sheetNow();
  is('a 428 for a passkey set up since the picker: no code, the sheet now says Allow asks for it, and says to tap again',
     [0, W.en['connect.page.passkeyAsk'], W.en['connect.page.passkeyAgain'], true], [grants, late?.said ?? null, late?.err ?? null, late?.allow ?? null]);
  await tapAllow();
  is('...and the next tap carries the passkey', [[null, { id: credId, purpose: 'connect-app', signed: true }], 1], [carried, grants]);

  // THE SERVER'S FIRST ANSWER, LATE. After four seconds this page said it answers only from the server that served it, to
  // somebody whose computer was slow to wake, and stood there. Now it says that, and goes on when the answer comes.
  slowHealth = 8000;
  for (const [w, h, lang, words] of [[390, 844, 'es', W.es], [1280, 800, 'en', W.en]]) {
    await b.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 600 });
    await b.evaluate((l) => localStorage.setItem('gfw.lang', l), lang);
    await b.call('Page.navigate', { url: `${base}/connect.html?client_id=toolbox&slow=${w}` });
    let said = null;
    for (let i = 0; i < 150 && !said; i++) { said = await b.evaluate(() => (document.querySelector('.auth-card [role=alert]') ? [...document.querySelectorAll('.auth-card [role=alert], .auth-card .btn')].map(x => x.textContent) : null)).catch(() => null); if (!said) await sleep(50); }
    is(`a slow computer: the page says it isn't answering, with Try again (${w} ${lang})`, [words['phone.offlineNever'], words['phone.retry']], said);
    is(`...inside its card (${w})`, true, await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.auth-card [role=alert], .auth-card .btn')].every(x => x.getBoundingClientRect().right <= document.querySelector('.auth-card').getBoundingClientRect().right)));
    await shot(`slow-${w}-${lang}`);
    let rows = 0;
    for (let i = 0; i < 150 && !rows; i++) { rows = await b.evaluate(() => document.querySelectorAll('.connect-row').length).catch(() => 0); if (!rows) await sleep(50); }
    is(`...and goes on by itself when it answers (${w})`, true, rows > 0);
  }
  slowHealth = 0;

  is('no page error', [], errors);
} catch (e) {
  if (/no chrome/i.test(String(e?.message || e))) { rows.length = 0; rows.push('#SKIP' + US + 'the connect picker in a browser' + US + 'no chrome'); }
  else { process.stderr.write(String(e?.stack || e) + '\n'); process.exitCode = 1; }
} finally {
  if (b) await b.close();
  server.close();
  process.stdout.write(rows.join('\n') + '\n');
}
