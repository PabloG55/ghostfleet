#!/usr/bin/env node
// test/helpers/pair-qr-check.mjs — the pairing QR: what it holds, who may be shown it, and what a
// phone that scans it gets.
//
//     node test/helpers/pair-qr-check.mjs <fleet-serve.mjs> <port> <tail-host> <tail-origin>
//
// Run with the daemon's own HOME and GHOSTFLEET_SERVE_CONFIG, and the same `tailscale` stand-in on
// PATH. One "name <US> want <US> got" row per check; the browser rows are one #SKIP with no Chrome.
//
// EVERY QR IS READ BY jsQR, a decoder that shares no code with lib/qr.mjs: a code its own writer
// can read back proves nothing. The terminal's is read from the escape sequences it printed, and
// the sheet's from the SVG the page drew.
//
// THE SCAN IS A NAVIGATION to the link's path and fragment. The link names the tailnet's HTTPS
// origin, which no test has a certificate for, so the browser is sent the same fragment at
// http://localhost with local trust off: the same page, the same lock card, a real WebAuthn
// ceremony against a virtual authenticator.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import en from '../../web/ui/words/en.js';
import { fileURLToPath } from 'node:url';
import { Authenticator, request } from './serve-client.mjs';
import { launch, sleep } from '../../lib/browser.mjs';
import { qrIn } from './term-cells.mjs';

const [serveJs, port, tailHost, tailOrigin] = process.argv.slice(2);
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const flush = () => { console.log(rows.join('\n')); rows.length = 0; };
process.on('uncaughtException', (e) => { flush(); console.error(String(e && e.stack || e)); process.exit(1); });

const jsQR = createRequire(import.meta.url)('jsqr');
// The staged runtime's copies: what the daemon under test runs is what gets read.
const RT = path.resolve(path.dirname(serveJs), '..');
const { qrMatrix, capacity, MAX_VERSION } = await import(path.join(RT, 'lib/qr.mjs'));
const { pairLink, phoneAddress, terminalQr } = await import(path.join(RT, 'lib/pair-qr.mjs'));
const { signedHeaders } = await import(path.join(RT, 'lib/peers.mjs'));

// rows of booleans (true = dark), with a quiet zone added here when the source has none
function decode(m, quiet = 4, s = 4) {
  const n = (m.length + quiet * 2) * s, px = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const v = m[Math.floor(y / s) - quiet]?.[Math.floor(x / s) - quiet] ? 0 : 255;
    px.set([v, v, v, 255], (y * n + x) * 4);
  }
  return jsQR(px, n, n)?.data ?? null;
}
// The terminal's, as painted: term-cells.mjs reads the colours of every cell and not which characters
// they were written with. The compact one has half a line under its last row of modules.
const fromTerminal = (out) => { const q = qrIn(out); return { ...q, m: q.m.slice(0, q.width) }; };

// ── the encoder, at every version it has ─────────────────────────────────────
const wrong = [];
for (let v = 1; v <= MAX_VERSION; v++) {
  const text = Array.from({ length: capacity(v) }, (_, i) => 'abcXYZ/#=:.-0123456789'[(i * 7 + v) % 22]).join('');
  const m = qrMatrix(text);
  if (m.length !== v * 4 + 17 || decode(m) !== text) wrong.push(v);
}
is('every QR version, filled, reads back in an independent decoder', '', wrong.join(' '));

// ── the payload ──────────────────────────────────────────────────────────────
const link = pairLink({ kind: 'tailnet', url: tailOrigin }, 'gp7cx-zrdr5');
is('the link is the address with the code in the fragment', `${tailOrigin}/#pair=GP7CXZRDR5`, link);
const u = new URL(link);
is('...and nothing of the code before the #', '/|', `${u.pathname}|${u.search}`);
is('another kind of address brings its own parameters, in the fragment too',
   'https://relay.example.net/r/#pair=GP7CXZRDR5&to=abc',
   pairLink({ kind: 'relay', url: 'https://relay.example.net/r/', params: { to: 'abc' } }, 'GP7CX-ZRDR5'));

