// web/ui/ghost-logins.jsx — a ghost's own browser, and the sign-ins it uses there
// (docs/ghosts/browser.md §8–9). The owner's sheets, on the routes in §9; every one of them is
// `fleet.ghostVerb`, as the rest of Edit is.
//
// WHAT IS HERE, by where it opens:
//   - Edit → Ask me first, beside Use the screen (useBrowserSetting): the Use a browser switch,
//     its window (Show the browser / Hide), and the row that opens the ghost's sign-ins. The
//     switch asks first in a sheet over the form, as Use the screen does, and its on needs a
//     passkey (web/src/adapter-extras.js); where this machine has no browser to run, it looks shut
//     and a tap says what to install.
//   - Sign-ins (SigninsSheet): one row per site, each opening its sheet (SigninEdit), where the
//     password comes from this machine's own store, 1Password or Bitwarden, and the one-time code
//     from an authenticator key, a mailbox or a text.
//   - A password manager not set up yet opens its setup (SourceSetup) over the sign-in.
//   - Codes by text are set up once, for every sign-in, in Settings → SMS codes (SmsSettings): the
//     setup of texts (SmsSetup) is the page's own sheet there, and a key for the iPhone is shown
//     once over it (TokenSheet). A sign-in with a texted code has one line under its sender
//     (SmsLine) saying whether they are; while they are not, its tap saves the sign-in and goes
//     there, and closing the setup comes back to the sign-in (toSmsCodes), with what the ghost's form
//     had not saved put back in it once (takeHeld). Nothing stacks past the sign-in's own sheet for it.
//   - With no display to open a window on, Show opens the live view (web/ui/browser-view.jsx) through
//     useBrowserView: the one opener, which the ghost's ask for its browser uses too.
//
// A TYPED VALUE LIVES IN THE INPUT AND IN THE ONE REQUEST THAT SAVES IT, as in secrets.jsx: never
// in state, storage, a toast, the call log or a draft. Each box is read once, on Save, cleared when
// the save lands and when the sheet closes, and the field then says Saved and never shows it again.
// A key for the iPhone is the server's answer, not something typed, and the same rule holds: it is
// written into its sheet, copied from there, and gone with the sheet.
//
// NOTHING OPENS INLINE. Every choice that needs more than its own row is a sheet over the one it
// came from (Modal `over`), and every line that changes its words keeps its height: its wordings
// share one grid cell and only one is seen, as the guard tab's lead line does.
import { Fragment } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { Btn, Modal, Confirm, toast, ago } from './ui.jsx';
import { Skeleton } from './skeleton.jsx';
import { Icon } from './icon.jsx';
import { BrowserView } from './browser-view.jsx';
import { usePasskeySetup } from './passkey-setup.jsx';
import { go, back, backTo, readdress } from './history.js';
import { t, locale } from './i18n.js';

// The server's sentence, in Spanish where it has one (ghosts.jsx refusal).
const said = (e) => (locale() === 'es' && e && (e.json || e.body)?.text_es) || (e && e.message) || String(e);

