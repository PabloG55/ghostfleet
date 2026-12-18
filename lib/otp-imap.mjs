// lib/otp-imap.mjs — A ONE-TIME CODE THAT CAME BY EMAIL (docs/ghosts/browser.md §7): read from the
// sign-in's mailbox over IMAP, without changing anything in it.
//
// lib/ghost-signins.mjs resolveFill calls emailCode at fill time, with the mailbox the owner set on
// the sign-in, its password read from its source, and the moment the code was asked for. The code
// goes back to the fill and from there into the page; it is in no log line, audit row or error.
//
// READ ONLY, AND SAID SO IN THE COMMANDS. The mailbox is the owner's, and a ghost reading it must
// leave no mark: a message it read must still look unread, and nothing is moved or deleted. So the
// inbox is opened with EXAMINE, never SELECT; a body is fetched with BODY.PEEK[], which does not set
// \Seen; and no STORE, COPY, MOVE, EXPUNGE or DELETE is ever sent. The suite's stub server records
// every command and the rows read them back.
//
// TLS, VERIFIED. Over port 993 by default, the certificate checked against the system's roots and
// the mail server's name. A test's own CA is ADDED through GHOSTFLEET_IMAP_CA (a PEM file); there is
// no switch that turns verification off. A server whose certificate does not verify is never sent
// the user or the password.
//
// WHAT A FAILURE SAYS. Plain words, the mail server's name and port at most: never the server's own
// text (it can echo the user), never a message's text, never a code.
//
// Node builtins only.
import tls from 'node:tls';
import net from 'node:net';
import fs from 'node:fs';
import { findCode, senderMatches, searchHint } from './otp-code.mjs';

export const POLL_MS = 5000;
export const SLACK_MS = 5000;               // a message stamped this much before `since` still counts
export const DEFAULT_TIMEOUT = 120, MAX_TIMEOUT = 300;   // seconds
const CONNECT_MS = 20000, COMMAND_MS = 30000, FETCH_MS = 60000;
const MAX_LITERAL = 8 * 1024 * 1024;        // one message's bytes, at most
const MAX_BODY = 2 * 1024 * 1024;           // a message bigger than this is not a code's
const NEWEST = 40;                          // how many of the day's messages are looked at, newest first
const fail = (status, text) => Object.assign(new Error(text), { status });

