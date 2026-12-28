// SIGN IN TO CLAUDE, without a terminal. Every ghost runs on Claude, and a new machine's Claude has
// no account: the first ghost said "Needs sign-in", and the only way on was /login typed into a
// shell. This is that sign-in as three steps in a sheet, in the words of what to do:
//   1 Open Claude — its sign-in page, which leaves this app; 2 Copy the code it shows; 3 Paste it
//   here. The code is finished through the account sign-in's own verb (fleet_account_login_finish),
//   so it meets the same fresh passkey it does on the Sign-ins screen, and nothing else.
// The machine side is lib/ghosts.mjs (openSignin, claudeAccount, keep): the sign-in runs in a Claude
// of its own, and once Claude reads signed in the keeper starts every ghost that was waiting again,
// by itself — nobody presses Start a second time.
//
// RAISED TWICE, BOTH AS A SHEET: by a ghost that needs it (ghosts.jsx, its Sign in button), and once
// by itself on a device where Claude reads NOT signed in (ClaudeSigninHost), before anything else on
// the page. Later puts it off; the ghost goes on saying it needs a sign-in until one is done.
// Signed in, or unknown (no daemon route, the demo), it never opens by itself.
//
// AGAIN, OVER A SIGN-IN THAT IS THERE. One that ran out is still "signed in" to Claude until something uses it, and a
// person may want another account. So where the sheet says that Claude is signed in already it offers Sign in again: the same
// three steps, begun by that tap alone and with a passkey. How it ended is then what the sign-in itself says (`renewed`,
// lib/ghosts.mjs claudeView), since "signed in" was true before it began and is after a code that was refused.
import { useState, useEffect, useRef } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { Btn, Modal, useStill } from './ui.jsx';
import { Icon } from './icon.jsx';
import { t } from './i18n.js';
import './claude-signin.css';

// ── the store: which sheet is open, if any ─────────────────────────────────────────────────────
// open: null, or { name, ran } (raised by that ghost; `ran`, its sign-in ran out) or { first: true } (raised by itself).
const S = { open: null };
const subs = new Set();
const set = (o) => { Object.assign(S, o); for (const f of subs) f(); };
export const claudeSignin = {
  get: () => S,
  subscribe(f) { subs.add(f); return () => { subs.delete(f); }; },
  open(o = {}) { set({ open: { ...o } }); },
  close() { set({ open: null }); },
};
function useStore() {
  const [, bump] = useState(0);
  useEffect(() => claudeSignin.subscribe(() => bump(n => n + 1)), []);
  return S;
}
// ONCE PER DEVICE: shown by itself once, however it was closed; never again here after that.
const OFFERED = 'gf.claudeSignin.offered';
const offered = () => { try { return localStorage.getItem(OFFERED) === '1'; } catch { return true; } };
const markOffered = () => { try { localStorage.setItem(OFFERED, '1'); } catch {} };

