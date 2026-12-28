// The person's own Claude subscription, signed in inside their space (ee/ghosts-team/space/login.mjs)
// without a terminal, in spaces mode. ONE FLOW, drawn in two places: Settings → Claude account
// (ConnectClaude, a sheet), and the first-run stepper's second step (first-run.jsx). Both run
// claudeLogin() over the states that file reports (starting, waiting-code, checking, connected,
// failed), and both draw them with ClaudeSteps as three steps: open Claude's sign-in, paste the
// code, connected.
//
// THE CODE the sign-in page shows is the one secret on this screen. It lives in the input until
// Connect is pressed, is taken out of it in the same handler, goes up once in a request body, and
// is not kept anywhere on this side: no state after the send, no storage, no toast that repeats it.
// claudeLogin() is handed it as an argument and keeps nothing of it.
import { useState, useEffect, useRef } from 'preact/hooks';
import { api } from './api.js';
import { Btn, Modal } from '../../../../web/ui/ui.jsx';
import { Icon } from '../../../../web/ui/icon.jsx';
import { t } from './i18n.js';

const HOST = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
const safe = (url) => /^https:\/\//.test(url || '');
// Said on the window whenever a sign-in here ends connected, for what waits on it: New ghost
// (first-run.jsx) and the Settings panel's line.
export const CLAUDE_EVENT = 'gfw-claude-connected';

// THE FLOW, WITH NO SCREEN: what the sheet and the stepper both run, and what the suite drives
// against the real relay (ee/team/test/connect-claude.test.mjs), so a change here is a change to
// what that row runs. `emit` is handed every new view. While Claude is starting or checking it
// asks again, once a second, then every 1.5 s for the check; a read that fails is asked again
// rather than leaving the wait standing still. A newer start() retires an older one's answers.
export function claudeLogin(api, emit, { every = 1000, checkEvery = 1500 } = {}) {
  let gen = 0, timer = 0;
  let v = { state: 'starting', url: null, account: null, error: '', codeError: '', busy: false };
  const put = (o) => { v = { ...v, ...o }; emit(v); };
  const take = (r, my) => {
    put({ state: r.state, url: r.url || null, account: r.account || null, error: r.error || '' });
    clearTimeout(timer);
    if (v.state !== 'starting' && v.state !== 'checking') return;
    timer = setTimeout(async () => {
      let next = null;
      try { next = await api.claudeStatus(); } catch {}
      if (my !== gen) return;
      take(!next || next.state === 'idle' ? v : next, my);
    }, v.state === 'checking' ? checkEvery : every);
  };
  return {
    get: () => v,
    async start() {
      const my = ++gen;
      clearTimeout(timer);
      put({ state: 'starting', url: null, account: null, error: '', codeError: '', busy: false });
      let r;
      try { r = await api.claudeStart(); } catch (e) { r = { state: 'failed', error: e.message }; }
      if (my === gen) take(r, my);
    },
    async send(code) {
      const my = gen;
      put({ busy: true, codeError: '' });
      let r;
      try { r = await api.claudeCode(code); }
      catch (e) { if (my === gen) put({ busy: false, codeError: e.message }); return; }
      finally { code = ''; }
      if (my !== gen) return;
      // A code Claude's prompt would not take: said under the input, and the step stays open.
      const wrong = !!r.error && r.state === 'waiting-code';
      put({ busy: false, codeError: wrong ? r.error : '' });
      take(wrong ? { ...r, error: '' } : r, my);
    },
    stop() { gen++; clearTimeout(timer); },
  };
}

// When a sign-in on this page last ended well (ClaudeAccount below). Noted as the answer comes in, and not in an effect:
// those run after the page is drawn, and a sheet that was closed by then never ran it.
let signedAt = 0;
function useClaudeLogin(onConnected) {
  const flow = useRef(null);
  const [v, setV] = useState(null);
  if (!flow.current) flow.current = claudeLogin(api, (now) => { if (now.state === 'connected') signedAt = Date.now(); setV(now); });
  useEffect(() => { flow.current.start(); return () => flow.current.stop(); }, []);
  const view = v || flow.current.get();
  useEffect(() => {
    if (view.state !== 'connected') return;
    onConnected?.(view.account);
    dispatchEvent(new CustomEvent(CLAUDE_EVENT, { detail: { account: view.account } }));
  }, [view.state]);
  return [view, flow.current];
}

