// lib/apns.mjs — a notification to a native app, through Apple's push service (docs/mobile.md §9).
//
//   apnsSetup(conf)            what the config says, checked: { ok, problem, words, … } and the key,
//                              which stays inside (a symbol, so no log line or JSON can print it)
//   tokenProblem(t)            why a device token is not one, or null
//   alertFor(payload, named)   the words of the alert, from fleet-serve's own pushPayload()
//   createApns({ … }).send(…)  one notification, and what became of it: 'sent', 'maybe' or 'no'
//   lastAnswer(file)           what Apple last said, for `fleet-serve push` to print
//
// Direct, from this machine: HTTP/2 (node:http2) and an ES256 token (node:crypto), so nothing sits
// between it and Apple and nothing was added to package.json. The rules are Apple's own pages:
// "Establishing a token-based connection to APNs", "Sending notification requests to APNs" and
// "Handling notification responses from APNs".
//   WHEN A PUSH GOES IS NOT DECIDED HERE. fleet-serve decides that once, for every kind of device
// (holdStep, deviceSends, quiet_after_poll); this only delivers what it is handed.
import http2 from 'node:http2';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
export const COLLAPSE = 'attention';     // one alert at a time: the next takes its place, as Web Push's tag does
export const MAX_PAYLOAD = 4096;         // Apple's limit for an alert, in bytes
const TOKEN_LIFE = 45 * 60;              // Apple: renew after 20 minutes at the soonest and 60 at the latest
const RENEW_GAP = 20 * 60;               // "no more than once every 20 minutes", or it is a 429 of its own
const REST = 15 * 60, REST_FIRST = 60;   // how long Apple is left alone: after a refusal; and, doubling, after a 429 or a 5xx
const ANSWER_MS = 10_000, CONNECT_MS = 10_000, PING_MS = 3_000, IDLE_MS = 60_000;

// ── where it goes ───────────────────────────────────────────────────────────
// GHOSTFLEET_APNS_ADDR is the suite's stand-in, and only a loopback address is one: the variable
// cannot send anybody's device tokens to another host. IN A TEST RUN THERE IS NO OTHER ADDRESS: with
// GF_TEST_RUN set and no stand-in named, Apple's is not a fallback but a refusal, so a test that
// forgets the variable fails instead of reaching Apple.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
export function apnsAddress(environment, env = process.env) {
  const own = env.GHOSTFLEET_APNS_ADDR || '';
  if (own) {
    let u = null; try { u = new URL(own); } catch {}
    if (!u || u.protocol !== 'https:' || !LOOPBACK.has(u.hostname)) return { problem: 'GHOSTFLEET_APNS_ADDR must be https on this machine: it is for tests' };
    return { url: u.origin };
  }
  if (env.GF_TEST_RUN) return { problem: 'this is a test run, and no stand-in for Apple was named: nothing is sent' };
  return { url: HOSTS[environment] };
}