// ── the connection: one tagged command at a time ─────────────────────────────────────────────
// A response is a line, or a line with literals in it (`{n}` then n bytes), read whole before it is
// handed on. Untagged lines collect on the command in flight; its tagged line ends it.
class Conn {
  constructor(sock, where) {
    this.sock = sock; this.where = where;
    this.buf = Buffer.alloc(0); this.pos = 0; this.start = 0;
    this.n = 0; this.cur = null; this.pre = []; this.err = null; this.onPre = null;
    sock.on('data', (d) => this.data(d));
    sock.on('error', (e) => this.die(e));
    sock.on('close', () => this.die(fail(502, `the mail server at ${where} closed the connection`)));
  }
  die(e) {
    if (this.err) return;
    this.err = e && e.status ? e : fail(502, `the mail server at ${this.where} could not be read`);
    const c = this.cur; this.cur = null;
    if (c) { c.contReject?.(this.err); c.reject(this.err); }
    this.onPre?.();
    try { this.sock.destroy(); } catch {}
  }
  data(d) {
    if (this.err) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    if (this.buf.length - this.start > MAX_LITERAL + 65536) return this.die(fail(502, `the mail server at ${this.where} sent more than one message's worth at once`));
    for (;;) {
      const crlf = this.buf.indexOf('\r\n', this.pos);
      if (crlf < 0) break;
      const lit = /\{(\d{1,10})\+?\}$/.exec(this.buf.subarray(Math.max(this.pos, crlf - 16), crlf).toString('latin1'));
      if (lit) {
        const n = Number(lit[1]);
        if (n > MAX_LITERAL) return this.die(fail(502, `the mail server at ${this.where} sent a message too large to read`));
        if (this.buf.length < crlf + 2 + n) break;
        this.pos = crlf + 2 + n;
        continue;
      }
      const unit = this.buf.subarray(this.start, crlf);
      this.start = this.pos = crlf + 2;
      this.unit(unit);
      if (this.err) return;
    }
    if (this.start) { this.buf = this.buf.subarray(this.start); this.pos -= this.start; this.start = 0; }
  }
  unit(u) {
    const head = u.subarray(0, 64).toString('latin1');
    const c = this.cur;
    if (!c) { if (this.pre.length < 16) this.pre.push(u); this.onPre?.(); return; }
    if (head.startsWith('+')) { const r = c.cont; c.cont = null; c.contReject = null; r?.(); return; }
    if (head.startsWith('* ')) { c.untagged.push(u); return; }
    const m = /^(\S+) (OK|NO|BAD)\b/i.exec(head);
    if (m && m[1] === c.tag) {
      this.cur = null;
      c.contReject?.(fail(502, `the mail server at ${this.where} refused a command`));
      c.resolve({ status: m[2].toUpperCase(), untagged: c.untagged });
    }
  }
  // The greeting: `* OK` or `* PREAUTH`, before any command.
  async greeting() {
    const end = Date.now() + COMMAND_MS;
    while (!this.pre.length && !this.err && Date.now() < end) await new Promise(r => { this.onPre = r; setTimeout(r, 200); });
    this.onPre = null;
    if (this.err) throw this.err;
    const g = (this.pre.shift() || Buffer.alloc(0)).toString('latin1');
    if (!/^\* (OK|PREAUTH)\b/i.test(g)) throw fail(502, `the mail server at ${this.where} did not greet as an IMAP server`);
  }
  // parts: raw atoms (strings), or { lit: Buffer } sent as a synchronizing literal.
  cmd(parts, ms = COMMAND_MS) {
    if (this.err) return Promise.reject(this.err);
    const tag = `g${++this.n}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.die(fail(504, `the mail server at ${this.where} stopped answering`)), ms);
      this.cur = { tag, untagged: [], cont: null, contReject: null,
                   resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      this.send(tag, parts).catch(e => this.die(e));
    });
  }
  async send(tag, parts) {
    let line = tag;
    for (const p of parts) {
      if (typeof p === 'string') { line += ` ${p}`; continue; }
      this.sock.write(`${line} {${p.lit.length}}\r\n`);
      line = '';
      const c = this.cur;
      if (!c) return;
      await new Promise((res, rej) => { c.cont = res; c.contReject = rej; });
      this.sock.write(p.lit);
    }
    this.sock.write(`${line}\r\n`);
  }
}
// A string as IMAP takes it: quoted when it is plain printable ASCII, a literal otherwise (a
// password with a non-ASCII letter, a quote or a backslash is sent byte for byte, never escaped).
const astring = (s) => (/^[\x20-\x7e]*$/.test(s) && !/["\\]/.test(s) ? `"${s}"` : { lit: Buffer.from(s, 'utf8') });

function caList() {
  const f = process.env.GHOSTFLEET_IMAP_CA;
  if (!f) return undefined;
  let extra;
  try { extra = fs.readFileSync(f, 'utf8'); } catch { throw fail(502, 'the extra certificate authority in GHOSTFLEET_IMAP_CA cannot be read'); }
  return [...tls.rootCertificates, extra];
}

const TRUST = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'CERT_UNTRUSTED', 'CERT_REJECTED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_SIGNATURE_FAILURE', 'INVALID_CA']);
function open(host, port) {
  const at = `${host}:${port}`;
  return new Promise((resolve, reject) => {
    let sock;
    try {
      sock = tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, ca: caList(), rejectUnauthorized: true, minVersion: 'TLSv1.2' });
    } catch (e) { reject(e.status ? e : fail(502, `could not reach the mail server at ${at}`)); return; }
    const timer = setTimeout(() => { sock.destroy(); reject(fail(504, `the mail server at ${at} did not answer`)); }, CONNECT_MS);
    sock.once('secureConnect', () => { clearTimeout(timer); sock.removeAllListeners('error'); resolve(new Conn(sock, at)); });
    sock.once('error', (e) => {
      clearTimeout(timer);
      reject(TRUST.has(e.code) ? fail(502, `the mail server at ${at} did not show a certificate this computer trusts, so nothing was sent to it`)
        : e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === 'EHOSTUNREACH' || e.code === 'ETIMEDOUT' || e.code === 'EAI_AGAIN'
          ? fail(502, `could not reach the mail server at ${at}`)
          : fail(502, `the mail server at ${at} could not be spoken to securely`));
    });
  });
}

// ── what a response says ─────────────────────────────────────────────────────────────────────
// A response's parenthesized data as tokens: atoms and quoted strings as text, literals as Buffers,
// lists as arrays. Enough for SEARCH and FETCH.
function tokens(u) {
  let i = 0;
  const out = [], stack = [out];
  const top = () => stack[stack.length - 1];
  while (i < u.length) {
    const ch = u[i];
    if (ch === 0x20) { i++; continue; }
    if (ch === 0x28) { const l = []; top().push(l); stack.push(l); i++; continue; }
    if (ch === 0x29) { if (stack.length > 1) stack.pop(); i++; continue; }
    if (ch === 0x22) {
      let s = '', j = i + 1;
      while (j < u.length && u[j] !== 0x22) { if (u[j] === 0x5c && j + 1 < u.length) j++; s += String.fromCharCode(u[j]); j++; }
      top().push(s); i = j + 1; continue;
    }
    if (ch === 0x7b) {
      const close = u.indexOf(0x7d, i);
      const n = Number(u.subarray(i + 1, close).toString('latin1').replace('+', ''));
      const from = close + 3;                         // past `}\r\n`
      top().push(u.subarray(from, from + n)); i = from + n; continue;
    }
    let j = i;
    // An atom ends at a space or a paren; `BODY[]`, `BODY[]<0>` and `BODY[HEADER.FIELDS (FROM)]` keep
    // their brackets, and a bracket's own list stays inside the atom.
    let depth = 0;
    while (j < u.length) {
      const c = u[j];
      if (c === 0x5b) depth++;
      else if (c === 0x5d) depth--;
      else if (depth <= 0 && (c === 0x20 || c === 0x28 || c === 0x29)) break;
      j++;
    }
    top().push(u.subarray(i, j).toString('latin1')); i = j;
  }
  return out;
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// INTERNALDATE: "17-Jul-1996 02:44:25 -0700", in milliseconds.
export function internalDate(s) {
  const m = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})\s*$/.exec(String(s || ''));
  if (!m) return NaN;
  const mon = MONTHS.indexOf(m[2].toLowerCase());
  if (mon < 0) return NaN;
  const off = (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  return Date.UTC(Number(m[3]), mon, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])) - off * 60000;
}
const imapDay = (ms) => { const d = new Date(ms); return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()][0].toUpperCase()}${MONTHS[d.getUTCMonth()].slice(1)}-${d.getUTCFullYear()}`; };
// `* 12 FETCH (…)` → { n, INTERNALDATE, RFC822.SIZE, BODY[] }
function fetched(u) {
  const t = tokens(u);
  if (t[0] !== '*' || !/^\d+$/.test(t[1]) || String(t[2]).toUpperCase() !== 'FETCH' || !Array.isArray(t[3])) return null;
  const out = { n: Number(t[1]) };
  for (let i = 0; i + 1 < t[3].length; i += 2) {
    const k = String(t[3][i]).toUpperCase();
    out[k.startsWith('BODY[') ? 'BODY[]' : k] = t[3][i + 1];
  }
  return out;
}