// A step's mark: its number, or a check once it is done. What it is is said in words too.
export function StepDot({ n, mark, cls }) {
  return <span class={cls} aria-hidden="true">{mark === 'done' ? <Icon name="check" /> : n}</span>;
}

// The flow as its three steps, one primary at a time: Open while the sign-in page has not been
// opened, Connect once it has (or a code is in), then `done` (Done in Settings, Continue in the
// stepper); Start again when it failed, under what to do next. `cancel` is the sheet's way out.
export function ClaudeSteps({ done, cancel = null, onConnected }) {
  const [v, flow] = useClaudeLogin(onConnected);
  const [code, setCode] = useState('');
  const [opened, setOpened] = useState(false);
  useEffect(() => { if (v.state === 'starting') setOpened(false); }, [v.state]);
  const send = (e) => {
    e.preventDefault();
    let c = code.trim();
    setCode('');
    flow.send(c);
    c = '';
  };
  const s = v.state;
  if (s === 'failed') {
    return (
      <div class="cc">
        <div class="cc-failed" role="alert">
          <p><b>{t('spaces.cc.failed')}</b></p>
          {v.error ? <p class="err">{v.error}</p> : null}
          <p class="muted">{t('spaces.cc.next')}</p>
        </div>
        <footer>{cancel ? <Btn onClick={cancel.onClick}>{cancel.label}</Btn> : null}<Btn kind="primary" onClick={() => flow.start()}>{t('spaces.cc.again')}</Btn></footer>
      </div>
    );
  }
  const typed = !!code.trim();
  // Which step is current: 0 open the sign-in, 1 paste the code, 2 connected; 3 once all are done.
  const at = s === 'starting' ? 0 : s === 'waiting-code' ? (opened || typed ? 1 : 0) : s === 'checking' ? 2 : 3;
  const mark = (i) => (i < at ? 'done' : i === at ? 'now' : 'todo');
  const item = (i, title, body) => (
    <li class={mark(i)} aria-current={mark(i) === 'now' ? 'step' : undefined}>
      <StepDot n={i + 1} mark={mark(i)} cls="cc-dot" />
      <div class="cc-step">
        <h3>{title}{mark(i) === 'done' ? <span class="sr"> · {t('spaces.first.done')}</span> : null}</h3>
        {body}
      </div>
    </li>
  );
  const wait = (words) => <><p class="muted">{words}</p><div class="space-up" role="progressbar" aria-label={words}><i /></div></>;
  return (
    <div class="cc" aria-live="polite">
      <ol class="cc-steps">
        {item(0, t('spaces.cc.open'), s === 'starting' ? wait(t('spaces.cc.starting')) : <>
          <p class="muted">{t('spaces.cc.step1')}</p>
          {s === 'waiting-code' && safe(v.url) ? (
            <div class="row wrap cc-open">
              <a class={`btn${at === 0 ? ' primary' : ''}`} href={v.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
                 onClick={() => setOpened(true)} onAuxClick={() => setOpened(true)}>
                {opened ? t('spaces.cc.opened') : t('spaces.cc.open')}
              </a>
              <small class="muted">{t('spaces.cc.opens', { host: HOST(v.url) })}</small>
            </div>
          ) : null}
        </>)}
        {item(1, t('spaces.cc.pasteTitle'), <>
          <p class="muted">{t('spaces.cc.step2')}</p>
          {s === 'waiting-code' ? (
            <form class="row wrap" onSubmit={send}>
              <input class="grow mono" value={code} onInput={(e) => setCode(e.currentTarget.value)} aria-label={t('spaces.cc.code')} placeholder={t('spaces.cc.code')}
                     autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false} enterkeyhint="go" />
              <Btn kind={at === 1 ? 'primary' : ''} type="submit" disabled={v.busy || !typed}>{v.busy ? t('common.wait') : t('spaces.cc.send')}</Btn>
            </form>
          ) : null}
          {v.codeError ? <p class="err" role="alert">{v.codeError}</p> : null}
        </>)}
        {item(2, s === 'connected' && v.account ? t('spaces.cc.done', { account: v.account }) : t('spaces.cc.doneTitle'),
          s === 'checking' ? wait(t('spaces.cc.checking')) : null)}
      </ol>
      {s === 'connected' ? <footer><Btn kind="primary" onClick={done.onClick}>{done.label}</Btn></footer> : null}
    </div>
  );
}

