import { createContext } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState, useCallback } from 'preact/hooks';
// The phone client's own web/md.js, not a copy: one renderer for a message wherever it is read.
import { render as renderMd } from '../md.js';
import { colorOf } from './lights.js';
import { PIXELS } from './sprite.js';
import { Led } from './fleet.jsx';
import { Icon } from './icon.jsx';
import { t, locale, worded } from './i18n.js';
import { typingIn } from './keys.js';
import { useKeptReads } from './adapter.jsx';
import { leaveFrom } from './motion.js';

// The nine statuses, with the TUI's own glyphs (bin/fleet-grid.mjs's STATUS table) and words a
// person reads without a legend. Plus the two the cards carry as flags. The colour is the
// status light's (lights.js), so a pill, a LED and a boat never disagree. Where the TUI's glyph
// is one a phone draws as an emoji, the status names a pixel icon instead.
export const STATUS = {
  'need-you':  { glyph: '●' },
  working:     { glyph: '◆' },
  ready:       { glyph: '✓' },
  parked:      { icon: 'pause' },
  idle:        { glyph: '·' },
  starting:    { glyph: '…' },
  limit:       { icon: 'hourglass' },
  interrupted: { glyph: '◐' },
  unknown:     { glyph: '?' },
  asleep:      { icon: 'moon' },
  lost:        { glyph: '✕' },
};
worded(STATUS, 'status', ['label', 'hint']);
for (const [k, v] of Object.entries(STATUS)) v.color = colorOf(k);
export const statusOf = (c) => (c.lost ? 'lost' : c.asleep ? 'asleep' : c.status) || 'unknown';

// A status's mark, where a legend or a list shows the shape beside the colour.
export function StatusMark({ status }) {
  const s = STATUS[status] || STATUS.unknown;
  return s.icon ? <Icon name={s.icon} /> : s.glyph;
}

export function StatusPill({ status, small }) {
  const s = STATUS[status] || STATUS.unknown;
  return <span class={`pill c-${s.color}${small ? ' sm' : ''}`} title={s.hint}><Led state={status} size={small ? 7 : 8} hidden /> {s.label}</span>;
}

export function Btn({ kind = '', icon, children, ...rest }) {
  return <button type="button" class={`btn ${kind}`} {...rest}>{icon ? <Icon name={icon} /> : null}{children}</button>;
}

// A composer's Send: the same square as the attach and voice buttons beside it (ui.css .cbtn),
// so the row is a box and its controls. A word would make it the one control in the row whose
// width is its text's: "Send" was 61 x 33 beside two 46 x 46 buttons, "Uploading…" wider still,
// and the box beside it gave up the difference mid-message. Its name is the label a reader hears.
export function SendBtn({ busy = false, ...rest }) {
  const name = busy ? t('sess.uploadingBtn') : t('common.send');
  return (
    <button type="submit" class="cbtn send" aria-label={name} title={name} aria-busy={busy ? 'true' : undefined} {...rest}>
      <Icon name={busy ? 'hourglass' : 'send'} size={24} />
    </button>
  );
}

// The app icon, drawn from its own pixels so it stays crisp at any size: the ghost ship on
// its dark tile, with a faint glow because it is a ghost.
export function Logo({ size = 28 }) {
  return (
    <span class="logo" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="-4 -10 40 36" width={size} height={size} shape-rendering="crispEdges">
        {PIXELS.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />)}
      </svg>
    </span>
  );
}

