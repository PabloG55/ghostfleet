// Values live only in this input and the answer call. Never send through act(), which audits
// arguments, or keep them in usePoll/useKeptReads, storage, a toast or a chat draft.
import { useState, useRef, useEffect } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { Modal, Btn, usePoll, Confirm, toast, useStill } from './ui.jsx';
import { useLateRead, LateLine } from './late-read.jsx';
import { Skeleton } from './skeleton.jsx';
import { t, locale } from './i18n.js';

// CLOSING THE SHEET IS A DECLINE, so its ✕, Esc and a tap anywhere beside it are answers as much as the
// button is, and none is taken from a request that has just come up (`wait`, ui.jsx useStill): it opens by
// itself, and with its dark over the whole page the next tap on anything told the session no. What is typed
// does not wait: a Save with nothing in the box sends nothing.
function SecretAnswer({ row, part, wait, onDone }) {
  const input = useRef(null);
  const working = useRef(false);
  const [show, setShow] = useState(false), [busy, setBusy] = useState(''), [error, setError] = useState('');
  useEffect(() => { const field = input.current; return () => { if (field) field.value = ''; }; }, []);
  const finish = async (decline) => {
    if (working.current || (decline && !wait.take())) return;
    const value = decline ? undefined : input.current?.value;
    if (!decline && !value) { setError('required'); input.current?.focus(); return; }
    working.current = true;
    setBusy(decline ? 'decline' : 'save'); setError('');
    setShow(false);
    try { await part.answer({ id: row.id, ...(row.host_key ? { host: row.host_key } : {}), ...(decline ? { decline: true } : { value }) }); if (input.current) input.current.value = ''; onDone(); }
    catch { setError('failed'); }
    finally { working.current = false; setBusy(''); }
  };
  const notReady = wait.still ? undefined : 'true';
  return <div class="secret-request"><Modal sheet title={t('secrets.request')} at={wait.at} notReady={notReady} onClose={() => finish(true)}>
    <form class="secret-form" onSubmit={e => { e.preventDefault(); finish(false); }} autoComplete="off" aria-busy={!!busy}>
      <div class="secret-body">
        <div><code class="secret-name">{row.name}</code><p class="secret-meta">{t('secrets.asker', { session: row.sock ? `${row.sock}/${row.session}` : row.session })}{row.host_key ? ` · ${row.host}` : ''}</p></div>
        <p class="secret-why">{row.why}</p>
        <div class="secret-field">
          <label class="secret-label" for="fleet-secret-value">{t('secrets.value')}</label>
          <div class="row secret-input">
            <input ref={input} id="fleet-secret-value" type={show ? 'text' : 'password'} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={16384} disabled={!!busy} aria-invalid={!!error} aria-describedby="secret-scope secret-feedback" />
            <Btn type="button" kind="ghost" onClick={() => setShow(!show)} disabled={!!busy} aria-pressed={show}>{t(show ? 'secrets.hide' : 'secrets.show')}</Btn>
          </div>
        </div>
        <p id="secret-scope" class="muted small">{t(row.host_key ? 'secrets.scopeHost' : 'secrets.scope', { host: row.host })}</p>
        <p id="secret-feedback" class={`secret-feedback${error ? ' err' : ''}`} role="status">{error ? t(`secrets.${error}`) : ''}</p>
      </div>
      <footer class="row">
        <Btn type="button" kind="ghost secret-decline" onClick={() => finish(true)} disabled={!!busy} aria-disabled={notReady}>{t(busy === 'decline' ? 'secrets.declining' : 'secrets.decline')}</Btn>
        <Btn type="submit" kind="primary" disabled={!!busy}>{t(busy === 'save' ? 'secrets.saving' : 'common.save')}</Btn>
      </footer>
    </form>
  </Modal></div>;
}
function Requests({ part }) {
  const { data, reload } = usePoll(() => part.list(), 5000, [part]);
  const [done, setDone] = useState([]);
  const key = r => `${r.host_key || ''}/${r.id}`;
  const row = data?.pending?.find(r => !done.includes(key(r)) && r.expires > Date.now());
  // Counted here, which stays, and not in the sheet, which is a new one for each request.
  const wait = useStill(row ? key(row) : null);
  return row ? <SecretAnswer key={key(row)} row={row} part={part} wait={wait} onDone={() => { setDone(a => [...a, key(row)]); reload(); }} /> : null;
}
export function SecretRequests() {
  const part = useFleet().secrets;
  return part ? <Requests part={part} /> : null;
}
// `plain` (Ghosts-only, views.jsx Settings): "Keys", by a name a person can read, and when each was
// saved; who asked and on which machine are the fleet's words, not theirs.
const readable = (name) => { const w = name.replace(/_+/g, ' ').toLowerCase(); return w.charAt(0).toUpperCase() + w.slice(1); };
// The day, in the reader's own order ("Dec 3", "3 dic"), and the year only when it is not this one:
// the second it was saved at is a log's detail, not a person's.
const savedOn = (at) => {
  const d = new Date(at);
  return d.toLocaleDateString(locale(), { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};
export function SecretSettings({ part, plain = false, late = false }) {
  const { data, error, reload } = usePoll(() => part.list(), 5000, [part], { key: 'set.secrets' });
  const wait = useLateRead(!!data || !!error, late);
  const n = data?.secrets?.length || 0;
  const [forget, setForget] = useState(null);
  const shown = (r) => (plain ? readable(r.name) : r.name);
  return <section class="panel" data-reading={wait.reading}>
    <h2>{t(plain ? 'secrets.keys' : 'secrets.title')}</h2>
    {/* The list's failure borrows the scope line's space (skin.css): it comes and goes with the 5 s
        poll, across a restart of the server for one, and as a line of its own it pushed every row. */}
    <div class={`secret-intro${error ? ' unloaded' : ''}`}>
      <p class="muted small">{t(plain ? 'secrets.keysScope' : 'secrets.scope')}</p>
      <p class="err small" role="status">{error && !wait.folded ? t(plain ? 'secrets.keysUnloaded' : 'secrets.unloaded') : ''}</p>
    </div>
    {wait.folded ? <LateLine answered={!!data || !!error} failed={!data && !!error} onShow={data && !n ? null : wait.show}
        say={n ? t(plain ? 'late.keys' : 'late.secrets', { n }) : t(plain ? 'late.noKeys' : 'late.noSecrets')} /> : <>
    {!data && !error ? <Skeleton shape="rows" n={1} /> : null}
    {data && !data.secrets?.length ? <p class="muted">{t(plain ? 'secrets.keysEmpty' : 'secrets.empty')}</p> : null}
    {(data?.secrets || []).map(r => <div class="row secret-row" key={`${r.host_key || ''}/${r.store || ''}/${r.name}`}>
      <div class="grow"><b class="secret-name">{shown(r)}</b><p class="muted small secret-why">{plain
        ? t('secrets.keySaved', { when: savedOn(r.at) })
        : <>{t('secrets.asker', { session: r.sock ? `${r.sock}/${r.session}` : r.session })}{r.host_key ? ` · ${r.host}` : ''} · {new Date(r.at).toLocaleString(locale())}</>}</p></div>
      <Btn kind="danger" onClick={() => setForget(r)}>{t('secrets.forget')}</Btn>
    </div>)}
    </>}
    {forget ? <Confirm title={t('secrets.forgetTitle', { name: shown(forget) })} body={t(plain ? 'secrets.keyForgetHint' : 'secrets.forgetHint')} action={t('secrets.forget')} danger onClose={() => setForget(null)} onYes={async () => {
      try { await part.forget(forget.name, forget.host_key, forget.store); setForget(null); reload(); } catch { toast(t(plain ? 'secrets.keyForgetFailed' : 'secrets.forgetFailed'), 'bad'); }
    }} /> : null}
  </section>;
}
