// "I have a code" (server/codes.mjs): the way in for a person nobody made a link for. Typed, or in a
// link that carries it, then three cards: the code, what they need before they start, their name
// and a passkey. After that they are signed in, and the space, Connect Claude and the first ghost
// are the same screens everybody has (auth.jsx SettingUp, first-run.jsx).
//
// NOTHING IS SPENT UNTIL THE LAST CARD. So the second one can say plainly that a paid Claude plan is
// needed, and that whoever runs the server could read what is on it: a person who stops there to
// think, or to get a plan, comes back with the same code.
import { useState, useEffect, useRef } from 'preact/hooks';
import { api } from './api.js';
import { Btn, toast } from '../../../../web/ui/ui.jsx';
import { Shell, keepLang } from './auth.jsx';
import { canPasskey, createPasskey, passkeyWords } from './passkey.js';
import { bare, grouped, oddOne, typedCode, CODE_LENGTH } from '../../shared/code.js';
import { t, lang, locale } from './i18n.js';

// Anthropic's own page of plans, in the language of the page.
const PLANS = { en: 'https://claude.com/pricing', es: 'https://claude.com/es/pricing' };
const day = (sec) => new Date(sec * 1000).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });

// The code of a link: in the address's fragment, which no server ever receives, then moved into
// this tab's session storage and out of the address bar at once, as an invite's token is
// (auth.jsx joinToken), so it is not left in the history, a screenshot or a copied address.
const KEY = 'gfw.code';
export const isCode = () => typeof location !== 'undefined' && location.pathname === '/code';
function linkCode() {
  const h = location.hash.replace(/^#/, '');
  if (h && !h.startsWith('/')) {
    let c = h;
    try { c = decodeURIComponent(h); } catch {}
    keep(c.slice(0, 64));
    history.replaceState(null, '', '/code');
    return c.slice(0, 64);
  }
  try { return sessionStorage.getItem(KEY) || ''; } catch { return ''; }
}
function keep(c) { try { if (c) sessionStorage.setItem(KEY, c); else sessionStorage.removeItem(KEY); } catch {} }
export const toCode = () => history.pushState(null, '', '/code');
export function leaveCode() { keep(''); history.replaceState(null, '', '/'); }

// A refusal in words, with its day in the person's own time zone: the server's text has the day as
// the server counts it, which at the edge of a day is another one.
export function codeWords(e) {
  const b = e?.body;
  if (!b?.why) return passkeyWords(e, t);
  return t(`code.no.${b.everybody ? 'busy' : b.why}`, { date: b.until ? day(b.until) : '', n: Math.max(1, Math.ceil((b.wait || 0) / 60)) });
}

export function CodeDoor({ mode, privacy, trial, onDone, onSignIn }) {
  const [typed, setTyped] = useState(linkCode);
  const [at, setAt] = useState('code');            // code, before, name; or back, for somebody who has an account
  const [good, setGood] = useState(null);          // { ticket, until, back, adds }
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const head = useRef(null);
  const can = canPasskey();

  const look = async (what) => {
    const odd = oddOne(what), n = bare(what).length;
    if (odd) return setErr(t('code.odd', { x: odd }));
    if (n !== CODE_LENGTH) return setErr(t('code.short', { n }));
    setErr(''); setBusy(true);
    try {
      const r = await api.codeLook(typedCode(what));
      keep(grouped(typedCode(what)));
      setGood(r); setAt(r.back ? 'back' : 'before');
    } catch (e) { setErr(codeWords(e)); } finally { setBusy(false); }
  };
  // A link brings its code: asked about at once, and the field stays there with what is wrong with it.
  useEffect(() => { if (typed && can) look(typed); }, []);
  // Another code's link opened in this same tab changes only the fragment, which reloads nothing.
  useEffect(() => {
    const again = () => { const h = location.hash.replace(/^#/, ''); if (h && !h.startsWith('/')) location.reload(); };
    addEventListener('hashchange', again);
    return () => removeEventListener('hashchange', again);
  }, []);
  // A new card is said to a reader and scrolled to its top; the first one is where the page opened.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    head.current?.focus({ preventScroll: true });
    head.current?.closest('.auth')?.scrollTo(0, 0);
  }, [at]);

  const make = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const { options } = await api.codeOptions(good.ticket, name.trim());
      const r = await api.codeFinish(good.ticket, name.trim(), await createPasskey(options));
      keepLang();
      leaveCode();
      onDone(r.user);
    } catch (x) {
      setErr(codeWords(x));
      // The server said no to the code itself, not to the passkey: back to where a code is typed.
      if (x?.body?.why) { setGood(null); setAt('code'); }
    } finally { setBusy(false); }
  };

  const back = at === 'back';
  const title = (words) => <h1 ref={head} tabIndex={-1} class="code-h">{words}</h1>;
  // A code for one person who is here already (a lost phone, or a browser beside the app): no name to
  // give and nothing to be told before they start, only what this does to what they had.
  if (back) return (
    <Shell mode={mode} spaces><div class="code-card">
      {title(t('code.back.title', { name: good.back }))}
      <form onSubmit={make} class="stack">
        <p>{t(good.adds ? 'code.back.adds' : 'code.back.lost')}</p>
        <p class="muted small">{t('spaces.join.how')}</p>
        {err ? <p class="err" role="alert">{err}</p> : null}
        <Btn kind="primary" type="submit" disabled={busy}>{busy ? t('spaces.join.busy') : t('spaces.join.btn')}</Btn>
      </form>
    </div></Shell>
  );
  if (at === 'before') return (
    <Shell mode={mode} spaces><div class="code-card">
      {title(t('code.before.title'))}
      <p>{t('code.before.claude')}</p>
      {trial ? <p>{t('code.before.free')}</p> : null}
      <a class="code-out" href={PLANS[lang()] || PLANS.en} target="_blank" rel="noopener noreferrer">{t('code.before.plans')}</a>
      <p>{t('code.before.where')}{privacy ? <> <a href={privacy} target="_blank" rel="noopener noreferrer">{t('code.before.privacy')}</a></> : null}</p>
      <Btn kind="primary" onClick={() => setAt('name')}>{t('code.before.go')}</Btn>
      <p class="muted small">{t('code.before.wait', { date: day(good.until) })}</p>
    </div></Shell>
  );
  if (at === 'name') return (
    <Shell mode={mode} spaces><div class="code-card">
      {title(t('code.name.title'))}
      <form onSubmit={make} class="stack">
        <label class="field"><span>{t('auth.name')}</span><input value={name} onInput={(e) => setName(e.currentTarget.value)} autocomplete="name" maxLength={60} /></label>
        <p class="muted small">{t('code.name.how')}</p>
        <p class="muted small">{t('spaces.join.how')}</p>
        {err ? <p class="err" role="alert">{err}</p> : null}
        <Btn kind="primary" type="submit" disabled={busy || !name.trim()}>{busy ? t('spaces.join.busy') : t('spaces.join.btn')}</Btn>
      </form>
    </div></Shell>
  );
  return (
    <Shell mode={mode} spaces><div class="code-card">
      {title(t('code.title'))}
      {can ? (
        <form onSubmit={(e) => { e.preventDefault(); look(typed); }} class="stack">
          <label class="field"><span>{t('code.field')}</span>
            <input class="code-in" value={typed} onInput={(e) => { setTyped(e.currentTarget.value); setErr(''); }} maxLength={64} aria-describedby="code-how" aria-invalid={err ? 'true' : undefined}
                   autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck={false} enterkeyhint="go" /></label>
          {/* What is wrong takes the hint's place, so the button under it hardly moves. */}
          {err ? <p class="err" role="alert" id="code-how">{err}</p> : <p class="muted small" id="code-how">{t('code.how')}</p>}
          <Btn kind="primary" type="submit" disabled={busy || !bare(typed)}>{busy ? t('code.checking') : t('spaces.first.continue')}</Btn>
        </form>
      ) : <>
        {/* A chat's own browser often has no passkeys. Said before the code is asked for, with a link that still carries it. */}
        <p class="err" role="alert">{t('spaces.passkey.none')}</p>
        <Btn kind="primary" onClick={async () => {
          const c = typedCode(typed);
          try { await navigator.clipboard.writeText(`${location.origin}/code${c ? `#${grouped(c)}` : ''}`); toast(t('users.copied'), 'good'); } catch { toast(t('users.copyFailed'), 'bad'); }
        }}>{t('code.copyLink')}</Btn>
      </>}
      <button type="button" class="link-btn" onClick={onSignIn}>{t('code.have')}</button>
    </div></Shell>
  );
}
