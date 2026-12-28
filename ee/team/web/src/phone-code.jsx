// Settings → the phone app, for somebody who came in by a browser: a code for their own phone (server
// codes.mjs own). The app takes it where it takes any code, "I have no computer", and opens the same
// space. Fifteen minutes, once, and shown here until the sheet is closed.
import { useState } from 'preact/hooks';
import { api } from './api.js';
import { Btn, Modal, toast } from '../../../../web/ui/ui.jsx';
import { t, locale } from './i18n.js';

const hour = (sec) => new Date(sec * 1000).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });

export function PhoneApp() {
  const [made, setMade] = useState(null);
  const [busy, setBusy] = useState(false);
  const get = async () => {
    setBusy(true);
    try { setMade(await api.appCode()); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <section class="panel">
      <h2>{t('myapp.title')}</h2>
      <p class="muted">{t('myapp.say')}</p>
      <p><Btn onClick={get} disabled={busy}>{busy ? t('common.creating') : t('myapp.btn')}</Btn></p>
      {made ? (
        <Modal sheet title={t('myapp.sheet')} onClose={() => setMade(null)}>
          <div class="modal-body stack">
            <code class="temp-pw code-big">{made.code}</code>
            <p>{t('myapp.how')}</p>
            <p class="muted small">{t('myapp.until', { hour: hour(made.until) })}</p>
          </div>
          <footer><Btn kind="primary" onClick={() => setMade(null)}>{t('common.done')}</Btn></footer>
        </Modal>
      ) : null}
    </section>
  );
}