export function ago(sec) {
  if (sec == null) return '';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return t('ago.now');
  const m = Math.round(s / 60);
  if (m < 60) return t('ago.min', { n: m });
  const h = Math.round(m / 60);
  if (h < 24) return t('ago.h', { n: h });
  return t('ago.d', { n: Math.round(h / 24) });
}
export const sinceTs = (ts) => (ts ? ago(Date.now() / 1000 - ts) : '');
export const clock = (ts) => new Date(ts * 1000).toLocaleString(locale(), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

// Re-run `fn` every `ms` while mounted, and right away when `deps` change. Errors are kept,
// not thrown, so a flaky poll shows a line instead of blanking the screen.
//   A TICK THAT FINDS ITS LAST READ STILL OUT SKIPS. An interval does not wait for an answer, so a
// server slower than the period had a second read started behind the first, then a third — the
// backlog that came back as a burst of 429s, measured at 399 reads in under three minutes from one
// phone. An explicit reload() still asks.
//   A HIDDEN PAGE ASKS NOTHING, AND ASKS ONCE WHEN IT COMES BACK. The tick already skipped while
// the page was hidden, but it did not catch up: a phone brought back from the app switcher went
// on showing what it had when it was put away until the interval next came round, up to a whole
// period later (15 s on the slow ones) — and a reader does not wait that long before deciding
// the screen is stuck. Coming back to the front reads once, unless the last answer is younger
// than the period.
//   `opt.key` KEEPS THE LAST ANSWER (adapter.jsx keptReads), so a screen gone back to paints
// what it last showed instead of a skeleton, and says so: `stale` is true and `at` is when that
// answer was read, until the read made on mount lands. The key names the READ, deps included
// (`grid:acme-api`), and the store belongs to the adapter, so another server's answer is never
// painted. Without a key nothing is kept and a mount starts empty, as before.
//   A READ THAT FAILED IS ASKED AGAIN AT ONCE when something learns the server is back
// (pollsRetry): the Update sheet watches the daemon restart under it and sees it answer first.
// Left to its own period, every other read on the screen went on failing for up to five seconds
// after that, so the sheet said "Done" under a bar saying the computer was not answering.
//   A READ FROM BEFORE THE PAGE WAS HIDDEN HOLDS NOTHING BACK. A phone's connections die while it is
// put away, and a read on a dead one can stay out for minutes, with every tick after it skipping. So
// coming back lets it go, its answer and its failure with it, and asks anew. One that is out too long
// on a page still looked at is let go too, each time after a longer wait, so that a server that is only
// slow gets to answer. And one that is answered lets the older ones go: the list stood still for ten
// seconds behind a read that hung, with the server answering. The client under the adapter ends the request itself (web/api.js get), or six
// dead ones would hold every connection the browser gives a server.
//   `opt.again`: FOR THE READ THE PAGE SAYS "NO ANSWER" BY (web/src/phone.jsx). It is asked at every
// return, whatever the age of the last answer; once more at once after a first failure; and once more
// a second after either if there is still no answer. Then it is back to its period. ONLY A READ WITH NO
// ANSWER IS ASKED AGAIN, and `again(e)` says whether an error is that: a refusal is an answer, a 429 as
// much as a sign-in that ran out, and this file cannot tell, since each client has errors of its own.
const GIVE_UP_MS = 10000, AGAIN_MS = 1000;
const retries = new Set();
export function pollsRetry() { for (const f of retries) f(); }
export function usePoll(fn, ms, deps, opt) {
  const key = (opt && opt.key) || '';
  const again = (opt && opt.again) || null;
  const store = useKeptReads();
  const first = key ? store.get(key) : null;
  const [data, setData] = useState(first ? first.data : null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(!first);
  const [at, setAt] = useState(first ? first.at : 0);
  const [stale, setStale] = useState(!!first);
  const live = useRef(0);
  const out = useRef(new Set());       // the reads still out, oldest first, less the ones let go
  const seq = useRef(0);
  const drawn = useRef(0);             // the newest read that was answered: an older one adds nothing
  const last = useRef(0);
  const failed = useRef(false);
  const slow = useRef(0);              // how many in a row were out too long
  const soon = useRef(null);
  const run = useCallback(async () => {
    const id = live.current, me = { id, n: ++seq.current, at: Date.now(), gone: false };
    const counts = () => id === live.current && !me.gone && me.n > drawn.current;
    out.current.add(me);
    try {
      const d = await fn();
      const now = Date.now();
      if (key && !me.gone && (id !== live.current || me.n > drawn.current)) store.set(key, { data: d, at: now });
      if (counts()) {
        drawn.current = me.n; last.current = now; failed.current = false;
        // Not those of the page just left: their answer is still kept for going back to it.
        letGo(r => r.n < me.n && r.id === id);
        if (now - me.at < GIVE_UP_MS) slow.current = 0;
        setData(d); setError(null); setAt(now); setStale(false);
      }
    }
    catch (e) {
      if (counts()) {
        const once = !failed.current;
        failed.current = true; setError(e);
        if (again && !again(e)) clearTimeout(soon.current);
        else if (again && once && !document.hidden) { askSoon(); run(); }
      }
    }
    finally { out.current.delete(me); if (id === live.current && !me.gone) setLoading(false); }
  }, deps);
  const askSoon = () => {
    const from = Date.now(), id = live.current;
    clearTimeout(soon.current);
    soon.current = setTimeout(() => { if (id === live.current && !document.hidden && last.current < from) run(); }, AGAIN_MS);
  };
  const letGo = (which) => { let n = 0; for (const r of out.current) if (which(r)) { r.gone = true; out.current.delete(r); n++; } return n; };
  useEffect(() => {
    const kept = key ? store.get(key) : null;
    live.current++; setLoading(!kept); setData(kept ? kept.data : null); setAt(kept ? kept.at : 0); setStale(!!kept);
    run();
    if (!ms) return undefined;
    let hid = 0;
    const iv = setInterval(() => {
      if (document.hidden) return;
      if (out.current.size) {
        const patience = Math.max(GIVE_UP_MS, ms) * Math.min(slow.current + 1, 3), now = Date.now();
        if ([...out.current].some(r => now - r.at < patience)) return;
        letGo(() => true); slow.current++;
      // A tick that comes round just behind the catch-up read is that read again: it waits its turn.
      } else if (Date.now() - last.current < ms / 2) return;
      run();
    }, ms);
    const back = () => {
      if (document.hidden) { hid = Date.now(); return; }
      const old = letGo(r => r.at <= hid);
      if (again) failed.current = false;             // the first failure from here on is a first one
      if (old || (!out.current.size && (again || Date.now() - last.current >= ms))) run();
      if (again) askSoon();
    };
    const retry = () => { if (failed.current && !document.hidden && !out.current.size) run(); };
    document.addEventListener('visibilitychange', back);
    retries.add(retry);
    return () => { clearInterval(iv); clearTimeout(soon.current); document.removeEventListener('visibilitychange', back); retries.delete(retry); };
  }, [run]);
  return { data, error, loading, at, stale, reload: run };
}

// Drawn before the paint, not after it: a bubble that is empty for a frame and then fills is a
// list that grows above the reader after anything that measured it — the chat holding their place
// while a page of older messages goes in above them measured empty bubbles, and the reader was then
// pushed down by the height of everything that filled in.
export function Markdown({ text }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const n = ref.current;
    if (!n) return;
    n.replaceChildren();
    try { n.append(renderMd(String(text || ''), document)); } catch { n.textContent = text; }
  }, [text]);
  return <div class="md" ref={ref} />;
}

