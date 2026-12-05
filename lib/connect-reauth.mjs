// lib/connect-reauth.mjs — one-tap MCP re-auth for a turn a connected app started
// (docs/CONNECT.md, "When an MCP server needs a sign-in").
//
// A turn an app started can find that the MCP server it was allowed needs a login. Claude Code
// answers that with a tool, `mcp__<server>__authenticate`, whose result carries an authorize URL
// and expects a person at a browser to open it and paste the callback back. In an app turn
// nobody is at the desk, so the URL goes to the app instead: the turn is HELD in `needs_auth`,
// the app runs the authorize step on the phone and posts the callback it got, and the agent is
// handed ONE step that may call `mcp__<server>__complete_authentication` and nothing else. Then
// the held turn runs again as the same turn id.
//
// This file is the half that runs in hooks and the pure parts the server shares:
//   captureAppAuth   PostToolUse, from mods/ghostfleet/hooks/login-capture.mjs: in an app turn,
//                    the authorize URL goes to <turn>.auth.json in the token's turn dir, and
//                    <fleet dir>/<sock>.<slot>.app.held tells that run's Stop it has no answer.
//   authorizeFrom    the authorize URL, its state and its redirect_uri, from a tool response
//   redirectProblem  whether the callback the app sent is the one that URL asked for
//   stepPrompt       what the re-auth step types into the agent
// lib/connect-turns.mjs owns the turn record and does the rest.
//
// Node builtins only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Ten minutes, as Claude Code's own pending login lives (mods/ghostfleet/hooks/login-shape.js).
// The variable is for the suite, which has no ten minutes to wait for an expiry.
export const authTtlMs = (env = process.env) => Number(env.GHOSTFLEET_CONNECT_AUTH_TTL_MS) || 10 * 60 * 1000;
// A login that is asked for a third time in one turn did not take, and a fourth would not either.
export const MAX_REAUTH = 2;
export const AUTH_RE = /^a_[0-9a-f]{32}$/;
const TURN_RE = /^t_[0-9a-z]{9}[0-9a-f]{16}$/;
const SERVER_RE = /^[A-Za-z0-9_-]{1,160}$/;

// The server is what sits between `mcp__` and the LAST `__`, so both spellings Claude Code has
// work: `mcp__<name>__authenticate` for a server configured on this machine, and
// `mcp__claude_ai_<Name>__authenticate` for a claude.ai connector.
export function serverOf(tool, verb = 'authenticate') {
  const m = new RegExp(`^mcp__(.+)__${verb}$`).exec(String(tool || ''));
  return m && SERVER_RE.test(m[1]) ? m[1] : null;
}
export const completeTool = (server) => `mcp__${server}__complete_authentication`;

