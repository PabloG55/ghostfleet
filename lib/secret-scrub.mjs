// lib/secret-scrub.mjs — ONE function for "what may be kept of text a person pasted".
//
// Three helpers each knew a piece of it and none knew the others': a sign-in callback
// (connect-reauth.mjs), a connect token (connect-auth.mjs), and the key shapes the memory store
// redacts. know.mjs's redact() now composes all three (SECRET_SHAPES carries the callback row and
// the connect token runs after the shapes), so this is that one function plus a marker choice. Anything that stores or
// replays what the owner typed — the request ledger, the memory — calls this, so a shape added to
// one list is covered everywhere, and no third list exists to drift from the first two.
//
// Idempotent, because readers scrub again what the writer already scrubbed, and that is also what
// covers a row written before the scrub existed: no file is rewritten, every read is clean.
//
// `marker: 'plain'` collapses the memory's typed markers (`[redacted:api-key]`) to the one
// placeholder the callback and the connect token already use, for a surface that shows the text
// to the owner and has no use for the kind.
import { CALLBACK_REDACTED } from './connect-reauth.mjs';
import { redact } from './know.mjs';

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
