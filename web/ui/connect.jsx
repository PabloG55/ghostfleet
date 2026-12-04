// Settings' "Connected apps" (docs/CONNECT.md): the apps registered on this machine and its paired
// ones, a button that starts each app's own setup pointed at this server, and one row per token an
// app holds — which app, which session, when it was last used — with Revoke. Never a token: the
// server keeps only hashes, and this list is the same one `fleet-connect tokens` prints.
//   Revoking asks first, in a sheet on a phone and a dialog at a desk, because it signs the app
// out and the only way back is to connect it again.
import { useState } from 'preact/hooks';
import { Btn, usePoll, Confirm, toast, ago } from './ui.jsx';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';

const since = (iso) => { const at = Date.parse(iso || ''); return at ? ago((Date.now() - at) / 1000) : ''; };
const used = (tk) => (tk.expired ? t('connect.expired') : tk.last_used ? t('connect.lastUsed', { when: since(tk.last_used) }) : t('connect.neverUsed'));

export function ConnectSettings({ part }) {
  const { data, error, reload } = usePoll(() => part.list(), 15000, [part]);
  const [asking, setAsking] = useState(null);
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
              <span class="grow">
                <b>{tk.name} · {tk.session}</b>
                <small class="muted">{tk.project}{tk.host_key ? ` · ${tk.host}` : ''} · {used(tk)}</small>
              </span>
              <Btn kind="danger sm" onClick={() => setAsking(tk)}>{t('connect.revoke')}</Btn>
            </div>
          ))}
        </div>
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
