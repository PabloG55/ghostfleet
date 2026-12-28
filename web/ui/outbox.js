// THE MESSAGES BEING SENT, ONE LIST PER SESSION. A send used to wait for the server before the
// box cleared and before anything showed in the chat, so a slow link read as a button that did
// nothing. Now the message is in the chat as it is sent and stays here until the transcript (or
// its queue) says it has it, when the server's copy takes its place.
//
// Framework-free, like drafts.js, so a session's page and a column of a stack read the same list,
// and a send that answers after the person left the session still lands in it.
//   THE TEXT IS NEVER LOST. The box is emptied at the tap, so this is the only copy until the
// server has it: it is kept across a reload, and one that was still in flight then comes back as
// not sent (if the server did get it, the transcript says so and it is dropped).
//   ONE AT A TIME, IN ORDER. Two requests in flight can arrive the other way round, so each send
// waits for the one before it; one that fails marks the ones still waiting behind it as not sent
// rather than letting them overtake it.

const LS = 'gfw.outbox';
const DAYS = 30;
let box = null;                       // key -> [item]
const subs = new Set();
const chains = new Map();             // key -> the tail of this session's sends
const aliases = new Map();            // key -> Map(server row key -> the item it confirmed)
// Which items were voice notes, kept past the item itself: the server's copy of a note is an
// ordinary message of the owner's, and it keeps the note's mark (Chat) where it took its key.
const noted = new Set();

// The words the transcript already gave back, by their second there: two messages can say the same.
const gone = new Map();               // key -> [{ want, ts }]
const GONE = 60;
const back = (key, want, ts) => gone.set(key, [...(gone.get(key) || []), { want, ts }].slice(-GONE));

const NONE = [];
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function load() {
  if (box) return box;
  box = new Map();
  try {
    const o = JSON.parse(localStorage.getItem(LS) || '{}') || {};
    const old = Date.now() - DAYS * 86400000;
    for (const [k, list] of Object.entries(o)) {
      // A voice note's sound is held in memory only (voicenote.js), so one not yet heard when the
      // page went has nothing left to hear; one whose words came back is a message like any other.
      const keep = (Array.isArray(list) ? list : [])
        .filter(i => i && typeof i.message === 'string' && i.at > old && i.state !== 'sent' && (i.message || !i.voice))
        .map(i => { if (i.voice) noted.add(i.id); return { ...i, state: 'failed' }; });
      if (keep.length) box.set(k, keep);
    }
  } catch {}
  return box;
}
function changed() {
  try { localStorage.setItem(LS, JSON.stringify(Object.fromEntries(box))); } catch {}
  for (const f of [...subs]) f();
}
function put(key, list) {
  if (list.length) load().set(key, list); else load().delete(key);
  changed();
}

export const outbox = (key) => load().get(key) || NONE;
export const wasNote = (id) => noted.has(id);
export function onOutbox(f) { subs.add(f); return () => subs.delete(f); }
const patch = (key, id, fields) => put(key, outbox(key).map(i => (i.id === id ? { ...i, ...fields } : i)));

// What the conversation held when this was typed, so that an older message saying the same words
// is not taken for this one. `page` is null while the first read is still out, and then `since` is this device's own
// clock (`guess`), which can be minutes off the server's.
function seenOf(page) {
  const msgs = page?.messages || [];
  return {
    since: page ? msgs.reduce((m, x) => Math.max(m, Number(x.ts) || 0), 0) : Math.floor(Date.now() / 1000) - 60,
    seen: msgs.filter(m => m.role === 'user').map(m => `${m.ts}:${norm(m.text)}`),
    seenQ: (page?.queued || []).map(q => `${q.at}:${norm(q.text)}`),
    ...(page ? {} : { guess: true }),
  };
}

