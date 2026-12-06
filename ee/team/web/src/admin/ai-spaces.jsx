// Administration → AI account, in spaces mode: which Claude account the ghosts in everyone's space
// use (each person's own, connected in their Settings, or the company's API key), the key itself,
// and a monthly token cap per person. The key goes in once and never comes back: the server keeps
// it encrypted (server/company-key.mjs) and answers only its last four characters. It is never
// handed to a space either; what a space would use is the gateway's business, not this page's.
//
// NOT YET: the metering gateway, which would hand the key's use to spaces and enforce the caps, is
// not in this release (`gateway: false` from the server, which also refuses the choice with a 409).
// So the company card cannot be picked and says so, and the caps say they are saved, not applied.
// Saving the key and the caps works now, for when it lands.
import { useState, useEffect } from 'preact/hooks';
import { api } from '../api.js';
import { Btn, Modal, Confirm, toast } from '../../../../../web/ui/ui.jsx';
import { Avatar } from '../avatar.jsx';
import { t, locale } from '../i18n.js';
import { fmtTokens } from './usage.jsx';
import './ai.css';

// The server's mode names, and the words each is drawn with (spaces.ai.<word>.name/pays/how).
const MODES = { own: 'own', 'company-key': 'company' };
const said = (m, f) => t(`spaces.ai.${MODES[m]}.${f}`);
const when = (sec) => new Date(sec * 1000).toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function KeySheet({ replacing, onSave, onClose }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    const k = key; setKey('');
    if (await onSave(k)) onClose();
    setBusy(false);
  };
  return (
    <Modal sheet title={replacing ? t('spaces.ai.replaceTitle') : t('spaces.ai.add')} onClose={onClose}>
      <form class="modal-body stack" onSubmit={submit}>
        <label class="field"><span>{t('spaces.ai.key')}</span>
          <input type="password" autocomplete="off" spellcheck={false} autoFocus placeholder={t('spaces.ai.paste')}
                 value={key} onInput={(e) => setKey(e.currentTarget.value)} /></label>
        <p class="muted small">{t('spaces.ai.never')}</p>
        <footer>
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={busy || !key.trim()}>{busy ? t('common.saving') : t('common.save')}</Btn>
        </footer>
      </form>
    </Modal>
  );
}

// Millions of tokens a month, as Usage's cap editor takes them; empty is no cap. Only the monthly
// cap: the space's usage is counted in UTC days, and a month is what a company budgets.
function CapSheet({ u, onSaved, onClose }) {
  const [v, setV] = useState(u.cap ? String(u.cap / 1e6) : '');
  const [busy, setBusy] = useState(false);
  const n = v.trim() === '' ? null : Number(v.replace(',', '.'));
  const bad = n !== null && !(n > 0 && n < 1e6);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await api.setTokenCap(u.id, null, n === null ? null : Math.round(n * 1e6)); toast(t('spaces.cap.saved', { name: u.name }), 'good'); onSaved(); onClose(); }
    catch (x) { toast(x.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <Modal sheet title={t('spaces.cap.title', { name: u.name })} onClose={onClose}>
      <form class="modal-body stack" onSubmit={submit}>
        <label class="field"><span>{t('spaces.cap.field')}</span>
          <input inputMode="decimal" value={v} onInput={(e) => setV(e.currentTarget.value)} autoFocus placeholder={t('spaces.cap.none')} /></label>
        {u.tokensMonth != null ? <p class="muted small">{t('spaces.cap.used', { n: fmtTokens(u.tokensMonth) })}</p> : null}
        <p class="muted small">{t('spaces.cap.notYet')}</p>
        <footer>
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={busy || bad}>{busy ? t('common.saving') : t('common.save')}</Btn>
        </footer>
      </form>
    </Modal>
  );
}