// ── the numbered steps, drawn the same in the sheet and on a Sign-ins card ────────────────────
// A step is a numbered square, a check once done; the current one is the accent, filled, and the
// rest wait dim. Every step's body is there from the start, so nothing below moves as one
// becomes the next.
export function SigninSteps({ items, at, H = 'h3' }) {
  const mark = (i) => (i < at ? 'done' : i === at ? 'now' : 'todo');
  return (
    <ol class="cs-steps">
      {items.map((it, i) => (
        <li key={i} class={mark(i)} aria-current={mark(i) === 'now' ? 'step' : undefined}>
          <span class="cs-dot" aria-hidden="true">{mark(i) === 'done' ? <Icon name="check" /> : i + 1}</span>
          <div class="cs-step">
            <H>{it.title}{mark(i) === 'done' ? <span class="sr"> · {t('claudeSignin.stepDone')}</span> : null}</H>
            {it.body}
          </div>
        </li>
      ))}
    </ol>
  );
}
// Only an https page goes behind Open; anything else draws the step without its link.
const safeUrl = (u) => (/^https:\/\//.test(String(u || '')) ? u : null);
// WHY IT DID NOT OPEN, in the person's words. Every refusal of the sign-in says which it is
// (lib/ghosts.mjs openSignin, `reason`): one line each, and the generic one for anything else,
// a daemon from before the reasons included. What Claude was showing stays in the refusal's text
// and its audit row, for whoever reads those: it is no line for the person.
const FAILED = { 'no-start': 'claudeSignin.failedStart', 'other-screen': 'claudeSignin.failedScreen',
  elsewhere: 'claudeSignin.failedElsewhere', slow: 'claudeSignin.failedSlow' };

// ── the sheet ──────────────────────────────────────────────────────────────────────────────────
// state: 'starting' (Claude coming up for the sign-in), 'code' (its page to open, the code to
// paste), 'sending', 'checking' (the code is in; waiting for Claude to read signed in), 'done',
// 'failed'. One primary at a time: Open until it is opened, then Finish, then Done.
//   'offer': a ghost's sign-in ran out, and Claude still counts it as one. Nothing is done and nothing has begun, so its one
// primary is Sign in again, where the page to open will be: with the sentence that says why, on a small screen as well.
//   `first`: IT OPENED BY ITSELF, and is offered only this once. A tap that was meant for the page closed it as it
// slid up, unread, and it never came back. So Later, the cross and a press beside it wait as any answer does (ui.jsx
// useStill), until it is signed in. One the person opened closes at the first tap, and Esc closes either at once.
const ACCOUNT_POLL = 4000;
const CALLED_OFF = new Set(['NotAllowedError', 'AbortError', 'NotReady']);
export function ClaudeSigninSheet({ name = null, ran = false, first = false, onClose }) {
  const fleet = useFleet(), input = useRef(null);
  const [st, setSt] = useState('starting');
  const [rec, setRec] = useState(null);
  const [opened, setOpened] = useState(false);
  const [typed, setTyped] = useState(false);
  const [why, setWhy] = useState('');
  const [already, setAlready] = useState(false);
  const live = useRef(true);
  const over = useRef(false), base = useRef(null);  // made again, and what `renewed` was as it opened: null until that is known
  const signed = (a) => (over.current ? base.current !== null && !!a?.renewed && a.renewed !== base.current : a?.signedIn === true);
  const there = () => { setAlready(true); setSt(ran ? 'offer' : 'done'); };
  // A CLOSED SHEET LETS ITS START GO. The start can take up to SIGNIN_WAIT on the machine (45 s), and
  // a request still out when the phone's connection drops is one the relay page asks the machine
  // about, waiting for its answer (web/relay/src/loader.js recheck; the machine answers once the run
  // has finished). Put off with Later, the start stayed out for the rest of those 45 s, so a message
  // sent meanwhile and caught by a drop showed "Checking whether … got it" until the sign-in nobody
  // was looking at had finished too. Aborted, it is let go: the machine finishes it all the same, and
  // the next sheet joins it (openSignin, one at a time) or starts again.
  const going = useRef(null);
  useEffect(() => () => { live.current = false; going.current?.abort(); if (input.current) input.current.value = ''; }, []);
  const begin = async (again = false) => {
    over.current = again; base.current = null;
    setSt('starting'); setWhy(''); setOpened(false); setTyped(false); setRec(null); setAlready(false);
    if (input.current) input.current.value = '';
    going.current?.abort();
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    going.current = ctl;
    try {
      const r = await fleet.openClaudeSignin({ ...(again ? { again } : {}), ...(ctl ? { signal: ctl.signal } : {}) });
      if (!live.current) return;
      if (r && r.signedIn) { there(); return; }
      if (!r || !safeUrl(r.url) || !r.id) throw new Error('no sign-in');
      base.current = r.renewed ?? null;
      setRec(r); setSt('code');
    } catch (e) {
      // The passkey called off: nothing began, and it is where it was.
      if (live.current && again && CALLED_OFF.has(e?.name)) { there(); return; }
      if (live.current) { setWhy(t(FAILED[e?.json?.reason] || 'claudeSignin.failedOpen')); setSt('failed'); } }
  };
  useEffect(() => { begin(); }, []);
  // SIGNED IN SOMEWHERE ELSE. Claude opens a browser of its own as its sign-in starts (measured: its
  // opener is called once for each one), and where that browser is the person's, signing in there
  // finishes Claude's sign-in with no code at all, while this sheet goes on showing a code to paste,
  // or a failure. So while it waits for a code or shows a failure it keeps asking, and says done
  // once Claude reads signed in.
  useEffect(() => {
    if ((st !== 'code' && st !== 'failed') || !fleet.claudeAccount) return undefined;
    let on = true;
    (async () => {
      while (on) {
        await new Promise(res => setTimeout(res, ACCOUNT_POLL));
        if (!on) return;
        let a = null;
        try { a = await fleet.claudeAccount(); } catch { a = null; }
        if (on && live.current && signed(a)) { setSt('done'); return; }
      }
    })();
    return () => { on = false; };
  }, [st]);
  // Signed in as Claude itself says (true, false, or null where nothing here can say). An accepted
  // code is read again for a while, since Claude exchanges it after it is typed; a refused one is
  // read once, for the finish that landed as its pane was ended, and says so at once otherwise.
  const confirm = async (tries) => {
    let a = null;
    for (let i = 0; i < tries && live.current; i++) {
      if (i) await new Promise(res => setTimeout(res, 1500));
      try { a = await fleet.claudeAccount(); } catch { a = null; }
      if (signed(a)) return true;
      if (!over.current && a && a.signedIn == null) return null;
    }
    return false;
  };
  const finish = async (e) => {
    e.preventDefault();
    // The DOM alone owns a pasted code. Read and cleared BEFORE the first await: no state, history
    // entry, error, toast or log may ever receive it (sign-ins.jsx SignInCard, the same rule).
    let secret = input.current?.value || '';
    if (input.current) input.current.value = '';
    setTyped(false);
    if (!secret.trim() || !rec) return;
    setSt('sending');
    let ok = false;
    try { ok = (await fleet.finishAccountLogin(rec.project, rec.id, secret.trim())).ok === true; }
    catch { ok = false; }
    finally { secret = ''; }
    if (!live.current) return;
    setSt('checking');
    const signed = await confirm(ok ? 20 : 1);
    if (!live.current) return;
    if (signed === true || (signed === null && ok)) { setSt('done'); return; }
    setWhy(ok ? t('claudeSignin.failedCheck') : t('claudeSignin.failedCode'));
    setSt('failed');
  };
  const done = st === 'done', offer = st === 'offer';
  const still = useStill(first && !done ? 'offer' : null), wait = first && !done ? still : null;
  const at = done ? 3 : st === 'checking' || st === 'sending' ? 2 : st === 'code' && (opened || typed) ? 2 : 0;
  const url = rec && safeUrl(rec.url);
  const status = st === 'starting' ? t('claudeSignin.starting')
    : st === 'sending' || st === 'checking' ? t('claudeSignin.checking')
    : done ? (already ? t('claudeSignin.already') : name ? t('claudeSignin.doneGhost', { name }) : t('claudeSignin.doneAll'))
    : st === 'failed' ? why
    // Signed in with a plain `claude` on a Mac, which the ghosts' Claude does not read (otherSignin,
    // lib/ghosts.mjs plainClaudeSignedIn): why it asks again, where nothing else is said.
    : st === 'code' && rec?.otherSignin ? t('claudeSignin.ownSignin') : '';
  const items = [
    { title: t('claudeSignin.step1'), body: <>
      <p class="muted">{t('claudeSignin.step1Say')}</p>
      <div class="cs-act">
        {offer ? <Btn kind="primary" onClick={() => begin(true)}>{t('claudeSignin.renew')}</Btn> : url && !done ? (
          <a class={`btn${at === 0 ? ' primary' : ''}`} href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
             onClick={() => setOpened(true)} onAuxClick={() => setOpened(true)}>{opened ? t('claudeSignin.openAgain') : t('claudeSignin.open')}</a>
        ) : <button type="button" class={`btn${at === 0 && !done && st !== 'failed' ? ' primary' : ''}`} disabled>{t('claudeSignin.open')}</button>}
      </div>
    </> },
    { title: t('claudeSignin.step2'), body: <p class="muted">{t('claudeSignin.step2Say')}</p> },
    { title: t('claudeSignin.step3'), body: (
      <form class="cs-act cs-paste" onSubmit={finish}>
        <input ref={input} type="password" class="mono" aria-label={t('claudeSignin.code')} placeholder={t('claudeSignin.code')}
               autoComplete="off" autoCapitalize="off" autoCorrect="off" spellcheck={false} enterkeyhint="go"
               disabled={st !== 'code'} onInput={(e) => setTyped(!!e.currentTarget.value)} />
        <Btn kind={at === 2 && st === 'code' ? 'primary' : ''} type="submit" disabled={st !== 'code' || !typed}
             aria-busy={st === 'sending' ? 'true' : undefined}>{t('claudeSignin.finish')}</Btn>
      </form>
    ) },
  ];
  return (
    <Modal sheet title={t('claudeSignin.title')} at={still.at} wait={wait} onClose={onClose}>
      <div class="modal-body cs">
        <p>{ran ? t('claudeSignin.ran') : name ? t('claudeSignin.leadGhost', { name }) : t('claudeSignin.leadFirst')}</p>
        <p class="muted small">{t('claudeSignin.plan')}</p>
        <SigninSteps items={items} at={at} />
        <p class={`cs-status${st === 'failed' ? ' err' : done ? ' cs-ok' : ' muted'}`} role="status" aria-live="polite">
          {st === 'starting' || st === 'checking' || st === 'sending' ? <span class="cs-wait" aria-hidden="true"><i /></span> : null}{status}
        </p>
        <footer>
          {done ? <>
            {already ? <Btn onClick={() => begin(true)}>{t('claudeSignin.renew')}</Btn> : null}
            <Btn kind="primary" onClick={onClose}>{t('claudeSignin.doneBtn')}</Btn>
          </> : <>
            <Btn aria-disabled={wait && !wait.still ? 'true' : undefined} onClick={() => { if (!wait || wait.take()) onClose(); }}>{t('claudeSignin.later')}</Btn>
            {st === 'failed' ? <Btn kind="primary" onClick={() => begin(over.current)}>{t('claudeSignin.again')}</Btn> : null}
          </>}
        </footer>
      </div>
    </Modal>
  );
}

// ── mounted once at the app's root (app.jsx): the sheet, and the first open ────────────────────
// Only an adapter that can say whether Claude is signed in has this (the solo app's); the Team's
// first run does its own.
export function ClaudeSigninHost() {
  const fleet = useFleet(), s = useStore();
  useEffect(() => {
    if (!fleet.claudeAccount || offered()) return undefined;
    let on = true;
    fleet.claudeAccount().then((a) => {
      if (!on || !a || a.signedIn !== false || offered() || S.open) return;
      claudeSignin.open({ first: true });
    }).catch(() => {});
    return () => { on = false; };
  }, []);
  // WRITTEN DOWN ONCE IT IS ON THE SCREEN, and not on the way there: written first, an app closed or loaded
  // again in between, or one that cannot open this sheet, had offered what nobody saw, and never did again.
  const up = !!s.open && !!fleet.openClaudeSignin, first = up && !!s.open.first;
  useEffect(() => { if (first) markOffered(); }, [first]);
  if (!up) return null;
  return <ClaudeSigninSheet name={s.open.name || null} ran={!!s.open.ran} first={first} onClose={() => claudeSignin.close()} />;
}
