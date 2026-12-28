import { useState, useEffect, useRef } from 'preact/hooks';
import { api } from './api.js';
import { Btn, Modal } from '../../../../web/ui/ui.jsx';
import { Gate, LangToggle } from '../../../../web/ui/gate.jsx';
import { PASSWORD_MIN } from '../../shared/password.js';
import { t, lang, locale } from './i18n.js';
import { canPasskey, createPasskey, getPasskey, passkeyWords } from './passkey.js';

// Set when the person flips the language here, so signing in makes that choice their account's.
let picked = false;
export const keepLang = () => { if (picked) api.setLang(lang()).catch(() => {}); };

// The shared card (web/ui/gate.jsx, the phone's lock is the same one), with the team's name. In
// spaces mode the app behind it is Ghosts and nothing else, so the card is called what the app
// calls itself once inside.
export function Shell({ mode, spaces, children }) {
  return (
    <Gate name={spaces ? 'Ghosts' : 'ghostfleet team'} sub={spaces ? t('ghosts.tagline') : t('auth.tagline')} top={<LangToggle onPick={() => { picked = true; }} />}>
      {mode === 'demo' ? <p class="demo-note">{t('auth.demoNote')}</p> : null}
      {children}
    </Gate>
  );
}

// No accounts yet. They are not created from here: whoever reaches this port could make
// themselves admin. The first admin comes from the server's console (contract §1).
export function Setup({ mode, onRetry }) {
  const cmd = `node server/admin-cli.mjs create-admin <${t('auth.nameArg')}>${mode === 'demo' ? ' --demo' : ''}`;
  return (
    <Shell mode={mode}>
      <h1>{t('auth.setup.title')}</h1>
      <p class="muted">{t('auth.setup.who')}</p>
      <pre class="cmd"><code>{cmd}</code></pre>
      <p class="muted">{t('auth.setup.then')}</p>
      <Btn kind="primary" onClick={onRetry}>{t('auth.setup.done')}</Btn>
    </Shell>
  );
}

export function ChangePassword({ mode, user, onDone }) {
  const [old, setOld] = useState('');
  const [nw, setNw] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (nw !== again) return setErr(t('auth.pw.mismatch'));
    setBusy(true);
    try { const r = await api.password(old, nw); onDone(r.user); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Shell mode={mode}>
      <h1>{t('auth.pw.title', { name: user.name })}</h1>
      <p class="muted">{t('auth.pw.why')}</p>
      <form onSubmit={submit} class="stack">
        <label class="field"><span>{t('auth.pw.temp')}</span><input type="password" value={old} onInput={(e) => setOld(e.currentTarget.value)} autoFocus autocomplete="current-password" /></label>
        <label class="field"><span>{t('auth.pw.new')}</span><input type="password" value={nw} onInput={(e) => setNw(e.currentTarget.value)} placeholder={t('auth.pw.min', { n: PASSWORD_MIN })} autocomplete="new-password" /></label>
        <label class="field"><span>{t('auth.pw.again')}</span><input type="password" value={again} onInput={(e) => setAgain(e.currentTarget.value)} autocomplete="new-password" /></label>
        {err ? <p class="err">{err}</p> : null}
        <Btn kind="primary" type="submit" disabled={busy || !old || nw.length < PASSWORD_MIN || !again}>{busy ? t('common.saving') : t('auth.pw.save')}</Btn>
      </form>
    </Shell>
  );
}

export function Login({ mode, onDone }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { const r = await api.login(name, password, picked ? lang() : undefined); onDone(r.user); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Shell mode={mode}>
      <h1>{t('auth.login')}</h1>
      <form onSubmit={submit} class="stack">
        <label class="field"><span>{t('auth.name')}</span><input value={name} onInput={(e) => setName(e.currentTarget.value)} autoFocus autocomplete="username" /></label>
        <label class="field"><span>{t('auth.password')}</span><input type="password" value={password} onInput={(e) => setPassword(e.currentTarget.value)} autocomplete="current-password" /></label>
        {err ? <p class="err">{err}</p> : null}
        <Btn kind="primary" type="submit" disabled={busy || !name || !password}>{busy ? t('auth.loggingIn') : t('auth.login')}</Btn>
      </form>
    </Shell>
  );
}

// ── spaces mode (GFW_SPACES=1, server/people.mjs): passkeys, invites, a space per person ──────
const day = (sec) => new Date(sec * 1000).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });

// No accounts yet: the first admin is INVITED from the console, and makes a passkey on the device
// they will use. Nothing here creates an account, for the reason Setup gives.
export function SpacesSetup({ mode, onRetry }) {
  const cmd = `node server/admin-cli.mjs invite-admin "<${t('auth.nameArg')}>"${mode === 'demo' ? ' --demo' : ''}`;
  return (
    <Shell mode={mode} spaces>
      <h1>{t('auth.setup.title')}</h1>
      <p class="muted">{t('spaces.setup.who')}</p>
      <pre class="cmd"><code>{cmd}</code></pre>
      <p class="muted">{t('spaces.setup.then')}</p>
      <Btn kind="primary" onClick={onRetry}>{t('auth.setup.done')}</Btn>
    </Shell>
  );
}

