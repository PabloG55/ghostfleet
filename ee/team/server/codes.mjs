// server/codes.mjs — a code that lets people in (spaces mode, docs/ghosts-team.md §4): made by an
// admin, said aloud or sent in a chat, good for N people until a date. An invite (people.mjs) is a
// link for ONE named person; a code is for whoever it is given to, so what guards it is different:
// a person must be able to type it, and nobody must be able to guess it.
//
// THE CODE: 10 characters in two groups, out of 22 that cannot be taken for one another, read in any
// case and with or without the hyphen (shared/code.js, which the page reads too).
//
// THE ARITHMETIC. 22^10 is 2.66 x 10^13 codes. Wrong ones are counted per address (10) and for
// EVERYBODY TOGETHER (60), each in 15 minutes: somebody with a million addresses still gets 5,760
// guesses a day, which against 50 live codes finds one in a year with a chance of 1 in 250,000.
// The limit for everybody has a price, and it is the smaller one: whoever types 60 wrong codes on
// purpose closes this door for up to 15 minutes. Signing in and an invite link are other doors.
//   A GUESS IS COUNTED BEFORE IT IS CHECKED and given back if it was right. The check is awaited, so
// counted afterwards a thousand requests sent at once would all find the count at zero.
//
// WHAT IS KEPT is a hash, and a slow one with this install's own salt. An invite's token is 256
// random bits, which a plain sha256 hides for good; this is 44, and a copy of the file would give
// up every code in it to one graphics card in an afternoon.
//
// WHAT A REFUSAL SAYS. A code that is not in the list gets one answer, whatever is wrong with it.
// Used up, run out and turned off are told apart only to somebody who typed a real one: it opens
// nothing any more, and the person needs to know whether to sign in or to ask for another.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { promisify } from 'node:util';
import { LETTERS, CODE_LENGTH, bare, grouped, typedCode } from '../shared/code.js';

const DAY = 86400;
export const PEOPLE_MAX = 100, DAYS_MAX = 90, DAYS_DEFAULT = 7;
export const PER_ADDRESS = 10, FOR_EVERYBODY = 60, WINDOW = 15 * 60;
// How long a finished code stays in the list, so that who came in with it can be read and a person
// who types it late is told why. Then it goes, with the names in it.
export const KEPT = 30 * DAY;

export const newCode = () => Array.from({ length: CODE_LENGTH }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
export const codeLink = (origin, code) => `${String(origin).replace(/\/+$/, '')}/code#${grouped(bare(code))}`;

const scrypt = promisify(crypto.scrypt);
export const OWN_SECONDS = 15 * 60;
const COST = { N: 16384, r: 8, p: 1 };
const hashOf = async (code, salt) => (await scrypt(code, Buffer.from(salt, 'hex'), 32, COST)).toString('hex');

// ── the file: GFW_DATA/<mode>/codes.json ─────────────────────────────────────────────────────
const FILE = 'codes.json';
export function readCodes(dir) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
    return { salt: /^[0-9a-f]{32}$/.test(v.salt) ? v.salt : null, codes: Array.isArray(v.codes) ? v.codes : [] };
  } catch { return { salt: null, codes: [] }; }
}
export function writeCodes(dir, v) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, FILE), tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

// open, or why not. In this order: a code that was turned off says so even once its date passed.
export const stateOf = (c, now) => (c.off ? 'off' : c.used.length >= c.max ? 'used' : c.expires <= now ? 'expired' : 'open');
// When it stopped letting anybody in, or null while it still does.
const endedAt = (c, now) => {
  const s = stateOf(c, now);
  return s === 'open' ? null : s === 'off' ? c.off : s === 'used' ? Math.max(...c.used.map(u => u.at)) : c.expires;
};