// ── what the server would refuse, said while it is typed ────────────────────────────────────────
// lib/ghost-signins.mjs normOrigin: a site is its origin, scheme and host and nothing after.
const ORIGIN = /^https?:\/\/[^/?#\s\\]+\/?$/i;
export function originOf(v) {
  const s = String(v || '').trim();
  if (s.length > 300 || !ORIGIN.test(s)) return '';
  try {
    const u = new URL(s);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash && u.hostname ? u.origin : '';
  } catch { return ''; }
}
// Partway to a scheme ("htt", "https:/"), or a bare host that a blur makes https:// — neither is
// wrong yet, so neither is called wrong while it is typed.
const PREFIXES = ['https://', 'http://'];
const partway = (s) => PREFIXES.some(p => p.startsWith(s.toLowerCase()));
const bareHost = (s) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(s);
const siteState = (v) => { const s = String(v || '').trim(); return !s ? 'empty' : originOf(s) ? 'ok' : partway(s) || bareHost(s) ? 'typing' : 'bad'; };
// lib/secret-sources/onepassword.mjs validRef and bitwarden.mjs's id: the refs each one reads.
const OP_SEG = /^[^/?#\0-\x1f\x7f]+$/, OP_QUERY = /^[a-z_]+=[A-Za-z0-9_-]+(&[a-z_]+=[A-Za-z0-9_-]+)*$/;
const REFS = {
  '1password': (s) => {
    if (typeof s !== 'string' || s.length > 512 || !s.startsWith('op://')) return false;
    const parts = s.slice(5).split('?');
    if (parts.length > 2 || (parts.length === 2 && !OP_QUERY.test(parts[1]))) return false;
    const segs = parts[0].split('/');
    return segs.length >= 3 && segs.length <= 4 && segs.every(x => OP_SEG.test(x));
  },
  bitwarden: (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || '')),
};
const REF_PH = { '1password': 'op://Vault/Item/password', bitwarden: '2f6c0d1e-8a3b-4c5d-9e0f-1a2b3c4d5e6f' };
// lib/otp.mjs seedOf: an otpauth:// address, or at least 16 letters of base32.
const seedOk = (s) => { const v = String(s || '').trim(); if (/^otpauth:\/\//i.test(v)) return true; const k = v.replace(/[\s=-]/g, ''); return k.length >= 16 && /^[A-Z2-7]+$/i.test(k); };
const IMAP_HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;
// A whole address, or a pattern for one: what lib/ghost-signins.mjs accepts as an email's sender.
const WHOLE_MAIL = /^[^\s<>"@]+@[^\s<>"@]+$/;
const METHODS = ['none', 'totp', 'email', 'sms'];
const srcName = (s) => (s.id === 'ghostfleet' ? t('ghosts.source.ghostfleet') : s.label);
const hostOf = (origin) => String(origin || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');

// A SITE NAME IS ONE NAME. A line may break after a hyphen, and billing-svc.example.com broken there
// reads as two names, "billing-" and "svc.example.com". A hold card and a sign-in sheet show a site
// so the owner can recognise it, and a lookalike is where a name read in two pieces matters. So in
// a site name a hyphen is drawn as U+2011, the hyphen that does not break; Chrome draws it with the
// face's own hyphen, even where the face's unicode-range leaves it out (measured). Only the drawing
// changes: an aria-label built from the same words keeps the real name.
//   Where its line wraps, the name is one box (.ghost-site, inline-block): it moves to the next line
// whole when it fits there, and only a name longer than a line breaks, after a dot (<wbr>). With the
// dots alone as the breaks, Chrome took the last one that fitted, and "billing-svc." / "example.com"
// split a name that the next line had room for. The punctuation after the name goes in its box: a
// box that fills its last line otherwise sends the ":" after it to the start of the next one alone.
//   `oneLine` is for a line that never wraps (a sign-ins row ellipsises its site line): Chrome honours
// a <wbr> even under white-space: nowrap, and the row broke in two at "portal.example." / "com".
const nbHyphens = (label) => label.replace(/-/g, '‑');
export function Site({ name, tail = '', oneLine = false }) {
  const labels = String(name).split('.').map(nbHyphens);
  if (oneLine) return labels.join('.') + tail;
  return <span class="ghost-site">{labels.map((l, i) => <Fragment key={i}>{l}{i < labels.length - 1 ? <>.<wbr /></> : null}</Fragment>)}{tail}</span>;
}
// A line of words with site names in it: each one drawn as Site, the longest first, so a name never
// loses a piece to a shorter one inside it, and never matched inside a longer name it is the end of.
export function withSites(text, sites) {
  const s = String(text ?? ''), names = [...new Set((sites || []).filter(x => typeof x === 'string' && x))].sort((a, b) => b.length - a.length);
  if (!names.length) return s;
  const out = [];
  let at = 0;
  const re = new RegExp(`(?<![\\w.-])(?:${names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})([:;,.!?)\\]»”’]*)`, 'g');
  for (const m of s.matchAll(re)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    out.push(<Site key={m.index} name={m[0].slice(0, m[0].length - m[1].length)} tail={m[1]} />);
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}

// ── Edit → Ask me first: the switch, its window and the sign-ins row ─────────────────────────────
// `here` is the roster's browser_here ('ok' | 'none'), `install` its browser_install, `display` its
// browser_display (absent is true: an older server is the window case). Returns the rows for the
// guard tab and the sheet to draw over the form, if one is open.
//   THE WINDOW ROW IS DRAWN ONLY WHILE THE SWITCH IS ON, in a cell it shares with the line that
// says what off means: on or off, the cell is the taller's height, so the switch moving moves no
// row under it.
//   `open` is a sign-in to come back to ({ rec, read }: the record and the list it was read in,
// ghosts.jsx's return from SMS codes): Sign-ins starts open, on that sign-in's sheet.
//   `hold` answers what the ghost's form has not saved, for the line that leaves it (toSmsCodes).
export function useBrowserSetting({ g, here = 'ok', install = '', space = false, display = true, open = null, hold = null, onChanged }) {
  const fleet = useFleet();
  const guard = g.guard || {};
  const [want, setWant] = useState(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [none, setNone] = useState(false);
  const [away, setAway] = useState(false);
  const view = useBrowserView(g);
  const [signins, setSignins] = useState(!!open);
  const [modeNow, setModeNow] = useState(null);
  const [winBusy, setWinBusy] = useState(false);
  const pks = usePasskeySetup();
  useEffect(() => { setWant(w => (w === !!guard.usesBrowser ? null : w)); }, [!!guard.usesBrowser]);
  const polled = (g.browser && g.browser.mode) || 'off';
  useEffect(() => { setModeNow(null); }, [polled]);
  const on = want === null ? !!guard.usesBrowser : want;
  const mode = !on ? 'off' : modeNow || (polled === 'off' ? 'stopped' : polled);
  const shown = mode === 'visible' || mode === 'view';
  const shut = here !== 'ok';
  const turn = async (v) => {
    if (busy) return;
    setBusy(true); setWant(v);
    try {
      const r = await fleet.ghostVerb('browser', { slug: g.slug, on: v });
      // Running, it restarts on its own chat to load the change, as Use the screen does.
      toast(t(r?.restart ? (v ? 'ghosts.browser.onRestart' : 'ghosts.browser.offRestart') : v ? 'ghosts.browser.onDone' : 'ghosts.browser.offDone', { name: g.name }), 'good');
      onChanged?.();
    } catch (x) { setWant(null); if (!pks.take(x, () => turn(true))) toast(said(x), 'bad'); }
    finally { setBusy(false); }
  };
  // Show is a window where the ghost's machine has a display, and the live view where it has none;
  // a server that finds no display after all says so with 409 { needs: 'view' }, and the view opens.
  const show = async () => {
    if (winBusy) return;
    if (!display) { view.open(); return; }
    setWinBusy(true);
    try {
      const r = await fleet.ghostVerb('browser-show', { slug: g.slug, how: 'window' });
      setModeNow(r?.mode || 'visible');
      toast(t('ghosts.browser.shownDone', { name: g.name }), 'good');
      onChanged?.();
    } catch (x) {
      if ((x?.json && x.json.needs) === 'view' || x?.needs === 'view') view.open();
      else toast(said(x), 'bad');
    } finally { setWinBusy(false); }
  };
  const hide = async () => {
    if (winBusy) return;
    setWinBusy(true);
    try {
      const r = await fleet.ghostVerb('browser-hide', { slug: g.slug });
      setModeNow(r?.mode || 'headless');
      toast(t('ghosts.browser.hiddenDone', { name: g.name }), 'good');
      onChanged?.();
    } catch (x) { toast(said(x), 'bad'); }
    finally { setWinBusy(false); }
  };
  const rows = (
    <Fragment>
      <label class={`ghost-switch-row ghost-browser${on ? ' is-on' : ''}${!on && shut ? ' is-shut' : ''}`} for="ghost-sw-browser">
        <span class="ghost-switch-text"><span>{t('ghosts.browser')}</span><span class="muted small">{t('ghosts.browser.hint')}</span></span>
        <span class="switch"><input id="ghost-sw-browser" type="checkbox" role="switch" checked={on} disabled={busy}
                                    aria-disabled={!on && shut ? 'true' : undefined} aria-busy={busy ? 'true' : undefined}
                                    onChange={(e) => {
                                      const v = e.currentTarget.checked;
                                      // Not on until the sheet says yes: the switch stays where it was under it.
                                      e.currentTarget.checked = on;
                                      if (!v) turn(false); else if (shut) setNone(true); else if (fleet.browserFrom) setAway(true); else setAsking(true);
                                    }} /><i /></span>
      </label>
      <div class="ghost-browser-cell" data-mode={mode}>
        <div class="ghost-browser-win" aria-hidden={!on || undefined} inert={!on || undefined}>
          <span class="ghost-switch-text"><span>{t('ghosts.browser.its')}</span>
            <span class="muted small">{t(`ghosts.browser.mode.${mode === 'off' ? 'stopped' : mode}`, { name: g.name })}</span></span>
          <Btn kind="ghost-win" disabled={winBusy || !on} aria-busy={winBusy ? 'true' : undefined} onClick={shown ? hide : show}>
            {t(shown ? 'ghosts.browser.hide' : 'ghosts.browser.show')}</Btn>
        </div>
        <p class="muted small ghost-browser-off" aria-hidden={on || undefined}>{t('ghosts.browser.offLine', { name: g.name })}</p>
      </div>
      <button type="button" class="ghost-switch-row ghost-signins-open" onClick={() => setSignins(true)}>
        <span class="ghost-switch-text"><span>{t('ghosts.signins')}</span><span class="muted small">{t('ghosts.signins.hint', { name: g.name })}</span></span>
        <Icon name="chevron" />
      </button>
    </Fragment>
  );
  let ask = null;
  if (asking) {
    ask = (
      <Confirm key="browser" title={t('ghosts.browser.title', { name: g.name })} action={t('ghosts.browser.yes')} danger sheet
               body={<><p>{t('ghosts.browser.body', { name: g.name })}</p><p>{t('ghosts.browser.holds')}</p>
                      <p class="muted">{t('ghosts.browser.kept')}</p></>}
               onYes={() => turn(true)}
               onClose={() => setAsking(false)} />
    );
  } else if (away) {
    // Turning it on takes a passkey the machine itself knows, and an app that signs in some other way
    // (the Team's page, `browserFrom`) has none to give: 'app' is where one is, 'none' that nowhere is.
    ask = (
      <Modal key="browser-away" sheet title={t(fleet.browserFrom === 'app' ? 'ghosts.browser.app.title' : 'ghosts.browser.app.noTitle')} onClose={() => setAway(false)}>
        <div class="modal-body">
          {fleet.browserFrom === 'app' ? <><p>{t('ghosts.browser.app.body', { name: g.name })}</p><p class="muted">{t('ghosts.browser.app.get')}</p></>
            : <p>{t('ghosts.browser.app.no', { name: g.name })}</p>}
        </div>
        <footer><Btn kind="primary" onClick={() => setAway(false)}>{t('common.close')}</Btn></footer>
      </Modal>
    );
  } else if (none) {
    // What this machine said to install, under the words for it: the server's sentence is the
    // machine's own (it names what it looked for), so it is quoted, not translated.
    ask = (
      <Modal key="browser-none" sheet title={t('ghosts.browser.none.title')} onClose={() => setNone(false)}>
        <div class="modal-body ghost-elsewhere">
          <p>{t('ghosts.browser.none.body', { name: g.name })}</p>
          <p class="ghost-elsewhere-do"><b>{t(space ? 'ghosts.browser.none.space' : 'ghosts.browser.none.do')}</b></p>
          {install && !space ? <p class="muted small ghost-browser-said">{t('ghosts.browser.none.said')} <q>{install}</q></p> : null}
        </div>
        <footer><Btn kind="primary" onClick={() => setNone(false)}>{t('common.close')}</Btn></footer>
      </Modal>
    );
  } else if (pks.sheet) {
    // This computer's own app with no passkey yet: the refusal of On opens the sheet that makes one.
    ask = pks.sheet;
  } else if (view.sheet) {
    ask = view.sheet;
  } else if (signins) {
    ask = <SigninsSheet key="signins" g={g} open={open} hold={hold} onClose={() => setSignins(false)} />;
  }
  return { rows, ask };
}

// THE LIVE VIEW'S ONE OPENER. A machine with no display shows its ghost's browser as a screencast in
// a sheet (browser.md §10). Both ways to it, Show in Ask me first and Show the browser on the ghost's
// ask, go through this hook, and this hook alone draws the sheet. Every caller of open() is the
// owner's press, and nothing restores `open` from a hash, storage or a poll: that is what makes
// `pressed` true here, and what lets the sheet show the browser as the view itself.
export function useBrowserView(g) {
  const [open, setOpen] = useState(false);
  const sheet = open
    ? <BrowserView key="browser-view" g={g} pressed onClose={() => setOpen(false)} /> // the live view's one line
    : null;
  return { open: () => setOpen(true), sheet };
}

// ── the sign-ins ─────────────────────────────────────────────────────────────────────────────────
// One row per site: its name, the site and who it signs in as, and how its code comes as a small
// tag. A row opens its sheet; Add opens an empty one. The list is read when the sheet opens and
// again after each save or removal, and a read that fails says so where the list would be.
//   Opened to come back to a sign-in (`open`), it starts on the list that sign-in was read in and
// on its sheet, so the three sheets are drawn together, whole, and the list is read again under them.
function SigninsSheet({ g, open = null, hold = null, onClose }) {
  const fleet = useFleet();
  const [read, setRead] = useState(open?.read || null);        // { signins, sources } | { failed }
  const [editing, setEditing] = useState(open?.rec || null);   // a record, or {} for a new one
  const load = async () => {
    try { const r = await fleet.ghostVerb('signins', { slug: g.slug }); setRead({ signins: r.signins || [], sources: r.sources || [] }); }
    catch { setRead(x => (x && x.signins ? x : { failed: true })); }
  };
  useEffect(() => { load(); }, [g.slug]);
  const list = read && read.signins;
  const over = editing ? (
    <SigninEdit key={editing.id || 'new'} g={g} rec={editing.id ? editing : null} sources={read?.sources || []}
                onSaved={(s) => { setEditing(s); load(); }} onRemoved={() => { setEditing(null); load(); }}
                onSources={(sources) => setRead(x => ({ ...x, sources }))} onSms={(id) => toSmsCodes(g.slug, id, hold?.())} onClose={() => setEditing(null)} />
  ) : null;
  return (
    <Modal sheet wide title={t('ghosts.signins.title', { name: g.name })} onClose={onClose} over={over}>
      <div class="ghost-form ghost-signins">
        <div class="ghost-form-body">
          {!read ? <Skeleton shape="lines" n={4} />
            : read.failed ? (
              <div class="ghost-signins-failed"><p class="err" role="alert">{t('ghosts.signins.failed')}</p>
                <Btn onClick={() => { setRead(null); load(); }}>{t('ghosts.signins.retry')}</Btn></div>
            ) : list.length ? (<>
              <p class="muted ghost-signins-lead">{t('ghosts.signins.lead', { name: g.name })}</p>
              <ul class="ghost-routines ghost-signin-list">
                {list.map(s => {
                  const src = read.sources.find(x => x.id === s.password?.source);
                  const user = typeof s.username === 'string' ? s.username : t('ghosts.signin.userRef', { source: src ? srcName(src) : s.username?.source });
                  return (
                    <li key={s.id} data-signin={s.id}>
                      <button type="button" class="ghost-signin-row" aria-label={t('ghosts.signins.open', { label: s.label })} onClick={() => setEditing(s)}>
                        <span class="ghost-signin-text">
                          <span class="ghost-signin-label">{s.label}</span>
                          <span class="muted small"><Site name={hostOf(s.origin)} oneLine />{user ? ` · ${user}` : ''}</span>
                          {s.password && !s.password.set && src && s.password.source !== 'ghostfleet'
                            ? <span class="small ghost-signin-warn">{t('ghosts.signin.notReady', { source: srcName(src) })}</span> : null}
                        </span>
                        <span class="tag ghost-code-tag" data-code={s.otp?.method || 'none'}>{t(`ghosts.code.${s.otp?.method || 'none'}`)}</span>
                        <Icon name="chevron" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>) : (
              <div class="ghost-signins-empty">
                <p class="ghost-signins-none">{t('ghosts.signins.empty')}</p>
                <p class="muted">{t('ghosts.signins.emptyBody', { name: g.name })}</p>
              </div>
            )}
        </div>
        <footer>
          <span class="grow" />
          <Btn kind="primary" icon="plus" disabled={!list} onClick={() => setEditing({})}>{t('ghosts.signins.add')}</Btn>
        </footer>
      </div>
    </Modal>
  );
}

// A box a value is typed into once and never read back: the DOM holds it until Save reads it, and
// the field then says Saved, with Replace to type another. `box` is the parent's ref, which is what
// Save reads; the box is emptied when the field goes and when a save lands (the parent's part).
// `landed` counts the saves that landed, so a replaced value goes back to Saved although `saved`
// was already true before it: no remount comes to reset the field when the sheet stays on its record.
function ValueBox({ id, box, saved, landed = 0, label, disabled, onTyped, placeholder = t('ghosts.signin.typed'), invalid = false, describedBy }) {
  const [show, setShow] = useState(false);
  const [again, setAgain] = useState(false);
  useEffect(() => { const f = box.current; return () => { if (f) f.value = ''; }; }, []);
  useEffect(() => { if (saved) { setAgain(false); setShow(false); } }, [saved, landed]);
  const typing = !saved || again;
  return (
    <div class="ghost-secret-cell" data-state={typing ? 'type' : 'saved'}>
      <div class="ghost-secret-saved" aria-hidden={typing || undefined} inert={typing || undefined}>
        <span class="ghost-secret-done"><Icon name="check" /><b>{t('ghosts.signin.saved')}</b></span>
        <span class="muted small grow">{t('ghosts.signin.savedHint')}</span>
        <Btn kind="sm ghost-replace" onClick={() => { setAgain(true); setTimeout(() => box.current?.focus(), 0); }}>{t('ghosts.signin.replace')}</Btn>
      </div>
      <div class="ghost-secret-type" aria-hidden={!typing || undefined} inert={!typing || undefined}>
        <input ref={box} id={id} type={show ? 'text' : 'password'} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={16384}
               disabled={disabled} placeholder={placeholder} aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy}
               onInput={() => onTyped?.()} />
        <Btn kind="ghost" disabled={disabled} aria-pressed={show} onClick={() => setShow(!show)}>{t(show ? 'secrets.hide' : 'secrets.show')}</Btn>
      </div>
    </div>
  );
}

// A line under a field whose wordings share one cell: its hint, what is wrong, or that the password
// manager it names is not set up yet (with the button that sets it up). The cell is the longest's
// height, so a wording coming or going moves nothing under it.
function FieldLine({ id, show, hint, bad, setup }) {
  const all = [['hint', hint], ['bad', bad], ['setup', setup]].filter(([, v]) => v != null);
  return (
    <div class="ghost-field-line" id={id} data-show={show}>
      {all.map(([k, v]) => (
        <span key={k} class={`ghost-field-${k}${k === 'bad' ? ' err' : ''}`} aria-hidden={k !== show || undefined} inert={k !== show || undefined}
              role={k === 'bad' && show === 'bad' ? 'alert' : undefined}>{v}</span>
      ))}
    </div>
  );
}

// A secret a sign-in uses (its password, its authenticator key, its mailbox's password): where it is
// kept, and then the box for this machine's store or the reference the password manager reads.
// `pick` is { source, refs: { '1password', bitwarden } }: refs are names in a manager, never values.
function SecretField({ id, label, part, pick, setPick, box, sources, rec, bad, onSetup, onTyped, disabled, landed }) {
  const src = pick.source;
  const S = sources.find(s => s.id === src);
  const saved = src === 'ghostfleet' && !!rec && rec.source === 'ghostfleet' && !!rec.set;
  const notReady = src !== 'ghostfleet' && !!S && !S.ready;
  const choose = (s) => {
    if (disabled) return;
    setPick(p => ({ ...p, source: s.id })); onTyped();
    // A manager that cannot be read yet is set up first, in a sheet of its own.
    if (s.id !== 'ghostfleet' && !s.ready) onSetup(s.id);
  };
  const line = bad ? 'bad' : notReady ? 'setup' : 'hint';
  const hint = src === 'ghostfleet' ? t(part === 'seed' ? 'ghosts.signin.seedHint' : 'ghosts.signin.hereHint') : t(`ghosts.signin.ref.${src}.hint`);
  return (
    <fieldset class="field ghost-secret" data-part={part} data-source={src}>
      <legend><span>{label}</span></legend>
      <div class="seg sm ghost-kept" role="radiogroup" aria-label={`${label} · ${t('ghosts.signin.keptIn')}`}>
        {sources.map(s => (
          <button key={s.id} type="button" role="radio" aria-checked={src === s.id} class={src === s.id ? 'on' : ''} disabled={disabled}
                  data-source={s.id} onClick={() => choose(s)}>{srcName(s)}</button>
        ))}
      </div>
      <div class="ghost-secret-where">
        <div aria-hidden={src !== 'ghostfleet' || undefined} inert={src !== 'ghostfleet' || undefined}>
          <ValueBox id={`${id}-value`} box={box} saved={saved} landed={landed} label={label} disabled={disabled} onTyped={onTyped}
                    invalid={!!bad && src === 'ghostfleet'} describedBy={`${id}-line`} />
        </div>
        {['1password', 'bitwarden'].map(k => (
          <div key={k} aria-hidden={src !== k || undefined} inert={src !== k || undefined}>
            <input id={`${id}-${k}`} class="ghost-ref" value={pick.refs[k] || ''} placeholder={REF_PH[k]} aria-label={`${label} · ${t(`ghosts.signin.ref.${k}`)}`}
                   autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={512} disabled={disabled}
                   aria-invalid={(!!bad && src === k) || undefined} aria-describedby={`${id}-line`}
                   onInput={(e) => { const v = e.currentTarget.value; setPick(p => ({ ...p, refs: { ...p.refs, [k]: v } })); onTyped(); }} />
          </div>
        ))}
      </div>
      <FieldLine id={`${id}-line`} show={line} hint={hint} bad={bad || ''}
                 setup={S && src !== 'ghostfleet' ? <><span>{t('ghosts.signin.notReady', { source: srcName(S) })}</span>
                   <Btn kind="sm" onClick={() => onSetup(src)} disabled={disabled}>{t('ghosts.signin.setUp')}</Btn></> : ''} />
    </fieldset>
  );
}
// Where a ref of the record's is kept, as the sheet's pick: its source, and its item when a manager
// holds it.
const pickOf = (ref) => ({ source: ref?.source || 'ghostfleet', refs: { '1password': ref?.source === '1password' ? ref.item : '', bitwarden: ref?.source === 'bitwarden' ? ref.item : '' } });

// ONE SIGN-IN'S SHEET. The site, a name, who it signs in as, its password and its code; Save sends
// the record with the values typed in the boxes, and only those. The site is checked as it is
// typed (a bare host gets https:// when the field is left); every other field when Save is pressed,
// the field marked and the reason said beside Save, so nothing above the footer moves.
//   SAVED IN PLACE: the sheet stays open on the record it saved, each box it filled now saying
// Saved, so the owner sees the password was kept without ever seeing it again.
function SigninEdit({ g, rec: first, sources, onSaved, onRemoved, onSources, onSms, onClose }) {
  const fleet = useFleet();
  const rec = first;
  const o = rec?.otp || { method: 'none' };
  const [origin, setOrigin] = useState(rec?.origin || '');
  const [label, setLabel] = useState(rec?.label || '');
  const [user, setUser] = useState(typeof rec?.username === 'string' ? rec.username : '');
  const [pw, setPw] = useState(pickOf(rec?.password));
  const [method, setMethod] = useState(o.method || 'none');
  const [seed, setSeed] = useState(pickOf(o.seed));
  const [imap, setImap] = useState({ host: o.imap?.host || '', port: String(o.imap?.port || 993), user: o.imap?.user || '' });
  const [imapPw, setImapPw] = useState(pickOf(o.imap?.password));
  const [from, setFrom] = useState(o.from || '');
  const [more, setMore] = useState({ pattern: o.pattern || '', timeout: o.timeout ? String(o.timeout) : '' });
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [landed, setLanded] = useState(0);
  const [bad, setBad] = useState(null);      // { field, text }
  const [why, setWhy] = useState('');
  const [sheet, setSheet] = useState(null);  // 'advanced' | 'remove' | { source }
  // THE LOGIN PAGE the owner named at its first sign-in (lib/ghost-signins.mjs learnLogin): one line
  // under the site, while the site is the one it was learned on (a new site forgets it on save), and
  // Forget, after which its next first sign-in asks again. A question more is all Forget costs, so it
  // asks nothing first.
  const [login, setLogin] = useState(rec?.login || null);
  const [forgetting, setForgetting] = useState(false);
  const forget = async () => {
    if (forgetting) return;
    setForgetting(true);
    try {
      const r = await fleet.ghostVerb('signin-forget', { slug: g.slug, id: rec.id });
      setLogin(null);
      toast(t('ghosts.signin.forgotten'), 'good');
      // The list holds the record this sheet opens from: given back as a save gives it, so it reloads.
      onSaved(r?.signin || { ...rec, login: null });
    }
    catch (x) { toast(said(x), 'bad'); }
    finally { setForgetting(false); }
  };
  const pwBox = useRef(null), seedBox = useRef(null), imapBox = useRef(null);
  const touched = () => { setDirty(true); setWhy(''); };
  const site = siteState(origin);
  const siteLine = bad?.field === 'site' || site === 'bad' ? 'bad' : 'hint';
  const mark = (field, text) => { setBad({ field, text }); setWhy(t('ghosts.signin.fix')); document.getElementById(`gs-${field}`)?.focus(); };
  // The record the sheet would save, and what to type into the store with it, or the first thing
  // wrong with it. A box is read here and nowhere else.
  const refFor = (p, box, part, need) => {
    if (p.source === 'ghostfleet') {
      const typed = box.current?.value || '';
      const old = need?.source === 'ghostfleet' ? need : null;
      if (!typed && !(old && old.set)) return { bad: t(`ghosts.signin.need.${part}`) };
      return { ref: old && !typed ? { source: 'ghostfleet', item: old.item } : undefined, value: typed || undefined };
    }
    const item = String(p.refs[p.source] || '').trim();
    if (!REFS[p.source] || !REFS[p.source](item)) return { bad: t(`ghosts.signin.ref.${p.source}.bad`) };
    return { ref: { source: p.source, item } };
  };
  // The record as saved, given back to the line under a texted code's sender (toSms); nothing when
  // a field is wrong or the server refused it, each said where Save says it.
  const save = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setBad(null);
    const at = originOf(origin);
    if (!at) return mark('site', t('ghosts.signin.siteBad'));
    if (!label.trim()) return mark('label', t('ghosts.signin.labelNeed'));
    const values = {};
    const p = refFor(pw, pwBox, 'password', rec?.password);
    if (p.bad) return mark('password', p.bad);
    if (p.value) values.password = p.value;
    let otp = { method };
    if (method === 'totp') {
      const s = refFor(seed, seedBox, 'seed', o.method === 'totp' ? o.seed : null);
      if (s.bad) return mark('seed', s.bad);
      if (s.value && !seedOk(s.value)) return mark('seed', t('ghosts.signin.seedBad'));
      if (s.value) values.seed = s.value.trim();
      otp = { method, ...(s.ref ? { seed: s.ref } : {}) };
    } else if (method === 'email') {
      if (!IMAP_HOST.test(imap.host.trim())) return mark('imap-host', t('ghosts.signin.imapHostBad'));
      const m = refFor(imapPw, imapBox, 'imap', o.method === 'email' ? o.imap?.password : null);
      if (m.bad) return mark('imap', m.bad);
      if (m.value) values.imap_password = m.value;
      if (!from.trim()) return mark('from', t('ghosts.signin.fromNeed'));
      // Compared whole on the server (lib/otp-code.mjs), which refuses a sender that could only
      // match as a part: said here, in the field's own line, before anything is sent.
      if (!WHOLE_MAIL.test(from.trim())) return mark('from', t('ghosts.signin.fromBad'));
      otp = { method, imap: { host: imap.host.trim(), port: Number(imap.port) || 993, user: imap.user.trim(), ...(m.ref ? { password: m.ref } : {}) },
              from: from.trim(), ...(more.pattern ? { pattern: more.pattern } : {}), ...(more.timeout ? { timeout: Number(more.timeout) } : {}) };
    } else if (method === 'sms') {
      if (/[*?]/.test(from)) return mark('from', t('ghosts.signin.smsFromBad'));
      otp = { method, ...(from.trim() ? { from: from.trim() } : {}), ...(more.pattern ? { pattern: more.pattern } : {}), ...(more.timeout ? { timeout: Number(more.timeout) } : {}) };
    }
    const signin = { ...(rec ? { id: rec.id } : {}), label: label.trim(), origin: at,
                     username: rec && typeof rec.username === 'object' ? { source: rec.username.source, item: rec.username.item } : user.trim(),
                     ...(p.ref ? { password: p.ref } : {}), otp };
    setBusy(true); setWhy('');
    try {
      const r = await fleet.ghostVerb('signin-save', { slug: g.slug, signin, ...(Object.keys(values).length ? { values } : {}) });
      for (const b of [pwBox, seedBox, imapBox]) if (b.current) b.current.value = '';
      setLanded(n => n + 1);
      setDirty(false);
      toast(t('ghosts.signin.savedDone', { label: r?.signin?.label || signin.label }), 'good');
      const kept = r?.signin || { ...signin, id: rec?.id };
      onSaved(kept);
      return kept;
    } catch (x) {
      // The boxes keep what was typed, so a refused save is fixed and sent again, not typed again.
      setWhy(said(x));
    } finally { setBusy(false); }
  };
  const field = (id, label2, input, line = null) => (
    <div class="field ghost-signin-field">
      <label for={`gs-${id}`}><span>{label2}</span></label>
      {input}
      {line}
    </div>
  );
  const invalid = (f) => (bad?.field === f) || undefined;
  const fromLine = bad?.field === 'from' ? 'bad' : 'hint';
  const fromInput = (e) => { setFrom(e.currentTarget.value); if (bad?.field === 'from') setBad(null); touched(); };
  const advancedSet = !!(more.pattern || more.timeout);
  // SET UP SMS CODES SAVES FIRST, through Save itself: a field that is wrong is said and marked as
  // Save says it, and the sheet stays. Saved, or saved already with nothing changed, the ghost's
  // sheets close and Settings opens on SMS codes. What was typed goes nowhere but into that save.
  const toSms = async () => {
    if (busy) return;
    const kept = rec && !dirty ? rec : await save();
    if (kept?.id) onSms(kept.id);
  };
  let over = null;
  if (sheet === 'advanced') {
    over = <AdvancedSheet key="advanced" more={more} onDone={(m) => { setMore(m); touched(); setSheet(null); }} onClose={() => setSheet(null)} />;
  } else if (sheet === 'remove') {
    over = (
      <Confirm key="remove" title={t('ghosts.signin.removeTitle', { label: rec.label })} action={t('ghosts.signin.removeYes')} danger sheet
               body={<p>{withSites(t('ghosts.signin.removeBody', { name: g.name, site: hostOf(rec.origin) }), [hostOf(rec.origin)])}</p>}
               onYes={async () => {
                 try { await fleet.ghostVerb('signin-remove', { slug: g.slug, id: rec.id }); toast(t('ghosts.signin.removed', { label: rec.label }), 'good'); onRemoved(); }
                 catch (x) { toast(said(x), 'bad'); }
               }}
               onClose={() => setSheet(null)} />
    );
  } else if (sheet && sheet.source) {
    over = <SourceSetup key={`source-${sheet.source}`} id={sheet.source} onSaved={onSources} onClose={() => setSheet(null)} />;
  }
  const setup = (id) => setSheet({ source: id });
  return (
    <Modal sheet wide title={rec ? t('ghosts.signin.editTitle', { label: rec.label }) : t('ghosts.signin.addTitle')} onClose={onClose} over={over}>
      <form class="ghost-form ghost-signin-edit" onSubmit={save} noValidate autoComplete="off" aria-busy={busy || undefined}>
        <div class="ghost-form-body">
          {field('site', t('ghosts.signin.site'),
            <input id="gs-site" value={origin} inputMode="url" placeholder="https://portal.example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={300}
                   aria-invalid={siteLine === 'bad' || undefined} aria-describedby="gs-site-line" disabled={busy}
                   onInput={(e) => { setOrigin(e.currentTarget.value); if (bad?.field === 'site') setBad(null); touched(); }}
                   onBlur={(e) => { const v = e.currentTarget.value.trim(); if (v && !/:\/\//.test(v) && bareHost(v)) setOrigin(`https://${v}`); }} />,
            <FieldLine id="gs-site-line" show={siteLine} hint={t('ghosts.signin.siteHint')} bad={t('ghosts.signin.siteBad')} />)}
          {rec && login && originOf(origin) === rec.origin ? (
            <div class="ghost-signin-login">
              <span class="grow">{withSites(t('ghosts.signin.loginAt', { page: `${hostOf(rec.origin)}${login}` }), [hostOf(rec.origin)])}</span>
              <Btn onClick={forget} disabled={busy || forgetting} aria-busy={forgetting ? 'true' : undefined} aria-label={t('ghosts.signin.forgetLabel')}>{t('ghosts.signin.forget')}</Btn>
            </div>
          ) : null}
          {field('label', t('ghosts.signin.label'),
            <input id="gs-label" value={label} maxLength={80} placeholder={t('ghosts.signin.labelPh')} autoComplete="off" aria-invalid={invalid('label')} disabled={busy}
                   onInput={(e) => { setLabel(e.currentTarget.value); touched(); }} />)}
          {field('user', t('ghosts.signin.user'), rec && typeof rec.username === 'object'
            ? <p class="muted ghost-signin-userref">{t('ghosts.signin.userRef', { source: srcName(sources.find(s => s.id === rec.username.source) || { id: rec.username.source, label: rec.username.source }) })}</p>
            : <input id="gs-user" value={user} maxLength={256} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy}
                     onInput={(e) => { setUser(e.currentTarget.value); touched(); }} />)}
          <SecretField id="gs-password" label={t('ghosts.signin.password')} part="password" pick={pw} setPick={setPw} box={pwBox} sources={sources}
                       rec={rec?.password} bad={bad?.field === 'password' ? bad.text : ''} onSetup={setup} onTyped={touched} disabled={busy} landed={landed} />

          <fieldset class="field ghost-code">
            <legend><span>{t('ghosts.signin.code')}</span></legend>
            <div class="seg ghost-code-pick" role="radiogroup" aria-label={t('ghosts.signin.code')}>
              {METHODS.map(k => (
                <button key={k} type="button" role="radio" aria-checked={method === k} class={method === k ? 'on' : ''} disabled={busy} data-code={k}
                        onClick={() => { setMethod(k); setBad(null); touched(); }}>{t(`ghosts.code.${k}`)}</button>
              ))}
            </div>
          </fieldset>
          {/* The chosen method's own fields, last in the sheet: a choice changes only what is under
              the control that made it, and nothing is under them but the footer, which is pinned. */}
          {method === 'none' ? <p class="muted small ghost-code-none">{t('ghosts.signin.code.noneHint')}</p> : null}
          {method === 'totp' ? (
            <SecretField id="gs-seed" label={t('ghosts.signin.seed')} part="seed" pick={seed} setPick={setSeed} box={seedBox} sources={sources}
                         rec={o.method === 'totp' ? o.seed : null} bad={bad?.field === 'seed' ? bad.text : ''} onSetup={setup} onTyped={touched} disabled={busy} landed={landed} />
          ) : null}
          {method === 'email' ? (<>
            <div class="ghost-imap-row">
              {field('imap-host', t('ghosts.signin.imapHost'),
                <input id="gs-imap-host" value={imap.host} placeholder="imap.example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={253}
                       aria-invalid={invalid('imap-host')} disabled={busy} onInput={(e) => { const v = e.currentTarget.value; setImap(m => ({ ...m, host: v })); touched(); }} />)}
              {field('imap-port', t('ghosts.signin.imapPort'),
                <input id="gs-imap-port" value={imap.port} inputMode="numeric" autoComplete="off" maxLength={5} disabled={busy}
                       onInput={(e) => { const v = e.currentTarget.value.replace(/\D/g, ''); setImap(m => ({ ...m, port: v })); touched(); }} />)}
            </div>
            {field('imap-user', t('ghosts.signin.imapUser'),
              <input id="gs-imap-user" value={imap.user} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={256} disabled={busy}
                     onInput={(e) => { const v = e.currentTarget.value; setImap(m => ({ ...m, user: v })); touched(); }} />)}
            <SecretField id="gs-imap" label={t('ghosts.signin.imapPassword')} part="imap" pick={imapPw} setPick={setImapPw} box={imapBox} sources={sources}
                         rec={o.method === 'email' ? o.imap?.password : null} bad={bad?.field === 'imap' ? bad.text : ''} onSetup={setup} onTyped={touched} disabled={busy} landed={landed} />
            {field('from', t('ghosts.signin.from'),
              <input id="gs-from" value={from} placeholder="no-reply@portal.example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200}
                     aria-invalid={invalid('from')} aria-describedby="gs-from-line" disabled={busy} onInput={fromInput} />,
              <FieldLine id="gs-from-line" show={fromLine} hint={t('ghosts.signin.fromHint')} bad={bad?.field === 'from' ? bad.text : ''} />)}
          </>) : null}
          {method === 'sms' ? (<>
            {field('from', t('ghosts.signin.smsFrom'),
              <input id="gs-from" value={from} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200}
                     aria-invalid={invalid('from')} aria-describedby="gs-from-line" disabled={busy} onInput={fromInput} />,
              <FieldLine id="gs-from-line" show={fromLine} hint={t('ghosts.signin.smsFromHint')} bad={bad?.field === 'from' ? bad.text : ''} />)}
            <SmsLine disabled={busy} onSetup={toSms} />
          </>) : null}
          {method === 'email' || method === 'sms' ? (
            <div class="ghost-advanced-open">
              <Btn kind="ghost-more" onClick={() => setSheet('advanced')} disabled={busy}>{t('ghosts.signin.advanced')}<Icon name="chevron" /></Btn>
              {advancedSet ? <span class="muted small">{t('ghosts.signin.advancedSet')}</span> : null}
            </div>
          ) : null}
          {rec ? <Btn kind="danger ghost-rm" onClick={() => setSheet('remove')} disabled={busy}>{t('ghosts.signin.remove')}</Btn> : null}
        </div>
        <footer>
          <p class={`grow ghost-signin-why${why ? ' err' : ''}`} role="status">
            {why || (!dirty && rec ? <span class="ghost-signin-ok"><Icon name="check" />{t('ghosts.signin.saved')}</span> : '')}
          </p>
          <Btn onClick={onClose}>{t(dirty || !rec ? 'common.cancel' : 'common.close')}</Btn>
          <Btn kind="primary" type="submit" disabled={busy || (!!rec && !dirty)} aria-busy={busy ? 'true' : undefined}>
            {busy ? t('secrets.saving') : t('common.save')}</Btn>
        </footer>
      </form>
    </Modal>
  );
}

// "Advanced": how the code is found in a mail or a text, for a site the usual rule misses. Its own
// sheet, over the sign-in's, with Done putting both back.
function AdvancedSheet({ more, onDone, onClose }) {
  const [pattern, setPattern] = useState(more.pattern);
  const [timeout, setTimeoutS] = useState(more.timeout);
  const [tried, setTried] = useState(false);
  let patternBad = false;
  if (pattern) { try { new RegExp(pattern); } catch { patternBad = true; } }
  const n = Number(timeout);
  const timeoutBad = !!timeout && !(Number.isInteger(n) && n >= 1 && n <= 300);
  const done = (e) => { e.preventDefault(); setTried(true); if (!patternBad && !timeoutBad) onDone({ pattern, timeout }); };
  return (
    <Modal sheet title={t('ghosts.signin.advancedTitle')} onClose={onClose}>
      <form class="ghost-form ghost-advanced" onSubmit={done} noValidate>
        <div class="ghost-form-body">
          <div class="field ghost-signin-field">
            <label for="gs-pattern"><span>{t('ghosts.signin.pattern')}</span></label>
            <input id="gs-pattern" class="ghost-mono" value={pattern} maxLength={200} placeholder="\b(\d{6})\b" autoComplete="off" autoCapitalize="none" spellCheck={false}
                   aria-invalid={patternBad || undefined} aria-describedby="gs-pattern-line" onInput={(e) => setPattern(e.currentTarget.value)} />
            <FieldLine id="gs-pattern-line" show={patternBad ? 'bad' : 'hint'} hint={t('ghosts.signin.patternHint')} bad={t('ghosts.signin.patternBad')} />
          </div>
          <div class="field ghost-signin-field">
            <label for="gs-timeout"><span>{t('ghosts.signin.timeout')}</span></label>
            <input id="gs-timeout" value={timeout} inputMode="numeric" maxLength={3} placeholder="120" autoComplete="off"
                   aria-invalid={(tried && timeoutBad) || undefined} aria-describedby="gs-timeout-line" onInput={(e) => setTimeoutS(e.currentTarget.value.replace(/\D/g, ''))} />
            <FieldLine id="gs-timeout-line" show={timeoutBad ? 'bad' : 'hint'} hint={t('ghosts.signin.timeoutHint')} bad={t('ghosts.signin.timeoutBad')} />
          </div>
        </div>
        <footer><span class="grow" /><Btn onClick={onClose}>{t('common.cancel')}</Btn><Btn kind="primary" type="submit">{t('common.ok')}</Btn></footer>
      </form>
    </Modal>
  );
}

// ── a password manager's setup ───────────────────────────────────────────────────────────────────
// Where its program is (an absolute path this machine checks: lib/secret-sources/index.mjs), and
// the keys it unlocks with, each a box typed once and kept under the name shown beside it. Read
// fresh when it opens, saved with source-save, and the sign-in sheet under it told what is ready.
function SourceSetup({ id, onSaved, onClose }) {
  const fleet = useFleet();
  const [src, setSrc] = useState(null);
  const [command, setCommand] = useState('');
  const [server, setServer] = useState('');
  const [busy, setBusy] = useState(false);
  const [landed, setLanded] = useState(0);
  const [why, setWhy] = useState('');
  const boxes = { token: useRef(null), clientid: useRef(null), clientsecret: useRef(null), password: useRef(null) };
  const apply = (s) => { setSrc(s); setCommand(s.command || ''); setServer(s.server || ''); };
  useEffect(() => {
    let live = true;
    fleet.ghostVerb('sources', {}).then((r) => { const s = (r.sources || []).find(x => x.id === id); if (live && s) apply(s); }, (x) => { if (live) setWhy(said(x)); });
    return () => { live = false; };
  }, [id]);
  const cmd = id === '1password' ? 'op' : 'bw';
  const save = async (e) => {
    e.preventDefault();
    if (busy || !src) return;
    const values = {};
    for (const f of Object.keys(src.secrets || {})) { const v = boxes[f]?.current?.value; if (v) values[f] = v; }
    setBusy(true); setWhy('');
    try {
      const r = await fleet.ghostVerb('source-save', { id, command: command.trim() || null, ...(id === 'bitwarden' ? { server: server.trim() || null } : {}),
                                                       ...(Object.keys(values).length ? { values } : {}) });
      for (const b of Object.values(boxes)) if (b.current) b.current.value = '';
      setLanded(n => n + 1);
      const s = r?.source || src;
      apply(s);
      toast(t(s.ready ? 'ghosts.source.readyDone' : 'ghosts.source.savedDone', { source: s.label }), 'good');
      const all = await fleet.ghostVerb('sources', {}).catch(() => null);
      if (all?.sources) onSaved(all.sources.map(x => ({ id: x.id, label: x.label, ready: x.ready })));
      if (s.ready) onClose();
    } catch (x) { setWhy(said(x)); }
    finally { setBusy(false); }
  };
  return (
    <Modal sheet wide title={t('ghosts.source.title', { source: id === '1password' ? '1Password' : 'Bitwarden' })} onClose={onClose}>
      <form class="ghost-form ghost-source" onSubmit={save} noValidate autoComplete="off" aria-busy={busy || undefined}>
        <div class="ghost-form-body">
          <p class="muted ghost-signins-lead">{t(`ghosts.source.lead.${id}`)}</p>
          {!src ? <Skeleton shape="lines" n={3} /> : (<>
            <div class="field ghost-signin-field">
              <label for="gs-command"><span>{t('ghosts.source.command', { cmd })}</span></label>
              <input id="gs-command" class="ghost-mono" value={command} placeholder={`/opt/homebrew/bin/${cmd}`} autoComplete="off" autoCapitalize="none" spellCheck={false}
                     maxLength={4096} disabled={busy} onInput={(e) => setCommand(e.currentTarget.value)} />
              <p class="muted small ghost-field-hint">{t('ghosts.source.commandHint', { cmd })}</p>
            </div>
            {id === 'bitwarden' ? (
              <div class="field ghost-signin-field">
                <label for="gs-server"><span>{t('ghosts.source.server')}</span></label>
                <input id="gs-server" value={server} inputMode="url" placeholder="https://vault.example.com" autoComplete="off" autoCapitalize="none" spellCheck={false}
                       maxLength={300} disabled={busy} onInput={(e) => setServer(e.currentTarget.value)} />
                <p class="muted small ghost-field-hint">{t('ghosts.source.serverHint')}</p>
              </div>
            ) : null}
            {Object.entries(src.secrets || {}).map(([f, s]) => (
              <div class="field ghost-signin-field" key={f} data-field={f}>
                <label for={`gs-src-${f}-value`}><span>{t(`ghosts.source.field.${f}`)}</span></label>
                <ValueBox id={`gs-src-${f}-value`} box={boxes[f]} saved={!!s.set} landed={landed} label={t(`ghosts.source.field.${f}`)} disabled={busy} />
                <p class="muted small ghost-field-hint">{t('ghosts.source.keptAs', { key: s.name })}</p>
              </div>
            ))}
          </>)}
        </div>
        <footer>
          <p class={`grow ghost-signin-why${why ? ' err' : ''}`} role="status">{why || (src ? t(src.ready ? 'ghosts.source.ready' : 'ghosts.source.needs') : '')}</p>
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={busy || !src} aria-busy={busy ? 'true' : undefined}>{busy ? t('secrets.saving') : t('common.save')}</Btn>
        </footer>
      </form>
    </Modal>
  );
}

// ── codes by text ────────────────────────────────────────────────────────────────────────────────
// SET UP ONCE, IN SETTINGS, FOR EVERY SIGN-IN. The setup was a sheet over a sign-in's sheet, and
// its key for the iPhone one more over that: five sheets deep, under a ghost's form, for something
// that is not a ghost's at all, since the keys and the Mac's Messages are this machine's. It is
// Settings → SMS codes now. A sign-in keeps its sender, the one thing about texts that is its own
// (a texted code goes only to the sign-in it is for), and one line under it.

// Whether codes by text are set up: a key for an iPhone exists, or this Mac's Messages switch is
// on, read with the verb the setup itself reads. null while it is read; a read that fails is false,
// so the way to set them up is what shows, and tapping it is harmless. `again` reads it again
// (the setup closed), keeping the last answer up meanwhile.
export function useSmsReady(again = 0) {
  const fleet = useFleet();
  const [ready, setReady] = useState(null);
  useEffect(() => {
    let live = true;
    fleet.ghostVerb('sms', {}).then((r) => { if (live) setReady(!!((r?.tokens || []).length || r?.mac?.on)); }, () => { if (live) setReady(false); });
    return () => { live = false; };
  }, [again]);
  return ready;
}

// THE ONE LINE UNDER A TEXTED CODE'S SENDER: the way to Settings while texts are not set up, and
// plain words, with nothing to tap, once they are. Both wordings share one cell and neither shows
// while the read is out, so the line is its height from the start and the answer moves nothing.
function SmsLine({ disabled, onSetup }) {
  const ready = useSmsReady();
  const show = ready === null ? 'wait' : ready ? 'set' : 'unset';
  const off = (k) => ({ 'aria-hidden': show !== k || undefined, inert: show !== k || undefined });
  return (
    <div class="ghost-sms-line" data-show={show}>
      <button type="button" class="link ghost-sms-go" disabled={disabled} onClick={onSetup} {...off('unset')}>{t('ghosts.signin.smsGo')}</button>
      <span class="muted ghost-sms-ready" {...off('set')}>{t('ghosts.signin.smsReady')}</span>
    </div>
  );
}

// THE WAY THERE AND BACK IS AN ADDRESS: the ghost's id and the sign-in's, and nothing else, so
// nothing typed and nothing secret is carried, and a reload either still comes back or plainly
// does not. Settings is #/settings/sms/<ghost>/<sign-in>, and the page left behind is readdressed
// first as the sign-in's way back, #/ghosts/<ghost>/signin/<sign-in> (ghosts.jsx opens its three
// sheets from that), so closing the setup is one step back, the browser's own included.
const SMS_GHOST = /^[a-z0-9][a-z0-9-]{0,62}$/, SMS_SIGNIN = /^[0-9a-f]{8}$/;
export const smsReturn = (slug, id) => (SMS_GHOST.test(String(slug)) && SMS_SIGNIN.test(String(id)) ? `/ghosts/${slug}/signin/${id}` : null);
//   WHAT THE GHOST'S FORM HAD NOT SAVED goes too, but in this module's memory and nowhere else: not
// storage, not the address, not the history entry, not the server. Settings takes the ghost's page's
// place, so the form under the sign-in is gone with it, and its own fields (a new name, the line about
// it, a rule half typed) would be dropped without a word. They are held here, keyed to their ghost,
// and the return to that ghost's sign-in takes them back once (takeHeld, from ghosts.jsx); any other
// opening of a form, that ghost's by hand or another ghost's return, never sees them. A reload
// empties this module, so they are lost then, and the sign-in itself was saved before it left.
// Settings opened directly holds nothing. The sign-in's own typed values are never here: the line
// leaves only once its sheet is saved.
let held = null;                                     // { slug, edits } | null
export function takeHeld(slug) {
  if (!held || held.slug !== slug) return null;
  const { edits } = held;
  held = null;
  return edits;
}
function toSmsCodes(slug, id, edits = null) {
  const ret = smsReturn(slug, id);
  held = ret && edits && Object.keys(edits).length ? { slug, edits } : null;
  if (!ret) { go('/settings/sms'); return; }
  readdress(ret);
  go(`/settings/sms/${slug}/${id}`);
}

// SETTINGS → SMS CODES (views.jsx Settings, in Ghosts-only and Ghostfleet, where this machine has ghosts):
// one row, saying whether texts are set up, that opens their setup as the page's own sheet. The
// sheet is the address, #/settings/sms, so a sign-in can send the owner straight to it. Closed, it
// goes back where it was opened from: Settings itself, or the sign-in named in the address.
export function SmsSettings({ rest = [] }) {
  const open = rest[0] === 'sms';
  const ret = open ? smsReturn(rest[1], rest[2]) : null;
  // Read again each time the sheet opens or closes, however it closed: a back swipe closes it too.
  const ready = useSmsReady(open);
  const show = ready === null ? 'wait' : ready ? 'set' : 'unset';
  const off = (k) => ({ 'aria-hidden': show !== k || undefined });
  // The entry before is where it goes back to when it is the one this sheet came from; with none
  // (a reload in a new tab, a link) that place replaces this entry, so back never lands here again.
  const close = () => {
    const to = ret || '/settings';
    if (backTo(null) === to) back(to); else go(to, { replace: true });
  };
  return (
    <Fragment>
      <section class="panel settings-sms">
        <h2>{t('settings.sms')}</h2>
        <button type="button" class="set-row set-open" data-show={show} onClick={() => go('/settings/sms')}>
          <span class="grow">
            <span class="set-state"><b {...off('unset')}>{t('settings.smsUnset')}</b><b {...off('set')}>{t('settings.smsSet')}</b></span>
            <small class="muted">{t('settings.smsHint')}</small>
          </span>
          <Icon name="chevron" />
        </button>
      </section>
      {open ? <SmsSetup onClose={close} /> : null}
    </Fragment>
  );
}

// iPhone first: a Shortcuts automation posts each text with a code to this machine, through a key
// made here. Making one opens it, once, with the steps to follow and the address and key in them
// (TokenSheet); after that it is a row with when it was made and last used, and Revoke. On a Mac,
// one switch also reads the codes from Messages there, and a line says whether it can.
export function SmsSetup({ onClose }) {
  const fleet = useFleet();
  const [read, setRead] = useState(null);       // { tokens, mac, url } | { failed }
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState(null);       // { id, url }: the key itself is in `key` and its sheet
  const [revoking, setRevoking] = useState(null);
  const [macBusy, setMacBusy] = useState(false);
  const pks = usePasskeySetup();
  const key = useRef('');
  const load = async () => {
    try { const r = await fleet.ghostVerb('sms', {}); setRead({ tokens: r.tokens || [], mac: r.mac || { here: false }, url: r.url || '' }); }
    catch { setRead(x => (x && x.tokens ? x : { failed: true })); }
  };
  useEffect(() => { load(); return () => { key.current = ''; }; }, []);
  const make = async () => {
    if (making) return;
    setMaking(true);
    try {
      const r = await fleet.ghostVerb('sms-token', {});
      key.current = r.token || '';
      setMade({ id: r.id, url: r.url || read?.url || '' });
      toast(t('ghosts.sms.madeDone'), 'good');
      load();
    } catch (x) { if (!pks.take(x, make)) toast(said(x), 'bad'); }    // no passkey here yet: the sheet that makes one
    finally { setMaking(false); }
  };
  const mac = async (on) => {
    if (macBusy) return;
    setMacBusy(true);
    setRead(x => ({ ...x, mac: { ...x.mac, on } }));
    try {
      const r = await fleet.ghostVerb('sms-mac', { on });
      setRead(x => ({ ...x, mac: r?.mac || x.mac }));
      toast(t(on ? 'ghosts.sms.macOn' : 'ghosts.sms.macOff'), 'good');
    } catch (x) { setRead(y => ({ ...y, mac: { ...y.mac, on: !on } })); if (!pks.take(x, () => mac(true))) toast(said(x), 'bad'); }
    finally { setMacBusy(false); }
  };
  const tokens = read?.tokens || [];
  let over = pks.sheet;
  if (made) over = <TokenSheet key={made.id} made={made} secret={key} onClose={() => { key.current = ''; setMade(null); }} />;
  else if (revoking) {
    over = (
      <Confirm key={`revoke-${revoking.id}`} title={t('ghosts.sms.revokeTitle')} action={t('connect.revoke')} danger sheet
               body={<p>{t('ghosts.sms.revokeBody')}</p>}
               onYes={async () => {
                 try { await fleet.ghostVerb('sms-token-revoke', { id: revoking.id }); toast(t('ghosts.sms.revoked'), 'good'); }
                 catch (x) { toast(said(x), 'bad'); }
                 load();
               }}
               onClose={() => setRevoking(null)} />
    );
  }
  const when = (iso) => { const at = Date.parse(iso || ''); return at ? ago((Date.now() - at) / 1000) : ''; };
  return (
    <Modal sheet wide title={t('ghosts.sms.title')} onClose={onClose} over={over}>
      <div class="ghost-form ghost-sms">
        <div class="ghost-form-body">
          <p class="muted ghost-signins-lead">{t('ghosts.sms.lead')}</p>
          {!read ? <Skeleton shape="lines" n={5} /> : read.failed ? (
            <div class="ghost-signins-failed"><p class="err" role="alert">{t('ghosts.sms.failed')}</p>
              <Btn onClick={() => { setRead(null); load(); }}>{t('ghosts.signins.retry')}</Btn></div>
          ) : (<>
            <section class="ghost-sms-part" aria-labelledby="gs-sms-iphone">
              <h3 class="ghost-sub" id="gs-sms-iphone">{t('ghosts.sms.iphone')}</h3>
              <p class="ghost-sms-lead">{t('ghosts.sms.iphoneLead')}</p>
              <Btn kind="primary ghost-sms-make" icon="key" disabled={making} aria-busy={making ? 'true' : undefined} onClick={make}>
                {making ? t('ghosts.sms.making') : t('ghosts.sms.make')}</Btn>
            </section>
            <section class="ghost-sms-part" aria-labelledby="gs-sms-keys">
              <h3 class="ghost-sub" id="gs-sms-keys">{t('ghosts.sms.keys')}</h3>
              {tokens.length ? (
                <ul class="ghost-routines ghost-sms-keys">
                  {tokens.map((k, i) => (
                    <li key={k.id} data-key={k.id}>
                      <span class="ghost-routine-line ghost-skill">
                        <span>{t('ghosts.sms.keyLabel', { n: i + 1 })}</span>
                        <span class="muted small">{t('ghosts.sms.keyMade', { when: when(k.at) })} · {k.last ? t('connect.lastUsed', { when: when(k.last) }) : t('connect.neverUsed')}</span>
                      </span>
                      <Btn kind="ghost-drop" aria-label={t('ghosts.sms.revokeOne', { n: i + 1 })} onClick={() => setRevoking(k)}>{t('connect.revoke')}</Btn>
                    </li>
                  ))}
                </ul>
              ) : <p class="muted ghost-empty">{t('ghosts.sms.keysEmpty')}</p>}
            </section>
            {read.mac?.here ? (
              <section class="ghost-sms-part" aria-labelledby="gs-sms-mac">
                <h3 class="ghost-sub" id="gs-sms-mac">{t('ghosts.sms.mac')}</h3>
                <label class="ghost-switch-row ghost-sms-mac" for="gs-sw-sms-mac">
                  <span class="ghost-switch-text"><span>{t('ghosts.sms.macSwitch')}</span><span class="muted small">{t('ghosts.sms.macHint')}</span></span>
                  <span class="switch"><input id="gs-sw-sms-mac" type="checkbox" role="switch" checked={!!read.mac.on} disabled={macBusy}
                                              aria-busy={macBusy ? 'true' : undefined} onChange={(e) => mac(e.currentTarget.checked)} /><i /></span>
                </label>
                {/* Whether Messages can be read here, which does not change with the switch, so turning
                    it on or off moves nothing under it. */}
                <p class={`small ghost-sms-fda${read.mac.fda ? ' is-ok' : ''}`}>
                  {read.mac.fda ? <><Icon name="check" />{t('ghosts.sms.fdaOk')}</> : <><Icon name="warning" />{t('ghosts.sms.fda')}</>}
                </p>
              </section>
            ) : null}
          </>)}
        </div>
        {/* Close is plain: the sheet's one primary is making a key. */}
        <footer><span class="grow" /><Btn onClick={onClose}>{t('common.close')}</Btn></footer>
      </div>
    </Modal>
  );
}

// THE KEY, ONCE. Written into this sheet from `secret` (a ref the maker holds for as long as this is
// open) and copied from there; closed, both are emptied and the key exists only on the iPhone. The
// steps sit beside the two things they ask to paste, since the sheet is open while they are done.
function TokenSheet({ made, secret, onClose }) {
  const shown = useRef(null);
  const [copied, setCopied] = useState('');
  const address = `${String(made.url || '').replace(/\/+$/, '')}/api/sms`;
  useEffect(() => {
    const el = shown.current;
    if (el) el.textContent = secret.current || '';
    return () => { if (el) el.textContent = ''; };
  }, []);
  const can = typeof navigator !== 'undefined' && !!navigator.clipboard?.writeText;
  const copy = async (which) => {
    try { await navigator.clipboard.writeText(which === 'key' ? secret.current : address); setCopied(which); setTimeout(() => setCopied(c => (c === which ? '' : c)), 1600); } catch {}
  };
  const value = (which, label, body) => (
    <div class="ghost-sms-value" data-value={which}>
      <span class="ghost-sms-value-name muted small">{label}</span>
      <div class="ghost-sms-value-row">
        {body}
        {can ? <Btn kind="sm" aria-label={t(which === 'key' ? 'ghosts.sms.copyKey' : 'ghosts.sms.copyAddress')} onClick={() => copy(which)}>
          {copied === which ? t('vs.copied') : t('vs.copy')}</Btn> : null}
      </div>
    </div>
  );
  return (
    <Modal sheet wide title={t('ghosts.sms.tokenTitle')} onClose={onClose}>
      <div class="ghost-form ghost-sms-token">
        <div class="ghost-form-body">
          <p class="ghost-sms-once"><Icon name="warning" /><span>{t('ghosts.sms.tokenOnce')}</span></p>
          {value('address', t('ghosts.sms.address'), <code class="ghost-sms-code">{address}</code>)}
          {value('key', t('ghosts.sms.key'), <code class="ghost-sms-code" ref={shown} />)}
          <p class="ghost-sms-then">{t('ghosts.sms.steps')}</p>
          <ol class="ghost-sms-steps">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => <li key={n}>{t(`ghosts.sms.step${n}`, { address })}</li>)}
          </ol>
          <p class="muted small">{t('ghosts.sms.unchecked')}</p>
        </div>
        <footer><span class="grow" /><Btn kind="primary" onClick={onClose}>{t('ghosts.sms.tokenDone')}</Btn></footer>
      </div>
    </Modal>
  );
}