// ── modal, confirm, toast: one of each at a time, driven from anywhere ─────────────────
let pushToast = () => {};
// `ms`: how long it stays, for a sentence that is said once and nowhere else on the screen.
export const toast = (text, kind = '', icon = null, ms = 0) => pushToast({ text, kind, icon, ms, id: Math.random() });
// A TOAST STACKS ABOVE A COMPOSER, NEVER ON IT. A number in the stylesheet was a guess at the
// composer's height, and the taller box a touch screen gets outgrew it. So the stack measures: its
// bottom edge goes GAP px above the top of the highest composer under it. `bottom` counts from the
// foot of the box a fixed element is placed in, which is read back from where the stack IS rather
// than taken to be the window's: with a keyboard up #app is pinned to the visible area.
const GAP = 8;
function useAboveComposers(ref) {
  useLayoutEffect(() => {
    const box = ref.current, app = box?.closest('.app');
    if (!box || !app || typeof ResizeObserver === 'undefined') return undefined;
    const watched = new WeakSet();
    let frame = 0, last = null;
    const put = (v) => {
      if (last === v) return;
      last = v;
      if (v == null) app.style.removeProperty('--toast-b'); else app.style.setProperty('--toast-b', v);
    };
    const place = () => {
      frame = 0;
      // Not while a screen is still coming in (motion.js): its composer is moved by a transform.
      if (document.documentElement.dataset.vtIn) return;
      const d = box.getBoundingClientRect();
      const under = [];
      // Voice mode's pill floats over its composer, out of the box's flow: it is measured too.
      for (const c of app.querySelectorAll('.composer, .composer > .speak-state')) {
        if (!watched.has(c)) { watched.add(c); ro.observe(c); }
        const r = c.getBoundingClientRect();
        if (r.height > 0 && r.left < d.right && r.right > d.left) under.push(r.top);
      }
      if (!under.length) { put(null); return; }
      const now = parseFloat(getComputedStyle(box).bottom) || 0;
      put(`${Math.round(now + d.bottom - (Math.min(...under) - GAP))}px`);
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(place); };
    const ro = new ResizeObserver(soon);
    ro.observe(box); ro.observe(app);
    const mo = new MutationObserver(soon);
    mo.observe(app, { childList: true, subtree: true });
    const vv = globalThis.visualViewport;
    addEventListener('resize', soon);
    addEventListener('scroll', soon, true);
    addEventListener('screen-still', soon);
    vv?.addEventListener?.('resize', soon);
    place();
    return () => {
      cancelAnimationFrame(frame); ro.disconnect(); mo.disconnect();
      removeEventListener('resize', soon); removeEventListener('scroll', soon, true); removeEventListener('screen-still', soon);
      vv?.removeEventListener?.('resize', soon);
      app.style.removeProperty('--toast-b');
    };
  }, []);
}