const loopback = (u) => (u.protocol === 'http:' || u.protocol === 'https:')
  && (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && !u.username && !u.password;

// The authorize URL in a tool response. Claude Code's result for a server it can sign in to is
// `{status: "auth_url", authUrl, message}`, the message repeating the URL in prose; the field is
// read first, and any https URL in the text after it, so a response that is only the text still
// works. A URL counts only when it names exactly one `state` and one `redirect_uri`, and that
// redirect is a loopback address: that is the callback the app will be asked to send back.
//   A claude.ai connector answers `{status: "unsupported", message: "…run /mcp…"}` instead, with
// no URL at all: such a connector signs in only from the desk, and this returns null for it.
export function authorizeFrom(response) {
  const cands = [];
  if (response && typeof response === 'object' && typeof response.authUrl === 'string') cands.push(response.authUrl);
  const text = typeof response === 'string' ? response : JSON.stringify(response ?? '');
  cands.push(...(text.match(/https:\/\/[^\s<>"'`\\]+/g) || []));
  for (const c of cands) {
    try {
      const u = new URL(c);
      if (u.protocol !== 'https:' || u.username || u.password) continue;
      const state = u.searchParams.getAll('state'), ru = u.searchParams.getAll('redirect_uri');
      if (state.length !== 1 || !state[0] || ru.length !== 1) continue;
      const r = new URL(ru[0]);
      if (!loopback(r) || r.search || r.hash) continue;
      // The string as the server wrote it, not as URL re-serialises it: the app sends these
      // parameters on, and the state it gets back must be byte for byte the one asked for.
      return { authorize_url: c, state: state[0], redirect_uri: `${r.origin}${r.pathname}` };
    } catch {}
  }
  return null;
}

// Why the callback the app posted is not the one the pending authorize URL asked for, or ''.
// Same origin (scheme, host and port), same path, and one `state` equal to the one asked for.
// Nothing here fetches it: nothing listens there (docs/CONNECT.md).
export function redirectProblem(auth, redirect) {
  let u, want;
  try { u = new URL(String(redirect || '')); want = new URL(auth.redirect_uri); } catch { return 'the redirect is not a URL'; }
  if (!loopback(u)) return 'the redirect is not to localhost';
  if (u.origin !== want.origin || u.pathname !== want.pathname) return 'the redirect is not the one the sign-in asked for';
  const st = u.searchParams.getAll('state');
  if (st.length !== 1 || st[0] !== auth.state) return 'the redirect carries another sign-in\'s state';
  return '';
}

// THE CALLBACK, WRITTEN DOWN, IS A SIGN-IN SOMEBODY ELSE CAN FINISH. The step below puts the
// redirect into a prompt, and a prompt is recorded: the fleet's memory took it whole, `code` and
// `state` and all, on every agent, because every agent's hook hands its prompt to the one writer
// (bin/fleet-know-event). The same URL also arrives typed at the desk, pasted from a browser for
// a server signed in to by hand, and quoted back in an agent's answer. So this is applied where
// text is WRITTEN, never where it is delivered: the step's prompt must carry the real code to the
// agent, and every copy kept after that must not.
//   What counts as one: an http(s) URL whose query or fragment names a `code` or a `state`
// parameter and whose host is this machine (the redirect a sign-in asks for here is always
// loopback, see authorizeFrom), or any URL that names BOTH, which is the shape of every OAuth
// authorization response (RFC 6749 §4.1.2). Every value of its query and fragment is replaced,
// not only those two: an error callback carries `error_description`, and a server is free to add
// its own. The record still says a sign-in happened, to which host and path. A `code=` in prose,
// or in a URL that is not a callback (`…/search?type=code`, `…/verify?code=…` on another host
// with no state), is left exactly as it was written.
//   WITH NO SCHEME TOO, when the host is this machine. Copied out of a browser's address bar, the
// callback is `localhost:<port>/callback?code=…&state=…`: the bar hides `http://`, and that is
// what a person pastes. Four records of one such sign-in, pasted through Telegram, sailed past a
// rule that wanted the scheme: the prompt, the request it opened, and two of its state changes.
// Without a scheme only a loopback host counts, since `example.com/x?code=1&state=2` in prose is
// as likely a filename as a URL.
//   NO WORD BOUNDARY IN FRONT. A field can hold JSON-escaped text, where the newline before a
// URL on its own line is the two characters `\n`; `\b` sees `n` then `h`, no boundary, and the
// URL is not there. The scheme-less form takes those escapes as a boundary for the same reason.
//   Idempotent, because the readers redact again what the writer already did: an empty value is
// left empty, and the marker's `<` ends the URL, so a second pass changes nothing.
// Starts on a literal (`h`, `l`, `1`, `[`), as every secret shape does: this runs inside the Stop
// hook's writer.
export const CALLBACK_URL = /(?:https?:\/\/|(?:(?<=\\[nrt])|(?<![\w.@\/-]))(?=(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?[\/?#]))[^\s<>"'`\\]+/gi;
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])$/i;
export const CALLBACK_REDACTED = '<redacted>';
export function scrubCallback(url) {
  // A URL quoted in prose ends at the sentence, not at the next space: `(…&state=v).` keeps
  // its `).` outside the value it would otherwise be replaced with.
  const whole = String(url);
  const tail = /[.,;:!?)\]}]+$/.exec(whole)?.[0] || '';
  const s = whole.slice(0, whole.length - tail.length);
  const at = s.search(/[?#]/);
  if (at < 0) return whole;
  const names = new Set();
  for (const m of s.slice(at).matchAll(/[?&#;]([^=&#;]+)=/g)) names.add(m[1].toLowerCase());
  if (!names.has('code') && !names.has('state')) return whole;
  let host = '';
  try { host = new URL(/^https?:\/\//i.test(s) ? s : `http://${s}`).hostname; } catch {}
  if (!/^https?:\/\//i.test(s) && !LOOPBACK_HOST.test(host)) return whole;
  if (!LOOPBACK_HOST.test(host) && !(names.has('code') && names.has('state'))) return whole;
  return s.slice(0, at) + s.slice(at).replace(/([?&#;][^=&#;]+=)[^&#;]+/g, `$1${CALLBACK_REDACTED}`) + tail;
}
export const redactCallback = (text) => String(text ?? '').replace(CALLBACK_URL, scrubCallback);

// THE STEP'S PREFIX IS ITS OWN. A turn is `[app:<client> <turn>] `; the step that finishes its
// sign-in is `[app-auth:<client> <turn>] `, so the prompt hook marks it with the one tool it may
// call and its Stop is never read as the held turn's answer (hooks/fleet-event.sh). The callback
// goes last, on a line of its own: it carries a one-time code, and a reader that keeps the first
// line of a prompt keeps the instruction and not the code.
export function stepPrompt(client, turn, server, redirect) {
  return `[app-auth:${client} ${turn}] Finish the sign-in to ${server}: call ${completeTool(server)} with the callback URL below, and do nothing else. Do not repeat the URL.\n\n${redirect}`;
}

function write(f, value) {
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, typeof value === 'string' ? value : JSON.stringify(value) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, f);
}

// PostToolUse on `mcp__*__authenticate`. Returns null when this is not an app's turn, so the
// caller's own login capture goes ahead; otherwise what it did, and the caller does nothing more:
// a pending login is one-time, and two surfaces offering it would race for the same code.
//   The turn is the one the prompt hook armed (<mark>.armed: start, turn, dir), and only a real
// turn, never the re-auth step (which may not call this tool at all) and never a mark with no
// armed turn behind it (a forged prefix, which may call nothing).
export function captureAppAuth(input, { dir, sock, slot, env = process.env, now = Date.now() } = {}) {
  const server = serverOf(input && input.tool_name);
  if (!server || !dir || !sock || !slot || /[/\\]/.test(`${sock}${slot}`)) return null;
  const m = path.join(dir, `${sock}.${slot}.app`);
  let mark;
  try { mark = JSON.parse(fs.readFileSync(m, 'utf8')); } catch { return null; }
  let armed = [];
  try { armed = fs.readFileSync(`${m}.armed`, 'utf8').replace(/\n$/, '').split('\x1f'); } catch {}
  const [, turn = '', tdir = '', extra = ''] = armed;
  if (!TURN_RE.test(turn) || mark.turn !== turn || extra || !tdir.startsWith('/')) return { app: true, held: false };
  try { if (!fs.statSync(tdir).isDirectory()) return { app: true, held: false }; } catch { return { app: true, held: false }; }
  const found = authorizeFrom(input.tool_response);
  // No URL (a claude.ai connector): nothing the app can open, so nothing is held. The agent
  // goes on and answers in words, as for a tool its scope does not reach.
  if (!found) return { app: true, held: false };
  const id = `a_${crypto.randomBytes(16).toString('hex')}`;
  // The hold first: if the record were written and this were not, the Stop would answer the
  // turn with "please open this link" while the app was being asked to sign in.
  write(`${m}.held`, `${id}\n`);
  write(path.join(tdir, `${turn}.auth.json`), { id, server, ...found, created: now, expires: now + authTtlMs(env) });
  return { app: true, held: true, id, server, turn };
}
