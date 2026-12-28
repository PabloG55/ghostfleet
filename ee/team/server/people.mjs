// server/people.mjs — who is in the company, in spaces mode (GFW_SPACES=1, docs/ghosts-team.md
// §4 to §6). Each person has a container of their own (`spaces`, the provisioner's client), and
// this file is how a person gets one, signs in to it, and leaves:
//
//   invite      an admin makes a link; only the sha256 of its token is kept; 7 days, once. Not on a
//               hosted server, where only the console's (invite-admin) lets anybody in
//   code        an admin makes a code for whoever it is given to: N people, until a date (codes.mjs)
//   from the app  the same code, a name, and the space pairs with the phone (app-door.mjs)
//   sign up     a name and a passkey, by either; then the account and its space
//   sign in     a passkey and nothing else; there are no passwords in spaces mode
//   deactivate  disabled, logins dropped, passkeys refused, the space stopped, then archived
//   reactivate  within the retention window: the space starts again from its kept volume
//   delete now  the space and its volume, then the account and its passkeys; the seat is free
//   the sweep   hourly and at start: archived longer than GFW_RETENTION_DAYS is removed
//
// `spaces` and `clock` are arguments, so every row runs against a recording fake of each. The
// clock returns a Date or milliseconds.
//
// A PERSON REACHES ONLY THEIR OWN SPACE. No route here takes a parameter that names whose space,
// usage or login: it is always the signed-in person's own, and an admin route answers anyone
// else with the same 404 as a path that does not exist. What the admin sees of a person's space
// is numbers copied out one by one (tokens per day, the last turn's time), never the gate's
// answer as it came: a ghost's name, a message, a file or a key cannot ride along with them.
//
// THE CLAUDE LOGIN CODE (Connect Claude, §6) passes through /api/space/login/code as a value in
// memory and nothing else: it is not logged, audited, stored, put in an error or echoed back.
// The audit row says "login code relayed". The container side is ee/ghosts-team/space/login.mjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createPasskeys } from './passkey.mjs';
import { slug, hashPw, selfUser, COLORS } from './users.mjs';
import { isAdmin, GLOBAL_ROLES } from './access.mjs';
import { createCodes, createCode, turnOff, dropOld, codeLink, PEOPLE_MAX, DAYS_MAX } from './codes.mjs';
import { createAppDoor } from './app-door.mjs';
import { createRestart } from './restart.mjs';
import { t, locale } from '../shared/i18n/index.js';

export const INVITE_TTL = 7 * 86400;
export const ACTIVITY_DAYS = 30;               // how long a hosted server keeps who did what
export const DAY = 86400;
// The provisioner's id rule (docs/ghosts-team.md §1): 1 to 32 characters, lowercase letters,
// digits and inner hyphens. A user id IS the space id, so an account is never made with one
// the provisioner would refuse.
export const ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const NAME_MAX = 60;
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const toSec = (v) => Math.floor((v instanceof Date ? v.getTime() : Number(v)) / 1000);
// archivedAt as the provisioner gives it: seconds, milliseconds or an ISO date.
export function secondsOf(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? (v > 1e12 ? Math.floor(v / 1000) : Math.floor(v)) : null;
  const n = Date.parse(String(v));
  return Number.isFinite(n) ? Math.floor(n / 1000) : null;
}

// A user id from a name: the slug, cut to the provisioner's 32, and made unique with -2, -3…
// cut again so the suffix fits. `taken` is every id in use (accounts and spaces alike).
// `hosted`: a random one, with nothing of the person in it. An id is written into names that outlive a
// request (a container, a log of the machine), and there it would be somebody's name.
export function spaceId(name, taken, hosted = false) {
  if (hosted) for (;;) { const id = `p-${crypto.randomBytes(6).toString('hex')}`; if (!taken.has(id)) return id; }
  const trim = (s, n) => s.slice(0, n).replace(/-+$/, '');
  let base = trim(slug(name), 32);
  if (!base || !/^[a-z0-9]/.test(base)) base = 'person';
  for (let n = 1; n < 10000; n++) {
    const sfx = n === 1 ? '' : `-${n}`;
    const id = trim(base, 32 - sfx.length) + sfx;
    if (ID_RE.test(id) && !taken.has(id)) return id;
  }
  throw new Error('no free id');
}

// ── invites: GFW_DATA/<mode>/invites.json, the token's hash and nothing that opens it ────────
const INVITES = 'invites.json';
export function readInvites(dir) {
  try { const v = JSON.parse(fs.readFileSync(path.join(dir, INVITES), 'utf8')); return Array.isArray(v.invites) ? v.invites : []; }
  catch { return []; }
}
export function writeInvites(dir, list) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, INVITES), tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ invites: list }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
export const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
// Makes an invite and returns its token: the only time the token exists outside the link. Used by
// the admin's route and by admin-cli.mjs invite-admin, which writes the same file.
export function createInvite(dir, { name, role = 'member', by, now }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const invite = { id: crypto.randomBytes(6).toString('hex'), hash: sha256(token), name: cleanName(name), role,
                   by: by || 'console', created: now, expires: now + INVITE_TTL, used: null, revoked: false };
  writeInvites(dir, [...readInvites(dir), invite]);
  return { token, invite };
}
export const inviteLink = (origin, token) => `${String(origin).replace(/\/+$/, '')}/join#${token}`;
const inviteView = (i) => ({ id: i.id, name: i.name, role: i.role, by: i.by, created: i.created, expires: i.expires });

// ── passkeys: GFW_DATA/<mode>/passkeys.json, public keys and counters ────────────────────────
const PASSKEYS = 'passkeys.json';
function readPasskeys(dir) {
  try { const v = JSON.parse(fs.readFileSync(path.join(dir, PASSKEYS), 'utf8')); return v && typeof v.creds === 'object' ? v.creds : {}; }
  catch { return {}; }
}
function writePasskeys(dir, creds) {
  const f = path.join(dir, PASSKEYS), tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ creds }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

