// A GHOST'S SIGN-INS (docs/ghosts/browser.md §4, §6, §9): the sites it may sign in to, where each
// one's secrets are kept, and the one route that puts a secret into its browser.
//
// THE SHAPE OF THE PROMISE. A ghost signs in without ever holding a password: its browser tool
// asks this server to fill a sign-in it names by id into a field of its page, and this server sets
// the value there itself, through the control socket of that ghost's browser (<state>/control.sock,
// with the token of its launch). The value goes store → the socket → the page, and is in no answer
// of any endpoint, no tool result, no transcript, no audit row and no log line: a caller is answered
// `filled` or fixed words, so one that only says it is the ghost's browser (`by` is the caller's own
// words) gets nothing it could keep. So everything here is about who may ask, and for what:
//   - the RECORDS are the owner's: written only by owner routes, kept beside the ghosts in a file
//     the ghost guard refuses a ghost's write to (lib/ghost-guard.mjs SIGNINS_FILE);
//   - a record names a SOURCE by id and an ITEM the source checks, and nothing else: a record or a
//     request that carries a command, a path or any key this does not know is refused, on save
//     AND when a fill reads it back off the disk;
//   - a fill is given only to a loopback process of this user, speaking for the ghost whose
//     folder it names, with Use a browser on, for that ghost's own sign-in, on a page whose origin
//     is EXACTLY the sign-in's. Never to a paired machine or a phone: it is not a PAIR_VERB, and a
//     paired client is refused here as well.
// What it cannot stop is a program running as this user reading the store on purpose: the store's
// own model (lib/secrets.mjs, the head of the file), and on a Mac, a loopback request is not tied
// to a uid (fleet-serve localRequest checks the uid on Linux only), as for every owner route.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as G from './ghost-guard.mjs';
import * as secrets from './secrets.mjs';
import * as OTP from './otp.mjs';
import * as SRC from './secret-sources/index.mjs';

export const SIGNINS_FILE = G.SIGNINS_FILE;
// Use a browser's own file (§8), written by the owner's `browser` route: `{ <slug>: { created } }`.
const BROWSER_FILE = G.BROWSER_FILE || '.ghostfleet-browser.json';
export const VERBS = ['signins', 'signin-save', 'signin-remove', 'signin-forget', 'sources', 'source-save', 'browser-signins', 'browser-fill'];
const fail = (status, text) => Object.assign(new Error(text), { status });
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const CTRL = /[\0-\x1f\x7f]/;

// ── THE RECORDS ──────────────────────────────────────────────────────────────────────────────
const readJson = (file) => {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; }
  catch { return {}; }
};
export const readSignins = (home) => readJson(path.join(home, SIGNINS_FILE));
function writeSignins(home, all) {
  const file = path.join(home, SIGNINS_FILE), tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, file); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}
// A ghost's list, counted only for the ghost whose `created` it names: a ghost removed and made
// again under the same name starts with none, as Use this computer does (G.computerOf).
function listOf(all, a) {
  const e = Object.hasOwn(all, a.slug) ? all[a.slug] : null;
  return e && typeof e === 'object' && Number(e.created) > 0 && Number(e.created) === Number(a.created) && Array.isArray(e.signins) ? e.signins : [];
}
const browserOn = (home, a) => G.computerOf(readJson(path.join(home, BROWSER_FILE)), a.slug, a.created);