const whole = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
// Makes a code and returns it: the only time it exists anywhere but in the hand of whoever asked.
// Used by the admin's route and by admin-cli.mjs make-code. Throws a word the caller puts in a
// sentence ('label', 'people', 'days').
//   `person`: a code for somebody who has an account already, to come back with (a lost phone). It lets
// in that one person and nobody else, and makes no account. `shuts`: once they are back, everything
// they came in with before is out. false is for a code they made themselves, for one more device (own,
// below). `still`: asked once the slow hash is done, right before the code is written; no, and there is
// no code (null).
export async function createCode(dir, { label, people = 1, days = DAYS_DEFAULT, by, now, person = null, shuts = true, seconds = null, own = null, still = () => true }) {
  if (!label) throw new Error('label');
  if (whole(people, 1, PEOPLE_MAX) === null) throw new Error('people');
  if (whole(days, 1, DAYS_MAX) === null) throw new Error('days');
  const salt = readCodes(dir).salt || crypto.randomBytes(16).toString('hex');
  const code = newCode(), hash = await hashOf(code, salt);
  if (!still()) return null;
  // Read again after the await. A first code made on the console in that moment brought a salt of
  // its own, and this one's hash would then be one no typed code could ever match.
  const v = readCodes(dir);
  if (v.salt && v.salt !== salt) return createCode(dir, { label, people, days, by, now, person, shuts, seconds, own, still });
  const row = { id: crypto.randomBytes(6).toString('hex'), hash, label, max: people, by: by || 'console', created: now, expires: now + (seconds ?? days * DAY), off: null, used: [],
    ...(person ? { person, shuts, ...own } : {}) };
  writeCodes(dir, { salt, codes: [...v.codes, row] });
  return { code: grouped(code), row };
}
// Nobody else gets in with it; whoever did is a person of this server and stays. null: no such code.
export function turnOff(dir, id, now) {
  const v = readCodes(dir), c = v.codes.find(x => x.id === String(id || ''));
  if (!c) return null;
  if (!c.off) { c.off = now; writeCodes(dir, v); }
  return c;
}
// The hourly sweep's: the finished ones, 30 days after they finished. Returns how many went.
export function dropOld(dir, now) {
  const v = readCodes(dir);
  const keep = v.codes.filter(c => { const at = endedAt(c, now); return at === null || at + KEPT > now; });
  if (keep.length !== v.codes.length) writeCodes(dir, { ...v, codes: keep });
  return v.codes.length - keep.length;
}

// One address as the limit counts it. A home or a phone is handed a whole /64 of IPv6 and may use
// any address in it, so that is one place and not 2^64 of them.
export function placeOf(ip) {
  const a = String(ip || '').replace(/^::ffff:(?=\d+\.)/i, '');
  if (net.isIP(a) !== 6) return a;
  const [head, tail] = a.split('%')[0].toLowerCase().split('::');
  const h = head ? head.split(':') : [], z = tail ? tail.split(':') : [];
  const all = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - z.length)).fill('0'), ...z];
  return all.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// ── the door: one per server, because the count for everybody is one count ───────────────────
