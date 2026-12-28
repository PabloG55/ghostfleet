// web/connect.js — the page a connected app opens to sign in (docs/CONNECT.md §1).
//
// Four steps, each only after the one before it:
//   1. ASK THE SERVER whether this app, with this exact redirect, is registered. Nothing else is
//      drawn first, and a refusal is shown here and NEVER redirected: the redirect is only a
//      string somebody typed until the server matched it. The server already asked once to serve
//      this file; it is asked again because the file can come from the service worker's cache.
//   2. THE PASSKEY: the gate's own challenge, assertion and session (passkey.js open). With
//      anyKey, because the browser an app opens for a sign-in keeps its own storage, not the
//      home-screen app's, and usually does not hold the credential id the app stored.
//   3. PICK A SESSION, from the owner's own profiles on this machine and its paired ones. Project
//      leads are left out by the server until the switch asks for them (all=1): a lead runs a
//      whole project, and an app talking to one by default would be the wrong default.
//      A SEARCH FIELD sits above the list, always. A query matches session and project names,
//      accent- and case-blind, and reaches the leads too (typing a name is asking for it), so it
//      fetches with all=1 and filters here. Cleared, the list is the switch's again. Only the
//      list is redrawn as you type: redrawing the card would take the focus and the keyboard.
//   4. CONSENT, in a sheet (a dialog at a desk): what the app may do, then Allow. The server
//      issues the code and says where to send the browser; Cancel goes back with access_denied.
//      ON THIS COMPUTER'S OWN ADDRESS, ONCE A PASSKEY IS SET UP, ALLOW TAKES ONE TOUCHED FOR IT
//      (fleet-serve gateWindow, 'connect-app'): the code goes to whoever asked for it and becomes a
//      bearer that works off this machine, and any program of the owner's reaches this address with
//      no sign-in at all. The picker says so (`passkey`), and the sheet says it before the tap. The
//      challenge is fetched when the sheet opens and the sensor is reached inside the tap, as the
//      unlock does (passkey.js freshNow), with any key the server can verify here (anyKey, as step
//      2). `enrol`: there is none it can verify here, so the sheet says how this computer makes
//      one, and Allow stays off. A session's Allow sends no passkey: its sign-in was one.
// Plain DOM, no framework: the page is the skin's card and rows (phone.css) and nothing else,
// and every word in it is set as text, never as markup.
import * as api from './api.js';
import * as pk from './passkey.js';
import { t, setLangSource, pickLang, normLang } from './ui/i18n.js';

// The owner's language, from the app's saved choice when this browser has one (web/ui/lang.js).
const lang = (() => { try { return normLang(localStorage.getItem('gfw.lang')); } catch { return null; } })() || pickLang(navigator.language);
setLangSource(() => lang);
document.documentElement.lang = lang;

const root = document.getElementById('connect');
const search = location.search;
const params = new URLSearchParams(search);
// q: what the search field holds. all: the answer with the leads in it, fetched for a query.
// pending: the fetch whose answer is still wanted. why: why the last one failed.
const st = { client: null, cancel: '', data: null, showAll: false, err: '', leaving: false, q: '', all: null, pending: null, why: '', rowH: 0 };

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const btn = (label, kind, onclick, extra = {}) => h('button', { type: 'button', class: `btn ${kind || ''}`.trim(), onclick, ...extra }, label);
const card = (...kids) => { root.replaceChildren(h('div', { class: 'auth-card' }, ...kids)); };
const appName = () => st.client?.name || params.get('client_id') || '';

function fail(message) {
  card(h('h1', null, t('connect.page.error')),
       h('p', { role: 'alert' }, message),
       h('p', { class: 'muted small' }, t('connect.page.nothingSent')));
}

