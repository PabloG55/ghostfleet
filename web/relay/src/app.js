// web/relay/src/app.js — the bootstrap: pair a machine from its QR, list what this phone has paired,
// open one through its relay, and mount the UI the machine sends (docs/relay.md §7, §8, §11).
//
// THE RULES IT KEEPS, and where each comes from:
//   - The pairing link's fragment leaves the address before anything else reads it (link.js).
//   - On iOS, Safari's storage is not the home-screen app's, and the device key has to be made
//     where it will be kept: a link opened in a Safari tab does not pair there. It shows how to
//     add the app to the Home Screen, and pairing finishes inside the installed app (decision 7).
//     How the link gets there was measured on iOS 26.5, in the web clip (landing, below): the
//     first machine's rides in on the address the app is added with, and a later one is pasted.
//   - A wrong machine key sends nothing more and offers nothing to accept (lib/relay/tunnel.mjs; §11).
//   - The passkey is asked for with a challenge already in hand: one automatic try, and if the
//     system wants a tap (NotAllowedError) a button whose tap asks at once (web/src/lock.jsx's rule).
//   - Anything raised opens as a sheet over the page; nothing is drawn inline where it would move
//     what is already there (the phone client's rule).
//   - The words for what went wrong are §11's, exactly (words.js). A machine's own reason for a
//     refusal goes to the console, never into the sheet beside them.
//   - Inside a machine, its page runs in a sandboxed frame (loader.js). What that page cannot do
//     for itself, this one does for it, for that machine only: the passkey (unlock, and a
//     destructive verb's assertion), opening a link, and a sheet when a stream hits a limit.
import * as store from './store.js';
import * as pk from './passkey.js';
import { openTunnel, backend, socketOrigin, inFront, TunnelError } from '../../../lib/relay/tunnel.mjs';
import { takeLink, onLink, linkHash, fromText } from './link.js';
import { uiDocument, mount } from './loader.js';
import { FAIL, W, sensor, noName, language } from './words.js';
import { h, btn, gate, modal } from './dom.js';

const root = document.getElementById('app');
const log = (...a) => console.info('[relay]', ...a);
let current = null;            // { tun, frame } of the machine on screen, if one is
let sheet = null;              // the one sheet raised, if any

const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const phoneName = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad'
    : /Android/.test(ua) ? 'Android phone' : /Macintosh/.test(ua) ? 'Mac' : 'phone';
};

// The relays this build may reach: its own policy's connect-src (build-relay.mjs writes it from the
// build's input). A QR naming any other relay is refused before a socket is tried, and a page that
// was never built (no policy, only its placeholder) reaches none.
function relayAllowed(relay) {
  const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  const dir = (meta?.content || '').split(';').map((x) => x.trim()).find((x) => x.startsWith('connect-src'));
  if (!dir) return false;
  let origin;
  try { origin = socketOrigin(relay); } catch { return false; }
  return dir.split(/\s+/).slice(1).includes(origin);
}

function show(screen) {
  root.replaceChildren(screen);
  document.title = 'ghostfleet';
  document.documentElement.lang = language();
}

// §11's line for a failure, as one paragraph: the bold sentence and the rest.
function say(f, extra) {
  const p = h('p', { class: 'relay-say' }, h('b', {}, f.title), ' ', f.text);
  if (f.code) p.append(h('code', {}, f.code), f.after || '');
  return extra ? [p, h('p', { class: 'muted small relay-reason' }, extra)] : [p];
}

// A failure, raised as a sheet. `again` adds a Try again; the wrong key never gets one that would
// go on with that key (it gets none at all: pairing again starts from a new QR).
function fail(code, m, { info = {}, again = null, onClose = null } = {}) {
  const name = m?.name || noName();
  const f = code === 'offline' ? FAIL.offline(name, info.last_seen)
    : code === 'other_host' ? FAIL.other_host(name, info.rp_id || '')
    : (FAIL[code] || FAIL.closed)(name);
  sheet?.close();
  const actions = [];
  // Trying again is not closing: what a close goes back to (the list) would be drawn over the card
  // that `again` puts up, and the passkey asked for with nothing on the screen to say what for.
  let trying = false;
  if (again) actions.push(btn('primary', W.tryAgain, () => { trying = true; s.close(); again(); }));
  actions.push(btn(again ? 'ghost' : 'primary', W.close, () => s.close()));
  if (info.bye) log(`${name}: closed (${info.bye})`);
  // The header names the machine and §11's sentence is the body's, said once: the header's face
  // is the pixel one, which is for a name and not for a sentence.
  const s = modal({ title: name, label: f.title, body: say(f, info.reason || info.text), actions, onClose: () => { sheet = null; if (!trying) onClose?.(); } });
  s.box.dataset.fail = code;
  sheet = s;
  return s;
}