export function AiSpaces() {
  const [v, setV] = useState(null);
  const [people, setPeople] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState(null);
  const loadPeople = () => api.admin.people().then(r => setPeople(r.people)).catch(() => setPeople([]));
  useEffect(() => { api.admin.companyKey().then(setV).catch(e => setErr(e.message)); loadPeople(); }, []);
  const act = async (b, ok) => {
    setBusy(true);
    try { setV(await api.admin.companyKeyAct(b)); if (ok) toast(ok, 'good'); return true; }
    catch (e) { toast(e.message, 'bad'); return false; }
    finally { setBusy(false); }
  };
  if (err) return <p class="err pad">{err}</p>;
  if (!v) return <p class="muted pad">{t('common.loading')}</p>;
  const who = (id) => people?.find(p => p.id === id)?.name || id;
  const keyOk = v.key.set && !v.key.error;
  return (
    <>
      <section class="panel">
        <h2>{t('spaces.ai.which')}</h2>
        <p class="muted">{t('spaces.ai.whichSub')}</p>
        <div class="ai-modes" role="radiogroup" aria-label={t('spaces.ai.which')}>
          {Object.keys(MODES).map(m => {
            const notYet = m === 'company-key' && !v.gateway;
            const on = v.mode === m && !notYet;
            return (
              <button key={m} type="button" role="radio" aria-checked={on} disabled={busy || notYet || (m === 'company-key' && !keyOk)}
                      aria-describedby={notYet ? 'ai-not-yet' : undefined}
                      class={`ai-mode${on ? ' on' : ''}`}
                      onClick={() => m !== v.mode && act({ action: 'mode', mode: m }, t('spaces.ai.modeSet', { mode: said(m, 'name') }))}>
                <b>{said(m, 'name')}</b>
                <span><small>{t('spaces.ai.pays')}</small> {said(m, 'pays')}</span>
                <span><small>{t('spaces.ai.how')}</small> {said(m, 'how')}</span>
                {notYet ? <em class="ai-not-yet"><span class="pill sm c-grey">{t('spaces.ai.notYet')}</span><span id="ai-not-yet" class="muted small">{t('spaces.ai.needsGateway')}</span></em> : null}
                {on ? <em class="ai-on">● {t('ai.inUse')}</em> : null}
              </button>
            );
          })}
        </div>
      </section>

      <section class="panel">
        <h2>{t('spaces.ai.key')}</h2>
        {!v.available ? <p class="muted">{t('spaces.ai.noKeyFile')}</p>
          : v.key.error ? <p class="err">{t('spaces.ai.keyError', { why: v.key.error })}</p>
          : v.key.set ? <p>{t('spaces.ai.saved')} <code>{v.key.hint}</code>{v.key.by ? <span class="muted small"> · {t('spaces.ai.byOn', { who: who(v.key.by), when: when(v.key.at) })}</span> : null}</p>
          : <p class="muted">{t('spaces.ai.noKey')}</p>}
        {v.available ? (
          <div class="row wrap">
            <Btn kind={v.key.set ? '' : 'primary'} disabled={busy} onClick={() => setSheet({ key: true })}>{v.key.set ? t('spaces.ai.replace') : t('spaces.ai.add')}</Btn>
            {v.key.set ? <Btn kind="danger" disabled={busy} onClick={() => setSheet({ remove: true })}>{t('spaces.ai.remove')}</Btn> : null}
          </div>
        ) : null}
        <p class="muted small">{t('spaces.ai.never')}</p>
      </section>

      <section class="panel">
        <h2>{t('spaces.ai.caps')}</h2>
        <p class="muted small">{t('spaces.ai.capsSub')}</p>
        {!people ? <p class="muted">{t('common.loading')}</p> : (
          <div class="rows">
            {people.filter(u => u.state !== 'deactivated').map(u => (
              <button type="button" class="row-item" key={u.id} aria-label={t('spaces.cap.open', { name: u.name })} onClick={() => setSheet({ cap: u })}>
                <Avatar user={u} /> <b class="grow ellipsis">{u.name}</b>
                <span class="mono small">{u.cap ? t('spaces.cap.per', { n: fmtTokens(u.cap) }) : <span class="muted">{t('spaces.cap.none')}</span>}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {sheet?.key ? <KeySheet replacing={v.key.set} onClose={() => setSheet(null)} onSave={(key) => act({ action: 'set', key }, t('spaces.ai.stored'))} /> : null}
      {sheet?.remove ? <Confirm sheet danger title={t('spaces.ai.removeTitle')} action={t('spaces.ai.remove')}
        body={<p>{v.key.hint ? <><code>{v.key.hint}</code>. </> : null}{t('spaces.ai.removeBody')}</p>}
        onYes={() => act({ action: 'clear' }, t('spaces.ai.removed'))} onClose={() => setSheet(null)} /> : null}
      {sheet?.cap ? <CapSheet u={sheet.cap} onSaved={loadPeople} onClose={() => setSheet(null)} /> : null}
    </>
  );
}