const base = { bind: '127.0.0.1', rp_id: tailHost, origins: [tailOrigin] };
const at = (over, o) => { const r = phoneAddress({ ...base, ...over }, o); return r.address ? r.address.url : `missing:${r.missing}`; };
is('a tailnet HTTPS name behind Serve is an address', tailOrigin, at({}, { serve: { Web: { [`${tailHost}:443`]: {} } } }));
is('...and still one when Serve could not be asked', tailOrigin, at({}, { serve: null }));
is('...but not when Serve answers and is not serving it', 'missing:serve', at({}, { serve: {} }));
is('a localhost-only server has none', 'missing:name', at({ rp_id: 'localhost', origins: ['http://localhost:8787'] }));
is('plain http is not one', 'missing:name', at({ origins: [`http://${tailHost}`] }));
is('an IP address is not one', 'missing:name', at({ rp_id: '', origins: ['https://100.64.0.1:8787'] }));
is('on the tailnet with no certificate there is none', 'missing:tls', at({ bind: '100.64.0.1' }));
is('...and with one there is', tailOrigin, at({ bind: '100.64.0.1', tls: { cert: 'c', key: 'k' } }));
is('a listener that is down is not an address', 'missing:down', at({}, { up: false }));

// ── the terminal ─────────────────────────────────────────────────────────────
const cli = (...a) => execFileSync(process.execPath, [serveJs, ...a], { encoding: 'utf8' });
const codeIn = (s) => (s.match(/code:\s+([A-Z0-9]{5}-[A-Z0-9]{5})/) || ['', ''])[1];
const out = cli('enroll', 'desk', '--qr');
const code = codeIn(out);
const term = fromTerminal(out);
is('enroll --qr prints the QR and the code', true, term.lines.length > 10 && !!code);
is('...the QR above the code', true, term.at[0] < out.split('\n').findIndex(l => l.includes('code:')));
is('...which reads back as the link with that code', pairLink({ url: tailOrigin }, code), decode(term.m, 0));
// The same on a dark terminal and a light one: every cell of every line names its colours (qrIn takes
// no other line), and the margin a scanner needs is painted by them rather than left to the theme.
is('...every line of it named its colours, one after another', term.lines.length, term.at.at(-1) - term.at[0] + 1);
is('...with four light modules above and to the left', true,
   term.m.slice(0, 4).every(r => r.every(d => !d)) && term.m.every(r => r.slice(0, 4).every(d => !d) && r.slice(-4).every(d => !d)));
is('a pipe that did not ask gets words and no escape codes', false, cli('enroll', 'desk').includes('\x1b['));

// THE FONT'S BLOCKS ARE SHORTER THAN THE CELL in macOS's Terminal, and a QR drawn with them came out cut
// into strips that no camera read. So: no block at all where the window has the room, and where it has
// not, only the lower half, which stands on the cell's bottom edge.
is('with no size to go by it is compact, and its only block is the lower half', ' ▄', term.glyphs);
const need = (out.match(/A window of (\d+)x(\d+) draws a larger one/) || []).slice(1).map(Number);
is('...it says to type the code, and which window gets a larger one', [true, term.width * 2], [/If it does not read, type the code\./.test(out), need[0]]);
// The command itself in a window of that size: a pipe has none, so one is put on its stdout.
const cliIn = (cols, rows, ...a) => execFileSync(process.execPath,
  [`--import=data:text/javascript,process.stdout.columns=${cols};process.stdout.rows=${rows}`, serveJs, ...a], { encoding: 'utf8' });