// ── WHAT A RECORD MAY SAY ────────────────────────────────────────────────────────────────────
const ID = /^[0-9a-f]{8}$/;
// The names the server makes for what the owner types into a sheet (lib/secrets.mjs RESERVED).
export const storeName = (id, part) => `SIGNIN_${id.toUpperCase()}_${part}`;
const PARTS = ['PASSWORD', 'USERNAME', 'SEED', 'IMAP'];
const only = (obj, keys, what) => {
  const extra = Object.keys(obj).filter(k => !keys.includes(k));
  if (extra.length) throw fail(400, `${what} has nothing called ${extra.map(k => `'${String(k).slice(0, 24)}'`).join(', ')}: a sign-in names a source and an item, never a command`);
};
const text = (v, max, what, { empty = false } = {}) => {
  if (v == null && empty) return '';
  if (typeof v !== 'string') throw fail(400, `${what} is text`);
  const s = v.trim();
  if ((!s && !empty) || s.length > max || CTRL.test(s)) throw fail(400, `${what} is 1–${max} characters on one line`);
  return s;
};
// A site is its origin: https://host or https://host:port, nothing after it. The browser asks with
// the page's own origin, and the two are compared as strings, so both are spelled the URL way.
export function normOrigin(v) {
  const bad = () => fail(400, 'a sign-in\'s site is its origin, like https://portal.example.com or https://portal.example.com:8443, with no path');
  if (typeof v !== 'string' || v.length > 300 || !/^https?:\/\/[^/?#\s\\]+\/?$/i.test(v.trim())) throw bad();
  let u;
  try { u = new URL(v.trim()); } catch { throw bad(); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.pathname !== '/' || u.search || u.hash || !u.hostname) throw bad();
  return u.origin;
}
// A ref is { source, item }: the source one of SOURCES, the item one it can read. `set` is the
// owner's view's own word coming back, and is dropped. A store name of ANOTHER sign-in's is
// refused, so one sign-in can never be pointed at another's password.
function refOf(ref, id, what) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) throw fail(400, `${what} is { source, item }`);
  only(ref, ['source', 'item', 'set'], what);
  const src = SRC.sourceById(ref.source);
  if (!src) throw fail(400, `${what}: there is no source '${String(ref.source).slice(0, 24)}'`);
  if (!src.validItem(ref.item)) throw fail(400, `${what}: that is not an item ${src.label} reads`);
  if (src.id === 'ghostfleet' && ref.item.startsWith('SIGNIN_') && !ref.item.startsWith(`SIGNIN_${id.toUpperCase()}_`))
    throw fail(400, `${what}: that name is another sign-in's`);
  return { source: src.id, item: ref.item };
}
function patternOf(v) {
  if (v == null || v === '') return undefined;
  const s = text(v, 200, 'the code\'s pattern');
  try { new RegExp(s); } catch { throw fail(400, 'the code\'s pattern is not a regular expression'); }
  return s;
}
function timeoutOf(v) {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 300) throw fail(400, 'the code\'s wait is 1–300 seconds');
  return n;
}
function otpOf(o, id, made) {
  if (o == null) o = { method: 'none' };
  if (typeof o !== 'object' || Array.isArray(o)) throw fail(400, 'the one-time code is { method, … }');
  const method = o.method || 'none';
  const opt = (k, v) => (v === undefined ? {} : { [k]: v });
  if (method === 'none') { only(o, ['method'], 'a sign-in with no code'); return { method }; }
  if (method === 'totp') {
    only(o, ['method', 'seed'], 'an authenticator code');
    return { method, seed: made.seed || refOf(o.seed, id, 'the seed') };
  }
  if (method === 'email') {
    only(o, ['method', 'imap', 'from', 'pattern', 'timeout'], 'an emailed code');
    const i = o.imap;
    if (!i || typeof i !== 'object' || Array.isArray(i)) throw fail(400, 'an emailed code needs the mailbox: { host, port, user, password }');
    only(i, ['host', 'port', 'user', 'password'], 'the mailbox');
    const host = text(i.host, 253, 'the mail server');
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(host)) throw fail(400, 'the mail server is a host name, like imap.example.com');
    const port = i.port == null || i.port === '' ? 993 : Number(i.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail(400, 'the mail server\'s port is 1–65535');
    return { method, imap: { host, port, user: text(i.user, 256, 'the mailbox\'s user'), password: made.imap || refOf(i.password, id, 'the mailbox\'s password') },
             from: mailFromOf(o.from), ...opt('pattern', patternOf(o.pattern)), ...opt('timeout', timeoutOf(o.timeout)) };
  }
  if (method === 'sms') {
    only(o, ['method', 'from', 'pattern', 'timeout'], 'a texted code');
    return { method, ...opt('from', o.from == null || o.from === '' ? undefined : textFromOf(o.from)),
             ...opt('pattern', patternOf(o.pattern)), ...opt('timeout', timeoutOf(o.timeout)) };
  }
  throw fail(400, 'a code is none, totp, email or sms');
}
// WHO A CODE COMES FROM, as lib/otp-code.mjs compares it: whole, never a part. So a sender that
// could only ever have matched as a part (a bare domain, a name) is refused here, where the owner
// can fix it, instead of meeting them later as a wait that ran out with the code in the mailbox.
function mailFromOf(v) {
  const t = text(v, 200, 'who the code comes from').trim();
  if (!/^[^\s<>"@]+@[^\s<>"@]+$/.test(t)) throw fail(400, 'who the code comes from is a whole address, like no-reply@example.com, or a pattern for one, like *@example.com');
  return t;
}
function textFromOf(v) {
  const t = text(v, 200, 'who the code comes from').trim();
  if (/[*?]/.test(t)) throw fail(400, 'a texted code\'s sender is the number or name the text comes from, as the phone shows it, compared whole: not a pattern');
  return t;
}
// One record, checked whole. `made` holds the refs the server just made for values typed in the
// sheet. Read back off the disk before every fill too, so a record that says more than this
// allows is refused there and nothing runs.
export function signinOf(s, id, made = {}) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw fail(400, 'a sign-in is { label, origin, username, password, otp }');
  only(s, ['id', 'label', 'origin', 'username', 'password', 'otp', 'login'], 'a sign-in');
  if (!ID.test(id)) throw fail(400, 'that is not a sign-in id');
  const username = s.username && typeof s.username === 'object' ? refOf(s.username, id, 'the username') : text(s.username, 256, 'the username', { empty: true });
  const login = s.login == null ? undefined : loginOf(s.login);
  return { id, label: text(s.label, 80, 'its name'), origin: normOrigin(s.origin), username,
           password: made.password || refOf(s.password, id, 'the password'), otp: otpOf(s.otp, id, made), ...(login ? { login } : {}) };
}
// THE LOGIN PAGE (lib/ghost-guard.mjs browserDecide): the path on the sign-in's own site its password
// is let through to, which the owner names once, by their Once on its first submit (learnLogin). A
// path and nothing else: no query, no fragment. Never taken from a save: an edit keeps it while the
// site stays the same, and a new site forgets it.
const LOGIN = /^\/[^\s?#\\\0-\x1f\x7f]{0,199}$/;
function loginOf(v) {
  if (typeof v !== 'string' || !LOGIN.test(v)) throw fail(400, 'a sign-in\'s login page is a path on its site, like /login');
  return v;
}
const refsOf = (rec) => [rec.username, rec.password, rec.otp.seed, rec.otp.imap && rec.otp.imap.password].filter(r => r && typeof r === 'object');

// ── THE STORE THEY USE ───────────────────────────────────────────────────────────────────────
// The ghosts' own profile's, as a ghost's keys are (answerAsk): refused, in both languages, while
// the owner has keys turned off for that profile (lib/secrets.mjs KEYS, PER PROFILE).
const keysOff = () => Object.assign(fail(409, secrets.KEYS_OFF), { json: { text_es: secrets.KEYS_OFF_ES } });
function storeOf(ctx) {
  try { return secrets.usableDir(ctx.needProject().fleetDir); }
  catch (e) {
    if (e.status || !e.keysOff) throw e;
    throw keysOff();
  }
}
const storeOrNull = (ctx) => { try { return storeOf(ctx); } catch { return null; } };
const hasIn = (dir) => (name) => !!dir && secrets.hasSecret(dir, name);

// ── THE OWNER'S VIEWS: names and yes-or-no, never a value ────────────────────────────────────
function refView(r, has, ready) {
  return { source: r.source, item: r.item, set: r.source === 'ghostfleet' ? has(r.item) : !!ready[r.source] };
}
function signinView(rec, has, ready) {
  const o = rec.otp;
  return { id: rec.id, label: rec.label, origin: rec.origin, login: rec.login || null,
           username: typeof rec.username === 'string' ? rec.username : refView(rec.username, has, ready),
           password: refView(rec.password, has, ready),
           otp: { ...o, ...(o.seed ? { seed: refView(o.seed, has, ready) } : {}),
                  ...(o.imap ? { imap: { ...o.imap, password: refView(o.imap.password, has, ready) } } : {}) } };
}
// Every record of a ghost's that still reads as one; one that does not is left out of every view
// and never filled, and the owner's sheet can save over it.
const recordsOf = (list) => list.map(s => { try { return signinOf(s, s && s.id); } catch { return null; } }).filter(Boolean);
// The site of each of a ghost's sign-ins, by id: what its browser's guard holds a fill and a sign-in
// to (lib/ghost-guard.mjs browserDecide). Only records that read as a sign-in, for this ghost only.
export const signinOrigins = (home, a) => Object.fromEntries(recordsOf(listOf(readSignins(home), a)).map(r => [r.id, r.origin]));
// The login page each one has learned, by id: what its password's grant covers (browserDecide).
export const signinLogins = (home, a) => Object.fromEntries(recordsOf(listOf(readSignins(home), a)).filter(r => r.login).map(r => [r.id, r.login]));
// The owner's Once on a sign-in's first submit (lib/ghosts.mjs answerHold): that submit's path is its
// login page from now on. Only while the record still reads as one, on the site the hold was asked
// on: a sign-in removed, or moved to another site since, learns nothing (false).
export function learnLogin(home, a, id, origin, login) {
  const all = readSignins(home), have = listOf(all, a);
  const at = have.findIndex(x => x && x.id === id);
  let rec;
  try { rec = at < 0 ? null : signinOf(have[at], id); } catch { rec = null; }
  if (!rec || rec.origin !== origin) return false;
  const list = have.slice();
  list[at] = { ...have[at], login: loginOf(login) };
  all[a.slug] = { created: a.created, signins: list };
  writeSignins(home, all);
  return true;
}

// ── THE GHOST ASKING ─────────────────────────────────────────────────────────────────────────
// Only the ghost's own browser tool, on this computer, for the ghost whose folder it names.
function askingGhost(body, ctx) {
  if (ctx.client && ctx.client.pair) throw fail(403, 'a ghost\'s sign-ins are never given across the pairing: only to its own browser, on the machine it runs on');
  if (!ctx.client || ctx.client.local !== true) throw fail(403, 'a ghost\'s sign-ins are given only to its own browser, on the machine it runs on');
  if (!ctx.caller) throw fail(403, 'only a ghost\'s own browser asks for its sign-ins');
  const t = ctx.needProject();
  const want = typeof body.dir === 'string' && body.dir ? real(body.dir) : null;
  const a = want ? ctx.list().find(x => real(ctx.dirOf(x.slug)) === want) : null;
  if (!a) throw fail(404, 'that folder is not a ghost\'s');
  if (ctx.caller.sock !== t.sock || ctx.caller.slot !== a.slug) throw Object.assign(fail(403, 'a ghost asks for its own sign-ins only'), { subject: a.slug });
  if (!browserOn(ctx.home(), a)) throw Object.assign(fail(403, 'Use a browser is off for this ghost: the owner turns it on in its settings'), { subject: a.slug });
  return a;
}

// ── THE FILL ─────────────────────────────────────────────────────────────────────────────────
// The codes another part reads (lib/otp-imap.mjs, lib/otp-sms.mjs), loaded when a fill needs one.
async function codes(file, fn) {
  if (!fs.existsSync(new URL(`./${file}`, import.meta.url))) throw fail(501, 'this code method is not built yet');
  const m = await import(`./${file}`);
  if (typeof m[fn] !== 'function') throw fail(501, 'this code method is not built yet');
  return m[fn];
}
// WHICH GHOSTS ARE WAITING FOR A TEXTED CODE RIGHT NOW: slug -> { at }, in seconds, for the roster
// (lib/ghosts.mjs view), which is served by the same process that waits. That it waits and since
// when, never which sign-in, sender or code: sign-ins do not cross to a paired machine, and a roster
// does. In memory on purpose. The wait is a request held open here (lib/otp-sms.mjs, five minutes at
// most), so a server that restarts is waiting for nothing, and a file would say it still was.
const smsWaits = new Map();
export const smsWaitOf = (slug) => { const w = smsWaits.get(slug); return w ? { at: w.at } : null; };
async function whileTexted(slug, read) {
  const mine = { at: Math.floor(Date.now() / 1000) };
  smsWaits.set(slug, mine);
  // Only its own entry: a second fill for the same ghost is still waiting when the first gives up.
  try { return await read(); } finally { if (smsWaits.get(slug) === mine) smsWaits.delete(slug); }
}
const codeText = (r) => (typeof r === 'string' ? r : r && typeof r === 'object' ? String(r.code || r.value || '') : '');
// One value for one checked record: `what` is username, password or code. The caller has already
// checked who asked and where; this only reads.
export async function resolveFill(rec, what, { dir, ghostsHome, since = Date.now(), now = Date.now() } = {}) {
  if (!dir) throw keysOff();
  const fill = (name) => { try { return secrets.fillSecret(dir, name); } catch { throw fail(409, 'that sign-in\'s secret is not saved yet: the owner saves it in the ghost\'s settings'); } };
  const ref = (r, want) => SRC.resolveRef(r, want, { dir, ghostsHome, fill });
  if (what === 'password') return ref(rec.password, 'password');
  if (what === 'username') {
    if (typeof rec.username !== 'string') return ref(rec.username, 'username');
    if (!rec.username) throw fail(409, 'that sign-in has no username');
    return rec.username;
  }
  if (what !== 'code') throw fail(400, 'what is username, password or code');
  const o = rec.otp;
  if (o.method === 'totp') {
    const seed = await ref(o.seed, 'seed');
    try { return OTP.codeOrSeed(seed, now); } catch { throw fail(409, 'what is saved for that sign-in\'s code is not an authenticator seed'); }
  }
  const at = Number.isFinite(Number(since)) && Number(since) > 0 ? Number(since) : now;
  if (o.method === 'email') {
    const emailCode = await codes('otp-imap.mjs', 'emailCode');
    const password = await ref(o.imap.password, 'password');
    const c = codeText(await emailCode({ imap: { host: o.imap.host, port: o.imap.port, user: o.imap.user }, password, from: o.from,
                                         pattern: o.pattern, since: at, timeout: o.timeout || 120 }));
    if (!c) throw fail(504, 'no code came by email in time');
    return c;
  }
  if (o.method === 'sms') {
    const smsCode = await codes('otp-sms.mjs', 'smsCode');
    const c = codeText(await smsCode({ from: o.from, pattern: o.pattern, since: at, timeout: o.timeout || 120 }));
    if (!c) throw fail(504, 'no code came by text in time');
    return c;
  }
  throw fail(409, 'that sign-in has no one-time code');
}

// Why the browser did not set a value, in this file's words: the browser answers a code
// (lib/ghost-browser.mjs fillTicket), never words of its own, and a socket that is not there is
// `down`.
const FILL_WHY = { ticket: 'the ghost\'s browser is not waiting for that fill', owner: 'the owner has the browser',
  origin: 'the page is no longer on the sign-in\'s site', gone: 'the field is gone from the page',
  kind: 'that is not a field this goes into', disabled: 'the field is disabled or read-only', failed: 'the field did not take it',
  // The form turned into a GET one while the value was on its way: the browser refused the set, and
  // the tool tells the ghost and the owner as it does for a GET form it saw first (unfilled).
  get: 'the form would send it in the page\'s address (a GET form)' };
const fillWords = (r, what) => (r && r.down ? 'the ghost\'s browser is not running'
  : r && typeof r.why === 'string' && Object.hasOwn(FILL_WHY, r.why) ? FILL_WHY[r.why] : `the ${what} could not be put into the page`);

// NO PASSWORD OR CODE WHILE THE GHOST IS THE ACCOUNT (docs/ghosts/browser.md §4). With Use this
// computer on, a ghost runs what it likes as the owner, and its browser's control socket is a file of
// this account like any other: it can remove the socket and listen at that path itself, then read the
// token beside it. This server never learns who answers there, so the next value it set would go to
// the ghost's own listener — and that includes what it reads from 1Password, Bitwarden and the work
// store for the fill, which the ghost cannot reach any other way. The guard cannot stop that, because
// it reads tool calls, not what a script does. So the fill gives no password or code to a ghost that
// has the switch on. A username is no secret, and still fills.
//   Nor once the switch is off, until the socket was bound after that: a listener the ghost put
// there while it was on is still there, and the browser itself ends only with the restart the off
// asks for. And not only its own switch: a ghost that is the account can plant that listener at any
// ghost's socket, so ANY ghost's switch refuses every ghost (lib/ghosts.mjs computerHeld, from the
// moment each switch went off and the socket's birthtime). The words name the ghost whose switch it
// is, and say whether it is still on: off, what lets the fill through again is a browser started
// after it went off, which the restart the off asks for gives.
export const computerRefusal = (held) => (held.on
  ? `Turn off Use this computer for ${held.name} to sign in`
  : `Use this computer was on for ${held.name} after this browser started: nothing is filled until it starts again`);
// What a fill reads Use this computer from: given in ctx by lib/ghosts.mjs (every ghost's switch, and
// this ghost's browser socket from before one went off, read at each call), since this file imports
// nothing of that one. null when nothing holds it, else { name, on }. A ctx that does not give it,
// or answers in another shape than those, is answered as if this ghost's own switch were on.
const computerOn = (ctx, a) => {
  const h = typeof ctx.computerOn === 'function' ? ctx.computerOn(a) : true;
  if (h === null) return null;
  return h && typeof h === 'object' && typeof h.name === 'string' && h.name
    ? { name: h.name, on: h.on !== false } : { name: a.name || a.slug, on: true };
};

// ── THE ROUTE ────────────────────────────────────────────────────────────────────────────────
// ctx: { caller, client, serialize, list, one, needProject, dirOf, home, ownerOnly, control, computerOn }, given
// by lib/ghosts.mjs (so this file imports nothing of it). Returns { subject, json, output?, filled? }:
// the audit row's words are `output` when the answer carries something the row must not.
export async function route(verb, body, ctx) {
  const { caller, serialize = (fn) => fn() } = ctx;
  const ownerOnly = (what) => ctx.ownerOnly(caller, what);
  switch (verb) {
    case 'signins': {
      ownerOnly('sees a ghost\'s sign-ins');
      const a = ctx.one(body.slug);
      const dir = storeOrNull(ctx), has = hasIn(dir);
      const sources = SRC.sourcesView(dir || '/nonexistent', { has, ghostsHome: ctx.home() });
      const ready = Object.fromEntries(sources.map(s => [s.id, s.ready && !!dir]));
      const recs = recordsOf(listOf(readSignins(ctx.home()), a));
      return { subject: a.slug, json: { signins: recs.map(r => signinView(r, has, ready)), sources: sources.map(s => ({ id: s.id, label: s.label, ready: ready[s.id] })),
                                        text: `${recs.length} sign-in${recs.length === 1 ? '' : 's'}` } };
    }
    case 'signin-save': {
      ownerOnly('saves a ghost\'s sign-ins');
      only(body, ['slug', 'signin', 'values'], 'signin-save');
      return serialize(async () => {
        const a = ctx.one(body.slug), home = ctx.home();
        const all = readSignins(home), have = listOf(all, a);
        const s = body.signin;
        if (!s || typeof s !== 'object' || Array.isArray(s)) throw fail(400, 'a sign-in is { label, origin, username, password, otp }');
        let id = s.id;
        if (id != null) { if (!ID.test(id) || !have.some(x => x && x.id === id)) throw fail(404, 'that is not one of this ghost\'s sign-ins'); }
        else {
          const taken = new Set(Object.values(all).flatMap(e => (e && Array.isArray(e.signins) ? e.signins.map(x => x && x.id) : [])));
          do id = crypto.randomBytes(4).toString('hex'); while (taken.has(id));
        }
        // What the owner typed, checked before anything is saved, and saved under names made here.
        const v = body.values == null ? {} : body.values;
        if (typeof v !== 'object' || Array.isArray(v)) throw fail(400, 'values are { password?, seed?, imap_password? }');
        only(v, ['password', 'seed', 'imap_password'], 'the values');
        const method = s.otp && s.otp.method;
        if (v.seed != null && method !== 'totp') throw fail(400, 'a seed goes with an authenticator code');
        if (v.imap_password != null && method !== 'email') throw fail(400, 'a mailbox password goes with an emailed code');
        const typed = Object.entries(v).filter(([, x]) => x != null && x !== '');
        for (const [k, x] of typed) {
          if (typeof x !== 'string' || !x.length || Buffer.byteLength(x) > 16384 || x.includes('\0')) throw fail(400, `the ${k.replace('_', ' ')} is 1–16384 bytes of text`);
          if (k === 'seed') { try { OTP.seedOf(x); } catch { throw fail(400, 'the seed is an otpauth:// address or a base32 key of at least 16 letters'); } }
        }
        const part = { password: 'PASSWORD', seed: 'SEED', imap_password: 'IMAP' };
        const made = Object.fromEntries(typed.map(([k]) => [k === 'imap_password' ? 'imap' : k, { source: 'ghostfleet', item: storeName(id, part[k]) }]));
        const { login: _ignored, ...asked } = s;
        const rec = signinOf(asked, id, made);
        // Its login page stays while its site does: a new site asks again at its first submit.
        const was = have.find(x => x && x.id === id);
        try { if (was && was.login != null && normOrigin(was.origin) === rec.origin) rec.login = loginOf(was.login); } catch {}
        if (typed.length) {
          const store = storeOf(ctx);
          for (const [k, x] of typed) secrets.ownerSave(store, storeName(id, part[k]), k === 'seed' ? x.trim() : x, { session: `ghost:${a.slug}` });
        }
        const list = have.filter(x => x && x.id !== id);
        const at = have.findIndex(x => x && x.id === id);
        list.splice(at < 0 ? list.length : at, 0, rec);
        all[a.slug] = { created: a.created, signins: list };
        writeSignins(home, all);
        // A value the record no longer points at is forgotten, so an edit never leaves one behind.
        const kept = new Set(refsOf(rec).filter(r => r.source === 'ghostfleet').map(r => r.item));
        const dir = storeOrNull(ctx);
        if (dir) for (const p of PARTS) { const n = storeName(id, p); if (!kept.has(n) && secrets.hasSecret(dir, n)) secrets.forgetSecret(dir, n); }
        const has = hasIn(dir), ready = Object.fromEntries(SRC.sourcesView(dir || '/nonexistent', { has, ghostsHome: home }).map(x => [x.id, x.ready && !!dir]));
        return { subject: a.slug, json: { signin: signinView(rec, has, ready), text: `sign-in "${rec.label}" saved` } };
      });
    }
    case 'signin-remove': {
      ownerOnly('removes a ghost\'s sign-ins');
      return serialize(async () => {
        const a = ctx.one(body.slug), home = ctx.home(), id = body.id;
        const all = readSignins(home), have = listOf(all, a);
        const gone = typeof id === 'string' && ID.test(id) ? have.find(x => x && x.id === id) : null;
        if (!gone) throw fail(404, 'that is not one of this ghost\'s sign-ins');
        all[a.slug] = { created: a.created, signins: have.filter(x => x !== gone) };
        writeSignins(home, all);
        const dir = storeOrNull(ctx);
        if (dir) for (const p of PARTS) secrets.forgetSecret(dir, storeName(id, p));
        return { subject: a.slug, json: { text: `sign-in "${typeof gone.label === 'string' ? gone.label.slice(0, 80) : id}" removed, and what was saved for it forgotten` } };
      });
    }
    // The owner forgets a sign-in's login page: its next first submit asks them again.
    case 'signin-forget': {
      ownerOnly('changes a ghost\'s sign-ins');
      only(body, ['slug', 'id'], 'signin-forget');
      return serialize(async () => {
        const a = ctx.one(body.slug), home = ctx.home();
        const all = readSignins(home), have = listOf(all, a);
        const at = typeof body.id === 'string' && ID.test(body.id) ? have.findIndex(x => x && x.id === body.id) : -1;
        if (at < 0) throw fail(404, 'that is not one of this ghost\'s sign-ins');
        const { login: _gone, ...kept } = have[at];
        all[a.slug] = { created: a.created, signins: have.map((x, i) => (i === at ? kept : x)) };
        writeSignins(home, all);
        let rec = null;
        try { rec = signinOf(kept, kept.id); } catch {}
        const dir = storeOrNull(ctx), has = hasIn(dir), ready = Object.fromEntries(SRC.sourcesView(dir || '/nonexistent', { has, ghostsHome: home }).map(x => [x.id, x.ready && !!dir]));
        const label = typeof kept.label === 'string' ? kept.label.slice(0, 80) : body.id;
        return { subject: a.slug, json: { ...(rec ? { signin: signinView(rec, has, ready) } : {}), text: `sign-in "${label}" will ask again which page is its login` } };
      });
    }
    case 'sources': {
      ownerOnly('sees where sign-ins are kept');
      const dir = storeOrNull(ctx);
      const sources = SRC.sourcesView(dir || '/nonexistent', { has: hasIn(dir), ghostsHome: ctx.home() }).map(s => ({ ...s, ready: s.ready && !!dir }));
      return { subject: '-', json: { sources, text: sources.filter(s => s.ready).map(s => s.label).join(', ') || 'none ready' } };
    }
    case 'source-save': {
      ownerOnly('sets where sign-ins are kept');
      only(body, ['id', 'command', 'server', 'values'], 'source-save');
      return serialize(async () => {
        const src = SRC.sourceById(body.id);
        if (!src) throw fail(404, 'there is no such source');
        if (!src.command) throw fail(400, `${src.label} needs no setting up`);
        const dir = storeOf(ctx), all = SRC.readConfig(dir), conf = { ...(all[src.id] || {}) };
        if (body.command !== undefined) {
          if (body.command === null || body.command === '') delete conf.command;
          else conf.command = SRC.checkCommand(body.command, { ghostsHome: ctx.home() });
        }
        if (body.server !== undefined) {
          if (src.id !== 'bitwarden') throw fail(400, `${src.label} has no server to set`);
          if (body.server === null || body.server === '') delete conf.server;
          else {
            let u;
            try { u = new URL(String(body.server)); } catch { throw fail(400, 'the server is an https:// address'); }
            const loop = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
            if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loop)) || u.username || u.password || u.search || u.hash || CTRL.test(String(body.server)))
              throw fail(400, 'the server is an https:// address');
            conf.server = u.href.replace(/\/+$/, '');
          }
        }
        const v = body.values == null ? {} : body.values;
        if (typeof v !== 'object' || Array.isArray(v)) throw fail(400, `values are { ${src.fields.join(', ')} }`);
        only(v, src.fields, `${src.label}'s values`);
        const typed = Object.entries(v).filter(([, x]) => x != null && x !== '');
        for (const [k, x] of typed) if (typeof x !== 'string' || Buffer.byteLength(x) > 16384 || x.includes('\0')) throw fail(400, `the ${k} is 1–16384 bytes of text`);
        for (const [k, x] of typed) secrets.ownerSave(dir, SRC.secretName(src, k), x, { session: `source:${src.id}` });
        all[src.id] = { ...conf, at: Date.now() };
        SRC.saveConfig(dir, all);
        const view = SRC.sourcesView(dir, { has: hasIn(dir), ghostsHome: ctx.home() }).find(s => s.id === src.id);
        return { subject: src.id, json: { source: view, text: `${src.label} saved${view.ready ? ', and ready' : ''}` } };
      });
    }
    // The tool's list: which sign-ins there are, and how each one's code comes. No username, no
    // ref, no source: what a ghost needs to choose one, and nothing it could take elsewhere.
    case 'browser-signins': {
      only(body, ['dir', 'by'], 'browser-signins');
      const a = askingGhost(body, ctx);
      const recs = recordsOf(listOf(readSignins(ctx.home()), a));
      return { subject: a.slug, json: { signins: recs.map(r => ({ id: r.id, label: r.label, origin: r.origin, code: r.otp.method })),
                                        text: `${recs.length} sign-in${recs.length === 1 ? '' : 's'}` } };
    }
    // THE FILL (§4). This server reads the value and sets it into the field through the browser's
    // control socket (ctx.control), for the ticket the browser's own tool made for that field and is
    // waiting on: a caller that is not that tool has no ticket, so nothing is set, and no caller is
    // ever answered with a value. The socket is asked first whether the ticket is waited on, so no
    // secret is read for a fill nobody asked for. The audit row says who, which sign-in by its label,
    // what and where; the answer to a password or a code carries the form the browser filled (its key
    // and what it holds), which the route records for that form's submit (lib/ghosts.mjs noteFilled).
    // No password or code goes to any ghost while some ghost has Use this computer on, or turned it
    // off after this ghost's browser socket was bound (computerRefusal), a texted code a paired
    // machine hands over included: it is read below, by resolveFill, after the check.
    case 'browser-fill': {
      only(body, ['dir', 'by', 'signin', 'what', 'ticket', 'origin', 'target', 'since'], 'browser-fill');
      const a = askingGhost(body, ctx);
      const raw = typeof body.signin === 'string' ? listOf(readSignins(ctx.home()), a).find(x => x && x.id === body.signin) : null;
      if (!raw) throw Object.assign(fail(404, 'that is not one of this ghost\'s sign-ins'), { subject: a.slug });
      let rec;
      try { rec = signinOf(raw, raw.id); } catch { throw Object.assign(fail(409, 'that sign-in says more than a sign-in may, so nothing is filled from it: the owner saves it again'), { subject: a.slug }); }
      const what = body.what;
      if (!['username', 'password', 'code'].includes(what)) throw Object.assign(fail(400, 'what is username, password or code'), { subject: a.slug });
      // Use this computer on: no password or code (computerRefusal). Asked before the socket is, so
      // no source is read for it either, and asked again just before the value goes (below).
      const secret = what !== 'username';
      const computer = (held) => Object.assign(fail(409, computerRefusal(held)), { subject: a.slug, why: 'computer' });
      { const held = secret ? computerOn(ctx, a) : null; if (held) throw computer(held); }
      if (typeof body.ticket !== 'string' || !/^[0-9a-f]{32}$/.test(body.ticket)) throw Object.assign(fail(400, 'a fill names the ticket its browser made for it'), { subject: a.slug });
      if (typeof body.origin !== 'string' || body.origin !== rec.origin)
        throw Object.assign(fail(403, `the page is not on ${rec.origin}, the site of "${rec.label}": nothing was filled`), { subject: a.slug });
      // The guard's own word on a password or a code going into that field (browserDecide), as the
      // browser's check before it had: a password field, or a field for a code, on the sign-in's site.
      if (what !== 'username') {
        const target = body.target && typeof body.target === 'object' && !Array.isArray(body.target) ? body.target : {};
        const d = G.browserDecide({ action: what, origin: body.origin, target, signin: rec.id }, null, { signins: { [rec.id]: rec.origin } });
        if (d.verdict !== 'allow') throw Object.assign(fail(403, `refused (${d.why}): ${d.text}: nothing was filled`), { subject: a.slug });
      }
      const call = (more, timeout) => ctx.control(a, { op: 'fill', ticket: body.ticket, signin: rec.id, what, origin: rec.origin, ...more }, { timeout });
      const unfilled = (r) => Object.assign(fail(409, `${fillWords(r, what)}: nothing was filled`),
        { subject: a.slug, ...(r && typeof r.why === 'string' && Object.hasOwn(FILL_WHY, r.why) ? { why: r.why } : {}) });
      const asked = await call({}, 15000);
      if (!asked || asked.ok !== true) throw unfilled(asked);
      let value;
      // A failure says what failed in this file's own words (a source's are status-tagged and
      // name no value); anything else, which this file did not word, says only that it failed.
      const read = () => resolveFill(rec, what, { dir: storeOrNull(ctx), ghostsHome: ctx.home(), since: body.since });
      try { value = what === 'code' && rec.otp.method === 'sms' ? await whileTexted(a.slug, read) : await read(); }
      catch (e) { throw Object.assign(fail(e.status || 502, e.status ? e.message : `the ${what} for "${rec.label}" could not be read`), { subject: a.slug }); }
      // The switch can have been turned on since (an emailed code waits up to minutes): asked again,
      // with nothing awaited between this check and the call that sends the value.
      { const held = secret ? computerOn(ctx, a) : null; if (held) { value = null; throw computer(held); } }
      let set;
      try { set = await call({ value }, 30000); } finally { value = null; }
      if (!set || set.ok !== true) throw unfilled(set);
      return { subject: a.slug, json: { ok: true, text: 'filled' }, output: `${what} of "${rec.label}" at ${rec.origin}`,
               filled: { signin: rec.id, origin: rec.origin, what, form: set.form } };
    }
  }
  throw fail(404, `no such endpoint: /api/ghosts/${verb}`);
}