// ── MIME ─────────────────────────────────────────────────────────────────────────────────────
function headBody(buf) {
  let at = buf.indexOf('\r\n\r\n'), skip = 4;
  const lf = buf.indexOf('\n\n');
  if (lf >= 0 && (at < 0 || lf < at)) { at = lf; skip = 2; }
  return at < 0 ? [buf, Buffer.alloc(0)] : [buf.subarray(0, at), buf.subarray(at + skip)];
}
function headers(raw) {
  const out = {};
  for (const line of raw.toString('latin1').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = /^([!-9;-~]+):\s*(.*)$/.exec(line);
    if (m) (out[m[1].toLowerCase()] ||= []).push(m[2].trim());
  }
  return out;
}
// `text/plain; charset="utf-8"` → { type, params }
function contentType(v) {
  const [type, ...rest] = String(v || 'text/plain').split(';');
  const params = {};
  for (const p of rest) {
    const m = /^\s*([^=\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s;]*))/.exec(p);
    if (m) params[m[1].toLowerCase()] = m[2] != null ? m[2].replace(/\\(.)/g, '$1') : m[3];
  }
  return { type: type.trim().toLowerCase() || 'text/plain', params };
}
function charsetText(bytes, charset) {
  const cs = String(charset || 'utf-8').trim().toLowerCase().replace(/^"|"$/g, '');
  const label = /^(us-)?ascii$|^iso[-_]?8859[-_]1$|^latin-?1$|^l1$|^cp1252$|^windows-1252$/.test(cs) ? 'windows-1252' : cs;
  try { return new TextDecoder(label).decode(bytes); }
  catch { return label === 'windows-1252' ? Buffer.from(bytes).toString('latin1') : Buffer.from(bytes).toString('utf8'); }
}
export function qpDecode(s) {
  const t = String(s).replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { out.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(t.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}
const b64Decode = (s) => Buffer.from(String(s).replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
function bodyBytes(buf, cte) {
  const e = String(cte || '').trim().toLowerCase();
  if (e === 'base64') return b64Decode(buf.toString('latin1'));
  if (e === 'quoted-printable') return qpDecode(buf.toString('latin1'));
  return buf;
}
// RFC 2047 encoded words in a header (a From with a name in Spanish, a subject).
export function decodeWords(v) {
  return String(v || '').replace(/(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, (_, cs, enc, txt) => {
      const bytes = enc.toUpperCase() === 'B' ? b64Decode(txt) : qpDecode(txt.replace(/_/g, ' '));
      return charsetText(bytes, cs.replace(/\*.*$/, ''));
    });
}
export function htmlText(html) {
  return String(html)
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?(?:br|p|div|tr|li|ul|ol|table|tbody|h[1-6]|blockquote|section|article|header|footer)\b[^>]*>/gi, '\n')
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .replace(/&#(\d{1,7});/g, (_, d) => { const n = Number(d); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; })
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => { const n = parseInt(h, 16); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; })
    .replace(/&(lt|gt|quot|apos|amp);/gi, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: '\'', amp: '&' })[e.toLowerCase()])
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n[ \n]*/g, '\n')
    .trim();
}
// One message: who it is from, its subject, and the text of its plain and html parts, in that order.
export function readMessage(buf) {
  const [h0, b0] = headBody(buf);
  const top = headers(h0);
  const plain = [], html = [];
  let parts = 0;
  const walk = (h, body, depth) => {
    if (depth > 8 || ++parts > 64) return;
    const ct = contentType(h['content-type']?.[0]);
    if (/^attachment\b/i.test(h['content-disposition']?.[0] || '')) return;
    if (ct.type.startsWith('multipart/')) {
      const b = ct.params.boundary;
      if (!b) return;
      const s = body.toString('latin1'), mark = `--${b}`;
      const pieces = s.split(new RegExp(`(?:^|\\r?\\n)${mark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*(?=\\r?\\n|$)`));
      for (const piece of pieces.slice(1)) {
        const p = Buffer.from(piece.replace(/^\r?\n/, ''), 'latin1');
        const [ph, pb] = headBody(p);
        if (!ph.length && !pb.length) continue;
        walk(headers(ph), pb, depth + 1);
      }
      return;
    }
    if (ct.type === 'message/rfc822') { const [ih, ib] = headBody(bodyBytes(body, h['content-transfer-encoding']?.[0])); walk(headers(ih), ib, depth + 1); return; }
    if (ct.type !== 'text/plain' && ct.type !== 'text/html') return;
    const text = charsetText(bodyBytes(body, h['content-transfer-encoding']?.[0]), ct.params.charset);
    (ct.type === 'text/html' ? html : plain).push(ct.type === 'text/html' ? htmlText(text) : text);
  };
  walk(top, b0, 0);
  return { from: decodeWords(top.from?.[0] || ''), subject: decodeWords(top.subject?.[0] || ''), plain, html };
}
// The code in one message: in its subject and plain text first, then in its html as text.
export function codeOf(msg, pattern) {
  return findCode([msg.subject, ...msg.plain].join('\n'), pattern) || findCode([msg.subject, ...msg.html].join('\n'), pattern);
}