const big = cliIn(...need, 'enroll', 'desk', '--qr'), wide = fromTerminal(big);
is('in that window it is drawn with no block glyph at all', ' ', wide.glyphs);
is('...two columns and a line a module', [need[0], need[0] / 2], [wide.width, wide.lines.length]);
is('...which reads back as the link with its code', pairLink({ url: tailOrigin }, codeIn(big)), decode(wide.m, 0));
is('...and nothing about a larger one', false, /larger/.test(big));
// All of it on the screen at once: the QR, every line under it as that window wraps it, and the prompt.
const below = (o, q, cols) => o.replace(/\n$/, '').split('\n').slice(q.at[0]).reduce((n, l) => n + Math.max(1, Math.ceil(l.replace(/\x1b\[[0-9;]*m/g, '').length / cols)), 0) + 1;
is('...with the lines under it and the prompt on the screen too', 'yes', below(big, wide, need[0]) <= need[1] ? 'yes' : `no: ${below(big, wide, need[0])} lines in ${need[1]}`);
for (const [what, cols, rows] of [['a column', need[0] - 1, need[1]], ['a line', need[0], need[1] - 1]]) {
  const o = cliIn(cols, rows, 'enroll', 'desk', '--qr'), q = fromTerminal(o);
  is(`${what} short of it, the compact one, and it reads`, [' ▄', pairLink({ url: tailOrigin }, codeIn(o))], [q.glyphs, decode(q.m, 0)]);
}
// The camera opens the link in the browser, whose page spends the code: the app has to scan it itself.
is('both say to scan it in the app where there is one, and else with the camera', [true, true],
   [out, big].map(o => /Scan it in the ghostfleet app if the phone has it, or else with its camera\./.test(o)));

const CONFIG = process.env.GHOSTFLEET_SERVE_CONFIG;
const conf = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const patch = (over) => fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), ...over }, null, 2));
const named = { rp_id: conf().rp_id, origins: conf().origins };
patch({ rp_id: 'localhost', origins: [`http://localhost:${port}`] });
const bare = cli('enroll', 'desk', '--qr');
is('with no name a phone can open there is no QR', 0, fromTerminal(bare).lines.length);
is('...one line says what is missing, and the code is still there', true, /^No QR: no HTTPS name.*$/m.test(bare) && !!codeIn(bare));
patch(named);

// ── who may be shown it ──────────────────────────────────────────────────────
const TAIL = `http://[::1]:${port}`, LOCAL = `http://127.0.0.1:${port}`;
const LHOST = `localhost:${port}`, LORIGIN = `http://localhost:${port}`;
const trustFile = path.join(process.env.HOME, '.config', 'ghostfleet', 'local-trust');
const trust = (on) => fs.writeFileSync(trustFile, on ? 'on\n' : 'off\n');
const openId = () => conf().enroll?.code_sha256 || '';
const ask = (b, host, origin, headers = {}, method = 'POST') =>
  request(b, method, '/api/phone-pair', { headers: { host, origin, ...headers }, ...(method === 'POST' ? { body: {} } : {}) });

trust(false);
const phone = new Authenticator({ rpId: tailHost, origin: tailOrigin, host: tailHost });
await phone.enroll(TAIL, codeIn(cli('enroll', 'tail')));
const mac = new Authenticator({ rpId: 'localhost', origin: LORIGIN, host: LHOST });
await mac.enroll(LOCAL, codeIn(cli('enroll', 'mac')));
const peerFile = path.join(path.dirname(CONFIG), 'serve-peers.json');
const peer = { id: 'peer1', key: 'vm', label: 'vm', url: 'http://127.0.0.1:9', in: 'k'.repeat(43), out: 'k'.repeat(43), created: 1 };
fs.writeFileSync(peerFile, JSON.stringify({ self: 'box', peers: [peer] }));
const signed = (method) => signedHeaders(peer, { method, pathq: '/api/phone-pair', body: Buffer.from(method === 'POST' ? '{}' : ''), onBehalf: 'phone' });

const bearer = (a) => ({ authorization: `Bearer ${a.token}` });
const before = openId();
const header = (a) => ({ 'x-fleet-assertion': JSON.stringify(a) });
const refusals = async (label) => {
  is(`${label}: a session token alone is refused`, 428, (await ask(TAIL, tailHost, tailOrigin, bearer(phone))).status);
  is(`${label}: ...and told of no window that is not its own`, '200 null null',
     await ask(TAIL, tailHost, tailOrigin, bearer(phone), 'GET').then(r => `${r.status} ${r.json?.window ?? null} ${r.json?.used ?? null}`));
  for (const m of ['GET', 'POST']) {
    is(`${label}: a paired machine is refused (${m})`, 403, (await ask(TAIL, tailHost, tailOrigin, signed(m), m)).status);
    is(`${label}: nobody signed in is refused (${m})`, 401, (await ask(TAIL, tailHost, tailOrigin, {}, m)).status);
  }
  // On behalf of another machine, with a perfectly good assertion beside the signature.
  is(`${label}: ...with a fresh assertion too`, 403,
     (await ask(TAIL, tailHost, tailOrigin, { ...signed('POST'), ...header(await phone.fresh(TAIL, 'phone-pair')) })).status);
};
await refusals('local trust off');
is('a passkey session at localhost is not local trust: refused without an assertion', 428, (await ask(LOCAL, LHOST, LORIGIN, bearer(mac))).status);
is('...and with no session', 401, (await ask(LOCAL, LHOST, LORIGIN)).status);
trust(true);
await refusals('local trust on');
is('a request that came through a proxy is not this computer', 401, (await ask(LOCAL, LHOST, LORIGIN, { 'x-forwarded-for': '100.64.0.9' })).status);
is('another site cannot ask with this computer\'s trust', 403, (await ask(LOCAL, LHOST, 'https://example.net')).status);
is('none of those opened a window', before, openId());