// A discoverable passkey: no name is typed, the device offers the accounts it holds for this site.
// Beside it, the way in for who has none yet: a code (code.jsx).
export function SpacesSignIn({ mode, onDone, onCode }) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const can = canPasskey();
  const go = async () => {
    setErr(''); setBusy(true);
    try {
      const { options } = await api.passkeyOptions();
      const r = await api.passkeySignIn(await getPasskey(options));
      keepLang();
      onDone(r.user);
    } catch (e) { setErr(passkeyWords(e, t)); } finally { setBusy(false); }
  };
  return (
    <Shell mode={mode} spaces>
      <h1>{t('auth.login')}</h1>
      <p class="muted">{t('spaces.signin.how')}</p>
      {err ? <p class="err" role="alert">{err}</p> : null}
      {can ? <Btn kind="primary" onClick={go} disabled={busy}>{busy ? t('spaces.signin.busy') : t('spaces.signin.btn')}</Btn>
           : <p class="err">{t('spaces.passkey.none')}</p>}
      <Btn onClick={onCode}>{t('code.door')}</Btn>
      <p class="muted small">{t('spaces.signin.new')}</p>
    </Shell>
  );
}

// The invite's token: in the address's fragment, which no server ever receives, then moved into
// this tab's session storage and out of the address bar at once, so it is not left in the
// history, a screenshot or a link copied from the bar. It is single use either way.
const JOIN_KEY = 'gfw.join';
export const isJoin = () => typeof location !== 'undefined' && location.pathname === '/join';
export function joinToken() {
  const h = location.hash.replace(/^#/, '');
  if (h && !h.startsWith('/')) {
    try { sessionStorage.setItem(JOIN_KEY, h); } catch {}
    history.replaceState(null, '', '/join');
    return h;
  }
  try { return sessionStorage.getItem(JOIN_KEY) || ''; } catch { return ''; }
}
export function leaveJoin() {
  try { sessionStorage.removeItem(JOIN_KEY); } catch {}
  history.replaceState(null, '', '/');
}

export function Join({ mode, onDone }) {
  const [token] = useState(joinToken);
  const [inv, setInv] = useState(null);
  const [bad, setBad] = useState(token ? '' : t('people.join.bad'));
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!token) return;
    api.joinLook(token).then(r => { setInv(r); setName(r.name || ''); }).catch(e => setBad(e.message));
  }, [token]);
  // Another invite link opened in this same tab changes only the fragment, which reloads nothing:
  // start over with it, rather than go on showing the first one.
  useEffect(() => {
    const again = () => { const h = location.hash.replace(/^#/, ''); if (h && !h.startsWith('/')) location.reload(); };
    addEventListener('hashchange', again);
    return () => removeEventListener('hashchange', again);
  }, []);
  const make = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const { options } = await api.joinOptions(token, name.trim());
      const r = await api.joinFinish(token, name.trim(), await createPasskey(options));
      keepLang();
      leaveJoin();
      onDone(r.user);
    } catch (x) { setErr(passkeyWords(x, t)); } finally { setBusy(false); }
  };
  if (bad) return (
    <Shell mode={mode} spaces>
      <h1>{t('spaces.join.cannot')}</h1>
      <p class="err" role="alert">{bad}</p>
      <Btn onClick={() => { leaveJoin(); location.reload(); }}>{t('spaces.join.toSignIn')}</Btn>
    </Shell>
  );
  if (!inv) return <Shell mode={mode} spaces><p class="muted" aria-busy="true">{t('common.loading')}</p></Shell>;
  return (
    <Shell mode={mode} spaces>
      <h1>{t('spaces.join.title')}</h1>
      <p class="muted">{t('spaces.join.as', { role: t(`role.${inv.role === 'admin' ? 'admin' : 'member'}`).toLowerCase() })}</p>
      <form onSubmit={make} class="stack">
        <label class="field"><span>{t('auth.name')}</span><input value={name} onInput={(e) => setName(e.currentTarget.value)} autocomplete="name" maxLength={60} /></label>
        <p class="muted small">{t('spaces.join.how')}</p>
        {err ? <p class="err" role="alert">{err}</p> : null}
        {canPasskey() ? <Btn kind="primary" type="submit" disabled={busy || !name.trim()}>{busy ? t('spaces.join.busy') : t('spaces.join.btn')}</Btn>
                      : <p class="err">{t('spaces.passkey.none')}</p>}
      </form>
      <p class="muted small">{t('spaces.join.until', { date: day(inv.expires) })}</p>
    </Shell>
  );
}