// ── the wait ─────────────────────────────────────────────────────────────────────────────────
// One session for the whole wait: log in, EXAMINE, then every POLL_MS a NOOP (so the server reports
// what arrived) and a SEARCH. A message is looked at once: its date and size first, and its body
// only when it is new enough and small enough.
async function session({ host, port, user, password, from, pattern, since, deadline, pollMs, seen }) {
  const c = await open(host, port);
  const at = `${host}:${port}`;
  try {
    await c.greeting();
    const login = await c.cmd(['LOGIN', astring(user), astring(password)]);
    if (login.status !== 'OK') throw fail(502, `the mail server at ${at} refused the mailbox's user and password`);
    const ex = await c.cmd(['EXAMINE', 'INBOX']);
    if (ex.status !== 'OK') throw fail(502, `the mail server at ${at} would not open the inbox to read`);
    const hint = searchHint(from);
    for (let first = true; ; first = false) {
      if (!first) {
        const left = deadline - Date.now();
        if (left <= 0) return '';
        await new Promise(r => setTimeout(r, Math.min(pollMs, left)));
        await c.cmd(['NOOP']);
      }
      const q = ['SEARCH', 'SINCE', imapDay(since - 24 * 3600 * 1000), ...(hint ? ['FROM', `"${hint}"`] : [])];
      const s = await c.cmd(q);
      if (s.status !== 'OK') throw fail(502, `the mail server at ${at} would not search the inbox`);
      const nums = [...new Set(s.untagged.flatMap(u => { const m = /^\* SEARCH\b(.*)$/i.exec(u.toString('latin1')); return m ? m[1].trim().split(/\s+/).filter(x => /^\d+$/.test(x)).map(Number) : []; }))]
        .sort((a, b) => b - a).slice(0, NEWEST);
      if (nums.length) {
        const meta = await c.cmd(['FETCH', nums.join(','), '(INTERNALDATE RFC822.SIZE)']);
        const rows = meta.untagged.map(fetched).filter(Boolean)
          .map(f => ({ n: f.n, at: internalDate(f.INTERNALDATE), size: Number(f['RFC822.SIZE']) || 0 }))
          .filter(r => r.at > since - SLACK_MS && r.size <= MAX_BODY && !seen.has(`${r.n}|${r.at}`))
          .sort((a, b) => b.at - a.at || b.n - a.n);
        for (const r of rows) {
          seen.add(`${r.n}|${r.at}`);
          const f = await c.cmd(['FETCH', String(r.n), '(INTERNALDATE BODY.PEEK[])'], FETCH_MS);
          const got = f.untagged.map(fetched).find(x => x && x.n === r.n && Buffer.isBuffer(x['BODY[]']));
          if (!got) continue;
          const when = internalDate(got.INTERNALDATE);
          if (!(when > since - SLACK_MS)) continue;
          const msg = readMessage(got['BODY[]']);
          if (!senderMatches(msg.from, from)) continue;
          const code = codeOf(msg, pattern);
          if (code) return code;
        }
      }
      if (Date.now() >= deadline) return '';
    }
  } finally {
    try { if (!c.err) await c.cmd(['LOGOUT'], 5000); } catch {}
    try { c.sock.destroy(); } catch {}
  }
}

