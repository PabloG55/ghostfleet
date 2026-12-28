// server/app-door.mjs — "I have no computer", from the phone app (docs/ghosts-team.md §5, "From the
// app"). A person types a code and a name. The server makes them a space, puts it on the relay as
// it would any computer, and answers with the link one phone pairs with. From there the app speaks
// to the space through the relay; what stays here is what only this server knows.
//
//   POST /api/app/start   { v, code, name, lang, claim }   repeated until it says ready
//   POST /api/app/state   { v, claim }                     what is true of a space that does not answer
//   POST /api/app/browser { v, claim }                     a link that adds a browser to the account
//   POST /api/app/restart { v, claim, confirm: true }      a space that does not answer, started again
//   POST /api/app/delete  { v, claim, confirm: true }      the account, the space and all in it
//
// THE CLAIM is 32 random bytes the app makes before its first call. It says "the same phone is
// asking again", so a call whose answer was lost is simply made again. It is a key: only its hash
// is kept, and it is looked up BEFORE the code, so a phone that is known is never counted among
// the wrong guesses and never needs its code twice.
//
// WHAT A CLAIM IS GOOD FOR ENDS. It gives a link until one hour after its phone paired; from then on
// it can ask how its space is, add a browser, and delete the account. When a newer phone of the
// same person has paired it is good for nothing.
//
// A PHONE IS OUT ONLY ONCE ANOTHER IS IN. Somebody whose phone is lost gets a code for themselves
// (codes.mjs `person`) and pairs a new one; until that is done the old one still works, because a
// person who stops half way would otherwise be left with none. So the space is watched while a link
// is open, and what has to end is written down before it is done: a restart goes on with it.
//
// Nothing here writes a code, a claim or a link into a log, an audit row or an error.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const APP_V = 1;                       // the version of the contract this server speaks
export const HOUR = 3600, UNUSED = 24 * HOUR, GONE = 30 * 24 * HOUR;
const AGAIN = 3, PATIENCE = 180, LATE = 120;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const CLAIM_RE = /^[A-Za-z0-9_-]{43}$/;

