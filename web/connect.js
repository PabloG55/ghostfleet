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
//   4. CONSENT, in a sheet (a dialog at a desk): what the app may do, then Allow. The server
//      issues the code and says where to send the browser; Cancel goes back with access_denied.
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
const st = { client: null, cancel: '', data: null, showAll: false, err: '', leaving: false };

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
  await api.pinToPage();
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
function picker() {
  const shown = st.data.sessions || [];
  const leads = st.showAll || st.data.leads_hidden > 0;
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
  card(
    h('h1', null, t('connect.page.title', { name: appName() })),
    h('p', null, t('connect.page.sub', { name: appName() })),
    st.data.offline?.length ? h('p', { class: 'muted small' }, t('connect.offline', { hosts: st.data.offline.join(', ') })) : null,
    h('h2', { class: 'connect-group', id: 'pick' }, t('connect.page.pick')),
    shown.length ? h('div', { class: 'connect-sessions', role: 'group', 'aria-labelledby': 'pick' }, rows)
      : h('p', { class: 'muted' }, t('connect.page.none')),
    leads ? h('label', { class: 'set-row' },
      h('span', { class: 'grow' }, h('b', null, t('connect.page.showAll'))),
      h('span', { class: 'switch' },
        h('input', { type: 'checkbox', checked: st.showAll ? true : null, onchange: (e) => { st.showAll = e.currentTarget.checked; load(); } }),
        h('i'))) : null,
    h('div', { class: 'connect-actions' }, btn(t('connect.page.cancel'), 'ghost', cancel)));
}

// ── 4. consent ─────────────────────────────────────────────────────────────
function consent(s) {
  const scope = (st.data.hosts || []).find(x => x.key === s.host)?.consent || { mcp: [], read: [], skills: [] };
  const list = (a) => (a && a.length ? a.join(', ') : t('connect.page.nothing'));
  let err = null, busy = false;
  const close = () => { removeEventListener('keydown', esc); scrim.remove(); };
  const esc = (e) => { if (e.key === 'Escape' && !busy) close(); };
  const allow = btn(t('connect.page.allow'), 'primary', async () => {
    if (busy) return;
    busy = true; allow.disabled = true; back.disabled = true; err.textContent = '';
    try {
      const j = await api.connectGrant({ client_id: params.get('client_id'), redirect_uri: params.get('redirect_uri'),
        response_type: params.get('response_type'), code_challenge: params.get('code_challenge'),
        code_challenge_method: params.get('code_challenge_method'), state: params.get('state'),
        agent: { host: s.host, sock: s.sock, session: s.session } });
      close();
      leave(j.redirect);
    } catch (e) {
      if (e instanceof api.AuthError) { close(); return signIn(); }
      busy = false; allow.disabled = false; back.disabled = false; err.textContent = String(e.message || e);
    }
  });
  const back = btn(t('connect.page.back'), 'ghost', () => { if (!busy) close(); });
  err = h('p', { class: 'err', role: 'alert' });
  const title = t('connect.page.consentTitle', { name: appName(), session: s.session });
  const box = h('div', { class: 'modal sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    h('header', null, h('h2', null, title)),
    h('div', { class: 'modal-body' },
      h('p', null, t('connect.page.consentBody', { name: appName(), session: s.session })),
      h('p', { class: 'muted small' }, where(s)),
      h('dl', { class: 'connect-scope' },
        h('dt', null, t('connect.page.tools')), h('dd', null, list(scope.mcp)),
        h('dt', null, t('connect.page.reads')), h('dd', null, list(scope.read)),
        scope.skills?.length ? [h('dt', null, t('connect.page.skills')), h('dd', null, list(scope.skills))] : null),
      err),
    h('footer', null, back, allow));
  const scrim = h('div', { class: 'scrim sheet-scrim', onmousedown: (e) => { if (e.target === scrim && !busy) close(); } }, box);
  document.body.append(scrim);
  addEventListener('keydown', esc);
  allow.focus();
}

function leave(to) {
  st.leaving = true;
  card(h('h1', null, t('connect.page.title', { name: appName() })), h('p', { class: 'muted' }, t('connect.page.returning', { name: appName() })));
  location.assign(to);
}
function cancel() { if (st.cancel) leave(st.cancel); }

start().catch((e) => fail(String((e && e.message) || e)));