export function createCodes({ dir, now, onShut = () => {} }) {
  const wrong = new Map();                        // place -> { n, until }
  let everybody = { n: 0, until: 0, said: false };
  const count = (r) => (r && r.until > now() ? r : null);

  // null, or { why: 'limited', wait }, with `everybody` when it is not this address but all of them.
  function shut(place) {
    const mine = count(wrong.get(place)), all = count(everybody);
    if (mine && mine.n >= PER_ADDRESS) return { why: 'limited', wait: mine.until - now() };
    if (all && all.n >= FOR_EVERYBODY) return { why: 'limited', everybody: true, wait: all.until - now() };
    return null;
  }
  function take(place) {
    for (const [k, r] of wrong) if (r.until <= now()) wrong.delete(k);
    const mine = wrong.get(place) || { n: 0, until: now() + WINDOW };
    mine.n++; wrong.set(place, mine);
    if (!count(everybody)) everybody = { n: 0, until: now() + WINDOW, said: false };
    const all = everybody; all.n++;
    return {
      back() { mine.n--; all.n--; },
      // Said once for each time it shuts: an admin reads "too many wrong codes" and not sixty rows.
      wrong() { if (all.n >= FOR_EVERYBODY && !all.said) { all.said = true; onShut(); } },
    };
  }

  // What was typed: { code } with its row, or { why, wait?, row? }. `row` comes with a why only
  // when the code was a real one.
  async function find(typed, ip) {
    const code = typedCode(typed);
    if (!code) return { why: 'code' };
    const place = placeOf(ip), no = shut(place);
    if (no) return no;
    const guess = take(place);
    const { salt } = readCodes(dir);
    const hash = salt ? await hashOf(code, salt) : null;
    const row = hash && readCodes(dir).codes.find(c => c.hash.length === hash.length && crypto.timingSafeEqual(Buffer.from(c.hash), Buffer.from(hash)));
    if (!row) { guess.wrong(); return { why: 'code' }; }
    guess.back();
    const s = stateOf(row, now());
    return s === 'open' ? { row } : { why: s, row };
  }

  // A TICKET stands for a code that was found, while its person types a name and makes a passkey.
  // Without one each of those steps would carry the code again, and each could be refused in the
  // middle because strangers had used up the count for everybody. It is random, in memory, and
  // good for half an hour; what it opens is looked at again every time.
  const tickets = new Map();
  const TICKET = 30 * 60;
  function ticketFor(row) {
    for (const [k, x] of tickets) if (x.until <= now()) tickets.delete(k);
    const key = crypto.randomBytes(24).toString('base64url');
    tickets.set(key, { id: row.id, until: now() + TICKET });
    return key;
  }
  // The code a ticket stands for, as the file has it now. 'again': no such ticket, or not any more; the code itself is as good as it was.
  function byTicket(key) {
    const x = typeof key === 'string' ? tickets.get(key) : null;
    return x && x.until > now() ? byId(x.id) : { why: 'again' };
  }
  // A code that was found, as the file has it now. 'ended': it is not there any more, because a newer
  // one took its place or the phone that had asked for it went out.
  function byId(id) {
    const row = readCodes(dir).codes.find(c => c.id === id);
    if (!row) return { why: 'ended' };
    const s = stateOf(row, now());
    return s === 'open' ? { row } : { why: s, row };
  }
  // One place of a code, spent on `user`. No await in here, and the file is read again: of two
  // people finishing on the last place, the second finds the code used up. False, and nothing
  // written, when there is no place left.
  function spend(id, user) {
    const v = readCodes(dir), c = v.codes.find(x => x.id === id);
    if (!c || stateOf(c, now()) !== 'open') return false;
    c.used.push({ user, at: now() });
    writeCodes(dir, v);
    return true;
  }
  // A code a person makes for a device of their own: fifteen minutes, once, and the one before it ends.
  // `kind` is what it is for, 'app' or 'browser', and it is good for nothing else: a link asked for to
  // open a browser, shown to somebody else's app, would put the phone out that asked for it. `from` is
  // what asked: the phone's id, or the passkey of the browser. Null when `still` said no.
  async function own(u, { kind, from = null, still }) {
    const made = await createCode(dir, { label: u.name, by: u.id, now: now(), person: u.id, shuts: false, seconds: OWN_SECONDS, own: { kind, ...(from ? { from } : {}) }, still });
    if (!made) return null;
    const v = readCodes(dir);
    writeCodes(dir, { ...v, codes: v.codes.filter(c => c.person !== u.id || c.shuts !== false || c.id === made.row.id) });
    return { code: made.code, until: made.row.expires };
  }
  // Theirs that nobody used yet: over, with any page that has one open (byId finds nothing).
  function endOwn(person) {
    const v = readCodes(dir), keep = v.codes.filter(c => c.person !== person || c.shuts !== false);
    if (keep.length !== v.codes.length) writeCodes(dir, { ...v, codes: keep });
  }
  // A place somebody took and never used (app-door.mjs sweep): free again.
  function giveBack(id, user) {
    const v = readCodes(dir), c = v.codes.find(x => x.id === id), i = c ? c.used.findLastIndex(u => u.user === user) : -1;
    if (i < 0) return;
    c.used.splice(i, 1);
    writeCodes(dir, v);
  }
  // A person who is gone is gone from the list too, with any code that was for them alone; the place
  // they came in on stays spent. `whole`: a code that is over and whose people are all gone goes with the
  // last of them, because its label is most often their name. Returns the ids of the codes that went.
  function forget(user, whole = false) {
    const v = readCodes(dir), was = v.codes.map(c => c.id);
    let hit = false;
    v.codes = v.codes.filter(c => c.person !== user);
    for (const c of v.codes) for (const u of c.used) if (u.user === user) { u.user = null; hit = true; }
    if (whole && hit) v.codes = v.codes.filter(c => stateOf(c, now()) === 'open' || c.used.some(u => u.user) || !c.used.length);
    if (hit || v.codes.length !== was.length) writeCodes(dir, v);
    return was.filter(id => !v.codes.some(c => c.id === id));
  }
  // As Administration shows it: never the hash. `nameOf` gives a person's name, or null.
  const view = (c, nameOf = () => null) => ({ id: c.id, label: c.label, max: c.max, used: c.used.length, by: c.by, created: c.created, expires: c.expires,
    state: stateOf(c, now()), people: c.used.map(u => (u.user ? nameOf(u.user) : null)).filter(Boolean), ...(c.person ? { person: c.person } : {}) });
  // Without the ones people make for a phone of their own: those are theirs, and last minutes.
  const list = (nameOf) => readCodes(dir).codes.filter(c => c.shuts !== false).map(c => view(c, nameOf)).sort((a, b) => (b.state === 'open') - (a.state === 'open') || b.created - a.created);

  return { find, ticketFor, byTicket, byId, spend, own, endOwn, giveBack, forget, view, list };
}
