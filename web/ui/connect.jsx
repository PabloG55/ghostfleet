// Settings' "Connected apps" (docs/CONNECT.md): the apps registered on this machine and its paired
// ones, a button that starts each app's own setup pointed at this server, and one row per token an
// app holds — which app, which session, when it was last used — with Revoke. Never a token: the
// server keeps only hashes, and this list is the same one `fleet-connect tokens` prints.
//   Revoking asks first, in a sheet on a phone and a dialog at a desk, because it signs the app
// out and the only way back is to connect it again.
//   THE SIGN-IN SWITCH (docs/CONNECT.md §11), under each app: whether Claude Code's "Do you want
// to proceed?" for finishing that app's MCP sign-in is answered in its re-auth step. Turning it on
// asks first, then the passkey, because it answers a permission prompt nobody sees; turning it off
// asks nothing. The row says when it last answered, as the audit does.
//   AN APP CONNECTED ON A PAIRED MACHINE has its switch there, and this machine flips it over the
// pairing (fleet-serve checks the passkey here, then asks). That machine takes an ON only from a
// pairing it lets act on it, so where it does not, the switch is drawn off and dimmed, and a tap on
// it opens a sheet saying why and where that is allowed: the row says so before the tap, not after.
// An ON that is on there anyway can still be turned off from here, which is never refused. A
// machine that does not answer, or refuses, says so in a toast, and the switch goes back to what
// the list reads; a refusal about the pairing opens the same sheet.
//   A SETUP LINK THAT OPENS NOTHING. The link is a deep link into the app; an app too old to have a
// Connect screen, or not installed, leaves the page where it was and ghostfleet said nothing. So a
// tap watches for the page to hide, and if it never does within SETUP_WAIT_MS a sheet says the app
// did not open its Connect screen. That is the one case handled: a page that hid is the app's.
import { useState, useEffect, useRef } from 'preact/hooks';
import { Btn, usePoll, Confirm, Modal, toast, ago } from './ui.jsx';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';
import { useLateRead, LateLine } from './late-read.jsx';
import { Skeleton } from './skeleton.jsx';
import { uriProblem } from '../../lib/connect-uri.mjs';

// Long enough for a phone to start switching to an app that is there (well under a second, cold),
// short enough that a tap that went nowhere is answered while the person is still looking.
export const SETUP_WAIT_MS = 2000;

const since = (iso) => { const at = Date.parse(iso || ''); return at ? ago((Date.now() - at) / 1000) : ''; };
const clock = (iso) => {
  const d = new Date(Date.parse(iso || '')); if (Number.isNaN(+d)) return '';
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
};
const used = (tk) => (tk.expired ? t('connect.expired') : tk.last_used ? t('connect.lastUsed', { when: since(tk.last_used) }) : t('connect.neverUsed'));
// Whether this machine may turn that token's switch ON. Off is always allowed, so a switch that is
// on stays a working switch whatever the pairing says.
const mayTurnOn = (tk) => !tk.host_key || tk.remote_switch === 'allowed';

