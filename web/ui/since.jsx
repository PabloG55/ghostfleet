// web/ui/since.jsx — SINCE YOU LEFT: the one card the first page opens on after an absence.
//
// The server decides whether this is a return (lib/since-you-left.mjs: nothing typed on the web
// surface for the away threshold) and answers the card for the time away, once — asking again
// in the same minute answers nothing, because the first ask recorded the card as shown. So this
// asks when the page appears and when it comes back on screen (an installed app brought back from
// the switcher is a resume, not a load), keeps what it was given until it is dismissed, and
// draws nothing otherwise. An adapter without `since` (the team app) draws nothing at all.
//   Each line is one thing, and a link to where it lives: a session's chat, the waiting list, a PR.
// The lines' words are the server's; the head is put together here from the counts, so it is in
// the page's language.
import { useState, useEffect } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { t } from './i18n.js';

const span = (s) => (s < 5400 ? `${Math.max(1, Math.round(s / 60))}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`);
const MARK = { waiting: '!', blocked: '×', merged: '⇡', finished: '✓' };

export function SinceYouLeft() {
  const fleet = useFleet();
  const has = typeof fleet.since === 'function';
  const [card, setCard] = useState(null);
  useEffect(() => {
    if (!has) return undefined;
    let live = true;
    const ask = () => { if (!document.hidden) fleet.since().then(c => { if (live && c) setCard(c); }, () => {}); };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => { live = false; document.removeEventListener('visibilitychange', ask); };
  }, [has]);
  if (!card) return null;
  const c = card.counts || {};
  const parts = ['waiting', 'blocked', 'merged', 'finished'].filter(k => c[k]).map(k => t(`since.${k}`, { n: c[k] }));
  return (
    <section class="since-card" aria-label={t('since.title')}>
      <header class="since-head">
        <h2>{t('since.title')} <small class="muted">{t('since.ago', { span: span(Math.max(0, (card.at || 0) - (card.since || 0))) })}</small></h2>
        <button type="button" class="icon-btn since-x" aria-label={t('since.dismiss')} title={t('since.dismiss')} onClick={() => setCard(null)}>×</button>
      </header>
      <p class="since-counts">{parts.length ? parts.join(' · ') : t('since.nothing')}</p>
      {card.lines && card.lines.length ? <ul class="since-lines">
        {card.lines.map((l, i) => (
          <li key={i} class={`since-${l.kind}`}>
            <span class="since-mark" aria-hidden="true">{MARK[l.kind] || '·'}</span>
            {l.href
              ? <a href={l.href} {...(/^https?:/.test(l.href) ? { target: '_blank', rel: 'noopener' } : {})} onClick={() => setCard(null)}>{l.text}</a>
              : <span>{l.text}</span>}
          </li>))}
        {card.more > 0 ? <li class="since-more muted">{t('since.more', { n: card.more })}</li> : null}
      </ul> : null}
    </section>
  );
}
