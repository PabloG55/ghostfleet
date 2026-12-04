// Settings' "Connected apps" (docs/CONNECT.md): the apps registered on this machine and its paired
// ones, a button that starts each app's own setup pointed at this server, and one row per token an
// app holds — which app, which session, when it was last used — with Revoke. Never a token: the
// server keeps only hashes, and this list is the same one `fleet-connect tokens` prints.
//   Revoking asks first, in a sheet on a phone and a dialog at a desk, because it signs the app
// out and the only way back is to connect it again.
//   THE SIGN-IN SWITCH (docs/CONNECT.md §11), under each app connected on THIS machine: whether
// Claude Code's "Do you want to proceed?" for finishing that app's MCP sign-in is answered in its
// re-auth step. Turning it on asks first, then the passkey, because it answers a permission prompt
// nobody sees; turning it off asks nothing. The row says when it last answered, as the audit does.
// An app connected on a paired host has it set there, at that host, so its row has no switch.
import { useState } from 'preact/hooks';
import { Btn, usePoll, Confirm, toast, ago } from './ui.jsx';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';

const since = (iso) => { const at = Date.parse(iso || ''); return at ? ago((Date.now() - at) / 1000) : ''; };
const clock = (iso) => {
  const d = new Date(Date.parse(iso || '')); if (Number.isNaN(+d)) return '';
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
};
const used = (tk) => (tk.expired ? t('connect.expired') : tk.last_used ? t('connect.lastUsed', { when: since(tk.last_used) }) : t('connect.neverUsed'));

export function ConnectSettings({ part }) {
  const { data, error, reload } = usePoll(() => part.list(), 15000, [part]);
  const [asking, setAsking] = useState(null);
  const [turning, setTurning] = useState(null);       // the app whose switch is being asked about
  const [want, setWant] = useState({});               // id -> on, from the tap until the list is read back
  const [busy, setBusy] = useState('');
  const flip = async (tk, on) => {
    setBusy(tk.id); setWant(w => ({ ...w, [tk.id]: on }));
    try { await part.approveSignin(tk.id, on); toast(t(on ? 'connect.signinOn' : 'connect.signinOff', { name: tk.name }), 'good'); }
    catch (e) { toast(t('connect.signinFailed', { why: e.message }), 'bad'); }
    setBusy(''); await reload(); setWant(w => { const n = { ...w }; delete n[tk.id]; return n; });
  };
  const clients = data?.clients || [], tokens = data?.tokens || [];
  const setups = clients.filter(c => c.setup);
  return (
    <section class="panel">
      <h2><Icon name="link" /> {t('connect.title')}</h2>
      <p class="muted small">{t('connect.hint')}</p>
      {error ? <p class="err">{t('connect.failed')}</p> : null}
      {data?.offline?.length ? <p class="muted small">{t('connect.offline', { hosts: data.offline.join(', ') })}</p> : null}
      {data && !clients.length ? <p class="muted">{t('connect.noClients')}</p> : null}
      {setups.length ? (
        <div class="connect-clients">
          {setups.map(c => <a class="btn" key={`${c.host_key}/${c.id}`} href={c.setup} rel="noopener noreferrer"
                              {...(/^https?:/.test(c.setup) ? { target: '_blank' } : {})}>{t('connect.connectApp', { name: c.name })}</a>)}
        </div>
      ) : null}
      {data && clients.length && !tokens.length ? <p class="muted">{t('connect.none')}</p> : null}
      {tokens.length ? (
        <div class="rows">
          {tokens.map(tk => (
            <div class="row-item static connect-app-row" key={`${tk.host_key}/${tk.id}`}>
              <div class="connect-app-head">
                <span class="grow">
                  <b>{tk.name} · {tk.session}</b>
                  <small class="muted">{tk.project}{tk.host_key ? ` · ${tk.host}` : ''} · {used(tk)}</small>
                </span>
                <Btn kind="danger sm" onClick={() => setAsking(tk)}>{t('connect.revoke')}</Btn>
              </div>
              {!tk.host_key && !tk.expired ? (
                <label class="set-row connect-signin">
                  <span class="grow">
                    <span>{t('connect.signin')}</span>
                    <small class="muted">{tk.approve_signin?.last
                      ? t('connect.signinLast', { time: clock(tk.approve_signin.last.at), server: tk.approve_signin.last.server })
                      : t('connect.signinHint', { name: tk.name })}</small>
                  </span>
                  <span class="switch"><input type="checkbox" checked={!!(want[tk.id] ?? tk.approve_signin?.on)} disabled={busy === tk.id}
                    onChange={(e) => { const on = e.currentTarget.checked; if (on) { e.currentTarget.checked = false; setTurning(tk); } else flip(tk, false); }} /><i /></span>
                </label>
              ) : tk.approve_signin?.last ? (
                <small class="muted">{t('connect.signinLast', { time: clock(tk.approve_signin.last.at), server: tk.approve_signin.last.server })}</small>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {turning ? (
        <Confirm sheet title={t('connect.signinOnTitle', { name: turning.name })} action={t('connect.signinTurnOn')}
                 body={t('connect.signinOnBody', { name: turning.name })}
                 onClose={() => setTurning(null)}
                 onYes={() => flip(turning, true)} />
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
