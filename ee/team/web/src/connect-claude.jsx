// Settings → Claude account, in spaces mode: the person's own Claude subscription, signed in
// inside their space (ee/ghosts-team/space/login.mjs) without a terminal. The sheet walks the
// states that file reports: starting, waiting-code, checking, connected, failed.
//
// THE CODE the sign-in page shows is the one secret on this screen. It lives in the input until
// Connect is pressed, is taken out of it in the same handler, goes up once in a request body, and
// is not kept anywhere on this side: no state after the send, no storage, no toast that repeats it.
import { useState, useEffect, useRef } from 'preact/hooks';
import { api } from './api.js';
import { Btn, Modal } from '../../../../web/ui/ui.jsx';
import { t } from './i18n.js';

const HOST = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
const safe = (url) => /^https:\/\//.test(url || '');

export function ConnectClaude({ onClose, onConnected }) {
  const [v, setV] = useState({ state: 'starting' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const gen = useRef(0);
  const start = async () => {
    const my = ++gen.current;
    setErr(''); setV({ state: 'starting' });
    try { const r = await api.claudeStart(); if (my === gen.current) setV(r); }
    catch (e) { if (my === gen.current) setV({ state: 'failed', error: e.message }); }
  };
  useEffect(() => { start(); return () => { gen.current++; }; }, []);
  // While Claude is starting or checking, ask again: once a second, then every 1.5 s for the check.
  useEffect(() => {
    if (v.state !== 'starting' && v.state !== 'checking') return undefined;
    const my = gen.current;
    const id = setTimeout(async () => {
      try { const r = await api.claudeStatus(); if (my === gen.current) setV(r.state === 'idle' ? { state: v.state } : r); } catch {}
    }, v.state === 'checking' ? 1500 : 1000);
    return () => clearTimeout(id);
  }, [v]);
  useEffect(() => { if (v.state === 'connected') onConnected?.(v.account || null); }, [v.state]);
  const send = async (e) => {
    e.preventDefault();
    let c = code.trim();
    setCode(''); setErr(''); setBusy(true);
    try { const r = await api.claudeCode(c); c = ''; if (r.error && r.state === 'waiting-code') setErr(r.error); setV(r.error && r.state === 'waiting-code' ? { ...r, error: undefined } : r); }
    catch (x) { c = ''; setErr(x.message); }
    finally { setBusy(false); }
  };
  const s = v.state;
  return (
    <Modal sheet title={t('spaces.cc.title')} onClose={onClose}>
      <div class="modal-body stack cc" aria-live="polite">
        {s === 'starting' ? <><p class="muted">{t('spaces.cc.starting')}</p><div class="space-up" role="progressbar" aria-label={t('spaces.cc.starting')}><i /></div></> : null}
        {s === 'waiting-code' ? (
          <ol class="cc-steps">
            <li>
              <p>{t('spaces.cc.step1')}</p>
              {safe(v.url) ? <a class="btn primary" href={v.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{t('spaces.cc.open')}</a> : null}
              {safe(v.url) ? <small class="muted">{t('spaces.cc.opens', { host: HOST(v.url) })}</small> : null}
            </li>
            <li>
              <p>{t('spaces.cc.step2')}</p>
              <form class="row wrap" onSubmit={send}>
                <input class="grow mono" value={code} onInput={(e) => setCode(e.currentTarget.value)} aria-label={t('spaces.cc.code')} placeholder={t('spaces.cc.code')}
                       autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false} enterkeyhint="go" />
                <Btn kind="primary" type="submit" disabled={busy || !code.trim()}>{busy ? t('common.wait') : t('spaces.cc.send')}</Btn>
              </form>
              {err ? <p class="err" role="alert">{err}</p> : null}
            </li>
          </ol>
        ) : null}
        {s === 'checking' ? <><p class="muted">{t('spaces.cc.checking')}</p><div class="space-up" role="progressbar" aria-label={t('spaces.cc.checking')}><i /></div></> : null}
        {s === 'connected' ? <p class="ok">{t('spaces.cc.done', { account: v.account || '' })}</p> : null}
        {s === 'failed' ? <><p>{t('spaces.cc.failed')}</p>{v.error ? <p class="err" role="alert">{v.error}</p> : null}</> : null}
      </div>
      {s === 'connected' ? <footer><Btn kind="primary" onClick={onClose}>{t('common.done')}</Btn></footer> : null}
      {s === 'failed' ? <footer><Btn onClick={onClose}>{t('common.cancel')}</Btn><Btn kind="primary" onClick={start}>{t('spaces.cc.again')}</Btn></footer> : null}
    </Modal>
  );
}

// The Settings panel: whether the person's space has a Claude account, and the way to connect one.
// With the company's API key in use there is nothing to connect, and it says so instead.
export function ClaudeAccount() {
  const [ai, setAi] = useState(null);
  const [st, setSt] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    api.mySpace().then(r => setAi(r.ai || 'own')).catch(() => setAi('own'));
    api.claudeStatus().then(setSt).catch(() => setSt({ state: 'idle' }));
  }, []);
  const on = st?.state === 'connected';
  return (
    <section class="panel">
      <h2>{t('spaces.claude.title')}</h2>
      {ai === 'company-key' ? <p class="muted">{t('spaces.claude.company')}</p>
        : !st ? <p class="muted">{t('common.loading')}</p>
        : (
          <div class="row wrap">
            <span class="grow">{on
              ? <><span class="pill sm c-green">{t('spaces.claude.on')}</span> {st.account ? <span class="muted">{t('spaces.claude.as', { account: st.account })}</span> : null}</>
              : <span class="muted">{t('spaces.claude.off')}</span>}</span>
            <Btn kind={on ? '' : 'primary'} onClick={() => setOpen(true)}>{on ? t('spaces.claude.again') : t('spaces.claude.connect')}</Btn>
          </div>
        )}
      {open ? <ConnectClaude onClose={() => setOpen(false)} onConnected={(account) => setSt({ state: 'connected', account })} /> : null}
    </section>
  );
}
