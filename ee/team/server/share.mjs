// ee/team/server/share.mjs: one person shares a COPY of a ghost they made with one teammate.
// Under the ghostfleet Team License (ee/LICENSE). Spaces mode only (GFW_SPACES=1).
//
// The path is the maker's space, then this server, then the teammate's space, and nothing else:
// no space talks to another, nothing is mounted in two, and no port is opened for it. This server
// asks the MAKER's space for the bundle of one of their ghosts (lib/ghosts.mjs shareOut, through
// the gate's /gate/share/out), keeps it as an offer addressed to one teammate, and on Accept hands
// it to the TEAMMATE's space, which makes the ghost from it (shareIn). The bundle is checked when
// it is written, here when it arrives, and again where it is made (lib/ghost-bundle.mjs).
//
// Whose space each half runs in is decided by who is signed in, as in the relay (spaces.mjs):
//   - an offer reads only the signed-in person's own space, so the ghost they name is one of
//     theirs or nothing, and a copy somebody shared with them is refused there (shareOut);
//   - it goes to one person of THIS server, who is not the sender and not deactivated: an id from
//     another Team server is nobody here;
//   - Accept and Decline are the addressee's only, Take back the sender's only; anybody else gets
//     the same 404 as an offer that does not exist.
// Accept is refused without the teammate's Claude (people.mjs claudeFirst) and when their space
// has no room for another ghost (lib/ghosts.mjs needRoom), in the words those gates already use.
// An offer is open for seven days. Once answered or expired, the bundle is dropped: what this
// server keeps is what the offer said came (names and rules, never a file's text), so a take-back
// can be checked against it.
//
// Take back NARROWS, and only that: the sender names allows they gave, and the teammate's space
// removes each one that is still marked as theirs (shareBack), or refuses the lot. There is no
// way to send a rule this way, so nobody adds or widens anything across spaces. Every offer,
// answer, expiry and take-back is a row in the activity log; a refusal is a refused row.
import crypto from 'node:crypto';
import { checkBundle, summaryOf } from '../../../lib/ghost-bundle.mjs';
import { t } from '../shared/i18n/index.js';

export const OFFER_DAYS = 7;
export const OPEN_PER_PERSON = 20;
const DAY = 86400 * 1000;
const KEEP_CLOSED_DAYS = 30;
const OFFER_ID = /^[a-f0-9]{16}$/;

