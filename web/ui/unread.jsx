// A READ THAT FAILED, ON THE PAGE IT WAS FOR: what could not be read and why (why.js), and a way to ask again. The
// page asks again by itself too; the button is for who will not wait, and is off while its own try is out.
import { useState } from 'preact/hooks';
import { Btn } from './ui.jsx';
import { t } from './i18n.js';

export function Unread({ say, retry }) {
  const [busy, setBusy] = useState(false);
  if (!say) return null;
  const again = async () => { setBusy(true); try { await retry(); } finally { setBusy(false); } };
  return <div class="unread"><p class="err" role="alert">{say}</p>
    {retry ? <Btn kind="sm" disabled={busy} aria-busy={busy ? 'true' : undefined} onClick={again}>{t('phone.retry')}</Btn> : null}</div>;
}