// ── ...or a device that has just passed its passkey again ────────────────────
const withKey = async (tamper, purpose = 'phone-pair', by = phone) =>
  ask(TAIL, tailHost, tailOrigin, { ...bearer(phone), ...header(await by.signChallenge({ purpose, tamper })) });
is('an assertion without user verification is refused', 428, (await withKey({ flags: 0x01 })).status);
// One touched for another route is a 400 that asks again (fleet-serve assertionPurpose), not a 428.
is('an assertion made for something else is refused, asking for it again', '400 purpose',
   await withKey({}, 'fleet_stop').then(r => `${r.status} ${r.json?.why}`));
const other = new Authenticator({ rpId: tailHost, origin: tailOrigin, host: tailHost });
await other.enroll(TAIL, codeIn(cli('enroll', 'other')));
other._base = TAIL;
is('another device\'s assertion is refused', 428, (await withKey({}, 'phone-pair', other)).status);
const once = await phone.fresh(TAIL, 'phone-pair');
const before2 = openId();
const first = await ask(TAIL, tailHost, tailOrigin, { ...bearer(phone), ...header(once) });
is('a fresh, verified passkey assertion opens it', 200, first.status);
is('...with a QR that reads back as the link with its code', pairLink({ url: tailOrigin }, first.json?.code || ''),
   decode((first.json?.qr || []).map(r => [...r].map(c => c === '1'))));
is('...and a window of its own', true, openId() !== before2);
is('the same assertion again is refused', 428, (await ask(TAIL, tailHost, tailOrigin, { ...bearer(phone), ...header(once) })).status);
const mine = await ask(TAIL, tailHost, tailOrigin, bearer(phone), 'GET');
is('the device that opened it may ask whether it is still open', first.json?.id, mine.json?.window?.id);
is('...another device is told nothing', null, (await ask(TAIL, tailHost, tailOrigin, bearer(other), 'GET')).json?.window ?? null);
const added = new Authenticator({ rpId: tailHost, origin: tailOrigin, host: tailHost });
is('its code enrols a device', 200, (await added.enroll(TAIL, first.json?.code || '')).status);
const addedRow = conf().clients.find(x => x.id === added.clientId);
is('...which records who opened the window', 'tail tail', `${addedRow?.added_by} ${addedRow?.creds?.[0]?.added_by}`);
const audit = fs.readFileSync(process.env.GHOSTFLEET_SERVE_AUDIT, 'utf8').trim().split('\n').map(l => JSON.parse(l));
is('...the audit says who opened it, and how', 'tail passkey:phone-pair',
   audit.filter(r => r.verb === 'enroll_open' && r.result === 'ran').map(r => `${r.client} ${r.confirmed}`).pop());
is('...and the enrolment row names them too', 'tail', audit.filter(r => r.verb === 'enroll').pop()?.opened_by);
is('`clients` shows it', true, new RegExp(`^${added.clientId}\\s.*added by tail$`, 'm').test(cli('clients')));
is('the opener is told its code was used', first.json?.id, (await ask(TAIL, tailHost, tailOrigin, bearer(phone), 'GET')).json?.used);
const orphan = await ask(TAIL, tailHost, tailOrigin, { ...bearer(other), ...header(await other.fresh(TAIL, 'phone-pair')) });
is('a second device may open one too', 200, orphan.status);
for (const id of [added.clientId, 'other']) cli('revoke', id);
// A lost device is revoked; a code it had just opened must not outlive it.
is('revoking the opener closes the code it had open', 403,
   (await new Authenticator({ rpId: tailHost, origin: tailOrigin, host: tailHost }).enroll(TAIL, orphan.json?.code || '')).status);