// ── the config, checked ─────────────────────────────────────────────────────
const KEY = Symbol('apns key');
const ID10 = /^[A-Z0-9]{10}$/, BUNDLE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/;
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const homed = (p) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
// THE KEY FILE IS READ HERE AND NOWHERE ELSE. Opened once and judged by what was opened, so the
// file that is checked is the file that is read. No message quotes a byte of it.
function readKey(file) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0)); }
  catch (e) { return { problem: e.code === 'ENOENT' ? `there is no key file at ${file}` : `the key file ${file} cannot be read (${e.code || 'error'})` }; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { problem: `${file} is not a file` };
    if (st.mode & 0o077) return { problem: `other accounts on this machine can open the key file, so it is not used. Fix it with: chmod 600 ${quote(file)}` };
    if (st.size > 16384) return { problem: `${file} is too big to be a key from Apple (a .p8 file)` };
    let key;
    try { key = crypto.createPrivateKey(fs.readFileSync(fd, 'utf8')); } catch { return { problem: `${file} does not hold a key from Apple (a .p8 file)` }; }
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return { problem: `the key in ${file} is of another kind than Apple's (a .p8 file)` };
    return { key, stamp: `${st.ino}:${st.mtimeMs}:${st.size}` };
  } finally { fs.closeSync(fd); }
}
// `configured` is whether anybody set this up at all; `ok` is whether it can send. `stamp` changes
// with any setting and with the file, which is what lets a refusal be forgotten once it was fixed.
export function apnsSetup(conf) {
  if (!conf || typeof conf !== 'object') return { configured: false, ok: false, problem: 'not set up' };
  const environment = conf.environment === undefined ? 'production' : conf.environment;
  const out = { configured: true, ok: false, key_id: String(conf.key_id || ''), team_id: String(conf.team_id || ''),
                bundle_id: String(conf.bundle_id || ''), environment, file: conf.key ? homed(String(conf.key)) : '', details: conf.details === true };
  const missing = [[out.file, 'the key file (--key)'], [out.key_id, 'the key id (--key-id)'], [out.team_id, 'the team id (--team-id)'],
                   [out.bundle_id, "the app's bundle id (--bundle-id)"]].filter(x => !x[0]).map(x => x[1]);
  const no = (problem) => ({ ...out, problem });
  if (missing.length) return no(`missing: ${missing.join(', ')}`);
  if (!path.isAbsolute(out.file)) return no('the path of the key file must be a full one, from /');
  if (!ID10.test(out.key_id)) return no('the key id is 10 capital letters and digits');
  if (!ID10.test(out.team_id)) return no('the team id is 10 capital letters and digits');
  if (!BUNDLE.test(out.bundle_id)) return no('the bundle id looks like com.example.app');
  if (!Object.hasOwn(HOSTS, environment)) return no("the environment is 'production' or 'sandbox'");
  const k = readKey(out.file);
  if (k.problem) return no(k.problem);
  const at = apnsAddress(environment);
  if (at.problem) return no(at.problem);
  return { ...out, ok: true, problem: '', url: at.url, [KEY]: k.key,
           stamp: crypto.createHash('sha256').update([out.key_id, out.team_id, out.bundle_id, environment, at.url, out.file, k.stamp].join('\n')).digest('base64url').slice(0, 22) };
}

// A DEVICE TOKEN is bytes in hex. Apple says not to assume its size (it is 32 bytes today), so the
// limits are only what keeps a mistake, or a megabyte, out of the config and out of a request path.
export function tokenProblem(t) {
  if (typeof t !== 'string' || !t) return 'token is required: the device token, in hex';
  if (t.length < 32 || t.length > 400) return 'token must be between 32 and 400 hex characters';
  if (t.length % 2 || !/^[0-9a-fA-F]+$/.test(t)) return 'token must be the device token in hex, two characters to a byte';
  return null;
}

// ── the words ───────────────────────────────────────────────────────────────
// APPLE CAN READ AN ALERT. A Web Push is encrypted for the phone; this is not. So the alert says
// only that something waits, and of what sort, unless the owner turned the details on. No name, no
// number of a pull request, no size, no time: each line is a fixed sentence, with a count at most.
//   Each is for one and, where there can be more, for a number of them, which stands at %@.
const PLAIN = {
  'needs-you': ['A session needs you', '%@ sessions need you'],
  answer: ['A session has an answer', '%@ sessions have answers'],
  mixed: ['A session wants you', '%@ sessions want you'],
  waiting: ['A project is waiting on you', '%@ projects are waiting on you'],
  permission: ['A session asks to use a tool', '%@ sessions wait for your OK'],
  since: ['One thing waits on you', '%@ things wait on you'],
  hold: ['A ghost asks before it goes on'],
  ask: ['A ghost has a question for you'],
  account: ['There is news about a Claude account'],
  watch: ['A pull request you were waiting for has news'],
  disk: ['A disk is filling up'],
  other: ['Something needs you'],
};
const PLAIN_BODY = 'Open the app to see it';
// EVERY LINE AN ALERT CAN SAY WITH THE DETAILS OFF, for an app to hold its translations against. The
// sentence itself is the key: a phone whose app has no line for it shows the key, which is the English.
export const LINES = [...Object.values(PLAIN).flat(), PLAIN_BODY];
export function alertFor(payload, named = false) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const n = Number.isInteger(p.n) && p.n > 0 ? p.n : 1;
  // A ghost's request has words of its own only here: named, it is that ghost, and it needs him.
  if (named) return pushText(p.kind === 'hold' || p.kind === 'ask' ? { ...p, kind: 'needs-you' } : p);
  // The disk's is sent once, so in a burst with others it is still what the line says (as sw.js).
  const kind = p.disk ? 'disk' : Object.hasOwn(PLAIN, p.kind) ? p.kind : 'other';
  const [one, more] = PLAIN[kind], line = n > 1 && more ? more : one;
  return { title: line.replace('%@', String(n)), body: PLAIN_BODY,
           loc: { 'title-loc-key': line, ...(line.includes('%@') ? { 'title-loc-args': [String(n)] } : {}), 'loc-key': PLAIN_BODY } };
}

