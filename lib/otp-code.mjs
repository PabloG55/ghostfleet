// lib/otp-code.mjs — FINDING A ONE-TIME CODE IN A MESSAGE, and telling whether the message came from
// the sign-in's sender. Shared by the emailed codes (lib/otp-imap.mjs) and the texted ones
// (lib/otp-sms.mjs), so a code is taken by one rule whichever way it came (docs/ghosts/browser.md §7).
//
// What this reads is somebody else's message, so it takes as little as it can: one code, never the
// text around it, and nothing here keeps or reports what it was handed.
//
// Node builtins only.

// THE WORDS A CODE STANDS NEXT TO, in English and Spanish. A number is taken only when it is close
// to one of them: a message that sends a code also carries dates, order numbers, phone numbers and
// a year in its footer, and the first number in it is often one of those.
const CODE_WORDS = /(?:pass)?code|c[oó]digo|verification|verificaci[oó]n|one[- ]?time|\botp\b|\bpin\b/giu;
// How far from the word a code may sit: the same sentence ("Your verification code is 482913",
// "482913 is your code").
const AFTER = 80, BEFORE = 40;
// STANDALONE: no letter or digit touching it, and no digit across a joining mark, so a run inside a
// longer number, a date (2026-12-16, 12/16), a time (12:30), thousands (1,234) or a reference
// (A1234) is never taken. A mark after a LETTER is allowed: "code:482913", "G-482913".
const RUN = (lo, hi) => new RegExp(`(?<![\\p{L}0-9_]|[0-9][./:,-])[0-9]{${lo},${hi}}(?![\\p{L}0-9_]|[./:,-][0-9])`, 'gu');

// A pattern the owner gave a sign-in: a regular expression with one group, the code. A match with
// no group is the whole match. Spaces and dashes inside a code that is only digits are dropped,
// since the field it is typed into wants the digits.
function byPattern(text, pattern) {
  let re;
  try { re = new RegExp(pattern, 'iu'); } catch { try { re = new RegExp(pattern, 'i'); } catch { return ''; } }
  const m = re.exec(text);
  if (!m) return '';
  const got = String(m[1] ?? m[0] ?? '').trim();
  return /^[0-9][0-9\s-]*$/.test(got) ? got.replace(/[\s-]/g, '') : got;
}

// The default: the standalone 4–8 digit run closest after a code word (one before a word counts
// only when none follows any), else the first standalone 6-digit run anywhere.
function byDefault(text) {
  const near = [];
  for (const w of text.matchAll(CODE_WORDS)) {
    const end = w.index + w[0].length;
    const a = RUN(4, 8).exec(text.slice(end, end + AFTER));
    if (a) near.push({ at: end + a.index, code: a[0], dist: a.index });
    // Before a word, a year is the footer's (`© 2026 Acme. Your one-time code…`), not a code.
    const start = Math.max(0, w.index - BEFORE);
    let last = null;
    for (const b of text.slice(start, w.index).matchAll(RUN(4, 8))) if (!/^(?:19|20)[0-9]{2}$/.test(b[0])) last = b;
    if (last) near.push({ at: start + last.index, code: last[0], dist: 1000 + w.index - (start + last.index) });
  }
  near.sort((x, y) => x.dist - y.dist || x.at - y.at);
  if (near.length) return near[0].code;
  const six = RUN(6, 6).exec(text);
  return six ? six[0] : '';
}

// The code in `text`, or '' when there is none. Never throws: a pattern that does not compile finds
// nothing, as a message with no code does.
export function findCode(text, pattern) {
  if (typeof text !== 'string' || !text) return '';
  const t = text.normalize('NFC');
  const got = pattern ? byPattern(t, pattern) : byDefault(t);
  return typeof got === 'string' && got.length <= 64 && !/[\0-\x1f\x7f]/.test(got) ? got : '';
}

// DOES THIS EMAIL'S SENDER MATCH THE SIGN-IN'S. `want` is a whole address (`no-reply@example.com`)
// or a glob for a whole one (`*@example.com`, `no-reply@*.example.com`), compared without case, and
// it matches the WHOLE address, never a part of one: `no-reply@bank.example` is a substring of
// `no-reply@bank.example.evil.net`, so a substring match handed that sender a sign-in's code.
//   The sender is the address in the From header. When the header has a bracketed address, that is
// the sender and nothing else in it is tried: a display name can carry an address of its own,
// "no-reply@example.com" <someone@else.example>, which gets past a server's SEARCH FROM, and the
// whole header would carry the name past a glob like `*example.com*`. With no brackets, each bare
// address in it is tried; with no address at all, the whole value.
export function senderMatches(from, want) {
  if (want == null || want === '') return true;
  if (typeof from !== 'string' || !from) return false;
  const w = String(want).trim().toLowerCase(), f = from.toLowerCase().trim();
  if (!w) return true;
  const addrs = [...f.matchAll(/<([^<>\s]+)>/g)].map(m => m[1]);
  const bare = addrs.length ? [] : (f.match(/[^\s<>",;]+@[^\s<>",;]+/g) || []);
  const whole = addrs.length ? addrs : bare.length ? bare : [f];
  if (!/[*?]/.test(w)) return whole.includes(w);
  const re = new RegExp(`^${w.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 's');
  return whole.some(x => re.test(x));
}

// DOES THIS TEXT'S SENDER MATCH THE SIGN-IN'S. A text comes from a phone number, a short code, or a
// sender name (an Apple ID address in Messages, or a name a service sends as), and it is the
// sign-in's only when it is the SAME one: compared whole, never a part of one, and never a pattern,
// since a texted code that reaches the wrong sign-in is that sign-in's code in a stranger's form. A
// number or short code is compared by its digits alone, so `+1 (555) 010-0100` and `+15550100100`
// are one sender; a country code is a digit like any other, so the sign-in's number is written as
// Messages shows it. A name is compared without case.
export function textSenderIs(from, want) {
  const norm = (s) => {
    const t = String(s ?? '').trim().toLowerCase();
    return /^[+\d\s().-]+$/.test(t) && /\d/.test(t) ? t.replace(/\D/g, '') : t.replace(/\s+/g, ' ');
  };
  const a = norm(from), b = norm(want);
  return !!a && !!b && a === b;
}

// The longest plain run of a glob, for a server-side search that can only look for a substring
// (IMAP SEARCH FROM). '' when there is none worth asking for: the match is then made here alone.
export function searchHint(want) {
  if (want == null) return '';
  const parts = String(want).split(/[*?]/).map(s => s.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  const p = parts[0] || '';
  return p.length >= 3 && /^[\x20-\x7e]+$/.test(p) && !/["\\]/.test(p) ? p : '';
}
