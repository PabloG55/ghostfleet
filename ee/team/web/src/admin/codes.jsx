// Administration → Users, the codes (server/codes.mjs): make one, hand it over, see who came in with
// it, turn it off. For whoever the code is given to; a link for one named person is Invite
// (people.jsx). Made on a phone as often as at a desk, so handing it over is the phone's own Share
// where there is one.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { Btn, Modal, Confirm, toast } from '../../../../../web/ui/ui.jsx';
import { t, locale } from '../i18n.js';

const day = (sec) => new Date(sec * 1000).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
const DAYS = [1, 7, 30];

export function NewCode({ onDone, onClose }) {
  const [label, setLabel] = useState('');
  const [people, setPeople] = useState('1');
  const [days, setDays] = useState(7);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { onDone(await api.admin.makeCode({ label: label.trim(), people: Number(people), days })); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <Modal sheet title={t('code.new')} onClose={onClose}>
      <form class="modal-body stack" onSubmit={submit}>
        <label class="field"><span>{t('code.new.label')}</span><input value={label} onInput={(e) => setLabel(e.currentTarget.value)} autoFocus placeholder={t('code.new.labelPh')} maxLength={60} />
          <small class="muted">{t('code.new.labelWhy')}</small></label>
        <label class="field"><span>{t('code.new.people')}</span><input class="code-n" type="number" inputmode="numeric" min="1" max="100" step="1" value={people} onInput={(e) => setPeople(e.currentTarget.value)} /></label>
        <div class="field"><span>{t('code.new.days')}</span>
          <div class="seg sm" role="radiogroup" aria-label={t('code.new.days')}>
            {DAYS.map(n => <button key={n} type="button" role="radio" aria-checked={days === n} class={days === n ? 'on' : ''} onClick={() => setDays(n)}>{t('code.new.day', { n })}</button>)}
          </div></div>
        {err ? <p class="err" role="alert">{err}</p> : null}
        <footer>
          <Btn onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn kind="primary" type="submit" disabled={busy || !label.trim() || !people}>{busy ? t('common.creating') : t('code.new')}</Btn>
        </footer>
      </form>
    </Modal>
  );
}

// Shown once: the server keeps only a hash. Copy and Share hand over the same words, the code and a
// link that already carries it, because one of the two reads it aloud and the other taps.
export function ShownCode({ made, code, link, onClose }) {
  const text = t('code.shown.text', { code, link });
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const copy = async () => { try { await navigator.clipboard.writeText(text); toast(t('code.shown.copied'), 'good'); } catch { toast(t('users.copyFailed'), 'bad'); } };
  // Closing the phone's sheet without choosing is not a failure.
  const share = async () => { try { await navigator.share({ text }); } catch (e) { if (e?.name !== 'AbortError') copy(); } };
  return (
    <Modal sheet title={t('code.shown.title', { label: made.label })} onClose={onClose}>
      <div class="modal-body stack">
        <code class="temp-pw code-big">{code}</code>
        <p>{made.person ? t('code.shown.person', { name: made.label, date: day(made.expires) }) : t('code.shown.for', { n: made.max, date: day(made.expires) })}</p>
        <p class="muted small">{t('code.shown.why')}</p>
      </div>
      <footer>
        <Btn onClick={onClose}>{t('common.done')}</Btn>
        <Btn kind={canShare ? '' : 'primary'} onClick={copy}>{t('code.shown.copy')}</Btn>
        {canShare ? <Btn kind="primary" onClick={share}>{t('code.shown.share')}</Btn> : null}
      </footer>
    </Modal>
  );
}

// How many more people fit, when there is a limit at all, and whether the open codes promise more.
function Room({ room, list }) {
  if (!room || room.left === null) return null;
  const open = list.filter(c => c.state === 'open').reduce((n, c) => n + c.max - c.used, 0);
  if (!room.left) return <p class="warn small" role="status">{t('codes.noRoom')}</p>;
  return <p class="muted small">{t('codes.room', { n: room.left })}{open > room.left ? <> <span class="warn">{t('codes.over', { n: open })}</span></> : null}</p>;
}

export function Codes({ list, room, onChanged }) {
  const [off, setOff] = useState(null);
  if (!list.length) return null;
  return (
    <section class="panel codes">
      <h2>{t('codes.title')}</h2>
      <Room room={room} list={list} />
      <div class="rows">
        {list.map(c => (
          <div class={`row-item static code-row${c.state === 'open' ? '' : ' off'}`} key={c.id}>
            <span class="grow"><b>{c.label}</b>
              <small class="muted">{t('codes.in', { n: c.used, max: c.max })}{c.state === 'open' ? ` · ${t('codes.until', { date: day(c.expires) })}` : ''}</small>
              {c.people.length ? <small class="muted">{t('codes.who', { names: c.people.join(', ') })}</small> : null}</span>
            {c.state === 'open' ? <Btn kind="ghost" onClick={() => setOff(c)} aria-label={t('codes.offTitle', { label: c.label })}>{t('codes.off')}</Btn>
              : <span class="pill sm c-grey">{t(`codes.state.${c.state}`)}</span>}
          </div>
        ))}
      </div>
      {off ? <Confirm sheet danger title={t('codes.offTitle', { label: off.label })} action={t('codes.off')} body={<p>{t('codes.offBody')}</p>}
        onYes={async () => { try { await api.admin.codeOff(off.id); toast(t('codes.offDone', { label: off.label }), 'good'); onChanged(); } catch (x) { toast(x.message, 'bad'); } }}
        onClose={() => setOff(null)} /> : null}
    </section>
  );
}