export function Toasts() {
  const ref = useRef(null);
  useAboveComposers(ref);
  const [list, setList] = useState([]);
  pushToast = (m) => { setList(l => [...l, m]); setTimeout(() => setList(l => l.filter(x => x.id !== m.id)), m.ms || (m.kind === 'bad' ? 7000 : 3500)); };
  return <div class="toasts" ref={ref}>{list.map(m => <div key={m.id} class={`toast ${m.kind}`}>{m.icon ? <Icon name={m.icon} /> : null}{m.text}</div>)}</div>;
}

// ANOTHER MACHINE'S PROJECT is addressed `<name>@<key>` (fleet-serve mergeProjects), the key a slug
// of that machine's own label (lib/peers.mjs keyFor). The address is the app's: a reader is shown
// the name and the machine, because this machine has projects of the same names and `acme-api@vm`
// reads as a typo. One function, so no screen spells it its own way.
export const splitAddr = (n) => { const m = /^(.+)@([^@]+)$/.exec(String(n || '')); return m ? [m[1], m[2]] : [String(n || ''), '']; };
export function ProjectName({ name }) {
  const [bare, host] = splitAddr(name);
  return host ? <>{bare}<small class="at"> · {host}</small></> : bare;
}

// Remember a dismissal while navigating away and back. Undefined means the poll has not
// answered yet; only a confirmed absence ends the request's lifetime.
const requestsSeen = new Map();
// Its session has ended. The chat that would have read that no request is left is gone with it.
export const forgetRequest = (scope) => { requestsSeen.delete(scope); };
export function useRequest(scope, key, active = true) {
  const [opened, setOpened] = useState(null);
  useEffect(() => {
    if (key === undefined || !active) return;
    if (key === null) { requestsSeen.delete(scope); setOpened(null); return; }
    if (requestsSeen.get(scope) !== key) {
      requestsSeen.set(scope, key);
      setOpened(key);
    }
  }, [scope, key, active]);
  return { open: !!key && opened === key && active, close: () => setOpened(null), show: () => setOpened(key) };
}