export function ConnectSettings({ part, late = false }) {
  const { data, error, reload } = usePoll(() => part.list(), 15000, [part], { key: 'set.connect' });
  const wait = useLateRead(!!data || !!error, late);
  const [asking, setAsking] = useState(null);
  const [revokingSms, setRevokingSms] = useState(null); // a door for texts (lib/otp-sms.mjs) being asked about
  const [turning, setTurning] = useState(null);       // the app whose switch is being asked about
  const [blocked, setBlocked] = useState(null);       // the app whose switch its machine will not let this one turn on
  const [noApp, setNoApp] = useState(null);           // the app whose setup link opened nothing
  const [want, setWant] = useState({});               // id -> on, from the tap until the list is read back
  const [busy, setBusy] = useState('');
  const keyOf = (tk) => `${tk.host_key || ''}/${tk.id}`;
  // A refusal that wants the "why" sheet, held until the confirm it came from has closed: opened
  // inside it, the two would stack, and the confirm's close would take the focus back out of it.
  const shutNext = useRef(null);
  const flip = async (tk, on) => {
    const k = keyOf(tk);
    setBusy(k); setWant(w => ({ ...w, [k]: on }));
    try { await part.approveSignin(tk.id, on, tk.host_key || ''); toast(t(on ? 'connect.signinOn' : 'connect.signinOff', { name: tk.name }), 'good'); }
    catch (e) {
      if (e && e.needs === 'agents') {
        const why = { ...tk, remote_switch: 'pairing', ...(e.cmd ? { remote_cmd: e.cmd } : {}), ...(e.host ? { host: e.host } : {}) };
        if (on) shutNext.current = why; else setBlocked(why);
      } else toast(t('connect.signinFailed', { why: e.message }), 'bad');
    }
    setBusy(''); await reload(); setWant(w => { const n = { ...w }; delete n[k]; return n; });
  };
  // The setup tap's watch: the page hiding (the app came up) ends it; the wait running out with the
  // page still showing is the sheet. A second tap starts the wait again.
  const watch = useRef(null);
  const watchSetup = (c) => {
    watch.current?.();
    let hid = document.visibilityState === 'hidden';
    const seen = () => { if (document.visibilityState === 'hidden') hid = true; };
    const gone = () => { hid = true; };
    const stop = () => { clearTimeout(timer); document.removeEventListener('visibilitychange', seen); removeEventListener('pagehide', gone); watch.current = null; };
    const timer = setTimeout(() => { stop(); if (!hid && document.visibilityState !== 'hidden') setNoApp(c); }, SETUP_WAIT_MS);
    document.addEventListener('visibilitychange', seen);
    addEventListener('pagehide', gone);
    watch.current = stop;
  };
  useEffect(() => () => watch.current?.(), []);
  const clients = data?.clients || [], tokens = data?.tokens || [], sms = data?.sms || [];
  // A paired computer names addresses here too, and was only asked about them when it wrote them down itself.
  const setups = clients.filter(c => c.setup && !uriProblem(c.setup, 'setup'));
  const last = (tk) => t('connect.signinLast', { time: clock(tk.approve_signin.last.at), server: tk.approve_signin.last.server });
  const apps = tokens.length + sms.length;
  const nothing = !!data && !apps && !setups.length && !data.offline?.length;
  return (
    <section class="panel" data-reading={wait.reading}>
      <h2><Icon name="link" /> {t('connect.title')}</h2>
      <p class="muted small">{t('connect.hint')}</p>
      {wait.folded ? <LateLine answered={!!data || !!error} failed={!data && !!error} onShow={nothing ? null : wait.show}
          say={[tokens.length && t('late.apps', { n: tokens.length }), sms.length && t('late.textKeys', { n: sms.length })].filter(Boolean).join(', ') || t('late.noApps')} /> : <>
      {!data && !error ? <Skeleton shape="rows" n={1} /> : null}
      {error ? <p class="err">{t('connect.failed')}</p> : null}
      {data?.offline?.length ? <p class="muted small">{t('connect.offline', { hosts: data.offline.join(', ') })}</p> : null}
      {/* Only when it is true: nothing registered and nothing listed, and every paired computer answered. The one way to
          add an app is a command, which stands under How? and not in the sentence. */}
      {data && !clients.length && !tokens.length && !data.offline?.length ? (
        <div class="connect-none">
          <p class="muted">{t('connect.noClients')}</p>
          <details class="connect-how"><summary>{t('connect.how')}</summary>
            <p class="muted small">{t('connect.howSay')}</p><pre class="connect-cmd">fleet-connect client add</pre></details>
        </div>
      ) : null}
      {setups.length ? (
        <div class="connect-clients">
          {setups.map(c => <a class="btn" key={`${c.host_key}/${c.id}`} href={c.setup} rel="noopener noreferrer" onClick={() => watchSetup(c)}
                              {...(/^https?:/.test(c.setup) ? { target: '_blank' } : {})}>{t('connect.connectApp', { name: c.name })}</a>)}
        </div>
      ) : null}
      {data && clients.length && !tokens.length ? <p class="muted">{t('connect.none')}</p> : null}
      {tokens.length ? (
        <div class="rows">
          {tokens.map(tk => {
            const k = keyOf(tk), on = !!(want[k] ?? tk.approve_signin?.on);
            // Drawn off and dimmed, not disabled: a disabled input takes no tap, and the tap is how
            // the person finds out why and where to allow it.
            const shut = !on && !mayTurnOn(tk);
            return (
              <div class="row-item static connect-app-row" key={k}>
                <div class="connect-app-head">
                  <span class="grow">
                    <b>{tk.name} · {tk.session}</b>
                    <small class="muted">{tk.project}{tk.host_key ? ` · ${tk.host}` : ''} · {used(tk)}</small>
                  </span>
                  <Btn kind="danger sm" onClick={() => setAsking(tk)}>{t('connect.revoke')}</Btn>
                </div>
                {!tk.expired ? (
                  <label class="set-row connect-signin">
                    <span class="grow">
                      <span>{t('connect.signin')}</span>
                      <small class="muted">{tk.approve_signin?.last ? last(tk)
                        : shut ? t(tk.remote_switch === 'pairing' ? 'connect.signinShut' : 'connect.signinOld', { host: tk.host })
                        : t('connect.signinHint', { name: tk.name })}</small>
                    </span>
                    <span class="switch"><input type="checkbox" checked={on} disabled={busy === k}
                      {...(shut ? { 'aria-disabled': 'true' } : {})}
                      onClick={(e) => { if (shut) { e.preventDefault(); setBlocked(tk); } }}
                      onChange={(e) => { const v = e.currentTarget.checked; if (v) { e.currentTarget.checked = false; setTurning(tk); } else flip(tk, false); }} /><i /></span>
                  </label>
                ) : tk.approve_signin?.last ? (
                  <small class="muted">{last(tk)}</small>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {/* THE DOORS FOR TEXTS: a key an iPhone posts its sign-in codes with (Ghosts → Sign-ins → Set up
          texts). No agent and no session, so a row of its own: what it is, the machine it opens, when
          it was made and last used, and Revoke behind the same confirm as an app's. */}
      {sms.length ? (
        <div class="rows connect-sms">
          {sms.map(k => (
            <div class="row-item static connect-app-row" key={`${k.host_key || ''}/${k.id}`} data-sms={k.id}>
              <div class="connect-app-head">
                <span class="grow">
                  <b>{t('connect.smsKey')}</b>
                  <small class="muted">{t('connect.smsMeta', { host: k.host || '', made: since(k.created), used: k.last_used ? t('connect.lastUsed', { when: since(k.last_used) }) : t('connect.neverUsed') })}</small>
                </span>
                <Btn kind="danger sm" onClick={() => setRevokingSms(k)}>{t('connect.revoke')}</Btn>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      </>}
      {revokingSms ? (
        <Confirm sheet danger title={t('connect.smsRevokeTitle')} action={t('connect.revoke')}
                 body={t('connect.smsRevokeHint', { host: revokingSms.host || '' })}
                 onClose={() => setRevokingSms(null)}
                 onYes={async () => {
                   try { await part.revoke(revokingSms.id, revokingSms.host_key); toast(t('connect.smsRevoked'), 'good'); }
                   catch { toast(t('connect.revokeFailed'), 'bad'); }
                   reload();
                 }} />
      ) : null}
      {turning ? (
        <Confirm sheet title={t('connect.signinOnTitle', { name: turning.name })} action={t('connect.signinTurnOn')}
                 body={t('connect.signinOnBody', { name: turning.name })}
                 onClose={() => { setTurning(null); if (shutNext.current) { setBlocked(shutNext.current); shutNext.current = null; } }}
                 onYes={() => flip(turning, true)} />
      ) : null}
      {blocked ? <SigninShut tk={blocked} onClose={() => setBlocked(null)} /> : null}
      {noApp ? (
        <Modal sheet title={t('connect.setupNoneTitle', { name: noApp.name })} onClose={() => setNoApp(null)}>
          <div class="modal-body connect-why"><p>{t('connect.setupNoneBody', { name: noApp.name })}</p></div>
          <footer><Btn kind="primary" onClick={() => setNoApp(null)}>{t('common.ok')}</Btn></footer>
        </Modal>
      ) : null}
      {asking ? (
        <Confirm sheet danger title={t('connect.revokeTitle', { name: asking.name })} action={t('connect.revoke')}
                 body={t('connect.revokeHint', { name: asking.name, session: asking.session })}
                 onClose={() => setAsking(null)}
                 onYes={async () => {
                   try { await part.revoke(asking.id, asking.host_key); toast(t('connect.revoked', { name: asking.name }), 'good'); }
                   catch { toast(t('connect.revokeFailed'), 'bad'); }
                   reload();
                 }} />
      ) : null}
    </section>
  );
}

// Why a switch on a paired machine cannot be turned on from here, and where it can: that machine's
// pairing with this one lets this one read, not act (the command that allows it, run THERE, which
// also lets this machine's fleet tools send and spawn there), or that machine's ghostfleet is too
// old to say. Either way it can be turned on at that machine itself.
function SigninShut({ tk, onClose }) {
  const pairing = tk.remote_switch === 'pairing';
  return (
    <Modal sheet title={t('connect.shutTitle', { host: tk.host })} onClose={onClose}>
      <div class="modal-body connect-why">
        <p>{t(pairing ? 'connect.shutPairing' : 'connect.shutOld', { host: tk.host, name: tk.name })}</p>
        {pairing && tk.remote_cmd ? <><p class="muted small">{t('connect.shutRun', { host: tk.host })}</p><pre class="connect-cmd">{tk.remote_cmd}</pre>
          <p class="muted small">{t('connect.shutAlso', { host: tk.host })}</p></> : null}
        <p class="muted small">{t('connect.shutThere', { host: tk.host })}</p>
      </div>
      <footer><Btn kind="primary" onClick={onClose}>{t('common.ok')}</Btn></footer>
    </Modal>
  );
}