// LOCAL TRUST ALONE OPENS NOTHING ONCE A PASSKEY IS SET UP HERE (fleet-serve windowGate): it says
// the terminal's way instead. With one of this computer's passkeys touched for it, it opens.
const bareLocal = await ask(LOCAL, LHOST, LORIGIN);
is('with a passkey set up here, this computer\'s app on local trust alone is refused, naming the terminal\'s command',
   '428 enrolled true', `${bareLocal.status} ${bareLocal.json?.why} ${/^fleet-serve enroll phone/.test(bareLocal.json?.cmd || '')}`);
const got = await ask(LOCAL, LHOST, LORIGIN, header(await mac.fresh(LOCAL, 'phone-pair')));
is('this computer\'s own app, with its passkey touched for it, is given a code', 200, got.status);
const g = got.json || {};
is('...whose QR reads back as the link with that code', pairLink({ url: tailOrigin }, g.code || ''),
   decode((g.qr || []).map(r => [...r].map(c => c === '1'))));
is('...for the window\'s usual 15 minutes', true, g.left > 890 && g.left <= 900);
is('...as a client of its own', 'phone-2', g.client);
is('the window\'s name says nothing about its code', true, !!g.id && !openId().includes(g.id));

// ── used, expired, replaced: the register gate says which ────────────────────
const gate = (c) => request(TAIL, 'POST', '/api/auth/register', { headers: { host: tailHost, origin: tailOrigin }, body: { code: c, check: true } });
const state = (r) => `${r.status} ${r.json?.reason || (r.json?.ok ? 'ok' : '')}`.trim();
is('an open code passes the check', '200 ok', state(await gate(g.code)));
is('...and the check consumes nothing', '200 ok', state(await gate(g.code)));
is('a wrong code does not', '403 wrong', state(await gate('AAAAA-AAAAA')));
const scanned = new Authenticator({ rpId: tailHost, origin: tailOrigin, host: tailHost });
is('the code enrols one phone', 200, (await scanned.enroll(TAIL, g.code)).status);
is('...and then says it was used', '403 used', state(await gate(g.code)));
is('...to a second phone too', 403, (await new Authenticator({ rpId: tailHost, origin: tailOrigin, host: tailHost }).enroll(TAIL, g.code)).status);
const again = (await ask(LOCAL, LHOST, LORIGIN, header(await mac.fresh(LOCAL, 'phone-pair')))).json || {};
is('the next phone is a client of its own', 'phone-3', again.client);
is('a revoked name is not handed out again', true, conf().clients.some(x => x.id === 'phone' && x.revoked));
is('local trust records no device as the opener', undefined, conf().enroll?.by);
patch({ enroll_ttl: 1 });
const shortCode = codeIn(cli('enroll', 'late'));
await sleep(2100);
is('an old code says it expired', '403 expired', state(await gate(shortCode)));
patch({ enroll_ttl: 900 });
flush();

// ── a browser: the scan, then the sheet ──────────────────────────────────────
let b;
try {
  b = await launch({ width: 390, height: 844, scale: 1, mobile: false, args: ['--host-resolver-rules=MAP localhost 127.0.0.1'] });
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { console.log('#SKIP' + US + 'the pairing QR in a browser' + US + 'no chrome'); process.exit(0); }
  throw e;
}
async function until(cond, ms = 10000) {
  const t0 = Date.now();
  let v = await cond();
  while (!v && Date.now() - t0 < ms) { await sleep(100); v = await cond(); }
  return v;
}
const page = () => b.evaluate(() => ({
  in: !document.querySelector('.auth-card') && !!document.querySelector('nav.side'),
  card: ((document.querySelector('.auth-card') || {}).textContent || '').trim(),
  field: document.querySelector('.auth-card input[autocomplete="one-time-code"]')?.value ?? null,
  hash: location.hash, href: location.href,
  buttons: [...document.querySelectorAll('button')].map(e => e.textContent.trim()).filter(Boolean),
}));
const click = (label) => b.evaluate((l) => {
  const x = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === l);
  if (!x || x.disabled) return false;
  x.click(); return true;
}, label);