// WHAT HAS JUST COME UP TAKES NO ANSWER YET. A request that opens by itself, one that takes another's
// place, one that moves up because the one above it was answered: each puts its Yes under a finger that
// was already tapping something else. Live at once, that Yes was given to a command nobody had read:
// 90 taps on one spot answered five requests in the list, one after the other. So every place that
// takes an answer (asks.jsx, session.jsx, assistant.jsx, enrol-notice.jsx, claude-signin.jsx, secrets.jsx, queue.jsx, and in
// ghosts.jsx a ghost's cards and the offer of a shared one) asks this first. The native client has the same wait with the
// same two numbers.
//   `place` is what the answers stand for and stand among; null while they are not on screen. A new one
// waits ARRIVE_MS, and SETTLE_MS when it takes the place of another one that was there a moment ago:
// that finger was aiming at something. A moment, and not only the draw before, because a sheet whose
// request changes closes and opens again (useRequest), with nothing on screen in between.
//   A PRESS WHILE IT WAITS STARTS THE WAIT AGAIN, so tapping on never answers: only a tap after a
// pause does. Any press on the page counts, not only one on a card: the toast that says an answer went
// in lies over the foot of a phone's screen for 3.5 s, longer than the wait, and a finger tapping on it
// is still there when it goes, with the next request's Yes underneath.
//   IT IS DECIDED WHILE RENDERING, not in an effect after it, so the commit that draws a new request
// already draws it waiting: there is no frame in which it takes a tap.
//   `still`: the answers may be offered. `take()` is asked by the answer itself, and is what refuses:
// a waiting button is aria-disabled and not disabled, because a disabled one loses the focus and, in
// some browsers, swallows the press that should start the wait again.
//   A CARD IN A CHAT IS MOVED BY WHAT IS AROUND IT. A new line, an image that loads, a second card or
// the keyboard puts its answer under a finger that was coming down on something else, with the request
// the same as before. So such a card gives its row (`card`), and the wait starts again, SETTLE_MS, when
// its buttons stand elsewhere on the screen than they did. The chat says when to look (Around), and an
// answer looks for itself before it is given.
//   THE OWNER'S OWN SCROLL IS NOT THAT: they move the card themselves and see where it goes, so scrolling
// starts no wait and an answer is there as soon as they stop. What tells the two apart is the chat's own
// note of where it put its scroll (`ours`): any other offset is the owner's, unless what the chat holds
// got shorter, when the browser pulled its end back.
//   A REQUEST UNDER ANOTHER SHEET IS NOT BEING ANSWERED. A session's request for a secret comes up over
// a permission request that has been ready for minutes: the tap that declined the secret, or saved it, was
// followed by one on the Yes that had been under the button all along. So whatever fills the screen says
// when it goes (useCover), and the one it was over waits again, SETTLE_MS, as if it had taken its place.
// And while it is covered it takes nothing, however ready: the keys 1, 2 and 3 answer a chat's request from
// anywhere on the page, and a secret typed before its box had the focus said Yes to a command out of sight.
//   A PANEL COVERS AS A SHEET DOES WHILE IT FLOATS. On a phone the menu, the assistant and the list of tasks
// are drawn over the page, and over the sheet of a request that comes up meanwhile. The menu is shut by a
// tap on the dark beside it, at any height: the next tap on that spot was the request's Yes. At a desk the
// same three are columns, and lie over nothing.
const ARRIVE_MS = 700, SETTLE_MS = 1500;
// Less than this is a font landing or a rounding, and puts no other button under a finger. It adds up:
// a card is measured from where it stood when it last moved.
const STIR_PX = 4;
/** What a chat, or the Requests page, gives the cards in it: `box` its scroller, `ours` the offset it last set itself, `cards`
 *  the ones that want to hear that something may have moved them, `last` the card answered last. */