export function createShare({ store, spaces, audit, readJson, writeJson, body, send, claudeFirst = null, clock = () => Date.now() }) {
  const now = () => { const v = clock(); return typeof v === 'number' ? v : v.getTime(); };
  let offers = (readJson('offers.json', { offers: [] })?.offers || []).filter(o => o && OFFER_ID.test(String(o.id)));
  const save = () => writeJson('offers.json', { offers });
  const busy = new Set();
  const say = (res, status, key, vars, more = {}) => send(res, status, { ok: false, text: t(key, vars), ...more });
  const person = (id) => store.list.find(u => u.id === id) || null;
  const nameOf = (u) => u?.name || u?.id || '';

  // Expiry is read, not timed: an offer past its seven days is expired the first time anything
  // looks at it, with one audit row, and its bundle goes with it.
  function sweep() {
    const n = now();
    let changed = false;
    for (const o of offers) {
      if (o.state === 'open' && n >= o.expires) {
        o.state = 'expired'; o.decidedAt = n; delete o.bundle; changed = true;
        audit({ user: o.from.id, verb: 'share_expire', subject: `${o.ghost.name} → ${o.to.name}`, result: 'ran', output: `offer ${o.id} expired after ${OFFER_DAYS} days` });
      }
    }
    const before = offers.length;
    offers = offers.filter(o => o.state === 'open' || o.state === 'accepted' || n - (o.decidedAt || o.at) < KEEP_CLOSED_DAYS * DAY);
    if (changed || offers.length !== before) save();
  }
  const forMe = (o) => ({ id: o.id, at: o.at, expires: o.expires, state: o.state, from: { id: o.from.id, name: o.from.name },
    to: { id: o.to.id, name: o.to.name }, ghost: o.ghost, what: o.what, ...(o.copy ? { copy: o.copy } : {}), back: o.back || [] });
  const refused = (me, verb, subject, output) => audit({ user: me.id, verb, subject, result: 'refused', output: String(output || '').slice(0, 300) });
  // What a space answered, as it answered it: its status, its words in both languages, the file
  // a refusal names, and a memory gate's figures. Never the bundle.
  const relayed = (r) => {
    const j = r.json && typeof r.json === 'object' ? r.json : {};
    const { bundle, ...rest } = j;
    return { ok: false, ...rest, text: rest.text || t('people.err.space') };
  };

  async function route(req, res, url, me) {
    const p = url.pathname, m = req.method;
    if (p !== '/api/share' && !p.startsWith('/api/share/')) return false;
    sweep();

    // Who an offer can go to: everybody else on this server who is still here.
    if (p === '/api/share/people' && m === 'GET') {
      send(res, 200, { ok: true, people: store.list.filter(u => u.id !== me.id && !u.disabled).map(u => ({ id: u.id, name: nameOf(u), color: u.color || null })) });
      return true;
    }
    if (p === '/api/share/offers' && m === 'GET') {
      send(res, 200, { ok: true,
        incoming: offers.filter(o => o.to.id === me.id && o.state === 'open').map(forMe),
        sent: offers.filter(o => o.from.id === me.id).map(forMe) });
      return true;
    }
    if (m !== 'POST') return say(res, 404, 'share.err.noPath'), true;
    const b = await body(req);

    // What would go, before anything is sent: the maker's own space answers with the bundle, or
    // with the file it refused and why, and only the summary comes back.
    if (p === '/api/share/look' || p === '/api/share/offer') {
      const slug = typeof b.slug === 'string' ? b.slug : '';
      let to = null;
      if (p === '/api/share/offer') {
        const id = typeof b.to === 'string' ? b.to : '';
        if (id === me.id) { refused(me, 'share_offer', slug, 'to themselves'); return say(res, 400, 'share.err.self'), true; }
        to = person(id);
        if (!to || to.disabled) { refused(me, 'share_offer', slug, 'to nobody on this server'); return say(res, 404, 'share.err.nobody'), true; }
        const open = offers.filter(o => o.from.id === me.id && o.state === 'open');
        if (open.length >= OPEN_PER_PERSON) { refused(me, 'share_offer', slug, 'too many open offers'); return say(res, 409, 'share.err.tooMany', { n: OPEN_PER_PERSON }), true; }
        if (open.some(o => o.ghost.slug === slug && o.to.id === to.id)) return say(res, 409, 'share.err.already', { name: nameOf(to) }), true;
      }
      let r;
      try { r = await spaces.gate(me.id, '/gate/share/out', { method: 'POST', body: { slug } }); }
      catch (e) { return send(res, e.status || 502, { ok: false, text: e.status ? e.message : t('people.err.space') }), true; }
      if (r.status !== 200 || !r.json?.bundle) {
        if (to) refused(me, 'share_offer', slug, r.json?.text);
        return send(res, r.status >= 400 ? r.status : 502, relayed(r)), true;
      }
      let bundle;
      try { bundle = checkBundle(r.json.bundle); }
      catch (e) {
        if (to) refused(me, 'share_offer', slug, e.message);
        return send(res, e.status || 422, { ok: false, text: e.message, ...(e.json || {}) }), true;
      }
      const what = summaryOf(bundle);
      if (!to) return send(res, 200, { ok: true, what }), true;
      const o = { id: crypto.randomBytes(8).toString('hex'), at: now(), expires: now() + OFFER_DAYS * DAY, state: 'open',
                  from: { id: me.id, name: nameOf(me) }, to: { id: to.id, name: nameOf(to) },
                  ghost: { slug, name: bundle.ghost.name, color: bundle.ghost.color }, what, bundle };
      offers.push(o); save();
      audit({ user: me.id, verb: 'share_offer', subject: `${o.ghost.name} → ${o.to.name}`, result: 'ran',
              output: `${what.skills.length} skill(s), ${what.routines.length} routine(s), ${what.rules.length} rule(s), ${what.allows.length} allow(s)` });
      send(res, 200, { ok: true, offer: forMe(o), text: t('share.sent', { name: o.to.name }) });
      return true;
    }

    const id = typeof b.id === 'string' && OFFER_ID.test(b.id) ? b.id : null;
    const o = id ? offers.find(x => x.id === id) : null;

    if (p === '/api/share/accept' || p === '/api/share/decline') {
      const verb = p === '/api/share/accept' ? 'share_accept' : 'share_decline';
      if (!o || o.to.id !== me.id) { refused(me, verb, id || '-', 'no such offer for them'); return say(res, 404, 'share.err.noOffer'), true; }
      const subject = `${o.ghost.name} ← ${o.from.name}`;
      if (o.state === 'expired') { refused(me, verb, subject, 'expired'); return say(res, 410, 'share.err.expired', { name: o.from.name, days: OFFER_DAYS }), true; }
      if (o.state !== 'open') return say(res, 409, 'share.err.answered'), true;
      if (busy.has(o.id)) return say(res, 409, 'share.err.busy'), true;
      if (verb === 'share_decline') {
        o.state = 'declined'; o.decidedAt = now(); delete o.bundle; save();
        audit({ user: me.id, verb, subject, result: 'ran', output: `offer ${o.id}` });
        return send(res, 200, { ok: true, text: t('share.declined', { name: o.from.name }) }), true;
      }
      const no = claudeFirst ? await claudeFirst(me) : null;
      if (no) { refused(me, verb, subject, no.json?.text); return send(res, no.status, no.json), true; }
      const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 40) : null;
      busy.add(o.id);
      try {
        let r;
        try { r = await spaces.gate(me.id, '/gate/share/in', { method: 'POST', body: { bundle: o.bundle, from: o.from, offer: o.id, ...(name ? { name } : {}) } }); }
        catch (e) { refused(me, verb, subject, e.message); return send(res, e.status || 502, { ok: false, text: e.status ? e.message : t('people.err.space') }), true; }
        if (r.status !== 200 || !r.json?.ghost) { refused(me, verb, subject, r.json?.text); return send(res, r.status >= 400 ? r.status : 502, relayed(r)), true; }
        o.state = 'accepted'; o.decidedAt = now(); delete o.bundle;
        o.copy = { slug: r.json.ghost.slug, name: r.json.ghost.name };
        save();
        audit({ user: me.id, verb, subject, result: 'ran', output: `made ${o.copy.name}` });
        send(res, 200, { ok: true, ghost: r.json.ghost, started: r.json.started, text: r.json.text });
        return true;
      } finally { busy.delete(o.id); }
    }

    if (p === '/api/share/back') {
      if (!o || o.from.id !== me.id) { refused(me, 'share_back', id || '-', 'no such offer of theirs'); return say(res, 404, 'share.err.noOffer'), true; }
      const subject = `${o.ghost.name} → ${o.to.name}`;
      if (o.state !== 'accepted' || !o.copy) return say(res, 409, 'share.err.notAccepted', { name: o.to.name }), true;
      const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).filter(x => typeof x === 'string'))];
      const gave = new Set((o.what?.allows || []).map(x => x.id));
      // Only what this offer carried, and only its allows: an Ask-first rule taken away would let
      // the copy do without asking, and this route never widens. The space asks the same again.
      if (!ids.length || ids.some(x => !gave.has(x))) { refused(me, 'share_back', subject, 'not something they gave'); return say(res, 403, 'share.err.notGiven'), true; }
      let r;
      try { r = await spaces.gate(o.to.id, '/gate/share/back', { method: 'POST', body: { slug: o.copy.slug, from: me.id, ids } }); }
      catch (e) { refused(me, 'share_back', subject, e.message); return send(res, e.status === 503 ? 409 : e.status || 502, { ok: false, text: t('share.err.away', { name: o.to.name }) }), true; }
      if (r.status !== 200) { refused(me, 'share_back', subject, r.json?.text); return send(res, r.status >= 400 ? r.status : 502, relayed(r)), true; }
      const taken = Array.isArray(r.json?.taken) ? r.json.taken : [];
      o.back = [...new Set([...(o.back || []), ...taken.map(x => x.id), ...(r.json?.already || [])])];
      save();
      audit({ user: me.id, verb: 'share_back', subject, result: 'ran', output: taken.length ? `took back: ${taken.map(x => x.says).join('; ')}` : 'nothing left to take back' });
      send(res, 200, { ok: true, taken, offer: forMe(o), text: t('share.taken', { name: o.to.name, n: taken.length }) });
      return true;
    }
    return say(res, 404, 'share.err.noPath'), true;
  }
  return { route, sweep };
}