// GFW_DATA/<mode>/claims.json: { claims: [{ hash, user, code, at, before, until, paired, phone,
// evict, out }] }, and { hash, gone } for 30 days once the account is deleted.
//   before  the phones that were paired when the open link was made; whoever is new came by it
//   until   when that link ends
//   asked   the passkey of the browser this phone's code was asked for in
//   out     when a newer phone took this one's place
const FILE = 'claims.json';
export function readClaims(dir) {
  try { const v = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')); return Array.isArray(v.claims) ? v.claims : []; }
  catch { return []; }
}
function writeClaims(dir, claims) {
  const f = path.join(dir, FILE), tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ claims }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

// PHONES TO BE PUT OUT are written on the person (`evict`), not on a claim: somebody who came by a
// browser and paired their phone from inside their space has no claim, and loses phones like anybody.
// '*' is everybody the space had at that moment, for one that could not be asked then.
//   NOBODY COMES IN BEFORE THEY ARE OUT. A phone reaches its space over the relay and asks this server
// nothing, so a space that starts with a lost phone in it is open to that phone from its first second.
// Until the space has said that every one of them is gone, the relay takes no link of it (`held` on the
// person, ee/relay/door.mjs hold). A space that answers at once is never held.
// people:  seat(…) makes the account; keysOut(id) ends all they come in with, and linksOut(id, phones,
//          keep) what those phones let in; leave(u) deletes it all; ownLink(u, phone) is a code for a
//          browser of theirs, as a link; restart is "Restart my space" (restart.mjs).
// relay:   relay-door.mjs, or null on a server without one, where none of this is there.
export function createAppDoor({ dir, store, spaces, relay, codes, now, people, cleanName, codeNo, orFull, audited, body, send, err, t,
  waitMs = 8000, pollMs = 3000, delay = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const all = () => readClaims(dir);
  // One change of the file, nothing awaited in it. fn returns false to leave the file as it is.
  const change = (fn) => { const list = all(); if (fn(list) !== false) writeClaims(dir, list); };
  const known = (hash) => all().find((c) => c.hash === hash) || null;
  const personOf = (c) => (c && !c.gone ? store.find(c.user) : null);
  const mine = (id) => all().filter((c) => c.user === id);
  // One at a time and one for all who ask meanwhile: two calls of one phone get the same answer.
  const running = new Map();
  const once = (key, fn) => {
    if (!running.has(key)) running.set(key, fn().finally(() => running.delete(key)));
    return running.get(key);
  };
  // Nothing is asked of a space whose sandbox is dead. It answers nobody, and the question goes to the address it
  // had, where it hangs until it is given up. The timers below ask by themselves for as long as a link is open or
  // a phone has to go, so whether it is dead is asked here, for every question, and not by whoever has one.
  const gate = async (id, p, method = 'GET', b = null) => {
    try { if ((await spaces.status(id)).stuck) return null; const r = await spaces.gate(id, `/gate/relay${p}`, { method, body: b }); return r && r.json ? r : null; } catch { return null; }
  };

  // ── a space, up and on the relay ─────────────────────────────────────────────────────────
  // → { state: 'up', g } | 'making' | 'waking' | 'failed' | 'stuck' | 'off'. Each call takes the next step
  // that is due and returns; whoever asked asks again. A space that is not up three minutes after
  // somebody began to wait for it is said to have failed, and is still tried.
  const since = new Map(), tried = new Map();
  // `why` goes to the server's log once, when it is said to have failed: the person is told only that,
  // and whoever has to look at it has nothing else to go by.
  function notYet(u, state, why) {
    const w = since.get(u.id), going = w && w.seen + 60 > now();
    const from = going ? w.from : now(), failed = now() - from >= PATIENCE;
    if (failed && !(going && w.said)) console.error(`app: the space of ${u.id} is not up after ${now() - from} s: ${why}`);
    since.set(u.id, { from, seen: now(), said: failed });
    return { state: failed ? 'failed' : state };
  }
  const bring = (u) => once(`up:${u.id}`, async () => {
    const was = mine(u.id).some((c) => c.paired) ? 'waking' : 'making', again = people.restart.of(u.id);
    // Being stopped at the person's wish: what it answers now is not that it is up. And the wait for it is
    // counted from there, not from when somebody began to wait for a space that hung.
    if (again && (since.get(u.id)?.from ?? Infinity) < now() - again.since) since.delete(u.id);
    if (again?.working) return { state: was };
    let s;
    try { s = await spaces.status(u.id); } catch (e) { return notYet(u, was, `status: ${e.message}`); }
    // Asked after the await: an account closed or deleted meanwhile must not have its space started.
    const live = () => { const x = store.find(u.id); return !!x && !x.disabled && !people.leaving(u.id); };
    if (!live()) return { state: 'off' };
    // Its sandbox is dead (spaces.mjs). Asking again does nothing for it, so it is said at once, unless its
    // person has just asked for it to be restarted: then root is about to end it.
    if (s.stuck) return { state: again?.going && !again.late ? was : 'stuck' };
    try {
      // Only a live account comes this far, so a space that is down was not stopped by an admin:
      // it slept, or the machine was restarted.
      if (s.state === 'absent') { if (due(`make:${u.id}`)) await spaces.create(u.id).catch((e) => { if (e.status !== 409) throw e; }); return notYet(u, was, 'it was not made'); }
      if (['stopped', 'archived', 'asleep'].includes(s.state)) { if (due(`make:${u.id}`)) await spaces.start(u.id); return notYet(u, was, `it is ${s.state}`); }
    } catch (e) { return notYet(u, was, `${s.state === 'absent' ? 'create' : 'start'}: ${e.message}`); }
    if (s.state !== 'running') return notYet(u, was, `it is ${s.state}`);
    let g = (await gate(u.id, ''))?.json;
    if (!g || typeof g.joined !== 'boolean') return notYet(u, was, 'its gate does not answer');
    if (!g.joined) {
      if (!live()) return { state: 'off' };
      if (due(`join:${u.id}`)) await join(u);
      g = (await gate(u.id, ''))?.json;
      if (!g?.joined) return notYet(u, was, 'it did not join the relay');
    }
    if (typeof g.machine === 'string' && u.machine !== g.machine) { u.machine = g.machine; store.save(); }
    settle(u, g);
    if (!g.up) return notYet(u, was, 'its link to the relay is not up');
    since.delete(u.id); people.restart.done(u.id);
    return { state: 'up', g };
  });
  // Ten seconds between two tries of the same thing, whoever asks and however often.
  const due = (key) => { if ((tried.get(key) || 0) + 10 > now()) return false; tried.set(key, now()); return true; };
  async function join(u) {
    try {
      const r = await gate(u.id, '/join', 'POST', { code: await relay.invite(`space-${u.id}`) });
      if (r?.status !== 200) console.error(`app: ${u.id} did not join the relay: ${r ? r.status : 'no answer'}`);
    } catch (e) { console.error(`app: no invite for ${u.id}: ${e.message}`); }
  }

  // ── who has paired ───────────────────────────────────────────────────────────────────────
  // At most one claim of a person has a link open, so a phone that was not there before is its.
  function settle(u, g) {
    const phones = Array.isArray(g?.phones) ? g.phones : [];
    let shuts = false, came = null, go = [];
    // Its first answer since: no phone that came later is in it, because a link is made only after this.
    if (u.evict?.includes('*') && Array.isArray(g?.phones)) evict(u, phones.map((p) => p.id), true);
    change((list) => {
      const c = list.find((x) => x.user === u.id && x.before);
      if (!c) return false;
      const p = phones.filter((x) => x.paired && !c.before.includes(x.id)).at(-1);
      if (!p) {
        if (c.until + LATE > now()) return false;
        c.before = null; c.until = null;
        return true;
      }
      came = c; shuts = !!c.shuts && !c.paired;
      // Who goes. After a phone was LOST (the owner's code), every phone there was: whoever has it may
      // have let in another. Else only the phone this server let in before, by whichever claim: one the
      // person paired themselves, from inside their space, is theirs to put out.
      const ours = list.filter((x) => x.user === u.id && !x.out && x.phone).map((x) => x.phone);
      go = phones.map((x) => x.id).filter((id) => id !== p.id && (shuts || ours.includes(id)));
      Object.assign(c, { before: null, until: null, phone: p.id, paired: c.paired || now() });
      for (const x of list) if (x !== c && x.user === u.id && !x.out) x.out = now();
      return true;
    });
    if (!came) return;
    evict(u, go);
    // The passkeys and sign-ins of a person who came back with a code of the owner's: whoever has
    // the lost phone may have those too. With a code of their own, only what the phone that goes let in.
    if (shuts) people.keysOut(u.id); else people.linksOut(u.id, go, came.asked);
    audited({ user: u.id, verb: 'phone', subject: u.name, result: 'ran' });
    putOut(u.id);
  }
  // `known`: '*' has been read, and is these.
  function evict(u, ids, known = false) {
    const all = new Set([...(u.evict || []), ...ids]);
    if (known) all.delete('*');
    if (all.size) u.evict = [...all]; else delete u.evict;
    store.save();
  }
  // Every phone that is to go, until the space says it is gone.
  const putOut = (id) => once(`out:${id}`, async () => {
    for (;;) {
      const u = store.find(id), phone = u?.evict?.find((x) => x !== '*');
      if (!phone) break;
      const r = await gate(id, '/revoke', 'POST', { id: phone });
      if (r?.status !== 200) break;
      if (u.evict) { u.evict = u.evict.filter((x) => x !== phone); evict(u, []); }
    }
    const u = store.find(id);
    if (!u) return;
    if (u.evict || u.held) watch(id);
    if (u.evict && !u.disabled) await hold(u);
    else if (u.held && !u.evict) {
      u.held = 'asked';
      await relay.open(`space-${id}`);
      if (!u.evict) { delete u.held; store.save(); }
    }
    said.delete(id);
  }).catch((e) => { if (!said.has(id)) console.error(`app: ${e.message}`); said.add(id); });
  const said = new Set();     // tried again every few seconds, and written down once
  // 'asked' is written before it is: a restart in between leaves a link to open, not one that nobody
  // knows is held. 'yes' once the relay has said so.
  async function hold(u) {
    if (!relay || !u.evict || u.held === 'yes') return;
    u.held = 'asked'; store.save();
    await relay.hold(`space-${u.id}`);
    u.held = 'yes'; store.save();
  }
  const watching = new Set();
  function watch(id) {
    if (watching.has(id)) return;
    watching.add(id);
    const look = async () => {
      const u = store.find(id);
      if (!u || u.disabled || !(u.evict || u.held || mine(id).some((c) => c.before))) { watching.delete(id); return; }
      const g = (await gate(id, ''))?.json;
      if (g) settle(u, g);
      if (u.evict || u.held) await putOut(id);
      setTimeout(look, pollMs).unref();
    };
    setTimeout(look, pollMs).unref();
  }

  // ── start ────────────────────────────────────────────────────────────────────────────────
  // A new claim: the code, then a place of it, the account and the claim, in one step with nothing
  // awaited. → the claim's hash, or null when it was answered.
  async function take(res, b, hash, ip) {
    const f = orFull(await codes.find(b.code, ip));
    if (f.why) return codeNo(res, f), null;
    if (f.row.kind === 'browser') return codeNo(res, { why: 'code' }), null;
    const name = cleanName(b.name);
    if (!f.row.person && !name) return no(res, 400, 'name'), null;
    const ids = await people.takenIds();
    // The same phone's other call may have come through while these were awaited.
    if (personOf(known(hash))) return hash;
    const g = orFull(codes.byId(f.row.id));
    if (g.why) return codeNo(res, g.why === 'ended' ? { why: 'code' } : g), null;
    const add = (user) => {
      if (!codes.spend(g.row.id, user)) throw err(409, 'code.no.used');
      change((list) => {
        const i = list.findIndex((c) => c.hash === hash);
        if (i >= 0) list.splice(i, 1);
        list.push({ hash, user, code: g.row.id, at: now(), ...(g.row.person ? { back: true, shuts: g.row.shuts !== false, ...(g.row.from ? { asked: g.row.from } : {}) } : {}) });
      });
    };
    if (g.row.person) {
      add(g.row.person);
      audited({ user: g.row.person, verb: 'phone_new', subject: store.find(g.row.person).name, ip, result: 'ran' });
    } else people.seat({ name, ids, take: add, ip, lang: b.lang, output: t('code.by', { label: g.row.label }) });
    return hash;
  }

  // The link, for the claim that asks now: one that another claim of the same person was given ends.
  // Two phones of one person that ask at once are served one after the other: the gate gives its links
  // in the order it is asked, and the claim that is watched has to be the one whose link is good.
  const line = new Map();
  const linkFor = (u, hash) => once(`link:${hash}`, () => {
    const p = (line.get(u.id) || Promise.resolve()).then(() => link(u, hash));
    line.set(u.id, p.catch(() => {}));
    return p;
  });
  async function link(u, hash) {
    const g = (await gate(u.id, ''))?.json;
    if (!g?.up) return null;
    settle(u, g);
    const c = known(hash);
    if (!c || c.gone || c.out || (c.paired && now() - c.paired >= HOUR)) return 'paired';
    // Written before the link exists. Asked for first, a restart in between would leave a phone
    // that pairs and that nobody is watching for.
    change((list) => {
      for (const x of list) if (x.user === u.id && x.before) { x.before = null; x.until = null; }
      const x = list.find((y) => y.hash === hash);
      x.before = g.phones.filter((p) => p.paired).map((p) => p.id); x.until = now() + 600;
    });
    watch(u.id);
    const r = await gate(u.id, '/pair', 'POST', { name: u.name });
    if (r?.status !== 200 || typeof r.json.link !== 'string') return null;
    change((list) => { const x = list.find((y) => y.hash === hash); if (!x?.before) return false; x.until = Number(r.json.expires_at) || x.until; });
    return { link: r.json.link, until: Number(r.json.expires_at) || now() + 300 };
  }

  async function start(res, b, hash, ip) {
    let c = known(hash);
    if (!personOf(c)) { hash = await take(res, b, hash, ip); if (!hash) return; c = known(hash); }
    const u = personOf(c);
    if (u.disabled) return no(res, 410, 'off');
    if (c.out || (c.paired && now() - c.paired >= HOUR)) return no(res, 409, 'paired');
    const until = Date.now() + waitMs;
    for (;;) {
      const s = await bring(u);
      if (s.state === 'off') return no(res, 410, 'off');
      if (s.state === 'failed' || s.state === 'stuck') return no(res, 502, 'space', s.state === 'stuck');
      if (s.state === 'up') {
        const l = await linkFor(u, hash);
        if (l === 'paired') return no(res, 409, 'paired');
        if (l) return send(res, 200, { ok: true, state: 'ready', ...l, name: u.name, back: !!c.back });
      }
      if (Date.now() + 700 > until) return send(res, 202, { ok: true, state: 'making', again: AGAIN });
      await delay(700);
    }
  }

  // ── state, delete ────────────────────────────────────────────────────────────────────────
  async function state(c) {
    const u = personOf(c);
    if (!u) return { state: 'gone' };
    if (c.out) return { state: 'new-phone' };
    if (u.disabled) return { state: 'off' };
    const s = (await bring(u)).state;
    // A word more beside the one every app knows: it is being started, and because its person asked for it.
    if ((s === 'waking' || s === 'making') && people.restart.of(u.id)?.going) return { state: 'waking', restarting: true, again: AGAIN };
    // `failed` with a word more: an app that does not know the word still says that we have to look at it.
    if (s === 'stuck') return { state: 'failed', stuck: true, again: 30 };
    return s === 'up' ? { state: 'ready', again: AGAIN } : s === 'off' ? { state: 'gone' } : { state: s, again: s === 'failed' ? 30 : AGAIN };
  }
  // "Restart my space": whose is what the claim says. A code for a lost phone, not used yet to pair one, is no
  // power over the space either.
  async function restart(res, c) {
    const u = personOf(c);
    if (!u) return no(res, 410, 'gone');
    if (c.out) return no(res, 409, 'new-phone');
    if (u.disabled) return no(res, 410, 'off');
    if (c.back && !c.paired) return no(res, 409, 'not-paired');
    const r = await people.restart.ask(u);
    if (r.wait) return send(res, 429, { ok: false, why: 'limited', wait: r.wait }, { 'Retry-After': String(r.wait) });
    if (r.failed) return no(res, 502, 'space');
    send(res, 202, { ok: true, state: 'waking', restarting: true, again: AGAIN });
  }
  async function remove(res, c) {
    if (c?.gone) return send(res, 200, { ok: true, state: 'deleted' });
    const u = personOf(c);
    if (!u) return send(res, 200, { ok: true, state: 'gone' });
    if (c.out) return no(res, 409, 'new-phone');
    // A code for a lost phone, not used yet to pair one, is no power over the account.
    if (c.back && !c.paired) return no(res, 409, 'not-paired');
    try { await people.leave(u); }
    catch (e) { return no(res, e.status === 409 ? 409 : 502, e.status === 409 ? 'last-admin' : 'space', e.status === 503); }
    send(res, 200, { ok: true, state: 'deleted' });
  }

  // A browser beside the phone: a link that makes a passkey for this account, fifteen minutes, once.
  // It is good for as long as the claim is, and only for a phone that has paired: a claim that has not
  // could otherwise open the account from a browser before the space ever saw its phone.
  async function browser(res, c, again = false) {
    const u = personOf(c);
    if (!u) return no(res, 410, 'gone');
    if (c.out) return no(res, 409, 'new-phone');
    if (u.disabled) return no(res, 410, 'off');
    // The app asks as soon as it has paired, and the server's own look comes every few seconds.
    if (!c.paired && !again) { const g = (await gate(u.id, ''))?.json; if (g) settle(u, g); return browser(res, known(c.hash), true); }
    if (!c.paired) return no(res, 409, 'not-paired');
    const r = await people.ownLink(u, c.phone);
    if (r.gone) return no(res, 409, 'new-phone');
    if (r.wait) return send(res, 429, { ok: false, why: 'limited', wait: r.wait }, { 'Retry-After': String(r.wait) });
    audited({ user: u.id, verb: 'browser_link', subject: u.name, result: 'ran' });
    send(res, 200, { ok: true, url: r.link, left: r.until - now() });
  }

  // `why` and no sentence: the app has words of its own for each, in the person's language.
  const no = (res, status, why, stuck = false) => { send(res, status, { ok: false, why, ...(stuck ? { stuck } : {}) }); };
  // True when answered. The version comes before everything: an app from a store lives for months
  // beside a server that goes on, and one that is too old must spend nothing and be told so.
  async function route(req, res, p, ip) {
    const verb = /^\/api\/app\/(start|state|browser|restart|delete)$/.exec(p)?.[1];
    if (!relay || !verb || req.method !== 'POST') return false;
    const b = await body(req);
    if (b?.v !== APP_V) return no(res, 426, 'update'), true;
    if (typeof b.claim !== 'string' || !CLAIM_RE.test(b.claim)) return no(res, 400, 'claim'), true;
    const hash = sha256(b.claim);
    if (verb === 'start') await start(res, b, hash, ip);
    else if (verb === 'state') send(res, 200, { ok: true, ...(await state(known(hash))) });
    else if (verb === 'browser') await browser(res, known(hash));
    else if (b.confirm !== true) no(res, 400, 'confirm');
    else if (verb === 'restart') await restart(res, known(hash));
    else await remove(res, known(hash));
    return true;
  }

  // The account is gone, whoever deleted it: its claims become a mark that answers "deleted" for 30
  // days, with nothing in it of whose they were.
  function forgot(id) {
    change((list) => {
      let hit = false;
      list.forEach((c, i) => { if (c.user === id) { list[i] = { hash: c.hash, gone: now() }; hit = true; } });
      return hit;
    });
    since.delete(id);
  }
  // Everybody whose phone this server put on the relay is out of it: a passkey made with a code of
  // the owner's, in a browser, does for the lost phone what a new phone does.
  // At once, whatever the space does: it may sleep, and its phones go when it can be asked.
  function phonesOut(u) {
    change((list) => { for (const c of list) if (c.user === u.id) { c.out = c.out || now(); c.before = null; c.until = null; } });
    evict(u, ['*']);
    watch(u.id);
    gate(u.id, '').then((r) => { if (r) settle(u, r.json); return putOut(u.id); }).catch((e) => console.error(`app: ${e.message}`));
  }
  // Hourly: marks past their 30 days, and people who took a place and never paired a phone. Their
  // space goes and the code's place is free again. Only when the space itself says that nobody
  // paired, or there is none: a space that does not answer proves nothing.
  async function sweep() {
    change((list) => { const keep = list.filter((c) => !c.gone || c.gone + GONE > now()); if (keep.length === list.length) return false; list.splice(0, list.length, ...keep); });
    for (const c of all().filter((x) => !x.gone && !x.paired && x.at + UNUSED <= now())) {
      const u = store.find(c.user);
      if (!u) continue;
      let s; try { s = await spaces.status(u.id); } catch { continue; }
      if (s.state !== 'absent') { const g = (await gate(u.id, ''))?.json; if (!g || !Array.isArray(g.phones)) continue; settle(u, g); }
      const x = known(c.hash);
      if (!x || x.paired || x.gone) continue;
      if (c.back) { change((list) => { list.splice(list.findIndex((y) => y.hash === c.hash), 1); }); codes.giveBack(c.code, u.id); continue; }
      if (people.hasKey(u.id)) continue;
      try { await people.leave(u, { unused: true }); codes.giveBack(c.code, null); change((list) => { list.splice(list.findIndex((y) => y.hash === c.hash), 1); }); }
      catch (e) { console.error(`app: ${u.id}: ${e.message}`); }
    }
  }
  // What a stopped server left open: links somebody may be pairing with, phones still to be put out.
  function resume() { for (const id of new Set([...all().filter((c) => c.before).map((c) => c.user), ...store.list.filter((u) => u.evict || u.held).map((u) => u.id)])) watch(id); }

  return { on: !!relay, route, sweep, resume, forgot, phonesOut, hold, watch };
}