// It asks once, because what is running is cut. The server answers within seconds, and the page behind goes on.
function RestartSheet({ onDone, onClose }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setErr(''); setBusy(true);
    try { onDone(await api.restartSpace()); }
    // An answer that was lost on the way: the page behind asks how it stands, so nothing is claimed here.
    catch (e) { setErr(e.status ? e.message : t('spaces.restart.err')); setBusy(false); }
  };
  return (
    <Modal sheet title={t('spaces.restart.sure')} onClose={busy ? () => {} : onClose}>
      <div class="modal-body stack">
        <p>{t('spaces.restart.cut')}</p>
        {err ? <p class="err" role="alert">{err}</p> : null}
      </div>
      <footer class="confirm-foot">
        <Btn onClick={onClose} disabled={busy}>{t('common.cancel')}</Btn>
        <Btn kind="primary" onClick={go} disabled={busy}>{busy ? t('spaces.restart.asking') : t('spaces.restart.btn')}</Btn>
      </footer>
    </Modal>
  );
}

// Signed in, and the person's space is not answering yet: a first start (a minute or so), or a
// space stopped since. The relay's /api/space/state says when it answers; /api/me/space is what
// starts it (the Team server's own retry, at most every 30 seconds), asked while it is not running.
// A server whose relay is not in front of it yet answers /api/space/state 404: then the account's
// own view stands in, active meaning up.
//   A space that hangs says nothing, and cannot draw anything either. So this page has the way out of it:
// "Restart my space". Whether one is `quiet` (asked in vain for a while, and not just started) and whether it
// is being restarted the server knows, so a page that is opened again says the same.
export function SettingUp({ mode, admin, onReady, onAdmin, onLogout }) {
  const [s, setS] = useState(null);
  const [slow, setSlow] = useState(false);
  const [sure, setSure] = useState(false);
  const nudged = useRef(0);
  useEffect(() => {
    let on = true, timer = 0;
    const started = Date.now();
    const tick = async () => {
      if (!on) return;
      let r = null;
      try {
        r = await api.spaceState();
        if (!r.ready && r.state !== 'running' && r.state !== 'stuck' && Date.now() - nudged.current > 5000) { nudged.current = Date.now(); await api.mySpace().catch(() => {}); }
      } catch (e) {
        if (e.status === 404) { const m = await api.mySpace().catch(() => null); r = { ready: m?.state === 'active', state: ['stopped', 'stuck'].includes(m?.state) ? m.state : 'absent' }; }
      }
      if (!on) return;
      if (r?.ready) { onReady(); return; }
      if (r) setS(r);   // one that could not be asked says nothing new
      if (Date.now() - started > 90000) setSlow(true);
      timer = setTimeout(tick, 1000);
    };
    tick();
    return () => { on = false; clearTimeout(timer); };
  }, []);
  const state = s?.state, stuck = state === 'stuck', r = s?.restart;
  // Being restarted | down for good, and it has been said | does not answer, and here is what to do | coming up.
  const view = r?.going ? (r.late && stuck ? 'down' : 'again') : stuck || s?.quiet ? 'quiet' : 'up';
  const up = state === 'stopped' || state === 'archived' ? 'spaces.up.starting' : state === 'running' && s.fresh === false ? 'spaces.up.opening' : 'spaces.up.title';
  const title = { down: 'spaces.stuck.title', again: 'spaces.restart.busy', quiet: 'spaces.quiet.title', up }[view];
  return (
    <Shell mode={mode} spaces><div class="code-card">
      <h1 aria-live="polite">{t(title)}</h1>
      {/* A bar only while something is under way that a bar could be of. */}
      {view === 'up' || view === 'again' ? <div class="space-up" role="progressbar" aria-busy="true" aria-label={t(title)}><i /></div> : null}
      {view === 'quiet' ? <>
        <p>{t('spaces.quiet.say')}</p>
        {r?.failed ? <p class="err" role="alert">{t('spaces.restart.err')}</p> : null}
        <Btn kind="primary" onClick={() => setSure(true)} disabled={!!r}>{t('spaces.restart.btn')}</Btn>
        {r && !r.failed ? <p class="muted small">{t('spaces.restart.wait', { n: Math.ceil(r.wait / 60) })}</p> : null}
      </> : null}
      {view === 'down' ? <><p>{t('spaces.stuck.say')}</p><p class="muted">{t('spaces.stuck.wait')}</p></> : null}
      {view === 'again' ? <p class="muted">{t(r.late ? 'spaces.up.slow' : 'spaces.restart.how')}</p> : null}
      {view === 'up' ? <p class="muted">{t(slow ? 'spaces.up.slow' : up === 'spaces.up.opening' ? 'spaces.up.goes' : 'spaces.up.how')}</p> : null}
      <div class="row wrap">
        {admin ? <button type="button" class="link-btn" onClick={onAdmin}>{t('spaces.up.admin')}</button> : null}
        <span class="grow" />
        <button type="button" class="link-btn" onClick={onLogout}>{t('nav.logout')}</button>
      </div>
      {sure && view === 'quiet' ? <RestartSheet onClose={() => setSure(false)} onDone={(x) => { setS((was) => ({ ...was, restart: x.restart })); setSure(false); }} /> : null}
    </div></Shell>
  );
}
