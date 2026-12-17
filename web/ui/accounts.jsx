// web/ui/accounts.jsx — WHICH CLAUDE LOGIN EACH PROFILE IS SPENDING, in the menu under
// the pages (the desk's sidebar, the phone's drawer), and on the menu button when one cannot run.
//
// One line per profile: its active account and that account's 5h and 7d figures, from the
// adapter's optional `usage()` (fleet-serve /api/usage, which is `fleet-accounts list`'s own data,
// lib/accounts.mjs describe()). So every word that names a STATE is the desk's word, carried in the
// payload, not one made up here; only the sentences around them are this app's, in both languages.
// A tap opens every account of every profile, laid out as `list` lays them out. Read only:
// switching stays at the desk. An app whose adapter has no `usage` draws nothing.
//
//   THE HUE IS THE FIXED PALETTE: green while the active account runs on figures read in the last
// six hours, yellow when they are older than that (stale) or the login in use is not a saved one,
// red when it cannot run — out, over the line, needs a login, blocked, or every account exhausted —
// and grey for the experiment switched off, which is said and nothing else.
//   READ GENTLY, on its own clock: the page's other polls run every few seconds and these figures
// only move when a turn lands, so it reads every POLL_MS and once more on a resume — never sooner
// than FLOOR_MS after the read before, so a window clicked in and out of is not a burst.
import { useState, useEffect } from 'preact/hooks';
import { useFleet, useKeptReads } from './adapter.jsx';
import { SkelLine, useRoom } from './skeleton.jsx';
import { Modal } from './ui.jsx';
import { t } from './i18n.js';
import './accounts.css';

const POLL_MS = 45000, FLOOR_MS = 10000, TICK_MS = 5000;
const RED = new Set(['out', 'exhausted', 'needs-login', 'blocked']);

// What all-exhausted did to the workers, by the word /api/usage carries (lib/accounts.mjs WORKERS).
const workers = (x) => t(`acct.workers.${['paused', 'running', 'mixed'].includes(x && x.workers) ? x.workers : 'paused'}`);
const until = (at) => (at ? t('acct.until', { at }) : '');
export const hue = (a) => (RED.has(a.kind) ? 'red' : a.kind === 'stale' ? 'yellow' : a.active ? (a.stale ? 'yellow' : 'green') : 'grey');
// A profile not set up for switching (`single`, lib/accounts.mjs describeSingle) has no active
// account to colour by: its own kind says it — grey while there is no reading, which is not a state.
export const singleHue = (p) => (p.kind === 'exhausted' ? 'red' : p.kind === 'stale' ? 'yellow' : p.kind === 'active' ? 'green' : 'grey');
export function win(w, label, short = false) {
  if (!w) return `${label} —`;
  return short ? `${label} ${w.pct}% (${label === '5h' ? w.left : w.day})` : t('acct.resets', { label, pct: w.pct, at: w.resets_at, read: w.read });
}

// Which account is which (the sheet only): the models a turn on it has run, those it was refused,
// and the rest untried, then how old its newest reading is. Words from lib/accounts.mjs describe().
export function modelsText(a) {
  const m = a.models;
  const parts = !m ? [] : [m.ran.length ? t('acct.models.ran', { list: m.ran.join(', ') }) : t('acct.models.none'),
    m.lacks.length ? t('acct.models.refused', { list: m.lacks.join(', ') }) : '',
    m.untried.length ? t('acct.models.untried', { list: m.untried.join(', ') }) : ''].filter(Boolean);
  if (a.last_read) parts.push(t('acct.lastRead', { when: a.last_read === 'never' ? t('acct.never') : a.last_read }));
  return parts.join(' · ');
}

// The line, as data: [{ profile, text, color }], the profile named only when there are two.
export function usageLines(u) {
  if (!u) return [];
  if (!u.enabled) return [{ profile: '', text: u.off || t('acct.off'), color: 'grey' }];
  const ps = u.profiles || [];
  if (!ps.length) return [{ profile: '', text: t('acct.none'), color: 'grey' }];
  return ps.map((p) => {
    const profile = ps.length > 1 ? p.profile : '';
    if (p.single) {
      if (p.kind === 'none') return { profile, text: '—', color: 'grey' };
      const old = p.kind === 'stale' ? ` · ${t('acct.read', { when: (p.seven_day || p.five_hour || {}).read || t('acct.never') })}` : '';
      return { profile, text: `${win(p.five_hour, '5h', true)} · ${win(p.seven_day, '7d', true)}${old}`, color: singleHue(p) };
    }
    if (p.exhausted) return { profile, text: t('acct.exhausted', { until: until(p.exhausted.until_at), workers: workers(p.exhausted) }), color: 'red' };
    if (p.unsaved) return { profile, text: t('acct.unsaved'), color: 'yellow' };
    const a = (p.accounts || []).find((x) => x.active);
    if (!a) return { profile, text: t('acct.noActive'), color: 'grey' };
    if (a.kind !== 'active') return { profile, text: `${a.name} · ${a.state}`, color: hue(a) };
    const read = a.stale ? ` · ${t('acct.read', { when: (a.seven_day || a.five_hour || {}).read || t('acct.never') })}` : '';
    return { profile, text: `${a.name} · ${win(a.five_hour, '5h', true)} · ${win(a.seven_day, '7d', true)}${read}`, color: hue(a) };
  });
}