// `run(item)` is the send itself: resolves to the server's answer, or to null / throws when it was
// not taken. Returns { id, done } where done resolves true once the server accepted it.
//   A VOICE NOTE (`voice`) is posted with no words: it is in the chat, in its place in the order,
// while the machine hears it, and its run fills them in (fill) before it sends them. Not `note`:
// that is fleet-read's field, the terminal's hint the chat must never print (pwa-check).
//   `reply` is the message a VOICE NOTE answers (reply.js), kept with it until its words are heard
// and the reply is written in front of them; a typed message already carries its reply in `message`.
export function post(key, { message, after = false, page, voice = false, secs = 0, reply = null }, run) {
  const id = `o${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  if (voice) noted.add(id);
  put(key, [...outbox(key), { id, message, after, at: Date.now(), state: 'sending', ...(voice ? { voice, secs } : {}), ...(reply ? { reply } : {}), ...seenOf(page) }]);
  return { id, done: deliver(key, id, run) };
}
export const fill = (key, id, message) => patch(key, id, { message });
export const discard = (key, id) => put(key, outbox(key).filter(i => i.id !== id));
// What the conversation held is still what it held at the FIRST try: written again here, a first try that did
// arrive was counted among the older messages, and neither the chat nor the look before a second send (sent.js)
// took it for this one.
export function retry(key, id, page, run) {
  const first = outbox(key).find(i => i.id === id);
  waited.delete(id);
  patch(key, id, { state: 'sending', at: Date.now(), ...(first?.seen ? {} : seenOf(page)) });
  return deliver(key, id, run);
}
function deliver(key, id, run) {
  const turn = chains.get(key) || Promise.resolve();
  const done = turn.then(async () => {
    const mine = outbox(key).find(i => i.id === id);
    if (!mine) return true;                              // already in the transcript
    if (mine.state !== 'sending') return false;          // the one ahead of it failed
    let r = null;
    try { r = await run(mine); } catch {}
    if (r) patch(key, id, { state: 'sent', into: !!r.into });
    else put(key, outbox(key).map(i => (i.id === id || i.state === 'sending' ? { ...i, state: 'failed' } : i)));
    return !!r;
  });
  chains.set(key, done);
  return done;
}

// WHEN TO STOP DRAWING ONE THE SERVER TOOK AND THE TRANSCRIPT NEVER SHOWS: two minutes after it could last have
// been waiting to be read. A session at work reads it at its next step, and one step can be ten minutes of a test
// suite, so the time does not run while the session works (`busy`): counted from the send alone, it took the message
// off the chat while the agent had still not seen it. A command (/compact) is never written down as said, so for one
// the time runs from the send.
export const ECHO_MS = 120000;
// One that has left the session's queue was typed into it, and is written down at once. Not two minutes: it may have
// been taken out of the queue from another place, and then nothing will come.
export const LEFT_MS = 10000;
// THE PAGE CAN BEGIN AFTER IT. The newest page is twenty messages: a phone that was put away while the session worked
// comes back to one that starts an hour later, with the message further up in what it does not hold. Never found, it
// stood under everything said since, for as long as the session worked. So one whose place is before the page is
// looked for in the session (lookFor, below) and not drawn until that is known: found, it is further up and is let go;
// not found, it waits at the end as any other. Once for each time the page begins later than it did.
export const SEEK_MS = 5000;          // after a look that failed, the next
const SEEK_LIMIT_MS = 30000;          // a look whose line died is given up on
const CLOCK_S = 180;
const from = (it) => it.since - (it.guess ? CLOCK_S : 0);
const overs = new Map();              // key -> the queue's entries whose message the transcript has already
const waited = new Map();             // item id -> { busy, queued }: when the session was last seen at work, and the message in its queue; and of the look { out, first, far }

// WHICH OF THESE THE SERVER HAS NOW. Pure, and asked during the draw: the server's copy and the
// waiting bubble are never both on screen, and never neither. A row that confirms a message takes
// that message's key (`alias`), so the same element stays and nothing is redrawn under the reader.
//   `rows` is [[rowKey, message]]; `queued` the page's queue; `busy` whether the session is at work, left out by a
// caller that cannot say; `more` whether the session holds older messages than `rows`. Returns what is still waiting, as
// `over` the queue's entries not to draw, and as `look` what to look for (lookFor).
//   ONE IN THE QUEUE IS STILL OURS. The queue drops it only once the session is seen to have it, so for a moment it is
// in both places, and then the transcript can be a read behind: forgotten here as soon as it was queued, it was on
// screen twice, or gone and back.
export function reconcile(key, rows, queued, busy, more = false) {
  const items = outbox(key), now = Date.now();
  const alias = aliases.get(key) || new Map();
  aliases.set(key, alias);
  // A queue entry that has left the queue takes its alias with it: a later message of the same
  // words in the same place is a new one.
  const inQueue = new Set(queued.map(x => `q:${x.at}:${norm(x.text)}`));
  for (const k of alias.keys()) if (k.startsWith('q:') && !inQueue.has(k)) alias.delete(k);
  // Remembered until the queue lets it go: the message itself is forgotten as soon as its copy is drawn.
  const over = new Set([...(overs.get(key) || [])].filter(k => inQueue.has(k)));
  overs.set(key, over);
  const waiting = [], confirmed = [], look = [], first = more && rows.length ? Number(rows[0][1].ts) || 0 : 0;
  const taken = new Set([...alias.keys(), ...over]);
  const had = new Map([...alias].map(([k, id]) => [id, k]));
  for (const it of items) {
    const at = had.get(it.id), inQ = at?.startsWith('q:') ? at : null;
    if (at && !inQ) { confirmed.push(it.id); continue; }         // matched, not yet forgotten
    const want = norm(it.message);
    if (!want) { waiting.push(it); continue; }                   // a note not heard yet
    const row = rows.find(([k, m]) => m.role === 'user' && !taken.has(k) && (Number(m.ts) || 0) >= from(it)
      && norm(m.text) === want && !it.seen.includes(`${m.ts}:${want}`));
    if (row) {
      taken.add(row[0]); alias.set(row[0], it.id); confirmed.push(it.id); back(key, want, Number(row[1].ts) || 0);
      if (inQ) { alias.delete(inQ); over.add(inQ); }
      continue;
    }
    const q = inQ || queued.map((x) => [`q:${x.at}:${norm(x.text)}`, x])
      .find(([k, x]) => !taken.has(k) && norm(x.text) === want && !it.seenQ.includes(`${x.at}:${want}`))?.[0];
    const w = waited.get(it.id) || {};
    if (q) { taken.add(q); alias.set(q, it.id); waited.set(it.id, { ...w, queued: now }); continue; }
    if (busy && !/^[/!]/.test(want)) { w.busy = now; waited.set(it.id, w); }
    const until = w.queued ? w.queued + LEFT_MS : Math.max(it.at, w.busy || 0) + ECHO_MS;
    // The queue had it, so it was sent, whatever became of the answer that would have said so.
    if (!w.queued && it.state !== 'sent') waiting.push(it);
    else if (now > until) confirmed.push(it.id);
    else if (w.out) continue;
    else if (first > from(it) && first > (w.first || 0)) look.push({ ...it, first });
    else if (w.far && first > from(it)) continue;
    else waiting.push(w.queued ? { ...it, state: 'sent' } : it);
  }
  return { waiting, confirmed, alias, over, look };
}
// ...and forgotten once drawn (from an effect: a draw never changes the list it draws from).
export function settle(key, ids) {
  for (const id of ids) waited.delete(id);
  if (ids.length) put(key, outbox(key).filter(i => !ids.includes(i.id)));
}
// Looks for what reconcile() asked to be looked for, from an effect too. `find(item)` is the client's way to look
// (sent.js arrivedAt): when it arrived there, or 0, and it throws when it cannot tell. A look that failed is made again;
// one that would have to go back further than the server shows (its own status 200) is not, until the page begins later
// still, and either way the message is not drawn under newer ones.
export async function lookFor(key, items, find) {
  for (const it of items) waited.set(it.id, { ...waited.get(it.id), out: true, first: it.first });
  const told = (id, w) => { if (!waited.has(id)) return; waited.set(id, { ...waited.get(id), out: false, ...w }); put(key, [...outbox(key)]); };
  for (const { first, ...it } of items) {
    const want = norm(it.message), since = from(it);
    // The same words given back already are another message's.
    const skip = (gone.get(key) || []).filter(g => g.want === want && g.ts >= since && !it.seen.includes(`${g.ts}:${want}`)).length;
    let at = 0, e = null, late;
    try { at = await Promise.race([find({ ...it, since, skip, queue: false }), new Promise((_, no) => { late = setTimeout(() => no(new Error('late')), SEEK_LIMIT_MS); })]); } catch (x) { e = x || {}; }
    clearTimeout(late);
    if (!waited.has(it.id) || !outbox(key).some(i => i.id === it.id)) continue;
    if (at) { back(key, want, at); settle(key, [it.id]); }
    else if (e && (e.cause || e).status !== 200) setTimeout(() => told(it.id, { first: 0 }), SEEK_MS);
    else told(it.id, { far: !!e });
  }
}
