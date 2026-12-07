// lib/secret-shape.mjs — what may be kept of text a person pasted: every secret shape the fleet
// redacts, and the one function that applies them. No import at all, not even a node builtin.
//
// THIS FILE EXISTS TWICE, byte for byte: lib/secret-shape.mjs, which lib/know.mjs,
// lib/secret-scrub.mjs, lib/connect-auth.mjs and the server import, and
// mods/ghostfleet/hooks/secret-shape.js, which the mod's ledger imports. Edit the lib/ one and copy
// it over the other; the suite refuses any difference, so there is one table and no copy that can
// drift from it.
//   WHY THE MOD HAS ITS OWN. Claude Code loads a mod only if nothing in it imports a file outside
// its own folder, and a mod that does not load runs NOTHING: no hook, no band, no state in the
// status record, no ledger. The ledger imported its scrub from lib/, the engine refused the path,
// and every session started after that deploy ran without the mod. The sessions started before it
// kept theirs, so the fleet looked half right, and CI stayed green because it has no claude to
// load the mod with.
//   WHY lib/ DOES NOT IMPORT THE MOD'S. It was tried: lib/ importing the mod's copy made the
// memory's writer and the server unable to load wherever lib/ is staged without mods/ beside it,
// and the suite stages it that way in more than a dozen places. In the first two groups run
// against it, the memory stopped recording deploys and a connected app's turn stopped reporting
// fleet-send's own refusal. A copy the suite compares costs one cp per edit; a lib/ that needs
// the mod's folder costs every place that copies lib/ alone.

// ── a sign-in callback ────────────────────────────────────────────────────
// THE CALLBACK, WRITTEN DOWN, IS A SIGN-IN SOMEBODY ELSE CAN FINISH. The re-auth step
// (lib/connect-reauth.mjs, stepPrompt) puts the redirect into a prompt, and a prompt is recorded:
// the fleet's memory took it whole, `code` and `state` and all, on every agent, because every
// agent's hook hands its prompt to the one writer (bin/fleet-know-event). The same URL also
// arrives typed at the desk, pasted from a browser for a server signed in to by hand, and quoted
// back in an agent's answer. So this is applied where text is WRITTEN, never where it is
// delivered: the step's prompt must carry the real code to the agent, and every copy kept after
// that must not.
//   What counts as one: an http(s) URL whose query or fragment names a `code` or a `state`
// parameter and whose host is this machine (the redirect a sign-in asks for here is always
// loopback, see authorizeFrom in lib/connect-reauth.mjs), or any URL that names BOTH, which is the
// shape of every OAuth authorization response (RFC 6749 §4.1.2). Every value of its query and
// fragment is replaced, not only those two: an error callback carries `error_description`, and a
// server is free to add its own. The record still says a sign-in happened, to which host and
// path. A `code=` in prose, or in a URL that is not a callback (`…/search?type=code`,
// `…/verify?code=…` on another host with no state), is left exactly as it was written.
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

// ── a connect token ───────────────────────────────────────────────────────
// A connected app's bearer (`gfapp_…`, lib/connect-auth.mjs, which re-exports this as its own
// `redact`). One definition, so the memory and the connect server redact the same token.
export const redactConnectToken = (s) => String(s ?? '').replace(/gfapp_[A-Za-z0-9_-]{43}/g, '<redacted>');

// ── keeping secrets out ───────────────────────────────────────────────────
// A prompt and a turn's text are stored as written, and the log crosses pairings, so a token
// pasted into a prompt would be copied to every paired machine and stay there. One table: a
// kind is added here and nowhere else. Each row is [kind, pattern, how many leading groups to
// keep], so `Bearer` and the name of a key=value pair stay readable and only the value goes.
//   Every pattern starts on a literal, deliberately. A leading `[A-Za-z0-9_-]*` is quadratic on
// a long run with no separator, a pasted base64 blob, and this runs inside the Stop hook's
// writer. Order matters where shapes nest: `Bearer <jwt>` is the jwt row, and the credential
// row leaves a value an earlier row already replaced alone.
//   A row whose third element is a function is handed each match and returns what replaces it:
// the one shape that needs to READ what it matched before deciding. An OAuth callback is a URL
// first and a secret only when its query says so (scrubCallback, above), and what it keeps —
// the host and path, so the record still says a sign-in ran and where — is not a leading group.
// First, so a code that looks like a jwt or a token reads as the callback's `<redacted>` like
// its neighbours, and the rows below meet only the marker.
export const SECRET_SHAPES = [
  ['oauth-callback', CALLBACK_URL, scrubCallback],
  ['private-key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g],
  ['jwt', /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g],
  // No \b in front: the usual place for one is a URL, `…/bot123456:AAA…/sendMessage`.
  ['telegram-bot-token', /(?<!\d)\d{6,}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g],
  ['github-token', /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g],
  ['api-key', /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g],
  ['aws-key', /(?<![A-Z0-9])A(?:KIA|SIA)[A-Z0-9]{16}(?![A-Z0-9])/g],
  ['slack-token', /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['bearer', /(\bBearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi, 1],
  // password=…, GITHUB_TOKEN="…", client_secret=…, "token":"…". A colon only with a quote: in
  // prose, "the secret: understanding" is not a credential. A value that is a reference
  // ($TOKEN, <token>, {token}) is not one either.
  ['credential', /((?:password|passwd|token|secret|api[_-]?key)[A-Za-z0-9_-]{0,64}(?:["']?\s*=\s*["']?|["']\s*:\s*["']))(?!\[redacted:|[$<{])[^\s"'&;,)]{8,}/gi, 1],
];
export function redact(text) {
  let out = String(text);
  for (const [kind, re, keep = 0] of SECRET_SHAPES) {
    out = out.replace(re, typeof keep === 'function' ? keep : (...m) => `${keep ? m[1] : ''}[redacted:${kind}]`);
  }
  // A connect token (`gfapp_…`) is connect-auth's own shape and its own function, so there is one
  // definition of it; a memory event that quotes one was keeping a live credential in the log.
  return redactConnectToken(out);
}
export function redactDeep(v) {
  if (typeof v === 'string') return redact(v);
  if (Array.isArray(v)) return v.map(redactDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)]));
  return v;
}

// ── one function for "what may be kept" ───────────────────────────────────
// Three helpers each knew a piece of it and none knew the others': a sign-in callback, a connect
// token, and the key shapes the memory store redacts. redact() composes all three (SECRET_SHAPES
// carries the callback row and the connect token runs after the shapes), so this is that one
// function plus a marker choice. Anything that stores or replays what the owner typed — the
// request ledger, the memory — calls this, so a shape added to one list is covered everywhere,
// and no third list exists to drift from the first two.
//   Idempotent, because readers scrub again what the writer already scrubbed, and that is also
// what covers a row written before the scrub existed: no file is rewritten, every read is clean.
//   `marker: 'plain'` collapses the memory's typed markers (`[redacted:api-key]`) to the one
// placeholder the callback and the connect token already use, for a surface that shows the text
// to the owner and has no use for the kind.
const TYPED = /\[redacted:[a-z0-9-]+\]/g;

export function scrubSecrets(text, { marker = 'typed' } = {}) {
  let out = redact(text ?? '');
  if (marker === 'plain') out = out.replace(TYPED, CALLBACK_REDACTED);
  return out;
}

// Every string at every depth, keys untouched, anything else as it was.
export function scrubDeep(v, opts) {
  if (typeof v === 'string') return scrubSecrets(v, opts);
  if (Array.isArray(v)) return v.map(x => scrubDeep(x, opts));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x, opts)]));
  return v;
}