// WITH THE DETAILS ON, WHAT THE WEB APP'S OWN NOTIFICATION SAYS, word for word. The service worker
// writes its sentence on the phone, from a payload with no prose in it; a native alert has to be
// written before it leaves. So these three are web/src/sw.js's pushText, diskText and accountText,
// and test/helpers/apns-check.mjs lifts those out of sw.js and holds the two to the same answer for
// every payload: change a sentence there and the row goes red here.
function pushText(d) {
  const usable = d && typeof d.n === 'number' && d.n > 0 && typeof d.kind === 'string';
  if (!usable) return { title: 'ghostfleet', body: 'something needs you — open to see which' };
  if (d.disk && typeof d.disk === 'object') return diskText(d.disk, d.n);
  if (d.kind === 'account' && d.account && typeof d.account === 'object') return accountText(d.account);
  const n = d.n;
  const named = Array.isArray(d.sessions) ? d.sessions.filter(x => x && x.project && x.session) : [];
  if (d.kind === 'watch' && d.watch && typeof d.watch === 'object') {
    const w = d.watch, pr = Number.isInteger(w.pr) && w.pr > 0 ? `PR #${w.pr}` : 'A pull request';
    const SAID = { merged: 'is merged', closed: 'was closed without merging', green: 'is green', red: 'went red' };
    const what = SAID[w.outcome] || 'changed';
    const asked = w.when && w.when !== w.outcome && !(w.when === 'closed' && w.outcome === 'merged') ? `you were waiting for ${w.when}` : 'that was the one you were waiting for';
    return { title: `${pr} ${what}`, body: typeof w.project === 'string' && w.project ? `${w.project} · ${asked}` : asked };
  }
  if (d.kind === 'waiting') {
    return n === 1
      ? { title: named.length === 1 ? `${named[0].project} is waiting on you` : 'a master is waiting on you', body: 'open to answer it' }
      : { title: `${n} projects are waiting on you`, body: named.length ? named.map(x => x.project).join(' · ') : 'open to answer them' };
  }
  if (d.kind === 'since') {
    return { title: n === 1 ? '1 thing waits on you' : `${n} things wait on you`,
             body: 'while you were away — open ghostfleet to see what happened' };
  }
  if (d.kind === 'permission') {
    const TOOL = { command: 'run a command', edit: 'edit a file', fetch: 'fetch from the web', mcp: 'use an MCP tool', tool: 'use a tool' };
    if (n === 1 && named.length === 1)
      return { title: `${named[0].session} asks to ${TOOL[named[0].tool] || TOOL.tool}`, body: `${named[0].project} · open to approve or deny` };
    return n === 1 ? { title: 'a session asks to use a tool', body: 'open ghostfleet to approve or deny' }
      : { title: `${n} sessions wait for your OK`, body: named.length ? named.map(x => `${x.project}/${x.session}`).join(' · ') : 'open ghostfleet to approve or deny' };
  }
  const kind = d.kind === 'needs-you' ? 'needs-you' : d.kind === 'mixed' ? 'mixed' : 'answer';
  const verb = kind === 'needs-you' ? 'needs you' : kind === 'mixed' ? 'needs you' : 'has an answer';
  if (n === 1) {
    if (named.length === 1 && named[0].server)
      return { title: `${named[0].server} needs authorization`, body: `${named[0].project}/${named[0].session} · open the fleet app` };
    return named.length === 1
      ? { title: `${named[0].session} ${verb}`, body: named[0].project }
      : { title: `a session ${verb}`, body: 'open ghostfleet to see which' };
  }
  const what = kind === 'needs-you' ? 'need you' : kind === 'mixed' ? 'want you' : 'have answers';
  return { title: `${n} sessions ${what}`,
           body: named.length ? named.map(x => `${x.project}/${x.session}${x.server ? ` · ${x.server} needs authorization` : ''}`).join(' · ') : 'open ghostfleet to see which' };
}
function diskText(d, n) {
  const size = (b) => (b >= 9.95e9 ? `${Math.round(b / 1e9)} GB` : b >= 0.9995e9 ? `${(b / 1e9).toFixed(1).replace(/\.0$/, '')} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : 'under 1 MB');
  const items = (Array.isArray(d.items) ? d.items : []).filter(i => i && i.project && i.name);
  const could = items.map(i => `${i.docker ? 'containers of ' : ''}${i.project}/${i.name} ${Number.isFinite(i.bytes) ? size(i.bytes) : '(not measured)'}`).join(', ');
  const more = Number(d.total) > items.length ? Number(d.total) - items.length : 0;
  const body = could ? `Could go: ${could}${more ? `, and ${more} more` : ''}` : more ? `${more === 1 ? '1 finished thing' : `${more} finished things`} could go — open to see` : 'Open to see it';
  return { title: `${d.host ? `${d.host}: ` : ''}the disk is filling up, ${size(Number(d.free) || 0)} free`, body: n > 1 ? `${body} · ${n - 1} more need${n === 2 ? 's' : ''} you` : body };
}
function accountText(a) {
  const p = a.profile || 'a profile';
  const at = (t) => { try { return new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
  if (a.event === 'exhausted') {
    const nl = Array.isArray(a.needs_login) && a.needs_login.length ? ` · needs /login: ${a.needs_login.join(', ')}` : '';
    const w = a.workers === 'running' ? 'workers keep running (budget ignored)'
      : a.workers === 'mixed' ? 'workers paused, except where the budget is ignored' : 'workers paused';
    return a.until
      ? { title: `all ${p} accounts exhausted`, body: `until ${at(a.until)} — ${w}${a.workers === 'running' ? '' : ', they resume then'}${nl}` }
      : { title: `no ${p} account can run`, body: `${w}${nl || ' · open ghostfleet at the desk'}` };
  }
  if (a.event === 'needs-login') {
    const who = a.account ? `${p}/${a.account}` : 'a Claude account';
    return { title: `${who} needs /login`, body: a.account ? `run /login as it in a ${p} session, then: fleet-accounts add ${p} ${a.account}` : 'see the inbox at the desk' };
  }
  if (a.event === 'blocked') {
    const who = a.account ? `${p}/${a.account}` : 'a Claude account';
    return { title: `${who} is blocked`, body: 'its organization has turned off Claude Code for it — only that organization\'s admin can turn it back on; skipped until then' };
  }
  if (a.event === 'org-stopped') {
    const n = Number.isInteger(a.stopped) && a.stopped > 0 ? a.stopped : 0;
    return { title: `${p}: ${n === 1 ? '1 session' : n ? `${n} sessions` : 'sessions'} stopped`,
             body: 'Claude Code asks whether they go on under another organization — open to see which, and what to pick' };
  }
  if (a.event === 'resumed') return { title: `${p}: resumed`, body: a.to ? `on ${a.to}` : 'an account has room again' };
  const why = a.cause === 'limit' && a.limit ? ` (${a.limit} at ${a.pct}%)` : a.cause === 'needs-login' ? ' (it needs /login)' : a.cause === 'blocked' ? ' (it is blocked by its organization)' : a.cause === 'by-hand' ? ' (by hand)' : '';
  return { title: `${p}: switched${a.to ? ' to ' + a.to : ' account'}`, body: `${a.from ? 'from ' + a.from : 'to another login'}${why}` };
}
// The body Apple is posted. `id` is the only thing of ours in it: random, and good for one question
// to this server, GET /api/push/open, which answers it only for the client it was sent to.
//   `category` is what gives an alert its buttons, and only the app knows what one means. `sound: false`
// changes what the list on the phone says and lights up nothing.
export function apnsBody({ title, body, loc }, id, { category = '', sound = true } = {}) {
  const cut = (s, max) => Buffer.from(String(s)).subarray(0, max).toString('utf8').replace(/\uFFFD$/, '');
  return JSON.stringify({ aps: { alert: { title: cut(title, 500), body: cut(body, 2000), ...loc }, ...(sound ? { sound: 'default' } : { 'interruption-level': 'passive' }), ...(category ? { category } : {}) }, ...(id ? { id } : {}) });
}

// ── what an answer means ────────────────────────────────────────────────────
// Apple's reasons, sorted by whose fault it is. DEAD is the device's: it is removed, and only it.
// REFUSED is the key's or the settings', the same for every device, so it is said once and Apple is
// then left alone for a while. NOT_THIS_APP is a setting's too, but Apple says it of one device, and
// another may be fine. Everything else is about this one push.
const DEAD = new Set(['BadDeviceToken', 'Unregistered', 'ExpiredToken']);
const NOT_THIS_APP = 'DeviceTokenNotForTopic';
const REFUSED = {
  InvalidProviderToken: 'Apple does not accept the key: the key file, the key id and the team id must belong together, and the key must not have been revoked',
  ExpiredProviderToken: "Apple calls a token made just now too old: this machine's clock is wrong",
  BadEnvironmentKeyIdInToken: 'the key is for the other environment: production and sandbox each take their own',
  UnrelatedKeyIdInToken: 'the key is not one for this app',
  MissingProviderToken: 'Apple saw no key in the request',
  Forbidden: 'Apple does not allow this key to do that',
  TopicDisallowed: 'the key may not send to this bundle id',
  BadTopic: 'Apple does not know this bundle id',
  MissingTopic: 'Apple saw no bundle id in the request',
  [NOT_THIS_APP]: 'that device is registered for another app than the bundle id set here',
};
export const isDead = (r) => r.status === 410 || DEAD.has(r.reason);
export const isRefusal = (r) => !!r && (r.status === 403 || Object.hasOwn(REFUSED, r.reason));
export const refusalWords = (reason) => REFUSED[reason] || 'Apple refused the key';

// WHAT APPLE LAST SAID, in a file beside serve.json: the daemon hears it and `fleet-serve push`,
// another process, is asked about it. No device token, no key and nothing of the alert's.
const readState = (file) => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } };
export const lastAnswer = (file) => readState(file).last || null;

const b64u = (s) => Buffer.from(s).toString('base64url');
// A stream's end, however it comes: an answer, the stream closed with none, or no word in time.
const settled = (stream, ms) => new Promise((resolve) => {
  let status = 0, body = '', done = false;
  const end = (r) => { if (done) return; done = true; clearTimeout(t); resolve(r); };
  const t = setTimeout(() => { end({ status: 0, late: true }); try { stream.close(http2.constants.NGHTTP2_CANCEL); } catch {} }, ms);
  stream.setEncoding('utf8');
  stream.on('response', h => { status = Number(h[':status']) || 0; });
  stream.on('data', d => { if (body.length < 2000) body += d; });
  stream.on('end', () => { if (status) end({ status, body }); });
  stream.on('error', () => {});
  stream.on('close', () => end({ status, body, code: stream.rstCode }));
});

// ── the connection, the token and one push ──────────────────────────────────
//   state  the file for lastAnswer(), or ''     now()  seconds, so the suite can move the clock
export function createApns({ state = '', now = () => Date.now() / 1000, times = {}, connectOptions = {} } = {}) {
  const T = { answer: ANSWER_MS, connect: CONNECT_MS, ping: PING_MS, idle: IDLE_MS, ...times };
  let conn = null;                       // { session, stamp, used, goaway }
  let tok = null;                        // { jwt, at, stamp }
  let renewed = -Infinity;               // when a token was last made because Apple called one expired
  let refused = state ? readState(state).refused || null : null;   // { reason, stamp, at }: the key's own refusal
  const rests = new Map();               // device -> { until, step, said }
  let line = Promise.resolve();          // one push at a time: a new connection takes one stream anyway

  function token(setup, { again = false } = {}) {
    const t = now(), age = tok ? t - tok.at : Infinity;
    if (!again && tok && tok.stamp === setup.stamp && age >= 0 && age < TOKEN_LIFE) return tok.jwt;
    const signed = `${b64u(JSON.stringify({ alg: 'ES256', kid: setup.key_id }))}.${b64u(JSON.stringify({ iss: setup.team_id, iat: Math.floor(t) }))}`;
    // ieee-p1363: the raw r||s a JWT carries. Node's default is DER, which Apple calls InvalidProviderToken.
    const sig = crypto.sign('sha256', Buffer.from(signed), { key: setup[KEY], dsaEncoding: 'ieee-p1363' });
    tok = { jwt: `${signed}.${sig.toString('base64url')}`, at: t, stamp: setup.stamp };
    return tok.jwt;
  }

  function drop() { const c = conn; conn = null; if (c) try { c.session.destroy(); } catch {} }
  const usable = (c) => !c.session.closed && !c.session.destroyed && !c.goaway;
  // THE FIRST SETTINGS FRAME, not only the handshake: it is the peer's first word of HTTP/2, so a
  // connection that ends before it has certainly carried no push.
  function open(setup) {
    return new Promise((resolve, reject) => {
      const session = http2.connect(setup.url, { ...connectOptions });
      const c = { session, stamp: setup.stamp, used: Date.now(), goaway: null };
      const fail = (e) => { clearTimeout(t); try { session.destroy(); } catch {} reject(e); };
      const t = setTimeout(() => fail(new Error('no connection in time')), T.connect);
      session.on('error', fail);
      session.on('close', () => fail(new Error('the connection closed')));
      session.on('goaway', (code, last, data) => {
        let reason = ''; try { reason = String(JSON.parse(Buffer.from(data || []).toString('utf8')).reason || '').slice(0, 60); } catch {}
        c.goaway = { last, reason: /^[A-Za-z]+$/.test(reason) ? reason : '' };
      });
      session.once('remoteSettings', () => { clearTimeout(t); session.unref(); resolve(c); });
    });
  }
  // A CONNECTION LEFT IDLE IS ASKED FIRST. Apple wants one kept for hours, and this one may have
  // slept with its laptop: a push written into a dead connection is never answered, and could then
  // not be sent again, because nothing says it did not arrive. A ping costs nothing and can.
  const alive = (c) => new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), T.ping);
    const done = (ok) => { clearTimeout(t); resolve(ok); };
    try { if (!c.session.ping(e => done(!e))) done(false); } catch { done(false); }
  });
  async function connection(setup) {
    if (conn && (conn.stamp !== setup.stamp || !usable(conn))) drop();
    if (conn && Date.now() - conn.used > T.idle && !(await alive(conn))) drop();
    if (!conn) conn = await open(setup);
    return conn;
  }

  // ONE TRY. `unsent: true` says the push certainly never reached Apple, and is the only thing that
  // lets it be tried again: no connection, a stream Apple refused, or one past the last it says it
  // handled. A request that went out and got no answer MAY have arrived, and is left at that.
  async function once(setup, device, { id, body, ttl, collapse }) {
    let c, stream;
    try {
      c = await connection(setup);
      stream = c.session.request({
        ':method': 'POST', ':path': `/3/device/${device}`,
        authorization: `bearer ${token(setup)}`,
        'apns-topic': setup.bundle_id, 'apns-push-type': 'alert', 'apns-priority': '10',
        'apns-id': id, 'apns-collapse-id': collapse, 'apns-expiration': String(Math.floor(now()) + ttl),
        'content-type': 'application/json',
        // Never kept in either end's header table, as Apple asks of these two.
        [http2.sensitiveHeaders]: [':path', 'authorization'],
      });
    } catch (e) { drop(); return { status: 0, unsent: true, why: e.code || e.message }; }
    const answer = settled(stream, T.answer);
    stream.end(body);
    const r = await answer;
    c.used = Date.now();
    if (r.status) {
      let reason = ''; try { reason = String(JSON.parse(r.body || '{}').reason || '').slice(0, 60); } catch {}
      return { status: r.status, reason: /^[A-Za-z]+$/.test(reason) ? reason : '' };
    }
    const unsent = r.code === http2.constants.NGHTTP2_REFUSED_STREAM || !!(c.goaway && stream.id > c.goaway.last);
    drop();
    return { status: 0, unsent, why: r.late ? 'no answer in time' : c.goaway?.reason || 'the connection dropped' };
  }

  // One notification to one device.
  //   outcome  'sent'   Apple took it
  //            'maybe'  it went out and nothing came back: it may have arrived, so it is NOT sent again
  //            'no'     it did not arrive. `dead`: the device is gone. `refused`: the words for a key
  //                     or a setting Apple will not take, with `say` true only the first time.
  //                     `wait`: seconds to leave Apple alone (resting() says the same)
  // The same apns-id goes on both tries. Every push has the same apns-collapse-id, but the few that must
  // not take another's place, which bring their own.
  async function push(setup, device, { body, ttl = 900, collapse = COLLAPSE }) {
    const id = crypto.randomUUID(), m = { id, body, ttl, collapse };
    if (Buffer.byteLength(body) > MAX_PAYLOAD) return { outcome: 'no', status: 0, reason: '', id, why: 'the notification is too big' };
    let r = await once(setup, device, m);
    if (r.unsent) r = await once(setup, device, m);
    else if (r.reason === 'ExpiredProviderToken' && now() - renewed >= RENEW_GAP) {
      renewed = now();
      token(setup, { again: true });
      r = await once(setup, device, m);
    }
    const out = { status: r.status, reason: r.reason || '', id, ...(r.why ? { why: r.why } : {}) };
    if (!r.status) return { outcome: r.unsent ? 'no' : 'maybe', ...out };
    const was = rests.get(device);
    if (r.status === 200 || isDead(r)) {
      // Either is Apple's word on a device, which it gives only to a key it accepts.
      rests.delete(device); refused = null;
      return r.status === 200 ? { outcome: 'sent', ...out } : { outcome: 'no', dead: true, ...out };
    }
    if (isRefusal(r)) {
      const mark = `${r.reason || r.status}\n${setup.stamp}`;
      let say;
      if (r.reason === NOT_THIS_APP) { say = was?.said !== mark; rests.set(device, { until: now() + REST, said: mark, stamp: setup.stamp }); }
      else { say = !(refused && refused.mark === mark); refused = { mark, stamp: setup.stamp, at: now() }; }
      drop();                            // a token of another key needs a connection of its own
      return { outcome: 'no', refused: refusalWords(r.reason), say, wait: REST, ...out };
    }
    if (r.status === 429 || r.status >= 500) {
      const wait = Math.min(REST, (was?.step || REST_FIRST / 2) * 2);
      rests.set(device, { until: now() + wait, step: wait });
      return { outcome: 'no', wait, ...out };
    }
    return { outcome: 'no', ...out };
  }

  // Seconds until Apple is asked again about this device; 0 is now. A changed setting or a changed
  // key file is another stamp, and what was refused under the old one says nothing about it.
  function resting(setup, device) {
    const d = rests.get(device);
    const until = Math.max(d && (!d.stamp || d.stamp === setup.stamp) ? d.until : 0, refused && refused.stamp === setup.stamp ? refused.at + REST : 0);
    return Math.max(0, Math.min(REST, Math.ceil(until - now())));
  }
  function keep(r) {
    if (!state) return;
    const last = { at: Math.floor(now()), outcome: r.outcome, status: r.status, reason: r.reason, ...(r.why ? { why: r.why } : {}) };
    try {
      fs.writeFileSync(`${state}.${process.pid}.tmp`, JSON.stringify({ last, refused }) + '\n', { mode: 0o600 });
      fs.renameSync(`${state}.${process.pid}.tmp`, state);
    } catch {}
  }
  return {
    resting,
    // `force` asks Apple even while it is being left alone: a person asked for a test.
    send(setup, device, message, { force = false } = {}) {
      const run = line.then(async () => {
        if (!setup.ok) return { outcome: 'no', status: 0, reason: '', why: setup.problem };
        const wait = force ? 0 : resting(setup, device);
        if (wait) return { outcome: 'no', status: 0, reason: '', wait, resting: true };
        const r = await push(setup, device, message);
        keep(r);
        return r;
      });
      line = run.catch(() => {});
      return run;
    },
    close: drop,
  };
}
