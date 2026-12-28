// lib/relay/join-code.mjs — the one code a person pastes to put a machine on a relay
// (docs/relay.md §3, "The join code").
//
// Joining used to need three things typed into a terminal: the relay's URL, a one-use invite and
// the bootstrap's origin. The person who joins is often one who has never opened a terminal, and
// three strings copied separately are three chances to paste the wrong one. So relay-admin prints
// one code that carries all three, and both the app (POST /api/relay/join) and
// `fleet-serve relay join <join-code>` take it.
//
// THE SHAPE: base64url of a small JSON, {v, r, i, c}: the version, the relay URL, the invite and
// the client origin. Nothing in it is a key: the invite is the only secret, it is good once and for
// 24 hours, and it was already a thing handed from one person to another. A code that does not
// decode, or decodes to something else, is refused with a reason the app can put into words
// (`why`): `empty`, `bad` (not one of ours, or cut short) and `version` (made by a ghostfleet this
// one does not understand). The version is checked before the fields, so a future code with
// fields this one has never heard of is answered "update", not "that is not a code".
import { normalizeRelayUrl } from './protocol.mjs';
import { checkClientOrigin } from './state.mjs';
import { inSpace } from '../space.mjs';

export const JOIN_V = 1;
// docs/relay.md decision 1: the host that serves the phone's bootstrap. relay-admin puts it in a
// join code when it is not told another, and scripts/build-relay.mjs builds the site for it.
export const CLIENT_HOST = 'connect.ghostfleet.pablogarces.dev';
export const DEFAULT_CLIENT_ORIGIN = `https://${CLIENT_HOST}`;
// The relay for whoever runs none of their own. A machine signs its link over this very text (protocol.mjs
// linkMessage), so the relay there is started with the same one as its --url, and a change here is every
// machine joining again. relay-admin does not fall back to it: a relay somebody runs would hand out ours.
export const RELAY_HOST = 'relay.ghostfleet.pablogarces.dev';
export const DEFAULT_RELAY = `https://${RELAY_HOST}/relay`;
// THE SWITCH: whether "Connect a phone" puts a computer that is on no relay on that one, by itself, and shows its
// QR first. This line turns it on for everybody; `relay_self` in serve.json is one installation's own word, true,
// false, or the URL of another relay. Off, nothing is asked of any relay and the sheet is the one it always was.
//   It waits for a phone that can read that QR: the page of CLIENT_HOST has to be let through to RELAY_HOST
// (scripts/build-relay.mjs RELAY_ORIGINS), and an app that takes a relay's QR has to be in the stores.
export const RELAY_BY_ITSELF = false;
// The relay this installation joins by itself, or null. A URL that is none is null too, and never ours instead.
//   NEVER IN A PERSON'S SPACE, whatever its settings say. A space is put on the relay by its Team server, with an
// invite that carries its name, and by that name the server holds it back and takes it off. One that had joined by
// itself would have no name there: the server could do neither, and would take it for joined.
export function ownRelay(config, { space = inSpace } = {}) {
  if (space()) return null;
  const v = config?.relay_self ?? RELAY_BY_ITSELF;
  if (v === true) return DEFAULT_RELAY;
  if (typeof v !== 'string') return null;
  try { return normalizeRelayUrl(v); } catch { return null; }
}

// An invite as relay-admin makes it is 32 base64url characters (ee/relay/store.mjs). Looser here,
// since the relay is the one that decides; this only keeps a stray word from being sent as one.
const INVITE_RE = /^[A-Za-z0-9_-]{8,128}$/;
// Far longer than any real code (about 200 characters), so a whole pasted page is refused unread.
const MAX = 2048;

export function joinCode({ url, invite, client }) {
  const r = normalizeRelayUrl(url);
  const co = checkClientOrigin(client);
  if (co.error) throw new Error(co.error);
  if (!INVITE_RE.test(String(invite || ''))) throw new Error('that is not an invite relay-admin made');
  return Buffer.from(JSON.stringify({ v: JOIN_V, r, i: invite, c: co.value })).toString('base64url');
}

// → { url, invite, client } or { why, error }. Whitespace anywhere is dropped first: a code copied
// out of a terminal arrives wrapped, and a phone's paste can add a space or a line break.
export function parseJoinCode(input) {
  const s = String(input ?? '').replace(/\s+/g, '');
  const bad = (error) => ({ why: 'bad', error });
  if (!s) return { why: 'empty', error: 'no join code was given' };
  if (s.length > MAX || !/^[A-Za-z0-9_-]+$/.test(s)) return bad('that is not a join code: it has characters a join code never has');
  let j;
  try { j = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); } catch { j = null; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || !Number.isInteger(j.v)) return bad('that is not a join code, or only part of one was copied');
  if (j.v !== JOIN_V) return { why: 'version', error: `that join code is version ${j.v}, and this ghostfleet reads version ${JOIN_V}: update ghostfleet, or ask for a code made for this one` };
  let url;
  try { url = normalizeRelayUrl(j.r); } catch { return bad('that join code does not name a relay it can reach'); }
  if (typeof j.i !== 'string' || !INVITE_RE.test(j.i)) return bad('that join code carries no invite');
  const co = typeof j.c === 'string' ? checkClientOrigin(j.c) : { error: 'missing' };
  if (co.error) return bad('that join code does not name the page the phone opens');
  return { url, invite: j.i, client: co.value };
}
