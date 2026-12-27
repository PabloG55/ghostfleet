// lib/ghost-alerts.mjs — which of a ghost's open requests get an alert of their own on a native app,
// and when (docs/mobile.md §9). Pure: fleet-serve reads the ghosts, sends, and keeps the records.
//
// A REQUEST is a thing a ghost waits on its owner for: an act it was stopped at (`hold`) or a question
// it asked (`ask`). It is one row, { request, what, ghost, at, host }, `host` being the paired machine's
// key and '' for this one. Its words are nowhere here: not in a row, a record, or what crosses a pairing.
//
// ONE ALERT EACH, because the alert has the buttons that answer it. Two in one alert would leave none to
// press, and one that took the other's place on the lock screen would take its buttons too.
export const SOLO_MAX = 3;               // so many of their own at once, over all machines
export const RING_GAP = 600;             // the grouped alert rings at most once in this many seconds
export const TRY_GAP = 60;               // and one Apple did not take is tried again after this many, then
                                         // after as long as it has waited, RING_GAP at most
export const keyOf = (x) => `${x.host || ''}/${x.request}`;

// WHAT A PAIRED MACHINE SAID, field by field: it is another machine's word, and ends up in a file here
// and in an answer to the phone. A row that is not exactly a request is dropped, never mended.
const ID = /^[A-Za-z0-9_-]{1,40}$/, SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export function cleanRows(rows, host) {
  return (Array.isArray(rows) ? rows : []).slice(0, 100)
    .filter(r => r && typeof r === 'object' && ID.test(r.id) && typeof r.slug === 'string' && r.slug.length <= 60 && SLUG.test(r.slug)
      && (r.kind === 'hold' || r.kind === 'ask') && Number.isFinite(r.at) && r.at > 0)
    .map(r => ({ request: r.id, what: r.kind, ghost: r.slug, at: Math.floor(r.at), host }));
}

// WHAT IS NEW SINCE THE LAST LOOK. The first look at a machine is a baseline: what has waited there for
// longer than RING_GAP is not news, and a daemon that starts beside a week of open questions must not
// ring for them. What was asked in the last minutes is, or a restart would swallow it. A machine that did
// not answer (`silent`) has said nothing: its requests are neither closed nor, once it is back, new again.
export function createLook() {
  const seen = new Set(), known = new Set();
  return {
    seen, known,                          // kept over a restart (lib/push-state.mjs)
    clear() { seen.clear(); known.clear(); },
    next(rows, { now: t, silent = new Set(), hosts = [] }) {
      const live = new Set(rows.map(keyOf)), news = [];
      for (const k of seen) if (!live.has(k) && !silent.has(k.slice(0, k.indexOf('/')))) seen.delete(k);
      for (const r of rows) {
        if (seen.has(keyOf(r))) continue;
        seen.add(keyOf(r));
        if (known.has(r.host) || t - r.at < RING_GAP) news.push(r);
      }
      for (const h of hosts) if (!silent.has(h)) known.add(h);
      return news;
    },
  };
}

// WHAT ONE DEVICE IS SENT NOW.
//   news   requests it may be told of      kept   its own records of the ones before
//   open   (record) -> is that request still waiting      readAt   when its app last asked for anything
// A record is { request, host, at, group?, heard?, failed?, tried? }: `group` says it has no alert of its
// own, `heard` when the grouped alert last rang with it in, `failed` that its own was certainly not
// delivered, `tried` when either was last attempted for nothing.
//   One that failed is tried `again`, as itself and with its buttons, while it still waits.
//   A request holds its place among the SOLO_MAX while it is open AND for RING_GAP after it rang, or a
// ghost that asks and takes it back in a loop would ring every time. Past them there is one alert for the
// rest. It rings when a request joins it, once in RING_GAP; one that joined in between is shown at once
// without a sound, and rings when the time is up if it still waits and he has not opened the app since.
export function plan(news, kept, { now: t, open, readAt = 0 }) {
  const had = new Set(kept.map(keyOf)), fresh = news.filter(r => !had.has(keyOf(r)));
  const taken = kept.filter(k => !k.group && (open(k) || t - k.at < RING_GAP)).length;
  const solo = fresh.slice(0, Math.max(0, SOLO_MAX - taken)), join = fresh.slice(solo.length);
  const grouped = kept.filter(k => k.group), group = grouped.filter(open);
  // Whole seconds on both sides, so a request made in the second he looked may be one he did not see.
  const unseen = (k) => k.at >= readAt;
  const due = (k) => !k.tried || t - k.tried >= Math.min(RING_GAP, Math.max(TRY_GAP, k.tried - k.at));
  const again = kept.filter(k => !k.group && k.failed && open(k) && unseen(k) && due(k));
  const unheard = group.filter(k => !k.heard && unseen(k));
  const sound = (join.length > 0 || unheard.length > 0) && unheard.every(due) && t - Math.max(0, ...grouped.map(k => k.heard || 0)) >= RING_GAP;
  return { solo, again, join, group: [...group, ...join], sound, tell: sound || join.length > 0, any: sound || join.length + solo.length + again.length > 0 };
}

// THE TURN THAT ASKED ENDS TOO, and its end is an answer to every other rule: the phone would ring twice
// for one thing. So the end of a turn is left out when that ghost asked something in the last minutes and
// still waits. Its later turns ring, or a question he left open would silence the ghost for good.
//   What a ghost learned (`told`) is no turn's end, and no request's alert says it.
const SAME_TURN = 120;
export const endedOnRequest = (e, rows, t) => e.kind === 'answer' && !e.told
  && rows.some(r => (r.host || '') === (e.host || '') && (r.host ? e.ghost === true : r.sock === e.sock) && r.ghost === e.session && t - r.at < SAME_TURN);