// §11: too many connections retries by itself after 30 seconds, for as long as the sheet is up.
function busy(m, again, onClose) {
  let go = false;
  const s = fail('busy', m, { onClose: () => { clearTimeout(t); if (go) again(); else onClose(); } });
  const t = setTimeout(() => { if (sheet === s) { go = true; s.close(); } }, 30000);
}

// ── the list ───────────────────────────────────────────────────────────────────────────────
async function home(note = '') {
  leaveMachine();
  const ms = await store.listMachines();
  if (!ms.length) {
    const none = FAIL.none();
    show(gate({ sub: W.tagline, body: h('div', { class: 'stack' }, ...say(none), btn('primary', W.paste.button, pasteLink)) }));
    return;
  }
  const rows = ms.map((m) => {
    const host = (() => { try { return new URL(socketOrigin(m.relay).replace(/^ws/, 'http')).host; } catch { return m.relay; } })();
    const when = new Date(m.paired_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    return h('li', {}, h('button', { type: 'button', class: 'row-item relay-machine', 'data-machine': m.id, onclick: () => openMachine(m) },
      h('span', { class: 'relay-machine-text' }, h('b', {}, m.name), h('small', { class: 'muted' }, `${W.via(host)} · ${W.pairedOn(when)}`)),
      h('span', { class: 'relay-machine-go', 'aria-hidden': 'true' }, '›')));
  });
  show(gate({ sub: W.tagline, body: h('div', { class: 'stack' },
    note ? h('p', { class: 'ok', role: 'status' }, note) : null,
    h('h2', { class: 'relay-h' }, W.machines),
    h('ul', { class: 'rows relay-machines' }, ...rows),
    h('p', { class: 'muted small' }, W.addAnother),
    btn('ghost', W.paste.button, pasteLink)) }));
}

// ── pairing ────────────────────────────────────────────────────────────────────────────────
// A card whose one line says what is happening, and whose button (when there is one) is the next
// step. The line is the card's own, in a slot that is there from the start, so a change of step
// replaces words rather than adding a row.
function stepCard(title, { line = '', button = null } = {}) {
  const status = h('p', { class: 'muted relay-status', role: 'status', 'aria-live': 'polite' }, line);
  const slot = h('div', { class: 'relay-slot' }, button);
  show(gate({ sub: W.tagline, body: h('div', { class: 'stack' }, h('h2', { class: 'relay-h' }, title), status, slot) }));
  return { line: (t) => { status.textContent = t; }, button: (b) => slot.replaceChildren(...(b ? [b] : [])) };
}

// Safari on iOS: this tab's storage is not the installed app's, so it does not pair here.
//
// MEASURED ON iOS 26.5, IN THE INSTALLED WEB CLIP (driven by XCUITest, never by Safari alone):
//   - Add to Home Screen stores this tab's address as it stands when Add is tapped, fragment and
//     all (after a replaceState, not as the page was opened), and the app's first launch opens
//     exactly that address. It is the one way measured that gets the link into the app with
//     nothing typed, so the link goes BACK into the address here. It adds no copy: the camera
//     opened this tab with it, and replaceState rewrites that same entry.
//   - A manifest start_url wins over the address: the clip kept the start_url and lost the link.
//     So the manifest has none (build-relay.mjs refuses one).
//   - Safari's storage does not reach the app, and a link opened once the app is installed opens
//     in Safari, not in the app. So for a later machine this tab offers the link to copy, and the
//     app pastes it (pasteLink): a tap on iOS's own Paste, still nothing typed.
function landing(L) {
  try { history.replaceState(history.state, '', location.pathname + location.search + linkHash(L)); } catch {}
  const steps = h('ol', { class: 'relay-steps' }, h('li', {}, W.install.step1), h('li', {}, W.install.step2), h('li', {}, W.install.step3(L.name)));
  const copy = btn('ghost', W.install.copy, async () => {
    try {
      await navigator.clipboard.writeText(location.origin + location.pathname + linkHash(L));
      copy.textContent = W.install.copied;
    } catch (e) {
      log('copy:', e?.name || e);
      copyNote.textContent = W.install.copyFailed;
    }
  });
  const copyNote = h('p', { class: 'muted small relay-copy-note', role: 'status', 'aria-live': 'polite' }, W.install.alreadyHow);
  show(gate({ sub: W.tagline, body: h('div', { class: 'stack' },
    h('h2', { class: 'relay-h' }, W.install.title),
    h('p', {}, W.install.why(L.name)),
    steps,
    h('p', { class: 'muted small' }, W.install.soon),
    h('div', { class: 'relay-already' }, h('h3', { class: 'relay-h3' }, W.install.already), copyNote, copy)) }));
  document.body.dataset.landing = '1';
}

// ── a link pasted into the installed app ───────────────────────────────────────────────────
// The clipboard is read only on this tap (iOS asks with its own Paste), only a pairing link is
// used, and nothing else it holds is shown or kept. Where reading it is refused or it holds no
// link, a sheet takes the link pasted by hand.
async function pasteLink() {
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch (e) { log('paste:', e?.name || e); }
  const L = fromText(text);
  text = '';
  if (L && !L.bad) { sheet?.close(); return handle(L); }
  pasteSheet(L ? W.paste.notLink : '');
}

function pasteSheet(note = '') {
  sheet?.close();
  const input = h('input', { type: 'url', id: 'relay-paste', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'go' });
  const status = h('p', { class: 'muted small relay-paste-note', role: 'status', 'aria-live': 'polite' }, note || W.paste.hint);
  const go = () => {
    const L = fromText(input.value);
    if (!L || L.bad) { status.textContent = W.paste.notLink; input.focus(); return; }
    input.value = '';
    s.close();
    handle(L);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  const s = modal({ title: W.paste.title, body: [h('label', { class: 'field', for: 'relay-paste' }, h('span', {}, W.paste.label), input), status],
    actions: [btn('primary', W.paste.go, go), btn('ghost', W.cancel, () => s.close())], onClose: () => { sheet = null; } });
  sheet = s;
  input.focus({ preventScroll: true });
}

// A link the app has acted on, kept as a hash under its own label (store.js seen): one-way, and
// not the pairing key, which is the code hashed under another (lib/relay/noise.mjs pskFromCode).
async function seenKey(L) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ghostfleet-relay/seen\0${L.code}`));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
// Failures that never reached the machine's handshake: the code is unspent, so the link stays live.
const UNSPENT = new Set(['relay_down', 'offline', 'busy', 'allowance', 'timeout', 'other_relay', 'no_passkey']);

// Failures the passkey step waits out: nobody has said the pairing is over, so its button stays and
// the next tap connects again.
const WAITABLE = new Set(['relay_down', 'offline', 'busy', 'allowance', 'timeout', 'closed']);
// How long a challenge is used for: the machine's 120 seconds (fleet-serve CHALLENGE_TTL), less the
// time a person takes in front of the sensor.
const CHALLENGE_GOOD = 100000;
let abandon = null;            // lets go of the pairing on screen, when another link takes its place

// THE PASSKEY STEP CAN BE LEFT AND COME BACK TO (relay.md §6.2). It waits for a person, and a page
// that nobody is looking at loses its session in 45 seconds, with the code already spent. The code
// is never used again: what opens the next session is this phone's own device key, which the code
// let in, and the machine takes it for as long as the code would have been good. The key is kept
// under the link's hash until then, so the same QR scanned again, or the app opened again after
// iOS threw it away, finds it. No other phone has it.
async function pair(L) {
  abandon?.();
  if (L.bad) return fail('bad_link', L, { onClose: () => home() });
  if (!relayAllowed(L.relay)) return fail('other_relay', L, { onClose: () => home() });
  if (!pk.available()) return fail('no_passkey', L, { onClose: () => home() });
  const card = stepCard(W.pairWith(L.name), { line: W.connecting });
  const be = backend();
  let tun = null, p = null, asked = 0, out = false;
  const mine = abandon = () => { out = true; tun?.close(); };
  const seen = await seenKey(L).catch(() => null);
  let device = seen ? await store.halfPaired(seen).catch(() => null) : null;
  let known = !!device;                                         // the code let this key in already
  if (seen && !known) await store.markSeen(seen).catch((e) => log('seen:', e?.message || e));
  // A session, if there is none, and a challenge made in it (one is good nowhere else).
  const offer = async () => {
    const was = tun;
    if (!tun || tun.closed) {
      const t = await openTunnel({ relay: L.relay, machine: L.machine, pin: L.pin, device, code: known ? null : L.code, be });
      L.code = null; known = true;                              // used: the window it opened is spent
      if (out) { t.close(); throw new TunnelError('closed'); }
      tun = t;
    }
    await tun.send({ t: 'pair', name: phoneName() });
    const r = (await tun.next((x) => x.t === 'paired' || x.t === 'auth_fail')).header;
    if (r.t !== 'paired') { log('pairing refused:', r.reason || r.text || '(no reason)'); throw new TunnelError('refused'); }
    if (r.rp_id !== location.hostname) throw new TunnelError('other_host', { rp_id: r.rp_id });
    p = r; asked = Date.now();
    if (seen && r.left > 0) store.keepHalf(seen, device, asked + r.left * 1000).catch((e) => log('half:', e?.message || e));
    if (tun !== was) { const t = tun; t.onRecord((rec) => { if (rec === null && t === tun && t.closed.code !== 'closed') failOut(new TunnelError(t.closed.code)); }); }
  };
  const paired = async ({ cred, device_id, token = null, exp = null }) => {
    await store.putMachine({ id: L.machine, relay: L.relay, pin: L.pin, name: L.name, device, device_id: device_id || p.device,
      cred, rp_id: p.rp_id, token, token_exp: exp, paired_at: Date.now(), ui_hash: null });
    over();
    log(`paired ${L.name} (${L.machine})`);
    return home(W.paired(L.name));
  };
  const finish = async (reg) => {
    await tun.send(reg);
    const r = (await tun.next((x) => x.t === 'auth_ok' || x.t === 'auth_fail')).header;
    if (r.t === 'auth_ok') return paired({ cred: reg.id, device_id: r.device, token: r.token || null, exp: r.expires_at || null });
    // Refused, with a fresh challenge while tries remain; after the last the machine says bye.
    if (r.challenge) { p = { ...p, challenge: r.challenge }; asked = Date.now(); }
    log('pairing refused:', r.reason || '(no reason)');
    fail('refused', L);
    ask();
  };
  // `done`: the machine has this phone's passkey already, and its answer was lost on the way.
  const step = () => (p.done ? paired({ cred: p.cred }) : pk.create({ challenge: p.challenge, rpId: p.rp_id, user: p.user, label: L.name }).then(finish, onPasskeyError)).catch(lost);
  // Connected first when what is behind the button has gone, so no face is asked for a passkey that
  // nobody would take. A machine that sends no `left` cannot be asked for a second challenge.
  const stale = () => !p || !tun || tun.closed || (p.left != null && Date.now() - asked > CHALLENGE_GOOD);
  const tapped = () => {
    card.button(btn('primary', W.waitingFor(sensor()), null, { disabled: true }));
    if (!stale()) return step();
    offer().then(step, comeBack);
  };
  const ask = () => { if (out) return; card.line(W.passkeyWhy(L.name, sensor())); card.button(btn('primary', W.makePasskey(L.name), tapped)); };
  const onPasskeyError = (e) => {
    if (e.code === 'other_host') return failOut(new TunnelError('other_host', { rp_id: p.rp_id }));
    if (e.code !== 'not_allowed') log('passkey:', e.cause?.name || e.code, e.cause?.message || '');
    ask();
  };
  // The session went while the passkey was being made, or before the answer to it came. Asked again
  // before anything is said, because the machine may have it.
  const lost = async (e) => {
    if (out || !WAITABLE.has(e?.code)) return failOut(e);
    try { await offer(); } catch (x) { return comeBack(x); }
    if (p.done) return step();
    comeBack(e);
  };
  const comeBack = (e) => {
    if (out) return;
    if (!(e instanceof TunnelError)) log('pairing failed:', e);
    const code = e instanceof TunnelError ? e.code : 'relay_down';
    // The machine let go of this phone's key: the time to finish in has passed.
    if (code === 'forgotten') return failOut(new TunnelError('pair_timeout'));
    if (!WAITABLE.has(code)) return failOut(e);
    if (code === 'busy') return busy(L, tapped, ask);
    fail(code, L, { info: e.info || {}, again: tapped, onClose: ask });
  };
  // Over, one way or the other: nothing of it is kept but that the link was acted on.
  const over = () => {
    out = true; tun?.close();
    if (abandon === mine) abandon = null;
    if (seen) store.markSeen(seen).catch(() => {});
  };
  const failOut = (e) => { if (out) return; over(); fail(e?.code || 'closed', L, { info: e?.info || {}, onClose: () => home() }); };
  try {
    // The device key is made here, where it will be kept, and never leaves as bytes.
    device = device || await be.generateKeyPair({ extractable: false });
    card.line(W.checking(L.name));
    await offer();
  } catch (e) {
    if (known) return comeBack(e);
    if (out) return;
    if (!(e instanceof TunnelError)) log('pairing failed:', e);
    const code = e instanceof TunnelError ? e.code : 'relay_down';
    over();
    if (seen && UNSPENT.has(code)) store.forgetSeen(seen).catch(() => {});
    return void fail(code, L, { info: e.info || {}, onClose: () => home() });
  }
  // One automatic try, with the challenge in hand; a system that wants a tap gets the button.
  card.line(W.waitingFor(sensor()));
  step();
}

// ── a machine ──────────────────────────────────────────────────────────────────────────────
function leaveMachine() {
  if (!current) return;
  const c = current; current = null;
  c.unwait?.();
  c.frame?.close();
  c.tun?.close();
  delete document.body.dataset.machine;
}

// THE SIGN-IN IS THE STORE'S, read at the moment it is presented and never taken from a row read
// earlier: a lock clears the stored one, and a row may be older than the lock. No row, or no store:
// nothing to present, and the machine asks for the passkey.
const signInNow = async (id) => (await store.getMachine(id).catch(() => null))?.token || '';

// `card`: the unlock card already up, when its tap has to connect again (tapped, below). It stays
// as it is, its button saying the tap was taken, and Face ID follows.
async function openMachine(m, { retry = 0, card: up = null } = {}) {
  leaveMachine();
  if (!relayAllowed(m.relay)) return fail('other_relay', m);
  const card = up || stepCard(m.name, { line: W.connecting });
  let tun = null;
  try {
    m = (await store.getMachine(m.id).catch(() => null)) || m;
    tun = await openTunnel({ relay: m.relay, machine: m.id, pin: m.pin, device: m.device });
    current = { tun };
    // A token still live opens it without the passkey; after 15 minutes unused it is not, and
    // the machine asks for the passkey on a challenge bound to this tunnel (relay.md §8).
    await tun.send({ t: 'auth', token: await signInNow(m.id) });
    let r = (await tun.next((x) => ['auth_ok', 'need_passkey', 'auth_fail'].includes(x.t))).header;
    if (r.t === 'auth_ok') return enter(m, tun, r.expires_at);
    if (r.t === 'auth_fail') { log(`${m.name} refused:`, r.reason || '(no reason)'); throw new TunnelError('refused'); }
    let ask = r, asked = Date.now();
    const unlockBtn = () => btn('primary', W.unlock(sensor()), tapped, { 'data-unlock': '1' });
    const finish = async (a) => {
      card.button(btn('primary', W.unlocking, null, { disabled: true }));
      await tun.send(a);
      const ok = (await tun.next((x) => x.t === 'auth_ok' || x.t === 'auth_fail')).header;
      if (ok.t === 'auth_ok') {
        const fresh = await store.patchMachine(m.id, { token: ok.token || null, token_exp: ok.expires_at || null });
        return enter(fresh || m, tun, ok.expires_at);
      }
      // Refused: §11's words, the machine's reason to the console, and a new challenge for the
      // next tap.
      log(`${m.name} refused the passkey:`, ok.reason || '(no reason)');
      fail('refused', m);
      await tun.send({ t: 'auth', token: '' });
      ask = (await tun.next((x) => x.t === 'need_passkey')).header; asked = Date.now();
      card.line(W.locked(m.name, sensor())); card.button(unlockBtn());
    };
    const onErr = (e) => {
      if (e.code === 'other_host') return failOut(new TunnelError('other_host', { rp_id: ask.rp_id }));
      if (e.code !== 'not_allowed') log('passkey:', e.cause?.name || e.code, e.cause?.message || '');
      card.line(W.locked(m.name, sensor())); card.button(unlockBtn());
    };
    let out = false;
    const failOut = (e) => { if (out) return; out = true; leaveMachine(); fail(e.code || 'closed', m, { info: e.info || {}, onClose: () => home() }); };
    function tapped() {
      card.button(btn('primary', W.unlocking, null, { disabled: true }));
      // A card can wait longer than what is behind it: the session ends while the app is away (or
      // at its hour), and a challenge is good for two minutes. Either one takes the face and then
      // refuses it, so the tap connects first and asks after (relay.md §5.5).
      if (tun.closed || Date.now() - asked > CHALLENGE_GOOD) return openMachine(m, { card });
      pk.get({ challenge: ask.challenge, rpId: ask.rp_id, allow: ask.allow }).then(finish, onErr).catch(failOut);
    }
    if (!up) card.line(W.waitingFor(sensor()));
    pk.get({ challenge: ask.challenge, rpId: ask.rp_id, allow: ask.allow }).then(finish, onErr).catch(failOut);
  } catch (e) {
    leaveMachine();
    const code = e instanceof TunnelError ? e.code : 'relay_down';
    if (!(e instanceof TunnelError)) log('open failed:', e);
    if (code === 'busy' && retry < 10) return busy(m, () => openMachine(m, { retry: retry + 1 }), () => home());
    fail(code, m, { info: e.info || {}, again: ['relay_down', 'offline', 'closed', 'tampered', 'timeout'].includes(code) ? () => openMachine(m) : null, onClose: () => home() });
  }
}

async function enter(m, tun, exp = null) {
  const bar = h('header', { class: 'relay-bar' },
    h('button', { type: 'button', class: 'btn ghost sm relay-back', onclick: () => home() }, `‹ ${W.back}`),
    h('b', { class: 'relay-bar-name' }, m.name),
    h('span', { class: 'relay-bar-end' }));
  // AN EMPTY SCREEN SAYS WHY. Until the client says its first word there is nothing under the bar. On a phone that
  // is out of memory that took up to a minute with nothing said, so the page says it, over the frame, for as long as it lasts
  // (loader.js mount). It takes nothing down: every one measured went on by itself, and ‹ Computers is there for the rest.
  const late = h('p', { class: 'muted relay-late', role: 'status' });
  const body = h('div', { class: 'relay-body' }, late);
  show(h('div', { class: 'relay-shell', 'data-machine': m.id }, bar, body));
  document.body.dataset.machine = m.id;
  const c = current = { tun, m };
  watch(c, tun);
  try {
    const doc = await uiDocument(tun, m);
    if (current !== c || c.later) return;
    log(`${m.name}: document ${doc.hash.slice(0, 12)} (${doc.cached ? 'kept' : 'fetched'})`);
    const settings = await store.getSettings(m.id).catch(() => ({}));
    if (current !== c || c.later) return;
    c.frame = mount(body, { text: doc.text, m, tun, log, ui: bridgeUi(c), onLate: (is) => { late.textContent = is ? W.late(m.name) : ''; },
      boot: { unlocked: true, exp: Number(exp) || Number(m.token_exp) || 0, settings },
      onGone: (why) => { leaveMachine(); fail('closed', m, { info: { reason: `its page ${why}` }, onClose: () => home() }); } });
  } catch (e) {
    if (current !== c || c.later) return;
    if (!inFront() && MENDABLE.has(e?.code)) return openLater(c);
    leaveMachine();
    fail(e instanceof TunnelError ? e.code : 'closed', m, { info: e.info || {}, onClose: () => home() });
  }
}

// ── a machine's page, served ───────────────────────────────────────────────────────────────
// The tunnel ending takes the frame down with it and says why, unless the frame is up and the
// cut is one a new connection can mend: then the page stays where it is, the tunnel is opened
// again with the session it had (relay.md §5.5), reads go again, and a change that was already
// out is asked about rather than sent again (loader.js attach).
//
// NOBODY LOOKING, NOTHING RECONNECTS. A page behind another sends no ping, so the machine ends its
// session at 45 seconds. Made again there and then, the new one presents the stored sign-in, which
// the machine takes as use: every 45 seconds another 15 minutes, for as long as the page stayed
// open behind the others, and whoever came back to it hours later was let in with no Face ID. So a
// session that ends while the page is hidden is made again when the page is in front, not before.
const MENDABLE = new Set(['closed', 'relay_down', 'timeout', 'offline']);
// Resolves when the page is in front, at once if it is. The one listener is `c`'s, and leaving the
// machine takes it away (leaveMachine).
function front(c) {
  if (inFront()) return Promise.resolve();
  return new Promise((resolve) => {
    const on = () => { if (inFront()) c.unwait(); };
    c.unwait = () => { document.removeEventListener('visibilitychange', on); c.unwait = null; resolve(); };
    document.addEventListener('visibilitychange', on);
  });
}
// Its page was still on its way, so there is nothing on screen to keep: opened from the start.
function openLater(c) {
  c.later = true;
  front(c).then(() => { if (current === c) openMachine(c.m); });
}
function watch(c, tun) {
  tun.onRecord((rec) => {
    if (rec !== null || current !== c || c.tun !== tun) return;
    const why = tun.closed?.code || 'closed';
    if (c.frame && MENDABLE.has(why)) { c.up = mend(c, why); return; }
    if (!c.frame && !inFront() && MENDABLE.has(why)) return openLater(c);
    leaveMachine();
    fail(why, c.m, { again: why === 'forgotten' ? null : () => openMachine(c.m), onClose: () => { if (!current) home(); } });
  });
}
async function mend(c, why) {
  c.frame.dropped();
  c.locked = null;
  for (let i = 0; i < 3 && current === c; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1000 * 2 ** (i - 1)));
    // Back in front it starts over: a try spent on the way out is not one of the three.
    if (!inFront()) { await front(c); i = 0; }
    if (current !== c) return;
    let t = null;
    try {
      const m = (await store.getMachine(c.m.id)) || c.m;
      t = await openTunnel({ relay: m.relay, machine: m.id, pin: m.pin, device: m.device });
      await t.send({ t: 'auth', token: await signInNow(m.id) });
      const r = (await t.next((x) => ['auth_ok', 'need_passkey', 'auth_fail'].includes(x.t))).header;
      if (current !== c) { t.close(); return; }
      // A session that lapsed meanwhile: the frame finds out on its next request and shows its
      // own lock, and this challenge is kept for that unlock.
      if (r.t === 'need_passkey') c.locked = { ...r, at: Date.now() };
      c.tun = t;
      watch(c, t);
      log(`${c.m.name}: reconnected after the connection ${why === 'closed' ? 'closed' : `failed (${why})`}`);
      c.frame.attach(t);
      return;
    } catch (e) {
      t?.close();
      // Told from a computer that went to sleep by openTunnel, which asks twice; but a page hidden
      // meanwhile has its connections cut under it, so a try that ended there settles nothing.
      const cut = e?.code === 'wrong_key' && e.info.unanswered && !inFront();
      if (e?.code === 'forgotten' || (e?.code === 'wrong_key' && !cut)) { why = e.code; break; }
      why = e?.code || why;
      if (!inFront()) i = -1;                        // hidden again: nothing is counted, and nothing raised
    }
  }
  if (current !== c) return;
  leaveMachine();
  fail(why, c.m, { again: why === 'forgotten' || why === 'wrong_key' ? null : () => openMachine(c.m), onClose: () => { if (!current) home(); } });
}

// A sheet whose one button asks for the passkey inside its own tap: for when the tap the frame
// took no longer counts by the time it reached this page (NotAllowedError, at once, no sheet).
// Cancelled, it rejects as the sensor would have.
const cancelled = () => Object.assign(new Error('the passkey sheet was closed'), { name: 'NotAllowedError' });
function tapFor(m, line, label, run) {
  return new Promise((resolve, reject) => {
    sheet?.close();
    let settled = false;
    const go = () => {
      b.disabled = true; b.textContent = W.waitingFor(sensor());
      run().then((a) => { settled = true; s.close(); resolve(a); }, (e) => {
        if (e?.code === 'not_allowed') { b.disabled = false; b.textContent = label; return; }
        settled = true; s.close(); reject(e);
      });
    };
    const b = btn('primary', label, go);
    const s = modal({ title: m.name, label, body: [h('p', { class: 'relay-say' }, line)], actions: [b, btn('ghost', W.cancel, () => s.close())],
      onClose: () => { sheet = null; if (!settled) { settled = true; reject(cancelled()); } } });
    s.box.dataset.ask = 'passkey';
    sheet = s;
  });
}
// The sensor's error, as the frame's client names one (web/passkey.js describe).
const named = (e) => Object.assign(new Error(e?.cause?.message || e?.message || 'the passkey did not finish'),
  { name: e?.code === 'not_allowed' ? 'NotAllowedError' : e?.code === 'other_host' ? 'SecurityError' : 'Error' });

// What the frame asks of this page, for the machine `c` holds and no other (loader.js `ui`).
function bridgeUi(c) {
  const m = c.m;
  // A challenge for the next destructive tap. The machine binds each one to the tunnel session
  // that asked for it (§8), so one kept across a reconnect is refused on the new tunnel ("not one
  // this listener issued"), and the verb it was kept for fails at the moment of the tap. Kept
  // with its tunnel, it is used only on that tunnel.
  let fresh = null;
  let q = Promise.resolve();                       // auth records on one tunnel, one at a time
  const serial = (f) => { const p = q.then(f, f); q = p.catch(() => {}); return p; };
  const ttlOk = (x, ms) => x && Date.now() - x.at < ms;
  // A challenge to unlock with, from the machine, on the tunnel open now (bound to it, §8).
  // While the connection is being made again (mend), whatever the frame asks waits for it: coming
  // back in front wakes the frame and this page at once, and the frame's lock is often first.
  const askUnlock = () => serial(async () => {
    await c.up;
    const t = c.tun;
    await t.send({ t: 'auth', token: '' });
    const r = (await t.next((x) => x.t === 'need_passkey' || x.t === 'auth_fail')).header;
    if (r.t !== 'need_passkey') throw Object.assign(new Error(FAIL.refused(m.name).title), { name: 'Error' });
    c.locked = { ...r, at: Date.now() };
    return c.locked;
  });
  const signIn = (a) => serial(async () => {
    const t = c.tun;
    await t.send(a);
    const ok = (await t.next((x) => x.t === 'auth_ok' || x.t === 'auth_fail')).header;
    if (ok.t !== 'auth_ok') {
      log(`${m.name} refused the passkey:`, ok.reason || '(no reason)');
      c.locked = null;
      fail('refused', m);
      throw Object.assign(new Error(FAIL.refused(m.name).title), { name: 'Error' });
    }
    c.locked = null;
    await store.patchMachine(m.id, { token: ok.token || null, token_exp: ok.expires_at || null });
    return ok.expires_at;
  });
  const challenge = async () => {
    await c.up;
    const tun = c.tun;
    const r = await tun.request('GET', '/api/auth/challenge');
    const j = r.status === 200 ? r.json() : null;
    if (!j?.challenge) throw Object.assign(new Error(`${m.name} did not issue a challenge (HTTP ${r.status})`), { name: 'Error' });
    return { challenge: j.challenge, rp_id: j.rp_id, allow: (j.allow || []).map((x) => x.id || x), ttl: Number(j.ttl) || 120, at: Date.now(), tun };
  };
  return {
    // Unlock: the sensor at once, while the frame's tap may still count, with a challenge kept
    // from when it locked; a sheet with a button of this page's own when it does not count.
    async unlock({ auto }) {
      await c.up;
      let ask = ttlOk(c.locked, CHALLENGE_GOOD) ? c.locked : null;
      // A stored token may still be live (a frame that locked on a hiccup): then no sensor at all.
      const kept = (await store.getMachine(m.id))?.token;
      if (!ask && kept) {
        const r = await serial(async () => {
          await c.tun.send({ t: 'auth', token: kept });
          return (await c.tun.next((x) => ['auth_ok', 'need_passkey', 'auth_fail'].includes(x.t))).header;
        });
        if (r.t === 'auth_ok') return r.expires_at;
        if (r.t === 'need_passkey') ask = c.locked = { ...r, at: Date.now() };
      }
      if (!ask) ask = await askUnlock();
      const get = () => pk.get({ challenge: ask.challenge, rpId: ask.rp_id, allow: ask.allow });
      let a;
      try { a = await get(); }
      catch (e) {
        if (e.code !== 'not_allowed' || auto) throw named(e);
        a = await tapFor(m, W.locked(m.name, sensor()), W.unlock(sensor()), get).catch((x) => { throw x.name ? x : named(x); });
      }
      return signIn(a);
    },
    // A destructive verb's second passkey (§7): a challenge for this session from the machine,
    // signed here; the header is the page's to attach, and the frame gets only a handle.
    async assertion(purpose) {
      await c.up;
      let ch = fresh && fresh.tun === c.tun && ttlOk(fresh, fresh.ttl * 1000 - 20000) ? fresh : null;
      fresh = null;
      if (!ch) ch = await challenge();
      const get = () => pk.get({ challenge: ch.challenge, rpId: ch.rp_id, allow: ch.allow });
      let a;
      try { a = await get(); }
      catch (e) {
        if (e.code !== 'not_allowed') throw named(e);
        a = await tapFor(m, W.confirmWhy(m.name, sensor()), W.confirm(sensor()), get).catch((x) => { throw x.name ? x : named(x); });
      }
      this.prepare();
      return JSON.stringify({ id: a.id, purpose, client_data: a.client_data, authenticator_data: a.authenticator_data, signature: a.signature });
    },
    prepare() { if (!fresh) challenge().then((x) => { fresh = x; }, (e) => log('challenge:', e?.message || e)); },
    // The frame locked (its 401, or the person): the session is dropped here and on the machine,
    // and a challenge is kept for the unlock that follows. A connection made again meanwhile may
    // have presented the sign-in this drops, so it is asked to lock too, unless it already did.
    // With no connection the machine never hears of it, so the copy in the row goes with the stored
    // one: nothing here has a sign-in left to present.
    async lock() {
      c.m = { ...c.m, token: null, token_exp: null };
      store.patchMachine(m.id, { token: null, token_exp: null }).catch(() => {});
      await c.up;
      if (current === c && !c.tun.closed && !ttlOk(c.locked, CHALLENGE_GOOD)) askUnlock().catch((e) => log('lock:', e?.message || e));
    },
    slid(exp) { store.patchMachine(m.id, { token_exp: exp }).catch(() => {}); },
    limit(kind) { const f = FAIL[kind](m.name); fail(kind, m); return f; },
    // §11's last phone row, as one sheet for however many changes were out.
    checking(n) {
      sheet?.close();
      const f = FAIL.checking(m.name);
      const lines = h('div', { class: 'stack' }, ...say(f));
      const s = modal({ title: m.name, label: f.title, body: [lines], actions: [btn('primary', W.close, () => s.close())], onClose: () => { sheet = null; } });
      s.box.dataset.fail = 'checking';
      sheet = s;
      let left = n;
      const got = [];
      return {
        // how: 'ran_once', 'not_run', 'unsure' or 'timeout', each §11's line of that name.
        done(how) {
          got.push(how);
          if (--left > 0 || !s.el.isConnected) return;
          lines.replaceChildren(...got.flatMap((x) => say(FAIL[x](m.name))));
          s.box.setAttribute('aria-label', FAIL[how](m.name).title);
          s.box.dataset.fail = got.every((x) => x === how) && how !== 'timeout' ? how : 'checked';
        },
      };
    },
    // A link the page asked to open: shown, and opened only from this page's own tap.
    openLink(url) {
      sheet?.close();
      const s = modal({ title: W.openLink.title, body: [h('p', { class: 'muted small' }, W.openLink.why(m.name)), h('p', { class: 'relay-url' }, h('code', {}, url))],
        actions: [btn('primary', W.openLink.go, () => { window.open(url, '_blank', 'noopener,noreferrer'); s.close(); }), btn('ghost', W.cancel, () => s.close())],
        onClose: () => { sheet = null; } });
      s.box.dataset.ask = 'link';
      sheet = s;
    },
  };
}

// ── start ──────────────────────────────────────────────────────────────────────────────────
async function handle(L) {
  if (!L) return false;
  if (L.bad) { fail('bad_link', L, { onClose: () => home() }); return true; }
  if (isIOS() && !standalone()) { landing(L); return true; }
  // The installed app reopens the link it was added with on every cold launch (link.js): acted on
  // once, and after that the app opens on its list as if it had come with none. Unless its pairing
  // is only half done: iOS closes an app it has no room for, and the passkey step is where one waits.
  if (L.launch) {
    const k = await seenKey(L).catch(() => null);
    if (k && await store.wasSeen(k).catch(() => false) && !(await store.halfPaired(k).catch(() => null))) { log('the link this app opened with was acted on before'); return false; }
  }
  pair(L);
  return true;
}

export async function start() {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
    show(gate({ sub: W.tagline, body: h('div', { class: 'stack' }, ...say(FAIL.no_passkey())) }));
    return;
  }
  onLink((L) => { takeLink(); handle(L); });
  store.dropHalves().catch((e) => log('half:', e?.message || e));
  if (!(await handle(takeLink()))) await home();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => log('no service worker:', e?.message || e));
}