try {
  trust(false);
  fs.writeFileSync(path.join(process.env.HOME, '.config', 'ghostfleet', 'ui-mode'), 'ghostfleet\n');
  await b.call('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await b.call('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const creds = async () => (await b.call('WebAuthn.getCredentials', { authenticatorId })).credentials.length;
  const sent = [];
  b.onEvent((m, p) => { if (m === 'Network.requestWillBeSent') sent.push(p.request); });
  await b.call('Network.enable');

  const scan = async (c) => {
    await b.call('Page.navigate', { url: 'about:blank' });
    await b.call('Page.navigate', { url: pairLink({ url: LORIGIN }, c) });
  };
  // THE PAGE GOES FIRST, and its storage is cleared from outside once it has. An open app stores its
  // session again with every answer that moves the session's end (web/api.js slid), so a clear made
  // under it was undone by any request still out: the next scan found somebody signed in and showed no
  // card, in eleven rows, on a slow machine. Chrome's local_storage covers sessionStorage as well
  // (measured on 161); session_storage is not a type it takes alone, and is named for what is meant.
  const forget = async () => {
    const origin = await b.evaluate(() => location.origin);
    await b.call('Page.navigate', { url: 'about:blank' });
    await b.call('WebAuthn.clearCredentials', { authenticatorId });
    await b.call('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage,session_storage' });
  };

  const fresh = codeIn(cli('enroll', 'scanner'));
  const plain = fresh.replace('-', '');
  await scan(fresh);
  is('a scanned code enrols the phone with nothing typed or tapped', true, (await until(async () => (await page()).in)) || (await page()).card);
  is('...as the client the code was for', 1, (conf().clients.find(x => x.id === 'scanner')?.creds || []).length);
  const p1 = await page();
  is('...and the code is out of the address', false, p1.href.includes(plain) || /pair=/.test(p1.hash));
  const history_ = await b.call('Page.getNavigationHistory');
  is('...and out of the tab\'s history', 0, history_.entries.slice(history_.currentIndex).filter(e => e.url.includes(plain)).length);
  is('the page did make requests', true, sent.some(r => r.url.includes('/api/auth/register')));
  is('...none with the code in its address', 0, sent.filter(r => r.url.includes(plain)).length);
  is('...nor in a header (a Referer)', 0, sent.filter(r => JSON.stringify(r.headers).includes(plain)).length);

  // Signed in with that passkey and no local trust (a PC whose daemon is in a VM): the sheet is
  // offered, and opening it touches the passkey again.
  await b.evaluate(() => { location.hash = '#/settings'; });
  is('signed in with a passkey, Settings offers "Connect a phone"', true,
     !!(await until(async () => (await page()).buttons.includes('Connect a phone'))));
  // A device over the tailnet is this: a passkey, and no local trust. Its Settings has both sections
  // whole; the line in their place is for a phone on the relay (relay-boot-check.mjs).
  const both = () => b.evaluate((names) => names.map((n) => [...document.querySelectorAll('.settings-body > section.panel')]
    .find(p => p.querySelector('h2')?.textContent.trim() === n)?.textContent || '(no section)'), [en['connect.title'], en['pair.section']]);
  // Its list: what it holds, and here that may be only the paired computer that does not answer, which is when the
  // panel does not say that no app is set up.
  const listed = (c) => (c.includes(en['connect.noClients']) || c.includes(en['connect.offline'].replace('{hosts}', '').trim())) && !c.includes(en['connect.onComputer']);
  await until(async () => listed((await both())[0]));
  is('...and Connected apps and Phones are the working sections, not the line a phone on the relay reads', ['its list', 'its button'],
     await both().then(([c, p]) => [listed(c) ? 'its list' : c,
       p.includes(en['pair.title']) && !p.includes(en['pair.onComputer']) ? 'its button' : p]));
  const signs = async () => (await b.call('WebAuthn.getCredentials', { authenticatorId })).credentials.reduce((n, x) => n + x.signCount, 0);
  const signed0 = await signs();
  await sleep(500);
  await click('Connect a phone');
  is('...which asks the passkey and then draws the QR', true,
     !!(await until(() => b.evaluate(() => !!document.querySelector('[role=dialog] .pair-qr'))))
       || await b.evaluate(() => document.querySelector('[role=dialog]')?.textContent || '(no dialog)'));
  is('...one more signature', true, (await signs()) > signed0);
  is('...for a window that records this device', 'scanner', conf().enroll?.by);
  await b.evaluate(() => document.querySelector('[role=dialog] .x').click());

  await forget();
  await scan(fresh);
  is('scanned again, the card says the code was used', true,
     !!(await until(async () => /That code was already used\./.test((await page()).card))) || (await page()).card);
  const p2 = await page();
  is('...and how to get a new one', true, p2.card.includes(en['lock.scan.again']));
  is('...with the field empty for it', '', p2.field);
  is('...without spending Face ID on it', 0, await creds());
  is('...and the code out of the address there too', '', p2.hash);

  patch({ enroll_ttl: 1 });
  const old = codeIn(cli('enroll', 'tardy'));
  patch({ enroll_ttl: 900 });
  await sleep(2100);
  await forget();
  await scan(old);
  is('an expired scan says it expired', true,
     !!(await until(async () => /That code expired\./.test((await page()).card))) || (await page()).card);
  is('...and makes no passkey', 0, await creds());

  // THE SHEET, in this computer's own app. A passkey is set up here already, so local trust alone
  // opens no window (fleet-serve windowGate): this browser is given one of its own first, from a
  // code the terminal opened, and the sheet touches it for 'phone-pair' each time it opens a code.
  await forget();
  await scan(codeIn(cli('enroll', 'desk-own')));
  is('this browser is given a passkey of its own first', true, !!(await until(async () => (await page()).in)) || (await page()).card);
  trust(true);
  const signed1 = await signs();
  await b.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await b.call('Page.navigate', { url: 'about:blank' });   // from the same page a # is no reload
  await b.call('Page.navigate', { url: `${LORIGIN}/#/settings` });
  await until(async () => (await page()).buttons.includes('Connect a phone'));
  const places = () => b.evaluate(() => [...document.querySelectorAll('.settings-body > section.panel')]
    .map(s => { const r = s.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.height)}`; }).join(' '));
  await sleep(600);
  const was = await places();
  await click('Connect a phone');
  const drawn = () => b.evaluate(() => {
    const s = document.querySelector('[role=dialog] .pair-qr');
    if (!s) return null;
    return { d: s.querySelector('path').getAttribute('d'), n: Number(s.getAttribute('viewBox').split(' ')[2]),
             code: document.querySelector('[role=dialog] .pair-code').textContent,
             left: document.querySelector('[role=dialog] .pair-left').textContent };
  });
  const s = await until(drawn);
  is('the app on this computer opens a sheet with a QR', true, !!s);
  is('...touching this browser\'s own passkey for it', true, (await signs()) > signed1);
  if (s) {
    const m = Array.from({ length: s.n }, () => new Array(s.n).fill(false));
    for (const [, x, y] of s.d.matchAll(/M(\d+) (\d+)/g)) m[y][x] = true;
    is('...which reads back as the link with the code under it', pairLink({ url: tailOrigin }, s.code), decode(m, 0));
    is('...and the time left', true, /^1[45]:\d\d left · works once$/.test(s.left) || s.left);
  }
  is('...moving nothing under it', was, await places());
  const used = new Authenticator({ rpId: tailHost, origin: tailOrigin, host: tailHost });
  await used.enroll(TAIL, s?.code || '');
  const said = () => b.evaluate(() => document.querySelector('[role=dialog]')?.textContent || '');
  is('a phone using the code is said on the sheet', true,
     !!(await until(async () => /A phone connected with this code\./.test(await said()))) || await said());
  await click('Done');
  patch({ enroll_ttl: 2 });
  await click('Connect a phone');
  is('a code that runs out says so, and offers a new one', true,
     !!(await until(async () => /This code expired\./.test(await said()) && (await page()).buttons.includes('New code'))) || await said());
  patch({ enroll_ttl: 900 });
  await click('New code');
  is('...which draws one', true, !!(await until(drawn)));
  cli('enroll', 'elsewhere');
  is('a code replaced from the terminal is said too', true,
     !!(await until(async () => /A newer code replaced this one\./.test(await said()))) || await said());
  await b.evaluate(() => document.querySelector('[role=dialog] .x').click());
  patch({ rp_id: 'localhost', origins: [`http://localhost:${port}`] });
  await until(async () => !(await said()));
  await click('Connect a phone');
  is('with no address for a phone, the sheet says what is missing', true,
     !!(await until(async () => (await said()).includes(en['pair.missing.name']))) || await said());
  is('...and draws no QR', false, !!(await drawn()));
  patch(named);
} finally {
  trust(false);
  patch({ ...named, enroll_ttl: 900 });
  try { fs.unlinkSync(peerFile); } catch {}
  await b.close();
}
flush();
process.exit(0);