async function start() {
  card(h('p', { class: 'muted' }, t('connect.page.checking')));
  // It has no time limit, and a silence is not an answer (api.js found): past a few seconds the page says that the
  // computer isn't answering, and goes on by itself when it does.
  const slow = setTimeout(() => card(h('p', { class: 'err', role: 'alert' }, t('phone.offlineNever')),
    h('div', { class: 'connect-actions' }, btn(t('phone.retry'), '', () => { api.askNow(); }))), 5000);
  await api.pinToPage();
  clearTimeout(slow);
  card(h('p', { class: 'muted' }, t('connect.page.checking')));
  if (api.mode() !== 'server') return fail(t('connect.page.noServer'));
  try { const c = await api.connectCheck(search); st.client = c.client; st.cancel = c.cancel; }
  catch (e) { return fail(String(e.message || e)); }
  api.restoreToken();
  if (api.localTrusted() || api.haveToken()) return load();
  signIn();
}

// ── 2. the passkey ─────────────────────────────────────────────────────────
function signIn() {
  const go = () => {
    if (pk.unlocking()) return;
    st.err = '';
    const p = pk.open({ anyKey: true });          // the sensor is reached inside the tap
    signInCard(true);
    p.then(() => load(), (e) => { st.err = pk.describe(e); signInCard(false); });
  };
  const signInCard = (waiting) => card(
    h('h1', null, t('connect.page.title', { name: appName() })),
    h('p', null, t('connect.page.sub', { name: appName() })),
    h('p', { class: 'muted' }, waiting ? t('connect.page.signingIn') : t('connect.page.signIn')),
    !pk.available() ? h('p', { class: 'err', role: 'alert' }, pk.unavailableReason()) : null,
    st.err ? h('p', { class: 'err', role: 'alert' }, st.err) : null,
    h('div', { class: 'connect-actions' },
      btn(t('connect.page.cancel'), 'ghost', cancel),
      btn(t('connect.page.signInBtn'), 'primary', go, { disabled: waiting || !pk.available() ? true : null })));
  signInCard(false);
  if (pk.available()) pk.prepare().catch((e) => { st.err = pk.describe(e); signInCard(false); });
}