// THE CODE, or a plain refusal. `since` is the moment the code was asked for (ms); a message counts
// only when the server stamped it after that, less SLACK_MS for two clocks. `timeout` is seconds.
export async function emailCode({ imap = {}, password, from, pattern, since = Date.now(), timeout = DEFAULT_TIMEOUT, pollMs = POLL_MS } = {}) {
  const host = String(imap.host || ''), port = imap.port == null || imap.port === '' ? 993 : Number(imap.port), user = String(imap.user || '');
  if (!host || !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$|^[0-9a-fA-F:]+$/.test(host)) throw fail(400, 'the mail server is a host name, like imap.example.com');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail(400, 'the mail server\'s port is 1–65535');
  if (!user || typeof password !== 'string' || !password) throw fail(409, 'the mailbox\'s user or password is not set');
  const secs = Math.min(MAX_TIMEOUT, Math.max(1, Number.isFinite(Number(timeout)) ? Math.round(Number(timeout)) : DEFAULT_TIMEOUT));
  const start = Number.isFinite(Number(since)) && Number(since) > 0 ? Number(since) : Date.now();
  const deadline = Date.now() + secs * 1000;
  const seen = new Set();
  // A dropped connection mid-wait is opened again, three times at most; a refusal (the password,
  // the certificate, the inbox) is final at once.
  for (let tries = 0; ; tries++) {
    try {
      const code = await session({ host, port, user, password, from, pattern, since: start, deadline, pollMs: Math.max(50, Number(pollMs) || POLL_MS), seen });
      if (code) return code;
      break;
    } catch (e) {
      const final = /refused|certificate|inbox|search|greet|securely|too large|worth|not set|host name|port/.test(e.message || '');
      if (final || tries >= 2 || Date.now() >= deadline) throw e.status ? e : fail(502, `the mail server at ${host}:${port} could not be read`);
      await new Promise(r => setTimeout(r, Math.min(POLL_MS, Math.max(0, deadline - Date.now()))));
    }
  }
  throw fail(504, `no code came by email in ${secs} second${secs === 1 ? '' : 's'}`);
}
