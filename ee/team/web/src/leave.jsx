// Deleting one's own account and everything in one's space: from Settings, and at /delete, an address
// that works without the phone app and before the space is up. Both stores ask it of an app that lets
// people sign up, and Google also asks for a page outside the app that says how.
//
// It is said to be done when it is done, and not before: the server answers only once the space is
// gone (server/people.mjs leave), and until then the sheet stays and says that it is working.
import { useEffect, useState } from 'preact/hooks';
import { api } from './api.js';
import { Btn, Modal } from '../../../../web/ui/ui.jsx';
import { Shell } from './auth.jsx';
import { getPasskey, passkeyWords } from './passkey.js';
import { t } from './i18n.js';

export const isLeave = () => typeof location !== 'undefined' && location.pathname === '/delete';
export function leaveLeave() { history.replaceState(null, '', '/'); }

function Sheet({ onDone, onClose }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setErr(''); setBusy(true);
    try {
      const { options } = await api.deleteOptions();
      await api.deleteMe(await getPasskey(options));
      onDone();
    } catch (e) { setErr(passkeyWords(e, t)); setBusy(false); }
  };
  return (
    <Modal sheet title={t('leave.sure')} onClose={busy ? () => {} : onClose}>
      <div class="modal-body stack">
        <p>{t('leave.all')}</p>
        <p class="muted small">{t('leave.asks')}</p>
        {err ? <p class="err" role="alert">{t('leave.stays', { why: err })}</p> : null}
      </div>
      <footer class="confirm-foot">
        <Btn onClick={onClose} disabled={busy}>{t('common.cancel')}</Btn>
        <Btn kind="danger" onClick={go} disabled={busy}>{busy ? t('leave.busy') : t('leave.yes')}</Btn>
      </footer>
    </Modal>
  );
}

export function LeavePanel({ onDone }) {
  const [ask, setAsk] = useState(false);
  return (
    <section class="panel leave">
      <h2>{t('leave.title')}</h2>
      <p class="muted">{t('leave.say')}</p>
      <p><Btn kind="danger" onClick={() => setAsk(true)}>{t('leave.btn')}</Btn></p>
      {ask ? <Sheet onDone={onDone} onClose={() => setAsk(false)} /> : null}
    </section>
  );
}

// `user`: signed in, so it can be done here. Without one the page says the three ways there are.
export function LeavePage({ mode, user, contact, app, onSignIn, onDone, onBack }) {
  const [ask, setAsk] = useState(false);
  return (
    <Shell mode={mode} spaces><div class="code-card leave-page">
      <h1>{t('leave.page')}</h1>
      <p>{t('leave.all')}</p>
      {user ? <>
        <p class="muted small">{t('leave.who', { name: user.name })}</p>
        <Btn kind="danger" onClick={() => setAsk(true)}>{t('leave.btn')}</Btn>
        <button type="button" class="link-btn" onClick={onBack}>{t('leave.back')}</button>
        {ask ? <Sheet onDone={onDone} onClose={() => setAsk(false)} /> : null}
      </> : <>
        <h2>{t('leave.how')}</h2>
        <ul class="leave-ways">
          {app ? <li>{t('leave.how.app')}</li> : null}
          <li>{t('leave.how.here')}</li>
          <li>{contact ? <>{t('leave.how.write')} <a href={contact}>{contact.replace(/^(mailto:|https:\/\/)/, '')}</a></> : t('leave.how.ask')}</li>
        </ul>
        <Btn kind="primary" onClick={onSignIn}>{t('spaces.signin.btn')}</Btn>
      </>}
    </div></Shell>
  );
}

// What the pages kept in this browser goes too: a message begun and not sent is in here and nowhere
// else, on a computer that may be somebody else's. The language stays, for this very page. Done once
// this is on the screen, because a page that closes writes its drafts down as it goes.
function emptied() {
  for (const at of ['localStorage', 'sessionStorage']) try {
    for (const k of Object.keys(window[at])) if (k !== 'gfw.lang') window[at].removeItem(k);
  } catch {}
}

export function Left({ mode, app }) {
  useEffect(emptied, []);
  return (
    <Shell mode={mode} spaces><div class="code-card" role="status">
      <h1>{t('leave.done')}</h1>
      <p>{t('leave.doneSay')}</p>
      {app ? <p class="muted">{t('leave.doneApp')}</p> : null}
    </div></Shell>
  );
}