// ── 3. the picker ──────────────────────────────────────────────────────────
async function load() {
  pk.release();
  try { st.data = await api.connectAuthorize(search + (st.showAll ? '&all=1' : '')); }
  catch (e) { if (e instanceof api.AuthError) return signIn(); return fail(String(e.message || e)); }
  picker();
}
const where = (s) => [s.project, s.host ? s.host_label : ''].filter(Boolean).join(' · ');
const fold = (v) => String(v || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// The sessions to list, and whether that is the whole answer: until the leads have arrived, a
// query has only been asked of part of the sessions, and neither "no match" nor "the only
// match" can be said yet.
function matches() {
  const q = fold(st.q.trim());
  if (!q) return { shown: st.data.sessions || [], complete: true };
  const from = st.showAll ? st.data : st.all;
  return { shown: ((from || st.data).sessions || []).filter(s => fold(s.session).includes(q) || fold(s.project).includes(q)), complete: !!from };
}
function listNodes() {
  const { shown, complete } = matches();
  if (!shown.length) {
    const q = st.q.trim();
    if (!q) return [h('p', { class: 'muted' }, t('connect.page.none'))];
    const text = complete ? t('connect.page.noMatch', { q }) : st.why || '\u00a0';
    return [h('div', { class: 'connect-nomatch muted', style: st.rowH ? { height: `${st.rowH}px` } : null, title: complete ? text : null }, h('span', null, text))];
  }
  const rows = [];
  let group = '';
  for (const s of shown) {
    const g = where(s);
    if (g !== group) { rows.push(h('div', { class: 'connect-group' }, g)); group = g; }
    rows.push(h('button', { type: 'button', class: 'row-item connect-row', onclick: () => consent(s),
                            'aria-label': `${s.session}, ${g}, ${t(`connect.page.state.${s.state}`)}` },
      h('span', { class: `connect-led ${s.state}`, style: { '--c': s.color }, 'aria-hidden': 'true' }),
      h('span', { class: 'grow' }, h('b', null, s.session),
        h('small', { class: 'muted' }, t(`connect.page.state.${s.state}`), s.lead ? ` · ${t('connect.page.lead')}` : ''))));
  }
  return rows;
}
const field = () => root.querySelector('.connect-search input');
// A row's height is read off the screen before it goes: fonts decide it, and the no-match line
// that takes its place is to be the same size.
function drawList() {
  const list = root.querySelector('.connect-sessions');
  if (!list) return;
  st.rowH = list.querySelector('.connect-row')?.offsetHeight || st.rowH;
  list.replaceChildren(...listNodes());
}
// The list keeps the height it had when the query began, so what is under it does not climb
// toward the finger as letters narrow the list.
function setQuery(q) {
  st.q = q;
  const list = root.querySelector('.connect-sessions');
  const on = !!q.trim();
  root.querySelector('.connect-clear').hidden = !q;
  if (!on) { st.all = null; st.pending = null; st.why = ''; list.style.minHeight = ''; return drawList(); }
  if (!list.style.minHeight) list.style.minHeight = `${list.offsetHeight}px`;
  if (!st.showAll && !st.all && !st.pending) fetchLeads();
  drawList();
}
async function fetchLeads() {
  const mine = st.pending = {};
  st.why = '';
  try {
    const all = await api.connectAuthorize(`${search}&all=1`);
    if (st.pending !== mine) return;
    st.all = all;
  } catch (e) {
    if (st.pending !== mine) return;
    if (e instanceof api.AuthError) { st.pending = null; return signIn(); }
    st.why = String(e.message || e);                // the next letter asks again
  }
  st.pending = null;
  drawList();
}
function searchField() {
  const input = h('input', { type: 'search', value: st.q, placeholder: t('connect.page.search'), 'aria-label': t('connect.page.search'),
    'aria-controls': 'connect-list', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search',
    oninput: (e) => setQuery(e.currentTarget.value),
    onkeydown: (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); input.value = ''; setQuery(''); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const { shown, complete } = matches();
      if (!e.repeat && st.q.trim() && complete && shown.length === 1) consent(shown[0], true);
    } });
  const clear = h('button', { type: 'button', class: 'connect-clear', hidden: st.q ? null : true, 'aria-label': t('connect.page.searchClear'),
    onclick: () => { input.value = ''; setQuery(''); input.focus(); } }, h('span', { 'aria-hidden': 'true' }, '×'));
  return h('div', { class: 'connect-search', role: 'search' }, input, clear);
}
// Typing anywhere on the picker is typing in the field: the focus moves during the keydown, so
// the letter lands there. Only a hardware keyboard sends one with nothing focused, so a phone's
// keyboard is never raised over the list by this. Space stays with the button it would press.
addEventListener('keydown', (e) => {
  const f = field();
  if (!f || e.target === f || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (e.key.length !== 1 || e.key === ' ' || document.querySelector('.scrim')) return;
  f.focus();
});

function picker() {
  const leads = st.showAll || st.data.leads_hidden > 0;
  st.all = null; st.pending = null; st.why = '';
  card(
    h('h1', null, t('connect.page.title', { name: appName() })),
    h('p', null, t('connect.page.sub', { name: appName() })),
    st.data.offline?.length ? h('p', { class: 'muted small' }, t('connect.offline', { hosts: st.data.offline.join(', ') })) : null,
    h('h2', { class: 'connect-group', id: 'pick' }, t('connect.page.pick')),
    searchField(),
    h('div', { class: 'connect-sessions', id: 'connect-list', role: 'group', 'aria-labelledby': 'pick' }, listNodes()),
    leads ? h('label', { class: 'set-row' },
      h('span', { class: 'grow' }, h('b', null, t('connect.page.showAll'))),
      h('span', { class: 'switch' },
        h('input', { type: 'checkbox', checked: st.showAll ? true : null, onchange: (e) => { st.showAll = e.currentTarget.checked; load(); } }),
        h('i'))) : null,
    h('div', { class: 'connect-actions' }, btn(t('connect.page.cancel'), 'ghost', cancel)));
  if (st.q) setQuery(st.q);                          // a query outlives the switch and a new sign-in
}

// ── 4. consent ─────────────────────────────────────────────────────────────
// byKey: opened with Enter from the field. The focus then rests on the sheet and not on Allow, so
// a second Enter, or one held down, authorizes nothing.
const PURPOSE = 'connect-app';
function consent(s, byKey = false) {
  const scope = (st.data.hosts || []).find(x => x.key === s.host)?.consent || { mcp: [], read: [], skills: [] };
  const list = (a) => (a && a.length ? a.join(', ') : t('connect.page.nothing'));
  let err = null, busy = false, needs = st.data.passkey === PURPOSE;
  const none = needs && !!st.data.enrol;
  const close = () => { removeEventListener('keydown', esc); scrim.remove(); if (byKey) field()?.focus(); };
  const esc = (e) => { if (e.key === 'Escape' && !busy) close(); };
  // What the sheet says about the passkey, above the buttons: nothing, that Allow asks for it, or
  // (none) how this computer makes one, with the command on its own line to copy.
  const said = () => (none ? [h('p', null, t('connect.page.passkeyNone')), h('pre', { class: 'pair-cmd' }, h('code', null, st.data.enrol))]
    : needs ? [h('p', null, pk.available() ? t('connect.page.passkeyAsk') : pk.unavailableReason())] : []);
  const ready = () => { if (needs && !none && pk.available()) pk.prepareFresh().catch(() => {}); };
  const allow = btn(t('connect.page.allow'), 'primary', async () => {
    if (busy || none) return;
    err.textContent = '';
    let touched = null;
    if (needs) {
      // Synchronously inside the tap: a round trip first would spend the tap's activation.
      touched = pk.freshNow(PURPOSE, { anyKey: true });
    }
    busy = true; allow.disabled = true; back.disabled = true;
    try {
      const assertion = touched ? await touched : null;
      const j = await api.connectGrant({ client_id: params.get('client_id'), redirect_uri: params.get('redirect_uri'),
        response_type: params.get('response_type'), code_challenge: params.get('code_challenge'),
        code_challenge_method: params.get('code_challenge_method'), state: params.get('state'),
        agent: { host: s.host, sock: s.sock, session: s.session } }, assertion);
      close();
      leave(j.redirect);
    } catch (e) {
      if (e instanceof api.AuthError) { close(); return signIn(); }
      busy = false; allow.disabled = false; back.disabled = false;
      // A passkey set up after the picker was drawn: the next tap asks for it.
      if (e && e.status === 428 && e.why === 'enrolled' && !needs) { needs = true; note.replaceChildren(...said()); ready(); err.textContent = t('connect.page.passkeyAgain'); return; }
      const name = (e && e.name) || '';
      err.textContent = name === 'NotAllowedError' || name === 'AbortError' ? t('connect.page.passkeyMissed')
        : name === 'NotReady' ? t('connect.page.passkeyGetting') : String(e.message || e);
    }
  }, none || (needs && !pk.available()) ? { disabled: true } : {});
  const back = btn(t('connect.page.back'), 'ghost', () => { if (!busy) close(); });
  err = h('p', { class: 'err', role: 'alert' });
  const note = h('div', { class: 'connect-passkey' }, said());
  ready();
  const title = t('connect.page.consentTitle', { name: appName(), session: s.session });
  const box = h('div', { class: 'modal sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    h('header', null, h('h2', null, t('connect.page.consentTitle', { name: appName(), session: s.session.replace(/-/g, '‑') }))),
    h('div', { class: 'modal-body' },
      h('p', null, t('connect.page.consentBody', { name: appName(), session: s.session })),
      h('p', { class: 'muted small' }, where(s)),
      h('dl', { class: 'connect-scope' },
        h('dt', null, t('connect.page.tools')), h('dd', null, list(scope.mcp)),
        h('dt', null, t('connect.page.reads')), h('dd', null, list(scope.read)),
        scope.skills?.length ? [h('dt', null, t('connect.page.skills')), h('dd', null, list(scope.skills))] : null),
      note, err),
    h('footer', null, back, allow));
  const scrim = h('div', { class: 'scrim sheet-scrim', onmousedown: (e) => { if (e.target === scrim && !busy) close(); } }, box);
  document.body.append(scrim);
  addEventListener('keydown', esc);
  (byKey || allow.disabled ? box : allow).focus();
}

function leave(to) {
  st.leaving = true;
  card(h('h1', null, t('connect.page.title', { name: appName() })), h('p', { class: 'muted' }, t('connect.page.returning', { name: appName() })));
  location.assign(to);
}
function cancel() { if (st.cancel) leave(st.cancel); }

start().catch((e) => fail(String((e && e.message) || e)));