export const Around = createContext(null);
// Where a card's buttons stand on the screen, as laid out: a row that is easing in, or swiped, is drawn a
// few pixels from its place, and has not been moved by that.
const standing = (card, box) => ({
  scroll: box ? box.scrollTop : 0, tall: box ? box.scrollHeight : 0,
  at: [...card.querySelectorAll('button')].map((n) => {
    let x = 0, y = 0;
    for (let e = n; e; e = e.offsetParent) { x += e.offsetLeft - (e === n ? 0 : e.scrollLeft); y += e.offsetTop - (e === n ? 0 : e.scrollTop); }
    return [x, y];
  }),
});
// The sheets, dialogs, pictures and panels that can lie over a request now, and what each request does when
// one of them goes.
const covers = new Map(), uncovered = new Set();          // each with whether it floated when last asked
const floats = (node) => node.getClientRects().length > 0 && getComputedStyle(node).position === 'fixed';
const gone = (node, turned) => { for (const f of [...uncovered]) f(node, turned); };
// A phone turned on its side, or a window made wider, makes a column of a panel that is still open. It has gone
// from over the request all the same, and what it lay over can no longer be asked of the screen. An answer asks
// too, for itself: a key can come before the page hears that it was resized.
const turned = () => { for (const [node, was] of covers) { const now = floats(node); covers.set(node, now); if (was && !now) gone(node, true); } };
if (typeof addEventListener === 'function') addEventListener('resize', turned);
/** For what is drawn over the page: `ref` its outermost node, `open` whether it is there now. */
export function useCover(ref, open = true) {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!open || !node) return undefined;
    covers.set(node, floats(node));
    return () => { covers.delete(node); gone(node, false); };
  }, [open]);
}
// Whether `cover` lies over the answers in `el`. A card in a page is under every sheet and picture. The rest
// is asked of the screen and not of the order in the page: on a phone the assistant's panel is a layer of its
// own, and a sheet in it stands over one that comes later. A sheet is asked about at the middle of the screen,
// which it fills, and so is what stands in a panel that floats; a card under a panel at each of its answers in
// view, and one that can be seen can be given, because between a phone and a desk the list of tasks floats over
// part of the page. With none in view it is the middle again: some keys answer from anywhere. `unsure`: what to
// say when one of the two is not seen there, as in the frames of a transition.
const liesOver = (cover, el, unsure) => {
  if (!el) return unsure;
  if (cover.contains(el) || !floats(cover)) return false;
  const sheet = el.closest('.scrim') || [...covers.keys()].find((n) => n.contains(el) && floats(n));
  if (cover.matches('.scrim, .viewer') && (!sheet || sheet.contains(cover))) return true;
  const seen = (x, y) => document.elementsFromPoint(x, y), middle = [innerWidth / 2, innerHeight / 2];
  if (sheet) {
    const at = seen(...middle), a = at.indexOf(cover), b = at.indexOf(sheet);
    return a < 0 || b < 0 ? unsure : a < b;
  }
  const answers = [...el.querySelectorAll('button')];
  const asked = (answers.length ? answers : [el]).map((n) => {
    const r = n.getBoundingClientRect(), at = seen(r.x + r.width / 2, r.y + r.height / 2);
    return [at.indexOf(cover), at.findIndex((x) => el.contains(x))];
  }).filter(([, b]) => b >= 0);
  return asked.length ? asked.every(([a, b]) => (a < 0 ? unsure : a < b)) : unsure || seen(...middle).includes(cover);
};
/** Nothing is drawn over `el`: it may take an answer, a key heard from anywhere on the page, or the focus. */
export const onTop = (el) => ![...covers.keys()].some((cover) => liesOver(cover, el, false));
//   `at`, of what this returns, goes to the Modal the answers are in. A card in a chat has its row instead.
//   `arrives` is false for what the owner opened with their own press (Confirm): it takes its answer at once,
// and waits only when something that was over it goes.
export function useStill(place, card = null, arrives = true) {
  const around = useContext(Around);
  const sheet = useRef(null), at = card || sheet;
  const w = useRef({ place: null, last: null, leftAt: 0, ms: ARRIVE_MS, ready: false, waits: 0, again: null, look: null, stood: null }).current;
  const [, draw] = useState(0);
  if (w.place !== place) {
    // The cards of one chat follow each other in one place, so it is the chat that remembers the last.
    const now = performance.now(), was = card && around ? around : w;
    if (w.place != null) { was.last = w.place; was.leftAt = now; }
    w.ms = was.last != null && was.last !== place && now - was.leftAt < SETTLE_MS ? SETTLE_MS : ARRIVE_MS;
    w.place = place; w.ready = !arrives; w.stood = null; w.waits++;
  }
  useLayoutEffect(() => {
    if (place == null) return undefined;
    let timer = 0;
    const again = () => { clearTimeout(timer); timer = setTimeout(() => { w.ready = true; draw(n => n + 1); }, w.ms); };
    const settle = () => {
      const was = w.ready;
      w.ms = SETTLE_MS; w.ready = false; again();
      if (was) draw(n => n + 1);
    };
    // `sure`: the chat is taking it elsewhere itself, by a scroll that would read as the owner's.
    const look = (sure = false) => {
      const a = w.stood, box = around?.box.current;
      if (!a || !card?.current?.isConnected) return;
      const b = standing(card.current, box);
      const near = (by) => a.at.length === b.at.length && a.at.every(([x, y], i) => Math.abs(b.at[i][0] - x) <= STIR_PX && Math.abs(b.at[i][1] - y + by) <= STIR_PX);
      if (!sure && near(0)) { a.scroll = b.scroll; a.tall = b.tall; return; }
      const byHand = !!box && Math.abs(b.scroll - around.ours.current) > 1 && b.tall >= a.tall;
      w.stood = b;
      if (!sure && byHand && near(b.scroll - a.scroll)) return;
      settle();
    };
    const bared = (cover, aside) => { if (aside || liesOver(cover, at.current, true)) settle(); };
    const press = () => { if (!w.ready) again(); };
    w.again = again; w.look = look; if (!w.ready) again();
    addEventListener('pointerdown', press, true);
    uncovered.add(bared);
    // A card is measured from its first paint: before it the chat is still putting it in its place, which
    // is its arrival and not a move.
    let frame = 0;
    if (card) {
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { if (card.current) w.stood = standing(card.current, around?.box.current); }); });
      around?.cards.add(look);
    }
    return () => {
      clearTimeout(timer); cancelAnimationFrame(frame); around?.cards.delete(look); uncovered.delete(bared);
      w.again = null; w.look = null; removeEventListener('pointerdown', press, true);
    };
    // By the wait and not by its place. A state set while drawing draws again at once, so a place can go
    // and come back with nothing committed in between: the same place to this effect, so no timer, while
    // `ready` was taken away all the same. The answers stayed dim until somebody pressed.
  }, [w.waits]);
  return { at, still: w.ready, take: () => { turned(); w.look?.(); if (!w.ready) w.again?.(); return w.ready && onTop(at.current); } };
}