// THE LAST ANSWER IS KEPT (adapter.jsx keptReads). The line was above the whole first page then,
// and mounted again on every visit to it: read fresh each time, it was absent for the
// first frames and then pushed the assistant's card and the board down by its own height, every
// time the page was gone back to — measured at 390 wide as the board going from 361 to 579 px.
export function useUsage(fleet) {
  const store = useKeptReads();
  const [u, setKept] = useState(() => (store.get('usage') || {}).data || null);
  const setU = (j) => { store.set('usage', { data: j, at: Date.now() }); setKept(j); };
  useEffect(() => {
    if (!fleet.usage) return undefined;
    let live = true, busy = false, wanted = false, at = 0;
    // Stamped either way, so a daemon that refuses it is asked again in 45s and not in 5.
    const read = () => {
      busy = true; wanted = false;
      Promise.resolve().then(() => fleet.usage()).then((j) => { if (live) setU(j); }, () => { if (live) setKept(k => k || false); })   // refused: no line, and no skeleton left waiting for one
        .finally(() => { busy = false; at = Date.now(); });
    };
    const tick = () => {
      if (busy || document.hidden) return;
      const since = Date.now() - at;
      if (since >= POLL_MS || (wanted && since >= FLOOR_MS)) read();
    };
    // A FLAG, not an earlier stamp: moving the stamp back on each focus let the second of five
    // focuses in a row read the stamp the first had moved, and the line was read 5s after the last.
    const soon = () => { wanted = true; };
    const shown = () => { if (!document.hidden) soon(); };
    read();
    const iv = setInterval(tick, TICK_MS);
    addEventListener('focus', soon);
    document.addEventListener('visibilitychange', shown);
    return () => { live = false; clearInterval(iv); removeEventListener('focus', soon); document.removeEventListener('visibilitychange', shown); };
  }, [fleet]);
  return u;
}

// The words of the warning the menu button carries while the drawer is shut: the first line that cannot run
// (red), or none. A stale figure or an unsaved login is yellow and waits for the drawer.
export function usageAlert(u) {
  const l = usageLines(u).find((x) => x.color === 'red');
  return l ? (l.profile ? `${l.profile}: ${l.text}` : l.text) : null;
}

// `u` is read once by the app (useUsage) and handed here and to the menu button's badge, so the two never
// disagree and the daemon is asked once.
export function AccountsLine({ u }) {
  const fleet = useFleet();
  const [open, setOpen] = useState(false);
  const lines = usageLines(u);
  const waiting = u === null && !!fleet.usage;
  const room = useRoom('usage', waiting, !lines.length);
  // Never read yet: the height it had last time is held for it (skeleton.jsx useRoom), or one
  // line's on a device that has never drawn it, so what is under it is placed once.
  if (waiting) return <div class="usage" ref={room.ref} style={room.style}><div class="u-line"><SkelLine w="16em" /></div></div>;
  if (!lines.length) return null;
  const kids = lines.map((l, i) => (
    <div key={i} class={`u-line u-${l.color}`}>
      {l.profile ? <span class="u-prof">{l.profile}</span> : null}<span class="u-text">{l.text}</span>
    </div>
  ));
  // Off is a sentence with nothing behind it, so it is not a control.
  if (!u.enabled) return <div class="usage" ref={room.ref}>{kids}</div>;
  return (
    <>
      <button type="button" class="usage" ref={room.ref} aria-haspopup="dialog" title={t('acct.open')} onClick={() => setOpen(true)}>{kids}</button>
      {open ? <AccountsDialog u={u} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function AccountsDialog({ u, onClose }) {
  const ps = u.profiles || [];
  return (
    <Modal title={t('acct.title')} onClose={onClose}>
      <div class="modal-body usage-list">
        <p>{t('acct.threshold', { pct: u.threshold })}</p>
        {!ps.length ? <p>{t('acct.noProfile')}</p> : null}
        {ps.map((p) => (
          <section key={p.profile}>
            <h3 class="u-prof">{p.profile}{p.unsaved ? t('acct.profUnsaved')
              : p.exhausted ? t('acct.profExhausted', { until: until(p.exhausted.until_at), workers: workers(p.exhausted) }) : ''}</h3>
            {p.single ? <>
              <p>{t('acct.single')}</p>
              <div class={`u-acct u-one u-${singleHue(p)}`}>
                <div class="u-win">{win(p.five_hour, '5h')}</div>
                <div class="u-win">{win(p.seven_day, '7d')}</div>
              </div>
            </> : !(p.accounts || []).length ? <p>{t('acct.noAccounts')}</p> : <>
              {p.accounts.length < 2 ? <p>{t('acct.one')}</p> : null}
              {p.pin ? <p class="u-pin">{t(p.pin.away ? 'acct.pinAway' : 'acct.pin', { account: p.pin.account })}</p> : null}
              {p.accounts.map((a) => (
                <div key={a.name} class={`u-acct u-${hue(a)}`}>
                  <div class="u-head"><span class="u-name">{a.active ? '* ' : ''}{a.name}</span>
                    <span class="u-state">{a.state}{a.active && a.state !== 'active' ? t('acct.activeTag') : ''}</span></div>
                  <div class="u-win">{win(a.five_hour, '5h')}</div>
                  <div class="u-win">{win(a.seven_day, '7d')}</div>
                  <div class="u-win u-models">{modelsText(a)}</div>
                  {a.fix ? <p class="u-fix">{a.fix}</p> : null}
                </div>
              ))}
            </>}
          </section>
        ))}
        <p class="muted">{t('acct.readOnly')}</p>
      </div>
    </Modal>
  );
}