// The numbers the admin may see of a person's space, copied out one by one from /gate/usage
// ({days: {'YYYY-MM-DD' (UTC): tokens}, lastTurnAt: seconds}). Nothing else of the answer leaves.
export function usageNumbers(json, nowSec) {
  const day = new Date(nowSec * 1000).toISOString().slice(0, 10);
  const days = json && typeof json.days === 'object' && !Array.isArray(json.days) ? json.days : {};
  let today = 0, month = 0;
  for (const [k, v] of Object.entries(days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !Number.isFinite(v) || v < 0) continue;
    if (k === day) today += v;
    if (k.slice(0, 7) === day.slice(0, 7)) month += v;
  }
  const last = Number.isFinite(json?.lastTurnAt) ? Math.floor(json.lastTurnAt) : null;
  return { tokensToday: today, tokensMonth: month, lastTurnAt: last };
}
// What Connect Claude may hand back to the browser: the state, the official address while it
// waits for the code, the account once connected, and an error in login.mjs's own words.
const LOGIN_STATES = new Set(['idle', 'starting', 'waiting-code', 'checking', 'connected', 'failed']);
function loginView(json, code) {
  const j = json && typeof json === 'object' ? json : {};
  const out = { state: LOGIN_STATES.has(j.state) ? j.state : 'failed' };
  if (typeof j.url === 'string' && /^https:\/\//.test(j.url)) out.url = j.url.slice(0, 2048);
  if (typeof j.account === 'string') out.account = j.account.slice(0, 200);
  if (typeof j.error === 'string') out.error = j.error.slice(0, 300);
  if (j.signedIn === true) out.signedIn = true;   // the sign-in from before still works
  // Belt and braces: login.mjs never repeats the code, and if anything ever did, it stops here.
  if (code) for (const k of Object.keys(out)) if (typeof out[k] === 'string' && out[k].includes(code)) out[k] = k === 'state' ? 'failed' : '';
  return out;
}

export function createPeople({ dir, store, spaces, clock = () => Date.now(), audit, license, origin, retentionDays = 30, maxPeople = 0, privacy = null, relay = null,
  hosted = false, contact = null, trial = false, activity = null,
  mintLogin, dropLogins, cookie, idle = 12 * 3600, whoIs, body, send, httpErr, companyKey = null, readJson, writeJson,
  mode = 'real', asUser = () => {}, gateTimeoutMs = 4000, lateMs = 60000, delay = (ms) => new Promise(r => setTimeout(r, ms)) }) {
  const now = () => toSec(clock());
  const keys = createPasskeys({ origin, clock: now });
  // People on a hosted server are told thirty days (its privacy page), so there no setting makes it fewer.
  const WINDOW = Math.max(hosted ? 30 : 1, Number(retentionDays) || 30) * DAY;
  const err = (status, key, vars) => httpErr(status, t(key, vars));
  const audited = (row) => { try { audit(row); } catch {} };

  const invites = () => readInvites(dir);
  const findInvite = (token) => {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { why: 'people.join.bad' };
    const h = sha256(token);
    const i = invites().find(x => x.hash.length === h.length && crypto.timingSafeEqual(Buffer.from(x.hash), Buffer.from(h)));
    // On a hosted server people come in with a code, and the console alone makes an admin: a link that
    // was made in Administration while this was a company's server is not one any more.
    if (!i || i.revoked || (hosted && i.by !== 'console')) return { why: 'people.join.bad' };
    if (i.used) return { why: 'people.join.used' };
    if (i.expires <= now()) return { why: 'people.join.expired' };
    return { i };
  };
  const live = (u) => u && !u.disabled;
  const activeAdmins = () => store.list.filter(u => u.role === 'admin' && !u.disabled);
  const target = (id) => {
    const u = store.find(String(id || ''));
    if (!u) throw err(404, 'err.noPerson');
    return u;
  };

  // ── room: how many people this server is for ──────────────────────────────────────────────
  // Two things can say no, and a person at the door is told the same of both: GFW_MAX_PEOPLE,
  // which is what the machine can carry (0: nobody set it), and the license's seats. Counted as
  // seats are, accounts that are not deactivated. An admin is told which of the two it is.
  const CAP = Number.isInteger(maxPeople) && maxPeople > 0 ? maxPeople : 0;
  const inUse = () => store.list.filter(u => !u.disabled).length;
  const isFull = () => CAP > 0 && inUse() >= CAP;
  function assertRoom(key = 'people.err.full') {
    license.assertCanAdd();
    if (isFull()) throw err(409, key, { n: CAP });
  }
  function roomView() {
    const g = license.gate(), seats = Number.isFinite(g.seats) ? g.seats - g.counted : null;
    const left = [CAP ? CAP - inUse() : null, seats].filter(n => n !== null);
    return { max: CAP || null, used: inUse(), left: left.length ? Math.max(0, Math.min(...left)) : null };
  }

  // ── codes: what the door answers (codes.mjs finds, counts and spends) ─────────────────────
  // (relay: a phone's door too, app-door.mjs, on a server that runs one.)
  const codes = createCodes({ dir, now, onShut: () => audited({ user: '?', verb: 'code_limit', result: 'refused', output: t('code.no.busy', { n: 15 }) }) });
  const CODE_STATUS = { code: 404, used: 409, expired: 410, off: 410, again: 410, ended: 410, limited: 429, full: 503 };
  const nameOf = (id) => store.find(id)?.name || null;
  // `why` is what a page or an app decides by, `text` the same said in words. `until` and `wait`
  // go with it, so that a page can give the date in the person's own time zone and not this one's.
  function codeNo(res, { why, row, wait, everybody }) {
    const until = row && (why === 'full' || why === 'expired') ? row.expires : null;
    const vars = { date: until ? new Date(until * 1000).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) : '', n: Math.max(1, Math.ceil((wait || 0) / 60)) };
    send(res, CODE_STATUS[why], { ok: false, why, text: t(`code.no.${everybody ? 'busy' : why}`, vars), ...(until ? { until } : {}), ...(wait ? { wait } : {}), ...(everybody ? { everybody } : {}) },
      wait ? { 'Retry-After': String(wait) } : {});
    return true;
  }
  // A good code on a server with no room left is not spent, and its person is told until when it works.
  // Somebody who is back has their place already; one whose account is closed is told their code is off.
  const orFull = (f) => (f.row?.person ? (f.why || live(store.find(f.row.person)) ? f : { why: 'off', row: f.row }) : f.row && !f.why && (isFull() || !license.gate().allowed) ? { why: 'full', row: f.row } : f);

  // ── sign-in limits: by address (proxy.mjs decides which address) ─────────────────────────
  const WINDOW_FAIL = 15 * 60;
  const failures = new Map();
  const failed = (ip) => {
    for (const [k, r] of failures) if (r.until <= now()) failures.delete(k);
    const r = failures.get(ip) || { n: 0, until: now() + WINDOW_FAIL }; r.n++; failures.set(ip, r);
  };
  const limited = (ip) => { const r = failures.get(ip); return !!r && r.until > now() && r.n >= 20; };

  function signedIn(res, u, by) {
    u.lastSeen = now(); store.save();
    send(res, 200, { ok: true, user: selfUser(u) }, { 'Set-Cookie': cookie(mintLogin(u, by), idle) });
  }

  // ── the space's state, as the person and the admin see it ───────────────────────────────
  async function spaceList() {
    try { return new Map((await spaces.list()).map(s => [s.id, s])); } catch { return null; }
  }
  const stateOf = (u, s) => {
    if (u.disabled) return 'deactivated';
    if (!s || s.state === 'absent') return 'setting-up';
    if (s.stuck) return 'stuck';
    return s.state === 'running' ? 'active' : s.state === 'archived' || s.state === 'stopped' ? 'stopped' : 'setting-up';
  };
  const untilOf = (u, s) => {
    const at = secondsOf(s?.archivedAt) ?? u.deactivatedAt ?? null;
    return u.disabled && at ? at + WINDOW : null;
  };
  // A sign-up whose create failed (the provisioner was down) is retried from the setting-up
  // screen, at most every 30 seconds per person. So is a live person's space that is stopped:
  // nothing else would start it (reactivating starts it before the account opens, so this is a
  // space the provisioner or the machine stopped), and the screen would wait on it for ever.
  const retried = new Map();
  async function ensureSpace(u) {
    let s;
    try { s = await spaces.status(u.id); } catch { return { state: 'setting-up' }; }
    // Looked up again after the await: a space made for an account that is being deleted would be left behind.
    const due = live(store.find(u.id)) && !going.has(u.id) && !restart.of(u.id)?.working && (retried.get(u.id) || 0) + 30 <= now();
    if (s.state === 'absent' && due) {
      retried.set(u.id, now());
      try { s = await spaces.create(u.id); } catch (e) { if (e.status !== 409) return { state: 'setting-up' }; }
    } else if ((s.state === 'stopped' || s.state === 'archived') && due) {
      retried.set(u.id, now());
      try { s = await spaces.start(u.id); } catch { return { state: 'stopped' }; }
    }
    return { state: stateOf(u, s) };
  }

  // Its sandbox is dead (spaces.mjs): nothing can be done to it until root has ended it, a deletion neither.
  // Asked before anything of the person is touched, so that a refusal has changed nothing.
  const isStuck = async (id) => { try { return !!(await spaces.status(id)).stuck; } catch { return false; } };
  const gone = (e, u) => (e.state === 'stuck' ? err(503, 'people.err.stuckOf', { name: u.name }) : err(502, 'people.err.space'));
  const noGate = (e) => t(e?.state === 'stuck' ? 'spaces.stuck.now' : 'people.err.space');

  async function usageOf(id) {
    try {
      const r = await Promise.race([spaces.gate(id, '/gate/usage', { method: 'GET' }),
        new Promise((_, no) => setTimeout(() => no(new Error('timeout')), gateTimeoutMs).unref?.())]);
      return r && r.status === 200 ? usageNumbers(r.json, now()) : null;
    } catch { return null; }
  }

  // ── leaving ──────────────────────────────────────────────────────────────────────────────
  // In this order, each step before the next, so a failure part-way leaves the person LESS able
  // to act, never more: the account is closed before the container is touched.
  async function deactivate(me, u) {
    if (u.id === me.id) throw err(409, 'err.disableSelf');
    if (u.role === 'admin' && !u.disabled && activeAdmins().length <= 1) throw err(409, 'err.lastAdmin');
    u.disabled = true; u.deactivatedAt = u.deactivatedAt || now(); store.save();
    dropLogins(u.id);
    // Passkeys: an assertion is refused while the account is disabled (signin below).
    let archivedAt = null;
    try {
      await spaces.stop(u.id);
      archivedAt = secondsOf((await spaces.archive(u.id))?.archivedAt);
    } catch (e) {
      audited({ user: me.id, verb: 'deactivate', subject: u.name, about: u.id, result: 'refused', output: t('people.err.closing') });
      closeLater();
      throw err(502, 'people.err.closing');
    }
    if (archivedAt) { u.deactivatedAt = archivedAt; store.save(); }
    audited({ user: me.id, verb: 'deactivate', subject: u.name, about: u.id, result: 'ran', output: t('people.until', { date: new Date((u.deactivatedAt + WINDOW) * 1000).toISOString().slice(0, 10) }) });
  }
  // A closed account whose space could not be stopped then: it runs on behind a closed door, with the phone
  // that is paired with it and whatever its ghosts do by the clock. Nobody can ask for it again, because the
  // account is closed already. So it is tried every minute until it is done, and with every sweep.
  let later = null;
  function closeLater() {
    if (later) return;
    later = setTimeout(async () => { later = null; try { if (await closeAll(await spaces.list())) closeLater(); } catch { closeLater(); } }, lateMs);
    later.unref?.();
  }
  // → how many are still open.
  async function closeAll(list) {
    let left = 0;
    for (const s of list) {
      const u = store.find(s.id), closed = () => u.disabled && !going.has(u.id);
      if (!u || !closed() || !['running', 'stopped'].includes(s.state)) continue;
      try {
        if (s.state === 'running') await spaces.stop(u.id);
        // Opened again meanwhile: its space is started by whoever comes in (ensureSpace). The day the
        // account was closed stays the one that counts: it is what the person was told.
        if (closed()) await spaces.archive(u.id);
      } catch { left++; }
    }
    return left;
  }
  async function reactivate(me, u) {
    const may = () => { if (!store.find(u.id) || (u.deactivatedAt || 0) + WINDOW <= now()) throw err(410, 'people.err.pastWindow'); assertRoom(); };
    if (!u.disabled) return;
    may();
    // Closed with a lost phone still in the space: the relay is told first to take no link of it, or
    // the phone is in the moment the space starts (app-door.mjs). No word from the relay, no start.
    if (u.evict) {
      try { await app.hold(u); } catch (e) { console.error(`people: ${u.id} stays closed: ${e.message}`); throw err(502, 'people.err.space'); }
      if (!u.disabled) return;
      may();
    }
    // The seat is taken before the await, not after: with the start awaited between the seat check
    // and this write, two reactivations racing for the one free seat both passed it. If the space
    // does not start, the seat is given back, and any login made in the meantime goes with it.
    const was = u.deactivatedAt;
    u.disabled = false; delete u.deactivatedAt; store.save();
    try { await spaces.start(u.id); }
    catch (e) {
      u.disabled = true; u.deactivatedAt = was; store.save(); dropLogins(u.id);
      throw gone(e, u);
    }
    app.watch(u.id);
    audited({ user: me.id, verb: 'reactivate', subject: u.name, about: u.id, result: 'ran' });
  }
  // Everything a person comes in with, over at once: passkeys, sign-ins, and the codes they asked for
  // that nobody used yet. Whoever has a lost phone asks for those as fast as they can.
  function keysOut(id) {
    linksOut(id);
    const creds = readPasskeys(dir);
    for (const [k, c] of Object.entries(creds)) if (c.user === id) delete creds[k];
    writePasskeys(dir, creds);
    dropLogins(id);
  }
  // Only what these phones let in: the links they asked for, the passkeys made with one, and the
  // sign-ins of those. `keep` is the passkey of the browser the person asked for the new phone's code in.
  //   A CODE TAKES A MOMENT TO MAKE, and one that was being made when the phone went out would be
  // written after everything was cleared. So each such moment is counted, and ownCode looks again.
  const cut = new Map();
  function linksOut(id, phones = [], keep = null) {
    cut.set(id, (cut.get(id) || 0) + 1);
    codes.endOwn(id);
    const creds = readPasskeys(dir), gone = Object.keys(creds).filter(k => creds[k].user === id && k !== keep && phones.includes(creds[k].from));
    if (!gone.length) return;
    for (const k of gone) delete creds[k];
    writePasskeys(dir, creds);
    dropLogins(id, null, gone);
  }
  // A code for a device of their own (codes.mjs own): in Settings for the phone app, from the app for a
  // browser. Making one costs a slow hash, so somebody who is signed in cannot ask without end.
  const ownMade = new Map();
  async function ownCode(u, kind, from) {
    const hour = (ownMade.get(u.id) || []).filter(x => x > now() - 3600);
    if (hour.length >= 10) return { wait: hour[0] + 3600 - now() };
    ownMade.set(u.id, [...hour, now()]);
    const was = cut.get(u.id);
    return (await codes.own(u, { kind, from, still: () => cut.get(u.id) === was })) || { gone: true };
  }
  const ownLink = async (u, phone) => { const r = await ownCode(u, 'browser', phone); return r.wait || r.gone ? r : { link: codeLink(origin, r.code), until: r.until }; };
  const hasKey = (id) => Object.values(readPasskeys(dir)).some(c => c.user === id);
  // On a hosted server what the log says of somebody goes with them, and the row that says so names
  // nobody. By ids and never by a name: two people may have the same one, and a label says what it likes.
  // `user` did it, `about` is whom it was done to, or the code or the invite they came in with.
  const goneName = (u) => (hosted ? '' : u.name);
  function forget(id) {
    const i = store.list.findIndex(u => u.id === id), joined = i >= 0 && !!store.list[i].machine;
    if (i >= 0) { store.list.splice(i, 1); store.save(); }
    // The codes first: their ids are in the log, and keysOut ends some of them.
    const gone = new Set([id, ...codes.forget(id, hosted)]);
    keysOut(id);
    if (hosted) {
      const all = invites();
      for (const x of all) if (x.used?.user === id) gone.add(x.id);
      if (all.some(x => gone.has(x.id))) writeInvites(dir, all.filter(x => !gone.has(x.id)));
      activity.drop(r => gone.has(r.user) || gone.has(r.about));
    }
    app.forgot(id); restart.forget(id);
    if (relay || joined) offRelay(`space-${id}`);
  }
  // Their space's place on the relay. The relay may be down at that moment, and an account does not
  // wait for it: what could not be taken off is written down and tried again every hour.
  const LEFT = 'relay-left.json';
  async function offRelay(one) {
    if (one) writeJson(LEFT, [...readJson(LEFT, []), one]);
    if (!relay) return;
    for (const label of readJson(LEFT, [])) {
      try { await relay.remove(label); }
      catch (e) {
        console.error(`people: ${label} on the relay: ${e.message}`);
        // Refused is an answer, and the same one every hour.
        if (e.status !== 400) return;
      }
      writeJson(LEFT, readJson(LEFT, []).filter(x => x !== label));
    }
  }
  // Everything a person has here, by their own wish or because nobody ever used it. The space first:
  // if it cannot be removed the account is still there, so that somebody can ask again.
  const going = new Set();
  const restart = createRestart({ store, spaces, now, audited, leaving: (id) => going.has(id), delay });
  async function leave(u, { unused = false } = {}) {
    if (await isStuck(u.id)) throw err(503, 'people.err.stuck');
    if (u.role === 'admin' && !u.disabled && activeAdmins().length <= 1) throw err(409, 'err.lastAdmin');
    going.add(u.id);
    try {
      dropLogins(u.id);
      try { await spaces.remove(u.id); } catch (e) { if (e.state === 'stuck') throw err(503, 'people.err.stuck'); if (e.status !== 404) throw err(502, 'people.err.space'); }
      forget(u.id);
      audited({ user: hosted || unused ? 'system' : u.id, verb: unused ? 'unused_remove' : 'leave', subject: goneName(u), result: 'ran' });
    } finally { going.delete(u.id); }
  }
  async function removeNow(me, u) {
    if (u.id === me.id) throw err(409, 'people.err.deleteSelf');
    if (await isStuck(u.id)) throw err(503, 'people.err.stuckOf', { name: u.name });
    if (u.role === 'admin' && !u.disabled && activeAdmins().length <= 1) throw err(409, 'err.lastAdmin');
    // Logins first, so nothing acts as them while the space goes.
    dropLogins(u.id);
    going.add(u.id);
    try {
      try { await spaces.remove(u.id); } catch (e) { throw gone(e, u); }
      forget(u.id);
    } finally { going.delete(u.id); }
    audited({ user: me.id, verb: 'delete_person', subject: goneName(u), result: 'ran' });
  }

  // Every archived person past the window: their space with its volume, then their account. An
  // account that is NOT disabled is never swept, whatever its space says: only a deactivation
  // starts the clock.
  let sweeping = null;
  function sweep() {
    if (sweeping) return sweeping;
    sweeping = (async () => {
      const out = [];
      if (hosted) try {
        const old = now() - ACTIVITY_DAYS * 86400, all = invites();
        activity.drop(r => r.ts < old);
        // An invite holds the name of whom it was for, long after it is of any use.
        if (all.some(x => (x.used?.at || x.expires) < old)) writeInvites(dir, all.filter(x => (x.used?.at || x.expires) >= old));
      } catch (e) { console.error(`people: activity: ${e.message}`); }
      try { dropOld(dir, now()); } catch (e) { console.error(`people: codes: ${e.message}`); }
      try { await app.sweep(); await offRelay(); } catch (e) { console.error(`people: ${e.message}`); }
      const list = await spaces.list();
      if (await closeAll(list)) closeLater();
      const due = new Map(), space = new Map(list.map(s => [s.id, s]));
      for (const s of list) {
        const at = secondsOf(s.archivedAt);
        if (s.state === 'archived' && at && at + WINDOW <= now()) due.set(s.id, s);
      }
      for (const u of store.list) if (u.disabled && u.deactivatedAt && u.deactivatedAt + WINDOW <= now() && !due.has(u.id)) due.set(u.id, space.get(u.id) || null);
      for (const [id, s] of due) {
        const u = store.find(id);
        if (u && !u.disabled) continue;
        try {
          if (s) await spaces.remove(id);
          forget(id);
          audited({ user: 'system', verb: 'retention_remove', subject: u ? goneName(u) : id, result: 'ran', output: t('people.swept', { days: WINDOW / DAY }) });
          out.push(id);
        } catch {
          audited({ user: 'system', verb: 'retention_remove', subject: u?.name || id, about: id, result: 'refused', output: t('people.err.space') });
        }
      }
      return out;
    })().finally(() => { sweeping = null; });
    return sweeping;
  }
  function start() {
    const run = () => sweep().catch(e => console.error(`people: sweep: ${e.message}`));
    app.resume();
    setTimeout(run, 5000).unref();
    setInterval(run, 3600 * 1000).unref();
  }

  // ── the AI account in spaces mode: whose Claude, and the company key ─────────────────────
  // THE COMPANY KEY IS STORED, NOT USED. What would hand its use to a space and hold each person
  // to their cap is the metering gateway (docs/ghosts-team.md), and this release does not have
  // one. Choosing the key would promise a cap nobody enforces and leave every space with no Claude
  // at all, so the choice is refused (409) and every space is on its person's own Claude, whatever
  // an older settings.json says. The key and the caps are kept for when the gateway lands; this
  // answer, and `gateway` in keyView, are the two places that change then.
  const aiMode = () => 'own';
  function keyView() {
    let hint = null, error = null;
    try { hint = companyKey ? companyKey.last4() : null; } catch (e) { error = e.message; }
    const s = readJson('settings.json', {}).spaces || {};
    return { ok: true, mode: aiMode(), gateway: false, key: { set: !!hint || !!error, hint, error, by: s.keyBy || null, at: s.keyAt || null }, available: !!companyKey };
  }
  function keyAct(me, b) {
    const all = readJson('settings.json', {}); const s = all.spaces || {};
    const save = () => { all.spaces = s; writeJson('settings.json', all); };
    const action = String(b?.action || '');
    if (action === 'set') {
      if (!companyKey) throw err(503, 'people.err.noKeyFile');
      companyKey.set(b.key);
      Object.assign(s, { keyBy: me.id, keyAt: now() }); save();
      audited({ user: me.id, verb: 'company_key', subject: 'set', result: 'ran' });
    } else if (action === 'clear') {
      if (companyKey) companyKey.clear();
      if (s.ai === 'company-key') s.ai = 'own';
      delete s.keyBy; delete s.keyAt; save();
      audited({ user: me.id, verb: 'company_key', subject: 'cleared', result: 'ran' });
    } else if (action === 'mode') {
      const mode = b.mode === 'company-key' ? 'company-key' : b.mode === 'own' ? 'own' : null;
      if (!mode) throw err(400, 'people.err.mode');
      if (mode === 'company-key') throw err(409, 'people.err.noGateway');
      s.ai = mode; save();
      audited({ user: me.id, verb: 'ai_mode', subject: mode, result: 'ran' });
    } else throw err(400, 'people.err.action');
    return keyView();
  }

  // ── no ghost is made or started without Claude (the first-run stepper's step 2) ─────────
  // A space with no Claude login stops every `claude` at Claude's own sign-in and the ghost never
  // reaches a prompt: the screen showed fleet-companion's raw 30-second timeout. So a create or
  // start is refused before it is relayed, with a code the page knows and the words its button says.
  //   THE SIGNAL IS THE SPACE'S OWN `claude auth status`, asked through its gate (login.mjs status())
  // at the moment of the request: the binary the ghost would run, reading the credentials it would
  // read. Nothing is kept here between requests, so it cannot be stale in either direction; a login
  // that expired since the page loaded is refused, and one made in another tab goes through.
  //   With the company's key the space needs no login of its own, and nothing is asked.
  //   `onboarded` on the account is the stepper's own mark: the first time the server sees the
  // person's Claude connected (or, with the company's key, finishes the stepper), and never unset.
  // It decides only whether the stepper opens BY ITSELF; the refusal above never reads it.
  const CLAUDE_FIRST = 'claude-not-connected';
  function onboarded(me) {
    if (me.onboarded) return;
    me.onboarded = now(); store.save();
  }
  const sawLogin = (me, json) => { if (json && json.state === 'connected') onboarded(me); };
  async function claudeFirst(me) {
    if (aiMode() === 'company-key') return null;
    const r = await spaces.gate(me.id, '/gate/login/status', { method: 'GET' }).catch(() => null);
    if (!r || r.status !== 200) return { status: 502, json: { ok: false, text: t('people.err.space') } };
    if (r.json?.state === 'connected' || r.json?.signedIn === true) { onboarded(me); return null; }
    return { status: 409, json: { ok: false, code: CLAUDE_FIRST, text: t('spaces.claudeFirst') } };
  }

  // ── a new person: the account, its passkey and its space ─────────────────────────────────
  // The ids already in use, the provisioner's asked too. It is the one await a new account needs
  // before it exists, so it comes first, and not between a check in seat() and the write it guards.
  async function takenIds() {
    let listed = [];
    try { listed = (await spaces.list()) || []; } catch {}
    return listed.map(s => s.id);
  }
  // `take(id)` is the door they came by: it marks the invite or spends the code's place, or throws.
  // `v` is their passkey; a person who signs up in the app has none, their phone's key is the space's.
  function seat({ name, role = 'member', v = null, ids, ip, take, output, lang = null }) {
    // ── from here to store.save(), no await ──
    // The server takes requests concurrently. With the space list awaited between the checks and
    // the writes, two finishes on one invite (two tabs, two passkeys) both passed and made two
    // accounts, and two invites racing for the one free seat both passed the seat check. With no
    // await in between, whichever request runs second finds the invite marked and the seat taken.
    const creds = readPasskeys(dir);
    if (v && creds[v.cred.id]) throw err(409, 'people.err.passkeyTaken');
    const id = spaceId(name, new Set([...store.list.map(u => u.id), ...ids]), hosted);
    take(id);
    // A password nobody knows: the account has the same shape as every other, and the password
    // route could not let anyone in with it even if spaces mode were switched off.
    const u = { id, name, color: COLORS[store.list.length % COLORS.length], ...hashPw(crypto.randomBytes(32).toString('base64url')),
                role, projects: {}, tokenCap: null, disabled: false, created: now(), passkey: !!v, ...(lang === 'es' || lang === 'en' ? { lang } : {}) };
    store.list.push(u); store.save();
    if (v) { creds[v.cred.id] = { ...v.cred, user: id, handle: v.userHandle, created: now() }; writePasskeys(dir, creds); }
    audited({ user: id, verb: 'join', subject: name, ip, result: 'ran', output });
    return u;
  }
  async function admit(res, a) {
    const u = seat({ ...a, ids: await takenIds() });
    try { await spaces.create(u.id); retried.set(u.id, now()); }
    catch (e) { audited({ user: u.id, verb: 'space_create', subject: u.name, result: 'refused', output: t('people.err.space') }); }
    signedIn(res, u, a.v.cred.id);
  }
  // Somebody who has an account, in a browser, with a code that is for them alone. The old keys go and
  // the new one is kept with nothing awaited in between, so they are never left with none.
  async function comeBack(res, row, v, ip) {
    const u = store.find(row.person), creds = readPasskeys(dir);
    if (creds[v.cred.id]) throw err(409, 'people.err.passkeyTaken');
    if (!live(u)) return codeNo(res, { why: 'off', row });
    if (!codes.spend(row.id, u.id)) return codeNo(res, { why: 'used', row });
    if (row.shuts !== false) keysOut(u.id);
    writePasskeys(dir, { ...readPasskeys(dir), [v.cred.id]: { ...v.cred, user: u.id, handle: v.userHandle, created: now(), ...(row.kind === 'browser' && row.from ? { from: row.from } : {}) } });
    audited({ user: u.id, verb: 'phone_new', subject: u.name, ip, result: 'ran' });
    if (row.shuts !== false) app.phonesOut(u);
    signedIn(res, u, v.cred.id);
    return true;
  }
  const app = createAppDoor({ dir, store, spaces, relay, codes, now, cleanName, codeNo, orFull, audited, body, send, err, t, delay,
    people: { seat, takenIds, keysOut, linksOut, hasKey, leave, ownLink, restart, leaving: (id) => going.has(id) } });
  // A refusal thrown out of `take`, already decided as one of the code's own.
  class CodeNo extends Error { constructor(f) { super(f.why); this.f = f; } }

  // ── routes; true when answered ───────────────────────────────────────────────────────────
  async function route(req, res, url, { ip }) {
    const p = url.pathname, m = req.method;

    if (p === '/api/health') {
      const w = whoIs(req, res);
      send(res, 200, { ok: true, mode, spaces: true, setup: store.list.length === 0, user: selfUser(w?.user), admin: isAdmin(w?.user), privacy, hosted, contact, trial, app: !!relay });
      return true;
    }
    if (await app.route(req, res, p, ip)) return true;
    // No passwords in spaces mode: the routes are not there.
    if (p === '/api/login' || p === '/api/password') throw err(404, 'err.noPath', { path: p });

    if (p === '/api/join/look' && m === 'POST') {
      const f = findInvite((await body(req)).token);
      if (!f.i) throw err(404, f.why);
      send(res, 200, { ok: true, name: f.i.name, role: f.i.role, expires: f.i.expires });
      return true;
    }
    if (p === '/api/join/options' && m === 'POST') {
      const b = await body(req);
      const f = findInvite(b.token);
      if (!f.i) throw err(404, f.why);
      assertRoom('people.join.full');
      const name = cleanName(b.name) || f.i.name;
      const handle = crypto.randomBytes(16).toString('base64url');
      send(res, 200, { ok: true, options: keys.creation({ purpose: `join:${f.i.id}`, userHandle: handle, name, displayName: name }) });
      return true;
    }
    if (p === '/api/join/finish' && m === 'POST') {
      const b = await body(req);
      const f = findInvite(b.token);
      if (!f.i) throw err(404, f.why);
      const name = cleanName(b.name);
      if (!name) throw err(400, 'err.emptyName');
      const v = keys.verifyRegistration(b.credential, `join:${f.i.id}`);
      if (v.error) { audited({ user: '?', verb: 'join', subject: f.i.name, about: f.i.id, ip, result: 'refused', output: v.error }); throw httpErr(400, v.error); }
      await admit(res, { name, role: GLOBAL_ROLES.includes(f.i.role) ? f.i.role : 'member', v, ip, output: t('people.invitedBy', { who: f.i.by }), take(id) {
        // Single use, re-read from disk: an invite another request has just used says so.
        const all = invites(), i = all.find(x => x.id === f.i.id);
        if (!i || i.used || i.revoked) throw err(404, 'people.join.used');
        // The seat check again, at the moment the seat is taken: invites are not seats, and two
        // made while one seat was free cannot both be used.
        assertRoom('people.join.full');
        i.used = { at: now(), user: id }; writeInvites(dir, all);
      } });
      return true;
    }

    // ── "I have a code" ──
    // The code itself comes up once, here. What goes on from it is a ticket (codes.mjs).
    if (p === '/api/code/look' && m === 'POST') {
      const f = orFull(await codes.find((await body(req)).code, ip));
      if (f.why) return codeNo(res, f);
      if (f.row.kind === 'app') return codeNo(res, { why: 'code' });
      send(res, 200, { ok: true, ticket: codes.ticketFor(f.row), until: f.row.expires, ...(f.row.person ? { back: nameOf(f.row.person), adds: f.row.shuts === false } : {}) });
      return true;
    }
    if (p === '/api/code/options' && m === 'POST') {
      const b = await body(req);
      const f = orFull(codes.byTicket(b.ticket));
      if (f.why) return codeNo(res, f);
      const name = f.row.person ? nameOf(f.row.person) : cleanName(b.name);
      if (!name) throw err(400, 'err.emptyName');
      const handle = crypto.randomBytes(16).toString('base64url');
      send(res, 200, { ok: true, options: keys.creation({ purpose: `code:${f.row.id}`, userHandle: handle, name, displayName: name }) });
      return true;
    }
    if (p === '/api/code/finish' && m === 'POST') {
      const b = await body(req);
      const f = orFull(codes.byTicket(b.ticket));
      if (f.why) return codeNo(res, f);
      const name = f.row.person ? nameOf(f.row.person) : cleanName(b.name);
      if (!name) throw err(400, 'err.emptyName');
      const v = keys.verifyRegistration(b.credential, `code:${f.row.id}`);
      if (v.error) { audited({ user: '?', verb: 'join', subject: f.row.label, about: f.row.id, ip, result: 'refused', output: v.error }); throw httpErr(400, v.error); }
      if (f.row.person) return await comeBack(res, f.row, v, ip);
      try {
        await admit(res, { name, role: 'member', v, ip, output: t('code.by', { label: f.row.label }), take(id) {
          // Room before the place: a server that filled up meanwhile must not spend the code.
          const last = orFull(codes.byTicket(b.ticket));
          if (last.why) throw new CodeNo(last);
          if (!codes.spend(f.row.id, id)) throw new CodeNo({ why: 'used', row: f.row });
        } });
      } catch (e) { if (e instanceof CodeNo) return codeNo(res, e.f); throw e; }
      return true;
    }
    if (p === '/api/passkey/options' && m === 'POST') {
      send(res, 200, { ok: true, options: keys.request() });
      return true;
    }
    if (p === '/api/passkey/signin' && m === 'POST') {
      if (limited(ip)) throw err(429, 'err.loginLimited');
      const b = await body(req);
      const creds = readPasskeys(dir);
      const v = keys.verifyAssertion(b.credential, (id) => (Object.hasOwn(creds, id) ? creds[id] : null));
      const u = v.cred ? store.find(v.cred.user) : null;
      if (v.error || !u || u.disabled) {
        failed(ip);
        audited({ user: u?.id || '?', verb: 'login', ip, result: 'refused', output: v.error || t('act.accountDisabled') });
        await delay(600);
        throw httpErr(401, v.error ? t('people.err.signin', { why: v.error }) : t('people.err.deactivated'));
      }
      writePasskeys(dir, creds);   // the advanced counter
      audited({ user: u.id, verb: 'login', ip, result: 'ran' });
      signedIn(res, u, v.cred.id);
      return true;
    }

    // Everything below is a signed-in person's.
    const mine = ['/api/me/space', '/api/me/restart', '/api/me/onboarded', '/api/me/app-code', '/api/me/delete', '/api/me/delete/options'].includes(p) || p.startsWith('/api/space/login/') || (mode === 'demo' && p === '/api/space/state') || p.startsWith('/api/admin/people') ||
      p.startsWith('/api/admin/invites') || p.startsWith('/api/admin/codes') || p === '/api/admin/company-key' ||
      ['/api/admin/users', '/api/admin/users/reset', '/api/admin/users/update'].includes(p);
    if (!mine) return false;
    const w = whoIs(req, res);
    if (!w) throw err(401, 'err.login');
    const me = w.user;
    asUser(me);

    // Which account Claude works on is said here too, so Settings can say "nothing to connect".
    // `onboarded`: when the first-run stepper was done, or null (it opens by itself).
    if (p === '/api/me/space' && m === 'GET') { send(res, 200, { ok: true, ...(await ensureSpace(me)), ai: aiMode(), onboarded: me.onboarded || null }); return true; }
    // "Restart my space" (restart.mjs). Whose is who is signed in: the request is not read at all.
    if (p === '/api/me/restart' && m === 'POST') {
      const r = await restart.ask(me);
      if (r.wait) { send(res, 429, { ok: false, text: t('spaces.restart.limited', { n: Math.ceil(r.wait / 60) }), wait: r.wait }, { 'Retry-After': String(r.wait) }); return true; }
      if (r.failed) throw err(502, 'spaces.restart.err');
      send(res, 202, { ok: true, restart: restart.of(me.id) });
      return true;
    }
    // The phone app, for somebody who came in by a browser: the code it asks for. Its phone takes the
    // place of the one before it, and the browsers stay.
    if (p === '/api/me/app-code' && m === 'POST' && relay) {
      const r = await ownCode(me, 'app', w.by);
      if (r.gone) throw err(401, 'err.login');
      if (r.wait) { send(res, 429, { ok: false, text: t('myapp.limited') }, { 'Retry-After': String(r.wait) }); return true; }
      audited({ user: me.id, verb: 'app_code', subject: me.name, result: 'ran' });
      send(res, 200, { ok: true, code: r.code, until: r.until });
      return true;
    }
    // Their own account and everything in their space. Said to be done when it is. A sign-in is not
    // enough for it, because a browser left open is one: the passkey is asked for again, and for this.
    const mineKeys = () => { const creds = readPasskeys(dir); return { creds, own: Object.keys(creds).filter(k => creds[k].user === me.id) }; };
    if (p === '/api/me/delete/options' && m === 'POST') {
      send(res, 200, { ok: true, options: keys.request(`delete:${me.id}`, mineKeys().own) });
      return true;
    }
    if (p === '/api/me/delete' && m === 'POST') {
      const b = await body(req), { creds, own } = mineKeys();
      if (b.confirm !== true) throw err(400, 'leave.err.confirm');
      const v = keys.verifyAssertion(b.credential, (id) => (own.includes(id) ? creds[id] : null), `delete:${me.id}`);
      if (v.error) { audited({ user: me.id, verb: 'leave', subject: me.name, ip, result: 'refused', output: v.error }); throw err(403, 'leave.err.passkey'); }
      writePasskeys(dir, creds);   // the advanced counter
      await leave(me);
      send(res, 200, { ok: true, state: 'deleted' }, { 'Set-Cookie': cookie('', 0) });
      return true;
    }
    // The stepper's last step, handed over. With the person's own Claude it is refused until that
    // Claude is connected, as a ghost is: closing the stepper is no way past its second step.
    if (p === '/api/me/onboarded' && m === 'POST') {
      const no = await claudeFirst(me);
      if (no) { send(res, no.status, no.json); return true; }
      onboarded(me);
      send(res, 200, { ok: true, onboarded: me.onboarded });
      return true;
    }

    // The setting-up screen's question, in --demo only. On a real server the relay answers it
    // (spaces.mjs route(), ready = the space's gate answered its health check); the demo has no
    // gate to ask, so ready is the pretend space being up, which comes a few seconds after it
    // was created, as on a first real start. A creating space is reported running-but-not-ready,
    // the one state the relay's enum has for it.
    if (p === '/api/space/state' && m === 'GET') {
      const s = await spaces.status(me.id).catch(() => ({ state: 'absent' }));
      const up = s.state === 'running' && !s.stuck && !restart.of(me.id)?.working;
      if (up) restart.done(me.id);
      send(res, 200, { ok: true, state: s.stuck ? 'stuck' : s.state === 'creating' ? 'running' : s.state, archivedAt: s.archivedAt ?? null, ready: up,
        fresh: true, quiet: false, restart: restart.of(me.id) });
      return true;
    }

    // Connect Claude: the signed-in person's own gate, and only theirs.
    if (p === '/api/space/login/start' && m === 'POST') {
      let no = null;
      const r = await spaces.gate(me.id, '/gate/login/start', { method: 'POST', body: {} }).catch((e) => { no = e; return null; });
      audited({ user: me.id, verb: 'claude_login', subject: 'start', result: r?.status === 200 ? 'ran' : 'refused' });
      if (r?.status === 200) sawLogin(me, r.json);
      send(res, r?.status === 200 ? 200 : 502, r ? loginView(r.json) : { state: 'failed', error: noGate(no) });
      return true;
    }
    if (p === '/api/space/login/code' && m === 'POST') {
      let b = await body(req);
      let code = typeof b.code === 'string' ? b.code : '';
      b = null;
      if (!code || code.length > 4096) throw err(400, 'people.err.code');
      let r = null, no = null;
      try { r = await spaces.gate(me.id, '/gate/login/code', { method: 'POST', body: { code } }); } catch (e) { no = e; }
      const view = r ? loginView(r.json, code) : { state: 'failed', error: noGate(no) };
      code = '';
      if (r?.status === 200) sawLogin(me, view);
      audited({ user: me.id, verb: 'claude_login', subject: 'code', result: r?.status === 200 ? 'ran' : 'refused', output: 'login code relayed' });
      send(res, r?.status === 200 ? 200 : 502, view);
      return true;
    }
    if (p === '/api/space/login/status' && m === 'GET') {
      let no = null;
      const r = await spaces.gate(me.id, '/gate/login/status', { method: 'GET' }).catch((e) => { no = e; return null; });
      if (r?.status === 200) sawLogin(me, r.json);
      send(res, r?.status === 200 ? 200 : 502, r ? loginView(r.json) : { state: 'failed', error: noGate(no) });
      return true;
    }

    // Administration. Anyone else gets the 404 of a path that does not exist (admin.mjs's rule).
    if (!isAdmin(me)) throw err(404, 'err.noPath', { path: p });
    // The password half of Administration → Users does not exist in spaces mode; deactivating
    // is its own route here, because it is more than a flag.
    if ((p === '/api/admin/users' && m === 'POST') || p === '/api/admin/users/reset') throw err(404, 'err.noPath', { path: p });
    // A role is all there is to edit: there are no host projects to grant in spaces mode.
    if (p === '/api/admin/users/update' && m === 'POST') {
      const b = await body(req);
      if (b.disabled !== undefined) throw err(400, 'people.err.useDeactivate');
      const u = target(b.id);
      if (b.role === undefined || b.role === u.role) { send(res, 200, { ok: true, user: selfUser(u) }); return true; }
      if (!GLOBAL_ROLES.includes(b.role)) throw err(400, 'err.badRole', { role: String(b.role).slice(0, 20) });
      if (u.role === 'admin' && !u.disabled && activeAdmins().length <= 1) throw err(409, 'err.lastAdmin');
      u.role = b.role; store.save();
      audited({ user: me.id, verb: 'edit_user', subject: u.name, about: u.id, args: { role: b.role }, result: 'ran' });
      send(res, 200, { ok: true, user: selfUser(u) });
      return true;
    }
    if (p === '/api/admin/users') return false;

    if (p === '/api/admin/people' && m === 'GET') {
      const spaceById = await spaceList();
      const people = await Promise.all(store.list.map(async (u) => {
        const s = spaceById?.get(u.id) || null;
        const state = stateOf(u, s);
        const use = state === 'active' ? await usageOf(u.id) : null;
        return { id: u.id, name: u.name, color: u.color, role: u.role, state, stuck: !!s?.stuck, until: untilOf(u, s),
                 tokensToday: use?.tokensToday ?? null, tokensMonth: use?.tokensMonth ?? null,
                 cap: u.tokenCap?.monthly ?? null, created: u.created || null,
                 lastActive: Math.max(use?.lastTurnAt || 0, u.lastSeen || 0) || null };
      }));
      const open = hosted ? [] : invites().filter(i => !i.used && !i.revoked && i.expires > now()).map(inviteView);
      send(res, 200, { ok: true, people, invites: open, retentionDays: WINDOW / DAY, spaces: !!spaceById, seats: license.view(), codes: codes.list(nameOf), room: roomView() });
      return true;
    }
    if (hosted && p.startsWith('/api/admin/invites')) throw err(404, 'err.noPath', { path: p });
    if (p === '/api/admin/invites' && m === 'POST') {
      const b = await body(req);
      const name = cleanName(b.name);
      if (!name) throw err(400, 'err.emptyName');
      const role = b.role || 'member';
      if (!GLOBAL_ROLES.includes(role)) throw err(400, 'err.badRole', { role: String(role).slice(0, 20) });
      assertRoom();
      const { token, invite } = createInvite(dir, { name, role, by: me.id, now: now() });
      audited({ user: me.id, verb: 'invite', subject: name, about: invite.id, args: { role }, result: 'ran' });
      send(res, 200, { ok: true, link: inviteLink(origin, token), invite: inviteView(invite) });
      return true;
    }
    if (p === '/api/admin/invites/revoke' && m === 'POST') {
      const b = await body(req);
      const all = invites(), i = all.find(x => x.id === String(b.id || ''));
      if (!i || i.used || i.revoked) throw err(404, 'people.join.bad');
      i.revoked = true; writeInvites(dir, all);
      audited({ user: me.id, verb: 'invite_revoke', subject: i.name, about: i.id, result: 'ran' });
      send(res, 200, { ok: true });
      return true;
    }
    // A code is made whatever room there is: it may be for next week. The answer and the page say
    // how many people still fit, and a person who comes when none does is told, with the code unspent.
    if (p === '/api/admin/codes' && m === 'POST') {
      const b = await body(req);
      // `person`: for somebody who is here already and lost their phone.
      const back = b.person === undefined ? null : target(b.person);
      if (back && !live(back)) throw err(409, 'code.err.closed', { name: back.name });
      const label = back ? back.name : cleanName(b.label);
      let made;
      try { made = await createCode(dir, { label, people: back ? 1 : b.people, days: b.days, by: me.id, now: now(), person: back?.id ?? null }); }
      catch (e) {
        if (['label', 'people', 'days'].includes(e.message)) throw err(400, `code.err.${e.message}`, { max: e.message === 'people' ? PEOPLE_MAX : DAYS_MAX });
        throw e;
      }
      audited({ user: me.id, verb: 'code', subject: label, about: made.row.id, args: { people: made.row.max, until: made.row.expires }, result: 'ran' });
      send(res, 200, { ok: true, code: made.code, link: codeLink(origin, made.code), made: codes.view(made.row), room: roomView() });
      return true;
    }
    if (p === '/api/admin/codes/off' && m === 'POST') {
      const c = turnOff(dir, (await body(req)).id, now());
      if (!c) throw err(404, 'code.err.gone');
      audited({ user: me.id, verb: 'code_off', subject: c.label, about: c.id, result: 'ran' });
      send(res, 200, { ok: true });
      return true;
    }
    if (p === '/api/admin/people/deactivate' && m === 'POST') {
      const u = target((await body(req)).id);
      await deactivate(me, u);
      send(res, 200, { ok: true, until: (u.deactivatedAt || now()) + WINDOW });
      return true;
    }
    if (p === '/api/admin/people/reactivate' && m === 'POST') {
      const u = target((await body(req)).id);
      await reactivate(me, u);
      send(res, 200, { ok: true });
      return true;
    }
    if (p === '/api/admin/people/delete' && m === 'POST') {
      const b = await body(req);
      const u = target(b.id);
      if (cleanName(b.name) !== u.name) throw err(400, 'people.err.typeName', { name: u.name });
      await removeNow(me, u);
      send(res, 200, { ok: true });
      return true;
    }
    // A key that would pay for everybody is a company's; on a hosted server each person has their own Claude.
    if (p === '/api/admin/company-key' && !hosted) {
      send(res, 200, m === 'POST' ? keyAct(me, await body(req)) : keyView());
      return true;
    }
    throw err(404, 'err.noPath', { path: p });
  }

  return { route, sweep, start, deactivate, reactivate, removeNow, aiMode, claudeFirst, CLAUDE_FIRST, restart, rpId: keys.rpId };
}