// Settings → Claude account's sheet: the same steps, to connect for the first time or again.
export function ConnectClaude({ onClose, onConnected }) {
  return (
    <Modal sheet title={t('spaces.cc.title')} onClose={onClose}>
      <div class="modal-body">
        <ClaudeSteps onConnected={onConnected} done={{ label: t('common.done'), onClick: onClose }} cancel={{ label: t('common.cancel'), onClick: onClose }} />
      </div>
    </Modal>
  );
}

// The Settings panel: whether the person's space has a Claude account, and the way to connect one.
// With the company's API key in use there is nothing to connect, and it says so instead.
//   A SIGN-IN THAT RAN OUT is signed in for Claude until somebody uses it, and after that it is as if
// there had never been one. The ghost whose turn ended on it knows (`signin.ran`), so its word goes first.
//   After a new sign-in that word is an old one, for as long as it takes to start each of those ghosts again: one
// every few seconds. Somebody who has just signed in here must not read that it ran out, and do it once more. So for
// CATCH_UP this page believes itself, and while the two say different things it asks again.
const isIn = (s) => s?.state === 'connected' || s?.signedIn === true;
const CATCH_UP = 2 * 60e3, ASK_AGAIN = 4000;
export function ClaudeAccount() {
  const [ai, setAi] = useState(null);
  const [st, setSt] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { api.mySpace().then(r => setAi(r.ai || 'own')).catch(() => setAi('own')); }, []);
  // Not under the sheet: what it is told is newer than an answer that was asked for before it opened.
  useEffect(() => {
    if (open) return;
    let timer = 0, live = true;
    const read = async () => {
      const [s, g] = await Promise.all([api.claudeStatus().catch(() => ({ state: 'idle' })), api.ghosts().catch(() => null)]);
      if (!live) return;
      const ran = !!g?.ghosts?.some((x) => x.signin?.ran === true), signed = isIn(s);
      setSt({ ...s, ranOut: ran && !(signed && Date.now() - signedAt < CATCH_UP) });
      if (ran && signed) timer = setTimeout(read, ASK_AGAIN);
    };
    read();
    return () => { live = false; clearTimeout(timer); };
  }, [open]);
  const on = isIn(st) && !st.ranOut;
  return (
    <section class="panel">
      <h2>{t('spaces.claude.title')}</h2>
      {ai === 'company-key' ? <p class="muted">{t('spaces.claude.company')}</p>
        : !st ? <p class="muted">{t('common.loading')}</p>
        : (
          <div class="row wrap">
            <span class="grow">{on
              ? <><span class="pill sm c-green">{t('spaces.claude.on')}</span> {st.account ? <span class="muted">{t('spaces.claude.as', { account: st.account })}</span> : null}</>
              : st.ranOut ? <><span class="pill sm c-yellow">{t('spaces.claude.ran')}</span> <span class="muted">{t('spaces.claude.ranSay')}</span></>
              : <span class="muted">{t('spaces.claude.off')}</span>}</span>
            <Btn kind={on ? '' : 'primary'} onClick={() => setOpen(true)}>{t(on ? 'spaces.claude.again' : st.ranOut ? 'spaces.claude.ranBtn' : 'spaces.claude.connect')}</Btn>
          </div>
        )}
      {open ? <ConnectClaude onClose={() => setOpen(false)} onConnected={(account) => setSt({ state: 'connected', account })} /> : null}
    </section>
  );
}