// `over` is a dialog asked from inside this one (a Confirm over a form): drawn in this one's dark,
// above its box, so the form stays where it is under it, comes back as it was when it is answered,
// and leaves with it when both go at once (motion.js leaveFrom pictures the outer one, the inner
// with it).
//   ESC CLOSES THE ONE ON TOP, and nothing under it. Every open sheet hears the key, and each closed: a request
// for a secret declined with Esc took the permission request under it away too, unread. The one that takes it
// says so on the event, because the page is drawn again between one listener and the next, and the sheet just
// uncovered would find itself on top.
//   NOTHING UNDER ANOTHER TAKES THE FOCUS. A request came up under the assistant's panel while a sentence was
// being typed there, and the rest of it went to a sheet nobody could see, where a 1 is Yes. It takes the focus
// once it is on top, unless that would take it from a box; and one that goes leaves the focus where it is when
// the focus is not in it.
//   `notReady` ('true') is a sheet whose closing is itself an answer, while it waits (secrets.jsx, useStill):
// its ✕ is drawn and announced as every answer that waits is. What refuses the close is onClose.
//   `at` is given by a sheet whose answers ask what lies over them (the `at` of its useStill).
//   `wait` (its useStill) is given by a sheet that OPENED BY ITSELF and can be closed without an answer. A finger
// that was already tapping is beside it while it slides up, and one press there closed it before anybody had read
// it. So its ✕ and a press beside it wait as its answers do. ESC DOES NOT: a finger on the glass presses no key, and
// an Esc that is lost, or that goes to what is under, is the fault this file already had.
export function Modal({ title, onClose, children, wide, sheet = false, over = null, notReady = undefined, at = null, wait = null }) {
  const box = useRef(null);
  const own = useRef(null), scrim = at || own;
  const pressed = () => { if (!wait || wait.take()) onClose(); };
  // Before the focus, so that a sheet that goes no longer lies over what the focus goes back to.
  useCover(scrim);
  useLayoutEffect(() => {
    if (!sheet) return;
    const previous = document.activeElement;
    const dialog = box.current, all = scrim.current;
    const owner = dialog?.closest('.session, .proposal-slot');
    let owed = !onTop(all);
    if (!owed) dialog?.focus({ preventScroll: true });
    // Asked once what was over it is out of the page, and the box that was typed in with it.
    const bared = () => queueMicrotask(() => {
      if (!owed || !all?.isConnected || !onTop(all)) return;
      owed = false;
      if (!typingIn(document.activeElement)) dialog?.focus({ preventScroll: true });
    });
    uncovered.add(bared);
    const trap = (e) => {
      if (e.key !== 'Tab') return;
      const items = [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(n => n.getClientRects().length);
      const first = items[0], last = items[items.length - 1];
      if (document.activeElement === dialog) { e.preventDefault(); (e.shiftKey ? last : first)?.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    dialog?.addEventListener('keydown', trap);
    return () => {
      dialog?.removeEventListener('keydown', trap); uncovered.delete(bared);
      const has = document.activeElement;
      if (has && has !== document.body && !all?.contains(has)) return;
      const back = owner?.querySelector('.request-return, .proposal-return') || previous;
      if (back?.isConnected && back.getClientRects().length && getComputedStyle(back).visibility !== 'hidden' && onTop(back)) back.focus({ preventScroll: true });
    };
  }, [sheet]);
  // HOWEVER IT IS CLOSED, IT LEAVES THE WAY IT CAME (motion.js leaveFrom): its ✕, a tap beside it,
  // a Cancel or a Save inside it, or the screen that drew it. It is gone from the page at the close,
  // so the next tap reaches what was under it; only its picture is still going.
  useLayoutEffect(() => { const node = scrim.current; return () => leaveFrom(node); }, []);
  // IT HEARS ITS KEY FROM THE STEP THAT DRAWS IT, as it covers from there. An ordinary effect runs after the next
  // frame, or 35 ms: for that long a sheet was in the page, had the focus, and an Esc went nowhere. So do the y of
  // a Confirm, a picture's Esc (viewer.jsx) and a list's (select.jsx).
  useLayoutEffect(() => {
    const k = (e) => { if (e.key === 'Escape' && !e.defaultPrevented && onTop(scrim.current)) { e.preventDefault(); onClose(); } };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div ref={scrim} class={`scrim${sheet ? ' sheet-scrim' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) pressed(); }}>
      <div ref={box} class={`modal${wide ? ' wide' : ''}${sheet ? ' sheet' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={sheet ? -1 : undefined}>
        <header><h2>{title}</h2><button class="x" aria-label={t('common.close')} aria-disabled={notReady || (wait && !wait.still ? 'true' : undefined)} onClick={pressed}><Icon name="close" /></button></header>
        {children}
      </div>
      {over}
    </div>
  );
}

// A destructive step names what it destroys and needs a second, deliberate click. When
// `typed` is set the person types it, for the ones that delete uncommitted work.
//   `y` is yes, as in the desk's question bar, unless the step wants its name typed: there the
// typing is the deliberate act, as the desk's refused worktree removal takes `f` and never a
// second `y`. Esc is no (Modal). Every other key stays the dialog's, so Tab still walks it.
//   IT IS YES ONLY WHILE THE QUESTION IS ON TOP: `y` is heard from anywhere on the page, and with a session's
// request for a secret drawn over "Stop the session", a secret that begins with y stopped it. Once that goes
// the question waits as any answer does (useStill), or the second tap on the secret's button lands on its own.
// As it comes up it does not: it is the owner's own press that opened it, and the next one is meant.
//   `sheet`: a bottom sheet at a phone's width, the same dialog at a desk (Modal).
export function Confirm({ title, body, action, danger, typed, sheet, onYes, onClose }) {
  const [busy, setBusy] = useState(false);
  const [txt, setTxt] = useState('');
  const ok = !typed || txt.trim() === typed;
  const yes = async () => { setBusy(true); try { await onYes(); onClose(); } finally { setBusy(false); } };
  const wait = useStill('question', null, false);
  const live = useRef(); live.current = { yes, busy, take: wait.take };
  useLayoutEffect(() => {
    if (typed) return;
    const k = (e) => {
      if ((e.key !== 'y' && e.key !== 'Y') || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || typingIn(e.target)) return;
      if (live.current.busy || !live.current.take()) return;
      e.preventDefault();
      live.current.yes();
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [typed]);
  return (
    <Modal title={title} onClose={onClose} sheet={sheet} at={wait.at}>
      <div class="modal-body">{body}</div>
      {typed ? (
        <label class="field">
          <span>{t('ui.typeTo.a')}<code>{typed}</code>{t('ui.typeTo.b')}</span>
          <input value={txt} onInput={(e) => setTxt(e.currentTarget.value)} autoFocus />
        </label>
      ) : null}
      <footer class="confirm-foot">
        <Btn onClick={onClose}>{t('common.cancel')}</Btn>
        <Btn kind={danger ? 'danger' : 'primary'} disabled={!ok || busy} aria-disabled={wait.still ? undefined : 'true'}
             onClick={() => { if (wait.take()) yes(); }}>
          {busy ? t('common.wait') : action}
        </Btn>
      </footer>
    </Modal>
  );
}
